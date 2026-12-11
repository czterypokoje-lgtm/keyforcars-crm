// 0160: de tabel met verstuurde betalingsherinneringen — grants, de stap-constraint,
// en dat een rij met de factuur meegaat als die wordt verwijderd.
//   node --test tests/pglite/invoice-reminders.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './harness.mjs';

const PLUS = ['0144_invoice_due_and_prefs.sql', '0154_invoice_number_on_issue.sql', '0155_sales_credit_invoice.sql', '0160_sales_invoice_reminders.sql'];

/** Een factuur zoals het kantoor er een verstuurt (0154 trekt het nummer bij 'verzonden'). */
async function invoice(db, status = 'verzonden') {
  const [row] = await db.sql(
    `insert into public.sales_invoices (biller_name, client_name, client_email, subtotal, vat_total, total, status, due_date)
     values ('Test Winkel', 'Test Klant BV', 'klant@example.test', 100, 21, 121, $1, current_date - 10)
     returning id, invoice_number, status`, [status]);
  return row;
}

const remind = (db, id, step, at = null) => db.sql(
  `insert into public.sales_invoice_reminders (invoice_id, step, sent_to, subject, sent_at)
   values ($1, $2, 'klant@example.test', 'Herinnering', coalesce($3::timestamptz, now())) returning id, step, sent_at`,
  [id, step, at]);

test('de tabel bestaat, met RLS, de juiste grants en geen update of delete', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const [table] = await db.sql(
      `select relrowsecurity from pg_class where oid = 'public.sales_invoice_reminders'::regclass`);
    assert.equal(table.relrowsecurity, true);

    // information_schema laat alleen grants van de huidige rol zien; has_table_privilege niet.
    const [grants] = await db.sql(
      `select has_table_privilege('authenticated', 'public.sales_invoice_reminders', 'select') as auth_select,
              has_table_privilege('authenticated', 'public.sales_invoice_reminders', 'insert') as auth_insert,
              has_table_privilege('authenticated', 'public.sales_invoice_reminders', 'update') as auth_update,
              has_table_privilege('authenticated', 'public.sales_invoice_reminders', 'delete') as auth_delete,
              has_table_privilege('anon', 'public.sales_invoice_reminders', 'select') as anon_select`);
    assert.deepEqual(grants, { auth_select: true, auth_insert: true, auth_update: false, auth_delete: false, anon_select: false });

    const [policy] = await db.sql(`select policyname from pg_policies where tablename = 'sales_invoice_reminders'`);
    assert.equal(policy.policyname, 'sales_invoice_reminders_access');
  } finally { await db.close(); }
});

test('drie stappen mogen, een vierde (of nul) niet', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const inv = await invoice(db);
    for (const step of [1, 2, 3]) {
      const [row] = await remind(db, inv.id, step);
      assert.equal(row.step, step);
    }
    await assert.rejects(() => remind(db, inv.id, 4), /sales_invoice_reminders_step_check|violates check constraint/);
    await assert.rejects(() => remind(db, inv.id, 0), /sales_invoice_reminders_step_check|violates check constraint/);

    /*
     * Dezelfde stap twee keer kán in SQL: na een bounce moet de mail morgen opnieuw
     * kunnen. Dat er geen twee binnen 24 uur uitgaan, dat een betaalde of nog niet
     * vervallen factuur niets krijgt en dat er geen vierde komt, wordt afgedwongen door
     * /api/admin/invoices/[id]/remind met src/lib/invoiceReminder.ts (unit-getest in
     * tests/unit/invoice-reminder.test.mjs) — niet door deze tabel.
     */
    const [again] = await remind(db, inv.id, 1, '2026-01-01T09:00:00Z');
    assert.ok(again.id);
    const [{ n }] = await db.sql(`select count(*)::int as n from public.sales_invoice_reminders where invoice_id = $1`, [inv.id]);
    assert.equal(n, 4);
  } finally { await db.close(); }
});

test('een herinnering hangt aan een bestaande factuur en verdwijnt ermee', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const inv = await invoice(db, 'concept');
    await remind(db, inv.id, 1);
    await assert.rejects(
      () => remind(db, '00000000-0000-0000-0000-000000000000', 1),
      /foreign key constraint/);

    await db.sql(`delete from public.sales_invoices where id = $1`, [inv.id]);
    const [{ n }] = await db.sql(`select count(*)::int as n from public.sales_invoice_reminders`);
    assert.equal(n, 0);
  } finally { await db.close(); }
});
