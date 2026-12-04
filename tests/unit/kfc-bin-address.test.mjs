// Drawer addresses (src/lib/kfcBinAddress.ts): A-07-3 = shelf 'A' + box '07-3'. Pure: no database, no React.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';

// The install is read once, when src/config/install.ts loads: this file runs as KeyForCars.
process.env.CRM_INSTALL = 'keyforcars';
const { binAddress, binLabel, cabinetAddresses, compareBinAddress, fillDrawers, overviewLocation, parseAssignLines, parseBinAddress } =
  await import('../../src/lib/kfcBinAddress.ts');

test('binAddress joins shelf and box; empty when both are empty', () => {
  assert.equal(binAddress('A', '07-3'), 'A-07-3');
  assert.equal(binAddress('Z', '01'), 'Z-01');
  assert.equal(binAddress('', ''), '');
  assert.equal(binAddress(null, undefined), '');
  assert.equal(binAddress('A', ''), 'A');
});

test('parseBinAddress trims, uppercases and splits at the first hyphen', () => {
  assert.deepEqual(parseBinAddress('A-07-3'), { shelf: 'A', box: '07-3' });
  assert.deepEqual(parseBinAddress('  a-07-3 '), { shelf: 'A', box: '07-3' });
  assert.deepEqual(parseBinAddress('Z-01'), { shelf: 'Z', box: '01' });
  for (const bad of ['', 'A', 'A-', '-07-3', 'A 07 3', 'A-07/3', 'A-07-3;', `A-${'1'.repeat(25)}`]) assert.equal(parseBinAddress(bad), null, bad);
  // Round trip: what is shown parses back to what is stored.
  assert.deepEqual(parseBinAddress(binAddress('B', '22-6')), { shelf: 'B', box: '22-6' });
});

test('compareBinAddress sorts in walking order: cabinet, row, column', () => {
  const sorted = ['B-01-1', 'A-10-1', 'A-07-3', 'A-07-10', 'A-7-2', 'A-01-6', 'AB-01-1'].sort(compareBinAddress);
  assert.deepEqual(sorted, ['A-01-6', 'A-7-2', 'A-07-3', 'A-07-10', 'A-10-1', 'AB-01-1', 'B-01-1']);
  assert.equal(compareBinAddress('A-07-3', 'A-07-3'), 0);
  assert.ok(compareBinAddress('A-07', 'A-07-1') < 0);
});

test('binLabel and overviewLocation show one address on KeyForCars', () => {
  assert.equal(binLabel('A', '07-3'), 'A-07-3');
  assert.equal(binLabel('A', '07-3', ' · '), 'A-07-3');
  assert.equal(binLabel('', ''), '');
  assert.equal(overviewLocation('main/A/07-3'), 'main / A-07-3');
});

test('parseAssignLines reads SKU;ADDRESS, with tab or comma too, and reports what it cannot read', () => {
  const lines = parseAssignLines('BMRC14;A-07-3\n\nvw-key 1\tb-01-1\r\nKIRK24 , A-22-6\nALLEEN\nX;geen adres');
  assert.deepEqual(lines.map(({ line, sku, shelf, box }) => [line, sku, shelf, box]), [
    [1, 'BMRC14', 'A', '07-3'], [3, 'VW-KEY 1', 'B', '01-1'], [4, 'KIRK24', 'A', '22-6'], [5, 'ALLEEN', '', ''], [6, 'X', '', ''],
  ]);
  assert.deepEqual(lines.map((l) => !!l.problem), [false, false, false, true, true]);
  assert.match(lines[3].problem, /SKU;ADRES/);
  assert.match(lines[4].problem, /Ongeldig adres/);
  assert.deepEqual(parseAssignLines('  \n\n'), []);
});

test('cabinetAddresses lists every drawer in reading order', () => {
  const all = cabinetAddresses('a', 22, 6);
  assert.equal(all.length, 132);
  assert.deepEqual(all.slice(0, 7), ['A-01-1', 'A-01-2', 'A-01-3', 'A-01-4', 'A-01-5', 'A-01-6', 'A-02-1']);
  assert.equal(all.at(-1), 'A-22-6');
  assert.ok(all.every((address) => parseBinAddress(address)));
  assert.deepEqual(cabinetAddresses('', 22, 6), []);
  assert.deepEqual(cabinetAddresses('A-B', 22, 6), []);
  assert.deepEqual(cabinetAddresses('A', 0, 6), []);
});

test('fillDrawers fills left to right, top to bottom; an empty line or "-" skips a drawer', () => {
  assert.deepEqual(fillDrawers({ cabinet: 'a', skus: 'S1\ns2\n\nS4\n-\nS6\nS7\n' }), [
    { sku: 'S1', address: 'A-01-1' }, { sku: 'S2', address: 'A-01-2' }, { sku: 'S4', address: 'A-01-4' },
    { sku: 'S6', address: 'A-01-6' }, { sku: 'S7', address: 'A-02-1' },
  ]);
});

test('fillDrawers starts at the given row and column and honours the number of columns', () => {
  assert.deepEqual(fillDrawers({ cabinet: 'B', columns: 3, startRow: 7, startColumn: 3, skus: 'S1\nS2\nS3\nS4\nS5' }), [
    { sku: 'S1', address: 'B-07-3' }, { sku: 'S2', address: 'B-08-1' }, { sku: 'S3', address: 'B-08-2' },
    { sku: 'S4', address: 'B-08-3' }, { sku: 'S5', address: 'B-09-1' },
  ]);
  assert.equal(fillDrawers({ cabinet: 'A', startRow: 22, startColumn: 6, skus: 'S1' })[0].address, 'A-22-6');
});

test('fillDrawers returns nothing for a cabinet or a start it cannot use', () => {
  assert.deepEqual(fillDrawers({ cabinet: '', skus: 'S1' }), []);
  assert.deepEqual(fillDrawers({ cabinet: 'A-1', skus: 'S1' }), []);
  assert.deepEqual(fillDrawers({ cabinet: 'A', columns: 6, startColumn: 7, skus: 'S1' }), []);
  assert.deepEqual(fillDrawers({ cabinet: 'A', columns: 0, skus: 'S1' }), []);
  assert.deepEqual(fillDrawers({ cabinet: 'A', startRow: 1.5, skus: 'S1' }), []);
  assert.deepEqual(fillDrawers({ cabinet: 'A', skus: '\n-\n' }), []);
});
