/**
 * A purchase invoice line without an order becomes a receipt task for the warehouse
 * (src/lib/kfcInventory.ts orderForPurchaseInvoice + src/lib/kfcPurchaseInvoices.ts
 * savePurchaseInvoice), on the offline PGlite harness.
 *
 * The three-way match of 0149/0150 is kept: the invoice books prices, only
 * kfc_receive_po_line books stock. So the save makes one 'ordered' purchase order for
 * the invoice, points the lines at its lines, and from there everything is the normal
 * invoice chain.
 *
 * `invoiceOrder` below is the SQL of that TypeScript helper, statement for statement
 * (the harness has no Supabase client). It is what pins the contract the helper leans
 * on: the lookup finds the order back, the lines carry it, and confirm/cancel behave.
 *
 *   node --test tests/pglite/invoice-receipt-task.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, seedBasics } from './harness.mjs';

const NOTE = 'Van inkoopfactuur ';
const num = (v) => (v === null || v === undefined ? null : Number(v));
let seq = 0;
const key = (label) => `inv-task-${label}-${++seq}`;

async function setup() {
  const db = await freshDb({ all: true });
  const seed = await seedBasics(db);
  return { db, seed, S: seed.supplier.id, A: seed.articles[0].code, B: seed.articles[1].code, L1: seed.locations[0].id };
}

/**
 * orderForPurchaseInvoice: find the invoice's own order back by supplier + invoice
 * number + note, or make it 'ordered'; one of its lines per invoice line, matched on
 * the article. Returns { po, lineIds, stale, created }.
 */
async function invoiceOrder(ctx, ref, lines) {
  const [found] = await ctx.db.sql(
    `select id from public.kfc_purchase_orders
      where supplier_id = $1 and invoice_ref = $2 and note = $3 and status <> 'cancelled'
      order by created_at limit 1`, [ctx.S, ref, `${NOTE}${ref}`]);
  const existing = found
    ? await ctx.db.sql(`select id, article_code, quantity, received, unit_cost_cents from public.kfc_purchase_order_lines where po_id = $1`, [found.id])
    : [];
  let po = found?.id;
  const created = !po;
  if (created) {
    [{ id: po }] = await ctx.db.sql(
      `insert into public.kfc_purchase_orders (supplier, supplier_id, status, ordered_at, note, invoice_ref)
       values ($1, $2, 'ordered', now(), $3, $4) returning id`, [ctx.seed.supplier.name, ctx.S, `${NOTE}${ref}`, ref]);
  }
  const claimed = new Set();
  const lineIds = [];
  for (const line of lines) {
    const match = existing.find((row) => row.article_code === line.article_code && !claimed.has(row.id));
    if (!match) {
      const [row] = await ctx.db.sql(
        `insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values ($1, $2, $3, $4) returning id`,
        [po, line.article_code, line.quantity, line.unit_cost_cents]);
      lineIds.push(row.id);
      continue;
    }
    claimed.add(match.id);
    lineIds.push(match.id);
    const quantity = Math.max(line.quantity, match.received);
    if (quantity !== match.quantity || num(match.unit_cost_cents) !== line.unit_cost_cents) {
      await ctx.db.sql(`update public.kfc_purchase_order_lines set quantity = $2, unit_cost_cents = $3 where id = $1`, [match.id, quantity, line.unit_cost_cents]);
    }
  }
  return { po, lineIds, created, stale: existing.filter((row) => !claimed.has(row.id) && row.received === 0).map((row) => row.id) };
}

/** savePurchaseInvoice: the order for the lines without one, then the save RPC with its line ids. */
async function save(ctx, ref, goods, { id = null, vat, total } = {}) {
  const order = await invoiceOrder(ctx, ref, goods.map((line) => ({
    article_code: line.article_code, quantity: line.quantity, unit_cost_cents: Math.round(line.line_total_cents / line.quantity),
  })));
  const lines = goods.map((line, index) => ({ kind: 'goods', po_line_id: order.lineIds[index], quantity: line.quantity, line_total_cents: line.line_total_cents }));
  const sum = goods.reduce((s, line) => s + line.line_total_cents, 0);
  const v = vat ?? Math.round(sum * 0.21);
  const [row] = await ctx.db.rpc('kfc_save_purchase_invoice', {
    p_id: id, p_supplier: ctx.S, p_invoice_ref: ref, p_invoice_date: null, p_due_date: null,
    p_total_cents: total ?? sum + v, p_vat_cents: v, p_note: null, p_lines: JSON.stringify(lines), p_user: null,
    p_currency: 'EUR', p_fx_rate: 1, p_fx_rate_date: null, p_fx_source: 'manual', p_charge_basis: 'value', p_targets: null,
  });
  if (order.stale.length) await ctx.db.sql(`delete from public.kfc_purchase_order_lines where received = 0 and id = any($1::uuid[])`, [order.stale]);
  return { id: row.kfc_save_purchase_invoice, order };
}

const receive = (ctx, line, quantity) =>
  ctx.db.rpc('kfc_receive_po_line', { p_line: line, p_quantity: quantity, p_location: ctx.L1, p_key: key('rcv') });
const confirm = async (ctx, id) => (await ctx.db.rpc('kfc_confirm_purchase_invoice', { p_invoice: id }))[0].kfc_confirm_purchase_invoice;
const onHand = async (db, code) => num((await db.sql(`select coalesce(sum(delta), 0) as n from public.kfc_stock_moves where article_code = $1`, [code]))[0].n);
const avg = async (db, code) => num((await db.sql(`select avg_cost_cents from public.kfc_articles where code = $1`, [code]))[0].avg_cost_cents);
const poCost = async (db, line) => num((await db.sql(`select unit_cost_cents from public.kfc_purchase_order_lines where id = $1`, [line]))[0].unit_cost_cents);
const poStatus = async (db, po) => (await db.sql(`select status from public.kfc_purchase_orders where id = $1`, [po]))[0].status;

test('two lines without an order become one ordered purchase order; the invoice lines carry its lines', async () => {
  const ctx = await setup();
  try {
    const { db, A, B } = ctx;
    const { id, order } = await save(ctx, 'F-100', [
      { article_code: A, quantity: 10, line_total_cents: 6000 },
      { article_code: B, quantity: 4, line_total_cents: 1000 },
    ]);
    assert.equal(order.created, true);

    const [po] = await db.sql(`select status, note, invoice_ref, supplier_id, ordered_at from public.kfc_purchase_orders where id = $1`, [order.po]);
    assert.equal(po.status, 'ordered', 'the warehouse can receive on it right away');
    assert.equal(po.note, 'Van inkoopfactuur F-100');
    assert.equal(po.invoice_ref, 'F-100');
    assert.notEqual(po.ordered_at, null);

    const poLines = await db.sql(`select article_code, quantity, unit_cost_cents, received from public.kfc_purchase_order_lines where po_id = $1 order by article_code`, [order.po]);
    assert.equal(poLines.length, 2);
    assert.deepEqual(poLines.map((line) => [line.article_code, line.quantity, num(line.unit_cost_cents), line.received]), [[A, 10, 600, 0], [B, 4, 250, 0]]);

    const invoiceLines = await db.sql(`select line_no, po_line_id, article_code from public.kfc_purchase_invoice_lines where invoice_id = $1 order by line_no`, [id]);
    assert.deepEqual(invoiceLines.map((line) => line.po_line_id), order.lineIds, 'every line is a three-way-match line');
    assert.deepEqual(invoiceLines.map((line) => line.article_code), [A, B], 'the article comes from the order line');

    // Nothing is on stock: the invoice books prices, the receipt books stock.
    assert.equal(await onHand(db, A), 0);
    assert.equal(await onHand(db, B), 0);
  } finally { await ctx.db.close(); }
});

test('saving the same draft again reuses its order and follows a changed amount', async () => {
  const ctx = await setup();
  try {
    const { db, A, B } = ctx;
    const first = await save(ctx, 'F-101', [
      { article_code: A, quantity: 10, line_total_cents: 6000 },
      { article_code: B, quantity: 4, line_total_cents: 1000 },
    ]);
    const second = await save(ctx, 'F-101', [
      { article_code: A, quantity: 10, line_total_cents: 7000 },
      { article_code: B, quantity: 4, line_total_cents: 1000 },
    ], { id: first.id });
    assert.equal(second.order.created, false, 'the order is found back, not ordered again');
    assert.equal(second.order.po, first.order.po);
    assert.deepEqual(second.order.lineIds, first.order.lineIds, 'the same order lines, so a receipt keeps counting');
    assert.equal((await db.sql(`select count(*)::int as n from public.kfc_purchase_orders where supplier_id = $1`, [ctx.S]))[0].n, 1);
    assert.equal((await db.sql(`select count(*)::int as n from public.kfc_purchase_order_lines where po_id = $1`, [first.order.po]))[0].n, 2);
    assert.equal(await poCost(db, first.order.lineIds[0]), 700, 'the order price follows the invoice');

    // A line the draft drops is taken off the order again (nothing was received on it).
    const third = await save(ctx, 'F-101', [{ article_code: A, quantity: 10, line_total_cents: 7000 }], { id: first.id });
    assert.deepEqual(third.order.stale, [first.order.lineIds[1]]);
    const left = await db.sql(`select id from public.kfc_purchase_order_lines where po_id = $1`, [first.order.po]);
    assert.deepEqual(left.map((line) => line.id), [first.order.lineIds[0]]);
  } finally { await ctx.db.close(); }
});

test('received and then booked: the receipt puts the goods on stock, the invoice sets the average', async () => {
  const ctx = await setup();
  try {
    const { db, A, B } = ctx;
    const { id, order } = await save(ctx, 'F-102', [
      { article_code: A, quantity: 10, line_total_cents: 6000 },
      { article_code: B, quantity: 4, line_total_cents: 1000 },
    ]);
    await receive(ctx, order.lineIds[0], 10);
    assert.equal(await onHand(db, A), 10, 'the receipt is the only writer of stock');
    assert.equal(await avg(db, A), 600, 'received at the order price, which came from the invoice');

    const result = await confirm(ctx, id);
    assert.equal(result.ledger_posted, true);
    assert.equal(num(result.stock_adjust_cents), 0, 'order price and invoice price are the same, so nothing to correct');
    assert.equal(await onHand(db, A), 10, 'booking the invoice does not move stock');
    assert.equal(await avg(db, A), 600);
    // The line nobody received yet: no stock, no average, but the cost price is known.
    assert.equal(await onHand(db, B), 0);
    assert.equal(await avg(db, B), null);
    assert.equal(await poCost(db, order.lineIds[1]), 250);
    assert.equal(await poStatus(db, order.po), 'ordered', 'the rest is still expected');
  } finally { await ctx.db.close(); }
});

test('booked before the delivery: no stock, and the receipt afterwards comes in at the invoice price', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const { id, order } = await save(ctx, 'F-103', [{ article_code: A, quantity: 10, line_total_cents: 6000 }]);
    const result = await confirm(ctx, id);
    assert.equal(num(result.stock_adjust_cents), 0);
    assert.equal(num(result.variance_cents), 0, 'nothing was received, so there is no price difference yet');
    assert.equal(await onHand(db, A), 0);
    assert.equal(await avg(db, A), null);

    const [line] = await db.sql(`select revalued_qty, po_unit_cost_cents from public.kfc_purchase_invoice_lines where invoice_id = $1`, [id]);
    assert.equal(line.revalued_qty, 0, 'no receipt was billed');

    await receive(ctx, order.lineIds[0], 10);
    assert.equal(await onHand(db, A), 10);
    assert.equal(await avg(db, A), 600, 'the units come in at the price the invoice put on the order line');
    assert.equal(await poStatus(db, order.po), 'received');
  } finally { await ctx.db.close(); }
});

test('cancelling the draft cancels its order while nothing is received; after a receipt it stays', async () => {
  const ctx = await setup();
  try {
    const { db, A, B } = ctx;
    const empty = await save(ctx, 'F-104', [{ article_code: A, quantity: 10, line_total_cents: 6000 }]);
    const touched = await save(ctx, 'F-105', [{ article_code: B, quantity: 4, line_total_cents: 1000 }]);
    await receive(ctx, touched.order.lineIds[0], 1);

    // cancelPurchaseInvoice: the orders of its lines that carry the note and have no receipt.
    for (const { id, order } of [empty, touched]) {
      const hasReceipt = (await db.sql(`select count(*)::int as n from public.kfc_purchase_order_lines where po_id = $1 and received > 0`, [order.po]))[0].n > 0;
      await db.rpc('kfc_cancel_purchase_invoice', { p_invoice: id, p_user: null, p_note: null });
      if (!hasReceipt) await db.sql(`update public.kfc_purchase_orders set status = 'cancelled' where id = $1 and status = 'ordered' and left(note, $3) = $2`, [order.po, NOTE, NOTE.length]);
    }
    assert.equal(await poStatus(db, empty.order.po), 'cancelled', 'no receipt task is left over');
    assert.equal(await poStatus(db, touched.order.po), 'ordered', 'goods are in the building: the order stays');

    await assert.rejects(() => receive(ctx, empty.order.lineIds[0], 10), /KFC_PO_CANCELLED/, 'nothing can be received on it any more');
    assert.equal(await onHand(db, A), 0);
    assert.equal(await onHand(db, B), 1);
  } finally { await ctx.db.close(); }
});
