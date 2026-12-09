/**
 * 0156: an order the shop completed itself leaves the stock. kfc_settle_completed_order books the 'sale'
 * that kfc_ship_order refuses for such an order (status is not 'processing'), kfc_settle_completed_orders
 * sweeps every one that is still open. Run: node --test --test-timeout=120000 tests/pglite/settle-completed-orders.test.mjs
 *
 * Orders are written the way kfcWoo.upsertOrder writes them; stock moves only through the real RPCs.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { freshDb } from './harness.mjs';

let db;
let seq = 0;
let wooId = 7000;
const HOUR = 3600_000;
const later = () => new Date(Date.now() + HOUR).toISOString().slice(0, 19);   // WooCommerce style, UTC, no zone
const earlier = () => new Date(Date.now() - HOUR).toISOString().slice(0, 19);

before(async () => { db = await freshDb({ all: true }); });
after(async () => { await db?.close(); });

async function article() {
  const code = `TEST-SET-${++seq}`;
  await db.sql('insert into public.kfc_articles (code, name, sku, purchase_price_cents) values ($1, $2, $3, 750)', [code, `Test artikel ${code}`, `SKU-${code}`]);
  return code;
}
async function shelf() {
  const [row] = await db.sql(`insert into public.kfc_locations (warehouse, shelf, box, kind) values ('main', 'S', $1, 'shelf') returning id`, [`${++seq}`]);
  return row.id;
}
const count = (code, loc, quantity) =>
  db.rpc('kfc_count_bin', { p_article: code, p_location: loc, p_counted: quantity, p_minimum: 0, p_key: `count-${randomUUID()}` });

/** Like kfcWoo.upsertOrder: the order row, then its lines (the line trigger runs the allocator). */
async function order(lines, { status = 'processing', fulfilment = 'open', completed = null } = {}) {
  const now = new Date().toISOString();
  const id = ++wooId;
  const raw = { id, source: 'pglite-test', ...(completed ? { date_completed_gmt: completed } : {}) };
  const [row] = await db.sql(
    `insert into public.kfc_shop_orders (shop, woo_order_id, number, status, created_at, modified_at, paid_at, currency, country,
       total_incl_cents, tax_cents, total_excl_cents, shipping_incl_cents, fulfilment, raw, imported_at)
     values ('keyforcars.nl', $1, $2, $3, $4, $4, $4, 'EUR', 'NL', 12100, 2100, 10000, 0, $5, $6, $4) returning id`,
    [id, String(id), status, now, fulfilment, raw]);
  const ids = [];
  for (const [i, line] of lines.entries()) {
    const [l] = await db.sql(
      `insert into public.kfc_shop_order_lines (order_id, woo_line_id, sku, name, article_code, quantity, unit_incl_cents, total_excl_cents)
       values ($1, $2, $3, $4, $5, $6, 1210, $7) returning id`,
      [row.id, id * 10 + i, line.article ?? 'UNMAPPED-SKU', `Regel ${i + 1}`, line.article ?? null, line.quantity, 1000 * line.quantity]);
    ids.push(l.id);
  }
  return { id: row.id, lines: ids };
}
/** The shop completes an order the CRM already knows: only status, raw and modified_at change (fulfilment is kept). */
const complete = (id, completed) => db.sql(
  `update public.kfc_shop_orders set status = 'completed', modified_at = now(), raw = raw || $2::jsonb where id = $1`,
  [id, { date_completed_gmt: completed }]);

const settle = async (id) => (await db.rpc('kfc_settle_completed_order', { p_order: id }))[0].kfc_settle_completed_order;
const sweep = async (limit = 200) => (await db.rpc('kfc_settle_completed_orders', { p_limit: limit }))[0].kfc_settle_completed_orders;
const level = async (code, loc) =>
  (await db.sql('select quantity from public.kfc_stock_levels where article_code = $1 and location_id = $2', [code, loc]))[0]?.quantity ?? 0;
const orderRow = async (id) => (await db.sql('select status, fulfilment from public.kfc_shop_orders where id = $1', [id]))[0];
const lineRows = (id) => db.sql(
  `select l.reserved, l.state,
          (select coalesce(sum(m.delta), 0)::int from public.kfc_stock_moves m where m.order_line_id = l.id and m.reason = 'sale') as sold
     from public.kfc_shop_order_lines l where l.order_id = $1 order by l.woo_line_id`, [id]);
const held = async (code) => (await db.sql('select coalesce(sum(delta), 0)::int as n from public.kfc_reservations where article_code = $1', [code]))[0].n;

test('an order that was open in the CRM and then completed in the shop leaves the stock', async () => {
  const a = await article(); const s = await shelf();
  await count(a, s, 5);
  const o = await order([{ article: a, quantity: 2 }]);
  assert.equal((await lineRows(o.id))[0].reserved, 2);
  await complete(o.id, later());
  // This is the stuck state: the shop is done, the CRM still says open, kfc_ship_order refuses it.
  assert.deepEqual(await orderRow(o.id), { status: 'completed', fulfilment: 'open' });
  await assert.rejects(db.rpc('kfc_ship_order', { p_order: o.id, p_key: randomUUID() }), /KFC_NOT_PAID/);
  assert.equal(await level(a, s), 5);

  assert.deepEqual(await settle(o.id), { settled: true, lines: 1, pieces: 2, short: 0, before_count: 0 });
  assert.equal(await level(a, s), 3);
  assert.deepEqual(await orderRow(o.id), { status: 'completed', fulfilment: 'external' });
  assert.deepEqual(await lineRows(o.id), [{ reserved: 0, state: 'shipped', sold: -2 }]);
  assert.equal(await held(a), 0);

  // Again: nothing more.
  assert.deepEqual(await settle(o.id), { settled: false, lines: 0, pieces: 0, short: 0, before_count: 0 });
  assert.equal(await level(a, s), 3);
});

test('an order first seen as completed (external) leaves the stock too', async () => {
  const a = await article(); const s = await shelf();
  await count(a, s, 4);
  const o = await order([{ article: a, quantity: 1 }], { status: 'completed', fulfilment: 'external', completed: later() });
  assert.deepEqual(await settle(o.id), { settled: true, lines: 1, pieces: 1, short: 0, before_count: 0 });
  assert.equal(await level(a, s), 3);
});

test('a count after the shop completed the order already misses the pieces: nothing is booked', async () => {
  const a = await article(); const s = await shelf();
  await count(a, s, 4);
  const o = await order([{ article: a, quantity: 3 }], { status: 'completed', fulfilment: 'external', completed: earlier() });
  assert.deepEqual(await settle(o.id), { settled: true, lines: 1, pieces: 0, short: 0, before_count: 3 });
  assert.equal(await level(a, s), 4);
  assert.deepEqual(await lineRows(o.id), [{ reserved: 0, state: 'shipped', sold: 0 }]);
  // And it stays that way, also after a later count.
  await count(a, s, 6);
  assert.equal((await settle(o.id)).settled, false);
  assert.equal(await level(a, s), 6);
});

test('without a completion date the order\'s modified_at decides', async () => {
  const a = await article(); const s = await shelf();
  const o = await order([{ article: a, quantity: 1 }], { status: 'completed', fulfilment: 'external' });
  await count(a, s, 4);   // counted after the order was last modified
  assert.deepEqual(await settle(o.id), { settled: true, lines: 1, pieces: 0, short: 0, before_count: 1 });
  assert.equal(await level(a, s), 4);
});

test('an article without any stock history books nothing', async () => {
  const a = await article();
  const o = await order([{ article: a, quantity: 2 }], { status: 'completed', fulfilment: 'external', completed: later() });
  assert.deepEqual(await settle(o.id), { settled: true, lines: 1, pieces: 0, short: 0, before_count: 2 });
  assert.equal((await db.sql('select count(*)::int as n from public.kfc_stock_moves where article_code = $1', [a]))[0].n, 0);
});

test('more sold than counted: the shelf goes to zero, never below, and the rest is reported short', async () => {
  const a = await article(); const s = await shelf();
  await count(a, s, 2);
  const o = await order([{ article: a, quantity: 5 }], { status: 'completed', fulfilment: 'external', completed: later() });
  assert.deepEqual(await settle(o.id), { settled: true, lines: 1, pieces: 2, short: 3, before_count: 0 });
  assert.equal(await level(a, s), 0);
  assert.deepEqual(await lineRows(o.id), [{ reserved: 0, state: 'shipped', sold: -2 }]);
});

test('two bins: the fullest first, then the next', async () => {
  const a = await article(); const s1 = await shelf(); const s2 = await shelf();
  await count(a, s1, 2); await count(a, s2, 4);
  const o = await order([{ article: a, quantity: 5 }], { status: 'completed', fulfilment: 'external', completed: later() });
  assert.deepEqual(await settle(o.id), { settled: true, lines: 1, pieces: 5, short: 0, before_count: 0 });
  assert.equal(await level(a, s2), 0);
  assert.equal(await level(a, s1), 1);
});

test('unlocated stock is used only for an article without a bin', async () => {
  const a = await article();
  await db.rpc('kfc_book_move', { p_article: a, p_location: null, p_delta: 3, p_reason: 'received', p_key: `recv-${randomUUID()}` });
  const o = await order([{ article: a, quantity: 5 }], { status: 'completed', fulfilment: 'external', completed: later() });
  assert.deepEqual(await settle(o.id), { settled: true, lines: 1, pieces: 3, short: 2, before_count: 0 });
  assert.equal((await db.sql('select coalesce(sum(delta), 0)::int as n from public.kfc_stock_moves where article_code = $1', [a]))[0].n, 0);
});

test('an unmapped line and a line that already has its sale are only marked', async () => {
  const a = await article(); const s = await shelf();
  await count(a, s, 5);
  const o = await order([{ quantity: 1 }, { article: a, quantity: 2 }], { status: 'completed', fulfilment: 'external', completed: later() });
  await db.rpc('kfc_book_move', { p_article: a, p_location: s, p_delta: -2, p_reason: 'sale', p_key: `sale-${randomUUID()}`, p_order_line_id: o.lines[1] });
  assert.deepEqual(await settle(o.id), { settled: true, lines: 2, pieces: 0, short: 0, before_count: 0 });
  assert.equal(await level(a, s), 3);
});

test('orders that are not the shop\'s own completion are left alone', async () => {
  const a = await article(); const s = await shelf();
  await count(a, s, 5);
  const open = await order([{ article: a, quantity: 1 }]);
  const cancelled = await order([{ article: a, quantity: 1 }], { status: 'cancelled', fulfilment: 'cancelled' });
  const shipped = await order([{ article: a, quantity: 1 }], { status: 'completed', fulfilment: 'shipped', completed: later() });
  for (const o of [open, cancelled, shipped]) assert.equal((await settle(o.id)).settled, false);
  assert.equal(await level(a, s), 5);
  assert.deepEqual(await orderRow(open.id), { status: 'processing', fulfilment: 'open' });
  await assert.rejects(db.rpc('kfc_settle_completed_order', { p_order: randomUUID() }), /KFC_NO_ORDER/);
});

test('the sweep settles every waiting order once and frees the stock for the next open order', async () => {
  await sweep(1000);   // whatever earlier tests left
  const a = await article(); const s = await shelf();
  await count(a, s, 3);
  const first = await order([{ article: a, quantity: 2 }]);
  const second = await order([{ article: a, quantity: 2 }]);
  assert.deepEqual((await lineRows(second.id))[0], { reserved: 1, state: 'short', sold: 0 });
  await complete(first.id, later());
  // The shop's 'completed' frees the first order's pieces, and the allocator promises them to the second.
  assert.deepEqual((await lineRows(second.id))[0], { reserved: 2, state: 'reserved', sold: 0 });
  const old = await order([{ article: a, quantity: 1 }], { status: 'completed', fulfilment: 'external', completed: earlier() });

  assert.deepEqual(await sweep(), { orders: 2, pieces: 2, short: 0, before_count: 1, failed: 0, error: null });
  assert.equal(await level(a, s), 1);
  assert.equal((await orderRow(old.id)).fulfilment, 'external');
  // The sale takes them off the shelf, so the open order keeps exactly what is left.
  assert.deepEqual((await lineRows(second.id))[0], { reserved: 1, state: 'short', sold: 0 });
  assert.equal(await held(a), 1);
  assert.deepEqual(await sweep(), { orders: 0, pieces: 0, short: 0, before_count: 0, failed: 0, error: null });
});

test('a picked line of another order keeps its reservation', async () => {
  const a = await article(); const s = await shelf();
  await count(a, s, 3);
  const first = await order([{ article: a, quantity: 2 }]);
  await complete(first.id, later());
  const second = await order([{ article: a, quantity: 3 }]);
  await db.rpc('kfc_pick_line', { p_line: second.lines[0], p_picked: true });
  assert.deepEqual((await lineRows(second.id))[0], { reserved: 3, state: 'picked', sold: 0 });
  assert.equal((await settle(first.id)).pieces, 2);
  assert.deepEqual((await lineRows(second.id))[0], { reserved: 3, state: 'picked', sold: 0 });
});

test('server-only: anon and authenticated cannot call the functions', async () => {
  const rows = await db.sql(
    `select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth,
            has_function_privilege('service_role', p.oid, 'execute') as service
       from pg_proc p where p.proname in ('kfc_settle_completed_order', 'kfc_settle_completed_orders', 'kfc_trim_reservations') order by 1`);
  assert.deepEqual(rows, [
    { proname: 'kfc_settle_completed_order', anon: false, auth: false, service: true },
    { proname: 'kfc_settle_completed_orders', anon: false, auth: false, service: true },
    { proname: 'kfc_trim_reservations', anon: false, auth: false, service: true },
  ]);
});
