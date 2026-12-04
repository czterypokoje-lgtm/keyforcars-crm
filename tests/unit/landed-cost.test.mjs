// Spreading charges over goods lines (src/lib/landedCost.ts): the same numbers as
// kfc_allocate_charge in migration 0150 (tests/pglite/purchase-invoice.test.mjs). Pure.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocateCharges, chargeWeights } from '../../src/lib/landedCost.ts';

const sum4 = (parts) => Math.round(parts.reduce((s, x) => s + x * 10000, 0)) / 10000;

test('by value and by quantity, as the database tests', () => {
  assert.deepEqual(allocateCharges(chargeWeights([{ value: 10000, quantity: 10 }, { value: 30000, quantity: 10 }], 'value'), 1000), [250, 750]);
  assert.deepEqual(allocateCharges(chargeWeights([{ value: 30000, quantity: 10 }, { value: 10000, quantity: 30 }], 'quantity'), 1000), [250, 750]);
  assert.deepEqual(allocateCharges([56415], 3640), [3640], 'AURC01: all freight on the one goods line');
  assert.equal((56415 + allocateCharges([56415], 3640)[0]) / 200, 300.275);
});

test('the last line takes the remainder; the parts add up exactly', () => {
  const parts = allocateCharges([100, 100, 100], 100);
  assert.deepEqual(parts, [33.3333, 33.3333, 33.3334]);
  assert.equal(sum4(parts), 100);
  const odd = allocateCharges([7, 13, 29, 1], 1001);
  assert.equal(sum4(odd), 1001);
});

test('a discount is spread like a charge; rounding is half away from zero like Postgres', () => {
  assert.deepEqual(allocateCharges([5000], -500), [-500]);
  assert.deepEqual(allocateCharges([100, 100, 100], -100), [-33.3333, -33.3333, -33.3334]);
});

test('all values 0 falls back to quantity; nothing to spread over gives zeros', () => {
  assert.deepEqual(chargeWeights([{ value: 0, quantity: 2 }, { value: 0, quantity: 6 }], 'value'), [2, 6]);
  assert.deepEqual(allocateCharges([2, 6], 800), [200, 600]);
  assert.deepEqual(allocateCharges([], 800), []);
  assert.deepEqual(allocateCharges([0, 0], 800), [0, 0]);
});
