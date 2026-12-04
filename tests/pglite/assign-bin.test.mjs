// 0153: kfc_assign_bin gives an article its drawer address (A-07-3 = shelf 'A', box '07-3').
// Runs on the PGlite harness with every migration applied; stock is counted and sold through the real functions.
//   node --test --test-timeout=120000 tests/pglite/assign-bin.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { freshDb, seedBasics } from './harness.mjs';

const MIGRATION = fileURLToPath(new URL('../../supabase/migrations/0153_kfc_assign_bin.sql', import.meta.url));
const raises = (code) => (e) => e instanceof Error && e.message.includes(code);

let db;
let seed;
let seq = 0;
const key = () => `assign-test-${++seq}`;

before(async () => {
  db = await freshDb({ all: true });
  seed = await seedBasics(db);
});
after(async () => { await db?.close(); });

/** A fresh fictional article, so the tests do not see each other's stock. */
async function article() {
  const code = `TEST-BIN-${++seq}`;
  await db.sql('insert into public.kfc_articles (code, name, sku) values ($1, $2, $3)', [code, `Test artikel ${code}`, `SKU-${code}`]);
  return code;
}
async function location(shelf, box) {
  await db.sql(`insert into public.kfc_locations (warehouse, shelf, box) values ('main', $1, $2) on conflict (warehouse, shelf, box) do nothing`, [shelf, box]);
  const [row] = await db.sql(`select id from public.kfc_locations where warehouse = 'main' and shelf = $1 and box = $2`, [shelf, box]);
  return row.id;
}
const count = (code, loc, quantity, minimum = 0) =>
  db.rpc('kfc_count_bin', { p_article: code, p_location: loc, p_counted: quantity, p_minimum: minimum, p_key: key() });
const assign = async (code, shelf, box, k = key()) =>
  (await db.rpc('kfc_assign_bin', { p_article: code, p_shelf: shelf, p_box: box, p_key: k }))[0].kfc_assign_bin;

/** The article's levels as { 'A-07-3': { quantity, minimum, counted, kind } }. */
async function levels(code) {
  const rows = await db.sql(
    `select loc.shelf || '-' || loc.box as address, loc.kind, l.quantity, l.minimum, l.last_counted_at
       from public.kfc_stock_levels l join public.kfc_locations loc on loc.id = l.location_id
      where l.article_code = $1 order by 1`, [code]);
  return Object.fromEntries(rows.map((r) => [r.address, { quantity: r.quantity, minimum: r.minimum, counted: r.last_counted_at !== null, kind: r.kind }]));
}
const moves = (code) => db.sql(
  `select loc.shelf || '-' || loc.box as address, m.delta, m.quantity_after, m.reason, m.idempotency_key
     from public.kfc_stock_moves m left join public.kfc_locations loc on loc.id = m.location_id
    where m.article_code = $1 order by m.id`, [code]);
/** Every (article, location) where the cached level differs from the sum of its ledger rows. */
const drift = (code) => db.sql(
  `select coalesce(l.location_id, m.location_id) as location_id, l.quantity, m.total
     from (select location_id, quantity from public.kfc_stock_levels where article_code = $1) l
     full join (select location_id, sum(delta)::int as total from public.kfc_stock_moves
                 where article_code = $1 and location_id is not null group by location_id) m using (location_id)
    where coalesce(l.quantity, 0) <> coalesce(m.total, 0)`, [code]);

test('an article that was never counted gets a home: level 0, no count date, no ledger row', async () => {
  const code = await article();
  assert.equal(await assign(code, 'A', '07-3'), 0);
  assert.deepEqual(await levels(code), { 'A-07-3': { quantity: 0, minimum: 0, counted: false, kind: 'shelf' } });
  assert.deepEqual(await moves(code), []);
  const [loc] = await db.sql(`select warehouse, kind, technician_id from public.kfc_locations where shelf = 'A' and box = '07-3'`);
  assert.deepEqual(loc, { warehouse: 'main', kind: 'shelf', technician_id: null }, 'the drawer was created as a main-warehouse shelf');
});

test('one counted level moves whole, through the ledger; the old level row is removed', async () => {
  const code = await article();
  const old = await location('OUD', 'B1');
  await count(code, old, 5, 2);
  const k = key();
  assert.equal(await assign(code, 'A', '01-1', k), 5);

  const now = await levels(code);
  assert.deepEqual(Object.keys(now), ['A-01-1'], 'the article shows one address');
  assert.deepEqual(now['A-01-1'], { quantity: 5, minimum: 2, counted: true, kind: 'shelf' }, 'minimum and count date came along');
  const ledger = await moves(code);
  assert.deepEqual(ledger.slice(1), [
    { address: 'OUD-B1', delta: -5, quantity_after: 0, reason: 'transfer', idempotency_key: `${k}:out` },
    { address: 'A-01-1', delta: 5, quantity_after: 5, reason: 'transfer', idempotency_key: `${k}:in` },
  ]);
  assert.deepEqual(await drift(code), [], 'level = sum(ledger) on every location');
  const [position] = await db.sql('select physical, available from public.kfc_stock_position where article_code = $1', [code]);
  assert.deepEqual([Number(position.physical), Number(position.available)], [5, 5], 'the totals did not change');
});

test('an old level at zero is removed and its minimum is kept', async () => {
  const code = await article();
  const old = await location('OUD', 'B2');
  await count(code, old, 3, 4);
  await count(code, old, 0, 4);
  assert.equal(await assign(code, 'A', '01-2'), 0);
  assert.deepEqual(await levels(code), { 'A-01-2': { quantity: 0, minimum: 4, counted: true, kind: 'shelf' } });
  assert.equal((await moves(code)).filter((m) => m.reason === 'transfer').length, 0, 'nothing to move, so no transfer rows');
  assert.deepEqual(await drift(code), []);
});

test('a drawer that stands below zero moves as it is', async () => {
  const code = await article();
  const old = await location('OUD', 'B3');
  await count(code, old, 1);
  await db.rpc('kfc_book_move', { p_article: code, p_location: old, p_delta: -3, p_reason: 'sale', p_key: key() });
  assert.equal(await assign(code, 'A', '01-3'), -2);
  assert.deepEqual(await levels(code), { 'A-01-3': { quantity: -2, minimum: 0, counted: true, kind: 'shelf' } });
  assert.deepEqual(await drift(code), []);
});

test('stock in the target drawer and in another one is two places: refused, nothing changes', async () => {
  const code = await article();
  const spare = await location('Z', '04');
  const target = await location('A', '01-4');
  await count(code, spare, 20);
  await count(code, target, 6);
  const before = await levels(code);
  await assert.rejects(assign(code, 'A', '01-4'), raises('KFC_SEVERAL_LOCATIONS'));
  assert.deepEqual(await levels(code), before);
  assert.equal((await moves(code)).filter((m) => m.reason === 'transfer').length, 0);
  assert.deepEqual(await drift(code), []);
});

test('two other levels with stock are refused and nothing changes', async () => {
  const code = await article();
  await count(code, await location('OUD', 'B5'), 2);
  await count(code, await location('OUD', 'B6'), 3);
  const before = await levels(code);
  await assert.rejects(assign(code, 'A', '01-5'), raises('KFC_SEVERAL_LOCATIONS'));
  assert.deepEqual(await levels(code), before);
  assert.equal((await db.sql(`select 1 from public.kfc_locations where shelf = 'A' and box = '01-5'`)).length, 0, 'the refused call left no drawer behind');
  // Into one of the two is refused as well: merging two drawers is a transfer a person books.
  await assert.rejects(assign(code, 'OUD', 'B5'), raises('KFC_SEVERAL_LOCATIONS'));
  assert.deepEqual(await levels(code), before);
  assert.deepEqual(await drift(code), []);
});

test('a second call is a no-op; the same key never books twice', async () => {
  const code = await article();
  await count(code, await location('OUD', 'B7'), 7);
  const k = key();
  assert.equal(await assign(code, 'A', '02-1', k), 7);
  const [state, ledger] = [await levels(code), await moves(code)];

  assert.equal(await assign(code, 'A', '02-1', k), 7, 'the same key reports what the first call moved');
  assert.equal(await assign(code, 'A', '02-1'), 0, 'a new key on the same target moves nothing');
  assert.deepEqual(await levels(code), state);
  assert.deepEqual(await moves(code), ledger);
  await assert.rejects(assign(code, 'A', '02-2', k), raises('KFC_BAD_TRANSFER'), 'a key cannot be reused for another drawer');
});

test('quarantine is not a target and its level is never touched', async () => {
  const code = await article();
  await count(code, await location('OUD', 'B8'), 4);
  await count(code, seed.quarantine, 2);
  await count(code, seed.quarantine, 0); // a quarantine level at zero stays too
  await count(code, seed.quarantine, 2);
  await assert.rejects(assign(code, 'QUARANTAINE', 'Q1'), raises('KFC_QUARANTINE_TARGET'));

  assert.equal(await assign(code, 'A', '03-1'), 4, 'only the shelf stock moved');
  assert.deepEqual(await levels(code), {
    'A-03-1': { quantity: 4, minimum: 0, counted: true, kind: 'shelf' },
    'QUARANTAINE-Q1': { quantity: 2, minimum: 0, counted: true, kind: 'quarantine' },
  });
  assert.deepEqual(await drift(code), []);
});

test('two articles may share a drawer; bad input is refused', async () => {
  const [one, two] = [await article(), await article()];
  await assign(one, 'B', '01-1');
  await assign(two, 'B', '01-1');
  assert.deepEqual(Object.keys(await levels(one)), ['B-01-1']);
  assert.deepEqual(Object.keys(await levels(two)), ['B-01-1']);
  await assert.rejects(assign('TEST-BESTAAT-NIET', 'B', '01-1'), raises('KFC_UNKNOWN_ARTICLE'));
  await assert.rejects(assign(one, 'b', '01-1'), raises('KFC_BAD_ADDRESS'));
  await assert.rejects(assign(one, 'B', ''), raises('KFC_BAD_ADDRESS'));
});

test('server only: anon and authenticated cannot execute it; the file can be run twice', async () => {
  const [acl] = await db.sql(
    `select has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
            has_function_privilege('service_role', p.oid, 'execute') as service
       from pg_proc p where p.proname = 'kfc_assign_bin'`);
  assert.deepEqual(acl, { anon: false, authenticated: false, service: true });
  const again = await freshDb({ all: true });
  try {
    await again.pg.exec('reset role');
    await again.pg.exec(readFileSync(MIGRATION, 'utf8'));
  } finally { await again.close(); }
});
