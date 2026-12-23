#!/usr/bin/env node
/*
 * Turns a Google Calendar export (.ics, or the .zip Google hands over) into SQL for
 * kfc_workshop_external_event (migration 0147), so the KeyForCars agenda can show the calendar as it was.
 * The agenda can also take the file itself (settings button "Google Agenda bijwerken"); this script is for
 * loading it by hand, or before that screen is deployed.
 *
 *   node scripts/kfc-google-calendar-sql.mjs <file.ics|file.zip> --out <dir> [--horizon YYYY-MM-DD] [--chunk 1500] [--entry <name in zip>]
 *
 * Writes <dir>/google_calendar_NN.sql, to run in order in the Supabase SQL editor
 * of the KeyForCars project. Every file is one transaction and safe to run again:
 * a row that exists is updated (source + external_uid), never duplicated.
 * The last file (…_cleanup.sql) removes what is no longer in the export (entries
 * deleted or moved in Google since the previous import). It refuses to remove
 * anything unless every file before it has run, and stops for a second look when
 * the number is large.
 *
 * It writes files only: no database, no network. The output holds customer names
 * and phone numbers, so --out must be a folder OUTSIDE this repository.
 * The console gets counts only.
 *
 * What an entry becomes (repeats, all-day, cancelled) is decided in
 * src/lib/googleCalendarImport.ts, shared with the agenda's own import.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { HOME_ZONE, horizonDay, localDay, parseIcs, removalLimit, toRows, weeklyDays, zipEntries, zonedToUtc } from '../src/lib/googleCalendarImport.ts';

export { HOME_ZONE, localDay, parseIcs, toRows, weeklyDays, zonedToUtc };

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

/**
 * The closing file: removes Google entries that this export no longer holds.
 * `generatedAt` (ISO) is when the files were written; every row the files before
 * this one wrote has a later imported_at. If their number is not `total`, a file
 * was skipped (or the clocks disagree) and nothing is removed.
 */
export function cleanupSql(total, generatedAt) {
  const limit = removalLimit(total);
  return [
    '-- KeyForCars: Google Calendar entries, closing file. Run LAST, after every google_calendar_NN.sql of this export.',
    '-- Removes the Google entries that are no longer in the export (deleted or moved in Google since the last import).',
    '-- Appointments made in the CRM are in another table and are not touched.',
    'do $$',
    'declare',
    `  expected constant integer := ${Math.trunc(total)};`,
    `  since constant timestamptz := ${sqlText(generatedAt)};`,
    `  -- More than ${limit} entries to remove is unusual: check the number first, then set this to true and run again.`,
    '  allow_many constant boolean := false;',
    '  fresh integer;',
    '  stale integer;',
    'begin',
    "  select count(*) into fresh from public.kfc_workshop_external_event where source = 'google' and imported_at >= since;",
    '  if fresh <> expected then',
    "    raise exception 'Not every file of this export has run: % of % rows. Nothing was removed.', fresh, expected;",
    '  end if;',
    "  select count(*) into stale from public.kfc_workshop_external_event where source = 'google' and imported_at < since;",
    `  if stale > ${limit} and not allow_many then`,
    "    raise exception '% entries are no longer in the export. That is a lot: is this the right calendar? Nothing was removed. Set allow_many to true to go on.', stale;",
    '  end if;',
    "  delete from public.kfc_workshop_external_event where source = 'google' and imported_at < since;",
    "  raise notice 'Removed % entries that are no longer in Google Calendar; % remain.', stale, fresh;",
    'end $$;',
    '',
    "select count(*) as google_entries_in_agenda from public.kfc_workshop_external_event where source = 'google';",
    '',
  ].join('\n');
}

/** The calendar text of an .ics file, or of the largest .ics inside a .zip (or the one named by --entry). */
export function readCalendarFile(bytes, entryName) {
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) return { text: Buffer.from(bytes).toString('utf8'), entry: null, others: [] };
  const calendars = zipEntries(bytes).filter((e) => /\.ics$/i.test(e.name) && (e.method === 0 || e.method === 8));
  if (!calendars.length) throw new Error('no .ics file in the zip');
  const chosen = entryName ? calendars.find((e) => e.name === entryName) : [...calendars].sort((a, b) => b.size - a.size)[0];
  if (!chosen) throw new Error('--entry is not a file in the zip');
  const data = chosen.method === 0 ? Buffer.from(chosen.compressed) : inflateRawSync(chosen.compressed);
  return { text: data.toString('utf8'), entry: chosen.name, others: calendars.filter((e) => e !== chosen).map((e) => e.name) };
}

/* ── command line ─────────────────────────────────────────────────────── */

function main(argv) {
  const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const input = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
  const out = arg('--out');
  if (!input || !out) { console.error('usage: node scripts/kfc-google-calendar-sql.mjs <file.ics|file.zip> --out <dir outside the repo> [--horizon YYYY-MM-DD] [--chunk 1500] [--entry <name in zip>]'); return 2; }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const outDir = resolve(out);
  if (outDir === root || outDir.startsWith(root + sep)) { console.error('--out must be outside this repository: the SQL holds customer names and phone numbers.'); return 2; }
  if (!existsSync(input)) { console.error('input file not found'); return 2; }
  const horizonArg = arg('--horizon');
  if (horizonArg && !/^\d{4}-\d{2}-\d{2}$/.test(horizonArg)) { console.error('--horizon must be YYYY-MM-DD'); return 2; }
  const generatedAt = new Date().toISOString();
  const horizon = horizonArg ? horizonArg.replaceAll('-', '') : horizonDay(Date.parse(generatedAt));
  const chunk = Math.max(100, Math.min(5000, Number(arg('--chunk')) || 1500));

  let calendar;
  try { calendar = readCalendarFile(readFileSync(input), arg('--entry')); } catch (error) { console.error(error.message); return 2; }
  const { rows, stats } = toRows(parseIcs(calendar.text), horizon);
  if (!rows.length) { console.error('no entries in this file; nothing written'); return 2; }
  const files = toSqlFiles(rows, chunk);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  // Files of an earlier, longer export would otherwise sit between the new ones and be run with them.
  for (const name of readdirSync(outDir)) if (/^google_calendar_\d+(?:_cleanup)?\.sql$/.test(name)) unlinkSync(join(outDir, name));
  const fileName = (n, suffix = '') => `google_calendar_${String(n).padStart(2, '0')}${suffix}.sql`;
  files.forEach((sql, i) => writeFileSync(join(outDir, fileName(i + 1)), sql, { mode: 0o600 }));
  writeFileSync(join(outDir, fileName(files.length + 1, '_cleanup')), cleanupSql(rows.length, generatedAt), { mode: 0o600 });
  console.log(JSON.stringify({
    ...stats, repeats_until: horizon, files: files.length + 1, first: rows[0]?.starts_at.slice(0, 10) ?? null, last: rows.at(-1)?.starts_at.slice(0, 10) ?? null,
    ...(calendar.entry ? { calendars_in_zip: calendar.others.length + 1, skipped_in_zip: calendar.others.length } : {}),
    removal_asks_first_above: removalLimit(rows.length),
  }, null, 2));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
