/*
 * 0162: the assistant's proposals and its log.
 *
 *   node --test tests/pglite/assistant-log.test.mjs
 *
 * In-process Postgres, no network and no real database. What this shows is the
 * part that must hold whatever the server code does: a proposal can be claimed
 * once, only by the person it was made for, only inside its half hour, and
 * neither table is readable by anon or authenticated.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { freshDb } from './harness.mjs';

const PLUS = ['0162_kfc_assistant.sql'];

const propose = (db, user, extra = '') => db.sql(`
  insert into public.kfc_assistant_proposals (user_id, kind, payload, title, summary${extra ? ', created_at' : ''})
  values ('${user}', 'assign_bin', '{"sku":"KFC-1-18","address":"A-07-3"}'::jsonb, 'KFC-1-18 naar lade A-07-3', 'test'${extra})
  returning *`);

const claim = (db, id, user) => db.sql(`select * from public.kfc_claim_assistant_proposal('${id}', '${user}')`);

test('a proposal can be claimed once, by its owner, inside thirty minutes', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const owner = randomUUID();
    const other = randomUUID();

    const [row] = await propose(db, owner);
    assert.equal(row.executed_at, null);
    assert.deepEqual(row.payload, { sku: 'KFC-1-18', address: 'A-07-3' });

    // Someone else holding the id gets nothing.
    assert.equal((await claim(db, row.id, other)).length, 0);

    const claimed = await claim(db, row.id, owner);
    assert.equal(claimed.length, 1);
    assert.ok(claimed[0].executed_at, 'the claim stamps executed_at');

    // The second confirm loses: this is what stops a double tap executing twice.
    assert.equal((await claim(db, row.id, owner)).length, 0, 'a proposal executes once');
  } finally { await db.close(); }
});

test('a proposal older than thirty minutes cannot be claimed', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const owner = randomUUID();
    const [fresh] = await propose(db, owner, `, now() - interval '29 minutes'`);
    const [stale] = await propose(db, owner, `, now() - interval '31 minutes'`);
    assert.equal((await claim(db, fresh.id, owner)).length, 1);
    assert.equal((await claim(db, stale.id, owner)).length, 0, 'expired after half an hour');
  } finally { await db.close(); }
});

test('the log takes a question and its cost, never an answer', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const [row] = await db.sql(`
      insert into public.kfc_assistant_log (user_id, role, language, question, tools_used, input_tokens, output_tokens, cache_read_tokens, cost_cents, duration_ms)
      values ('${randomUUID()}', 'warehouse', 'nl', 'waar ligt KFC-1-18', array['find_article'], 1200, 180, 20000, 2, 1400)
      returning *`);
    assert.equal(row.question, 'waar ligt KFC-1-18');
    assert.deepEqual(row.tools_used, ['find_article']);
    assert.equal(row.cost_cents, 2);
    assert.equal(row.error, null);

    // There is no column that could hold the answer or a tool result.
    const columns = (await db.sql(`select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'kfc_assistant_log'`)).map((c) => c.column_name);
    for (const forbidden of ['answer', 'response', 'text', 'tool_output', 'email']) {
      assert.ok(!columns.includes(forbidden), `kfc_assistant_log must not have a ${forbidden} column`);
    }

    const [sum] = await db.sql(`select coalesce(sum(cost_cents), 0)::int as spent from public.kfc_assistant_log
      where created_at >= (now() at time zone 'Europe/Amsterdam')::date`);
    assert.equal(sum.spent, 2, 'the daily budget check sums today');
  } finally { await db.close(); }
});

test('both tables are server-only: no grant to anon or authenticated', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const grants = await db.sql(`select table_name, grantee, privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name in ('kfc_assistant_proposals', 'kfc_assistant_log')
        and grantee in ('anon', 'authenticated', 'public', 'service_role')`);
    assert.deepEqual([...new Set(grants.map((g) => g.grantee))], ['service_role']);

    // What service_role needs; the rest of its privileges come from Supabase's
    // own default privileges in schema public, as on every other kfc_* table.
    for (const [table, needed] of [
      ['kfc_assistant_proposals', ['SELECT', 'INSERT', 'UPDATE', 'DELETE']],
      ['kfc_assistant_log', ['SELECT', 'INSERT']],
    ]) {
      const held = grants.filter((g) => g.table_name === table).map((g) => g.privilege_type);
      for (const privilege of needed) assert.ok(held.includes(privilege), `${table} needs ${privilege}`);
    }

    const [rls] = await db.sql(`select bool_and(relrowsecurity) as on from pg_class
      where relname in ('kfc_assistant_proposals', 'kfc_assistant_log')`);
    assert.equal(rls.on, true, 'row level security is enabled on both');

    const fn = await db.sql(`select grantee from information_schema.role_routine_grants
      where routine_schema = 'public' and routine_name = 'kfc_claim_assistant_proposal'
        and grantee in ('anon', 'authenticated', 'public', 'service_role')`);
    assert.deepEqual([...new Set(fn.map((g) => g.grantee))], ['service_role']);
  } finally { await db.close(); }
});
