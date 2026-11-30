import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { parseEcbCsv, pickRate } from '@/lib/ecbRates';

/*
 * Exchange rate for a purchase invoice (0150): units of the currency per 1 EUR, from the ECB.
 * Rates already fetched are kept in kfc_fx_rates. The ECB has no rate on weekends and holidays
 * (it answers 200 with an empty body), so the window is the 7 days up to the date. Nothing but
 * the currency and the dates is sent; no key. A failure gives null, never an exception: the user
 * then types the bank's rate.
 */

export interface FxRate { rate: number; rate_date: string; source: 'ecb' }

const minusDays = (date: string, days: number) => {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - days);
  return day.toISOString().slice(0, 10);
};

export async function rateFor(currency: string, date: string): Promise<FxRate | null> {
  if (!/^[A-Z]{3}$/.test(currency) || currency === 'EUR' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return null;
  const from = minusDays(date, 7);
  try {
    const db = createSupabaseAdminClient();
    const stored = await db.from('kfc_fx_rates').select('rate, rate_date').eq('currency', currency)
      .gte('rate_date', from).lte('rate_date', date).order('rate_date', { ascending: false }).limit(1).maybeSingle();
    const cached = !stored.error && stored.data ? { rate: Number(stored.data.rate), rate_date: stored.data.rate_date as string, source: 'ecb' as const } : null;
    // A stored rate of the day itself is final; an older one may predate a rate the ECB published since.
    if (cached && cached.rate_date === date) return cached;

    const url = `https://data-api.ecb.europa.eu/service/data/EXR/D.${currency}.EUR.SP00.A?startPeriod=${from}&endPeriod=${date}&format=csvdata`;
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!response?.ok) return cached;
    const rows = parseEcbCsv(await response.text());
    if (!rows.length) return cached;
    const fetchedAt = new Date().toISOString();
    await db.from('kfc_fx_rates').upsert(rows.map((row) => ({ currency, rate_date: row.date, rate: row.rate, source: 'ecb', fetched_at: fetchedAt })), { onConflict: 'currency,rate_date' });
    const picked = pickRate(rows, date);
    return picked ? { rate: picked.rate, rate_date: picked.date, source: 'ecb' } : cached;
  } catch {
    return null;
  }
}
