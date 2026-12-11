// 0158: blind receiving with deviation records.
// Run: node --test tests/pglite/blind-receiving.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { freshDb, seedBasics } from './harness.mjs';

let db;
let articleA;
let shelf;
let supplier;

before(async () => {
  db = await freshDb({ plus: ['0139_kfc_po_close.sql', '0158_kfc_blind_receiving.sql'] });
  const seed = await seedBasics(db);
  [articleA] = seed.articles.map((a) => a.code);
  shelf = seed.locations[0].id;
  supplier = seed.supplier;
});

after(async () => { await db?.close(); });

/** An ordered purchase order with one line, straight in the tables. */
async function order(quantity, cost = 250) {
  const [po] = await db.sql(
    `insert into public.kfc_purchase_orders (supplier, supplier_id, status, ordered_at)
     values ($1, $2, 'ordered', now()) returning id`, [supplier.name, supplier.id]);
  const [line] = await db.sql(
    'insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values ($1, $2, $3, $4) returning id',
    [po.id, articleA, quantity, cost]);
  return { id: po.id, line: line.id };
}

/** { move, deviation }: the function returns jsonb, so unwrap the single column. */
const receive = async (line, counted, allIn = false, key = randomUUID()) =>
  (await db.rpc('kfc_receive_blind', { p_line: line, p_counted: counted, p_location: shelf, p_key: key,
    p_created_by: null, p_photo: null, p_mime: null, p_all_in: allIn }))[0].kfc_receive_blind;
const resolve = (id, resolution, note = null) =>
  db.rpc('kfc_resolve_receipt_deviation', { p_id: id, p_resolution: resolution, p_user: null, p_note: note });
const deviations = (lineId) => db.sql('select * from public.kfc_receipt_deviations where po_line_id = $1 order by id', [lineId]);
const onHand = async (code) => Number((await db.sql('select physical from public.kfc_stock_position where article_code = $1', [code]))[0].physical);
const poLine = async (id) => (await db.sql('select quantity, received from public.kfc_purchase_order_lines where id = $1', [id]))[0];

test('the setting is a singleton and defaults to blind receiving on', async () => {
  const rows = await db.sql('select id, blind_receiving from public.kfc_receipt_settings');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].blind_receiving, true);
  await db.sql('update public.kfc_receipt_settings set blind_receiving = false where id');
  assert.equal((await db.sql('select blind_receiving from public.kfc_receipt_settings'))[0].blind_receiving, false);
  await db.sql('update public.kfc_receipt_settings set blind_receiving = true where id');
  // A second row can never exist, so there is never a second answer.
  await assert.rejects(db.sql('insert into public.kfc_receipt_settings (id) values (true)'), /duplicate key|unique/i);
});

test('counted inside the open quantity books as before and records nothing', async () => {
  const { line } = await order(10);
  const before = await onHand(articleA);
  const result = await receive(line, 4);
  assert.equal(result.deviation, null);
  assert.ok(result.move, 'a receipt move was booked');
  assert.equal(await onHand(articleA), before + 4);
  assert.equal((await deviations(line)).length, 0);
});

test('surplus: the open units are booked, the rest only reported; accept books them later', async () => {
  const { line } = await order(5);
  const before = await onHand(articleA);
  const result = await receive(line, 8, false);

  assert.equal(result.deviation, 'surplus');
  assert.equal(await onHand(articleA), before + 5, 'only the open 5 entered stock');
  assert.deepEqual([(await poLine(line)).quantity, (await poLine(line)).received], [5, 5]);

  const [row] = await deviations(line);
  assert.equal(row.status, 'open');
  assert.deepEqual([row.expected, row.counted, row.difference], [5, 8, 3]);
  assert.equal(row.move_id, result.move, 'points at the receipt (and so at its photo)');

  await resolve(row.id, 'accept', 'Leverancier stuurt het teveel niet terug');
  assert.equal(await onHand(articleA), before + 8, 'the 3 surplus units are booked on accept');
  const [after] = await deviations(line);
  assert.equal(after.status, 'resolved');
  assert.equal(after.resolution, 'accept');
  assert.ok(after.resolved_at);
  // The surplus move hangs off the same purchase line, at the line cost.
  const [move] = await db.sql(
    "select delta, unit_cost_cents, reason from public.kfc_stock_moves where idempotency_key = $1", ['afwijking:' + row.id + ':accept']);
  assert.deepEqual([move.delta, move.unit_cost_cents, move.reason], [3, 250, 'received']);
});

test('surplus returned to the supplier books nothing', async () => {
  const { line } = await order(2);
  const before = await onHand(articleA);
  await receive(line, 6);
  assert.equal(await onHand(articleA), before + 2);
  const [row] = await deviations(line);
  await resolve(row.id, 'return', 'Teveel gaat retour');
  assert.equal(await onHand(articleA), before + 2, 'nothing extra booked');
  assert.equal((await deviations(line))[0].resolution, 'return');
});

test('"alles binnen" with less than open: counted is booked, shortage reported, close_short closes the order', async () => {
  const { id, line } = await order(10);
  const before = await onHand(articleA);
  const result = await receive(line, 6, true);

  assert.equal(result.deviation, 'shortage');
  assert.equal(await onHand(articleA), before + 6);
  const [row] = await deviations(line);
  assert.deepEqual([row.kind, row.expected, row.counted, row.difference, row.status], ['shortage', 10, 6, -4, 'open']);
  assert.equal(Number((await db.sql('select incoming from public.kfc_stock_position where article_code = $1', [articleA]))[0].incoming) >= 4, true);

  await resolve(row.id, 'close_short', 'Rest komt niet');
  const [po] = await db.sql('select status, close_reason from public.kfc_purchase_orders where id = $1', [id]);
  assert.equal(po.status, 'closed');
  assert.equal(po.close_reason, 'Rest komt niet');
  const [fact] = await db.sql('select open_quantity from public.kfc_purchase_line_facts where line_id = $1', [line]);
  assert.equal(Number(fact.open_quantity), 0);
  assert.equal((await deviations(line))[0].resolution, 'close_short');
});

test('a part delivery without "alles binnen" is no shortage; waiting leaves the order open', async () => {
  const { id, line } = await order(10);
  const result = await receive(line, 6, false);
  assert.equal(result.deviation, null);
  assert.equal((await deviations(line)).length, 0);
  // With the box ticked on the rest it would be: here the shortage is recorded and parked.
  const second = await receive(line, 1, true);
  assert.equal(second.deviation, 'shortage');
  await resolve((await deviations(line))[0].id, 'wait', 'Leverancier levert maandag na');
  assert.equal((await db.sql('select status from public.kfc_purchase_orders where id = $1', [id]))[0].status, 'ordered');
});

test('nothing arrived for this line: 0 with "alles binnen" is a shortage, 0 without it is refused', async () => {
  const { line } = await order(4);
  await assert.rejects(receive(line, 0, false), /KFC_BAD_QUANTITY/);
  const result = await receive(line, 0, true);
  assert.equal(result.deviation, 'shortage');
  assert.equal(result.move, null, 'no stock move for nothing');
  assert.deepEqual([(await deviations(line))[0].expected, (await deviations(line))[0].counted], [4, 0]);
});

test('the same receipt key twice books nothing twice and reports one deviation', async () => {
  const { line } = await order(3);
  const before = await onHand(articleA);
  const key = randomUUID();
  const first = await receive(line, 5, false, key);
  const again = await receive(line, 5, false, key);
  assert.equal(first.move, again.move);
  assert.equal(await onHand(articleA), before + 3, 'the 3 open units are booked once');
  assert.equal((await deviations(line)).length, 1);
  assert.equal((await poLine(line)).received, 3);
});

test('resolving twice is quiet and books the surplus once', async () => {
  const { line } = await order(1);
  const before = await onHand(articleA);
  await receive(line, 3);
  const [row] = await deviations(line);
  await resolve(row.id, 'accept');
  await resolve(row.id, 'accept');
  await resolve(row.id, 'return');
  assert.equal(await onHand(articleA), before + 3);
  assert.equal((await deviations(line))[0].resolution, 'accept');
});

test('a resolution that does not fit the kind is refused', async () => {
  const { line } = await order(2);
  await receive(line, 4);
  const [surplus] = await deviations(line);
  await assert.rejects(resolve(surplus.id, 'close_short'), /KFC_BAD_RESOLUTION/);
  await assert.rejects(resolve(surplus.id, 'wait'), /KFC_BAD_RESOLUTION/);
  await assert.rejects(resolve(999999, 'accept'), /KFC_NO_DEVIATION/);
  assert.equal((await deviations(line))[0].status, 'open');
});

test('a cancelled or closed order takes no blind receipt either', async () => {
  const cancelled = await order(5);
  await db.sql("update public.kfc_purchase_orders set status = 'cancelled' where id = $1", [cancelled.id]);
  await assert.rejects(receive(cancelled.line, 2), /KFC_PO_CANCELLED/);
  const closed = await order(5);
  await db.rpc('kfc_close_purchase_order', { p_po: closed.id, p_reason: 'test', p_user: null });
  await assert.rejects(receive(closed.line, 2), /KFC_PO_CLOSED/);
});

test('a surplus on an already complete line books nothing and still reports', async () => {
  const { line } = await order(2);
  await receive(line, 2);
  const before = await onHand(articleA);
  const result = await receive(line, 1);
  assert.equal(result.deviation, 'surplus');
  assert.equal(result.move, null);
  assert.equal(await onHand(articleA), before, 'nothing booked without the office');
  const row = (await deviations(line)).at(-1);
  assert.deepEqual([row.expected, row.counted, row.difference], [0, 1, 1]);
  await resolve(row.id, 'accept');
  assert.equal(await onHand(articleA), before + 1);
});

test('the migration can run twice', async () => {
  const { readFile } = await import('node:fs/promises');
  const sql = await readFile(new URL('../../supabase/migrations/0158_kfc_blind_receiving.sql', import.meta.url), 'utf8');
  // Migrations run as the owner, not as service_role.
  await db.pg.exec('reset role');
  try { await db.pg.exec(sql); } finally { await db.pg.exec('set role service_role'); }
  const rows = await db.sql('select count(*)::int as n from public.kfc_receipt_settings');
  assert.equal(rows[0].n, 1, 'still one settings row');
});

test('warehouse roles cannot reach the table or the functions directly', async () => {
  for (const object of ['kfc_receipt_settings', 'kfc_receipt_deviations']) {
    const [grant] = await db.sql(
      `select count(*)::int as n from information_schema.role_table_grants
        where table_name = $1 and grantee in ('anon', 'authenticated')`, [object]);
    assert.equal(grant.n, 0, `${object} is not readable by anon/authenticated`);
  }
  const [fn] = await db.sql(`select count(*)::int as n from pg_proc p
     where p.proname in ('kfc_receive_blind', 'kfc_resolve_receipt_deviation')
       and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`);
  assert.equal(fn.n, 0);
});
