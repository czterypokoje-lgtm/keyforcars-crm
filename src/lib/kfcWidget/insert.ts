import type { SupabaseClient } from '@supabase/supabase-js';
import type { leadRow } from './lead.ts';
import type { SaveResult } from './handler.ts';

/** Requests from one phone number in 72 hours before it stops looking like a customer. A garage sends one per car. */
export const MAX_PER_PHONE = 20;

/** One request into `leads`, at most once. The client is passed in so node --test can check the rules. */
export async function insertLead(db: SupabaseClient, row: ReturnType<typeof leadRow>): Promise<{ result: SaveResult; status: string }> {
  const since = new Date(Date.now() - 72 * 3600_000).toISOString();
  // No retry: the visitor is waiting, and without an answer the lead simply goes in as new.
  const recent = await db.from('leads').select('id').or(`phone_e164.eq.${row.phone_e164},phone.eq.${row.phone_e164}`)
    .gte('created_at', since).limit(MAX_PER_PHONE).retry(false);
  if (recent.error) console.error('[widget] duplicate check failed:', recent.error.message);
  const ids = ((recent.data ?? []) as { id: string }[]).map((r) => r.id);
  if (ids.includes(row.id)) return { result: 'already_saved', status: '' };
  if (ids.length >= MAX_PER_PHONE) return { result: 'too_many', status: '' };
  // Flagged, never dropped, as every other lead form does.
  let status = ids.length ? 'duplicate' : 'new';

  let { error } = await db.from('leads').insert({ ...row, status });
  if (error?.code === '23505') {
    // Either this very request (double click, retry after a lost answer) ...
    const same = await db.from('leads').select('id').eq('id', row.id).maybeSingle();
    if (same.error) throw new Error(same.error.message);
    if (same.data) return { result: 'already_saved', status: '' };
    // ... or a second request today from the same phone, which leads_dedupe_idx (0001)
    // refuses: one phone_e164 per day. A second car or a corrected address must not get
    // lost, so it is stored without that key; `phone` keeps the number.
    status = 'duplicate';
    ({ error } = await db.from('leads').insert({ ...row, status, phone: row.phone_e164, phone_e164: null }));
    if (error?.code === '23505') return { result: 'already_saved', status: '' };
  }
  if (error) throw new Error(`${error.code ?? ''} ${error.message}`.trim());
  return { result: 'saved', status };
}
