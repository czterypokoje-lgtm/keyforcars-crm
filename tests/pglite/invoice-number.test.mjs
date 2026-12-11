// 0154: a sales invoice is numbered when issued, a concept has no number, and the
// customer ledger follows a later change of the total.
//   node --test tests/pglite/invoice-number.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, seedBasics } from './harness.mjs';

const PLUS = ['0144_invoice_due_and_prefs.sql', '0154_invoice_number_on_issue.sql'];

async function draft(db, customer, total = 121) {
  const [row] = await db.sql(
    `insert into public.sales_invoices (biller_name, client_name, customer_id, subtotal, vat_total, total)
     values ('Test Winkel', 'Test Klant BV', $1, $2, $3, $4) returning id, invoice_number, status`,
    [customer, (total / 1.21).toFixed(2), (total - total / 1.21).toFixed(2), total.toFixed(2)]);
  return row;
}
const ledger = async (db, id) => (await db.sql(`select amount_cents, vat_cents, note from public.kfc_customer_ledger where sales_invoice_id = $1`, [id]))[0] ?? null;
const n = (s) => Number(s.slice(2));

test('a concept has no number; the number comes on issue, in order, with no gap after a removed concept', async () => {
  const db = await freshDb({ plus: PLUS });
  const seed = await seedBasics(db);
  try {
    const a = await draft(db, seed.customer.id);
    assert.equal(a.invoice_number, null);
    assert.equal(a.status, 'concept');
    assert.equal(await ledger(db, a.id), null, 'a concept is not in the ledger');

    const gone = await draft(db, seed.customer.id);
    await db.sql(`delete from public.sales_invoices where id = $1`, [gone.id]);

    const [issued] = await db.sql(`update public.sales_invoices set status = 'verzonden' where id = $1 returning invoice_number`, [a.id]);
    assert.match(issued.invoice_number, /^I-\d{5}$/);
    const b = await draft(db, seed.customer.id);
    const [issuedB] = await db.sql(`update public.sales_invoices set status = 'betaald' where id = $1 returning invoice_number`, [b.id]);
    assert.equal(n(issuedB.invoice_number), n(issued.invoice_number) + 1, 'the removed concept left no hole');

    const [again] = await db.sql(`update public.sales_invoices set status = 'betaald' where id = $1 returning invoice_number`, [a.id]);
    assert.equal(again.invoice_number, issued.invoice_number, 'a number, once given, stays');
  } finally { await db.close(); }
});

test('a kassabon inserted as betaald is numbered at once', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const [row] = await db.sql(
      `insert into public.sales_invoices (biller_name, client_name, status, total) values ('Winkel', 'Kassaverkoop', 'betaald', 10) returning invoice_number`);
    assert.match(row.invoice_number, /^I-\d{5}$/);
  } finally { await db.close(); }
});

test('the ledger posts on issue and follows a later change of the total', async () => {
  const db = await freshDb({ plus: PLUS });
  const seed = await seedBasics(db);
  try {
    const inv = await draft(db, seed.customer.id, 121);
    await db.sql(`update public.sales_invoices set status = 'verzonden' where id = $1`, [inv.id]);
    let e = await ledger(db, inv.id);
    assert.equal(e.amount_cents, 12100);
    assert.equal(e.vat_cents, 2100);
    assert.match(e.note, /^Factuur I-\d{5}$/);

    await db.sql(`update public.sales_invoices set subtotal = 200, vat_total = 42, total = 242 where id = $1`, [inv.id]);
    e = await ledger(db, inv.id);
    assert.equal(e.amount_cents, 24200, 'the ledger took the new total');
    assert.equal(e.vat_cents, 4200);
    const [{ count }] = await db.sql(`select count(*)::int as count from public.kfc_customer_ledger where sales_invoice_id = $1`, [inv.id]);
    assert.equal(count, 1, 'still one entry');
  } finally { await db.close(); }
});
