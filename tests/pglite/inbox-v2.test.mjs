/**
 * 0180: Gesprekken v2. inbox_queue() returns one light row per thread with the last message, the open
 * draft and since when the customer waits; inbox_contact_state and inbox_notes are office-only.
 * Run: node --test tests/pglite/inbox-v2.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './harness.mjs';

const MIGRATION = ['0180_inbox_v2.sql', '0181_inbox_queue_waiting.sql'];
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

async function thread(db, over = {}) {
  const row = { channel: 'whatsapp', phone: '+31611111111', email: null, name: 'Sanne', status: 'open', last_message_at: at(1), ...over };
  const [t] = await db.sql(
    `insert into public.inbox_threads (channel, phone, email, name, status, last_message_at) values ($1, $2, $3, $4, $5, $6) returning id`,
    [row.channel, row.phone, row.email, row.name, row.status, row.last_message_at]);
  return t.id;
}
const message = (db, threadId, direction, status, minutesAgo, body = 'tekst', author = direction === 'in' ? 'customer' : 'kantoor@example.nl') =>
  db.sql(`insert into public.inbox_messages (thread_id, direction, author, body, status, created_at) values ($1, $2, $3, $4, $5, $6)`,
    [threadId, direction, author, body, status, at(minutesAgo)]);

/** Run `fn` as a signed-in CRM user with this role, then return to the service role. */
async function as(db, role, fn) {
  const claims = JSON.stringify({ role: 'authenticated', sub: '11111111-1111-4111-8111-111111111111', app_metadata: { role } });
  await db.pg.exec(`set role authenticated; select set_config('request.jwt.claims', '${claims}', false);`);
  try {
    return await fn();
  } finally {
    await db.pg.exec(`reset role; set role service_role; select set_config('request.jwt.claims', '{"role":"service_role"}', false);`);
  }
}

test('inbox_queue: last message, draft and waiting-since per thread', async () => {
  const db = await freshDb({ plus: MIGRATION });
  try {
    /* Waiting: two customer messages after our last reply; the clock starts at the first of them. */
    const waiting = await thread(db, { last_message_at: at(5) });
    await message(db, waiting, 'in', 'received', 90, 'eerste vraag');
    await message(db, waiting, 'out', 'sent', 60, 'ons antwoord');
    await message(db, waiting, 'in', 'received', 30, 'nog een vraag');
    await message(db, waiting, 'in', 'received', 5, 'hallo?');
    await message(db, waiting, 'out', 'draft', 4, 'concept van de assistent', 'ai');

    /* Answered: our reply is the last thing said. */
    const answered = await thread(db, { phone: '+31622222222', last_message_at: at(10) });
    await message(db, answered, 'in', 'received', 20);
    await message(db, answered, 'out', 'delivered', 10, 'antwoord');

    /* A send that failed is not an answer: the customer is still waiting since their message. */
    const failed = await thread(db, { phone: '+31633333333', last_message_at: at(15) });
    await message(db, failed, 'in', 'received', 40, 'bent u er?');
    await message(db, failed, 'out', 'failed', 15, 'niet aangekomen');

    /* Never answered at all. */
    const fresh = await thread(db, { channel: 'form', phone: null, email: 'a@example.nl', last_message_at: at(2) });
    await message(db, fresh, 'in', 'received', 2, 'formulier');

    const rows = await db.rpc('inbox_queue', { p_limit: 50 });
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map((r) => r.id), [fresh, waiting, answered, failed], 'newest thread first');

    assert.equal(by[waiting].last_body, 'hallo?', 'the draft is not the last message');
    assert.equal(by[waiting].last_direction, 'in');
    assert.equal(by[waiting].draft_body, 'concept van de assistent');
    assert.ok(Math.abs(new Date(by[waiting].waiting_since) - new Date(at(30))) < 2000, 'waits since the first message after our reply');

    assert.equal(by[answered].waiting_since, null);
    assert.equal(by[answered].last_direction, 'out');
    assert.equal(by[answered].draft_body, null);

    assert.ok(Math.abs(new Date(by[failed].waiting_since) - new Date(at(40))) < 2000, 'a failed send does not stop the clock');
    assert.equal(by[failed].last_status, 'failed');

    assert.ok(by[fresh].waiting_since);
    assert.equal(by[fresh].channel, 'form');

    /* 0181: when our last reply went out; a failed send is none. */
    assert.ok(Math.abs(new Date(by[waiting].answered_at) - new Date(at(60))) < 2000);
    assert.equal(by[failed].answered_at, null);
    assert.ok(by[answered].answered_at);

    /* 0181: the limit cuts the newest threads, but a customer who is still waiting is never cut. */
    await db.sql(`update public.inbox_threads set last_inbound_at = $2 where id = $1`, [waiting, at(5)]);
    await db.sql(`update public.inbox_threads set last_inbound_at = $2, last_outbound_at = $3 where id = $1`, [answered, at(20), at(10)]);
    await db.sql(`update public.inbox_threads set last_inbound_at = $2, last_outbound_at = $3 where id = $1`, [failed, at(40), at(15)]);
    await db.sql(`update public.inbox_threads set last_inbound_at = $2 where id = $1`, [fresh, at(2)]);
    const cut = await db.rpc('inbox_queue', { p_limit: 1 });
    assert.deepEqual(cut.map((r) => r.id).sort(), [fresh, waiting].sort(), 'newest thread plus the open threads the customer wrote on last');
  } finally {
    await db.close();
  }
});

test('office only: kantoor reads and writes, a monteur sees nothing and cannot write', async () => {
  const db = await freshDb({ plus: MIGRATION });
  try {
    const id = await thread(db);
    await message(db, id, 'in', 'received', 3);

    await as(db, 'kantoor', async () => {
      assert.equal((await db.rpc('inbox_queue', { p_limit: 10 })).length, 1);
      await db.sql(`insert into public.inbox_contact_state (contact_key, snoozed_until, snoozed_at) values ('p:+31611111111', now() + interval '1 hour', now())`);
      await db.sql(`insert into public.inbox_notes (contact_key, body, author_email) values ('p:+31611111111', 'Belt morgen terug', 'kantoor@example.nl')`);
      assert.equal((await db.sql(`select * from public.inbox_contact_state`)).length, 1);
      assert.equal((await db.sql(`select * from public.inbox_notes`)).length, 1);
    });

    await as(db, 'monteur', async () => {
      assert.equal((await db.rpc('inbox_queue', { p_limit: 10 })).length, 0, 'the queue follows the caller’s row security');
      assert.equal((await db.sql(`select * from public.inbox_contact_state`)).length, 0);
      assert.equal((await db.sql(`select * from public.inbox_notes`)).length, 0);
      await assert.rejects(db.sql(`insert into public.inbox_notes (contact_key, body) values ('p:+31611111111', 'x')`), /row-level security/);
      await assert.rejects(db.sql(`insert into public.inbox_contact_state (contact_key) values ('p:+31699999999')`), /row-level security/);
    });
  } finally {
    await db.close();
  }
});

test('constraints: a contact key has a known shape, a note has a body', async () => {
  const db = await freshDb({ plus: MIGRATION });
  try {
    await assert.rejects(db.sql(`insert into public.inbox_contact_state (contact_key) values ('+31611111111')`), /check/);
    await assert.rejects(db.sql(`insert into public.inbox_notes (contact_key, body) values ('p:+31611111111', '   ')`), /check/);
    await db.sql(`insert into public.inbox_contact_state (contact_key) values ('e:a@example.nl'), ('t:6f1c1a52-0000-4000-8000-000000000000'), ('c:6f1c1a52-0000-4000-8000-000000000001')`);
    /* Applying the migration twice is harmless. */
    const { readFileSync } = await import('node:fs');
    await db.pg.exec(`reset role;` + readFileSync(new URL('../../supabase/migrations/0180_inbox_v2.sql', import.meta.url), 'utf8').replace(/create or replace function public\.inbox_queue[\s\S]*$/, ''));
    await db.pg.exec(readFileSync(new URL('../../supabase/migrations/0181_inbox_queue_waiting.sql', import.meta.url), 'utf8'));
    assert.equal((await db.sql(`select count(*)::int as n from public.inbox_contact_state`))[0].n, 3);
  } finally {
    await db.close();
  }
});
