import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/*
 * The business knowledge every agent shares: the CRM's agent_knowledge table
 * (CRM repo, supabase/migrations/0086_agent_knowledge.sql). The phone and
 * WhatsApp agent reads it through the CRM's /api/agent/knowledge; the web chat
 * reads the same rows here, straight from the database the shop already uses.
 *
 * A row is usable only when the owner has confirmed it. Rows that are still
 * "unknown" or "proposed" are handed to the model as questions it must NOT
 * answer, so a gap is said out loud ("I am not sure") and shows up in the
 * weekly review instead of being filled with a guess.
 */

export const KNOWLEDGE_TOPICS = [
  'prices',
  'arrival',
  'payment',
  'warranty',
  'service_area',
  'hours',
  'documents',
  'duration',
  'cancellation',
  'discount',
  'shipping',
  'returns',
  'order_status',
  'key_types',
  'company',
  'other',
] as const;
export type KnowledgeTopic = (typeof KNOWLEDGE_TOPICS)[number];

export interface KnowledgeRow {
  topic: string;
  question: string;
  answer: string | null;
  rule: string | null;
  status: string;
}

export const SAY_WHEN_UNKNOWN = 'Dat weet ik niet zeker. Een collega neemt contact met u op.';

const MAX_FACTS = 30;
const MAX_TEXT = 600;
const cut = (s: string | null) => (s ? s.slice(0, MAX_TEXT) : null);

export interface KnowledgeResult {
  status: 'ok' | 'no_confirmed_fact';
  facts: { question: string; answer: string | null; rule: string | null }[];
  do_not_answer: string[];
  note: string;
}

/** What the model gets for one topic. Pure: the rows come in, nothing else is read. */
export function knowledgeFor(rows: KnowledgeRow[], topic: KnowledgeTopic): KnowledgeResult {
  const mine = rows.filter((r) => r && r.topic === topic && typeof r.question === 'string');
  const facts = mine
    .filter((r) => r.status === 'confirmed' && (r.answer || r.rule))
    .slice(0, MAX_FACTS)
    .map((r) => ({ question: r.question.slice(0, MAX_TEXT), answer: cut(r.answer), rule: cut(r.rule) }));
  const open = mine
    .filter((r) => r.status === 'unknown' || r.status === 'proposed')
    .slice(0, MAX_FACTS)
    .map((r) => r.question.slice(0, MAX_TEXT));
  return {
    status: facts.length ? 'ok' : 'no_confirmed_fact',
    facts,
    do_not_answer: open,
    note: facts.length
      ? 'Noem alleen wat onder "facts" staat, in de taal van de klant. Volg elke "rule". Voor alles onder "do_not_answer" en alles wat hier niet staat: zeg dat u het niet zeker weet en bied aan dat een collega terugbelt (request_callback).'
      : `Er is geen bevestigd feit over dit onderwerp. Zeg: "${SAY_WHEN_UNKNOWN}" en bied aan dat een collega terugbelt (request_callback). Schat of raad niet.`,
  };
}

type Env = Record<string, string | undefined>;

/**
 * Reads the table, at most once per five minutes per server instance: an
 * answer the owner confirms reaches the chat within minutes, without a deploy.
 * No database, no table yet, or a failed read all give an empty list, which
 * the chat treats as "nothing confirmed" rather than as an error.
 */
export function supabaseKnowledge(env: Env, now: () => number = Date.now, ttlMs = 5 * 60_000): () => Promise<KnowledgeRow[]> {
  const url = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.storage_SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return async () => [];
  let client: ReturnType<typeof createSupabaseAdminClient> | null = null;
  let cached: KnowledgeRow[] = [];
  let at = -Infinity;
  return async () => {
    if (now() - at < ttlMs) return cached;
    at = now(); // also after a failure: a broken table is not asked again on every message
    const { data, error } = await (client ??= createSupabaseAdminClient())
      .from('agent_knowledge')
      .select('topic, question, answer, rule, status')
      .in('status', ['confirmed', 'unknown', 'proposed'])
      .limit(500);
    if (error) {
      console.error('chat knowledge: reading agent_knowledge failed:', error.message);
      return cached;
    }
    cached = (data ?? []) as KnowledgeRow[];
    return cached;
  };
}
