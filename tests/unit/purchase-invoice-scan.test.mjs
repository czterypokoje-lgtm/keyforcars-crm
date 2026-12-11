// Reading a supplier invoice or pakbon (src/lib/purchaseInvoiceScan.ts): the line
// shape, the match order and the totals check. Pure: no network, synthetic data.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { centsOf, matchKeys, matchScanLine, normaliseLines, skuTokens, totalsCheck } from '../../src/lib/purchaseInvoiceScan.ts';

const goods = (over = {}) => ({ description: '', supplier_ref: null, ean: null, quantity: 1, unit_price_cents: null, line_total_cents: null, kind: 'goods', ...over });

test('euro to cents, rounded once; nothing readable stays null', () => {
  assert.equal(centsOf(4.995), 500);
  assert.equal(centsOf(0), 0);
  assert.equal(centsOf(-12.5), -1250);
  assert.equal(centsOf('12,50'), null);
  assert.equal(centsOf(null), null);
  assert.equal(centsOf(Number.NaN), null);
});

test('lines: the line total is rounded once, not per piece', () => {
  const [line] = normaliseLines([{ description: 'Behuizing VW', supplier_ref: 'VW-HU66', ean: null, quantity: 3, unit_price: 4.995, line_total: null, charge: false }]);
  // 3 × 4,995 = 14,985 → 1499 cents. Rounding per piece would give 3 × 500 = 1500.
  assert.equal(line.line_total_cents, 1499);
  assert.equal(line.unit_price_cents, 500);
  assert.equal(line.quantity, 3);
  assert.equal(line.supplier_ref, 'VW-HU66');
});

test('lines: a missing unit price comes from the line total, a charge is always one', () => {
  const rows = normaliseLines([
    { description: 'Transponder ID48', supplier_ref: null, ean: null, quantity: 4, unit_price: null, line_total: 100.02, charge: false },
    { description: 'Verzendkosten', supplier_ref: null, ean: null, quantity: 7, unit_price: null, line_total: 12.5, charge: true },
    { description: 'Korting', supplier_ref: null, ean: null, quantity: 1, unit_price: null, line_total: -5, charge: true },
  ]);
  assert.equal(rows[0].unit_price_cents, 2501); // 10002 / 4 = 2500,5 → 2501
  assert.equal(rows[1].kind, 'charge');
  assert.equal(rows[1].quantity, 1, 'a charge counts as one, whatever the document says');
  assert.equal(rows[2].line_total_cents, -500);
});

test('lines: a pakbon without prices keeps its aantallen; junk is dropped', () => {
  const rows = normaliseLines([
    { description: 'Sleutelbehuizing', supplier_ref: 'KB-1234', ean: '08711234567895', quantity: 2, unit_price: null, line_total: null, charge: false },
    { description: '', supplier_ref: null, ean: null, quantity: null, unit_price: null, line_total: null, charge: false },
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].quantity, rows[0].line_total_cents, rows[0].unit_price_cents], [2, null, null]);
  assert.equal(rows[0].ean, '08711234567895');
  assert.deepEqual(normaliseLines(null), []);
  assert.deepEqual(normaliseLines([{ description: 'x', ean: '12-34', quantity: 0, charge: false }])[0].ean, null, 'an EAN that is not 8 to 14 digits is no EAN');
  assert.equal(normaliseLines([{ description: 'x', quantity: 0, charge: false }])[0].quantity, 1, 'a quantity of nothing is one piece');
});

test('codes in a description, but not prices or loose numbers', () => {
  assert.deepEqual(skuTokens('Sleutelbehuizing VW HU66, ref KB-1234 (3 st.) 4.95'), ['HU66', 'KB-1234']);
  assert.deepEqual(skuTokens('Transponder 12,50 per stuk'), []);
  assert.deepEqual(skuTokens('AURC01 AURC01'), ['AURC01'], 'each code once');
});

test('match keys: EAN first, then the supplier number, then the text', () => {
  assert.deepEqual(matchKeys(goods({ ean: '08711234567895', supplier_ref: 'KB-1234', description: 'Behuizing HU66' })), ['08711234567895', 'KB-1234', 'HU66']);
  assert.deepEqual(matchKeys(goods({ supplier_ref: 'KB-1234', description: 'Behuizing KB-1234' })), ['KB-1234'], 'the same key is not looked up twice');
  assert.deepEqual(matchKeys(goods({ description: 'Verzendkosten' })), []);
});

test('matching stops at the first key that finds something', () => {
  const seen = [];
  const article = (id) => ({ id, name: id, sku: id });
  const lookup = (table) => async (key) => { seen.push(key); return table[key] ?? []; };

  return Promise.all([
    matchScanLine(goods({ ean: '08711234567895', supplier_ref: 'KB-1234', description: 'Behuizing HU66' }), lookup({ '08711234567895': [article('K-1')], 'KB-1234': [article('K-9')] })),
    matchScanLine(goods({ supplier_ref: 'KB-1234', description: 'Behuizing HU66' }), lookup({ HU66: [article('K-2'), article('K-3')] })),
    matchScanLine(goods({ description: 'Onbekend ding' }), lookup({})),
    matchScanLine(goods({ description: 'Verzendkosten', kind: 'charge' }), lookup({ ZZZ: [article('K-4')] })),
  ]).then(([byEan, several, none, charge]) => {
    assert.deepEqual([byEan.status, byEan.matched_on, byEan.articles[0].id], ['matched', '08711234567895', 'K-1']);
    assert.ok(!seen.includes('KB-1234') || seen.indexOf('08711234567895') < seen.indexOf('KB-1234'));
    assert.deepEqual([several.status, several.matched_on, several.articles.length], ['choose', 'HU66', 2]);
    assert.deepEqual([none.status, none.articles], ['unmatched', []]);
    assert.deepEqual([charge.status, charge.matched_on], ['charge', null], 'a charge line is never matched to an article');
  });
});

test('the totals the reader found against the sum of its lines', () => {
  const lines = [goods({ line_total_cents: 10000 }), goods({ line_total_cents: 2500, kind: 'charge' })];
  assert.deepEqual(totalsCheck({ lines, total_cents: 15125, vat_cents: 2625 }), { sum: 12500, gap: 0, mismatch: false });
  assert.equal(totalsCheck({ lines, total_cents: 15125, vat_cents: 2625 + 4 }).mismatch, false, 'four cents of rounding is no mismatch');
  assert.deepEqual(totalsCheck({ lines, total_cents: 20000, vat_cents: 0 }), { sum: 12500, gap: 7500, mismatch: true });
  assert.deepEqual(totalsCheck({ lines, total_cents: null, vat_cents: null }), { sum: 12500, gap: null, mismatch: false });
  assert.deepEqual(totalsCheck({ lines: [goods()], total_cents: 1000, vat_cents: null }), { sum: 0, gap: 1000, mismatch: true }, 'a pakbon without prices never matches a total');
});
