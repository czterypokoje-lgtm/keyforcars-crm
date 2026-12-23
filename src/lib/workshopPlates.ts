/*
 * Many kentekens at once from the RDW open data, for the calendar history
 * (src/lib/workshopUsage.ts). Same dataset and fields as the single lookup in
 * kfcChat/rdw.ts; here the plates go in groups in one "kenteken in (...)"
 * question, so two thousand plates cost a few dozen requests instead of two
 * thousand.
 *
 * Nothing is stored or logged: the answers live in Next's fetch cache for a
 * day. The groups are cut by the plate's first character and then by fixed
 * steps, so a new plate changes one group and the others stay cached.
 */
import type { PlateCar } from './workshopUsage.ts';

const RDW_URL = 'https://opendata.rdw.nl/resource/m9d7-ebf2.json';
const PLATE = /^[A-Z0-9]{4,8}$/;

/** Sorted, valid plates -> groups of at most `size`, the same groups for the same plates. */
export function plateBatches(plates: Iterable<string>, size = 100): string[][] {
  const byFirst = new Map<string, string[]>();
  for (const plate of new Set(plates)) {
    if (!PLATE.test(plate)) continue;
    if (!byFirst.has(plate[0])) byFirst.set(plate[0], []);
    byFirst.get(plate[0])!.push(plate);
  }
  const batches: string[][] = [];
  for (const first of [...byFirst.keys()].sort()) {
    const group = byFirst.get(first)!.sort();
    for (let at = 0; at < group.length; at += size) batches.push(group.slice(at, at + size));
  }
  return batches;
}

/** The question for one group. Plates are letters and digits only (plateBatches), so nothing needs quoting. */
export function rdwBatchUrl(batch: string[]): string {
  const query = new URLSearchParams({
    $select: 'kenteken,merk,handelsbenaming,datum_eerste_toelating',
    $where: `kenteken in(${batch.map((plate) => `'${plate}'`).join(',')})`,
    $limit: String(batch.length + 10),
  });
  return `${RDW_URL}?${query}`;
}

/** The RDW's rows -> a car per plate. A row without a make is no answer. */
export function rdwCars(rows: unknown): Map<string, PlateCar> {
  const cars = new Map<string, PlateCar>();
  if (!Array.isArray(rows)) return cars;
  for (const row of rows as { kenteken?: unknown; merk?: unknown; handelsbenaming?: unknown; datum_eerste_toelating?: unknown }[]) {
    if (typeof row?.kenteken !== 'string' || typeof row.merk !== 'string' || !row.merk.trim()) continue;
    cars.set(row.kenteken.toUpperCase(), {
      make: row.merk.trim(),
      model: typeof row.handelsbenaming === 'string' ? row.handelsbenaming.trim() : '',
      year: Number(String(row.datum_eerste_toelating ?? '').slice(0, 4)) || 0,
    });
  }
  return cars;
}

export interface PlateLookup {
  cars: Map<string, PlateCar>;
  /** Plates asked, and plates in a group the RDW did not answer for (unreachable, refused). */
  asked: number;
  unanswered: number;
}

type Fetch = (url: string, init: { headers?: Record<string, string>; signal: AbortSignal; next: { revalidate: number } }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * Looks the plates up, a few groups at a time. A group that fails leaves its
 * plates unknown (counted in `unanswered`); it never fails the whole lookup,
 * because the history still has the cars the lines name in words.
 */
export async function lookupPlatesRdw(plates: Iterable<string>, token: string | undefined, fetcher: Fetch, parallel = 4): Promise<PlateLookup> {
  const batches = plateBatches(plates);
  const result: PlateLookup = { cars: new Map(), asked: batches.reduce((sum, batch) => sum + batch.length, 0), unanswered: 0 };
  let next = 0;
  async function worker() {
    while (next < batches.length) {
      const batch = batches[next];
      next += 1;
      try {
        const response = await fetcher(rdwBatchUrl(batch), {
          headers: token ? { 'X-App-Token': token } : undefined,
          signal: AbortSignal.timeout(8000),
          next: { revalidate: 86_400 },
        });
        if (!response.ok) { result.unanswered += batch.length; continue; }
        for (const [plate, car] of rdwCars(await response.json())) result.cars.set(plate, car);
      } catch {
        result.unanswered += batch.length;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallel, batches.length) }, worker));
  return result;
}
