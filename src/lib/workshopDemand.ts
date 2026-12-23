/*
 * What the workshop needs on the shelf, read from its own calendar.
 *
 * The order proposal (reorderAdvice in keyforcarsStock.ts) only knows what was
 * booked: counts, sales, issues. A key cut in the workshop is rarely booked as
 * an issue, so the cars the workshop sees most do not show up there at all.
 * This file lays the two side by side: per car model, how many key (or shell)
 * jobs the calendar holds for the last twelve months, which articles of the
 * stock list fit that car, and which catalogue products fit it but are not in
 * the stock list.
 *
 * It is a pointer, not a count. The calendar seldom says which year or which
 * of fifteen possible keys a car took, so demand is per car model and the
 * choice of article stays with the person who orders. Nothing is spread over
 * articles by guesswork.
 *
 * Pure: no database, no files. Runs in Node's type stripping for the tests.
 */
import { workshopCar, type JobKind, type WorkshopHistory } from './workshopHistory.ts';

export type DemandPart = 'key' | 'shell';
/** How a product is used: with remote, keyless, transponder only (no remote), or an empty shell. */
export type ProductStyle = 'remote' | 'keyless' | 'transponder' | 'shell';

const PART_OF_KIND: Partial<Record<JobKind, DemandPart>> = {
  sleutel_ab: 'key', sleutel_zonder_ab: 'key', keyless: 'key', sleutel: 'key', behuizing: 'shell',
};

/** What this file needs of a product profile (src/lib/productProfiles.ts). */
export interface DemandProduct {
  sku: string;
  name: string;
  /** facts.kind of the profile. */
  kind: string;
  specs: [string, string][];
  fits: { vehicle: string; from: number | null; to: number | null }[];
  /** Stock articles with this SKU; empty when the product is not in the stock list. */
  articles: string[];
}

/** A loose key blade, by its name. */
export const BLADE = /sleutelbaard|key ?blade|\bblade\d*\b|\bbaard\b/i;

/**
 * Key, shell, or nothing the workshop puts in a customer's hand (software,
 * cables, lock picks, garage remotes, loose circuit boards).
 */
export function productStyle(product: Pick<DemandProduct, 'kind' | 'specs'> & { name?: string }): ProductStyle | null {
  const spec = (name: string) => product.specs.find(([key]) => key === name)?.[1] ?? '';
  // A loose key blade is filed as a key in the catalogue; it is a part of one, no job is done with it alone.
  if (product.name && BLADE.test(product.name)) return null;
  if (product.kind === 'Behuizing') return 'shell';
  const remoteType = spec('Remote Key Type');
  if (/alarm|garage|pcb/i.test(remoteType)) return null;
  const remoteStyle = spec('Remote Style');
  if (/external|remote insert|^ir$|unknown/i.test(remoteStyle)) return null;
  if (product.kind === 'Transpondersleutel' || product.kind === 'Transponderchip') return 'transponder';
  if (/motorbike/i.test(spec('Transponder Key Style'))) return null;
  if (spec('Transponder Key Style')) return 'transponder';
  if (product.kind === 'Sleutel / afstandsbediening' || remoteStyle || remoteType) {
    return spec('Keyless Go') === 'Yes' ? 'keyless' : 'remote';
  }
  return null;
}

export interface DemandCandidate {
  sku: string;
  name: string;
  style: ProductStyle;
  /** Build years of this car the product fits; null where the catalogue leaves it open. */
  from: number | null;
  to: number | null;
  /** Stock articles with this SKU; empty for a catalogue product outside the stock list. */
  articles: string[];
}

export interface DemandRow {
  make: string;
  model: string;
  part: DemandPart;
  /** Jobs in the last 365 days, and after today. */
  recent: number;
  planned: number;
  /** The recent jobs by kind, as the calendar line named them. */
  kinds: Partial<Record<JobKind, number>>;
  /** Products that fit this car and are in the stock list. */
  inStock: DemandCandidate[];
  /** Products that fit but are not in the stock list: the first few, and how many in all. */
  catalogue: DemandCandidate[];
  catalogueCount: number;
}

export interface WorkshopDemand {
  /** Key and shell jobs of the last 365 days: all, and those whose line names make and model. */
  jobs: number;
  named: number;
  rows: DemandRow[];
}

const carKey = (make: string, model: string) => `${make}\u0000${model}`;

/** The catalogue writes "Opel/Vauxhall Movano" and "Vauxhall Vivaro": the same cars as Opel's. */
const catalogueCar = (vehicle: string) => workshopCar(vehicle.replace(/^(opel\s*\/\s*)?vauxhall\b/i, 'Opel'));

/** Every product -> the car models it fits, by the same reading of make and model as the calendar lines get. */
export function productCars(products: DemandProduct[]): Map<string, DemandCandidate[]> {
  const cars = new Map<string, DemandCandidate[]>();
  for (const product of products) {
    const style = productStyle(product);
    if (!style) continue;
    const mine = new Map<string, DemandCandidate>();
    for (const fit of product.fits) {
      // Notes in the vehicle list ("OPMERKING: ...") are long sentences, not cars.
      if (!fit.vehicle || fit.vehicle.length > 60) continue;
      const car = catalogueCar(fit.vehicle);
      if (!car?.model) continue;
      const key = carKey(car.make, car.model);
      const seen = mine.get(key);
      if (!seen) { mine.set(key, { sku: product.sku, name: product.name, style, from: fit.from, to: fit.to, articles: product.articles }); continue; }
      // Several lines for one model (Clio III, Clio IV): the widest range; an open end stays open.
      seen.from = seen.from === null || fit.from === null ? null : Math.min(seen.from, fit.from);
      seen.to = seen.to === null || fit.to === null ? null : Math.max(seen.to, fit.to);
    }
    for (const [key, candidate] of mine) {
      if (!cars.has(key)) cars.set(key, []);
      cars.get(key)!.push(candidate);
    }
  }
  return cars;
}

const sum = (counts: Partial<Record<JobKind, number>>, part: DemandPart) =>
  Object.entries(counts).reduce((total, [kind, count]) => total + (PART_OF_KIND[kind as JobKind] === part ? count ?? 0 : 0), 0);

/**
 * The history (workshopHistory, at least the last year and what is planned)
 * and the catalogue -> one row per car model and part with jobs in the last
 * twelve months or planned. Most demand first.
 */
export function workshopDemand(history: WorkshopHistory, products: DemandProduct[], catalogueLimit = 8): WorkshopDemand {
  const cars = productCars(products);
  const demand: WorkshopDemand = { jobs: 0, named: 0, rows: [] };
  for (const make of history.makes) {
    for (const model of make.models) {
      for (const part of ['key', 'shell'] as const) {
        const recent = sum(model.recentKinds, part);
        const planned = sum(model.plannedKinds, part);
        demand.jobs += recent;
        if (!make.make || !model.model || recent + planned === 0) continue;
        demand.named += recent;
        const fitting = (cars.get(carKey(make.make, model.model)) ?? []).filter((candidate) => (candidate.style === 'shell') === (part === 'shell'));
        const bySku = (a: DemandCandidate, b: DemandCandidate) => a.sku.localeCompare(b.sku, 'en', { numeric: true });
        const catalogue = fitting.filter((candidate) => !candidate.articles.length).sort(bySku);
        const kinds = Object.fromEntries(Object.entries(model.recentKinds).filter(([kind]) => PART_OF_KIND[kind as JobKind] === part));
        demand.rows.push({
          make: make.make, model: model.model, part, recent, planned, kinds,
          inStock: fitting.filter((candidate) => candidate.articles.length).sort(bySku),
          catalogue: catalogue.slice(0, catalogueLimit), catalogueCount: catalogue.length,
        });
      }
    }
  }
  demand.rows.sort((a, b) => b.recent - a.recent || b.planned - a.planned || a.make.localeCompare(b.make, 'nl') || a.model.localeCompare(b.model, 'nl', { numeric: true }) || a.part.localeCompare(b.part));
  return demand;
}

/* ── against the stock count ──────────────────────────────────────────── */

/**
 * missing: no article in the stock list fits this car.
 * uncounted: articles fit, none was ever counted.
 * short: what was counted is less than the jobs expected in the period.
 */
export type DemandStatus = 'missing' | 'uncounted' | 'short' | 'ok';

export interface DemandCheck {
  status: DemandStatus;
  /** Jobs expected during lead time plus cover, at last year's pace. */
  need: number;
  /** Pieces expected on the shelf over the counted articles that fit; null when none was counted. */
  have: number | null;
  /** How many of the fitting stock articles have a count. */
  counted: number;
  articles: number;
}

/**
 * One demand row against the stock. `stockOf` gives the expected quantity of a
 * stock article, null when it was never counted (ReorderLine.expected).
 * The need is last year's pace over the days the order proposal covers; one
 * job takes one piece.
 */
export function demandCheck(row: DemandRow, stockOf: (article: string) => number | null, days: number): DemandCheck {
  const articles = row.inStock.flatMap((candidate) => candidate.articles);
  const counts = articles.map(stockOf).filter((quantity): quantity is number => quantity !== null);
  // Planned jobs are part of that pace, not on top of it; they only raise the need when there are more of them.
  const need = Math.max(Math.ceil(row.recent * days / 365), row.planned);
  const have = counts.length ? counts.reduce((total, quantity) => total + quantity, 0) : null;
  const status: DemandStatus = !articles.length ? 'missing' : have === null ? 'uncounted' : have < need ? 'short' : 'ok';
  return { status, need, have, counted: counts.length, articles: articles.length };
}
