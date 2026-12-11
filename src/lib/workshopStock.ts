import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { fetchAll, StockError } from '@/lib/kfcInventory';
import { lookupPlateRdw } from '@/lib/kfcChat/rdw';
import { modelNames } from '@/lib/kfcChat/tools';
import { norm } from '@/lib/kfcChat/fitment';
import { matchFitments, modelAliases, type FitmentRow, type PartVerdict } from '@/lib/workshopFitment';

/*
 * Parts on a workshop appointment (migration 0165): suggestions by car,
 * reservation when booked, a werkplaats sale when afgerond. Every stock rule
 * lives in the database; this file reads, and turns RPC errors into Dutch.
 * Prices in cents incl. VAT, like kfc_articles.sale_price_cents.
 */

const db = () => createSupabaseAdminClient();

export interface Part {
  code: string; name: string; sku: string; available: number;
  sale_price_cents: number | null; cost_cents: number | null; verdict?: PartVerdict;
}
export interface Car { plate: string | null; make: string; model: string; year: number }
export interface StockLine {
  id: string; article_code: string; name: string; sku: string; quantity: number;
  unit_price_cents: number | null; state: 'reserved' | 'used' | 'released';
}
export interface NewLine { id: string; article_code: string; quantity: number; unit_price_cents: number | null }

const MESSAGES: Record<string, [string, number]> = {
  KFC_INSUFFICIENT: ['Niet genoeg vrije voorraad in het magazijn.', 409],
  KFC_JOB_CLOSED: ['Deze afspraak is al afgerond of geannuleerd.', 409],
  KFC_RESERVATION_MISMATCH: ['Deze regel bestaat al met andere gegevens; vernieuw het scherm.', 409],
  KFC_RESERVATION_CLOSED: ['Deze regel is al gebruikt.', 409],
  KFC_NO_RESERVATION: ['Regel niet gevonden.', 404],
  KFC_NO_APPOINTMENT: ['Afspraak niet gevonden.', 404],
  KFC_UNKNOWN_ARTICLE: ['Onbekend artikel.', 400],
  KFC_BAD_QUANTITY: ['Het aantal moet minstens 1 zijn.', 400],
  KFC_BAD_PRICE: ['De prijs kan niet negatief zijn.', 400],
  KFC_CENTRAL_STOCK_REQUIRED: ['Een artikel ligt niet (genoeg) in één vak van het magazijn: boek het eerst terug of verplaats het.', 409],
  KFC_APPOINTMENT_STOCK_OPEN: ['Er staan nog gereserveerde onderdelen op deze afspraak.', 409],
};

function rpcError(error: { message: string }): StockError {
  for (const [code, [message, status]] of Object.entries(MESSAGES)) {
    if (error.message.includes(code)) {
      const article = code === 'KFC_CENTRAL_STOCK_REQUIRED' ? /KFC_CENTRAL_STOCK_REQUIRED: (\S+)/.exec(error.message)?.[1] : null;
      return new StockError(article ? `${message} (${article})` : message, status);
    }
  }
  return new StockError(`Voorraad boeken mislukt: ${error.message}`, 500);
}

type ArticleRow = { code: string; name: string; sku: string; sale_price_cents: number | null; purchase_price_cents: number | null; avg_cost_cents: number | null };
const ARTICLE = 'code, name, sku, sale_price_cents, purchase_price_cents, avg_cost_cents';

async function withStock(articles: ArticleRow[], verdicts?: Map<string, PartVerdict>): Promise<Part[]> {
  if (!articles.length) return [];
  // ponytail: kfc_stock_position aggregates the ledger per call; fine for a few dozen codes, use stockDelta's per-article reads if it gets slow.
  const { data, error } = await db().from('kfc_stock_position').select('article_code, available').in('article_code', articles.map((a) => a.code));
  if (error) throw new StockError(`Voorraad lezen mislukt: ${error.message}`, 500);
  const available = new Map((data as { article_code: string; available: number }[]).map((r) => [r.article_code, Number(r.available)]));
  return articles.map((a) => ({
    code: a.code, name: a.name, sku: a.sku, available: available.get(a.code) ?? 0, sale_price_cents: a.sale_price_cents,
    cost_cents: a.avg_cost_cents != null ? Math.round(Number(a.avg_cost_cents)) : a.purchase_price_cents,
    ...(verdicts ? { verdict: verdicts.get(a.code) } : {}),
  }));
}

/*
 * Ignition locks hardly carry a fitment list (1 of ~108 on 11 Dec), so for a
 * contactslot job they are found by name plus the car's make (name or the
 * make-named category), always as "check".
 */
const IGNITION_NAMES = ['contactslot', 'contact slot', 'slotset', 'ignition', 'cilinder', 'cylinder'];

async function ignitionParts(make: string): Promise<string[]> {
  const key = norm(make).slice(0, 4);
  if (key.length < 2) return [];
  const { data, error } = await db().from('kfc_articles').select('code')
    .or(IGNITION_NAMES.map((n) => `name.ilike.*${n}*`).join(','))
    .or(`category.ilike.${key}*,name.ilike.*${key}*`)
    .limit(40);
  if (error) throw new StockError(`Artikelen lezen mislukt: ${error.message}`, 500);
  return (data as { code: string }[]).map((r) => r.code);
}

/** Kenteken (RDW) or make/model/year → the car and the articles listed for it, fitting and in stock first. */
export async function partsForVehicle(input: { plate?: string | null; make?: string | null; model?: string | null; year?: number | null; service?: string | null }):
  Promise<{ status: 'ok' | 'plate_not_found' | 'plate_invalid' | 'plate_unavailable' | 'need_car'; car: Car | null; parts: Part[] }> {
  let car: Car;
  if (input.plate) {
    const found = await lookupPlateRdw(input.plate);
    if (!found.ok) return { status: found.reason === 'not_found' ? 'plate_not_found' : found.reason === 'invalid' ? 'plate_invalid' : 'plate_unavailable', car: null, parts: [] };
    car = { plate: input.plate.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), make: found.make, model: found.model, year: found.year };
  } else if (input.make && input.model) {
    car = { plate: null, make: input.make, model: input.model, year: input.year ?? 0 };
  } else {
    return { status: 'need_car', car: null, parts: [] };
  }
  const prefix = norm(car.make).slice(0, 3);
  if (!prefix) return { status: 'need_car', car, parts: [] };
  // The prefix reaches "Citroën" from the RDW's "CITROEN"; matchFitments compares the whole make.
  const rows = await fetchAll<FitmentRow>((a, b) => db().from('kfc_article_fitments')
    .select('article_code, make, model, year_from, year_to').ilike('make', `${prefix}%`).order('article_code').range(a, b));
  const verdicts = matchFitments(car, modelAliases(modelNames(car.make, car.model)), rows);
  const ignition = new Set(input.service === 'contactslot' ? await ignitionParts(car.make) : []);
  for (const code of ignition) if (!verdicts.has(code)) verdicts.set(code, 'check');
  const codes = [...ignition, ...[...verdicts.keys()].filter((c) => !ignition.has(c))].slice(0, 200);
  if (!codes.length) return { status: 'ok', car, parts: [] };
  const { data, error } = await db().from('kfc_articles').select(ARTICLE).in('code', codes);
  if (error) throw new StockError(`Artikelen lezen mislukt: ${error.message}`, 500);
  const parts = await withStock(data as ArticleRow[], verdicts);
  // A contactslot job shows its locks first; then fitting, then in stock.
  parts.sort((a, b) => Number(ignition.has(b.code)) - Number(ignition.has(a.code)) || Number(b.verdict === 'fits') - Number(a.verdict === 'fits')
    || Number(b.available > 0) - Number(a.available > 0) || a.name.localeCompare(b.name));
  return { status: 'ok', car, parts: parts.slice(0, 40) };
}

/** Free search by code, SKU or name, for a part the fitment list does not name. */
export async function searchParts(query: string): Promise<Part[]> {
  const q = query.replace(/[%_*,()\\]/g, ' ').trim().slice(0, 60);
  if (q.length < 2) return [];
  const { data, error } = await db().from('kfc_articles').select(ARTICLE)
    .or(`code.ilike.*${q}*,sku.ilike.*${q}*,name.ilike.*${q}*`).order('name').limit(20);
  if (error) throw new StockError(`Artikelen lezen mislukt: ${error.message}`, 500);
  return withStock(data as ArticleRow[]);
}

export async function appointmentStock(appointmentId: string): Promise<StockLine[]> {
  const { data, error } = await db().from('kfc_job_stock')
    .select('id, article_code, quantity, unit_price_cents, state, created_at, kfc_articles (name, sku)')
    .eq('appointment_id', appointmentId).neq('state', 'released').order('created_at');
  if (error) throw new StockError(`Onderdelen lezen mislukt: ${error.message}`, 500);
  type Row = Omit<StockLine, 'name' | 'sku'> & { kfc_articles: { name: string; sku: string } | null };
  return (data as unknown as Row[]).map(({ kfc_articles: a, ...line }) => ({ ...line, name: a?.name ?? line.article_code, sku: a?.sku ?? '' }));
}

/** Reserve each line; one that fails does not undo the others. Returns the failures. */
export async function reserveStock(appointmentId: string, lines: NewLine[]): Promise<{ article_code: string; error: string }[]> {
  const failed: { article_code: string; error: string }[] = [];
  for (const line of lines) {
    const { error } = await db().rpc('kfc_reserve_appointment_stock', {
      p_id: line.id, p_appointment: appointmentId, p_article: line.article_code, p_quantity: line.quantity, p_unit_price_cents: line.unit_price_cents,
    });
    if (error) failed.push({ article_code: line.article_code, error: rpcError(error).message });
  }
  return failed;
}

export async function releaseStock(appointmentId: string, id: string): Promise<void> {
  const { error } = await db().rpc('kfc_release_appointment_stock', { p_id: id, p_appointment: appointmentId });
  if (error) throw rpcError(error);
}

/** Books the reserved parts out as a werkplaats sale and sets the appointment to afgerond. */
export async function completeAppointment(appointmentId: string, actor: string | null): Promise<'completed' | 'already' | 'cancelled'> {
  const { data, error } = await db().rpc('kfc_complete_appointment', { p_appointment: appointmentId, p_user: actor });
  if (error) throw rpcError(error);
  return data as 'completed' | 'already' | 'cancelled';
}

export async function saveKenteken(appointmentId: string, plate: string): Promise<void> {
  const { error } = await db().from('kfc_workshop_appointment').update({ kenteken: plate }).eq('id', appointmentId);
  if (error) throw new StockError(`Kenteken opslaan mislukt: ${error.message}`, 500);
}

/** Lines from a request body; null when any line is malformed. */
export function parseLines(value: unknown): NewLine[] | null {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 30) return null;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const lines: NewLine[] = [];
  for (const raw of value) {
    const r = raw as Record<string, unknown>;
    const quantity = Number(r?.quantity);
    const price = r?.unit_price_cents == null || r.unit_price_cents === '' ? null : Number(r.unit_price_cents);
    if (typeof r?.id !== 'string' || !uuid.test(r.id) || typeof r.article_code !== 'string' || !r.article_code || r.article_code.length > 60
      || !Number.isInteger(quantity) || quantity < 1 || quantity > 99 || (price !== null && (!Number.isInteger(price) || price < 0 || price > 10_000_000))) return null;
    lines.push({ id: r.id, article_code: r.article_code, quantity, unit_price_cents: price });
  }
  return lines;
}

export const cleanPlate = (value: unknown): string | null => {
  const plate = typeof value === 'string' ? value.replace(/[^A-Za-z0-9]/g, '').toUpperCase() : '';
  return plate.length >= 4 && plate.length <= 8 ? plate : null;
};
