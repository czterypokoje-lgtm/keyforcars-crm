// Google Calendar export -> rows for the workshop agenda (src/lib/googleCalendarImport.ts) and the SQL files
// made from them (scripts/kfc-google-calendar-sql.mjs). Pure. Names and numbers here are made up.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { cleanupSql, localDay, parseIcs, readCalendarFile, sqlText, toRows, toSqlFiles, weeklyDays, zonedToUtc } from '../../scripts/kfc-google-calendar-sql.mjs';
import { checkedRow, importStep, removalLimit, removalNeedsConfirm, zipEntries } from '../../src/lib/googleCalendarImport.ts';

const ics = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
const rowsOf = (text, horizon = '20271231') => toRows(parseIcs(text), horizon);

test('a wall-clock time in Amsterdam becomes the right instant in winter and in summer', () => {
  assert.equal(new Date(zonedToUtc(2026, 1, 15, 9, 30, 'Europe/Amsterdam')).toISOString(), '2026-01-15T08:30:00.000Z');
  assert.equal(new Date(zonedToUtc(2026, 7, 15, 9, 30, 'Europe/Amsterdam')).toISOString(), '2026-07-15T07:30:00.000Z');
  assert.equal(localDay(Date.parse('2026-07-14T22:30:00Z')), '20260715', 'half past midnight in Amsterdam is the next day');
});

test('a timed entry keeps its instant, title and description', () => {
  const { rows } = rowsOf(ics(['UID:a1', 'DTSTART:20260710T130000Z', 'DTEND:20260710T134500Z', 'SUMMARY:15 uur seat alhambra 2009 135\\,-', 'DESCRIPTION:regel een\\nregel twee', 'LOCATION:Werkplaats']));
  assert.deepEqual(rows, [{
    external_uid: 'a1', starts_at: '2026-07-10T13:00:00.000Z', ends_at: '2026-07-10T13:45:00.000Z', all_day: false,
    title: '15 uur seat alhambra 2009 135,-', description: 'regel een\nregel twee', location: 'Werkplaats',
  }]);
});

test('an all-day entry runs from local midnight to local midnight, also over several days', () => {
  const { rows } = rowsOf(ics(
    ['UID:d1', 'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261202', 'SUMMARY:laat auto staan'],
    ['UID:d2', 'DTSTART;VALUE=DATE:20260720', 'DTEND;VALUE=DATE:20260725', 'SUMMARY:vakantie'],
  ));
  const d1 = rows.find((r) => r.external_uid === 'd1');
  const d2 = rows.find((r) => r.external_uid === 'd2');
  assert.equal(d1.all_day, true);
  assert.equal(d1.starts_at, '2026-11-30T23:00:00.000Z'); // midnight in winter
  assert.equal(d1.ends_at, '2026-12-01T23:00:00.000Z');
  assert.equal(d2.starts_at, '2026-07-19T22:00:00.000Z'); // midnight in summer
  assert.equal(d2.ends_at, '2026-07-24T22:00:00.000Z');
});

test('a time with a zone name, and a time without any zone, are read on the workshop clock', () => {
  const { rows } = rowsOf(ics(
    ['UID:z1', 'DTSTART;TZID=Europe/Brussels:20260115T100000', 'DTEND;TZID=Europe/Brussels:20260115T110000', 'SUMMARY:met zone'],
    ['UID:z2', 'DTSTART:20260115T100000', 'SUMMARY:zonder zone'],
  ));
  assert.equal(rows.find((r) => r.external_uid === 'z1').starts_at, '2026-01-15T09:00:00.000Z');
  assert.equal(rows.find((r) => r.external_uid === 'z2').starts_at, '2026-01-15T09:00:00.000Z');
});

test('an entry without an end gets half an hour, or one day when it is all-day; an empty title gets a fixed text', () => {
  const { rows } = rowsOf(ics(['UID:e1', 'DTSTART:20260301T090000Z'], ['UID:e2', 'DTSTART;VALUE=DATE:20260301', 'SUMMARY:  ']));
  const e1 = rows.find((r) => r.external_uid === 'e1');
  const e2 = rows.find((r) => r.external_uid === 'e2');
  assert.equal(e1.ends_at, '2026-03-01T09:30:00.000Z');
  assert.equal(e1.title, '(geen titel)');
  assert.equal(e2.ends_at, '2026-03-01T23:00:00.000Z');
  assert.equal(e2.title, '(geen titel)');
});

test('the reminder inside an entry does not become its description', () => {
  const { rows } = rowsOf(ics(['UID:r1', 'DTSTART:20260301T090000Z', 'SUMMARY:bmw', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:This is an event reminder', 'TRIGGER:-P0DT0H30M0S', 'END:VALARM']));
  assert.equal(rows[0].description, null);
});

test('a cancelled entry and an entry without a start are left out', () => {
  const { rows, stats } = rowsOf(ics(['UID:c1', 'DTSTART:20260301T090000Z', 'STATUS:CANCELLED', 'SUMMARY:x'], ['UID:c2', 'SUMMARY:geen start'], ['UID:c3', 'DTSTART:20260301T090000Z', 'SUMMARY:blijft']));
  assert.deepEqual(rows.map((r) => r.external_uid), ['c3']);
  assert.equal(stats.cancelled, 1);
  assert.equal(stats.no_start, 1);
});

test('weekly repeat: the named weekdays, every second week, until a date or a count', () => {
  assert.deepEqual(weeklyDays('FREQ=WEEKLY;BYDAY=MO', '20261102', '20261123'), ['20261102', '20261109', '20261116', '20261123']);
  assert.deepEqual(weeklyDays('FREQ=WEEKLY;WKST=SU;INTERVAL=2;BYDAY=MO', '20221017', '20221130'), ['20221017', '20221031', '20221114', '20221128']);
  assert.deepEqual(weeklyDays('FREQ=WEEKLY;UNTIL=20240726T160000Z;BYDAY=FR,MO,TH,TU,WE', '20240722', '20271231'), ['20240722', '20240723', '20240724', '20240725', '20240726']);
  assert.deepEqual(weeklyDays('FREQ=WEEKLY;WKST=MO;COUNT=3;BYDAY=SA', '20241109', '20271231'), ['20241109', '20241116', '20241123']);
  assert.equal(weeklyDays('FREQ=MONTHLY;BYMONTHDAY=1', '20240101', '20271231'), null, 'other rules are not written out');
});

test('a repeat is written out per day, minus excluded days, and a changed day replaces the generated one', () => {
  const { rows, stats } = rowsOf(ics(
    ['UID:w1', 'DTSTART;VALUE=DATE:20261102', 'DTEND;VALUE=DATE:20261103', 'RRULE:FREQ=WEEKLY;BYDAY=MO', 'EXDATE;VALUE=DATE:20261109', 'SUMMARY:update klant'],
    ['UID:w1', 'DTSTART;VALUE=DATE:20261117', 'DTEND;VALUE=DATE:20261118', 'RECURRENCE-ID;VALUE=DATE:20261116', 'SUMMARY:update klant (verzet)'],
  ), '20261130');
  assert.deepEqual(rows.map((r) => [r.external_uid, r.title]), [
    ['w1#20261102', 'update klant'],
    ['w1#20261116', 'update klant (verzet)'],
    ['w1#20261123', 'update klant'],
    ['w1#20261130', 'update klant'],
  ]);
  assert.equal(rows[1].starts_at, '2026-11-16T23:00:00.000Z', 'the changed entry sits on its new day');
  assert.equal(stats.repeats, 1);
});

test('a timed repeat keeps its clock time across the change to summer time', () => {
  const { rows } = rowsOf(ics(['UID:t1', 'DTSTART;TZID=Europe/Amsterdam:20260321T100000', 'DTEND;TZID=Europe/Amsterdam:20260321T110000', 'RRULE:FREQ=WEEKLY;COUNT=3;BYDAY=SA', 'SUMMARY:zaterdag']));
  assert.deepEqual(rows.map((r) => r.starts_at), ['2026-03-21T09:00:00.000Z', '2026-03-28T09:00:00.000Z', '2026-04-04T08:00:00.000Z']);
  assert.deepEqual(rows.map((r) => r.ends_at), ['2026-03-21T10:00:00.000Z', '2026-03-28T10:00:00.000Z', '2026-04-04T09:00:00.000Z']);
});

test('the same uid twice gives one row, so one statement never updates a row twice', () => {
  const { rows } = rowsOf(ics(['UID:dup', 'DTSTART:20260301T090000Z', 'SUMMARY:eerste'], ['UID:dup', 'DTSTART:20260301T100000Z', 'SUMMARY:tweede']));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'tweede');
});

test('SQL: quotes are doubled, null stays null, files are cut in chunks and each is one transaction', () => {
  assert.equal(sqlText("o'neil"), "'o''neil'");
  assert.equal(sqlText(null), 'null');
  const rows = Array.from({ length: 5 }, (_, i) => ({ external_uid: `u${i}`, starts_at: '2026-01-01T09:00:00.000Z', ends_at: '2026-01-01T09:30:00.000Z', all_day: false, title: `it's ${i}`, description: null, location: null }));
  const files = toSqlFiles(rows, 2);
  assert.equal(files.length, 3);
  for (const sql of files) {
    assert.match(sql, /^begin;$/m);
    assert.match(sql, /^commit;$/m);
    assert.match(sql, /on conflict \(source, external_uid\) do update set/);
  }
  assert.match(files[0], /\('google', 'u0', '2026-01-01T09:00:00.000Z', '2026-01-01T09:30:00.000Z', false, 'it''s 0', null, null\)/);
  assert.match(files[0], /file 1 of 3 \(2 rows\)/);
});

/* ── the closing SQL file ─────────────────────────────────────────────── */

test('cleanup SQL: removes only after every row of the export is there, and stops for a large number', () => {
  const sql = cleanupSql(11879, '2026-12-23T19:06:14.006Z');
  assert.match(sql, /expected constant integer := 11879;/);
  assert.match(sql, /since constant timestamptz := '2026-12-23T19:06:14.006Z';/);
  assert.match(sql, /if fresh <> expected then\s+raise exception/);
  assert.match(sql, /if stale > 593 and not allow_many then\s+raise exception/);
  assert.ok(sql.indexOf('if fresh <> expected') < sql.indexOf('delete from'), 'the check comes before the delete');
  assert.match(sql, /delete from public\.kfc_workshop_external_event where source = 'google' and imported_at < since;/);
  assert.doesNotMatch(sql, /kfc_workshop_appointment/, 'appointments are never touched');
});

test('how many removals pass without a question: 25, or 5% of the export', () => {
  assert.equal(removalLimit(100), 25);
  assert.equal(removalLimit(11879), 593);
  assert.equal(removalNeedsConfirm(25, 100), false);
  assert.equal(removalNeedsConfirm(26, 100), true);
  assert.equal(removalNeedsConfirm(593, 11879), false);
  assert.equal(removalNeedsConfirm(11878, 1), true, 'the wrong calendar: one row in the file, everything else would go');
});

/* ── .zip ─────────────────────────────────────────────────────────────── */

/** A minimal .zip, as Google Takeout-style exports are: local headers, a central directory, deflate or stored. */
function zipOf(files) {
  const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, text, stored } of files) {
    const raw = Buffer.from(text, 'utf8');
    const data = stored ? raw : deflateRawSync(raw);
    const nameBytes = Buffer.from(name, 'utf8');
    const common = [u16(20), u16(0x0800), u16(stored ? 0 : 8), u16(0), u16(0), u32(0), u32(data.length), u32(raw.length), u16(nameBytes.length), u16(0)];
    const local = Buffer.concat([u32(0x04034b50), ...common, nameBytes, data]);
    central.push(Buffer.concat([u32(0x02014b50), u16(20), ...common, u16(0), u16(0), u16(0), u32(0), u32(offset), nameBytes]));
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  return new Uint8Array(Buffer.concat([...locals, directory, u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(directory.length), u32(offset), u16(0)]));
}

test('zip: the files are found by name, still compressed, and a folder is no file', () => {
  const zip = zipOf([{ name: 'Key For Cars_x@example.ics', text: 'BEGIN:VCALENDAR' }, { name: 'map/', text: '', stored: true }, { name: 'klein.ics', text: 'abc', stored: true }]);
  const entries = zipEntries(zip);
  assert.deepEqual(entries.map((e) => [e.name, e.method, e.size]), [['Key For Cars_x@example.ics', 8, 15], ['klein.ics', 0, 3]]);
  assert.equal(Buffer.from(entries[1].compressed).toString(), 'abc');
  assert.throws(() => zipEntries(new Uint8Array([1, 2, 3, 4])), /not a zip/);
  assert.throws(() => zipEntries(zip.slice(0, zip.length - 30)), /zip/);
});

test('zip: the script takes the largest calendar, or the one that is named', () => {
  const work = ics(['UID:w1', 'DTSTART:20260710T130000Z', 'SUMMARY:seat'], ['UID:w2', 'DTSTART:20260711T130000Z', 'SUMMARY:opel']);
  const birthdays = ics(['UID:b1', 'DTSTART;VALUE=DATE:19800730', 'RRULE:FREQ=YEARLY', 'SUMMARY:verjaardag']);
  const zip = zipOf([{ name: 'Birthdays_x@example.ics', text: birthdays }, { name: 'Key For Cars_x@example.ics', text: work }]);
  const chosen = readCalendarFile(zip);
  assert.equal(chosen.entry, 'Key For Cars_x@example.ics');
  assert.deepEqual(chosen.others, ['Birthdays_x@example.ics']);
  assert.equal(rowsOf(chosen.text).rows.length, 2);
  assert.equal(readCalendarFile(zip, 'Birthdays_x@example.ics').entry, 'Birthdays_x@example.ics');
  assert.throws(() => readCalendarFile(zip, 'bestaat-niet.ics'), /--entry/);
  assert.equal(readCalendarFile(new Uint8Array(Buffer.from(work))).text, work, 'a plain .ics is read as it is');
});

/* ── the agenda's own import (importStep) ─────────────────────────────── */

const good = (over = {}) => ({ external_uid: 'u1', starts_at: '2026-07-10T13:00:00.000Z', ends_at: '2026-07-10T13:45:00.000Z', all_day: false, title: 'seat alhambra', description: null, location: null, ...over });

test('a row from the browser is taken only when it is exactly a row of the table', () => {
  assert.deepEqual(checkedRow(good()), good());
  assert.deepEqual(checkedRow({ ...good(), source: 'outlook', id: 'x', imported_at: '2020-01-01T00:00:00Z' }), good(), 'nothing but the known columns comes through');
  for (const bad of [
    null, [], 'tekst', good({ external_uid: '' }), good({ external_uid: 'x'.repeat(401) }), good({ title: '' }), good({ title: 'x'.repeat(1001) }),
    good({ starts_at: '2026-07-10 13:00' }), good({ starts_at: 'gisteren' }), good({ ends_at: '2026-07-10T13:00:00.000Z' }), good({ ends_at: '2026-07-10T12:00:00.000Z' }),
    good({ all_day: 'true' }), good({ description: 5 }), good({ description: '' }), good({ location: 'x'.repeat(501) }), good({ title: 'nul\u0000' }),
  ]) assert.equal(checkedRow(bad), null, JSON.stringify(bad)?.slice(0, 60));
});

/** The table, in memory: the same three things the database does for the CRM. */
function memoryStore() {
  const table = new Map();
  return {
    table,
    save: async (rows, importedAt) => { for (const r of rows) table.set(r.external_uid, { ...r, imported_at: importedAt }); },
    count: async (since) => ({ fresh: [...table.values()].filter((r) => r.imported_at >= since).length, stale: [...table.values()].filter((r) => r.imported_at < since).length }),
    removeBefore: async (before) => { let n = 0; for (const [k, r] of table) if (r.imported_at < before) { table.delete(k); n += 1; } return n; },
  };
}
const rowsNamed = (...uids) => uids.map((external_uid) => good({ external_uid }));
/** A whole import as the agenda does it: begin, the rows in parts, finish. Returns the last answer. */
async function runImport(store, uids, at, remove = 'auto') {
  const begin = await importStep({ action: 'begin' }, store, at);
  for (let i = 0; i < uids.length; i += 2) {
    const part = await importStep({ action: 'rows', run: begin.body.run, rows: rowsNamed(...uids.slice(i, i + 2)) }, store, at + 1000 + i);
    assert.equal(part.status, 200);
  }
  return { begin, end: await importStep({ action: 'finish', run: begin.body.run, expected: uids.length, remove }, store, at + 5000) };
}
const T0 = Date.parse('2026-11-28T10:00:00Z');
const T1 = Date.parse('2026-12-23T19:00:00Z');

test('import: a newer export updates what is there, adds what is new and removes what Google no longer has', async () => {
  const store = memoryStore();
  const first = await runImport(store, ['a', 'b', 'c'], T0);
  assert.deepEqual(first.begin.body.existing, 0);
  assert.deepEqual(first.end.body, { result: 'done', total: 3, removed: 0, kept: 0 });

  const second = await runImport(store, ['a', 'c', 'd', 'e'], T1);
  assert.equal(second.begin.body.existing, 3);
  assert.deepEqual(second.end.body, { result: 'done', total: 4, removed: 1, kept: 0 });
  assert.deepEqual([...store.table.keys()].sort(), ['a', 'c', 'd', 'e']);

  const again = await runImport(store, ['a', 'c', 'd', 'e'], T1 + 60_000);
  assert.deepEqual(again.end.body, { result: 'done', total: 4, removed: 0, kept: 0 }, 'the same file twice changes nothing');
});

test('import: when rows are missing nothing is removed', async () => {
  const store = memoryStore();
  await runImport(store, ['a', 'b', 'c'], T0);
  const begin = await importStep({ action: 'begin' }, store, T1);
  await importStep({ action: 'rows', run: begin.body.run, rows: rowsNamed('a') }, store, T1 + 1000);
  const end = await importStep({ action: 'finish', run: begin.body.run, expected: 2, remove: 'yes' }, store, T1 + 2000);
  assert.equal(end.status, 409);
  assert.equal(end.body.code, 'incomplete');
  assert.equal(store.table.size, 3);
});

test('import: a file that would remove a large share asks first, and "no" keeps the older rows', async () => {
  const store = memoryStore();
  const many = Array.from({ length: 60 }, (_, i) => `old${i}`);
  await runImport(store, many, T0);

  const wrong = await runImport(store, ['verjaardag'], T1);
  assert.deepEqual(wrong.end.body, { result: 'confirm', total: 1, stale: 60 });
  assert.equal(store.table.size, 61, 'nothing removed while the question is open');

  const kept = await importStep({ action: 'finish', run: wrong.begin.body.run, expected: 1, remove: 'no' }, store, T1 + 9000);
  assert.deepEqual(kept.body, { result: 'done', total: 1, removed: 0, kept: 60 });
  assert.equal(store.table.size, 61);

  const removed = await importStep({ action: 'finish', run: wrong.begin.body.run, expected: 1, remove: 'yes' }, store, T1 + 10_000);
  assert.deepEqual(removed.body, { result: 'done', total: 1, removed: 60, kept: 0 });
  assert.deepEqual([...store.table.keys()], ['verjaardag']);
});

test('import: a server whose clock runs behind still writes rows that count as this import', async () => {
  const store = memoryStore();
  await runImport(store, ['a'], T0);
  const begin = await importStep({ action: 'begin' }, store, T1);
  await importStep({ action: 'rows', run: begin.body.run, rows: rowsNamed('a', 'b') }, store, T1 - 20_000);
  const end = await importStep({ action: 'finish', run: begin.body.run, expected: 2, remove: 'auto' }, store, T1 + 1000);
  assert.deepEqual(end.body, { result: 'done', total: 2, removed: 0, kept: 0 });
});

test('import: bad requests are refused and write nothing', async () => {
  const store = memoryStore();
  const run = new Date(T1).toISOString();
  const step = (input, at = T1 + 1000) => importStep(input, store, at);
  assert.equal((await step({ action: 'rows', run: 'gisteren', rows: rowsNamed('a') })).body.code, 'expired');
  assert.equal((await step({ action: 'rows', run: new Date(T1 + 3_600_000).toISOString(), rows: rowsNamed('a') })).body.code, 'expired', 'a start in the future');
  assert.equal((await step({ action: 'rows', run, rows: rowsNamed('a') }, T1 + 3 * 3_600_000)).body.code, 'expired', 'an import left open for hours');
  assert.equal((await step({ action: 'rows', run, rows: [] })).status, 400);
  assert.equal((await step({ action: 'rows', run, rows: rowsNamed('a', 'a') })).status, 400, 'the same entry twice in one part');
  assert.equal((await step({ action: 'rows', run, rows: [...rowsNamed('a'), good({ external_uid: 'b', title: '' })] })).status, 400, 'one bad row refuses the part');
  assert.equal((await step({ action: 'rows', run, rows: Array.from({ length: 1001 }, (_, i) => good({ external_uid: `n${i}` })) })).status, 400);
  assert.equal((await step({ action: 'finish', run, expected: 0, remove: 'yes' })).status, 400, 'an empty export never clears the agenda');
  assert.equal((await step({ action: 'finish', run, expected: 1, remove: 'alles' })).status, 400);
  assert.equal((await step({ action: 'weg' , run })).status, 400);
  assert.equal(store.table.size, 0);
});
