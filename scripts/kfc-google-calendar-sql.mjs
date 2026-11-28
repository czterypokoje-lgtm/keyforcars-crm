#!/usr/bin/env node
/*
 * Turns a Google Calendar export (.ics) into SQL for kfc_workshop_external_event
 * (migration 0147), so the KeyForCars agenda can show the old calendar as it was.
 *
 *   node scripts/kfc-google-calendar-sql.mjs <file.ics> --out <dir> [--horizon YYYY-MM-DD] [--chunk 1500]
 *
 * Writes <dir>/google_calendar_NN.sql, to run in order in the Supabase SQL editor
 * of the KeyForCars project. Every file is one transaction and safe to run again:
 * a row that exists is updated (source + external_uid), never duplicated.
 *
 * It writes files only: no database, no network. The output holds customer names
 * and phone numbers, so --out must be a folder OUTSIDE this repository.
 * The console gets counts only.
 *
 * Kept as written: titles, descriptions, all-day entries, overlaps. Weekly
 * repeats are written out one row per occurrence, up to the horizon (default one
 * year ahead), minus the dates the calendar excluded or moved. Cancelled entries
 * are skipped. Nothing here creates an appointment or takes a seat.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const HOME_ZONE = 'Europe/Amsterdam';
const DAY_MS = 86_400_000;
const MAX_OCCURRENCES = 2000;

/* ── time ─────────────────────────────────────────────────────────────── */

const partsFormat = new Map();
function wallParts(ms, zone) {
  if (!partsFormat.has(zone)) {
    partsFormat.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  }
  const p = Object.fromEntries(partsFormat.get(zone).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}
const zoneOffset = (ms, zone) => { const p = wallParts(ms, zone); return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000; };

/** A wall-clock time in a zone -> the instant (ms). DST is handled by asking the zone twice. */
export function zonedToUtc(y, mo, d, h, mi, zone) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - zoneOffset(guess, zone);
  return guess - zoneOffset(first, zone);
}
const validZone = (zone) => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } };
/** "YYYYMMDD" of an instant in a zone. */
export function localDay(ms, zone = HOME_ZONE) {
  const p = wallParts(ms, zone);
  return `${p.y}${String(p.mo).padStart(2, '0')}${String(p.d).padStart(2, '0')}`;
}
const dayNumber = (ymd) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) / DAY_MS;
const dayFromNumber = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10).replaceAll('-', '');
const midnight = (ymd) => zonedToUtc(+ymd.slice(0, 4), +ymd.slice(4, 6), +ymd.slice(6, 8), 0, 0, HOME_ZONE);

/* ── .ics ─────────────────────────────────────────────────────────────── */

const unescapeText = (s) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

/** One calendar value -> { allDay, ms, zone, wall } or null when it is not a date. */
function readWhen(params, value) {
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
export function parseIcs(text) {
  const unfolded = text.replace(/\r?\n[ \t]/g, '');
  const events = [];
  for (const raw of unfolded.split(/^BEGIN:VEVENT\r?$/m).slice(1)) {
    const block = raw.split(/^END:VEVENT\r?$/m)[0].replace(/^BEGIN:VALARM\r?$[\s\S]*?^END:VALARM\r?$/gm, '');
    const fields = new Map();
    for (const line of block.split(/\r?\n/)) {
      const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/.exec(line);
      if (!m) continue;
      if (!fields.has(m[1])) fields.set(m[1], []);
      fields.get(m[1]).push({ params: m[2], value: m[3] });
    }
    const one = (name) => fields.get(name)?.[0];
    const textOf = (name) => unescapeText(one(name)?.value ?? '').trim();
    const start = one('DTSTART') ? readWhen(one('DTSTART').params, one('DTSTART').value) : null;
    const end = one('DTEND') ? readWhen(one('DTEND').params, one('DTEND').value) : null;
    const recurrenceId = one('RECURRENCE-ID') ? readWhen(one('RECURRENCE-ID').params, one('RECURRENCE-ID').value) : null;
    const exdates = (fields.get('EXDATE') ?? []).flatMap((x) => x.value.split(',').map((v) => readWhen(x.params, v))).filter(Boolean);
    events.push({
      uid: textOf('UID'), start, end, recurrenceId, exdates,
      rrule: one('RRULE')?.value.trim() ?? '', status: textOf('STATUS').toUpperCase(),
      summary: textOf('SUMMARY'), description: textOf('DESCRIPTION'), location: textOf('LOCATION'),
    });
  }
  return events;
}

/* ── repeats ──────────────────────────────────────────────────────────── */

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const weekdayOf = (n) => new Date(n * DAY_MS).getUTCDay();

/** "FREQ=WEEKLY;BYDAY=MO,TH;UNTIL=..." -> the local days ("YYYYMMDD") it falls on, from the first day up to the horizon. */
export function weeklyDays(rrule, firstDay, horizonDay, zone = HOME_ZONE) {
  const rule = Object.fromEntries(rrule.split(';').map((p) => p.split('=')).filter((p) => p.length === 2).map(([k, v]) => [k.toUpperCase(), v]));
  if (rule.FREQ !== 'WEEKLY') return null; // only weekly rules occur in this calendar; anything else keeps its first entry
  const interval = Math.max(1, Number(rule.INTERVAL) || 1);
  const first = dayNumber(firstDay);
  const wanted = new Set((rule.BYDAY ? rule.BYDAY.split(',') : [WEEKDAYS[weekdayOf(first)]]).map((d) => WEEKDAYS.indexOf(d.replace(/^[+-]?\d+/, ''))));
  const weekStart = Math.max(0, WEEKDAYS.indexOf(rule.WKST ?? 'MO'));
  const weekOf = (n) => Math.floor((n - ((weekdayOf(n) - weekStart + 7) % 7)) / 7);
  let until = dayNumber(horizonDay);
  if (rule.UNTIL) {
    const u = readWhen('', rule.UNTIL);
    if (u) until = Math.min(until, dayNumber(u.allDay ? u.day : localDay(u.ms, zone)));
  }
  const count = rule.COUNT ? Number(rule.COUNT) : Infinity;
  const days = [];
  for (let n = first; n <= until && days.length < count && days.length < MAX_OCCURRENCES; n += 1) {
    if (!wanted.has(weekdayOf(n))) continue;
    if ((weekOf(n) - weekOf(first)) % interval !== 0) continue;
    days.push(dayFromNumber(n));
  }
  return days;
}

/* ── rows ─────────────────────────────────────────────────────────────── */

const clean = (s, max) => { const t = s.replace(/\u0000/g, '').trim(); return t ? t.slice(0, max) : null; };

function rowOf(event, externalUid, startMs, endMs, allDay) {
  let end = endMs;
  if (!(end > startMs)) end = allDay ? midnight(dayFromNumber(dayNumber(localDay(startMs)) + 1)) : startMs + 30 * 60_000;
  return {
    external_uid: externalUid.slice(0, 400), starts_at: new Date(startMs).toISOString(), ends_at: new Date(end).toISOString(), all_day: allDay,
    title: (clean(event.summary.replace(/\s+/g, ' '), 1000)) ?? '(geen titel)',
    description: clean(event.description, 5000), location: clean(event.location.replace(/\s+/g, ' '), 500),
  };
}

/**
 * Events -> rows for the table. horizonDay ("YYYYMMDD") bounds repeats that never end.
 * Returns { rows, stats }.
 */
export function toRows(events, horizonDay) {
  const stats = { events: events.length, cancelled: 0, no_start: 0, no_uid: 0, repeats: 0, repeat_rows: 0, unsupported_rule: 0, all_day: 0, timed: 0 };
  // Dates of a repeat that the calendar moved or changed: the changed entry replaces the generated one.
  const overridden = new Map();
  for (const e of events) {
    if (!e.uid || !e.recurrenceId) continue;
    if (!overridden.has(e.uid)) overridden.set(e.uid, new Set());
    overridden.get(e.uid).add(e.recurrenceId.allDay ? e.recurrenceId.day : localDay(e.recurrenceId.ms, e.recurrenceId.zone));
  }
  const byUid = new Map();
  const put = (row) => byUid.set(row.external_uid, row); // the last one wins, so one statement never touches a row twice

  for (const e of events) {
    if (e.status === 'CANCELLED') { stats.cancelled += 1; continue; }
    if (!e.start) { stats.no_start += 1; continue; }
    if (!e.uid) { stats.no_uid += 1; continue; }
    const allDay = e.start.allDay;
    const startMs = e.start.ms;
    const endMs = e.end ? e.end.ms : NaN;
    const length = endMs > startMs ? endMs - startMs : NaN;

    if (e.recurrenceId) {
      const day = e.recurrenceId.allDay ? e.recurrenceId.day : localDay(e.recurrenceId.ms, e.recurrenceId.zone);
      put(rowOf(e, `${e.uid}#${day}`, startMs, endMs, allDay));
      continue;
    }
    if (!e.rrule) { put(rowOf(e, e.uid, startMs, endMs, allDay)); continue; }

    const zone = e.start.zone;
    const firstDay = allDay ? e.start.day : localDay(startMs, zone);
    const days = weeklyDays(e.rrule, firstDay, horizonDay, zone);
    if (!days) { stats.unsupported_rule += 1; put(rowOf(e, e.uid, startMs, endMs, allDay)); continue; }
    stats.repeats += 1;
    const skip = new Set([...(overridden.get(e.uid) ?? []), ...e.exdates.map((x) => (x.allDay ? x.day : localDay(x.ms, zone)))]);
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

/* ── SQL ──────────────────────────────────────────────────────────────── */

export const sqlText = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replaceAll("'", "''")}'`);

/** Rows -> SQL files (strings), `chunk` rows each. Every file is one transaction. */
export function toSqlFiles(rows, chunk = 1500) {
  const files = [];
  const total = Math.max(1, Math.ceil(rows.length / chunk));
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const n = files.length + 1;
    files.push([
      `-- KeyForCars: Google Calendar entries for the workshop agenda, file ${n} of ${total} (${part.length} rows).`,
      '-- Run AFTER supabase/migrations/0147_kfc_workshop_external_event.sql, in the Supabase SQL editor of the',
      '-- KeyForCars project (lzdwxkhlscsitstxdgar: check the ref in the address bar). Safe to run again.',
      '-- Undo everything this import wrote:  delete from public.kfc_workshop_external_event where source = \'google\';',
      'begin;',
      'insert into public.kfc_workshop_external_event (source, external_uid, starts_at, ends_at, all_day, title, description, location) values',
      part.map((r) => `  ('google', ${sqlText(r.external_uid)}, ${sqlText(r.starts_at)}, ${sqlText(r.ends_at)}, ${r.all_day}, ${sqlText(r.title)}, ${sqlText(r.description)}, ${sqlText(r.location)})`).join(',\n'),
      'on conflict (source, external_uid) do update set',
      '  starts_at = excluded.starts_at, ends_at = excluded.ends_at, all_day = excluded.all_day,',
      '  title = excluded.title, description = excluded.description, location = excluded.location, imported_at = now();',
      'commit;',
      '',
      "select count(*) as google_entries_in_agenda from public.kfc_workshop_external_event where source = 'google';",
      '',
    ].join('\n'));
  }
  return files;
}

/* ── command line ─────────────────────────────────────────────────────── */

function main(argv) {
  const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const input = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
  const out = arg('--out');
  if (!input || !out) { console.error('usage: node scripts/kfc-google-calendar-sql.mjs <file.ics> --out <dir outside the repo> [--horizon YYYY-MM-DD] [--chunk 1500]'); return 2; }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const outDir = resolve(out);
  if (outDir === root || outDir.startsWith(root + sep)) { console.error('--out must be outside this repository: the SQL holds customer names and phone numbers.'); return 2; }
  if (!existsSync(input)) { console.error('input file not found'); return 2; }
  const horizonArg = arg('--horizon');
  if (horizonArg && !/^\d{4}-\d{2}-\d{2}$/.test(horizonArg)) { console.error('--horizon must be YYYY-MM-DD'); return 2; }
  const horizon = horizonArg ? horizonArg.replaceAll('-', '') : dayFromNumber(dayNumber(localDay(Date.now())) + 365);
  const chunk = Math.max(100, Math.min(5000, Number(arg('--chunk')) || 1500));

  const { rows, stats } = toRows(parseIcs(readFileSync(input, 'utf8')), horizon);
  const files = toSqlFiles(rows, chunk);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  files.forEach((sql, i) => writeFileSync(join(outDir, `google_calendar_${String(i + 1).padStart(2, '0')}.sql`), sql, { mode: 0o600 }));
  console.log(JSON.stringify({ ...stats, repeats_until: horizon, files: files.length, first: rows[0]?.starts_at.slice(0, 10) ?? null, last: rows.at(-1)?.starts_at.slice(0, 10) ?? null }, null, 2));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
