// A booking answers with what changed; the screen patches it in (applyStockDelta
// in src/lib/keyforcarsStock.ts). Pure: no server, no React.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MOVE_HISTORY, applyStockDelta } from '../../src/lib/keyforcarsStock.ts';

const bin = (article, shelf, box, quantity, minimum = 0) => ({ article, shelf, box, quantity, minimum });
const move = (id, article, shelf, box, delta, after) => ({ id, article, operation: 'count', shelf, box, delta, after, time: '2026-12-11T10:00:00.000Z' });

const base = {
  workshop: [],
  bins: [bin('KFC-1-1', 'A', '01', 5), bin('KFC-1-1', 'A', '02', 2), bin('KFC-1-9', 'B', '07', 4)],
  moves: [move('old', 'KFC-1-1', 'A', '01', 5, 5)],
  photos: { 'KFC-1-1': '1' },
};

test('transfer: both bins of the article come back, other articles are untouched', () => {
  const next = applyStockDelta(base, {
    articles: ['KFC-1-1'],
    bins: [bin('KFC-1-1', 'A', '01', 3), bin('KFC-1-1', 'A', '02', 4)],
    moves: [
      { ...move('k:out', 'KFC-1-1', 'A', '01', -2, 3), operation: 'transfer' },
      { ...move('k:in', 'KFC-1-1', 'A', '02', 2, 4), operation: 'transfer' },
    ],
    positions: [{ article_code: 'KFC-1-1', physical: 7, unusable: 0, reserved: 0, available: 7, incoming: 0 }],
  });
  assert.deepEqual(next.bins.filter((row) => row.article === 'KFC-1-1').map((row) => [row.box, row.quantity]), [['01', 3], ['02', 4]]);
  assert.deepEqual(next.bins.filter((row) => row.article === 'KFC-1-9'), base.bins.slice(2));
  assert.deepEqual(next.moves.map((row) => row.id), ['k:out', 'k:in', 'old']);
  assert.equal(next.photos['KFC-1-1'], '1');
});

test('count to zero leaves the bin at zero, and a bin the server no longer has is dropped', () => {
  const next = applyStockDelta(base, {
    articles: ['KFC-1-1'],
    bins: [bin('KFC-1-1', 'A', '01', 0)],
    moves: [move('zero', 'KFC-1-1', 'A', '01', -5, 0)],
    positions: [],
  });
  assert.deepEqual(next.bins.filter((row) => row.article === 'KFC-1-1'), [bin('KFC-1-1', 'A', '01', 0)]);
  assert.equal(next.moves[0].after, 0);
});

test('a sale may leave the bin negative', () => {
  const next = applyStockDelta(base, {
    articles: ['KFC-1-9'],
    bins: [bin('KFC-1-9', 'B', '07', -1)],
    moves: [{ ...move('sold', 'KFC-1-9', 'B', '07', -5, -1), operation: 'sale' }],
    positions: [],
  });
  assert.equal(next.bins.find((row) => row.article === 'KFC-1-9').quantity, -1);
});

test('the journal keeps its cap of 2.000 moves, newest first', () => {
  const many = { ...base, moves: Array.from({ length: MOVE_HISTORY }, (_, index) => move(`m${index}`, 'KFC-1-9', 'B', '07', 1, index)) };
  const next = applyStockDelta(many, { articles: ['KFC-1-9'], bins: [], moves: [move('new', 'KFC-1-9', 'B', '07', 1, 1)], positions: [] });
  assert.equal(next.moves.length, MOVE_HISTORY);
  assert.equal(next.moves[0].id, 'new');
  assert.equal(next.moves.at(-1).id, `m${MOVE_HISTORY - 2}`);
});

test('a retried booking answers with the move it already booked; the journal shows it once', () => {
  const booked = move('k1', 'KFC-1-9', 'B', '07', 1, 5);
  const once = applyStockDelta(base, { articles: ['KFC-1-9'], bins: [], moves: [booked], positions: [] });
  const twice = applyStockDelta(once, { articles: ['KFC-1-9'], bins: [], moves: [booked], positions: [] });
  assert.equal(twice.moves.filter((row) => row.id === 'k1').length, 1);
});

test('an article the screen has never seen is added, with its photo and bulk count', () => {
  const next = applyStockDelta(base, {
    articles: ['KFC-3-7'],
    bins: [bin('KFC-3-7', 'C', '03', 9, 2)],
    moves: [move('fresh', 'KFC-3-7', 'C', '03', 9, 9)],
    positions: [{ article_code: 'KFC-3-7', physical: 9, unusable: 0, reserved: 0, available: 9, incoming: 0 }],
    photos: { 'KFC-3-7': '42' },
    batch: { id: 'b1', time: '2026-12-11T10:00:00.000Z', lines: 1, photos: ['aa'] },
  });
  assert.deepEqual(next.bins.filter((row) => row.article === 'KFC-3-7'), [bin('KFC-3-7', 'C', '03', 9, 2)]);
  assert.equal(next.bins.length, base.bins.length + 1);
  assert.equal(next.photos['KFC-3-7'], '42');
  assert.deepEqual(next.batches.map((row) => row.id), ['b1']);
  assert.equal(next.moves[0].id, 'fresh');
});
