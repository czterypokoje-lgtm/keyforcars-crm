// 0161: sales_invoices.shop_order_id — one ordinary invoice per webshop order, a credit
// invoice beside it, and a binned order never takes the invoice with it.
//   node --test tests/pglite/invoice-from-order.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './harness.mjs';

const PLUS = [
  '0144_invoice_due_and_prefs.sql',
  '0154_invoice_number_on_issue.sql',
  '0155_sales_credit_invoice.sql',
  '0161_invoice_from_shop_order.sql',
];

async function shopOrder(db, number = '1042') {
  const [row] = await db.sql(
    `insert into public.kfc_shop_orders (shop, woo_order_id, number, status, created_at, modified_at, total_incl_cents, total_excl_cents)
     values ('keyforcars.nl', $1, $2, 'processing', now(), now(), 6050, 5000) returning id`,
    [Number(number), number]);
  return row.id;
}

async function invoice(db, order, over = {}) {
  const [row] = await db.sql(
    `insert into public.sales_invoices (biller_name, client_name, notes, subtotal, vat_total, total, shop_order_id, credit_of_invoice_id)
     values ('Test Winkel', 'Test Klant', $1, $2, $3, $4, $5, $6) returning id, status, shop_order_id`,
    ['Webshopbestelling keyforcars.nl #1042', over.subtotal ?? 50, over.vat_total ?? 10.5, over.total ?? 60.5, order, over.credit_of ?? null]);
  return row;
}

test('an invoice carries its order, and only an existing order', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const order = await shopOrder(db);
    const made = await invoice(db, order);
    assert.equal(made.shop_order_id, order);
    assert.equal(made.status, 'concept', 'uit een bestelling komt een concept');

    await assert.rejects(
      invoice(db, '99999999-9999-4999-8999-999999999999'),
      (error) => /foreign key|violates/i.test(error.message), 'a shop_order_id must be a real order');
  } finally { await db.close(); }
});

test('one ordinary invoice per order; a creditfactuur for that same order is allowed', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const order = await shopOrder(db);
    const first = await invoice(db, order);

    await assert.rejects(invoice(db, order), (error) => /unique|duplicate/i.test(error.message),
      'a second factuur for the same bestelling is refused by the database');

    // The reversal belongs to the same order, so it sits outside the unique index.
    const credit = await invoice(db, order, { subtotal: -50, vat_total: -10.5, total: -60.5, credit_of: first.id });
    assert.equal(credit.shop_order_id, order);
    // ... and a second credit note (a partial credit, then the rest) is not blocked either.
    await invoice(db, order, { subtotal: -10, vat_total: -2.1, total: -12.1, credit_of: first.id });

    // The reverse lookup the order screen does: every invoice of one order.
    const rows = await db.sql(`select id, total from public.sales_invoices where shop_order_id = $1 order by total desc`, [order]);
    assert.equal(rows.length, 3);
    const indexes = await db.sql(
      `select indexname, indexdef from pg_indexes where tablename = 'sales_invoices' and indexname like 'sales_invoices_shop_order%' order by indexname`);
    assert.deepEqual(indexes.map((i) => i.indexname), ['sales_invoices_shop_order_idx', 'sales_invoices_shop_order_unique']);
    assert.match(indexes[1].indexdef, /unique index .* where .*credit_of_invoice_id is null/i);

    // Another order gets its own invoice; the index is per order, not global.
    const other = await shopOrder(db, '1043');
    await invoice(db, other);
  } finally { await db.close(); }
});

test('a deleted webshop order leaves the invoice standing', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const order = await shopOrder(db);
    const made = await invoice(db, order);
    await db.sql(`delete from public.kfc_shop_orders where id = $1`, [order]);
    const [row] = await db.sql(`select shop_order_id, total from public.sales_invoices where id = $1`, [made.id]);
    assert.equal(row.shop_order_id, null, 'de koppeling verdwijnt, de factuur niet');
    assert.equal(Number(row.total), 60.5);
  } finally { await db.close(); }
});
