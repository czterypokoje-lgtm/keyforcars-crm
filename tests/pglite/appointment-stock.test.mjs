// Agenda parts (0165): a booked appointment holds stock, a cancelled one gives it back,
// and "afgerond" books it out as a werkplaats sale at the agreed price and the average cost.
//   node --test tests/pglite/appointment-stock.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { freshDb, seedBasics } from './harness.mjs';

async function setup() {
  const db = await freshDb({ all: true });
  const seed = await seedBasics(db);
  const [A] = seed.articles;
  const [L1] = seed.locations;
  await db.rpc('kfc_book_move', { p_article: A.code, p_location: L1.id, p_delta: 3, p_reason: 'received', p_key: 'in-1', p_unit_cost_cents: 800 });
  const [service] = await db.sql(`select id from public.kfc_workshop_service order by sort limit 1`);
  const [calendar] = await db.sql(`select id from public.kfc_workshop_calendar limit 1`);
  let n = 0;
  const appointment = async () => {
    n += 1;
    const start = new Date(Date.now() + n * 7 * 86_400_000);
    const [row] = await db.sql(
      `insert into public.kfc_workshop_appointment (reference, calendar_id, service_id, starts_at, ends_at, source, customer_name, customer_phone, kenteken)
       values ($1, $2, $3, $4, $5, 'crm', 'Test Klant', '+31600000000', 'AB123C') returning id`,
      [`TEST-${n}`, calendar.id, service.id, start.toISOString(), new Date(start.getTime() + 3_600_000).toISOString()]);
    return row.id;
  };
  const position = async () => (await db.sql(`select reserved::int, available::int, physical::int from public.kfc_stock_position where article_code = $1`, [A.code]))[0];
  return { db, A, L1, appointment, position };
}

test('booking holds stock, cancelling gives it back', async () => {
  const { db, A, appointment, position } = await setup();
  try {
    const appt = await appointment();
    const id = randomUUID();
    await db.rpc('kfc_reserve_appointment_stock', { p_id: id, p_appointment: appt, p_article: A.code, p_quantity: 2, p_unit_price_cents: 6050 });
    await db.rpc('kfc_reserve_appointment_stock', { p_id: id, p_appointment: appt, p_article: A.code, p_quantity: 2, p_unit_price_cents: 6050 });
    assert.deepEqual(await position(), { reserved: 2, available: 1, physical: 3 }, 'a retry reserves once');
    await assert.rejects(db.rpc('kfc_reserve_appointment_stock', { p_id: randomUUID(), p_appointment: appt, p_article: A.code, p_quantity: 2 }), /KFC_INSUFFICIENT/);
    await db.sql(`update public.kfc_workshop_appointment set status = 'geannuleerd' where id = $1`, [appt]);
    assert.deepEqual(await position(), { reserved: 0, available: 3, physical: 3 });
    await assert.rejects(db.rpc('kfc_reserve_appointment_stock', { p_id: randomUUID(), p_appointment: appt, p_article: A.code, p_quantity: 1 }), /KFC_JOB_CLOSED/);
  } finally { await db.close(); }
});

test('reserved stock cannot be sold to the webshop or skipped by a plain status update', async () => {
  const { db, A, L1, appointment } = await setup();
  try {
    const appt = await appointment();
    await db.rpc('kfc_reserve_appointment_stock', { p_id: randomUUID(), p_appointment: appt, p_article: A.code, p_quantity: 3 });
    await assert.rejects(db.rpc('kfc_book_move', { p_article: A.code, p_location: L1.id, p_delta: -1, p_reason: 'sale', p_key: 'shop-1' }), /KFC_STOCK_RESERVED_FOR_JOB/);
    await assert.rejects(db.sql(`update public.kfc_workshop_appointment set status = 'afgerond' where id = $1`, [appt]), /KFC_APPOINTMENT_STOCK_OPEN/);
  } finally { await db.close(); }
});

test('afgerond books a werkplaats sale: stock down, agreed price ex VAT, average cost', async () => {
  const { db, A, appointment, position } = await setup();
  try {
    const appt = await appointment();
    const keep = randomUUID();
    const drop = randomUUID();
    await db.rpc('kfc_reserve_appointment_stock', { p_id: keep, p_appointment: appt, p_article: A.code, p_quantity: 2, p_unit_price_cents: 6050 });
    await db.rpc('kfc_reserve_appointment_stock', { p_id: drop, p_appointment: appt, p_article: A.code, p_quantity: 1 });
    await db.rpc('kfc_release_appointment_stock', { p_id: drop, p_appointment: appt });
    const [{ kfc_complete_appointment: first }] = await db.rpc('kfc_complete_appointment', { p_appointment: appt, p_user: null });
    const [{ kfc_complete_appointment: again }] = await db.rpc('kfc_complete_appointment', { p_appointment: appt, p_user: null });
    assert.equal(first, 'completed');
    assert.equal(again, 'already');
    assert.deepEqual(await position(), { reserved: 0, available: 1, physical: 1 });
    const lines = await db.sql(`select channel, document, quantity::int, revenue_cents::int, cost_cents::int, revenue_estimated, cost_estimated
      from public.kfc_sales_lines where article_code = $1`, [A.code]);
    assert.deepEqual(lines, [{ channel: 'werkplaats', document: 'TEST-1', quantity: 2, revenue_cents: 10000, cost_cents: 1600, revenue_estimated: false, cost_estimated: false }]);
    const [{ state }] = await db.sql(`select state from public.kfc_job_stock where id = $1`, [drop]);
    assert.equal(state, 'released');
  } finally { await db.close(); }
});

test('a line belongs to a job or an appointment, never both or neither', async () => {
  const { db, A } = await setup();
  try {
    await assert.rejects(db.sql(`insert into public.kfc_job_stock (id, article_code, quantity) values ($1, $2, 1)`, [randomUUID(), A.code]), /kfc_job_stock_one_owner/);
  } finally { await db.close(); }
});
