import { parseAgendaEntry } from './agendaEntryParse.ts';
import { VEHICLE_MAKES } from './workshopVehicles.ts';

/*
 * What the workshop did, read from the calendar lines it wrote itself
 * (kfc_workshop_external_event, the Google Calendar that KeyForCars kept for
 * years): per make, model and kind of job, per year.
 *
 * The lines are free text ("15 uur seat alhambra 2009 met ab 135,-"), so this
 * is a count of what the lines say, not a sales ledger:
 *   - a line counts once, whatever it says about "2x";
 *   - the kind of job is taken from plain words (ab, zonder ab, keyless,
 *     behuizing, contactslot, nakijken ...); a line that only says "sleutel"
 *     stays "sleutel, soort niet genoemd" instead of being guessed into a kind;
 *   - a car is a make this file knows plus a model from the curated lineups
 *     (workshopVehicles.ts); anything else stays "model niet genoemd".
 * The screen says so. Nothing personal leaves this file: no names, phone
 * numbers or plates, only counts.
 *
 * Pure: used by the page, the stock proposal and the unit test.
 */

export const JOB_KINDS = ['sleutel_ab', 'sleutel_zonder_ab', 'keyless', 'sleutel', 'behuizing', 'contactslot', 'slot', 'reparatie', 'overig'] as const;
export type JobKind = typeof JOB_KINDS[number];
/** The kinds that mean a new key (or its housing) was handed over: what the stock has to supply. */
export const PART_KINDS: readonly JobKind[] = ['sleutel_ab', 'sleutel_zonder_ab', 'keyless', 'sleutel', 'behuizing'];

export const JOB_KIND_LABELS: Record<JobKind, [nl: string, en: string]> = {
  sleutel_ab: ['Sleutel met afstandsbediening', 'Key with remote'],
  sleutel_zonder_ab: ['Sleutel zonder afstandsbediening', 'Key without remote'],
  keyless: ['Keyless / smart key', 'Keyless / smart key'],
  sleutel: ['Sleutel, soort niet genoemd', 'Key, kind not stated'],
  behuizing: ['Behuizing', 'Key shell'],
  contactslot: ['Contactslot / stuurslot', 'Ignition / steering lock'],
  slot: ['Deurslot / cilinder', 'Door lock / cylinder'],
  reparatie: ['Reparatie / nakijken', 'Repair / check'],
  overig: ['Overig / niet genoemd', 'Other / not stated'],
};

const has = (text: string, pattern: RegExp) => pattern.test(text);
const WORD = (source: string) => new RegExp(`(?<![\\p{L}\\d])(?:${source})(?![\\p{L}\\d])`, 'iu');
const KEYLESS = WORD('key ?less|keyles|smart ?key|key ?card|sleutelkaart|kaartsleutel|handsfree|keyless ?go');
const WITHOUT_REMOTE = WORD('zonder (?:ab|afstandsbediening|afstandbediening|remote)|z\\.? ?ab|transpondersleutel|startsleutel');
const WITH_REMOTE = WORD('ab|afstandsbediening|afstandbediening|klapsleutel|remote|remotes');
const KEY = WORD('sleutel|sleutels|sleuteltje|key|keys|reservesleutel');
const SHELL = WORD('behuizing|behuizingen|sleutelhuis|sleutelbehuizing');
const IGNITION = WORD('contactslot|contactsloten|contslot|contact slot|stuurslot|startslot|contactschakelaar');
const LOCK = WORD('deurslot|deursloten|slot|sloten|cilinder|cilinders|portierslot|kofferslot|tankslot|tankdop');
/** The line is about something that already exists and misbehaves. */
const TROUBLE = WORD('nakijken|kijken|checken|check|controleren|diagnose|diag|reparatie|reparaties|repareren|rep|storing|defect|kapot|garantie|werkt niet|werken niet|doet het niet|doet niks|waterschade|uitlezen|testen');
/** ... unless it also asks for a new one. */
const NEW_ONE = WORD('bij|bijmaken|erbij|extra|nieuwe|nieuw|reserve|maken|inleren|aanmelden|\\d ?x|\\d sleutels?');

/** The kind of job a calendar line describes, from its own words. */
export function jobKind(work: string): JobKind {
  const text = work.replace(/\s+/g, ' ');
  if (has(text, IGNITION)) return 'contactslot';
  const key = has(text, KEY);
  const remoteWord = has(text, WITH_REMOTE);
  const aboutKey = key || remoteWord || has(text, KEYLESS) || has(text, WITHOUT_REMOTE);
  if (has(text, TROUBLE) && !(aboutKey && has(text, NEW_ONE))) return 'reparatie';
  if (has(text, KEYLESS)) return 'keyless';
  if (has(text, WITHOUT_REMOTE)) return 'sleutel_zonder_ab';
  if (remoteWord) return 'sleutel_ab';
  if (key) return 'sleutel';
  if (has(text, SHELL)) return 'behuizing';
  if (has(text, LOCK)) return 'slot';
  return 'overig';
}

/* ── cars ─────────────────────────────────────────────────────────────── */

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** How the calendar names a make -> the make as the price list and the catalogue write it. */
const MAKE_ALIASES: Record<string, string> = {
  vw: 'Volkswagen', volkswagen: 'Volkswagen', mercedes: 'Mercedes-Benz', mercedesbenz: 'Mercedes-Benz', citroen: 'Citroën',
  rangerover: 'Land Rover', landrover: 'Land Rover', alfa: 'Alfa Romeo', alfaromeo: 'Alfa Romeo', infinity: 'Infiniti',
  mitsu: 'Mitsubishi', chevy: 'Chevrolet', chrystler: 'Chrysler', hundai: 'Hyundai', hyunday: 'Hyundai', volkswagon: 'Volkswagen',
  mercedez: 'Mercedes-Benz', benz: 'Mercedes-Benz', pugeot: 'Peugeot', peugot: 'Peugeot', citreon: 'Citroën', renauld: 'Renault', toyoto: 'Toyota',
};
/** Markers staff put in front of a line ("R Fiat Panda", "R/B Opel Corsa"): not part of the car. */
const MARKER = /^(?:[A-Z]|[A-Z]\/[A-Z])\)?$/;
const MAKES = new Map<string, { make: string; models: { key: string; model: string }[] }>();
for (const { make, models } of VEHICLE_MAKES) {
  MAKES.set(fold(make), { make, models: models.map((model) => ({ key: fold(model), model })).sort((a, b) => b.key.length - a.key.length) });
}
/** Makes the workshop sees that the lineups do not list: counted by make, without models. */
for (const make of ['Maxus', 'MAN', 'DAF', 'Piaggio', 'Aixam', 'Ligier', 'Microcar', 'Harley Davidson', 'Yamaha', 'Kawasaki', 'Ducati', 'Vespa', 'Bentley', 'Ferrari', 'Hummer', 'Cadillac', 'Lynk & Co', 'BYD', 'Lada']) {
  if (!MAKES.has(fold(make))) MAKES.set(fold(make), { make, models: [] });
}

/** Ways of writing a model that the lineup spells differently. First match wins. */
const MODEL_RULES: Record<string, [RegExp, string][]> = {
  BMW: [[/^([1-8])(?:er|serie|series|reeks)?$/, '$1 Serie'], [/^([1-8])\d\d[a-z]{0,3}$/, '$1 Serie'], [/^e(?:36|46|90|91|92|93)$/, '3 Serie'], [/^e(?:39|60|61)$|^f1[01]$/, '5 Serie'], [/^e8[1278]$|^f2[01]$/, '1 Serie']],
  'Mercedes-Benz': [[/^([abcegsv])(?:klasse|class|classe|klas)?$/, '$1-Klasse'], [/^([abces])\d{2,3}[a-z]{0,4}$/, '$1-Klasse'], [/^w(?:168|169|176|177)$/, 'A-Klasse'], [/^w(?:202|203|204|205)$/, 'C-Klasse'], [/^w(?:210|211|212|213)$/, 'E-Klasse'], [/^w(?:638|639|447)$/, 'Vito']],
  Volkswagen: [[/^t[3456]$|^t\d\.\d$|^transporter$|^bus$|^busje$/, 'Transporter'], [/^up$/, 'Up!'], [/^kever$/, 'Beetle'], [/^id([3457])$/, 'ID.$1']],
  Mini: [[/^mini$|^r5\d$|^f5\d$/, 'Cooper']],
  Fiat: [[/^500[ce]?$/, '500'], [/^granpunto$|^grandepunto$/, 'Grande Punto']],
  'Land Rover': [[/^evoque$/, 'Range Rover Evoque'], [/^sport$/, 'Range Rover Sport'], [/^velar$/, 'Range Rover Velar'], [/^rangerover$/, 'Range Rover']],
  Toyota: [[/^landcruiser$/, 'Land Cruiser'], [/^rav$/, 'RAV4'], [/^chr$/, 'C-HR']],
  Mazda: [[/^cx(\d\d?)$/, 'CX-$1'], [/^mx(\d)$/, 'MX-$1']],
  Hyundai: [[/^ix(\d\d)$/, 'ix$1']],
  Renault: [[/^megane$/, 'Mégane'], [/^scenic$/, 'Scénic']],
  Ford: [[/^custom$/, 'Transit Custom'], [/^connect$/, 'Transit Connect'], [/^ka$/, 'KA']],
  Opel: [[/^zafira[ab]$/, 'Zafira'], [/^astra[ghjk]$/, 'Astra'], [/^corsa[cdef]$/, 'Corsa'], [/^vectra[bc]$/, 'Vectra']],
};

export interface WorkshopCar { make: string; model: string | null }

/** Edit distance with swaps ("qasqhai"), stopping early: only "is it at most `max`" matters. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let twoBack: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], twoBack[j - 2] + 1);
    }
    twoBack = previous;
    previous = row;
  }
  return previous[b.length];
}

/**
 * A model typed with a slip ("Qashcai", "Transpoter", "Mariva"): the one model
 * of that make it is closest to. Only for words long enough to be told apart,
 * only when one model is clearly nearest, and never for numbers ("207" is not a
 * misspelt "208").
 */
function nearModel(text: string, models: { key: string; model: string }[]): string | null {
  if (text.length < 5 || /\d/.test(text)) return null;
  const max = text.length >= 7 ? 2 : 1;
  let best: string | null = null;
  let bestAt = max + 1;
  let tie = false;
  for (const { key, model } of models) {
    if (key.length < 4 || /\d/.test(key)) continue;
    const d = distance(text, key, max);
    if (d < bestAt) { best = model; bestAt = d; tie = false; } else if (d === bestAt && d <= max && model !== best) tie = true;
  }
  return bestAt <= max && !tie ? best : null;
}

/**
 * "VW Polo Cv", "Mercedes C180", "BMW 3ER" -> the make, and the model when the
 * words after it are a model of that make. A word that is no model (a name, a
 * remark) leaves the model open; it is never taken as one.
 */
export function workshopCar(car: string | null): WorkshopCar | null {
  if (!car) return null;
  const words = car.replace(/[()\[\]]/g, ' ').split(/\s+/).filter(Boolean);
  while (words.length > 1 && MARKER.test(words[0])) words.shift();
  if (!words.length) return null;
  let entry: { make: string; models: { key: string; model: string }[] } | undefined;
  let used = 0;
  for (const n of [3, 2, 1]) {
    if (words.length < n) continue;
    const key = fold(words.slice(0, n).join(' '));
    const name = MAKE_ALIASES[key];
    entry = (name ? MAKES.get(fold(name)) : undefined) ?? MAKES.get(key);
    if (entry) { used = n; break; }
  }
  if (!entry) return null;
  // "Range Rover Sport": the make word is part of the model name.
  const rest = fold(words.slice(0, used).join(' ')) === 'rangerover' ? ['Range', 'Rover', ...words.slice(used)] : words.slice(used);
  const known = (text: string) => entry!.models.find((m) => m.key === text)?.model ?? null;
  for (const n of [3, 2, 1]) {
    if (rest.length < n) continue;
    const text = fold(rest.slice(0, n).join(' '));
    if (!text) continue;
    const exact = known(text);
    if (exact) return { make: entry.make, model: exact };
    for (const [pattern, to] of MODEL_RULES[entry.make] ?? []) {
      if (!pattern.test(text)) continue;
      const model = text.replace(pattern, to);
      // The rule writes the lineup's spelling; take the lineup's own capitals when it has the model.
      return { make: entry.make, model: known(fold(model)) ?? model.replace(/^[a-z]/, (c) => c.toUpperCase()) };
    }
  }
  const near = rest.length ? nearModel(fold(rest[0]), entry.models) : null;
  return { make: entry.make, model: near };
}

/* ── one line, and all of them ────────────────────────────────────────── */

export interface WorkshopJob { make: string | null; model: string | null; kind: JobKind; year: number | null }

/** A calendar line -> the job it describes, or null when it is no work on a car (a note, a day off). */
export function workshopJob(title: string): WorkshopJob | null {
  const parts = parseAgendaEntry(title);
  if (!parts.car && !parts.plates.length && !parts.phones.length) return null;
  const car = workshopCar(parts.car);
  // Words the parser kept with the car ("Mini batterij", "Renault Twingo sleutel") still say what the job was.
  const work = [parts.car, parts.work, ...parts.notes].filter(Boolean).join(' ');
  return { make: car?.make ?? null, model: car?.model ?? null, kind: jobKind(work), year: parts.year };
}

export interface HistoryLine { starts_at: string; title: string }
type Counts = Record<string, number>;
export interface HistoryModel { model: string | null; total: number; recent: number; planned: number; perYear: Counts; kinds: Partial<Record<JobKind, number>>; recentKinds: Partial<Record<JobKind, number>>; plannedKinds: Partial<Record<JobKind, number>> }
export interface HistoryMake { make: string | null; total: number; recent: number; planned: number; perYear: Counts; kinds: Partial<Record<JobKind, number>>; models: HistoryModel[] }
export interface WorkshopHistory {
  /** First and last day counted (Amsterdam), "YYYY-MM-DD"; null when there is nothing. */
  from: string | null; to: string | null;
  /** Lines that are work on a car, up to today / after today. */
  jobs: number; planned: number;
  /** Lines that are no job: notes, days off. */
  other: number;
  /** Lines whose make this file does not know. */
  unknownCar: number;
  years: number[];
  kinds: { kind: JobKind; total: number; recent: number; perYear: Counts }[];
  makes: HistoryMake[];
}

const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayOf = (iso: string) => dayFormat.format(new Date(iso));
const bump = (counts: Counts, key: string | number) => { counts[key] = (counts[key] ?? 0) + 1; };

/**
 * Every line -> the history. `today` ("YYYY-MM-DD", Amsterdam) splits done from
 * planned; "recent" is the 365 days up to today, the window the stock proposal uses.
 */
export function workshopHistory(lines: HistoryLine[], today: string): WorkshopHistory {
  const recentFrom = new Date(Date.parse(`${today}T12:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10);
  const history: WorkshopHistory = { from: null, to: null, jobs: 0, planned: 0, other: 0, unknownCar: 0, years: [], kinds: [], makes: [] };
  const kinds = new Map<JobKind, { kind: JobKind; total: number; recent: number; perYear: Counts }>();
  const makes = new Map<string, HistoryMake & { byModel: Map<string, HistoryModel> }>();
  const years = new Set<number>();

  for (const line of lines) {
    if (Number.isNaN(Date.parse(line.starts_at))) continue;
    const job = workshopJob(line.title);
    if (!job) { history.other += 1; continue; }
    const day = dayOf(line.starts_at);
    const makeKey = job.make ?? '';
    if (!makes.has(makeKey)) makes.set(makeKey, { make: job.make, total: 0, recent: 0, planned: 0, perYear: {}, kinds: {}, models: [], byModel: new Map() });
    const make = makes.get(makeKey)!;
    const modelKey = job.model ?? '';
    if (!make.byModel.has(modelKey)) make.byModel.set(modelKey, { model: job.model, total: 0, recent: 0, planned: 0, perYear: {}, kinds: {}, recentKinds: {}, plannedKinds: {} });
    const model = make.byModel.get(modelKey)!;

    if (day > today) {
      history.planned += 1; make.planned += 1; model.planned += 1;
      model.plannedKinds[job.kind] = (model.plannedKinds[job.kind] ?? 0) + 1;
      continue;
    }
    history.jobs += 1;
    if (!job.make) history.unknownCar += 1;
    if (!history.from || day < history.from) history.from = day;
    if (!history.to || day > history.to) history.to = day;
    const year = +day.slice(0, 4);
    years.add(year);
    const recent = day > recentFrom;
    if (!kinds.has(job.kind)) kinds.set(job.kind, { kind: job.kind, total: 0, recent: 0, perYear: {} });
    const kind = kinds.get(job.kind)!;
    for (const row of [make, model, kind]) { row.total += 1; if (recent) row.recent += 1; bump(row.perYear, year); }
    for (const row of [make, model]) row.kinds[job.kind] = (row.kinds[job.kind] ?? 0) + 1;
    if (recent) model.recentKinds[job.kind] = (model.recentKinds[job.kind] ?? 0) + 1;
  }

  history.years = [...years].sort((a, b) => a - b);
  history.kinds = JOB_KINDS.flatMap((kind) => (kinds.has(kind) ? [kinds.get(kind)!] : []));
  const order = (a: { recent: number; total: number }, b: { recent: number; total: number }) => b.recent - a.recent || b.total - a.total;
  history.makes = [...makes.values()].filter((make) => make.total + make.planned > 0).map(({ byModel, ...make }) => ({
    ...make,
    models: [...byModel.values()].filter((model) => model.total + model.planned > 0)
      .sort((a, b) => order(a, b) || (a.model ?? '\uffff').localeCompare(b.model ?? '\uffff', 'nl', { numeric: true })),
  })).sort((a, b) => (a.make === null ? 1 : b.make === null ? -1 : order(a, b) || a.make.localeCompare(b.make, 'nl')));
  return history;
}
