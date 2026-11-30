/**
 * Purchase invoice with lines (migration 0149) on the offline PGlite harness.
 * Stock goes through the real RPCs (kfc_receive_po_line, kfc_book_move); invoices through
 * kfc_save_purchase_invoice / kfc_confirm_purchase_invoice / kfc_cancel_purchase_invoice.
 *
 *   node --test tests/pglite/purchase-invoice.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshDb, seedBasics } from './harness.mjs';

const num = (v) => (v === null || v === undefined ? null : Number(v));
let seq = 0;
const key = (label) => `pinv-test-${label}-${++seq}`;

async function setup() {
  const db = await freshDb({ all: true });
  const seed = await seedBasics(db);
  return { db, seed, S: seed.supplier.id, A: seed.articles[0].code, B: seed.articles[1].code, L1: seed.locations[0].id };
}

/** An ordered purchase order with one line; returns { po, line }. */
async function order(ctx, article, quantity, unitCost) {
  const [po] = await ctx.db.sql(
    `insert into public.kfc_purchase_orders (supplier, supplier_id, status, ordered_at) values ($1, $2, 'ordered', now()) returning id`,
    [ctx.seed.supplier.name, ctx.S]);
  const [line] = await ctx.db.sql(
    `insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values ($1, $2, $3, $4) returning id`,
    [po.id, article, quantity, unitCost]);
  return { po: po.id, line: line.id };
}
const receive = (ctx, line, quantity) => ctx.db.rpc('kfc_receive_po_line', { p_line: line, p_quantity: quantity, p_location: ctx.L1, p_key: key('rcv') });
const sell = (ctx, article, quantity) => ctx.db.rpc('kfc_book_move', { p_article: article, p_location: ctx.L1, p_delta: -quantity, p_reason: 'sale', p_key: key('sale') });

/**
 * Save a draft; lines excl. btw, btw 21% on top unless given. Returns the invoice id.
 * Amounts are in the invoice currency (0150); a non-EUR currency gets a rate date unless rateDate is given.
 */
async function draft(ctx, ref, lines, { vat, total, id = null, supplier = ctx.S, currency = 'EUR', rate = 1, rateDate, basis = 'value', targets = null } = {}) {
  const sum = lines.reduce((s, l) => s + l.line_total_cents, 0);
  const v = vat ?? Math.round(sum * 0.21);
  const [row] = await ctx.db.rpc('kfc_save_purchase_invoice', {
    p_id: id, p_supplier: supplier, p_invoice_ref: ref, p_invoice_date: null, p_due_date: null,
    p_total_cents: total ?? sum + v, p_vat_cents: v, p_note: null, p_lines: JSON.stringify(lines), p_user: null,
    p_currency: currency, p_fx_rate: rate, p_fx_rate_date: rateDate !== undefined ? rateDate : (currency === 'EUR' ? null : '2026-11-20'),
    p_fx_source: 'manual', p_charge_basis: basis, p_targets: targets,
  });
  return row.kfc_save_purchase_invoice;
}
async function confirm(ctx, id) {
  const [row] = await ctx.db.rpc('kfc_confirm_purchase_invoice', { p_invoice: id });
  return row.kfc_confirm_purchase_invoice;
}
async function article(db, code) {
  const [a] = await db.sql(`select avg_cost_cents, purchase_price_cents from public.kfc_articles where code = $1`, [code]);
  return { avg: num(a.avg_cost_cents), purchase: num(a.purchase_price_cents) };
}
async function invoiceLine(db, id, lineNo = 1) {
  const [l] = await db.sql(`select * from public.kfc_purchase_invoice_lines where invoice_id = $1 and line_no = $2`, [id, lineNo]);
  return { ...l, cost_delta_cents: num(l.cost_delta_cents), stock_adjust_cents: num(l.stock_adjust_cents), variance_cents: num(l.variance_cents) };
}
const poCost = async (db, line) => num((await db.sql(`select unit_cost_cents from public.kfc_purchase_order_lines where id = $1`, [line]))[0].unit_cost_cents);

test('a dearer invoice moves the average to the invoice price and books the crediteur entry', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 10, 500);
    await receive(ctx, o.line, 10);
    assert.equal((await article(db, A)).avg, 500);

    const id = await draft(ctx, 'F-1', [{ po_line_id: o.line, quantity: 10, line_total_cents: 6000 }]);
    const result = await confirm(ctx, id);
    assert.equal(result.ledger_posted, true);
    assert.equal(num(result.stock_adjust_cents), 1000);
    assert.equal(num(result.variance_cents), 0);

    assert.deepEqual(await article(db, A), { avg: 600, purchase: 600 }, 'average and last purchase price are the invoice price');
    assert.equal(await poCost(db, o.line), 600, 'the order line takes the invoice price');
    const line = await invoiceLine(db, id);
    assert.equal(line.po_unit_cost_cents, 500, 'the order price before the invoice is kept');
    assert.equal(line.revalued_qty, 10);
    assert.equal(line.cost_delta_cents, 1000);

    const [entry] = await db.sql(`select entry_type, amount_cents, vat_cents, invoice_ref, purchase_order_id from public.kfc_supplier_ledger where id = $1`, [result.ledger_entry_id]);
    assert.deepEqual(entry, { entry_type: 'invoice', amount_cents: 7260, vat_cents: 1260, invoice_ref: 'F-1', purchase_order_id: o.po });

    const [move] = await db.sql(`select delta, unit_cost_cents, avg_cost_after_cents from public.kfc_stock_moves where article_code = $1 and reason = 'revaluation'`, [A]);
    assert.equal(move.delta, 0);
    assert.equal(num(move.avg_cost_after_cents), 600, 'the ledger shows the corrected average');

    const again = await confirm(ctx, id);
    assert.equal(again.already, true, 'confirming twice books nothing');
    assert.equal((await db.sql(`select count(*)::int as n from public.kfc_supplier_ledger`))[0].n, 1);
  } finally { await ctx.db.close(); }
});

test('units that already left are not revalued: their share is kept as variance', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 10, 500);
    await receive(ctx, o.line, 10);
    await sell(ctx, A, 5);

    const id = await draft(ctx, 'F-2', [{ po_line_id: o.line, quantity: 10, line_total_cents: 6000 }]);
    await confirm(ctx, id);
    const line = await invoiceLine(db, id);
    assert.equal(line.cost_delta_cents, 1000);
    assert.equal(line.stock_adjust_cents, 500, 'half of the units are still on the shelf');
    assert.equal(line.variance_cents, 500, 'the other half was sold at the old cost');
    assert.equal((await article(db, A)).avg, 600, '5 on hand: 5,00 + 5,00 / 5 = 6,00');

    const [sale] = await db.sql(`select unit_cost_cents from public.kfc_stock_moves where article_code = $1 and reason = 'sale'`, [A]);
    assert.equal(num(sale.unit_cost_cents), 500, 'the cost of the past sale is not rewritten');
  } finally { await ctx.db.close(); }
});

for (const basis of ['value', 'none']) {
  test(`a bulk price that is not a whole cent per piece stays exact (charges: ${basis})`, async () => {
    const ctx = await setup();
    try {
      const { db, A } = ctx;
      const o = await order(ctx, A, 200, 300);
      await receive(ctx, o.line, 200);
      const id = await draft(ctx, 'F-3', [
        { po_line_id: o.line, quantity: 200, line_total_cents: 56415 },
        { kind: 'charge', description: 'Verzendkosten', line_total_cents: 3640 },
      ], { basis });
      await confirm(ctx, id);
      const charge = await invoiceLine(db, id, 2);
      assert.equal(charge.kind, 'charge');
      assert.equal(charge.stock_adjust_cents, 0, 'the charge line itself books nothing');
      if (basis === 'value') {
        assert.equal((await article(db, A)).avg, 300.275, '(564,15 + 36,40) / 200: freight is part of the cost');
        assert.equal(await poCost(db, o.line), 300);
        assert.equal(num((await invoiceLine(db, id)).allocated_charge_cents), 3640);
      } else {
        assert.equal((await article(db, A)).avg, 282.075, '564,15 / 200: a cheaper invoice lowers the average');
        assert.equal(await poCost(db, o.line), 282);
        assert.equal(num((await invoiceLine(db, id)).allocated_charge_cents), 0);
      }
    } finally { await ctx.db.close(); }
  });
}

test('two invoices on one order line bill their own receipts; the second finds nothing to correct', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 100, 300);
    await receive(ctx, o.line, 60);
    const first = await draft(ctx, 'F-4a', [{ po_line_id: o.line, quantity: 60, line_total_cents: 19200 }]);
    await confirm(ctx, first);
    assert.equal((await article(db, A)).avg, 320);
    assert.equal(await poCost(db, o.line), 320);

    await receive(ctx, o.line, 40);   // arrives at the invoice price now
    assert.equal((await article(db, A)).avg, 320);
    const second = await draft(ctx, 'F-4b', [{ po_line_id: o.line, quantity: 40, line_total_cents: 12800 }]);
    await confirm(ctx, second);
    assert.equal((await invoiceLine(db, second)).cost_delta_cents, 0);
    assert.equal((await article(db, A)).avg, 320);

    const rows = await db.sql(
      `select i.invoice_ref, r.quantity, r.receipt_unit_cost_cents from public.kfc_purchase_invoice_receipts r
         join public.kfc_purchase_invoice_lines l on l.id = r.invoice_line_id join public.kfc_purchase_invoices i on i.id = l.invoice_id
        order by i.invoice_ref`);
    assert.deepEqual(rows.map((r) => [r.invoice_ref, r.quantity, num(r.receipt_unit_cost_cents)]), [['F-4a', 60, 300], ['F-4b', 40, 320]]);

    const third = await draft(ctx, 'F-4c', [{ po_line_id: o.line, quantity: 1, line_total_cents: 320 }]);
    await assert.rejects(confirm(ctx, third), /KFC_OVER_INVOICED/);
  } finally { await ctx.db.close(); }
});

test('a prepaid invoice (nothing received yet) sets the price the goods will arrive at', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 10, 500);
    const id = await draft(ctx, 'F-5', [{ po_line_id: o.line, quantity: 10, line_total_cents: 6000 }]);
    await confirm(ctx, id);
    assert.equal((await invoiceLine(db, id)).revalued_qty, 0);
    assert.equal((await article(db, A)).avg, null, 'no stock yet, no average yet');
    await receive(ctx, o.line, 10);
    assert.equal((await article(db, A)).avg, 600);
  } finally { await ctx.db.close(); }
});

test('stock received without any price takes the invoice price as its first average', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 10, null);
    await receive(ctx, o.line, 10);
    assert.equal((await article(db, A)).avg, null);
    const id = await draft(ctx, 'F-6', [{ po_line_id: o.line, quantity: 10, line_total_cents: 4500 }]);
    await confirm(ctx, id);
    assert.equal((await article(db, A)).avg, 450);
  } finally { await ctx.db.close(); }
});

test('an invoice already booked as a total is linked, not booked twice; another amount is refused', async () => {
  const ctx = await setup();
  try {
    const { db, A, B } = ctx;
    const o = await order(ctx, A, 10, 500);
    await receive(ctx, o.line, 10);
    await db.rpc('kfc_post_supplier_entry', { p_supplier: ctx.S, p_type: 'invoice', p_amount_cents: 7260, p_key: key('old'), p_invoice_ref: 'F-7', p_purchase_order: o.po, p_vat_cents: 1260 });
    assert.equal((await db.sql(`select total_only_invoice from public.kfc_received_not_invoiced where po_line_id = $1`, [o.line]))[0].total_only_invoice, true);

    const id = await draft(ctx, 'f-7', [{ po_line_id: o.line, quantity: 10, line_total_cents: 6000 }]);
    const result = await confirm(ctx, id);
    assert.equal(result.ledger_posted, false);
    assert.equal((await db.sql(`select count(*)::int as n from public.kfc_supplier_ledger`))[0].n, 1, 'still one crediteur entry');
    assert.equal((await article(db, A)).avg, 600, 'the cost is corrected all the same');
    assert.equal((await db.sql(`select count(*)::int as n from public.kfc_received_not_invoiced where po_line_id = $1`, [o.line]))[0].n, 0);

    const o2 = await order(ctx, B, 4, 2000);
    await db.rpc('kfc_post_supplier_entry', { p_supplier: ctx.S, p_type: 'invoice', p_amount_cents: 9999, p_key: key('old'), p_invoice_ref: 'F-8' });
    const other = await draft(ctx, 'F-8', [{ po_line_id: o2.line, quantity: 4, line_total_cents: 8000 }]);
    await assert.rejects(confirm(ctx, other), /KFC_INVOICE_LEDGER_MISMATCH/);
    assert.equal((await db.sql(`select status from public.kfc_purchase_invoices where id = $1`, [other]))[0].status, 'draft', 'a refused confirm leaves the draft');
  } finally { await ctx.db.close(); }
});

test('what a draft and a confirm refuse', async () => {
  const ctx = await setup();
  try {
    const { db, A, B } = ctx;
    const o = await order(ctx, A, 10, 500);
    await receive(ctx, o.line, 10);

    const wrongTotal = await draft(ctx, 'F-9', [{ po_line_id: o.line, quantity: 10, line_total_cents: 6000 }], { vat: 1260, total: 7000 });
    await assert.rejects(confirm(ctx, wrongTotal), /KFC_INVOICE_TOTAL_MISMATCH/);
    assert.equal((await article(db, A)).avg, 500, 'nothing was corrected');
    assert.equal((await db.sql(`select count(*)::int as n from public.kfc_supplier_ledger`))[0].n, 0, 'nothing was booked');

    await assert.rejects(draft(ctx, 'f-9 ', [{ article_code: B, quantity: 1, line_total_cents: 100 }]), /KFC_DUPLICATE_INVOICE/);
    await assert.rejects(draft(ctx, 'F-10', [{ po_line_id: o.line, quantity: 5, line_total_cents: 100 }, { po_line_id: o.line, quantity: 5, line_total_cents: 100 }]), /KFC_BAD_INVOICE_LINE/);
    await assert.rejects(draft(ctx, 'F-11', [{ article_code: 'TEST-NOPE', quantity: 1, line_total_cents: 100 }]), /KFC_BAD_INVOICE_LINE/);
    await assert.rejects(draft(ctx, 'F-12', [{ kind: 'charge', line_total_cents: 100 }]), /KFC_BAD_INVOICE_LINE/);
    await assert.rejects(draft(ctx, 'F-13', [], { vat: 0, total: 100 }), /KFC_INVOICE_NO_LINES/);
    const [other] = await db.sql(`insert into public.kfc_suppliers (name) values ('Test Andere Leverancier') returning id`);
    await assert.rejects(draft(ctx, 'F-14', [{ po_line_id: o.line, quantity: 1, line_total_cents: 100 }], { supplier: other.id }), /KFC_PO_SUPPLIER/);

    // A draft can be saved again with other lines; a line without an order only sets the last purchase price.
    const fixed = await draft(ctx, 'F-9', [{ article_code: B, quantity: 2, line_total_cents: 5000 }], { id: wrongTotal });
    assert.equal(fixed, wrongTotal);
    await confirm(ctx, fixed);
    assert.equal((await article(db, B)).purchase, 2500);
    await assert.rejects(draft(ctx, 'F-9', [{ article_code: B, quantity: 1, line_total_cents: 100 }], { id: fixed }), /KFC_INVOICE_NOT_DRAFT/);
  } finally { await ctx.db.close(); }
});

test('cancelling a confirmed invoice takes the correction out and reverses the crediteur entry', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 10, 500);
    await receive(ctx, o.line, 10);
    const id = await draft(ctx, 'F-15', [{ po_line_id: o.line, quantity: 10, line_total_cents: 6000 }]);
    const result = await confirm(ctx, id);
    assert.equal((await article(db, A)).avg, 600);

    await assert.rejects(db.rpc('kfc_cancel_purchase_invoice', { p_invoice: id }), /KFC_CANCEL_NOTE_REQUIRED/);
    await db.rpc('kfc_cancel_purchase_invoice', { p_invoice: id, p_note: 'Verkeerde factuur' });
    assert.equal((await article(db, A)).avg, 500, 'the average is back');
    assert.equal(await poCost(db, o.line), 500, 'the order line has its own price again');
    assert.equal((await db.sql(`select status from public.kfc_purchase_invoices where id = $1`, [id]))[0].status, 'cancelled');
    assert.equal((await db.sql(`select count(*)::int as n from public.kfc_supplier_ledger where reverses_entry_id = $1`, [result.ledger_entry_id]))[0].n, 1);
    assert.equal((await db.sql(`select coalesce(sum(open_cents), 0)::int as open from public.kfc_supplier_invoice_open where supplier_id = $1`, [ctx.S]))[0].open, 0);

    // The receipt is free again: the right invoice can bill it, under the same number.
    const again = await draft(ctx, 'F-15', [{ po_line_id: o.line, quantity: 10, line_total_cents: 5500 }]);
    await confirm(ctx, again);
    assert.equal((await article(db, A)).avg, 550);
    await db.rpc('kfc_cancel_purchase_invoice', { p_invoice: id, p_note: 'nog een keer' });   // already cancelled: quiet
  } finally { await ctx.db.close(); }
});

test('the match view shows order next to invoice; received-not-invoiced lists what is still to bill', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 10, 500);
    await receive(ctx, o.line, 6);
    const [open] = await db.sql(`select ordered, received, invoiced, open_quantity, total_only_invoice from public.kfc_received_not_invoiced where po_line_id = $1`, [o.line]);
    assert.deepEqual(open, { ordered: 10, received: 6, invoiced: 0, open_quantity: 6, total_only_invoice: false });

    const id = await draft(ctx, 'F-16', [{ po_line_id: o.line, quantity: 6, line_total_cents: 3600 }]);
    const [before] = await db.sql(`select ordered, received, invoiced_elsewhere, order_unit_cost_cents, unit_cost_cents from public.kfc_purchase_invoice_match where invoice_id = $1`, [id]);
    assert.deepEqual({ ...before, unit_cost_cents: num(before.unit_cost_cents) }, { ordered: 10, received: 6, invoiced_elsewhere: 0, order_unit_cost_cents: 500, unit_cost_cents: 600 });
    await confirm(ctx, id);
    const [after] = await db.sql(`select order_unit_cost_cents from public.kfc_purchase_invoice_match where invoice_id = $1`, [id]);
    assert.equal(after.order_unit_cost_cents, 500, 'still the order price, although the order line now carries 6,00');
    assert.equal((await db.sql(`select count(*)::int as n from public.kfc_received_not_invoiced where po_line_id = $1`, [o.line]))[0].n, 0);
  } finally { await ctx.db.close(); }
});

test('cancel after most of the stock was sold takes out only what the remaining units carry', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const big = await order(ctx, A, 100, 100);
    await receive(ctx, big.line, 100);
    const small = await order(ctx, A, 10, 100);
    await receive(ctx, small.line, 10);
    const id = await draft(ctx, 'F-17', [{ po_line_id: small.line, quantity: 10, line_total_cents: 1200 }]);
    await confirm(ctx, id);
    assert.equal((await article(db, A)).avg, 101.8182, '100 + 200 / 110');

    await sell(ctx, A, 106);
    await db.rpc('kfc_cancel_purchase_invoice', { p_invoice: id, p_note: 'Verkeerde prijs' });
    assert.equal((await article(db, A)).avg, 100, 'the 4 units left go back to 1,00; not below it');
  } finally { await ctx.db.close(); }
});

test('cancel after new stock arrived leaves the new units at their own cost', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const first = await order(ctx, A, 10, 500);
    await receive(ctx, first.line, 10);
    const id = await draft(ctx, 'F-18', [{ po_line_id: first.line, quantity: 10, line_total_cents: 6000 }]);
    await confirm(ctx, id);
    const second = await order(ctx, A, 10, 600);
    await receive(ctx, second.line, 10);
    assert.equal((await article(db, A)).avg, 600);

    await db.rpc('kfc_cancel_purchase_invoice', { p_invoice: id, p_note: 'Verkeerde factuur' });
    assert.equal((await article(db, A)).avg, 550, '10 back at 5,00 + 10 at 6,00');
    assert.equal((await article(db, A)).purchase, 600, 'the later receipt set the last purchase price; cancel leaves it');
  } finally { await ctx.db.close(); }
});

for (const firstCancelled of [1, 2]) {
  test(`two invoices on one order line, cancelled ${firstCancelled === 1 ? 'oldest' : 'newest'} first: prices go back to the order's`, async () => {
    const ctx = await setup();
    try {
      const { db, A } = ctx;
      const o = await order(ctx, A, 20, 500);
      await receive(ctx, o.line, 20);
      const one = await draft(ctx, 'F-19a', [{ po_line_id: o.line, quantity: 10, line_total_cents: 6000 }]);
      await confirm(ctx, one);
      const two = await draft(ctx, 'F-19b', [{ po_line_id: o.line, quantity: 10, line_total_cents: 7000 }]);
      await confirm(ctx, two);
      assert.deepEqual(await article(db, A), { avg: 650, purchase: 700 });
      assert.equal(await poCost(db, o.line), 700);

      const cancel = (id) => db.rpc('kfc_cancel_purchase_invoice', { p_invoice: id, p_note: 'Fout' });
      if (firstCancelled === 1) {
        await cancel(one);
        assert.equal(await poCost(db, o.line), 700, 'the newer invoice still stands');
        assert.deepEqual(await article(db, A), { avg: 600, purchase: 700 });
        await cancel(two);
      } else {
        await cancel(two);
        assert.equal(await poCost(db, o.line), 600, 'back to the invoice that still stands');
        assert.deepEqual(await article(db, A), { avg: 550, purchase: 600 });
        await cancel(one);
      }
      assert.equal(await poCost(db, o.line), 500, 'no invoice left: the order price');
      assert.deepEqual(await article(db, A), { avg: 500, purchase: 500 });
    } finally { await ctx.db.close(); }
  });
}

// ---------------------------------------------------------------------------------------------- 0150, step 2a
const MIGRATION_0150 = new URL('../../supabase/migrations/0150_kfc_purchase_invoice_landed_cost.sql', import.meta.url);
const lastPrice = async (db, supplier, code) =>
  num((await db.sql(`select last_price_cents from public.kfc_supplier_articles where supplier_id = $1 and article_code = $2`, [supplier, code]))[0]?.last_price_cents);
const allocated = async (db, id) =>
  (await db.sql(`select allocated_charge_cents from public.kfc_purchase_invoice_lines where invoice_id = $1 and kind = 'goods' order by line_no`, [id])).map((r) => num(r.allocated_charge_cents));

test('an invoice in USD with freight: euro lines, ledger in euro, landed cost 3,00275 per key', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 200, 300);
    await receive(ctx, o.line, 200);
    const id = await draft(ctx, 'US-1', [
      { po_line_id: o.line, quantity: 200, line_total_cents: 62000 },
      { kind: 'charge', description: 'Freight', line_total_cents: 4000 },
    ], { currency: 'USD', rate: 1.099, vat: 0 });
    const lines = await db.sql(`select line_total_cents, doc_total_cents from public.kfc_purchase_invoice_lines where invoice_id = $1 order by line_no`, [id]);
    assert.deepEqual(lines.map((l) => [l.line_total_cents, l.doc_total_cents]), [[56415, 62000], [3640, 4000]], '$620,00 / 1,099 = €564,15; $40,00 = €36,40');
    const [head] = await db.sql(`select currency, fx_rate, total_cents, doc_total_cents from public.kfc_purchase_invoices where id = $1`, [id]);
    assert.deepEqual({ ...head, fx_rate: num(head.fx_rate) }, { currency: 'USD', fx_rate: 1.099, total_cents: 60055, doc_total_cents: 66000 });

    const result = await confirm(ctx, id);
    const [entry] = await db.sql(`select amount_cents, vat_cents from public.kfc_supplier_ledger where id = $1`, [result.ledger_entry_id]);
    assert.deepEqual(entry, { amount_cents: 60055, vat_cents: 0 });
    assert.deepEqual(await article(db, A), { avg: 300.275, purchase: 300 }, '(564,15 + 36,40) / 200');
    assert.equal(await poCost(db, o.line), 300);
    assert.equal(await lastPrice(db, ctx.S, A), 282, 'the supplier price list keeps the goods price');
    const [match] = await db.sql(`select unit_cost_cents, goods_unit_cost_cents, allocated_charge_cents, doc_total_cents from public.kfc_purchase_invoice_match where invoice_id = $1 and line_no = 1`, [id]);
    assert.deepEqual(Object.fromEntries(Object.entries(match).map(([k, v]) => [k, num(v)])), { unit_cost_cents: 300.275, goods_unit_cost_cents: 282.075, allocated_charge_cents: 3640, doc_total_cents: 62000 });
  } finally { await ctx.db.close(); }
});

test('charges are spread by value or by quantity, and the parts add up exactly', async () => {
  const ctx = await setup();
  try {
    const { db, A, B } = ctx;
    const a = await order(ctx, A, 30, 1000);
    const b = await order(ctx, B, 30, 1000);
    await receive(ctx, a.line, 30);
    await receive(ctx, b.line, 30);

    const byValue = await draft(ctx, 'W-1', [
      { po_line_id: a.line, quantity: 10, line_total_cents: 10000 },
      { po_line_id: b.line, quantity: 10, line_total_cents: 30000 },
      { kind: 'charge', description: 'Verzendkosten', line_total_cents: 1000 },
    ]);
    await confirm(ctx, byValue);
    assert.deepEqual(await allocated(db, byValue), [250, 750]);

    const a2 = await order(ctx, A, 10, 3000);
    const b2 = await order(ctx, B, 30, 333);
    const q = await draft(ctx, 'W-2', [
      { po_line_id: a2.line, quantity: 10, line_total_cents: 30000 },
      { po_line_id: b2.line, quantity: 30, line_total_cents: 10000 },
      { kind: 'charge', description: 'Verzendkosten', line_total_cents: 1000 },
    ], { basis: 'quantity' });
    await confirm(ctx, q);
    assert.deepEqual(await allocated(db, q), [250, 750], 'by quantity: 10 and 30 pieces (by value it would be 750 and 250)');

    const thirds = await draft(ctx, 'W-3', [
      { article_code: A, quantity: 1, line_total_cents: 100 },
      { article_code: A, quantity: 1, line_total_cents: 100 },
      { article_code: B, quantity: 1, line_total_cents: 100 },
      { kind: 'charge', description: 'Verzendkosten', line_total_cents: 100 },
    ]);
    await confirm(ctx, thirds);
    const parts = await allocated(db, thirds);
    assert.deepEqual(parts, [33.3333, 33.3333, 33.3334], 'the last line takes the remainder');
    assert.equal(parts.reduce((s, x) => s + x * 10000, 0), 100 * 10000);
  } finally { await ctx.db.close(); }
});

test('a discount line lowers the unit cost', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 10, 500);
    await receive(ctx, o.line, 10);
    const id = await draft(ctx, 'K-1', [
      { po_line_id: o.line, quantity: 10, line_total_cents: 5000 },
      { kind: 'charge', description: 'Korting', line_total_cents: -500 },
    ]);
    await confirm(ctx, id);
    assert.deepEqual(await article(db, A), { avg: 450, purchase: 450 });
    assert.equal(await poCost(db, o.line), 450);
    await assert.rejects(draft(ctx, 'K-2', [{ article_code: A, quantity: 1, line_total_cents: -1 }, { kind: 'charge', description: 'Vracht', line_total_cents: 101 }], { vat: 0 }), /KFC_BAD_INVOICE_LINE/, 'only a charge may be negative');
  } finally { await ctx.db.close(); }
});

test('cancelling an invoice with charges restores average, order price and last purchase price', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 10, 500);
    await receive(ctx, o.line, 10);
    const before = await article(db, A);
    const id = await draft(ctx, 'C-1', [
      { po_line_id: o.line, quantity: 10, line_total_cents: 5000 },
      { kind: 'charge', description: 'Verzendkosten', line_total_cents: 1000 },
    ]);
    await confirm(ctx, id);
    assert.deepEqual(await article(db, A), { avg: 600, purchase: 600 });
    assert.equal(await poCost(db, o.line), 600);
    await db.rpc('kfc_cancel_purchase_invoice', { p_invoice: id, p_note: 'Fout' });
    assert.deepEqual(await article(db, A), before);
    assert.equal(await poCost(db, o.line), 500);
  } finally { await ctx.db.close(); }
});

test('the exchange rate is required for a foreign currency and must be 1 for euro', async () => {
  const ctx = await setup();
  try {
    const lines = [{ article_code: ctx.A, quantity: 1, line_total_cents: 1000 }];
    await assert.rejects(draft(ctx, 'R-1', lines, { currency: 'USD', rate: 1 }), /KFC_FX_RATE/);
    await assert.rejects(draft(ctx, 'R-2', lines, { currency: 'USD', rate: 1.099, rateDate: null }), /KFC_FX_RATE/);
    await assert.rejects(draft(ctx, 'R-3', lines, { currency: 'EUR', rate: 1.1 }), /KFC_FX_RATE/);
    await assert.rejects(draft(ctx, 'R-4', lines, { currency: 'usd!', rate: 1.1 }), /KFC_FX_RATE/);
    assert.ok(await draft(ctx, 'R-5', lines, { currency: 'USD', rate: 1.099 }));
  } finally { await ctx.db.close(); }
});

test('document totals that do not add up are refused even when the euro amounts would', async () => {
  const ctx = await setup();
  try {
    const { db } = ctx;
    // ¥1000,00 is €6,25 and ¥1000,10 is still €6,25: only the printed amounts show the gap.
    const id = await draft(ctx, 'J-1', [{ article_code: ctx.A, quantity: 1, line_total_cents: 100000 }], { currency: 'JPY', rate: 160, vat: 0, total: 100010 });
    const [head] = await db.sql(`select total_cents from public.kfc_purchase_invoices where id = $1`, [id]);
    assert.equal(head.total_cents, 625);
    await assert.rejects(confirm(ctx, id), /KFC_INVOICE_TOTAL_MISMATCH/);
  } finally { await ctx.db.close(); }
});

test('0150 runs twice, and anon / authenticated cannot use what it adds', async () => {
  const ctx = await setup();
  try {
    const { db } = ctx;
    const sql = readFileSync(MIGRATION_0150, 'utf8');
    await db.pg.exec(`reset role; ${sql}; ${sql}; set role service_role;`);
    assert.equal((await db.sql(`select count(*)::int as n from pg_proc where proname = 'kfc_save_purchase_invoice'`))[0].n, 1, 'no second overload');
    // src/lib/kfcPurchaseInvoices.ts names these foreign keys as PostgREST embed hints.
    const fks = await db.sql(`select conname from pg_constraint where contype = 'f' and conname in ('kfc_purchase_invoice_lines_invoice_id_fkey', 'kfc_purchase_invoice_allocations_charge_invoice_id_fkey') order by 1`);
    assert.deepEqual(fks.map((r) => r.conname), ['kfc_purchase_invoice_allocations_charge_invoice_id_fkey', 'kfc_purchase_invoice_lines_invoice_id_fkey']);
    const save = 'public.kfc_save_purchase_invoice(uuid, uuid, text, date, date, integer, integer, text, jsonb, uuid, text, numeric, date, text, text, uuid[])';
    const fns = [save, 'public.kfc_invoice_line_unit_cost(uuid)', 'public.kfc_allocate_charge(numeric, text, uuid[])',
      'public.kfc_confirm_purchase_invoice(uuid, uuid)', 'public.kfc_cancel_purchase_invoice(uuid, uuid, text)'];
    for (const fn of fns) {
      const [g] = await db.sql(`select has_function_privilege('anon', $1, 'execute') as anon, has_function_privilege('authenticated', $1, 'execute') as auth,
                                       has_function_privilege('service_role', $1, 'execute') as svc`, [fn]);
      assert.deepEqual(g, { anon: false, auth: false, svc: true }, fn);
    }
    for (const table of ['public.kfc_fx_rates', 'public.kfc_purchase_invoice_match', 'public.kfc_purchase_invoice_charge_targets', 'public.kfc_purchase_invoice_allocations']) {
      const [g] = await db.sql(`select has_table_privilege('anon', $1, 'select') as anon, has_table_privilege('authenticated', $1, 'select') as auth`, [table]);
      assert.deepEqual(g, { anon: false, auth: false }, table);
    }
  } finally { await ctx.db.close(); }
});

// ---------------------------------------------------------------------------------------------- 0150, step 2b
const cancel = (ctx, id, note = 'Fout') => ctx.db.rpc('kfc_cancel_purchase_invoice', { p_invoice: id, p_note: note });
async function otherSupplier(db, name = 'Test Douane-expediteur') {
  const [row] = await db.sql(`insert into public.kfc_suppliers (name) values ($1) returning id`, [name]);
  return row.id;
}
/** A cost invoice: charge lines only, spread over the targets. */
const costInvoice = (ctx, ref, cents, targets, options = {}) =>
  draft(ctx, ref, [{ kind: 'charge', description: 'Invoerrechten', line_total_cents: cents }], { vat: 0, targets, ...options });
const allocations = async (db, id) => (await db.sql(
  `select a.*, l.article_code from public.kfc_purchase_invoice_allocations a join public.kfc_purchase_invoice_lines l on l.id = a.target_line_id
    where a.charge_invoice_id = $1 order by a.id`, [id])).map((a) => ({
  article: a.article_code, amount: num(a.amount_cents), units: a.received_units, adjust: num(a.stock_adjust_cents), variance: num(a.variance_cents),
}));

/** Section 1 of the plan: 200 × AURC01 in USD with freight, then the customs invoice. */
async function aurc01(ctx) {
  const o = await order(ctx, ctx.A, 200, 300);
  await receive(ctx, o.line, 200);
  const goods = await draft(ctx, 'AURC-US', [
    { po_line_id: o.line, quantity: 200, line_total_cents: 62000 },
    { kind: 'charge', description: 'Freight', line_total_cents: 4000 },
  ], { currency: 'USD', rate: 1.099, vat: 0 });
  await confirm(ctx, goods);
  return { o, goods };
}

test('AURC01: USD invoice with freight 3,00275 per key, then customs €18,00 makes it 3,09275', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const { o, goods } = await aurc01(ctx);
    assert.equal((await article(db, A)).avg, 300.275);
    const customs = await costInvoice(ctx, 'DOUANE-1', 1800, [goods], { supplier: await otherSupplier(db) });
    const result = await confirm(ctx, customs);
    assert.equal(result.ledger_posted, true, 'the customs invoice is a crediteur entry of its own');
    assert.deepEqual(await allocations(db, customs), [{ article: A, amount: 1800, units: 200, adjust: 1800, variance: 0 }]);
    assert.deepEqual(await article(db, A), { avg: 309.275, purchase: 309 }, '(564,15 + 36,40 + 18,00) / 200');
    assert.equal(await poCost(db, o.line), 309);
    assert.equal(await lastPrice(db, ctx.S, A), 282, 'the supplier price list keeps the goods price');
    const [match] = await db.sql(`select unit_cost_cents from public.kfc_purchase_invoice_match where invoice_id = $1 and line_no = 1`, [goods]);
    assert.equal(num(match.unit_cost_cents), 309.275);
  } finally { await ctx.db.close(); }
});

test('a cost invoice over two articles, by value and by quantity; the parts add up exactly', async () => {
  const ctx = await setup();
  try {
    const { db, A, B } = ctx;
    const a = await order(ctx, A, 20, 1000);
    const b = await order(ctx, B, 40, 1000);
    await receive(ctx, a.line, 20);
    await receive(ctx, b.line, 40);
    const first = await draft(ctx, 'T-1', [{ po_line_id: a.line, quantity: 10, line_total_cents: 10000 }, { po_line_id: b.line, quantity: 10, line_total_cents: 30000 }]);
    await confirm(ctx, first);
    const byValue = await costInvoice(ctx, 'K-T1', 1000, [first]);
    await confirm(ctx, byValue);
    assert.deepEqual((await allocations(db, byValue)).map((x) => x.amount), [250, 750]);

    const second = await draft(ctx, 'T-2', [{ po_line_id: a.line, quantity: 10, line_total_cents: 30000 }, { po_line_id: b.line, quantity: 30, line_total_cents: 10000 }]);
    await confirm(ctx, second);
    const byQuantity = await costInvoice(ctx, 'K-T2', 1000, [second], { basis: 'quantity' });
    await confirm(ctx, byQuantity);
    assert.deepEqual((await allocations(db, byQuantity)).map((x) => x.amount), [250, 750], 'by value it would be 750 and 250');

    const both = await costInvoice(ctx, 'K-T3', 1001, [second, first]);
    await confirm(ctx, both);
    const parts = (await allocations(db, both)).map((x) => x.amount);
    assert.equal(parts.length, 4);
    assert.equal(Math.round(parts.reduce((s, x) => s + x * 10000, 0)), 1001 * 10000, 'over both targets together, to the last 0,0001 cent');
  } finally { await ctx.db.close(); }
});

test('half of the units sold before the cost invoice: that half is variance', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 200, 300);
    await receive(ctx, o.line, 200);
    const goods = await draft(ctx, 'H-1', [{ po_line_id: o.line, quantity: 200, line_total_cents: 60000 }], { vat: 0 });
    await confirm(ctx, goods);
    await sell(ctx, A, 100);
    const cost = await costInvoice(ctx, 'H-K', 1800, [goods]);
    await confirm(ctx, cost);
    assert.deepEqual(await allocations(db, cost), [{ article: A, amount: 1800, units: 200, adjust: 900, variance: 900 }]);
    assert.equal((await article(db, A)).avg, 309, '100 on hand: 3,00 + 9,00 / 100');
  } finally { await ctx.db.close(); }
});

test('a prepaid target that has not arrived: no revaluation, the order price goes up, the receipt comes in landed', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 10, 500);
    const goods = await draft(ctx, 'P-1', [{ po_line_id: o.line, quantity: 10, line_total_cents: 5000 }]);
    await confirm(ctx, goods);
    const cost = await costInvoice(ctx, 'P-K', 1000, [goods]);
    await confirm(ctx, cost);
    assert.deepEqual(await allocations(db, cost), [{ article: A, amount: 1000, units: 0, adjust: 0, variance: 0 }]);
    assert.equal((await article(db, A)).avg, null);
    assert.equal(await poCost(db, o.line), 600);
    await receive(ctx, o.line, 10);
    assert.equal((await article(db, A)).avg, 600);
  } finally { await ctx.db.close(); }
});

test('cancel the cost invoice first: back to the 2a values; cancelling the goods invoice first is refused', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const { o, goods } = await aurc01(ctx);
    const customs = await costInvoice(ctx, 'DOUANE-2', 1800, [goods]);
    const result = await confirm(ctx, customs);
    assert.equal((await article(db, A)).avg, 309.275);

    await assert.rejects(cancel(ctx, goods), /KFC_INVOICE_HAS_CHARGES/);
    await cancel(ctx, customs);
    assert.deepEqual(await article(db, A), { avg: 300.275, purchase: 300 });
    assert.equal(await poCost(db, o.line), 300);
    assert.equal((await db.sql(`select count(*)::int as n from public.kfc_supplier_ledger where reverses_entry_id = $1`, [result.ledger_entry_id]))[0].n, 1);

    await cancel(ctx, goods);
    assert.deepEqual(await article(db, A), { avg: 300, purchase: 300 }, 'the receipt price, as before any invoice');
    assert.equal(await poCost(db, o.line), 300);
  } finally { await ctx.db.close(); }
});

test('what a cost invoice refuses at save and at confirm', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    const o = await order(ctx, A, 10, 500);
    await receive(ctx, o.line, 10);
    const target = await draft(ctx, 'G-1', [{ po_line_id: o.line, quantity: 10, line_total_cents: 5000 }]);
    await assert.rejects(costInvoice(ctx, 'X-1', 100, [target]), /KFC_BAD_CHARGE_INVOICE/, 'a draft target');
    await confirm(ctx, target);
    await assert.rejects(draft(ctx, 'X-2', [{ article_code: A, quantity: 1, line_total_cents: 100 }, { kind: 'charge', description: 'Vracht', line_total_cents: 100 }], { targets: [target] }),
      /KFC_BAD_CHARGE_INVOICE/, 'goods lines next to targets');
    await assert.rejects(costInvoice(ctx, 'X-3', 100, [target], { basis: 'none' }), /KFC_BAD_CHARGE_INVOICE/, 'not spread');

    const own = await costInvoice(ctx, 'X-4', 100, [target]);
    await assert.rejects(costInvoice(ctx, 'X-4', 100, [target, own], { id: own }), /KFC_BAD_CHARGE_INVOICE/, 'itself as target');
    await assert.rejects(costInvoice(ctx, 'X-5', 100, [own]), /KFC_BAD_CHARGE_INVOICE/, 'a target without goods lines');

    // The target is cancelled while the cost invoice is a draft: confirm refuses, a save refuses too.
    await cancel(ctx, target);
    await assert.rejects(confirm(ctx, own), /KFC_BAD_CHARGE_INVOICE/);
    await assert.rejects(costInvoice(ctx, 'X-4', 100, [target], { id: own }), /KFC_BAD_CHARGE_INVOICE/, 'a cancelled target');
    assert.equal((await db.sql(`select status from public.kfc_purchase_invoices where id = $1`, [own]))[0].status, 'draft');
  } finally { await ctx.db.close(); }
});
