/**
 * Article traceability (migration 0167): kfc_trace_article FIFO-matches
 * receipts against sales on the offline PGlite harness.
 *
 *   node --test tests/pglite/trace.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, seedBasics } from './harness.mjs';

let n = 0;
const key = (label) => `trace-test-${label}-${++n}-${Date.now()}`;

/** An ordered, received purchase order line from `supplier` for `article`. Returns { po, line }. */
async function orderAndReceive(db, { supplier, supplierName }, article, location, quantity, unitCost) {
  const [po] = await db.sql(
    `insert into public.kfc_purchase_orders (supplier, supplier_id, status, ordered_at) values ($1, $2, 'ordered', now()) returning id`,
    [supplierName, supplier]);
  const [line] = await db.sql(
    `insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values ($1, $2, $3, $4) returning id`,
    [po.id, article, quantity, unitCost]);
  await db.rpc('kfc_receive_po_line', { p_line: line.id, p_quantity: quantity, p_location: location, p_key: key('rcv') });
  return { po: po.id, line: line.id };
}

/** A confirmed purchase invoice for one PO line, at the same unit cost (no revaluation noise). */
async function invoiceLine(db, supplier, ref, line, quantity, unitCost) {
  const lineTotal = quantity * unitCost;
  const [row] = await db.rpc('kfc_save_purchase_invoice', {
    p_id: null, p_supplier: supplier, p_invoice_ref: ref, p_invoice_date: null, p_due_date: null,
    p_total_cents: Math.round(lineTotal * 1.21), p_vat_cents: Math.round(lineTotal * 0.21), p_note: null,
    p_lines: JSON.stringify([{ kind: 'goods', po_line_id: line, quantity, line_total_cents: lineTotal }]),
    p_user: null, p_currency: 'EUR', p_fx_rate: 1, p_fx_rate_date: null, p_fx_source: null, p_charge_basis: 'value', p_targets: null,
  });
  await db.rpc('kfc_confirm_purchase_invoice', { p_invoice: row.kfc_save_purchase_invoice });
}

const sell = (db, article, location, quantity, extra = {}) =>
  db.rpc('kfc_book_move', { p_article: article, p_location: location, p_delta: -quantity, p_reason: 'sale', p_key: key('sale'), ...extra });

const trace = (db, article, from = null, to = null) => db.rpc('kfc_trace_article', { p_article: article, p_from: from, p_to: to });

test('FIFO-matches two suppliers\' receipts against three sales, splitting a sale across lots and labelling the rest unknown', async () => {
  const db = await freshDb({ all: true });
  const seed = await seedBasics(db);
  try {
    const A = seed.articles[0].code;
    const shelf1 = seed.locations[0].id; // receipts land here
    const shelf2 = seed.locations[1].id; // sales leave from here ("bin")
    const supplier1 = seed.supplier; // 'Test Leverancier BV'
    const [supplier2] = await db.sql(
      `insert into public.kfc_suppliers (name, email, city, terms_days) values ('Tweede Leverancier BV', 'leverancier2@example.test', 'Teststad', 14) returning id, name`);

    // Lot 1: 5 units @ 100c from supplier 1, invoiced.
    const lot1 = await orderAndReceive(db, { supplier: supplier1.id, supplierName: supplier1.name }, A, shelf1, 5, 100);
    await invoiceLine(db, supplier1.id, 'F-1', lot1.line, 5, 100);
    // Lot 2: 5 units @ 200c from supplier 2, never invoiced (legacy flow: no invoice at all).
    await orderAndReceive(db, { supplier: supplier2.id, supplierName: supplier2.name }, A, shelf1, 5, 200);

    // Sale 1 (3 units): on the customer's account, so customer/document are known.
    const [factuur] = await db.sql(
      `insert into public.sales_invoices (biller_name, client_name, customer_id, subtotal, vat_total, total, status)
       values ('Test Winkel', 'Test Klant BV', $1, 100.00, 21.00, 121.00, 'verzonden') returning id, invoice_number`,
      [seed.customer.id]);
    await sell(db, A, shelf2, 3, { p_sales_invoice_id: factuur.id, p_unit_cost_cents: 100 });
    // Sale 2 (4 units): no invoice — this is the one that must straddle both lots.
    await sell(db, A, shelf2, 4);
    // Sale 3 (5 units): only 3 units of stock are left anywhere in the ledger; 2 must come back unknown.
    await sell(db, A, shelf2, 5);

    const rows = await trace(db, A);

    // Sale 1: fully from lot 1, at its invoice.
    const forSale1 = rows.filter((r) => r.out_document === factuur.invoice_number);
    assert.equal(forSale1.length, 1);
    assert.equal(Number(forSale1[0].quantity), 3);
    assert.equal(forSale1[0].in_supplier, supplier1.name);
    assert.equal(forSale1[0].in_purchase_invoice, 'F-1');
    assert.equal(Number(forSale1[0].in_unit_cost_cents), 100);
    assert.equal(forSale1[0].out_type, 'factuur');
    assert.equal(forSale1[0].out_customer, 'Test Klant BV');
    assert.equal(forSale1[0].out_bin, `${seed.locations[1].shelf}-${seed.locations[1].box}`);
    assert.equal(forSale1[0].note, null);

    // Sale 2 (4 units, no invoice/order) must split across lots: 2 left in lot 1, 2 from lot 2.
    const bySupplier = (name) => rows.filter((r) => r.in_supplier === name && r.out_type === 'overig' && r.note === null);
    const fromLot1 = bySupplier(supplier1.name);
    const fromLot2 = bySupplier(supplier2.name);
    // Lot 1 had 5, 3 already went to sale 1, so every remaining lot-1 row (2 units) belongs to sale 2.
    assert.equal(fromLot1.length, 1);
    assert.equal(Number(fromLot1[0].quantity), 2);
    assert.equal(Number(fromLot1[0].in_unit_cost_cents), 100);
    // Lot 2 (5 units) is split between sale 2 (2 units) and sale 3 (3 units): two rows, summing to 5.
    assert.equal(fromLot2.length, 2);
    const lot2Qty = fromLot2.reduce((s, r) => s + Number(r.quantity), 0);
    assert.equal(lot2Qty, 5);
    for (const r of fromLot2) assert.equal(Number(r.in_unit_cost_cents), 200);

    // Unmatched: exactly one row, 2 units, every in_* column null, labelled unknown.
    const unknown = rows.filter((r) => r.note === 'herkomst onbekend');
    assert.equal(unknown.length, 1);
    assert.equal(Number(unknown[0].quantity), 2);
    assert.equal(unknown[0].in_move_id, null);
    assert.equal(unknown[0].in_supplier, null);
    assert.equal(unknown[0].in_unit_cost_cents, null);

    // Total allocated + unknown always reconciles to what was sold.
    const totalOut = rows.reduce((s, r) => s + Number(r.quantity), 0);
    assert.equal(totalOut, 3 + 4 + 5);

    // The date window only ever narrows the OUTBOUND side; a window with nothing in it is empty.
    const future = await trace(db, A, '2999-01-01', '2999-12-31');
    assert.equal(future.length, 0);
  } finally {
    await db.close();
  }
});

test('tracking = serial: one unit in, one unit out, always exact', async () => {
  const db = await freshDb({ all: true });
  const seed = await seedBasics(db);
  try {
    const shelf1 = seed.locations[0].id;
    const shelf2 = seed.locations[1].id;
    const code = 'TEST-SERIAL-0001';
    await db.sql(
      `insert into public.kfc_articles (code, name, sku, tracking, sale_price_cents, purchase_price_cents) values ($1, 'Test serial onderdeel', 'SKU-SERIAL', 'serial', 5000, 2500)`,
      [code]);
    await orderAndReceive(db, { supplier: seed.supplier.id, supplierName: seed.supplier.name }, code, shelf1, 1, 1500);
    await sell(db, code, shelf2, 1);

    const rows = await trace(db, code);
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].quantity), 1);
    assert.equal(rows[0].note, null);
    assert.equal(rows[0].in_supplier, seed.supplier.name);
    assert.equal(Number(rows[0].in_unit_cost_cents), 1500);
    assert.equal(rows[0].out_bin, `${seed.locations[1].shelf}-${seed.locations[1].box}`);
  } finally {
    await db.close();
  }
});

test('an outbound move with no receipt at all comes back entirely unknown', async () => {
  const db = await freshDb({ all: true });
  const seed = await seedBasics(db);
  try {
    const A = seed.articles[0].code;
    const shelf2 = seed.locations[1].id;
    await sell(db, A, shelf2, 2);
    const rows = await trace(db, A);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].note, 'herkomst onbekend');
    assert.equal(Number(rows[0].quantity), 2);
    assert.equal(rows[0].in_move_id, null);
  } finally {
    await db.close();
  }
});
