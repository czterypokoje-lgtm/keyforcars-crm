import type { Fitment } from './catalog';

export type Verdict = 'fits' | 'no' | 'unknown';

export interface CarSpec {
  chips: string[];
  blades: string[];
  frequencies: string[];
}

export const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''); // RDW says SKODA, we say Škoda

/**
 * Does this part fit this car?
 *
 * Only the supplier's own fitment list can say "fits", and only when it states
 * both a first and a last year and the car falls between them. A car that is
 * missing from our data is "unknown", never a yes — the widget used to confirm
 * any car it knew nothing about, which was most of them.
 *
 * A list entry without years is "unknown" too. "Fiat Ducato" with no years
 * confirmed every Ducato ever built for a key that fits one generation, and a
 * key that has been cut cannot come back. A known chip, blade or frequency that
 * contradicts the part is a "no".
 */
export function fitmentVerdict(
  car: { make: string; model: string; year: number },
  fitment: Fitment[],
  part: { chip?: string | null; blade?: string | null; frequency?: string | null },
  spec?: CarSpec
): Verdict {
  const make = norm(car.make);
  const model = norm(car.model);
  const listed = fitment.filter((f) => norm(f.make) === make && f.model);
  const sameModel = listed.filter((f) => {
    const m = norm(f.model);
    // Prefix, not substring: Mazda "3" must not match a CX-3.
    return m && (model.startsWith(m) || m.startsWith(model));
  });
  // A missing year (0, 9999 or null) means "not stated" for that end only.
  const hasFrom = (f: Fitment) => f.from > 0;
  const hasTo = (f: Fitment) => Boolean(f.to) && f.to < 9999;
  const yearOk = (f: Fitment) =>
    car.year >= (hasFrom(f) ? f.from : 0) && car.year <= (hasTo(f) ? f.to : Infinity);
  if (car.year && sameModel.some((f) => hasFrom(f) && hasTo(f) && yearOk(f))) return 'fits';

  if (spec) {
    if (part.chip && spec.chips.length && !spec.chips.includes(part.chip)) return 'no';
    if (part.blade && spec.blades.length && !spec.blades.includes(part.blade)) return 'no';
    if (part.frequency && spec.frequencies.length && !spec.frequencies.includes(part.frequency)) return 'no';
  }
  // The model is listed but the years cannot settle it: ask, do not guess.
  if (sameModel.length && (!car.year || sameModel.some(yearOk))) return 'unknown';
  // Listed for this make, but for other models or other years only.
  if (listed.length) return 'no';
  return 'unknown';
}
