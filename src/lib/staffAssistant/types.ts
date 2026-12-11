import type Anthropic from '@anthropic-ai/sdk';
import type { CrmUser } from '@/lib/crmSession';

/*
 * The staff assistant's shared shapes, and the four rules that are pure enough
 * to prove without a database or a model (tests/unit/staff-assistant.test.mjs):
 * which tools a role may see, what a warehouse user may read, what an answer
 * cost, and whether a proposal may still be executed.
 *
 * Type-only imports on purpose: node --test strips them, so the unit test can
 * import this file directly without the @/ alias or a bundler.
 */

/** Office = owner/kantoor (money, customers, invoices). Warehouse = magazijn/inpak. */
export type AssistantRole = 'office' | 'warehouse';

export interface AssistantContext {
  user: CrmUser;
  role: AssistantRole;
  english: boolean;
  /** The CRM screen the question was asked from, so "deze bestelling" means something. */
  path?: string;
  recordType?: string;
  recordId?: string;
}

export interface AssistantTool {
  name: string;
  description: string;
  input_schema: Anthropic.Tool['input_schema'];
  /** Roles that may see this tool at all. The list sent to the model is filtered by it. */
  roles: AssistantRole[];
  run(input: unknown, ctx: AssistantContext): Promise<string | ToolOutcome>;
}

export interface Proposal {
  id: string;
  kind: string;
  title: string;
  summary: string;
  /** Money or stock moves: the chat asks twice. */
  danger: boolean;
  href?: string;
}

export type ToolOutcome = {
  text: string;
  href?: string;
  proposal?: Omit<Proposal, 'id'> & { payload: unknown };
};

/**
 * The tool list for one role, in a stable order.
 *
 * Stable because the tool definitions sit in the cached prefix of every
 * request: reordering them costs a cache write instead of a cache read.
 */
export const toolsForRole = (tools: AssistantTool[], role: AssistantRole): AssistantTool[] =>
  tools.filter((tool) => tool.roles.includes(role));

/*
 * € 12,50 · 12,50 EUR · EUR 12.50 · 1.234,56 euro · 1 250,50 €. Amounts only:
 * a bare number stays (a quantity, an order number and a shelf address are all
 * numbers), and so does a word that merely starts with "euro" (Europalet).
 * A separator must be followed by digits, so the space after an amount is not
 * eaten along with it.
 */
const AMOUNT = String.raw`-?\d+(?:[.,]\d+| \d{3})*`;
const CURRENCY = String.raw`(?:€|\bEUR\b|\beuro'?s?\b)`;
const MONEY = new RegExp(`${CURRENCY}\\s*${AMOUNT}|${AMOUNT}\\s*${CURRENCY}`, 'gi');

/**
 * Every euro amount out of a text. A warehouse or picker user never receives a
 * price, a margin or a balance -- not in a table and not in a sentence, so this
 * runs over every tool result and over the model's own answer.
 */
export const stripMoney = (text: string, role: AssistantRole): string =>
  role === 'office' ? text : text.replace(MONEY, '[bedrag verborgen]');

/** Claude Opus 5 list price: $5 per M input, $25 per M output, cache reads at 10% of input. */
export const PRICE_PER_MTOK = { input: 5, output: 25, cacheRead: 0.5 } as const;

/**
 * What one answer cost, in whole euro cents, rounded up: a budget that rounds
 * down lets a thousand cheap questions through for free.
 */
export function costCents(usage: { input: number; output: number; cacheRead?: number }): number {
  const dollars = (usage.input * PRICE_PER_MTOK.input
    + usage.output * PRICE_PER_MTOK.output
    + (usage.cacheRead ?? 0) * PRICE_PER_MTOK.cacheRead) / 1_000_000;
  return Math.ceil(dollars * 100);
}

/** A proposal lives 30 minutes: long enough to read it, short enough that stale prices cannot be confirmed. */
export const PROPOSAL_TTL_MS = 30 * 60_000;

/**
 * May this person execute this proposal now? Theirs, never executed, inside the
 * window. The database RPC checks the same three things under a lock; this is
 * the readable half, and what the unit test proves.
 */
export function proposalUsable(
  row: { user_id: string; executed_at?: string | null; created_at: string },
  userId: string,
  now = Date.now(),
): boolean {
  if (row.user_id !== userId) return false;
  if (row.executed_at) return false;
  const age = now - Date.parse(row.created_at);
  return Number.isFinite(age) && age >= 0 && age <= PROPOSAL_TTL_MS;
}
