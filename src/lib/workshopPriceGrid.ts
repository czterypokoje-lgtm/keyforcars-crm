import { carKey, makeKey, pickPrice, type KeyType, type PriceRow } from './workshopPriceRule.ts';
import type { VehicleMake } from './workshopVehicles.ts';

/*
 * The price list as a grid per make: a row per model (and per range of years
 * under it), a column per kind of key. Pure, so the screen and the tests agree
 * on which price row belongs in which cell and what a cell without its own
 * price falls back to. The fallback comes from pickPrice, the rule the agent
 * uses, so the grey price in an empty cell is what a customer would hear.
 */

export interface Spot {
  serviceCode: string; keyType: KeyType | null; make: string | null; model: string | null;
  fromYear: number | null; toYear: number | null;
}
export interface Cell { own: PriceRow | null; inherited: PriceRow | null }

const sameName = (a: string | null, b: string | null, key: (s: string) => string) => (a == null || b == null ? a == null && b == null : key(a) === key(b));
const hasYears = (r: Pick<PriceRow, 'from_year' | 'to_year'>) => r.from_year != null || r.to_year != null;

/** The row that is exactly this cell, and otherwise the row its price comes from. Retired rows never count. */
export function cellOf(rows: PriceRow[], spot: Spot): Cell {
  const live = rows.filter((r) => r.status !== 'vervallen' && r.service_code === spot.serviceCode);
  const own = live.find((r) => r.key_type === spot.keyType && sameName(r.make, spot.make, makeKey) && sameName(r.model, spot.model, carKey)
    && r.from_year === spot.fromYear && r.to_year === spot.toYear) ?? null;
  if (own) return { own, inherited: null };
  const spotYears = spot.fromYear != null || spot.toYear != null;
  // Only rows that ask for nothing this cell leaves open: the general row never borrows from a make.
  const usable = live.filter((r) => (!r.key_type || spot.keyType) && (!r.make || spot.make) && (!r.model || spot.model) && (!hasYears(r) || spotYears));
  const answer = pickPrice(usable, { serviceCode: spot.serviceCode, keyType: spot.keyType, make: spot.make, model: spot.model, year: spot.fromYear ?? spot.toYear });
  return { own: null, inherited: answer.result === 'price' ? answer.row : null };
}

/** The template's makes plus every make that has a price row and is not in the template. */
export function gridMakes(rows: PriceRow[], template: VehicleMake[]): string[] {
  const seen = new Set(template.map((m) => makeKey(m.make)));
  const extra: string[] = [];
  for (const r of rows) {
    if (!r.make || r.status === 'vervallen' || seen.has(makeKey(r.make))) continue;
    seen.add(makeKey(r.make));
    extra.push(r.make);
  }
  return [...template.map((m) => m.make), ...extra].sort((a, b) => a.localeCompare(b, 'nl'));
}

/** The template's models for a make plus the models that have a price row for this service. */
export function gridModels(rows: PriceRow[], serviceCode: string, make: string, template: VehicleMake[]): string[] {
  const models = [...(template.find((m) => makeKey(m.make) === makeKey(make))?.models ?? [])];
  const seen = new Set(models.map(carKey));
  for (const r of rows) {
    if (r.status === 'vervallen' || r.service_code !== serviceCode || !r.make || !r.model || makeKey(r.make) !== makeKey(make) || seen.has(carKey(r.model))) continue;
    seen.add(carKey(r.model));
    models.push(r.model);
  }
  return models.sort((a, b) => a.localeCompare(b, 'nl', { numeric: true }));
}

export type YearSpan = [from: number | null, to: number | null];

/** The ranges of years that have a price row for this car, oldest first. */
export function yearSpans(rows: PriceRow[], serviceCode: string, make: string | null, model: string | null): YearSpan[] {
  const spans = new Map<string, YearSpan>();
  for (const r of rows) {
    if (r.status === 'vervallen' || r.service_code !== serviceCode || !hasYears(r) || !sameName(r.make, make, makeKey) || !sameName(r.model, model, carKey)) continue;
    spans.set(`${r.from_year}-${r.to_year}`, [r.from_year, r.to_year]);
  }
  return [...spans.values()].sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 9999) - (b[1] ?? 9999));
}

/** How many price rows each make has for a service, by makeKey; the general rows count under ''. */
export function makeCounts(rows: PriceRow[], serviceCode: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of rows) {
    if (r.status === 'vervallen' || r.service_code !== serviceCode) continue;
    const key = r.make ? makeKey(r.make) : '';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
