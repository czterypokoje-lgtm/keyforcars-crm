import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { KFC_KEY_PREFIX, kfcKey, type EntryInput, type KnowledgeRow } from '@/lib/agentKnowledge';
import { WorkshopUnavailable } from '@/lib/workshopAgenda';

/*
 * What the KeyForCars assistants may tell a customer, kept by the office in
 * the CRM (/admin/agenda/antwoorden). Same table and same rule as
 * Autosleutel24 (agent_knowledge, 0086): an agent states a row only when it is
 * confirmed. Only rows under the KeyForCars key prefix are read or written.
 * Service-role client; the callers decide who may ask.
 */

const COLUMNS = 'key, topic, question, answer, rule, status, asked_count, last_asked_at, example, source, approved_at, updated_at';
const db = () => createSupabaseAdminClient();
// 42P01: undefined table (Postgres). PGRST205: table not in the PostgREST schema cache.
const noTable = (error: { code?: string }) => error.code === '42P01' || error.code === 'PGRST205';
const fail = (error: { message: string }, what: string): never => { throw new WorkshopUnavailable(`${what}: ${error.message}`); };

/** KeyForCars rows; `null` when the database has no agent_knowledge table. */
export async function listKfcKnowledge(statuses?: string[]): Promise<KnowledgeRow[] | null> {
  let query = db().from('agent_knowledge').select(COLUMNS).like('key', `${KFC_KEY_PREFIX}%`).order('topic').order('key').limit(1000);
  if (statuses) query = query.in('status', statuses);
  const { data, error } = await query;
  if (error) return noTable(error) ? null : fail(error, 'knowledge');
  return data as KnowledgeRow[];
}

export interface KnowledgeView { ready: boolean; rows: KnowledgeRow[] }
export async function knowledgeView(): Promise<KnowledgeView> {
  const rows = await listKfcKnowledge();
  return { ready: rows !== null, rows: rows ?? [] };
}

export type KnowledgeSave = 'saved' | 'duplicate' | 'not_found';

/** `key` null adds a row; otherwise that row is replaced. Confirming stamps who decided and when. */
export async function saveKfcKnowledge(key: string | null, value: EntryInput, now = new Date()): Promise<KnowledgeSave> {
  const stamp = now.toISOString();
  const confirmed = value.status === 'confirmed';
  if (!key) {
    const { error } = await db().from('agent_knowledge').insert({
      ...value, key: kfcKey(value.topic, value.question), source: `kantoor ${stamp.slice(0, 10)}`,
      approved_at: confirmed ? stamp : null, updated_at: stamp,
    });
    if (!error) return 'saved';
    return error.code === '23505' ? 'duplicate' : fail(error, 'knowledge');
  }
  if (!key.startsWith(KFC_KEY_PREFIX)) return 'not_found';
  const { data: old, error: readError } = await db().from('agent_knowledge').select('source').eq('key', key).maybeSingle();
  if (readError) fail(readError, 'knowledge');
  if (!old) return 'not_found';
  // Where a proposal came from ("whatsapp 12×") stays readable after the office confirms it.
  const origin = typeof old.source === 'string' && !old.source.startsWith('kantoor') ? ` · ${old.source}` : '';
  const { error } = await db().from('agent_knowledge').update({
    ...value, updated_at: stamp,
    ...(confirmed ? { approved_at: stamp, source: `kantoor ${stamp.slice(0, 10)}${origin}`.slice(0, 200) } : { approved_at: null }),
  }).eq('key', key);
  if (error) fail(error, 'knowledge');
  return 'saved';
}
