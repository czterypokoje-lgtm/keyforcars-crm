import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getWorkshopSettings, WorkshopUnavailable, type WorkshopService } from '@/lib/workshopAgenda';
import type { KeyType, PriceInput, PriceRow, PriceStatus } from '@/lib/workshopPriceRule';

/*
 * The KeyForCars werkplaats price list in the database (migration 0148). The
 * rule that picks a row is in workshopPriceRule.ts; this file only reads and
 * writes. Service-role client, like the rest of the workshop: the callers (an
 * office-only route and the agent route behind its token) decide who may ask.
 */

const COLUMNS = 'id, service_code, key_type, make, model, from_year, to_year, price_cents, price_kind, vat_included, status, note, evidence';
const db = () => createSupabaseAdminClient();
// 42P01: undefined table (Postgres). PGRST205: table not in the PostgREST schema cache.
const noTable = (error: { code?: string }) => error.code === '42P01' || error.code === 'PGRST205';
const fail = (error: { message: string }, what: string): never => { throw new WorkshopUnavailable(`${what}: ${error.message}`); };

/**
 * The price rows, retired ones last. `null` when the database has not had
 * migration 0148 yet, so the screen can say so and the agent simply has no price.
 */
export async function listPrices(only?: PriceStatus): Promise<PriceRow[] | null> {
  let query = db().from('kfc_workshop_price').select(COLUMNS).order('service_code').order('key_type', { nullsFirst: true })
    .order('make', { nullsFirst: true }).order('model', { nullsFirst: true }).order('from_year', { nullsFirst: true }).limit(2000);
  if (only) query = query.eq('status', only);
  const { data, error } = await query;
  if (error) return noTable(error) ? null : fail(error, 'prices');
  return data as PriceRow[];
}

export type SaveResult = 'saved' | 'duplicate' | 'not_found';

/** 23505: another row that still counts already has this combination. */
const saved = (error: { code?: string; message: string } | null, what: string): SaveResult =>
  !error ? 'saved' : error.code === '23505' ? 'duplicate' : fail(error, what);

export async function createPrice(value: PriceInput, actor: string | null): Promise<SaveResult> {
  const { error } = await db().from('kfc_workshop_price').insert({ ...value, updated_by: actor });
  return saved(error, 'price');
}

export async function updatePrice(id: string, value: PriceInput, actor: string | null): Promise<SaveResult> {
  const { data, error } = await db().from('kfc_workshop_price')
    .update({ ...value, updated_at: new Date().toISOString(), updated_by: actor }).eq('id', id).select('id');
  if (error) return saved(error, 'price');
  return (data ?? []).length ? 'saved' : 'not_found';
}

/** Retire a row: it stops counting but stays as a record of what was once quoted. */
export async function retirePrice(id: string, actor: string | null): Promise<SaveResult> {
  const { data, error } = await db().from('kfc_workshop_price')
    .update({ status: 'vervallen', updated_at: new Date().toISOString(), updated_by: actor }).eq('id', id).select('id');
  if (error) fail(error, 'price');
  return (data ?? []).length ? 'saved' : 'not_found';
}

export interface PriceMissInput { serviceCode: string | null; keyType: KeyType | null; make: string | null; model: string | null; year: number | null; reason: 'no_price' | 'unknown_service' }

/** Remember what could not be priced. Never fails the caller: the answer to the customer does not depend on it. */
export async function logPriceMiss(miss: PriceMissInput): Promise<void> {
  try {
    const { error } = await db().from('kfc_workshop_price_miss').insert({
      service_code: miss.serviceCode?.slice(0, 80) ?? null, key_type: miss.keyType, make: miss.make?.slice(0, 60) ?? null,
      model: miss.model?.slice(0, 80) ?? null, year: miss.year, reason: miss.reason,
    });
    if (error && !noTable(error)) console.error('[workshop price miss]', error.message);
  } catch (error) {
    console.error('[workshop price miss]', error);
  }
}

export interface PriceMiss { service_code: string | null; key_type: string | null; make: string | null; model: string | null; count: number; last_asked: string }

/** Questions without a price in the last 90 days, most asked first; one line per service, key and car. */
export async function listPriceMisses(): Promise<PriceMiss[]> {
  const { data, error } = await db().from('kfc_workshop_price_miss')
    .select('service_code, key_type, make, model, asked_at')
    .gte('asked_at', new Date(Date.now() - 90 * 86_400_000).toISOString()).order('asked_at', { ascending: false }).limit(1000);
  if (error) return noTable(error) ? [] : fail(error, 'price misses');
  const byKey = new Map<string, PriceMiss>();
  for (const row of data as { service_code: string | null; key_type: string | null; make: string | null; model: string | null; asked_at: string }[]) {
    const key = [row.service_code, row.key_type, row.make?.toLowerCase(), row.model?.toLowerCase()].join('|');
    const seen = byKey.get(key);
    if (seen) seen.count += 1;
    else byKey.set(key, { service_code: row.service_code, key_type: row.key_type, make: row.make, model: row.model, count: 1, last_asked: row.asked_at });
  }
  return [...byKey.values()].sort((a, b) => b.count - a.count || b.last_asked.localeCompare(a.last_asked)).slice(0, 50);
}

export interface PriceListView {
  /** false = the database has not had migration 0148 yet */
  ready: boolean;
  services: Pick<WorkshopService, 'code' | 'name_nl' | 'name_en' | 'active'>[];
  prices: PriceRow[];
  misses: PriceMiss[];
}

/** Everything the office price screen shows, for the page and for its API. */
export async function priceListView(): Promise<PriceListView> {
  const [settings, prices, misses] = await Promise.all([getWorkshopSettings(), listPrices(), listPriceMisses()]);
  return {
    ready: prices !== null,
    services: settings.services.map(({ code, name_nl, name_en, active }) => ({ code, name_nl, name_en, active })),
    prices: prices ?? [],
    misses,
  };
}

/** One VAT answer for every proposal that has none yet (the owner answers "incl. or excl." once). */
export async function setProposalVat(included: boolean, actor: string | null): Promise<void> {
  const { error } = await db().from('kfc_workshop_price')
    .update({ vat_included: included, updated_at: new Date().toISOString(), updated_by: actor })
    .eq('status', 'voorstel').is('vat_included', null);
  if (error) fail(error, 'price vat');
}

/** Confirm several proposals at once. A proposal without a VAT answer stays a proposal. */
export async function confirmPrices(ids: string[], actor: string | null): Promise<void> {
  if (!ids.length) return;
  const { error } = await db().from('kfc_workshop_price')
    .update({ status: 'bevestigd', updated_at: new Date().toISOString(), updated_by: actor })
    .in('id', ids).eq('status', 'voorstel').not('vat_included', 'is', null);
  if (error) fail(error, 'price confirm');
}
