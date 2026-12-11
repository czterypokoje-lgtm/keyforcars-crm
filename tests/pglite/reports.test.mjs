/**
 * Package R (cost / margin / profit reports) end to end, through the real SQL functions:
 * two articles received at different costs (one landed in USD), one sold via the kassa,
 * one shipped via the webshop at its stamped cost, one standalone creditfactuur, one kassa
 * counter return, and a price-difference purchase invoice confirmed after a sale (variance).
 *
 * Asserts stock valuation, kfc_sales_report's margin per article and the reconciliation
 * identity omzet − kostprijs − variance = brutowinst, against hand-computed cents.
 *
 *   node --test tests/pglite/reports.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, seedBasics } from './harness.mjs';

let n = 0;
const key = (label) => `report-test-${label}-${++n}-${Date.now()}`;

test('margin, variance and the debtor balance reconcile across every channel', async () => {
  const db = await freshDb({ all: true });
  const seed = await seedBasics(db);
  try {
    const A = seed.articles[0].code; // TEST-0001, purchase_price_cents seeded 750
    const B = seed.articles[1].code; // TEST-0002, purchase_price_cents seeded 2100
    const shelf1 = seed.locations[0].id;
    const shelf2 = seed.locations[1].id;
    const [{ name: nameA }] = await db.sql('select name from public.kfc_articles where code = $1', [A]);

    /* ---- A: received without a price, then a landed-cost invoice in USD sets its first average ---- */
    await db.rpc('kfc_book_move', { p_article: A, p_location: shelf1, p_delta: 10, p_reason: 'received', p_key: key('a-recv') });
    const [{ avg_cost_cents: avgBefore }] = await db.sql('select avg_cost_cents from public.kfc_articles where code = $1', [A]);
    assert.equal(avgBefore, null, 'no price yet: the average is still unknown');

    const usdInvoice = (await db.rpc('kfc_save_purchase_invoice', {
      p_id: null, p_supplier: seed.supplier.id, p_invoice_ref: 'USD-1', p_invoice_date: null, p_due_date: null,
      p_total_cents: 1210, p_vat_cents: 0, p_note: null,
      p_lines: JSON.stringify([
        { kind: 'goods', article_code: A, quantity: 10, line_total_cents: 1100 },
        { kind: 'charge', description: 'Freight', line_total_cents: 110 },
      ]),
      p_user: null, p_currency: 'USD', p_fx_rate: 1.1, p_fx_rate_date: '2026-01-05', p_fx_source: 'manual', p_charge_basis: 'value', p_targets: null,
    }))[0].kfc_save_purchase_invoice;
    await db.rpc('kfc_confirm_purchase_invoice', { p_invoice: usdInvoice });

    const [{ avg_cost_cents: avgA, purchase_price_cents: ppA }] = await db.sql('select avg_cost_cents, purchase_price_cents from public.kfc_articles where code = $1', [A]);
    assert.equal(Number(avgA), 110, '(1000 goods + 100 freight) / 10 units, both in EUR at 1.10 USD/EUR');
    assert.equal(ppA, 110);

    /* ---- A: a kassa sale of 2, then a counter return of 1 (fix 1: the "Retour …" line must match) ---- */
    for (const open of await db.sql(`select id from public.kfc_pos_sessions where register = 'winkel' and closed_at is null`)) {
      await db.rpc('kfc_pos_close', { p_session: open.id, p_counted_cents: 0, p_counted_pin_cents: 0, p_note: '', p_closed_by: null });
    }
    const session = (await db.rpc('kfc_pos_open', { p_register: 'winkel', p_float_cents: 0, p_opened_by: null }))[0];
    const saleInvoice = (await db.rpc('kfc_pos_sale', {
      p_session: session.id, p_key: key('pos-sale'),
      p_lines: JSON.stringify([{ article: A, quantity: 2, unit_price_cents: 1210, discount_cents: 0, vat_rate: 21 }]),
      p_payments: JSON.stringify([{ method: 'pin', tendered_cents: 2420 }]),
      p_customer: null, p_client_name: '', p_biller: { name: 'Testwinkel' }, p_created_by: null,
    }))[0].kfc_pos_sale;
    const [{ id: saleLineId }] = await db.sql('select id from public.sales_invoice_lines where invoice_id = $1 order by line_no limit 1', [saleInvoice]);
    const [{ unit_cost_cents: posSaleCost }] = await db.sql(`select unit_cost_cents from public.kfc_stock_moves where sales_invoice_id = $1 and reason = 'sale'`, [saleInvoice]);
    assert.equal(posSaleCost, 110, 'a kassa sale with no cost of its own is stamped with the current average');

    const posReturn = (await db.rpc('kfc_pos_return', {
      p_session: session.id, p_key: key('pos-return'), p_invoice: saleInvoice,
      p_lines: JSON.stringify([{ line_id: saleLineId, quantity: 1 }]), p_method: 'pin', p_location: shelf1, p_reason: 'test', p_created_by: null,
    }))[0].kfc_pos_return;
    const [{ description: returnDescription }] = await db.sql('select description from public.sales_invoice_lines where invoice_id = $1', [posReturn]);
    assert.match(returnDescription, /^Retour /, 'the return line really does carry the "Retour " prefix this fix matches');

    /* ---- A: a plain factuur sale of 3, then a standalone creditfactuur for 1 (fix 2: no stock move of its own) ---- */
    const [factuur] = await db.sql(
      `insert into public.sales_invoices (biller_name, client_name, customer_id, subtotal, vat_total, total, status)
       values ('Test Winkel', 'Test Klant BV', $1, 36.00, 7.56, 43.56, 'verzonden') returning id, invoice_number`,
      [seed.customer.id]);
    await db.sql(`insert into public.sales_invoice_lines (invoice_id, line_no, description, quantity, unit_price, discount, vat_rate)
                  values ($1, 1, $2, 3, 12.00, 0, 21)`, [factuur.id, nameA]);
    await db.rpc('kfc_book_move', { p_article: A, p_location: shelf1, p_delta: -3, p_reason: 'sale', p_key: key('factuur-sale'), p_sales_invoice_id: factuur.id });

    const [credit] = await db.sql(
      `insert into public.sales_invoices (biller_name, client_name, customer_id, subtotal, vat_total, total, status, credit_of_invoice_id, notes)
       values ('Test Winkel', 'Test Klant BV', $1, -12.00, -2.52, -14.52, 'verzonden', $2, 'Creditfactuur') returning id`,
      [seed.customer.id, factuur.id]);
    await db.sql(`insert into public.sales_invoice_lines (invoice_id, line_no, description, quantity, unit_price, discount, vat_rate)
                  values ($1, 1, $2, 1, -12.00, 0, 21)`, [credit.id, nameA]);

    /* ---- B: received on a PO at 2000, shipped via the webshop, then a price-difference invoice confirmed afterwards (variance) ---- */
    const [po] = await db.sql(
      `insert into public.kfc_purchase_orders (supplier, supplier_id, status, ordered_at) values ($1, $2, 'ordered', now()) returning id`,
      [seed.supplier.name, seed.supplier.id]);
    const [poLine] = await db.sql(
      `insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values ($1, $2, 10, 2000) returning id`,
      [po.id, B]);
    await db.rpc('kfc_receive_po_line', { p_line: poLine.id, p_quantity: 10, p_location: shelf2, p_key: key('b-recv') });
    assert.equal(Number((await db.sql('select avg_cost_cents from public.kfc_articles where code = $1', [B]))[0].avg_cost_cents), 2000);

    const now = new Date().toISOString();
    const [order] = await db.sql(
      `insert into public.kfc_shop_orders (shop, woo_order_id, number, status, created_at, modified_at, paid_at, currency, country,
         customer_email_hash, total_incl_cents, tax_cents, total_excl_cents, shipping_incl_cents, fulfilment, raw, imported_at)
       values ('keyforcars.nl', $1, $4, 'processing', $2, $2, $2, 'EUR', 'NL', null, 3630, 630, 3000, 0, 'open', $3, $2)
       returning id`, [++n, now, { source: 'pglite-test' }, `woo-${n}`]);
    const [orderLine] = await db.sql(
      `insert into public.kfc_shop_order_lines (order_id, woo_line_id, sku, name, article_code, quantity, unit_incl_cents, total_excl_cents)
       values ($1, 1, $2, 'Webshop regel', $2, 1, 3630, 3000) returning id`, [order.id, B]);
    await db.rpc('kfc_pick_line', { p_line: orderLine.id, p_picked: true });
    await db.rpc('kfc_ship_order', { p_order: order.id, p_key: key('ship') });

    const [{ unit_cost_cents: shipCost }] = await db.sql(`select unit_cost_cents from public.kfc_stock_moves where order_line_id = $1 and reason = 'sale'`, [orderLine.id]);
    assert.equal(shipCost, 2000, 'the webshop ship rule stamps the purchase price, not the average (documented, 0137)');

    const correction = (await db.rpc('kfc_save_purchase_invoice', {
      p_id: null, p_supplier: seed.supplier.id, p_invoice_ref: 'F-CORR', p_invoice_date: null, p_due_date: null,
      p_total_cents: 26620, p_vat_cents: 4620, p_note: null,
      p_lines: JSON.stringify([{ kind: 'goods', po_line_id: poLine.id, quantity: 10, line_total_cents: 22000 }]),
      p_user: null, p_currency: 'EUR', p_fx_rate: 1, p_fx_rate_date: null, p_fx_source: null, p_charge_basis: 'value', p_targets: null,
    }))[0].kfc_save_purchase_invoice;
    await db.rpc('kfc_confirm_purchase_invoice', { p_invoice: correction });

    const [{ variance_cents, stock_adjust_cents }] = await db.sql(
      `select variance_cents, stock_adjust_cents from public.kfc_purchase_invoice_lines where invoice_id = $1`, [correction]);
    assert.equal(Math.round(Number(variance_cents)), 200, '1 of the 10 units had already shipped: its share of the +200/unit stays variance');
    assert.equal(Math.round(Number(stock_adjust_cents)), 1800, 'the other 9 units are still on the shelf and go into the average');
    assert.equal(Number((await db.sql('select avg_cost_cents from public.kfc_articles where code = $1', [B]))[0].avg_cost_cents), 2200);

    /* ---- valuation: avg cost × on-hand, each article ---- */
    const [overviewA] = await db.sql('select physical, stock_value_cents from public.kfc_article_overview where code = $1', [A]);
    assert.equal(Number(overviewA.physical), 6, '10 received − 2 kassa − 1 factuur... +1 return −3 factuur sale = 6');
    assert.equal(Number(overviewA.stock_value_cents), 660, '6 units × 110');
    const [overviewB] = await db.sql('select physical, stock_value_cents from public.kfc_article_overview where code = $1', [B]);
    assert.equal(Number(overviewB.physical), 9, '10 received − 1 shipped');
    assert.equal(Number(overviewB.stock_value_cents), 19800, '9 units × 2200 (the corrected average)');

    /* ---- margin per article, every channel in one source (kfc_sales_lines / kfc_sales_report) ---- */
    const margin = await db.rpc('kfc_sales_report', { p_from: '2000-01-01', p_to: '2100-01-01', p_group: 'article', p_category: '', p_channel: '', p_query: '' });
    const rowA = margin.find((r) => r.key === A);
    const rowB = margin.find((r) => r.key === B);
    // kassa sale 2000 − kassa return 1000 + factuur sale 3600 − creditfactuur 1200
    assert.equal(Number(rowA.revenue_cents), 3400);
    // kassa 220 − return 110 + factuur 330 − credit 110
    assert.equal(Number(rowA.cost_cents), 330);
    assert.equal(Number(rowA.profit_cents), 3070);
    assert.equal(Number(rowB.revenue_cents), 3000);
    assert.equal(Number(rowB.cost_cents), 2000);
    assert.equal(Number(rowB.profit_cents), 1000, 'as reported: the shipment is still costed at the pre-correction purchase price');

    // The reconciliation identity: the reported profit on B's shipped unit is only the stamped-cost
    // profit; the price correction that landed afterwards (variance) still has to come off it to get
    // the true economic result for that unit — this is exactly the number the audit says must not be lost.
    const trueProfitB = Number(rowB.revenue_cents) - Number(rowB.cost_cents) - Math.round(Number(variance_cents));
    assert.equal(trueProfitB, 800, 'omzet (3000) − kostprijs (2000) − prijsverschil (200) = ware brutowinst (800)');
    assert.notEqual(trueProfitB, Number(rowB.profit_cents), 'the reported profit alone overstates it by exactly the variance');

    /* ---- debiteuren: the creditfactuur lowers the open balance by exactly its own amount ---- */
    const [{ open_cents }] = await db.sql('select open_cents from public.kfc_customer_balance where customer_id = $1', [seed.customer.id]);
    assert.equal(Number(open_cents), 2904, '43,56 − 14,52 (the creditfactuur itself, VAT included)');
  } finally {
    await db.close();
  }
});
