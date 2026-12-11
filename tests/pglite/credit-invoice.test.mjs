// 0155: a creditfactuur gets its own number, posts a credit_note allocated to the original
// invoice's ledger entry, and leaves 0154's behaviour for normal invoices intact.
//   node --test tests/pglite/credit-invoice.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, seedBasics } from './harness.mjs';

const PLUS = ['0144_invoice_due_and_prefs.sql', '0154_invoice_number_on_issue.sql', '0155_sales_credit_invoice.sql'];

const money = (total) => [(total / 1.21).toFixed(2), (total - total / 1.21).toFixed(2), total.toFixed(2)];

/** An invoice straight to 'verzonden', the way the office sends one. */
async function issue(db, customer, total = 121) {
  const [row] = await db.sql(
    `insert into public.sales_invoices (biller_name, client_name, customer_id, subtotal, vat_total, total, status)
     values ('Test Winkel', 'Test Klant BV', $1, $2, $3, $4, 'verzonden') returning id, invoice_number`,
    [customer, ...money(total)]);
  return row;
}

/** What /api/admin/invoices/[id]/credit inserts: negated totals, status 'verzonden' at once. */
async function creditNote(db, original, customer, total, { link = true } = {}) {
  const [a, b, c] = money(total);
  const [row] = await db.sql(
    `insert into public.sales_invoices (biller_name, client_name, customer_id, subtotal, vat_total, total, status, credit_of_invoice_id, notes)
     values ('Test Winkel', 'Test Klant BV', $1, $2, $3, $4, 'verzonden', $5, $6) returning id, invoice_number, total`,
    [customer, -a, -b, -c, link ? original.id : null, `Creditfactuur voor factuur ${original.invoice_number}`]);
  return row;
}

const entries = (db, customer) => db.sql(
  `select id, entry_type, amount_cents, sales_invoice_id, note from public.kfc_customer_ledger
    where customer_id = $1 order by id`, [customer]);
const open = async (db, customer) => {
  // open_cents / overdue_cents are sums: Postgres hands them back as bigint, i.e. a string.
  const [row] = await db.sql(`select open_cents, overdue_cents from public.kfc_customer_balance where customer_id = $1`, [customer]);
  return { open_cents: Number(row.open_cents), overdue_cents: Number(row.overdue_cents) };
};
const n = (s) => Number(s.slice(2));

test('a creditfactuur draws the next number in the same series', async () => {
  const db = await freshDb({ plus: PLUS });
  const seed = await seedBasics(db);
  try {
    const original = await issue(db, seed.customer.id);
    assert.match(original.invoice_number, /^I-\d{5}$/);
    const credit = await creditNote(db, original, seed.customer.id, 121);
    assert.equal(n(credit.invoice_number), n(original.invoice_number) + 1);
    assert.equal(Number(credit.total), -121);
  } finally { await db.close(); }
});

test('the ledger gets a credit_note allocated to the original invoice, balance back to 0', async () => {
  const db = await freshDb({ plus: PLUS });
  const seed = await seedBasics(db);
  try {
    const original = await issue(db, seed.customer.id, 121);
    assert.equal((await open(db, seed.customer.id)).open_cents, 12100);

    const credit = await creditNote(db, original, seed.customer.id, 121);
    const rows = await entries(db, seed.customer.id);
    assert.deepEqual(rows.map((r) => r.entry_type), ['invoice', 'credit_note']);
    assert.equal(rows[0].amount_cents, 12100);
    assert.equal(rows[1].amount_cents, -12100, 'the credit note is a negative entry, not a negative invoice');
    assert.equal(rows[1].sales_invoice_id, credit.id);
    assert.match(rows[1].note, /^Creditfactuur I-\d{5}$/);

    const [alloc] = await db.sql(
      `select invoice_entry_id, amount_cents from public.kfc_ledger_allocations where credit_entry_id = $1`, [rows[1].id]);
    assert.equal(alloc.invoice_entry_id, rows[0].id, 'allocated to the original invoice entry');
    assert.equal(alloc.amount_cents, 12100);

    const balance = await open(db, seed.customer.id);
    assert.equal(balance.open_cents, 0);
    assert.equal(balance.overdue_cents, 0, 'nothing left to age');

    const [{ status }] = await db.sql(`select status from public.sales_invoices where id = $1`, [original.id]);
    assert.equal(status, 'betaald', 'kfc_post_entry closes an invoice with nothing left open');

    // Inserting the same credit invoice twice is impossible, but re-saving it must not post twice.
    await db.sql(`update public.sales_invoices set vat_total = vat_total where id = $1`, [credit.id]);
    assert.equal((await entries(db, seed.customer.id)).length, 2);
  } finally { await db.close(); }
});

test('a partial credit lowers the open amount by exactly that much', async () => {
  const db = await freshDb({ plus: PLUS });
  const seed = await seedBasics(db);
  try {
    const original = await issue(db, seed.customer.id, 121);
    await creditNote(db, original, seed.customer.id, 60.5);
    assert.equal((await open(db, seed.customer.id)).open_cents, 6050);
  } finally { await db.close(); }
});

test('a negative invoice without an original is refused', async () => {
  const db = await freshDb({ plus: PLUS });
  const seed = await seedBasics(db);
  try {
    const original = await issue(db, seed.customer.id);
    await assert.rejects(
      () => creditNote(db, original, seed.customer.id, 121, { link: false }),
      /KFC_CREDIT_WITHOUT_ORIGINAL/);
    assert.equal((await entries(db, seed.customer.id)).length, 1, 'only the original is in the ledger');
  } finally { await db.close(); }
});

test('0154 still holds with 0155 on top: numbered on issue, ledger follows the total', async () => {
  const db = await freshDb({ plus: PLUS });
  const seed = await seedBasics(db);
  try {
    const [draft] = await db.sql(
      `insert into public.sales_invoices (biller_name, client_name, customer_id, subtotal, vat_total, total)
       values ('Test Winkel', 'Test Klant BV', $1, 100, 21, 121) returning id, invoice_number`, [seed.customer.id]);
    assert.equal(draft.invoice_number, null);
    assert.equal((await entries(db, seed.customer.id)).length, 0, 'a concept is not in the ledger');

    const [sent] = await db.sql(
      `update public.sales_invoices set status = 'verzonden' where id = $1 returning invoice_number`, [draft.id]);
    assert.match(sent.invoice_number, /^I-\d{5}$/);

    await db.sql(`update public.sales_invoices set subtotal = 200, vat_total = 42, total = 242 where id = $1`, [draft.id]);
    const rows = await entries(db, seed.customer.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].amount_cents, 24200, 'the ledger took the new total');
  } finally { await db.close(); }
});
