/*
 * The agenda's parts suggestion, run backwards over the calendar.
 *
 * A new appointment gets its parts suggested from the car: kenteken -> RDW ->
 * the articles listed for that car in kfc_article_fitments (partsForVehicle in
 * workshopStock.ts, the rule in workshopFitment.ts). The workshop's own
 * calendar lines never had that. This file gives every past line the same
 * answer: the car from its kenteken (RDW) or, without one, from the make,
 * model and year the line names; then the articles that rule lists for it,
 * kept to the kind of part the job asked for (a key job gets keys, not shells).
 *
 * What comes out is what the CRM would have suggested, not what was used: the
 * calendar does not record the part. Where several articles fit one job, each
 * is listed and the job is shared between them in `share`; nothing picks one.
 * "fits" is the rule's own word: the model is listed with both years and the
 * car falls between them. A line without a build year can only be "check".
 *
 * Pure: no database, no network. Runs in Node's type stripping for the tests.
 */
import { parseAgendaEntry } from './agendaEntryParse.ts';
import { modelNames } from './kfcChat/modelNames.ts';
import { norm } from './kfcChat/fitment.ts';
import { matchFitments, modelAliases, type FitmentRow } from './workshopFitment.ts';
import { BLADE, productStyle, type ProductStyle } from './workshopDemand.ts';
import { workshopCar, workshopJob, type JobKind } from './workshopHistory.ts';

export type UsagePart = 'key' | 'shell' | 'ignition';
export type ArticleStyle = ProductStyle | 'ignition';

/** The kinds of job that take a part off the shelf, and which articles can be that part. */
const WANTS: Partial<Record<JobKind, { part: UsagePart; styles: ArticleStyle[] }>> = {
  sleutel_ab: { part: 'key', styles: ['remote', 'keyless'] },
  keyless: { part: 'key', styles: ['keyless'] },
  sleutel_zonder_ab: { part: 'key', styles: ['transponder'] },
  sleutel: { part: 'key', styles: ['remote', 'keyless', 'transponder'] },
  behuizing: { part: 'shell', styles: ['shell'] },
  contactslot: { part: 'ignition', styles: ['ignition'] },
};

/** The names an ignition lock goes by in the article list (workshopStock.ts finds them the same way). */
const IGNITION = /contact\s?slot|slotset|ignition|cilinder|cylinder/i;

/**
 * What an article is, from its product profile when it has one, else from its
 * name. Null: not a part a job takes (software, cables, tools), or not told.
 */
export function articleStyle(article: { name: string }, profile?: { kind: string; specs: [string, string][] } | null): ArticleStyle | null {
  if (IGNITION.test(article.name)) return 'ignition';
  // A loose key blade is a part of a key: no job is done with it alone.
  if (BLADE.test(article.name)) return null;
  if (profile) return productStyle(profile);
  const name = article.name.toLowerCase();
  if (/behuizing|sleutelhuis|\bcase\b|\bshell\b|\bcover\b/.test(name)) return 'shell';
  if (/keyless|smart ?key|keycard|sleutelkaart/.test(name)) return 'keyless';
  if (/transponder ?(sleutel|key)|sleutel zonder/.test(name)) return 'transponder';
  if (/klapsleutel|afstandsbediening|remote|knops?\b|knoppen|\bbtn\b|button/.test(name)) return 'remote';
  return null;
}

export interface PlateCar { make: string; model: string; year: number }
export interface UsageArticle { code: string; name: string; category: string; style: ArticleStyle | null }
export interface UsageLine { starts_at: string; title: string }

export const plateKey = (plate: string) => plate.replace(/[^A-Za-z0-9]/g, '').toUpperCase();

/** The kentekens a calendar line names, as the RDW writes them. */
export function linePlates(title: string): string[] {
  return [...new Set(parseAgendaEntry(title).plates.map(plateKey).filter((plate) => plate.length >= 4 && plate.length <= 8))];
}

export interface JobCar { make: string; model: string; year: number; source: 'plate' | 'text' }

/**
 * The car of a line: by kenteken when the RDW knows it, else the make and
 * model the line names (year 0 when it names none). Null: no car to go by.
 */
export function jobCar(title: string, plateCars: ReadonlyMap<string, PlateCar>): JobCar | null {
  for (const plate of linePlates(title)) {
    const car = plateCars.get(plate);
    if (car?.make && car.model) return { ...car, source: 'plate' };
  }
  const job = workshopJob(title);
  return job?.make && job.model ? { make: job.make, model: job.model, year: job.year ?? 0, source: 'text' } : null;
}

export type UsageVerdict = 'fits' | 'check' | 'none';

export interface UsageGroup {
  make: string;
  model: string;
  part: UsagePart;
  /** Build years of the cars in this group; null when no line gave one. */
  yearFrom: number | null;
  yearTo: number | null;
  jobs: number;
  /** Of which in the last 365 days. */
  recent: number;
  kinds: Partial<Record<JobKind, number>>;
  /** fits: the articles are listed for these cars. check: listed for the model, years open. none: nothing listed. */
  verdict: UsageVerdict;
  /** Article codes, the same for every job in the group. */
  articles: string[];
}

export interface UsageArticleRow {
  code: string;
  /** Jobs this article is listed for ("fits"), and those of the last 365 days. */
  fits: number;
  recentFits: number;
  /** The same jobs, each shared between the articles that fit it. */
  share: number;
  recentShare: number;
  /** Jobs where it may fit but the years could not settle it. */
  check: number;
  recentCheck: number;
  /** The cars it was suggested for most ("fits" first), at most five. */
  cars: { make: string; model: string; jobs: number }[];
}

export interface WorkshopUsage {
  /** Jobs up to today that take a part (key, shell, ignition lock). */
  jobs: number;
  /** How the car of those jobs was found. */
  byPlate: number;
  byText: number;
  noCar: number;
  /** Jobs with an article that fits, with only articles to check, with a car but no article. */
  suggested: number;
  toCheck: number;
  nothing: number;
  groups: UsageGroup[];
  /** How many groups there are in all (`groups` holds the largest). */
  groupCount: number;
  articles: UsageArticleRow[];
}

const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' });
const round = (value: number) => Math.round(value * 10) / 10;

/** How the car is shown and grouped: the calendar's own reading of make and model, else the RDW's words. */
function shownCar(car: JobCar): { make: string; model: string } {
  const known = workshopCar(`${car.make} ${car.model}`);
  if (known?.model) return { make: known.make, model: known.model };
  const title = (value: string) => value.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (letter) => letter.toUpperCase());
  return { make: known?.make ?? title(car.make), model: title(car.model) };
}

/**
 * Every calendar line -> what the agenda would have suggested for it.
 * `plateCars`: the RDW's answer per kenteken (plateKey), for the plates it knows.
 * `fitments`: kfc_article_fitments. `articles`: the articles those rows and the
 * ignition locks belong to, with what kind of part each is.
 */
export function workshopUsage(
  lines: UsageLine[], today: string, plateCars: ReadonlyMap<string, PlateCar>,
  fitments: FitmentRow[], articles: UsageArticle[], groupLimit = 1500,
): WorkshopUsage {
  const recentFrom = new Date(Date.parse(`${today}T12:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10);
  const byCode = new Map(articles.map((article) => [article.code, article]));
  const fitmentsByMake = new Map<string, FitmentRow[]>();
  for (const row of fitments) {
    const make = norm(row.make);
    if (!fitmentsByMake.has(make)) fitmentsByMake.set(make, []);
    fitmentsByMake.get(make)!.push(row);
  }
  const ignition = articles.filter((article) => article.style === 'ignition');

  /* One answer per car and kind of part: thousands of lines, a few hundred cars. */
  const answers = new Map<string, { fits: string[]; check: string[] }>();
  function answer(car: JobCar, part: UsagePart, styles: ArticleStyle[]) {
    const key = [norm(car.make), norm(car.model), car.year, styles.join()].join('|');
    const known = answers.get(key);
    if (known) return known;
    const verdicts = matchFitments(car, modelAliases(modelNames(car.make, car.model)), fitmentsByMake.get(norm(car.make)) ?? []);
    const fits: string[] = [];
    const check: string[] = [];
    for (const [code, verdict] of verdicts) {
      const style = byCode.get(code)?.style;
      if (style && styles.includes(style)) (verdict === 'fits' ? fits : check).push(code);
    }
    if (part === 'ignition') {
      // Ignition locks hardly carry a vehicle list: by name and make, to check, as the agenda form does.
      const make = norm(car.make).slice(0, 4);
      if (make.length >= 2) {
        for (const article of ignition) {
          if (fits.includes(article.code) || check.includes(article.code)) continue;
          if (norm(article.category).startsWith(make) || norm(article.name).includes(make)) check.push(article.code);
        }
      }
    }
    const result = { fits: fits.sort(), check: check.sort() };
    answers.set(key, result);
    return result;
  }

  const usage: WorkshopUsage = { jobs: 0, byPlate: 0, byText: 0, noCar: 0, suggested: 0, toCheck: 0, nothing: 0, groups: [], groupCount: 0, articles: [] };
  const groups = new Map<string, UsageGroup>();
  const rows = new Map<string, UsageArticleRow & { carCounts: Map<string, { make: string; model: string; jobs: number; fits: number }> }>();
  const row = (code: string) => {
    if (!rows.has(code)) rows.set(code, { code, fits: 0, recentFits: 0, share: 0, recentShare: 0, check: 0, recentCheck: 0, cars: [], carCounts: new Map() });
    return rows.get(code)!;
  };

  for (const line of lines) {
    if (Number.isNaN(Date.parse(line.starts_at))) continue;
    const day = dayFormat.format(new Date(line.starts_at));
    if (day > today) continue;
    const job = workshopJob(line.title);
    const wants = job && WANTS[job.kind];
    if (!job || !wants) continue;
    usage.jobs += 1;
    const car = jobCar(line.title, plateCars);
    if (!car) { usage.noCar += 1; continue; }
    if (car.source === 'plate') usage.byPlate += 1; else usage.byText += 1;
    const recent = day > recentFrom;
    const { fits, check } = answer(car, wants.part, wants.styles);
    const verdict: UsageVerdict = fits.length ? 'fits' : check.length ? 'check' : 'none';
    if (verdict === 'fits') usage.suggested += 1; else if (verdict === 'check') usage.toCheck += 1; else usage.nothing += 1;
    const shown = shownCar(car);
    const listed = verdict === 'fits' ? fits : check;

    const key = [shown.make, shown.model, wants.part, verdict, listed.join(',')].join('\u0000');
    if (!groups.has(key)) groups.set(key, { ...shown, part: wants.part, yearFrom: null, yearTo: null, jobs: 0, recent: 0, kinds: {}, verdict, articles: listed });
    const group = groups.get(key)!;
    group.jobs += 1;
    if (recent) group.recent += 1;
    group.kinds[job.kind] = (group.kinds[job.kind] ?? 0) + 1;
    if (car.year) {
      group.yearFrom = group.yearFrom === null ? car.year : Math.min(group.yearFrom, car.year);
      group.yearTo = group.yearTo === null ? car.year : Math.max(group.yearTo, car.year);
    }

    for (const code of listed) {
      const article = row(code);
      if (verdict === 'fits') {
        article.fits += 1; article.share += 1 / fits.length;
        if (recent) { article.recentFits += 1; article.recentShare += 1 / fits.length; }
      } else {
        article.check += 1;
        if (recent) article.recentCheck += 1;
      }
      const carKey = `${shown.make}\u0000${shown.model}`;
      if (!article.carCounts.has(carKey)) article.carCounts.set(carKey, { ...shown, jobs: 0, fits: 0 });
      const count = article.carCounts.get(carKey)!;
      count.jobs += 1;
      if (verdict === 'fits') count.fits += 1;
    }
  }

  const all = [...groups.values()].sort((a, b) => b.jobs - a.jobs || b.recent - a.recent
    || a.make.localeCompare(b.make, 'nl') || a.model.localeCompare(b.model, 'nl', { numeric: true }) || (a.yearFrom ?? 0) - (b.yearFrom ?? 0));
  usage.groupCount = all.length;
  usage.groups = all.slice(0, groupLimit);
  usage.articles = [...rows.values()].map(({ carCounts, ...article }) => ({
    ...article, share: round(article.share), recentShare: round(article.recentShare),
    cars: [...carCounts.values()].sort((a, b) => b.fits - a.fits || b.jobs - a.jobs || a.model.localeCompare(b.model, 'nl'))
      .slice(0, 5).map(({ make, model, jobs }) => ({ make, model, jobs })),
  })).sort((a, b) => b.recentShare - a.recentShare || b.share - a.share || b.recentCheck - a.recentCheck || b.check - a.check || a.code.localeCompare(b.code));
  return usage;
}
