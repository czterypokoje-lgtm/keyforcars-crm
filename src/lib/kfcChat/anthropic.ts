/*
 * THE ONLY PLACE THAT TALKS TO THE ANTHROPIC API.
 *
 * Why raw fetch and not @anthropic-ai/sdk: the SDK is not in package.json and
 * this feature may not add dependencies. Swap this one function for the SDK
 * (client.messages.create with the same arguments) if the owner allows it.
 * Written against the claude-api skill (TypeScript / curl reference):
 *   - model id from the skill's model table: claude-haiku-5-5 (the small, fast
 *     model; $0.10 / $0.50 per million tokens for prompts up to 100K)
 *   - header anthropic-version: 2026-10-21 (the skill's curl examples)
 *   - Haiku 5.5: adaptive thinking is on by default, `effort` defaults to medium,
 *     so effort is set to "low" for chat; no temperature/top_p/top_k (400), no
 *     prefill (400), no forced tool_choice (we use the default "auto")
 *   - thinking blocks must be passed back unchanged in the tool loop, so the
 *     caller appends response.content as it is
 *   - stop_reason "refusal" has no server-side fallback on Haiku 5.5: the
 *     caller treats it as a handover
 * No real call is ever made by the check script: it injects a fake CallModel.
 */

export const CHAT_MODEL = 'claude-haiku-5-5';
export const ANTHROPIC_VERSION = '2026-10-21';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: string; [key: string]: unknown }; // thinking blocks etc., passed back untouched

export interface ModelRequest {
  system: string;
  /** 'system' entries are mid-conversation operator instructions (supported by this model, no beta header). */
  messages: { role: 'user' | 'assistant' | 'system'; content: unknown }[];
  tools: unknown[];
  maxTokens: number;
  /** 'low' unless the caller asks for more: translating tool results into the customer's language needed it (seen live). */
  effort?: 'low' | 'medium';
}

export interface ModelResponse {
  content: ContentBlock[];
  stop_reason: string | null;
  usage: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
}

export type CallModel = (req: ModelRequest) => Promise<ModelResponse>;

export class ChatModelError extends Error {
  status: number;
  constructor(status: number) {
    super(`model_error_${status}`);
    this.status = status;
  }
}

export const callAnthropic: CallModel = async (req) => {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY ?? '',
      'anthropic-version': ANTHROPIC_VERSION,
    },
    body: JSON.stringify({
      model: CHAT_MODEL,
      max_tokens: req.maxTokens,
      // Frozen text first; cache_control lets repeated turns read it from the cache.
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      ...(req.tools.length ? { tools: req.tools } : {}),
      messages: req.messages,
      output_config: { effort: req.effort ?? 'low' },
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new ChatModelError(res.status); // the body is never logged: it can echo customer text
  return (await res.json()) as ModelResponse;
};
