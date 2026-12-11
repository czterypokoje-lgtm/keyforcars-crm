/**
 * The KeyForCars demo/presentation dataset (supabase/seed-kfc-erp-demo.sql), proved offline:
 * every number the presenter will see on screen is asserted here against the real views and
 * RPCs (0090-0159), on the PGlite harness. No network, no real database.
 *
 *   node --test tests/pglite/demo-scenario.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshDb } from './harness.mjs';

const SEED = readFileSync(new URL('../../supabase/seed-kfc-erp-demo.sql', import.meta.url), 'utf8');

const arm = (db) => db.pg.exec(`select set_config('kfc.demo', 'yes', false);`);
const applySeed = (db) => db.pg.exec(SEED);
const num = (v) => (v === null || v === undefined ? null : Number(v));
const count = async (db, table, where = '') => num((await db.sql(`select count(*)::int as n from public.${table} ${where}`))[0].n);

test('the guard refuses to seed without the session flag', async () => {
  const db = await freshDb({ all: true });
  try {
    await assert.rejects(applySeed(db), /KFC_DEMO_GUARD/);
    assert.equal(await count(db, 'kfc_suppliers'), 0, 'nothing was written');
  } finally { await db.close(); }
});

test('the guard refuses on a database that already looks like a real install', async () => {
  const db = await freshDb({ all: true });
  try {
    await arm(db);
    // 500 unrelated articles are enough to trip the article-count half of the guard.
    await db.sql(`insert into public.kfc_articles (code, name) select 'BULK-' || g, 'Bulk ' || g from generate_series(1, 500) g`);
    await assert.rejects(applySeed(db), /KFC_DEMO_GUARD/);
  } finally { await db.close(); }
});

test('the demo dataset: every screen the presenter opens adds up', async (t) => {
  const db = await freshDb({ all: true });
  try {
    await arm(db);
    await applySeed(db);

    await t.test('master data: suppliers, customers, articles, locations', async () => {
      assert.equal(await count(db, 'kfc_suppliers', `where note like 'kfc-demo-erp%'`), 6);
      assert.equal(await count(db, 'kfc_customers', `where note = 'kfc-demo-erp'`), 8);
      assert.equal(await count(db, 'kfc_articles', `where code like 'DEMO-%'`), 40);
      assert.equal(await count(db, 'kfc_locations', `where warehouse = 'main' and kind = 'shelf' and shelf ~ '^[ABC]-0[1-5]$'`), 60);
      // A few articles have no barcode. A couple of SKU pairs look confusingly alike (0157 refuses
      // a true duplicate SKU outright, so these are near-duplicates: same prefix, different suffix).
      assert.ok((await count(db, 'kfc_articles', `where code like 'DEMO-%' and ean = '{}'`)) >= 5);
      assert.equal(await count(db, 'kfc_articles', `where sku in ('KEY-TRP-046', 'KEY-TRP-046B', 'BAT-UNIV-16', 'BAT-UNIV-20')`), 4);
    });

    await t.test('purchase invoices: the five buckets plus the follow-on landed-cost invoices', async () => {
      // 2 golden + 30 ordinary + 2 courier landed-cost + 8 foreign + 5 invoice-first + 4 drafts + 3 cancelled.
      assert.equal(await count(db, 'kfc_purchase_invoices'), 54);
      assert.equal(await count(db, 'kfc_purchase_invoices', `where status = 'draft'`), 4);
      assert.equal(await count(db, 'kfc_purchase_invoices', `where status = 'cancelled'`), 3);
      assert.equal(await count(db, 'kfc_purchase_invoices', `where status = 'confirmed'`), 47);
    });

    await t.test('avg_cost_cents of DEMO-SHL-VW2B is hand-computed: 650 -> 680 -> 687.5', async () => {
      const [a] = await db.sql(`select avg_cost_cents, purchase_price_cents from public.kfc_articles where code = 'DEMO-SHL-VW2B'`);
      assert.equal(num(a.avg_cost_cents), 687.5, '(50 * 680 + 30 * 700) / 80');
      assert.equal(a.purchase_price_cents, 700, 'last purchase price follows the later receipt');
    });

    await t.test('a foreign invoice: EUR total = sum of its own EUR lines + vat (5 cents rounding allowed)', async () => {
      const [inv] = await db.sql(`select id, total_cents, vat_cents, currency, fx_rate from public.kfc_purchase_invoices where invoice_ref = 'DEMO-FX-CN-01'`);
      assert.equal(inv.currency, 'USD');
      const [sum] = await db.sql(`select sum(line_total_cents)::int as n from public.kfc_purchase_invoice_lines where invoice_id = $1`, [inv.id]);
      assert.ok(Math.abs(inv.total_cents - (num(sum.n) + inv.vat_cents)) <= 5, `${inv.total_cents} vs ${num(sum.n)} + ${inv.vat_cents}`);
      // The goods line was billed in a landed cost per key above its own receipt cost (freight + duty).
      const [goods] = await db.sql(`select l.article_code, (l.line_total_cents::numeric / l.quantity) as unit from public.kfc_purchase_invoice_lines l where l.invoice_id = $1 and l.kind = 'goods'`, [inv.id]);
      assert.ok(num(goods.unit) > 282, 'freight and duty landed on top of the ~2,82 goods-only price');
    });

    await t.test('supplier ledger: the NL wholesaler has exactly one open invoice, the one left unpaid on purpose', async () => {
      const [sup] = await db.sql(`select id from public.kfc_suppliers where name = 'Autosleutel Groothandel Nederland BV'`);
      const [unpaid] = await db.sql(`select amount_cents from public.kfc_supplier_ledger where supplier_id = $1 and entry_type = 'invoice' and invoice_ref = 'DEMO-ORD-030'`, [sup.id]);
      const [bal] = await db.sql(`select open_cents, overdue_cents from public.kfc_supplier_balance where supplier_id = $1`, [sup.id]);
      assert.equal(num(bal.open_cents), num(unpaid.amount_cents), 'open balance is exactly the one unpaid invoice');
      const openInvoices = await db.sql(`select invoice_ref, open_cents from public.kfc_supplier_invoice_open where supplier_id = $1 and open_cents > 0`, [sup.id]);
      assert.deepEqual(openInvoices.map((r) => r.invoice_ref), ['DEMO-ORD-030']);
    });

    await t.test('customer aging: SleutelSnel Rotterdam carries exactly a not-due and a 35-days-overdue invoice', async () => {
      const [cust] = await db.sql(`select id from public.kfc_customers where company = 'SleutelSnel Rotterdam'`);
      const [bal] = await db.sql(`select open_cents, overdue_cents, not_due, d31_60 from public.kfc_customer_balance where customer_id = $1`, [cust.id]);
      assert.deepEqual(
        { open_cents: num(bal.open_cents), overdue_cents: num(bal.overdue_cents), not_due: num(bal.not_due), d31_60: num(bal.d31_60) },
        { open_cents: 43000, overdue_cents: 18000, not_due: 25000, d31_60: 18000 });
    });

    await t.test('the negative-stock article: sold before it was ever received', async () => {
      const [pos] = await db.sql(`select physical, available from public.kfc_stock_position where article_code = 'DEMO-BAT-CR1620'`);
      assert.equal(num(pos.physical), -3);
      assert.equal(num(pos.available), -3);
    });

    await t.test('unmapped webshop lines: a SKU the shop sells that has no article yet', async () => {
      const rows = await db.sql(`select order_id, sku from public.kfc_shop_order_lines where article_code is null and sku like 'WOO-UNKNOWN-SKU-%' order by sku`);
      assert.equal(rows.length, 2);
      assert.notEqual(rows[0].order_id, rows[1].order_id, 'two different orders');
    });

    await t.test('blind-receiving deviations: 2 surplus (1 accepted), 2 shortage (1 closed), exactly 2 still open', async () => {
      assert.equal(await count(db, 'kfc_receipt_deviations'), 4);
      assert.equal(await count(db, 'kfc_receipt_deviations', `where status = 'open'`), 2);
      assert.equal(await count(db, 'kfc_receipt_deviations', `where kind = 'surplus' and status = 'resolved' and resolution = 'accept'`), 1);
      assert.equal(await count(db, 'kfc_receipt_deviations', `where kind = 'shortage' and status = 'resolved' and resolution = 'close_short'`), 1);
      // The duplicate receipt attempt (same scan key twice) booked exactly one move.
      assert.equal(await count(db, 'kfc_stock_moves', `where idempotency_key = 'DEMO-BLIND-DUP'`), 1);
    });

    await t.test('pending counts: at least one drawer received goods and was never counted', async () => {
      assert.ok((await count(db, 'kfc_pending_counts', `where done_at is null`)) >= 1);
      const [ne72] = await db.sql(`select done_at from public.kfc_pending_counts where article_code = 'DEMO-BLD-NE72'`);
      assert.equal(ne72.done_at, null, 'the showcase drawer is still open');
      assert.ok((await count(db, 'kfc_pending_counts', `where done_at is not null`)) >= 1, 'a few were counted and closed too');
    });

    await t.test('the opening-count-only article has stock but no purchase history', async () => {
      const [a] = await db.sql(`select physical from public.kfc_stock_position where article_code = 'DEMO-BAT-CR2025'`);
      assert.equal(num(a.physical), 40);
      assert.equal(await count(db, 'kfc_purchase_order_lines', `where article_code = 'DEMO-BAT-CR2025'`), 0);
    });

    await t.test('sales invoices, POS till and webshop orders', async () => {
      assert.equal(await count(db, 'sales_invoices', `where notes like 'kfc-demo-erp%'`), 26, '25 + the credit note');
      assert.equal(await count(db, 'sales_invoices', `where credit_of_invoice_id is not null and notes like 'kfc-demo-erp%'`), 1);
      assert.equal(await count(db, 'sales_invoices', `where pos_key like '%DEMO-POS%'`), 15, '14 till sales + 1 return');
      assert.equal(await count(db, 'kfc_shop_orders', `where number like 'DEMO-%'`), 30);
      const fulfilment = await db.sql(`select fulfilment, count(*)::int as n from public.kfc_shop_orders where number like 'DEMO-%' group by fulfilment order by fulfilment`);
      for (const f of ['open', 'picked', 'shipped', 'external', 'cancelled']) {
        assert.ok(fulfilment.some((r) => r.fulfilment === f), `at least one order with fulfilment ${f}`);
      }
    });

    await t.test('the seed is idempotent: running it again changes nothing', async () => {
      const before = {
        suppliers: await count(db, 'kfc_suppliers'), articles: await count(db, 'kfc_articles'),
        invoices: await count(db, 'kfc_purchase_invoices'), orders: await count(db, 'kfc_shop_orders'),
        moves: await count(db, 'kfc_stock_moves'), deviations: await count(db, 'kfc_receipt_deviations'),
      };
      await arm(db);
      await applySeed(db);
      const after = {
        suppliers: await count(db, 'kfc_suppliers'), articles: await count(db, 'kfc_articles'),
        invoices: await count(db, 'kfc_purchase_invoices'), orders: await count(db, 'kfc_shop_orders'),
        moves: await count(db, 'kfc_stock_moves'), deviations: await count(db, 'kfc_receipt_deviations'),
      };
      assert.deepEqual(after, before);
    });
  } finally { await db.close(); }
});
