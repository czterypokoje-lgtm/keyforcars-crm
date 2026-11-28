// Google Calendar export -> SQL for the workshop agenda (scripts/kfc-google-calendar-sql.mjs). Pure.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localDay, parseIcs, sqlText, toRows, toSqlFiles, weeklyDays, zonedToUtc } from '../../scripts/kfc-google-calendar-sql.mjs';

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
