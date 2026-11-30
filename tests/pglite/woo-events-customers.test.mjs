// WooCommerce event inbox and webshop customers (0149).
// Runs on the PGlite harness (migrations through 0135 + 0149). All names and addresses are fictional.
//   node --test tests/pglite/woo-events-customers.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb } from './harness.mjs';

const MIGRATION = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'migrations', '0149_kfc_woo_events_customers.sql');
const SHOP = 'keyforcars.nl';
const setup = () => freshDb({ plus: ['0149_kfc_woo_events_customers.sql'] });
const one = async (db, text, params) => (await db.sql(text, params))[0];

const receive = (db, { topic = 'order.updated', hash = 'h1', id = 501, payload = { id: 501 } } = {}) =>
  db.rpc('kfc_woo_event_receive', {
    p_shop: SHOP, p_topic: topic, p_resource_id: id, p_webhook_id: '7', p_delivery_id: 'd-1', p_body_hash: hash, p_payload: payload,
  }).then((rows) => rows[0]);

let wooId = 1000;
/** One shop order as kfcWoo.upsertOrder stores it. */
async function order(db, { billing = {}, customerId = 0, created = '2026-11-01T10:00:00Z', status = 'processing', total = 5000, shop = SHOP, ship = {} } = {}) {
  wooId += 1;
  const raw = { id: wooId, customer_id: customerId, billing };
  const row = await one(db, `
    insert into public.kfc_shop_orders
      (shop, woo_order_id, number, status, created_at, modified_at, total_incl_cents, raw, ship_name, ship_email, ship_phone, country)
    values ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9, $10, $11) returning id`,
  [shop, wooId, String(wooId), status, created, total, raw, ship.name ?? null, ship.email ?? null, ship.phone ?? null, ship.country ?? null]);
  return row.id;
}
const link = async (db, id) => (await db.rpc('kfc_link_order_customer', { p_order: id }))[0].kfc_link_order_customer;
const customer = (db, id) => one(db, `select * from public.kfc_shop_customers where id = $1`, [id]);

// ---------------------------------------------------------------------------------------------- inbox
test('the same body twice is one event; another topic is another event', async () => {
  const db = await setup();
  try {
    const first = await receive(db);
    assert.equal(first.fresh, true);
    const again = await receive(db);
    assert.deepEqual({ id: again.event_id, fresh: again.fresh }, { id: first.event_id, fresh: false });
    const other = await receive(db, { topic: 'order.created' });
    assert.equal(other.fresh, true);
    assert.notEqual(other.event_id, first.event_id);
    assert.equal((await one(db, `select count(*)::int n from public.kfc_woo_events`)).n, 2);
  } finally { await db.close(); }
});

test('a new event belongs to its receiver; the retry worker takes it only after the claim ran out', async () => {
  const db = await setup();
  try {
    const { event_id } = await receive(db);
    assert.equal((await db.rpc('kfc_woo_event_claim', { p_limit: 10 })).length, 0);
    // the receiver died: its two-minute claim has passed
    await db.sql(`update public.kfc_woo_events set claimed_until = now() - interval '1 second' where id = $1`, [event_id]);
    const claimed = await db.rpc('kfc_woo_event_claim', { p_limit: 10 });
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].attempts, 2);
    assert.equal((await db.rpc('kfc_woo_event_claim', { p_limit: 10 })).length, 0);
  } finally { await db.close(); }
});

test('a failed event backs off, is retried when due, and stops after 8 attempts', async () => {
  const db = await setup();
  try {
    const { event_id } = await receive(db);
    await db.rpc('kfc_woo_event_settle', { p_id: event_id, p_status: 'failed', p_error: 'database unavailable' });
    let row = await one(db, `select status, error, claimed_until, next_attempt_at > now() as later from public.kfc_woo_events where id = $1`, [event_id]);
    assert.deepEqual(row, { status: 'failed', error: 'database unavailable', claimed_until: null, later: true });
    assert.equal((await db.rpc('kfc_woo_event_claim')).length, 0);

    await db.sql(`update public.kfc_woo_events set next_attempt_at = now() - interval '1 second' where id = $1`, [event_id]);
    assert.equal((await db.rpc('kfc_woo_event_claim')).length, 1);
    await db.rpc('kfc_woo_event_settle', { p_id: event_id, p_status: 'done', p_result: 'order updated' });
    row = await one(db, `select status, result, error, processed_at is not null as processed from public.kfc_woo_events where id = $1`, [event_id]);
    assert.deepEqual(row, { status: 'done', result: 'order updated', error: null, processed: true });

    const dead = await receive(db, { hash: 'h-dead' });
    await db.sql(`update public.kfc_woo_events set status = 'failed', attempts = 8, claimed_until = null, next_attempt_at = now() - interval '1 hour' where id = $1`, [dead.event_id]);
    assert.equal((await db.rpc('kfc_woo_event_claim')).length, 0);

    await assert.rejects(db.rpc('kfc_woo_event_settle', { p_id: event_id, p_status: 'pending' }), /KFC_WOO_EVENT_STATUS/);
  } finally { await db.close(); }
});

test('purge removes handled events after p_days and failed ones after three times that', async () => {
  const db = await setup();
  try {
    const ids = {};
    for (const key of ['done_old', 'done_new', 'failed_old', 'failed_very_old']) ids[key] = (await receive(db, { hash: key })).event_id;
    await db.sql(`update public.kfc_woo_events set status = 'done', received_at = now() - interval '31 days' where id = $1`, [ids.done_old]);
    await db.sql(`update public.kfc_woo_events set status = 'done' where id = $1`, [ids.done_new]);
    await db.sql(`update public.kfc_woo_events set status = 'failed', received_at = now() - interval '31 days' where id = $1`, [ids.failed_old]);
    await db.sql(`update public.kfc_woo_events set status = 'failed', received_at = now() - interval '91 days' where id = $1`, [ids.failed_very_old]);
    assert.equal((await db.rpc('kfc_woo_events_purge', { p_days: 30 }))[0].kfc_woo_events_purge, 2);
    const left = (await db.sql(`select id from public.kfc_woo_events order by id`)).map((r) => Number(r.id));
    assert.deepEqual(left, [Number(ids.done_new), Number(ids.failed_old)]);
  } finally { await db.close(); }
});

// ---------------------------------------------------------------------------------------------- match key
test('match key: e-mail first, else the phone number with its country code', async () => {
  const db = await setup();
  try {
    const table = [
      [' Test.Koper@Example.TEST ', '0612345678', 'NL', 'e:test.koper@example.test'],
      ['', '06 1234 5678', 'NL', 'p:31612345678'],
      [null, '+31 6 12345678', 'NL', 'p:31612345678'],
      [null, '0031612345678', null, 'p:31612345678'],
      [null, '+31 (0)6 12345678', 'NL', 'p:31612345678'],
      [null, '0470 12 34 56', 'BE', 'p:32470123456'],
      [null, '0171 2345678', 'DE', 'p:491712345678'],
      ['geen-apenstaartje', '0612345678', 'NL', 'p:31612345678'],
      [null, '12345', 'NL', null],
      [null, null, null, null],
      ['', '', '', null],
    ];
    for (const [email, phone, country, expected] of table) {
      const row = await one(db, `select public.kfc_shop_customer_key($1, $2, $3) as k`, [email, phone, country]);
      assert.equal(row.k, expected, `${email} / ${phone} / ${country}`);
    }
  } finally { await db.close(); }
});

// ---------------------------------------------------------------------------------------------- customers from orders
test('two orders with the same e-mail are one customer; the newest order sets the details', async () => {
  const db = await setup();
  try {
    const oldOrder = await order(db, {
      created: '2026-10-01T09:00:00Z',
      billing: { email: 'Test.Koper@example.test', phone: '0612345678', first_name: 'Test', last_name: 'Koper', address_1: 'Teststraat 1', postcode: '1000 AA', city: 'Teststad', country: 'NL' },
    });
    const newOrder = await order(db, {
      created: '2026-11-20T09:00:00Z',
      billing: { email: 'test.koper@EXAMPLE.test', phone: '0687654321', first_name: 'Test', last_name: 'Koper-Nieuw', address_1: 'Nieuwe Testlaan 9', address_2: 'bus 2', postcode: '2000 BB', city: 'Testdorp', country: 'NL' },
    });
    // the newest order arrives first, the older one afterwards (a backfill, or a late webhook)
    const idNew = await link(db, newOrder);
    const idOld = await link(db, oldOrder);
    assert.equal(idNew, idOld);
    const c = await customer(db, idNew);
    assert.equal(c.match_key, 'e:test.koper@example.test');
    assert.equal(c.email, 'test.koper@example.test');
    assert.equal(c.name, 'Test Koper-Nieuw');
    assert.equal(c.phone, '0687654321');
    assert.equal(c.street, 'Nieuwe Testlaan 9 bus 2');
    assert.equal(c.city, 'Testdorp');
    assert.equal(new Date(c.first_seen_at).toISOString(), '2026-10-01T09:00:00.000Z');
    assert.equal(new Date(c.last_seen_at).toISOString(), '2026-11-20T09:00:00.000Z');
    const linked = await db.sql(`select count(*)::int n from public.kfc_shop_orders where shop_customer_id = $1`, [idNew]);
    assert.equal(linked[0].n, 2);
    // linking again changes nothing
    assert.equal(await link(db, newOrder), idNew);
    assert.equal((await one(db, `select count(*)::int n from public.kfc_shop_customers`)).n, 1);
  } finally { await db.close(); }
});

test('an older order only fills what is still empty', async () => {
  const db = await setup();
  try {
    const newOrder = await order(db, { created: '2026-11-20T09:00:00Z', billing: { email: 'leeg@example.test', first_name: 'Test', last_name: 'Zonder-Adres' } });
    const oldOrder = await order(db, { created: '2026-09-01T09:00:00Z', billing: { email: 'leeg@example.test', first_name: 'Oude', last_name: 'Naam', city: 'Teststad', phone: '0611111111' } });
    const id = await link(db, newOrder);
    await link(db, oldOrder);
    const c = await customer(db, id);
    assert.equal(c.name, 'Test Zonder-Adres');
    assert.equal(c.city, 'Teststad');
    assert.equal(c.phone, '0611111111');
  } finally { await db.close(); }
});

test('without an e-mail the phone number identifies the customer; with neither there is no customer', async () => {
  const db = await setup();
  try {
    const a = await order(db, { billing: { phone: '06 1234 5678', first_name: 'Test', last_name: 'Beller', country: 'NL' } });
    const b = await order(db, { billing: { phone: '+31612345678', first_name: 'Test', last_name: 'Beller' } });
    const viaRecipient = await order(db, { ship: { name: 'Test Ontvanger', email: 'ontvanger@example.test' } });
    const nobody = await order(db, { billing: { first_name: 'Test', last_name: 'Anoniem' } });
    assert.equal(await link(db, a), await link(db, b));
    const recipient = await customer(db, await link(db, viaRecipient));
    assert.deepEqual([recipient.match_key, recipient.name], ['e:ontvanger@example.test', 'Test Ontvanger']);
    assert.equal(await link(db, nobody), null);
    assert.equal((await one(db, `select shop_customer_id from public.kfc_shop_orders where id = $1`, [nobody])).shop_customer_id, null);
    assert.equal(await link(db, '00000000-0000-4000-8000-000000000000'), null);
  } finally { await db.close(); }
});

test('a registered shop account is remembered, and a customer webhook updates the same customer', async () => {
  const db = await setup();
  try {
    const id = await link(db, await order(db, { customerId: 42, created: '2026-10-01T09:00:00Z', billing: { email: 'account@example.test', first_name: 'Test', last_name: 'Account', city: 'Teststad' } }));
    const account = await one(db, `select customer_id from public.kfc_shop_customer_accounts where shop = $1 and woo_customer_id = 42`, [SHOP]);
    assert.equal(account.customer_id, id);
    // a guest order (customer_id 0) adds no account row
    await link(db, await order(db, { billing: { email: 'gast@example.test' } }));
    assert.equal((await one(db, `select count(*)::int n from public.kfc_shop_customer_accounts`)).n, 1);

    const payload = {
      id: 42, email: 'account@example.test', first_name: 'Test', last_name: 'Account-Gewijzigd', date_modified_gmt: '2026-11-25T12:00:00',
      billing: { phone: '0622222222', address_1: 'Accountweg 5', postcode: '3000 CC', city: 'Testhaven', country: 'NL' },
    };
    const [{ kfc_upsert_woo_customer: same }] = await db.rpc('kfc_upsert_woo_customer', { p_shop: SHOP, p_customer: payload });
    assert.equal(same, id);
    const c = await customer(db, id);
    assert.deepEqual([c.name, c.city, c.phone], ['Test Account-Gewijzigd', 'Testhaven', '0622222222']);
    assert.equal(new Date(c.last_seen_at).toISOString(), '2026-11-25T12:00:00.000Z');

    // a brand-new account that has not ordered yet
    const [{ kfc_upsert_woo_customer: fresh }] = await db.rpc('kfc_upsert_woo_customer', {
      p_shop: SHOP, p_customer: { id: 43, email: 'nieuw@example.test', first_name: 'Test', last_name: 'Nieuw', date_created_gmt: '2026-11-26T08:00:00' },
    });
    assert.notEqual(fresh, id);
    assert.equal((await customer(db, fresh)).name, 'Test Nieuw');
    // payloads that are not a customer do nothing
    for (const bad of [{ id: 44 }, { email: 'geen-id@example.test' }, { id: 0, email: 'nul@example.test' }, {}]) {
      const [{ kfc_upsert_woo_customer: none }] = await db.rpc('kfc_upsert_woo_customer', { p_shop: SHOP, p_customer: bad });
      assert.equal(none, null);
    }
  } finally { await db.close(); }
});

test('the backfill links every order that can be linked, in batches, and is safe to repeat', async () => {
  const db = await setup();
  try {
    for (let i = 0; i < 5; i += 1) await order(db, { created: `2026-11-0${i + 1}T10:00:00Z`, billing: { email: i < 3 ? 'vaak@example.test' : `eenmalig${i}@example.test` } });
    await order(db, { billing: { first_name: 'Test', last_name: 'Anoniem' } });
    const run = async (limit) => (await db.rpc('kfc_backfill_shop_customers', { p_limit: limit }))[0].kfc_backfill_shop_customers;
    assert.equal(await run(2), 2);
    assert.equal(await run(100), 3);
    assert.equal(await run(100), 0);
    assert.equal((await one(db, `select count(*)::int n from public.kfc_shop_customers`)).n, 3);
    assert.equal((await one(db, `select count(*)::int n from public.kfc_shop_orders where shop_customer_id is null`)).n, 1);
  } finally { await db.close(); }
});

test('overview: paid orders count, refunds are subtracted, unpaid and cancelled orders are not a purchase', async () => {
  const db = await setup();
  try {
    const billing = { email: 'overzicht@example.test', first_name: 'Test', last_name: 'Overzicht' };
    const paid = await order(db, { billing, total: 5000, status: 'completed', created: '2026-10-01T09:00:00Z' });
    const partlyRefunded = await order(db, { billing, total: 3000, status: 'processing', created: '2026-10-15T09:00:00Z', shop: 'klapsleutels.nl' });
    const cancelled = await order(db, { billing, total: 9900, status: 'cancelled', created: '2026-11-01T09:00:00Z' });
    const unpaid = await order(db, { billing, total: 7700, status: 'pending', created: '2026-11-05T09:00:00Z' });
    let id;
    for (const o of [paid, partlyRefunded, cancelled, unpaid]) id = await link(db, o);
    await db.sql(`insert into public.kfc_shop_order_refunds (order_id, woo_refund_id, amount_cents) values ($1, 1, 1000)`, [partlyRefunded]);
    await db.sql(`insert into public.kfc_shop_order_refunds (order_id, woo_refund_id, amount_cents) values ($1, 2, 9900)`, [cancelled]);

    const row = await one(db, `select orders, spent_incl_cents::int as spent, shops, first_order_at, last_order_at from public.kfc_shop_customer_overview where id = $1`, [id]);
    assert.equal(row.orders, 2);
    assert.equal(row.spent, 7000);
    assert.deepEqual(row.shops, ['keyforcars.nl', 'klapsleutels.nl']);
    assert.equal(new Date(row.first_order_at).toISOString(), '2026-10-01T09:00:00.000Z');
    assert.equal(new Date(row.last_order_at).toISOString(), '2026-11-05T09:00:00.000Z');

    const [{ kfc_upsert_woo_customer: lonely }] = await db.rpc('kfc_upsert_woo_customer', { p_shop: SHOP, p_customer: { id: 9, email: 'geen-order@example.test' } });
    const empty = await one(db, `select orders, spent_incl_cents::int as spent, shops, last_order_at from public.kfc_shop_customer_overview where id = $1`, [lonely]);
    assert.deepEqual(empty, { orders: 0, spent: 0, shops: [], last_order_at: null });
  } finally { await db.close(); }
});

// ---------------------------------------------------------------------------------------------- site forms
test('a site form is one inbox event, and the lead and note rows kfcShopForms writes are accepted', async () => {
  const db = await setup();
  try {
    const payload = { fields: { 'text-572': 'Test Persoon', 'email-352': 'test.persoon@example.test', 'textarea-213': 'Heeft u deze sleutel op voorraad?' }, map: {} };
    const first = await receive(db, { topic: 'form.submitted', hash: 'form-1', id: null, payload });
    const resend = await receive(db, { topic: 'form.submitted', hash: 'form-1', id: null, payload });
    assert.deepEqual([first.fresh, resend.fresh, resend.event_id], [true, false, first.event_id]);

    // A contact form has no phone number: the lead must be storable with an e-mail address only.
    const lead = await one(db, `
      insert into public.leads (name, email, phone, phone_e164, service, location, source)
      values ('Test Persoon', 'test.persoon@example.test', null, null, 'Vraag over klapsleutel', 'Test Garage BV', 'form:keyforcars.nl')
      returning id, status, source`);
    assert.deepEqual([lead.status, lead.source], ['new', 'form:keyforcars.nl']);
    const note = await one(db, `
      insert into public.lead_notes (lead_id, body, author_email) values ($1, 'Heeft u deze sleutel op voorraad?', 'form:keyforcars.nl') returning id`, [lead.id]);
    assert.ok(note.id);
    // a repeat from the same phone number is flagged with a status the table accepts
    const dupe = await one(db, `insert into public.leads (name, phone, phone_e164, service, source, status) values ('Test Beller', '0612345678', '+31612345678', 'Contactformulier', 'form:keyforcars.nl', 'duplicate') returning status`);
    assert.equal(dupe.status, 'duplicate');
  } finally { await db.close(); }
});

// ---------------------------------------------------------------------------------------------- migration
test('the migration can run twice and keeps the data; it applies after every later migration too', async () => {
  const db = await setup();
  try {
    const id = await link(db, await order(db, { billing: { email: 'blijft@example.test', first_name: 'Test', last_name: 'Blijft' } }));
    await receive(db);
    await db.pg.exec(`reset role; ${readFileSync(MIGRATION, 'utf8')}; set role service_role;`);
    assert.equal((await customer(db, id)).name, 'Test Blijft');
    assert.equal((await one(db, `select count(*)::int n from public.kfc_woo_events`)).n, 1);
    assert.equal((await one(db, `select shop_customer_id from public.kfc_shop_orders where shop_customer_id is not null`)).shop_customer_id, id);
  } finally { await db.close(); }
  // every migration after the base (0136 ... 0149), in order
  const all = await freshDb({ all: true });
  try {
    assert.equal((await one(all, `select to_regclass('public.kfc_shop_customers') is not null as ok`)).ok, true);
  } finally { await all.close(); }
});

// ---------------------------------------------------------------------------------------------- access
test('the public and signed-in keys cannot read or call any of it', async () => {
  const db = await setup();
  try {
    await link(db, await order(db, { billing: { email: 'prive@example.test' } }));
    const denied = (e) => e instanceof Error && /permission denied/i.test(e.message);
    for (const role of ['anon', 'authenticated']) {
      await db.pg.exec(`set role ${role}`);
      try {
        for (const relation of ['kfc_woo_events', 'kfc_shop_customers', 'kfc_shop_customer_accounts', 'kfc_shop_customer_overview']) {
          await assert.rejects(db.sql(`select 1 from public.${relation} limit 1`), denied, `${role} reads ${relation}`);
        }
        await assert.rejects(db.sql(`select public.kfc_backfill_shop_customers(1)`), denied, `${role} calls the backfill`);
        await assert.rejects(db.sql(`select public.kfc_woo_event_claim(1)`), denied, `${role} claims events`);
        await assert.rejects(db.sql(`select public.kfc_upsert_woo_customer('x', '{"id":1,"email":"a@example.test"}'::jsonb)`), denied, `${role} writes a customer`);
      } finally {
        await db.pg.exec(`set role service_role`);
      }
    }
  } finally { await db.close(); }
});
