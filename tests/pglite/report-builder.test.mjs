/**
 * Report builder (0166): kfc_report_query against the kfc_rf_* fact views.
 * Reuses the reports.test.mjs scenario shape (seedBasics + a receipt, a
 * kassa sale, a priced purchase order/invoice and a factuur) and checks that
 * every grouped total reconciles to the cent with the existing report
 * functions, that the RPC refuses anything outside its whitelist, and that a
 * filter value can never act as anything but a literal value.
 *
 *   node --test tests/pglite/report-builder.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, seedBasics } from './harness.mjs';

let n = 0;
const key = (label) => `report-builder-test-${label}-${++n}-${Date.now()}`;

test('kfc_report_query reconciles with the existing reports and enforces its whitelist', async () => {
  const db = await freshDb({ all: true });
  const seed = await seedBasics(db);
  try {
    const A = seed.articles[0].code; // TEST-0001
    const B = seed.articles[1].code; // TEST-0002
    const shelf1 = seed.locations[0].id;
    const shelf2 = seed.locations[1].id;

    // A: received, then sold twice at the kassa.
    await db.rpc('kfc_book_move', { p_article: A, p_location: shelf1, p_delta: 10, p_reason: 'received', p_key: key('a-recv') });
    for (const open of await db.sql(`select id from public.kfc_pos_sessions where register = 'winkel' and closed_at is null`)) {
      await db.rpc('kfc_pos_close', { p_session: open.id, p_counted_cents: 0, p_counted_pin_cents: 0, p_note: '', p_closed_by: null });
    }
    const session = (await db.rpc('kfc_pos_open', { p_register: 'winkel', p_float_cents: 0, p_opened_by: null }))[0];
    await db.rpc('kfc_pos_sale', {
      p_session: session.id, p_key: key('pos-sale'),
      p_lines: JSON.stringify([{ article: A, quantity: 2, unit_price_cents: 1210, discount_cents: 0, vat_rate: 21 }]),
      p_payments: JSON.stringify([{ method: 'pin', tendered_cents: 2420 }]),
      p_customer: null, p_client_name: '', p_biller: { name: 'Testwinkel' }, p_created_by: null,
    });

    // B: ordered and received at a known cost, then a confirmed invoice with no price difference.
    const [po] = await db.sql(
      `insert into public.kfc_purchase_orders (supplier, supplier_id, status, ordered_at) values ($1, $2, 'ordered', now()) returning id`,
      [seed.supplier.name, seed.supplier.id]);
    const [poLine] = await db.sql(
      `insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values ($1, $2, 10, 2000) returning id`,
      [po.id, B]);
    await db.rpc('kfc_receive_po_line', { p_line: poLine.id, p_quantity: 10, p_location: shelf2, p_key: key('b-recv') });
    const invoice = (await db.rpc('kfc_save_purchase_invoice', {
      p_id: null, p_supplier: seed.supplier.id, p_invoice_ref: 'B-1', p_invoice_date: null, p_due_date: null,
      p_total_cents: 24200, p_vat_cents: 4200,
      p_lines: JSON.stringify([{ kind: 'goods', po_line_id: poLine.id, quantity: 10, line_total_cents: 20000 }]),
      p_user: null, p_currency: 'EUR', p_fx_rate: 1, p_fx_rate_date: null, p_fx_source: null, p_charge_basis: 'value', p_targets: null,
      p_note: null,
    }))[0].kfc_save_purchase_invoice;
    await db.rpc('kfc_confirm_purchase_invoice', { p_invoice: invoice });

    // A standalone factuur on the customer's account, left open.
    const [factuur] = await db.sql(
      `insert into public.sales_invoices (biller_name, client_name, customer_id, subtotal, vat_total, total, status)
       values ('Test Winkel', 'Test Klant BV', $1, 100.00, 21.00, 121.00, 'verzonden') returning id`,
      [seed.customer.id]);
    await db.sql(`insert into public.sales_invoice_lines (invoice_id, line_no, description, quantity, unit_price, discount, vat_rate)
                  values ($1, 1, 'Dienst', 1, 100.00, 0, 21)`, [factuur.id]);

    /* ---- sales: per-article totals reconcile with kfc_sales_report ---- */
    const salesReport = await db.rpc('kfc_sales_report', { p_from: '2000-01-01', p_to: '2100-01-01', p_group: 'article', p_category: '', p_channel: '', p_query: '' });
    const rowA = salesReport.find((r) => r.key === A);
    const [{ kfc_report_query: queried }] = await db.rpc('kfc_report_query', {
      p_spec: JSON.stringify({ dataset: 'sales', group_by: ['article_code'], measures: [{ field: 'revenue_cents', agg: 'sum' }, { field: 'cost_cents', agg: 'sum' }] }),
    });
    const queriedA = queried.rows.find((r) => r.article_code === A);
    assert.equal(Number(queriedA.sum_revenue_cents), Number(rowA.revenue_cents));
    assert.equal(Number(queriedA.sum_cost_cents), Number(rowA.cost_cents));

    /* ---- moves: qty_out by warehouse = the stock moves themselves ---- */
    const manual = await db.sql(
      `select loc.warehouse, sum(-m.delta)::bigint as qty from public.kfc_stock_moves m
         join public.kfc_locations loc on loc.id = m.location_id
        where m.reason = 'sale' group by loc.warehouse`);
    const [{ kfc_report_query: movesResult }] = await db.rpc('kfc_report_query', {
      p_spec: JSON.stringify({ dataset: 'moves', group_by: ['warehouse'], measures: [{ field: 'qty_out', agg: 'sum' }], filters: [{ field: 'reason', op: 'eq', value: 'sale' }] }),
    });
    for (const row of manual) {
      const found = movesResult.rows.find((r) => r.warehouse === row.warehouse);
      assert.equal(Number(found.sum_qty_out), Number(row.qty));
    }

    /* ---- purchases: invoiced quantity and landed cost match kfc_purchase_invoice_match ---- */
    const match = await db.sql(`select sum(quantity)::bigint as qty, sum(round(unit_cost_cents * quantity))::bigint as landed
       from public.kfc_purchase_invoice_match where po_line_id = $1 and kind = 'goods'`, [poLine.id]);
    const [{ kfc_report_query: purchasesResult }] = await db.rpc('kfc_report_query', {
      p_spec: JSON.stringify({ dataset: 'purchases', group_by: ['article_code'], measures: [{ field: 'invoiced_qty', agg: 'sum' }, { field: 'landed_cents', agg: 'sum' }], filters: [{ field: 'article_code', op: 'eq', value: B }] }),
    });
    assert.equal(Number(purchasesResult.rows[0].sum_invoiced_qty), Number(match[0].qty));
    assert.equal(Number(purchasesResult.rows[0].sum_landed_cents), Number(match[0].landed));

    /* ---- open_items: debiteur balance matches kfc_customer_balance ---- */
    const [{ open_cents }] = await db.sql('select open_cents from public.kfc_customer_balance where customer_id = $1', [seed.customer.id]);
    const [{ kfc_report_query: openResult }] = await db.rpc('kfc_report_query', {
      p_spec: JSON.stringify({ dataset: 'open_items', group_by: ['party'], measures: [{ field: 'open_cents', agg: 'sum' }], filters: [{ field: 'kind', op: 'eq', value: 'debiteur' }] }),
    });
    const party = openResult.rows.find((r) => r.party === 'Test Klant BV');
    assert.equal(Number(party.sum_open_cents), Number(open_cents));

    /* ---- drill-down: empty group_by and measures returns the matching rows ---- */
    const [{ kfc_report_query: drill }] = await db.rpc('kfc_report_query', {
      p_spec: JSON.stringify({ dataset: 'sales', fields: ['article_code', 'quantity'], filters: [{ field: 'article_code', op: 'eq', value: A }] }),
    });
    assert.ok(drill.rows.length > 0);
    assert.ok(drill.rows.every((r) => r.article_code === A));

    /* ---- whitelist: unknown dataset, column and aggregate are all refused ---- */
    await assert.rejects(() => db.rpc('kfc_report_query', { p_spec: JSON.stringify({ dataset: 'nope' }) }));
    await assert.rejects(() => db.rpc('kfc_report_query', { p_spec: JSON.stringify({ dataset: 'sales', group_by: ['drop_table'] }) }));
    await assert.rejects(() => db.rpc('kfc_report_query', { p_spec: JSON.stringify({ dataset: 'sales', group_by: ['article_code'], measures: [{ field: 'revenue_cents', agg: 'frobnicate' }] }) }));
    await assert.rejects(() => db.rpc('kfc_report_query', { p_spec: JSON.stringify({ dataset: 'sales', fields: ['article_code'], limit: 5001 }) }));

    /* ---- an injection string in a filter value only ever matches as a literal value ---- */
    const [{ kfc_report_query: injected }] = await db.rpc('kfc_report_query', {
      p_spec: JSON.stringify({ dataset: 'sales', fields: ['article_code'], filters: [{ field: 'article_code', op: 'eq', value: "x' or '1'='1" }] }),
    });
    assert.equal(injected.rows.length, 0);
    // The table itself is still there and the earlier rows are untouched.
    const [{ count }] = await db.sql('select count(*)::int from public.kfc_stock_moves');
    assert.ok(Number(count) > 0);
  } finally {
    await db.close();
  }
});
