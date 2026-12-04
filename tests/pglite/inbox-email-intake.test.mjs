/**
 * 0152: the received-mail event log. A mail is recorded once per (provider, id), claimed by one worker at a
 * time, retried with backoff (or as long as Resend asked) until it is older than p_max_age, only then declared
 * dead (never dropped), and can be requeued by event id or Resend id. Only the service role may drive it; the
 * office reads it through RLS. Run: node --test tests/pglite/inbox-email-intake.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './harness.mjs';

const M = '0152_inbox_email_intake.sql';
const setup = () => freshDb({ plus: [M] });

const add = async (db, emailId, extra = {}) =>
  (await db.sql(
    `insert into public.inbox_email_events (provider, email_id, source, envelope) values ($1, $2, $3, $4)
     on conflict (provider, email_id) do nothing returning id`,
    [extra.provider ?? 'resend', emailId, extra.source ?? 'webhook', extra.envelope ?? { from: 'klant@example.com', subject: 'Test' }]
  ))[0]?.id ?? null;

const row = async (db, id) => (await db.sql('select * from public.inbox_email_events where id = $1', [id]))[0];
const claim = (db, args = {}) =>
  db.rpc('inbox_email_claim', { p_limit: 5, p_lease_seconds: 600, p_max_age: '25 days', p_id: null, ...args });
const finish = async (db, args) =>
  (await db.rpc('inbox_email_finish', {
    p_error: null, p_reason: null, p_thread: null, p_message: null, p_attempt: null, p_retry_after_seconds: null, p_max_age: '25 days', ...args,
  }))[0].inbox_email_finish;
const due = (db, id) => db.sql(`update public.inbox_email_events set next_attempt_at = now() - interval '1 second' where id = $1`, [id]);

test('0152 applies twice without error (idempotent), schedules the tick, keeps the bucket private', async () => {
  const db = await freshDb({ plus: [M, M] });
  try {
    const jobs = await db.sql(`select schedule from cron.job where jobname = 'inbox-email-every-10-min'`);
    assert.ok(jobs.length >= 1);
    assert.equal(jobs[0].schedule, '*/10 * * * *');
    const [bucket] = await db.sql(`select public from storage.buckets where id = 'inbox-mail'`);
    assert.equal(bucket.public, false);
    await db.sql(`insert into public.inbox_email_monitor (key, last_run_at) values ('cron:pg_cron', now())`);
  } finally {
    await db.close();
  }
});

test('one row per (provider, id): a retried webhook and the reconcile job meet on it; another source does not collide', async () => {
  const db = await setup();
  try {
    assert.ok(await add(db, 'aaaaaaaa-0000-0000-0000-000000000001'));
    assert.equal(await add(db, 'aaaaaaaa-0000-0000-0000-000000000001', { source: 'reconcile' }), null);
    assert.ok(await add(db, 'aaaaaaaa-0000-0000-0000-000000000001', { provider: 'imap' }));
    const [{ n }] = await db.sql(`select count(*)::int n from public.inbox_email_events`);
    assert.equal(n, 2);
  } finally {
    await db.close();
  }
});

test('claim leases a mail to one worker for longer than a run; a second claim gets nothing', async () => {
  const db = await setup();
  try {
    const id = await add(db, 'aaaaaaaa-0000-0000-0000-000000000002');
    const claimed = await claim(db);
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].id, id);
    assert.equal(claimed[0].status, 'processing');
    assert.equal(claimed[0].attempts, 1);
    const leaseMs = new Date(claimed[0].locked_until).getTime() - Date.now();
    assert.ok(leaseMs > 300_000, `lease outlasts the 300 s cron, got ${leaseMs} ms`);
    assert.equal((await claim(db)).length, 0);
    const other = await add(db, 'aaaaaaaa-0000-0000-0000-000000000003');
    assert.deepEqual((await claim(db, { p_id: other })).map((r) => r.id), [other]);
  } finally {
    await db.close();
  }
});

test('failed backs off, or waits as long as Resend asked; done ends it; a late finish changes nothing', async () => {
  const db = await setup();
  try {
    const id = await add(db, 'aaaaaaaa-0000-0000-0000-000000000004');
    await claim(db, { p_id: id });
    assert.equal(await finish(db, { p_id: id, p_status: 'failed', p_error: 'Resend 500' }), 'failed');
    let r = await row(db, id);
    assert.equal(r.last_error, 'Resend 500');
    let waitMs = new Date(r.next_attempt_at).getTime() - Date.now();
    assert.ok(waitMs > 60_000 && waitMs < 3 * 60_000, `first retry after ~2 min, got ${waitMs} ms`);

    await due(db, id);
    await claim(db, { p_id: id });
    assert.equal(await finish(db, { p_id: id, p_status: 'failed', p_error: 'Resend 429', p_retry_after_seconds: 30 }), 'failed');
    r = await row(db, id);
    waitMs = new Date(r.next_attempt_at).getTime() - Date.now();
    assert.ok(waitMs > 20_000 && waitMs < 40_000, `429 waits Retry-After (30 s), got ${waitMs} ms`);

    await due(db, id);
    await claim(db, { p_id: id });
    assert.equal(await finish(db, { p_id: id, p_status: 'done' }), 'done');
    r = await row(db, id);
    assert.equal(r.last_error, null);
    assert.ok(r.processed_at);
    assert.equal(await finish(db, { p_id: id, p_status: 'failed', p_error: 'late' }), null);
    assert.equal((await row(db, id)).status, 'done');
  } finally {
    await db.close();
  }
});

test('many failures within the retention window never give up; only an old mail becomes dead', async () => {
  const db = await setup();
  try {
    const id = await add(db, 'aaaaaaaa-0000-0000-0000-000000000005');
    for (let i = 0; i < 20; i++) {
      await due(db, id);
      await claim(db, { p_id: id });
      assert.equal(await finish(db, { p_id: id, p_status: 'failed', p_error: `try ${i}` }), 'failed');
    }
    const r = await row(db, id);
    assert.equal(r.attempts, 20);
    const waitMs = new Date(r.next_attempt_at).getTime() - Date.now();
    assert.ok(waitMs <= 6 * 3_600_000 + 5_000, 'backoff is capped at 6 hours');

    await db.sql(`update public.inbox_email_events set created_at = now() - interval '26 days' where id = $1`, [id]);
    await due(db, id);
    await claim(db, { p_id: id });
    assert.equal(await finish(db, { p_id: id, p_status: 'failed', p_error: 'still' }), 'dead');
    assert.equal((await claim(db, { p_id: id })).length, 0);
  } finally {
    await db.close();
  }
});

test('requeue works with the Resend id an alert shows, or the event id; never on a done mail', async () => {
  const db = await setup();
  try {
    const emailId = 'aaaaaaaa-0000-0000-0000-000000000006';
    const id = await add(db, emailId);
    await db.sql(`update public.inbox_email_events set status = 'dead', attempts = 9, dead_alerted_at = now() where id = $1`, [id]);
    assert.equal((await db.rpc('inbox_email_requeue', { p_ref: emailId }))[0].inbox_email_requeue, 1);
    const r = await row(db, id);
    assert.equal(r.status, 'pending');
    assert.equal(r.attempts, 0);
    assert.equal(r.dead_alerted_at, null);

    await db.sql(`update public.inbox_email_events set status = 'failed' where id = $1`, [id]);
    assert.equal((await db.rpc('inbox_email_requeue', { p_ref: id }))[0].inbox_email_requeue, 1);

    await db.sql(`update public.inbox_email_events set status = 'done' where id = $1`, [id]);
    assert.equal((await db.rpc('inbox_email_requeue', { p_ref: emailId }))[0].inbox_email_requeue, 0);
    assert.equal((await db.rpc('inbox_email_requeue', { p_ref: 'not-a-real-id' }))[0].inbox_email_requeue, 0);
  } finally {
    await db.close();
  }
});

test('a worker that died: its lease runs out and the mail is claimed again, or dead when it is too old', async () => {
  const db = await setup();
  try {
    const id = await add(db, 'aaaaaaaa-0000-0000-0000-000000000007');
    await claim(db, { p_id: id });
    await db.sql(`update public.inbox_email_events set locked_until = now() - interval '1 second' where id = $1`, [id]);
    const again = await claim(db);
    assert.equal(again.length, 1);
    assert.equal(again[0].attempts, 2);

    await db.sql(`update public.inbox_email_events set locked_until = now() - interval '1 second', created_at = now() - interval '26 days' where id = $1`, [id]);
    assert.equal((await claim(db)).length, 0);
    const r = await row(db, id);
    assert.equal(r.status, 'dead');
    assert.match(r.last_error, /lease/);
  } finally {
    await db.close();
  }
});

test('a slow worker whose lease ran out cannot end the attempt a newer worker now holds', async () => {
  const db = await setup();
  try {
    const id = await add(db, 'aaaaaaaa-0000-0000-0000-000000000010');
    const [slow] = await claim(db, { p_id: id });
    await db.sql(`update public.inbox_email_events set locked_until = now() - interval '1 second' where id = $1`, [id]);
    const [fresh] = await claim(db, { p_id: id });
    assert.equal(fresh.attempts, slow.attempts + 1);
    assert.equal(await finish(db, { p_id: id, p_status: 'failed', p_error: 'slow', p_attempt: slow.attempts }), null);
    assert.equal((await row(db, id)).status, 'processing');
    assert.equal(await finish(db, { p_id: id, p_status: 'done', p_attempt: fresh.attempts }), 'done');
  } finally {
    await db.close();
  }
});

test('only the service role drives the log; others see nothing', async () => {
  const db = await setup();
  try {
    await add(db, 'aaaaaaaa-0000-0000-0000-000000000008');
    await db.sql(`set role authenticated`);
    await db.sql(`select set_config('request.jwt.claims', '{"role":"authenticated"}', false)`);
    await assert.rejects(claim(db), /permission denied/);
    await assert.rejects(db.rpc('inbox_email_requeue', { p_ref: 'x' }), /permission denied/);
    assert.equal((await db.sql(`select count(*)::int n from public.inbox_email_events`))[0].n, 0);
    assert.equal((await db.sql(`select count(*)::int n from public.inbox_email_monitor`))[0].n, 0);
    await db.sql(`set role anon`);
    await assert.rejects(finish(db, { p_id: '00000000-0000-0000-0000-000000000000', p_status: 'done' }), /permission denied/);
  } finally {
    await db.close();
  }
});

test('finish refuses an unknown status', async () => {
  const db = await setup();
  try {
    const id = await add(db, 'aaaaaaaa-0000-0000-0000-000000000009');
    await claim(db, { p_id: id });
    await assert.rejects(finish(db, { p_id: id, p_status: 'lost' }), /unknown status/);
  } finally {
    await db.close();
  }
});

test('the 25 days count from when Resend received the mail, not from when the reconciliation found it', async () => {
  const db = await setup();
  try {
    const id = await add(db, 'aaaaaaaa-0000-0000-0000-000000000011', { source: 'reconcile' });
    await db.sql(`update public.inbox_email_events set received_at = now() - interval '26 days' where id = $1`, [id]);
    await claim(db, { p_id: id });
    assert.equal(await finish(db, { p_id: id, p_status: 'failed', p_error: 'Resend 404' }), 'dead');
  } finally {
    await db.close();
  }
});
