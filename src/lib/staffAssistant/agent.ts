import 'server-only';
import Anthropic from '@anthropic-ai/sdk';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { readTools, workshop_calendar } from './tools.read';
import { writeTools } from './tools.write';
import { knowledgeTools } from './tools.knowledge';
import { reportTools } from './tools.report';
import { systemPrompt } from './prompt';
import { writeAssistantLog } from './log';
import { stripMoney, toolsForRole, type AssistantContext, type AssistantTool, type Proposal, type ToolOutcome } from './types';

/*
 * The assistant loop: Claude with the CRM as its tools.
 *
 * What is server-side and not the model's to decide:
 *   - which tools exist for this person (toolsForRole, from the signed-in
 *     session's role -- a warehouse user is never *sent* the office tools, so
 *     there is nothing to talk it into calling);
 *   - that no tool writes (tools.write.ts returns proposals; confirm executes);
 *   - that no euro amount reaches a warehouse user, in a tool result or in the
 *     model's own sentence (stripMoney over both).
 *
 * Caching. The system prompt and the tool definitions are the request prefix
 * and both are byte-stable per role, so every follow-up question in a shift
 * reads them from cache instead of paying for them. That is why the tool lists
 * are written out in a fixed order and why nothing per-request (name, screen,
 * clock) is in the prompt.
 *
 * max 6 rounds: a question that needs a seventh tool call is a question for a
 * person, not a longer loop.
 */

const MODEL = 'claude-opus-5';
const MAX_ROUNDS = 6;

export interface AssistantAnswer {
  text: string;
  href?: string;
  proposals?: Proposal[];
  sources?: string[];
}

export interface AssistantHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export const assistantConfigured = (): boolean => Boolean(process.env.ANTHROPIC_API_KEY);

// workshop_calendar and report_query are newest: appended at the end so the
// cached prefix above them (readTools, knowledgeTools, writeTools) never moves.
export const allTools = (): AssistantTool[] => [...readTools, ...knowledgeTools, ...writeTools, workshop_calendar, ...reportTools];

/**
 * Answer one question, or return null so the caller falls back to the
 * deterministic parser. Null is for "the model could not be used" (no key,
 * API error, refusal); a question the tools cannot answer comes back as a
 * sentence saying so.
 */
export async function runAssistant(
  message: string,
  history: AssistantHistoryTurn[],
  ctx: AssistantContext,
): Promise<AssistantAnswer | null> {
  if (!assistantConfigured()) return null;
  const started = Date.now();
  const tools = toolsForRole(allTools(), ctx.role);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const definitions = tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.input_schema }));
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' }).format(new Date());

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...history.slice(-6).map((turn) => ({ role: turn.role, content: turn.content.slice(0, 500) })),
    { role: 'user' as const, content: message },
  ];

  const usage = { input: 0, output: 0, cacheRead: 0 };
  const used: string[] = [];
  const pending: (Omit<Proposal, 'id'> & { payload: unknown })[] = [];
  let href: string | undefined;
  let text = '';
  let failure: string | null = null;

  const client = new Anthropic({ timeout: 60_000, maxRetries: 1 });
  try {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const response = await client.beta.messages.create({
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        model: MODEL,
        max_tokens: 2000,
        output_config: { effort: 'low' },
        system: [{ type: 'text', text: systemPrompt(ctx.role, ctx.english, today), cache_control: { type: 'ephemeral' } }],
        tools: definitions,
        messages,
      });
      usage.input += response.usage.input_tokens ?? 0;
      usage.output += response.usage.output_tokens ?? 0;
      usage.cacheRead += response.usage.cache_read_input_tokens ?? 0;

      text = response.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n').trim();
      if (response.stop_reason === 'refusal') return null;
      // A server tool paused the turn: hand the same turn back, as the API asks.
      if (response.stop_reason === 'pause_turn') {
        messages.push({ role: 'assistant', content: response.content });
        continue;
      }
      const calls = response.content.filter((block): block is Anthropic.Beta.BetaToolUseBlock => block.type === 'tool_use');
      if (!calls.length) break;

      messages.push({ role: 'assistant', content: response.content });
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const call of calls) {
        const tool = byName.get(call.name);
        used.push(call.name);
        if (!tool) {
          results.push({ type: 'tool_result', tool_use_id: call.id, content: 'Dit hulpmiddel bestaat niet voor deze gebruiker.', is_error: true });
          continue;
        }
        let outcome: string | ToolOutcome;
        try {
          outcome = await tool.run(call.input, ctx);
        } catch (error) {
          console.error(`[staff-assistant] tool ${call.name} failed:`, error instanceof Error ? error.message : error);
          results.push({ type: 'tool_result', tool_use_id: call.id, content: 'Deze gegevens zijn nu niet te lezen.', is_error: true });
          continue;
        }
        const value: ToolOutcome = typeof outcome === 'string' ? { text: outcome } : outcome;
        if (value.href && !href) href = value.href;
        if (value.proposal) pending.push({ ...value.proposal, href: value.proposal.href ?? value.href });
        results.push({ type: 'tool_result', tool_use_id: call.id, content: stripMoney(value.text, ctx.role).slice(0, 6000) });
      }
      messages.push({ role: 'user', content: results });
    }
  } catch (error) {
    failure = error instanceof Error ? error.message.slice(0, 300) : 'onbekend';
    console.error('[staff-assistant] model call failed:', failure);
  }

  await writeAssistantLog({
    userId: ctx.user.id, role: ctx.role, language: ctx.english ? 'en' : 'nl', question: message,
    toolsUsed: [...new Set(used)], usage, durationMs: Date.now() - started, error: failure,
  }).catch(() => {});

  if (failure || !text) return null;
  const proposals = pending.length ? await storeProposals(pending, ctx.user.id) : [];
  return {
    text: stripMoney(text, ctx.role),
    href,
    ...(proposals.length ? { proposals } : {}),
    ...(used.length ? { sources: [...new Set(used)] } : {}),
  };
}

/**
 * Keep the proposals server-side and hand the chat only their ids: the payload
 * the confirm handler acts on must be the one the assistant worked out, not
 * one that travelled through a browser and came back.
 */
async function storeProposals(
  pending: (Omit<Proposal, 'id'> & { payload: unknown })[],
  userId: string,
): Promise<Proposal[]> {
  const { data, error } = await createSupabaseAdminClient().from('kfc_assistant_proposals')
    .insert(pending.map((item) => ({
      user_id: userId, kind: item.kind, payload: item.payload ?? {},
      title: item.title.slice(0, 200), summary: item.summary.slice(0, 1000),
    })))
    .select('id, kind, title, summary');
  if (error || !data) {
    console.error('[staff-assistant] storing a proposal failed:', error?.message);
    return [];
  }
  return data.map((row, index) => ({
    id: row.id, kind: row.kind, title: row.title, summary: row.summary,
    danger: pending[index]?.danger ?? true,
    ...(pending[index]?.href ? { href: pending[index].href } : {}),
  }));
}
