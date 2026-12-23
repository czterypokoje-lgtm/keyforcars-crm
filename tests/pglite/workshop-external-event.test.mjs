// Imported calendar entries (0147): the generated SQL loads, a second run updates instead of duplicating,
// the table is closed to anon/authenticated, and an imported entry never takes a seat from a real booking.
// Runs on the PGlite harness (migrations through 0135 + 0147).
//   node --test tests/pglite/workshop-external-event.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './harness.mjs';
import { cleanupSql, parseIcs, toRows, toSqlFiles } from '../../scripts/kfc-google-calendar-sql.mjs';

const setup = () => freshDb({ plus: ['0147_kfc_workshop_external_event.sql'] });
const ics = (...events) => ['BEGIN:VCALENDAR', ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
const sqlFor = (text) => toSqlFiles(toRows(parseIcs(text), '20271231').rows);
const entries = (db) => db.sql('select external_uid, title, all_day, starts_at::text, ends_at::text from public.kfc_workshop_external_event order by starts_at, external_uid');

test('the generated SQL loads, and running it again updates the rows instead of adding them', async () => {
  const db = await setup();
  try {
    const first = ics(
      ['UID:g1', 'DTSTART:20260710T130000Z', 'DTEND:20260710T134500Z', "SUMMARY:15 uur seat alhambra 'o9", 'DESCRIPTION:regel een\\nregel twee'],
      ['UID:g2', 'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261202', 'SUMMARY:laat auto staan'],
    );
    for (const sql of sqlFor(first)) await db.pg.exec(sql);
    assert.deepEqual((await entries(db)).map((r) => [r.external_uid, r.title, r.all_day]), [
      ['g1', "15 uur seat alhambra 'o9", false],
      ['g2', 'laat auto staan', true],
    ]);

    const changed = ics(['UID:g1', 'DTSTART:20260710T140000Z', 'DTEND:20260710T144500Z', 'SUMMARY:16 uur seat alhambra']);
    for (const sql of sqlFor(changed)) await db.pg.exec(sql);
    const rows = await entries(db);
    assert.equal(rows.length, 2, 'no duplicate, and an entry missing from a later file stays');
    assert.equal(rows.find((r) => r.external_uid === 'g1').title, '16 uur seat alhambra');
  } finally { await db.close(); }
});

test('the closing file removes what a newer export no longer holds, and nothing when a file was skipped', async () => {
  const db = await setup();
  const wait = () => new Promise((done) => setTimeout(done, 15));
  const uids = async () => (await entries(db)).map((r) => r.external_uid);
  const event = (uid, hour = 13) => [`UID:${uid}`, `DTSTART:20260710T${hour}0000Z`, `DTEND:20260710T${hour}4500Z`, `SUMMARY:regel ${uid}`];
  try {
    for (const sql of sqlFor(ics(event('g1'), event('g2'), event('g3')))) await db.pg.exec(sql);
    await wait();

    // A newer export: g2 was deleted in Google, g4 is new, g1 moved an hour.
    const newer = toRows(parseIcs(ics(event('g1', 14), event('g3'), event('g4'))), '20271231').rows;
    const since = new Date().toISOString();
    await wait();
    const files = toSqlFiles(newer, 2);
    assert.equal(files.length, 2);

    // Only the first file has run: the closing file must refuse and leave everything.
    await db.pg.exec(files[0]);
    await assert.rejects(db.pg.exec(cleanupSql(newer.length, since)), /Not every file of this export has run: 2 of 3 rows/);
    assert.deepEqual((await uids()).sort(), ['g1', 'g2', 'g3', 'g4'], 'nothing removed: g2 is still there');
    assert.match((await entries(db)).find((r) => r.external_uid === 'g1').starts_at, / 13:00:00/, 'g1 is in the file that has not run yet');

    await db.pg.exec(files[1]);
    await db.pg.exec(cleanupSql(newer.length, since));
    assert.deepEqual((await uids()).sort(), ['g1', 'g3', 'g4'], 'g2 is gone, g4 is new');
    assert.match((await entries(db)).find((r) => r.external_uid === 'g1').starts_at, / 14:00:00/);

    // Running the closing file again is harmless.
    await db.pg.exec(cleanupSql(newer.length, since));
    assert.equal((await entries(db)).length, 3);
  } finally { await db.close(); }
});

test('the closing file stops when a large share would go, until someone allows it', async () => {
  const db = await setup();
  try {
    const old = Array.from({ length: 30 }, (_, i) => [`UID:old${i}`, 'DTSTART:20260710T130000Z', 'DTEND:20260710T134500Z', `SUMMARY:oud ${i}`]);
    for (const sql of sqlFor(ics(...old))) await db.pg.exec(sql);
    await new Promise((done) => setTimeout(done, 15));
    const since = new Date().toISOString();
    await new Promise((done) => setTimeout(done, 15));
    for (const sql of sqlFor(ics(['UID:b1', 'DTSTART;VALUE=DATE:20260730', 'SUMMARY:verjaardag']))) await db.pg.exec(sql);

    await assert.rejects(db.pg.exec(cleanupSql(1, since)), /30 entries are no longer in the export/);
    assert.equal((await entries(db)).length, 31);
    await db.pg.exec(cleanupSql(1, since).replace('allow_many constant boolean := false;', 'allow_many constant boolean := true;'));
    assert.deepEqual((await entries(db)).map((r) => r.external_uid), ['b1']);
  } finally { await db.close(); }
});

test('an entry needs a title and an end after its start', async () => {
  const db = await setup();
  try {
    const insert = (title, start, end) => db.sql(
      'insert into public.kfc_workshop_external_event (external_uid, starts_at, ends_at, title) values ($1, $2, $3, $4)', [`x-${title}-${start}`, start, end, title]);
    await assert.rejects(insert('', '2026-07-10T13:00:00Z', '2026-07-10T14:00:00Z'));
    await assert.rejects(insert('om', '2026-07-10T13:00:00Z', '2026-07-10T13:00:00Z'));
    await insert('goed', '2026-07-10T13:00:00Z', '2026-07-10T14:00:00Z');
    assert.equal((await entries(db)).length, 1);
  } finally { await db.close(); }
});

test('only the service role reads the table', async () => {
  const db = await setup();
  try {
    for (const role of ['anon', 'authenticated']) {
      await db.pg.exec(`set role ${role}`);
      await assert.rejects(db.pg.query('select count(*) from public.kfc_workshop_external_event'), /permission denied/, role);
      await db.pg.exec('set role service_role');
    }
    assert.equal((await db.sql('select count(*)::int as n from public.kfc_workshop_external_event'))[0].n, 0);
  } finally { await db.close(); }
});

test('an imported entry over the whole day does not stop a real booking at that time', async () => {
  const db = await setup();
  try {
    // Tuesday of next week, 10:00 on the workshop clock: inside the seeded opening hours (Tue 09:00-18:00).
    const [{ at }] = await db.sql(`
      select (((date_trunc('week', (now() at time zone 'Europe/Amsterdam')) + interval '8 days 10 hours')) at time zone 'Europe/Amsterdam')::text as at`);
    await db.sql(`
      insert into public.kfc_workshop_external_event (external_uid, starts_at, ends_at, all_day, title)
      values ('block-1', $1::timestamptz - interval '10 hours', $1::timestamptz + interval '14 hours', true, 'auto blijft de hele dag staan')`, [at]);
    const [service] = await db.sql(`select id from public.kfc_workshop_service where code = 'sleutel-bijmaken'`);
    const [booked] = await db.sql(
      `select result, reference from public.kfc_workshop_book($1, $2::timestamptz, null, 'crm', 'Test Klant', '+31600000000', null, null, null, null, null, 'ext-test-1', null)`,
      [service.id, at]);
    assert.equal(booked.result, 'booked');
    assert.match(booked.reference, /^WS-/);
  } finally { await db.close(); }
});
