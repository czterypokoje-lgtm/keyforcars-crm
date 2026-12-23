/*
 * A Google Calendar export (.ics) -> rows for kfc_workshop_external_event (migration 0147).
 *
 * Pure: no database, no network, no file system. Three callers share it, so
 * they cannot disagree about what an entry is:
 *   - the agenda's "Google Agenda bijwerken" window (the browser reads the file),
 *   - POST /api/admin/workshop/external-events (importStep: checks what the browser sends),
 *   - scripts/kfc-google-calendar-sql.mjs (writes SQL files instead).
 *
 * Kept as written: titles, descriptions, all-day entries, overlaps. Weekly
 * repeats are written out one row per occurrence, up to the horizon, minus the
 * dates the calendar excluded or moved. Cancelled entries are skipped. Nothing
 * here creates an appointment or takes a seat.
 *
 * Plain TypeScript that Node can run as it is (the script and the tests import
 * this file directly): no enums, no path aliases, no imports.
 */

export const HOME_ZONE = 'Europe/Amsterdam';
const DAY_MS = 86_400_000;
const MAX_OCCURRENCES = 2000;

/* ── time ─────────────────────────────────────────────────────────────── */

type Wall = { y: number; mo: number; d: number; h: number; mi: number; s: number };
const partsFormat = new Map<string, Intl.DateTimeFormat>();
function wallParts(ms: number, zone: string): Wall {
  if (!partsFormat.has(zone)) {
    partsFormat.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  }
  const p = Object.fromEntries(partsFormat.get(zone)!.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}
const zoneOffset = (ms: number, zone: string) => { const p = wallParts(ms, zone); return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000; };

/** A wall-clock time in a zone -> the instant (ms). DST is handled by asking the zone twice. */
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, zone: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - zoneOffset(guess, zone);
  return guess - zoneOffset(first, zone);
}
const validZone = (zone: string) => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } };
/** "YYYYMMDD" of an instant in a zone. */
export function localDay(ms: number, zone: string = HOME_ZONE): string {
  const p = wallParts(ms, zone);
  return `${p.y}${String(p.mo).padStart(2, '0')}${String(p.d).padStart(2, '0')}`;
}
const dayNumber = (ymd: string) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) / DAY_MS;
const dayFromNumber = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10).replaceAll('-', '');
const midnight = (ymd: string) => zonedToUtc(+ymd.slice(0, 4), +ymd.slice(4, 6), +ymd.slice(6, 8), 0, 0, HOME_ZONE);

/** Where repeats that never end stop: this many days after today, as "YYYYMMDD" (Amsterdam). */
export const horizonDay = (nowMs: number, daysAhead = 365): string => dayFromNumber(dayNumber(localDay(nowMs)) + daysAhead);

/* ── .ics ─────────────────────────────────────────────────────────────── */

export interface IcsWhen { allDay: boolean; day?: string; ms: number; zone: string }
export interface IcsEvent {
  uid: string; start: IcsWhen | null; end: IcsWhen | null; recurrenceId: IcsWhen | null; exdates: IcsWhen[];
  rrule: string; status: string; summary: string; description: string; location: string;
}

const unescapeText = (s: string) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

/** One calendar value -> when it is, or null when it is not a date. */
function readWhen(params: string, value: string): IcsWhen | null {
  const v = value.trim();
  if (/VALUE=DATE(?:;|$)/i.test(params) || /^\d{8}$/.test(v)) {
    if (!/^\d{8}$/.test(v)) return null;
    return { allDay: true, day: v, ms: midnight(v), zone: HOME_ZONE };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!m) return null;
  const [y, mo, d, h, mi] = [+m[1], +m[2], +m[3], +m[4], +m[5]];
  if (m[7]) return { allDay: false, ms: Date.UTC(y, mo - 1, d, h, mi), zone: HOME_ZONE };
  const named = /TZID=([^;:]+)/i.exec(params)?.[1];
  const zone = named && validZone(named) ? named : HOME_ZONE; // a time without a zone is the workshop's clock
  return { allDay: false, ms: zonedToUtc(y, mo, d, h, mi, zone), zone };
}

/** Every VEVENT of an .ics text, as plain fields. Alarms inside an event are dropped (they have their own DESCRIPTION). */
export function parseIcs(text: string): IcsEvent[] {
  const unfolded = text.replace(/\r?\n[ \t]/g, '');
  const events: IcsEvent[] = [];
  for (const raw of unfolded.split(/^BEGIN:VEVENT\r?$/m).slice(1)) {
    const block = raw.split(/^END:VEVENT\r?$/m)[0].replace(/^BEGIN:VALARM\r?$[\s\S]*?^END:VALARM\r?$/gm, '');
    const fields = new Map<string, { params: string; value: string }[]>();
    for (const line of block.split(/\r?\n/)) {
      const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/.exec(line);
      if (!m) continue;
      if (!fields.has(m[1])) fields.set(m[1], []);
      fields.get(m[1])!.push({ params: m[2], value: m[3] });
    }
    const one = (name: string) => fields.get(name)?.[0];
    const textOf = (name: string) => unescapeText(one(name)?.value ?? '').trim();
    const when = (name: string) => { const f = one(name); return f ? readWhen(f.params, f.value) : null; };
    const exdates = (fields.get('EXDATE') ?? []).flatMap((x) => x.value.split(',').map((v) => readWhen(x.params, v))).filter((x): x is IcsWhen => x !== null);
    events.push({
      uid: textOf('UID'), start: when('DTSTART'), end: when('DTEND'), recurrenceId: when('RECURRENCE-ID'), exdates,
      rrule: one('RRULE')?.value.trim() ?? '', status: textOf('STATUS').toUpperCase(),
      summary: textOf('SUMMARY'), description: textOf('DESCRIPTION'), location: textOf('LOCATION'),
    });
  }
  return events;
}

/* ── repeats ──────────────────────────────────────────────────────────── */

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const weekdayOf = (n: number) => new Date(n * DAY_MS).getUTCDay();

/** "FREQ=WEEKLY;BYDAY=MO,TH;UNTIL=..." -> the local days ("YYYYMMDD") it falls on, from the first day up to the horizon. */
export function weeklyDays(rrule: string, firstDay: string, horizon: string, zone: string = HOME_ZONE): string[] | null {
  const rule: Record<string, string> = Object.fromEntries(rrule.split(';').map((p) => p.split('=')).filter((p) => p.length === 2).map(([k, v]) => [k.toUpperCase(), v]));
  if (rule.FREQ !== 'WEEKLY') return null; // only weekly rules occur in this calendar; anything else keeps its first entry
  const interval = Math.max(1, Number(rule.INTERVAL) || 1);
  const first = dayNumber(firstDay);
  const wanted = new Set((rule.BYDAY ? rule.BYDAY.split(',') : [WEEKDAYS[weekdayOf(first)]]).map((d) => WEEKDAYS.indexOf(d.replace(/^[+-]?\d+/, ''))));
  const weekStart = Math.max(0, WEEKDAYS.indexOf(rule.WKST ?? 'MO'));
  const weekOf = (n: number) => Math.floor((n - ((weekdayOf(n) - weekStart + 7) % 7)) / 7);
  let until = dayNumber(horizon);
  if (rule.UNTIL) {
    const u = readWhen('', rule.UNTIL);
    if (u) until = Math.min(until, dayNumber(u.allDay ? u.day! : localDay(u.ms, zone)));
  }
  const count = rule.COUNT ? Number(rule.COUNT) : Infinity;
  const days: string[] = [];
  for (let n = first; n <= until && days.length < count && days.length < MAX_OCCURRENCES; n += 1) {
    if (!wanted.has(weekdayOf(n))) continue;
    if ((weekOf(n) - weekOf(first)) % interval !== 0) continue;
    days.push(dayFromNumber(n));
  }
  return days;
}

/* ── rows ─────────────────────────────────────────────────────────────── */

/** One row of kfc_workshop_external_event, without the columns the database fills in. */
export interface ExternalEventRow {
  external_uid: string; starts_at: string; ends_at: string; all_day: boolean;
  title: string; description: string | null; location: string | null;
}
export interface ImportStats {
  events: number; cancelled: number; no_start: number; no_uid: number; repeats: number; repeat_rows: number;
  unsupported_rule: number; all_day: number; timed: number; rows: number;
}

/** The table's own limits (0147), so a row that passes here is a row the database takes. */
export const ROW_LIMITS = { uid: 400, title: 1000, description: 5000, location: 500 } as const;

const clean = (s: string, max: number) => { const t = s.replace(/\u0000/g, '').trim(); return t ? t.slice(0, max) : null; };
const dayOfWhen = (w: IcsWhen, zone?: string) => (w.allDay ? w.day! : localDay(w.ms, zone ?? w.zone));

function rowOf(event: IcsEvent, externalUid: string, startMs: number, endMs: number, allDay: boolean): ExternalEventRow {
  let end = endMs;
  if (!(end > startMs)) end = allDay ? midnight(dayFromNumber(dayNumber(localDay(startMs)) + 1)) : startMs + 30 * 60_000;
  return {
    external_uid: externalUid.slice(0, ROW_LIMITS.uid), starts_at: new Date(startMs).toISOString(), ends_at: new Date(end).toISOString(), all_day: allDay,
    title: (clean(event.summary.replace(/\s+/g, ' '), ROW_LIMITS.title)) ?? '(geen titel)',
    description: clean(event.description, ROW_LIMITS.description), location: clean(event.location.replace(/\s+/g, ' '), ROW_LIMITS.location),
  };
}

/**
 * Events -> rows for the table. `horizon` ("YYYYMMDD") bounds repeats that never end.
 * Returns { rows, stats }.
 */
export function toRows(events: IcsEvent[], horizon: string): { rows: ExternalEventRow[]; stats: ImportStats } {
  const stats: ImportStats = { events: events.length, cancelled: 0, no_start: 0, no_uid: 0, repeats: 0, repeat_rows: 0, unsupported_rule: 0, all_day: 0, timed: 0, rows: 0 };
  // Dates of a repeat that the calendar moved or changed: the changed entry replaces the generated one.
  const overridden = new Map<string, Set<string>>();
  for (const e of events) {
    if (!e.uid || !e.recurrenceId) continue;
    if (!overridden.has(e.uid)) overridden.set(e.uid, new Set());
    overridden.get(e.uid)!.add(dayOfWhen(e.recurrenceId));
  }
  const byUid = new Map<string, ExternalEventRow>();
  const put = (row: ExternalEventRow) => byUid.set(row.external_uid, row); // the last one wins, so one statement never touches a row twice

  for (const e of events) {
    if (e.status === 'CANCELLED') { stats.cancelled += 1; continue; }
    if (!e.start) { stats.no_start += 1; continue; }
    if (!e.uid) { stats.no_uid += 1; continue; }
    const allDay = e.start.allDay;
    const startMs = e.start.ms;
    const endMs = e.end ? e.end.ms : NaN;
    const length = endMs > startMs ? endMs - startMs : NaN;

    if (e.recurrenceId) {
      put(rowOf(e, `${e.uid}#${dayOfWhen(e.recurrenceId)}`, startMs, endMs, allDay));
      continue;
    }
    if (!e.rrule) { put(rowOf(e, e.uid, startMs, endMs, allDay)); continue; }

    const zone = e.start.zone;
    const firstDay = dayOfWhen(e.start, zone);
    const days = weeklyDays(e.rrule, firstDay, horizon, zone);
    if (!days) { stats.unsupported_rule += 1; put(rowOf(e, e.uid, startMs, endMs, allDay)); continue; }
    stats.repeats += 1;
    const skip = new Set([...(overridden.get(e.uid) ?? []), ...e.exdates.map((x) => dayOfWhen(x, zone))]);
    const wall = wallParts(startMs, zone);
    for (const day of days) {
      if (skip.has(day)) continue;
      const s = allDay ? midnight(day) : zonedToUtc(+day.slice(0, 4), +day.slice(4, 6), +day.slice(6, 8), wall.h, wall.mi, zone);
      // An all-day repeat keeps its number of days; a timed one keeps its clock length.
      const en = allDay
        ? (Number.isNaN(length) ? NaN : midnight(dayFromNumber(dayNumber(day) + Math.max(1, Math.round(length / DAY_MS)))))
        : (Number.isNaN(length) ? NaN : s + length);
      put(rowOf(e, `${e.uid}#${day}`, s, en, allDay));
      stats.repeat_rows += 1;
    }
  }
  const rows = [...byUid.values()].sort((a, b) => a.starts_at.localeCompare(b.starts_at) || a.external_uid.localeCompare(b.external_uid));
  for (const r of rows) stats[r.all_day ? 'all_day' : 'timed'] += 1;
  stats.rows = rows.length;
  return { rows, stats };
}

/* ── what a caller may hand to the database ───────────────────────────── */

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const isInstant = (v: unknown): v is string => typeof v === 'string' && ISO_INSTANT.test(v) && !Number.isNaN(Date.parse(v));

/**
 * A row as it arrived over the wire -> a row the table takes, or null.
 * Strict on purpose: the server never repairs what the browser sent, so a row
 * that is stored is exactly a row toRows() could have made.
 */
export function checkedRow(value: unknown): ExternalEventRow | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const text = (x: unknown, max: number): x is string => typeof x === 'string' && x.length >= 1 && x.length <= max && !x.includes('\u0000');
  const optional = (x: unknown, max: number): x is string | null => x === null || text(x, max);
  if (!text(v.external_uid, ROW_LIMITS.uid) || !text(v.title, ROW_LIMITS.title)) return null;
  if (!isInstant(v.starts_at) || !isInstant(v.ends_at) || !(Date.parse(v.ends_at) > Date.parse(v.starts_at))) return null;
  if (typeof v.all_day !== 'boolean' || !optional(v.description, ROW_LIMITS.description) || !optional(v.location, ROW_LIMITS.location)) return null;
  return {
    external_uid: v.external_uid, starts_at: new Date(v.starts_at).toISOString(), ends_at: new Date(v.ends_at).toISOString(), all_day: v.all_day,
    title: v.title, description: v.description, location: v.location,
  };
}

/**
 * May the rows that are no longer in the export be removed without asking?
 *
 * A fresh export normally drops a handful of entries (deleted or moved in
 * Google). A large share points at the wrong file — another calendar, or half
 * an export — and then nothing is removed until a person has seen the number.
 */
export const removalLimit = (fresh: number): number => Math.max(25, Math.floor(fresh * 0.05));
export const removalNeedsConfirm = (stale: number, fresh: number): boolean => stale > removalLimit(fresh);

/* ── one import, step by step ─────────────────────────────────────────── */

/** Where the rows live. The CRM passes the database; the tests pass a list in memory. */
export interface ExternalEventStore {
  /** Writes rows; one that exists (same external_uid) is updated. Every row gets `importedAt`. */
  save(rows: ExternalEventRow[], importedAt: string): Promise<void>;
  /** Google entries written at or after `sinceIso` (fresh) and before it (stale). */
  count(sinceIso: string): Promise<{ fresh: number; stale: number }>;
  /** Removes the Google entries written before `beforeIso`; returns how many. */
  removeBefore(beforeIso: string): Promise<number>;
}
export interface ImportAnswer { status: number; body: Record<string, unknown> }

export const IMPORT_MAX_ROWS = 1000;
const IMPORT_MAX_TOTAL = 100_000;
/** An import that started longer ago than this is abandoned; start again. */
const IMPORT_MAX_AGE_MS = 2 * 3_600_000;

/** The start of an import, as the 'begin' step handed it out: a recent instant, never one ahead of the clock. */
function importStart(value: unknown, nowMs: number): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const ms = Date.parse(value);
  // A minute of slack: two servers may not agree to the second.
  return Number.isNaN(ms) || ms > nowMs + 60_000 || ms < nowMs - IMPORT_MAX_AGE_MS ? null : ms;
}

/**
 * One request of the agenda's "Google Agenda bijwerken". The browser reads the
 * export and sends the rows in parts, so no request is large and the file
 * itself is never stored:
 *
 *   { action: 'begin' }                         -> { run, existing }
 *   { action: 'rows', run, rows: [...] }        -> { saved }        (at most 1000 rows, as often as needed)
 *   { action: 'finish', run, expected, remove } -> { result: 'done', total, removed, kept }
 *                                                | { result: 'confirm', total, stale }   (many rows would go: ask first)
 *                                                | 409 incomplete                         (not every row arrived: nothing removed)
 *
 * `run` is the instant the import began. Every row of the export is written
 * with a later imported_at, so afterwards "written before the start" means
 * "no longer in Google". Nothing is removed unless exactly `expected` rows
 * carry a later one. `remove`: 'auto' removes unless that is unusually much,
 * 'yes' after a person has seen the number, 'no' keeps the older rows.
 */
export async function importStep(input: Record<string, unknown>, store: ExternalEventStore, nowMs: number): Promise<ImportAnswer> {
  const invalid = (error = 'Ongeldige aanvraag'): ImportAnswer => ({ status: 400, body: { error, code: 'invalid' } });

  if (input.action === 'begin') {
    const run = new Date(nowMs).toISOString();
    return { status: 200, body: { run, existing: (await store.count(run)).stale } };
  }

  const started = importStart(input.run, nowMs);
  if (started === null) return { status: 409, body: { error: 'Deze import is verlopen. Begin opnieuw.', code: 'expired' } };
  const run = new Date(started).toISOString();

  if (input.action === 'rows') {
    if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > IMPORT_MAX_ROWS) return invalid('Ongeldige regels');
    const rows: ExternalEventRow[] = [];
    const seen = new Set<string>();
    for (const value of input.rows) {
      const row = checkedRow(value);
      // One statement may not touch a row twice, and a row that is not exactly right is never repaired here.
      if (!row || seen.has(row.external_uid)) return invalid('Ongeldige regel in het bestand');
      seen.add(row.external_uid);
      rows.push(row);
    }
    // Always later than the start, whatever this server's clock says: that is what 'finish' counts on.
    await store.save(rows, new Date(Math.max(nowMs, started + 1)).toISOString());
    return { status: 200, body: { saved: rows.length } };
  }

  if (input.action === 'finish') {
    const expected = input.expected;
    if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 1 || expected > IMPORT_MAX_TOTAL) return invalid();
    if (input.remove !== 'auto' && input.remove !== 'yes' && input.remove !== 'no') return invalid();
    const { fresh, stale } = await store.count(run);
    if (fresh !== expected) return { status: 409, body: { error: 'Niet alle regels zijn aangekomen. Er is niets verwijderd.', code: 'incomplete', fresh, expected } };
    if (!stale || input.remove === 'no') return { status: 200, body: { result: 'done', total: fresh, removed: 0, kept: stale } };
    if (input.remove === 'auto' && removalNeedsConfirm(stale, fresh)) return { status: 200, body: { result: 'confirm', total: fresh, stale } };
    return { status: 200, body: { result: 'done', total: fresh, removed: await store.removeBefore(run), kept: 0 } };
  }

  return invalid('Onbekende actie');
}

/* ── .zip (Google hands the export over as one) ───────────────────────── */

export interface ZipEntry { name: string; method: number; compressed: Uint8Array; size: number }

/**
 * The files in a .zip, still compressed: the caller inflates `compressed`
 * (method 8 = raw deflate, 0 = stored) with whatever its platform has.
 * Reads the central directory; no zip64, no encryption — a calendar export is neither.
 */
export function zipEntries(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_535); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('not a zip file');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries: ZipEntry[] = [];
  for (let n = 0; n < count; n += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw new Error('damaged zip file');
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;
    if (flags & 1) throw new Error('encrypted zip file');
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) throw new Error('damaged zip file');
    const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (dataStart + compressedSize > bytes.length) throw new Error('damaged zip file');
    if (!name.endsWith('/')) entries.push({ name, method, compressed: bytes.subarray(dataStart, dataStart + compressedSize), size });
  }
  return entries;
}
