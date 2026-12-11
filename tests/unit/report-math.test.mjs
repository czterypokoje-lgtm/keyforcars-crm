// Pure report-formatting math (src/lib/kfcReportColumns.ts): money/percent/date cell
// formatting, the CSV writer's decimal-comma and formula-injection guard, and the small
// lookup helpers every report column uses. No database, no Next — kfcInventoryReports.ts
// and kfcOwnerDashboard.ts both `import 'server-only'`, so their helpers are exercised by
// the pglite integration test (tests/pglite/reports.test.mjs) instead.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCell, sheetValue, toCsv, isoDate, labelOf, reasonLabel, euro, count } from '../../src/lib/kfcReportColumns.ts';

test('formatCell: money, percent and days in Dutch and English', () => {
  assert.equal(formatCell(123456, 'money'), '\u20ac\u00a01.234,56'); // Intl: non-breaking space after the euro sign
  assert.equal(formatCell(123456, 'money', true), '\u20ac1,234.56');
  assert.equal(formatCell(12.5, 'pct'), '12,5%');
  assert.equal(formatCell(7, 'days'), '7 d');
  assert.equal(formatCell(null, 'money'), '—');
  assert.equal(formatCell(undefined, 'int'), '—');
  assert.equal(formatCell('', 'text'), '—');
  assert.equal(formatCell(true, 'text'), 'ja');
  assert.equal(formatCell(false, 'text', true), 'no');
  assert.equal(formatCell(['A', 'B'], 'list'), 'A, B');
  assert.equal(formatCell([], 'list'), '—');
});

test('formatCell: an ISO date stays a plain date, anything else goes through Intl', () => {
  assert.equal(formatCell('2026-03-01', 'date'), '2026-03-01');
  assert.equal(formatCell('2026-03', 'date'), '2026-03');
  assert.equal(formatCell('2026-03-01T10:00:00Z', 'date'), '01-03-2026');
});

test('sheetValue: money becomes a plain euro number, not a formatted string', () => {
  assert.equal(sheetValue(123456, 'money'), 1234.56);
  assert.equal(sheetValue(5, 'int'), 5);
  assert.equal(sheetValue(true, 'text'), 'ja');
  assert.equal(sheetValue(null, 'money'), null);
  assert.equal(sheetValue(['x', 'y'], 'list'), 'x, y');
});

test('toCsv: Dutch decimal comma, a leading = is defused, and separators/newlines are quoted', () => {
  const columns = [{ key: 'name', nl: 'Naam', en: 'Name', type: 'text' }, { key: 'value', nl: 'Waarde', en: 'Value', type: 'money' }];
  const csv = toCsv(columns, [{ name: '=cmd|/c calc', value: 123456 }, { name: 'Met; puntkomma', value: 0 }]);
  const lines = csv.replace(/^﻿/, '').split('\r\n');
  assert.equal(lines[0], 'Naam;Waarde');
  assert.equal(lines[1], "'=cmd|/c calc;1234,56");
  assert.equal(lines[2], '"Met; puntkomma";0');
});

test('toCsv: a money column in English uses a decimal point', () => {
  const columns = [{ key: 'value', nl: 'Waarde', en: 'Value', type: 'money' }];
  const csv = toCsv(columns, [{ value: 150075 }], true);
  assert.equal(csv.replace(/^﻿/, '').split('\r\n')[1], '1500.75');
});

test('isoDate: only a real, exact calendar date passes', () => {
  assert.equal(isoDate('2026-02-29'), null, 'not a leap year');
  assert.equal(isoDate('2024-02-29'), '2024-02-29', 'a leap year');
  assert.equal(isoDate('2026-13-01'), null);
  assert.equal(isoDate('not-a-date'), null);
  assert.equal(isoDate(undefined), null);
});

test('labelOf / reasonLabel: a known id gets its Dutch or English label, an unknown id is echoed back', () => {
  assert.equal(labelOf([{ id: 'x', nl: 'Ix', en: 'Ex' }], 'x'), 'Ix');
  assert.equal(labelOf([{ id: 'x', nl: 'Ix', en: 'Ex' }], 'x', true), 'Ex');
  assert.equal(labelOf([{ id: 'x', nl: 'Ix', en: 'Ex' }], 'onbekend'), 'onbekend');
  assert.equal(reasonLabel('sale'), 'Verkoop');
  assert.equal(reasonLabel('sale', true), 'Sale');
  assert.equal(reasonLabel('credit'), 'credit', 'a report-only reason (0164) has no move label and is echoed back');
});

test('euro / count: the dash for a missing value, otherwise a locale-formatted number', () => {
  assert.equal(euro(null), '—');
  assert.equal(euro(250), '\u20ac\u00a02,50');
  assert.equal(euro(250, true), '\u20ac2.50');
  assert.equal(count(null), '—');
  assert.equal(count(1234), '1.234');
  assert.equal(count(1234, true), '1,234');
});
