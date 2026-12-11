/*
 * 0159: a drawer that received goods is counted the same day.
 *
 *   node --test tests/pglite/pending-counts.test.mjs
 *
 * In-process Postgres, no network and no real database. What this cannot show:
 * the screen, and that a person actually walks to the drawer.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { freshDb, seedBasics } from './harness.mjs';

const PLUS = ['0159_kfc_pending_counts.sql'];

/** A receipt as kfc_receive_po_line books it: reason 'received', delta > 0, one drawer. */
const receive = (db, article, location, quantity = 5) =>
  db.rpc('kfc_book_move', { p_article: article, p_location: location, p_delta: quantity, p_reason: 'received', p_key: randomUUID() });

const open = (db) => db.sql(`select * from public.kfc_pending_counts_open order by created_at`);

test('a receipt puts the drawer on the list, a second receipt keeps one row', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const seed = await seedBasics(db);
    const [bin] = seed.locations;

    await receive(db, seed.articles[0].code, bin.id);
    let rows = await open(db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].article_code, seed.articles[0].code);
    assert.equal(rows[0].reason, 'receipt');
    assert.equal(rows[0].receipts, 1);

    // Second box into the same drawer: still one walk, now naming the article that came in last.
    await receive(db, seed.articles[1].code, bin.id, 2);
    rows = await open(db);
    assert.equal(rows.length, 1, 'one open row per drawer');
    assert.equal(rows[0].article_code, seed.articles[1].code);
    assert.equal(rows[0].receipts, 2, 'the view counts the receipts since the row opened');

    // Another drawer is its own row.
    await receive(db, seed.articles[0].code, seed.locations[1].id);
    assert.equal((await open(db)).length, 2);
  } finally { await db.close(); }
});

test('the view names the drawer and the article', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const seed = await seedBasics(db);
    await receive(db, seed.articles[0].code, seed.locations[0].id);
    const [row] = await open(db);
    assert.equal(row.shelf, 'T1');
    assert.equal(row.box, 'A');
    assert.equal(row.article_name, 'Test sleutelbehuizing 2 knoppen');
    assert.equal(row.age_hours, 0);
    assert.equal(String(row.due_on).slice(0, 10).length, 10);
  } finally { await db.close(); }
});

test('counting the drawer closes it - also when the count matches the system', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const seed = await seedBasics(db);
    const [bin, other] = seed.locations;
    const article = seed.articles[0].code;

    // Equal to the system: kfc_count_bin books NO move, so the row can only be
    // closed by last_counted_at. This is the normal outcome of the check.
    await receive(db, article, bin.id, 5);
    await db.rpc('kfc_count_bin', { p_article: article, p_location: bin.id, p_counted: 5, p_minimum: 0, p_key: randomUUID() });
    assert.equal((await open(db)).length, 0, 'a count with no difference still closes the row');
    const [done] = await db.sql(`select done_at, done_by from public.kfc_pending_counts where location_id = $1`, [bin.id]);
    assert.ok(done.done_at, 'closed rows stay as history');
    assert.equal(done.done_by, null, 'a count closes it, nobody skipped it');

    // A difference closes it too, and the ledger keeps the difference.
    await receive(db, article, other.id, 5);
    await db.rpc('kfc_count_bin', { p_article: article, p_location: other.id, p_counted: 3, p_minimum: 0, p_key: randomUUID() });
    assert.equal((await open(db)).length, 0);
    const [move] = await db.sql(
      `select delta from public.kfc_stock_moves where location_id = $1 and reason = 'count'`, [other.id]);
    assert.equal(move.delta, -2);

    // A new receipt after the count opens a new row: it is a new day's work.
    await receive(db, article, bin.id, 1);
    assert.equal((await open(db)).length, 1);
    assert.equal((await db.sql(`select count(*)::int n from public.kfc_pending_counts where location_id = $1`, [bin.id]))[0].n, 2);
  } finally { await db.close(); }
});

test('counting a drawer that counts a different article in it also closes it', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const seed = await seedBasics(db);
    const [bin] = seed.locations;
    await receive(db, seed.articles[0].code, bin.id);
    // The live count counts the whole drawer; the row asks for the drawer, not the article.
    await db.rpc('kfc_count_bin', { p_article: seed.articles[1].code, p_location: bin.id, p_counted: 1, p_minimum: 0, p_key: randomUUID() });
    assert.equal((await open(db)).length, 0);
  } finally { await db.close(); }
});

test('quarantine and a van are not put on the list', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const seed = await seedBasics(db);
    await db.rpc('kfc_book_move', {
      p_article: seed.articles[0].code, p_location: seed.quarantine, p_delta: 1, p_reason: 'return', p_key: randomUUID(),
    });
    assert.equal((await open(db)).length, 0, 'quarantine holds write-offs, not stock to count');

    const [tech] = await db.sql(`insert into public.technicians (name) values ('Test Monteur') returning id`);
    const [van] = await db.sql(
      `insert into public.kfc_locations (warehouse, shelf, box, technician_id) values ('main', 'BUS', 'T', $1) returning id`, [tech.id]);
    await receive(db, seed.articles[0].code, van.id);
    assert.equal((await open(db)).length, 0, 'a van is counted by its monteur, not on the stock screen');
  } finally { await db.close(); }
});

test('the cap keeps the oldest 50 and lets the receipt through', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    const seed = await seedBasics(db);
    const article = seed.articles[0].code;
    const bins = (await db.sql(`insert into public.kfc_locations (warehouse, shelf, box)
                                select 'main', 'C', 'X' || g from generate_series(1, 60) g returning id`)).map((r) => r.id);
    for (const bin of bins) await receive(db, article, bin, 1);

    const rows = await open(db);
    assert.equal(rows.length, 50, 'at most 50 drawers wait');
    assert.deepEqual(rows.map((r) => r.location_id), bins.slice(0, 50), 'the oldest are kept');
    // The stock itself is never refused over a reminder.
    const [levels] = await db.sql(`select count(*)::int n from public.kfc_stock_levels where location_id = any($1::uuid[])`, [bins]);
    assert.equal(levels.n, 60);

    // A drawer already on the list is still refreshed when the list is full.
    await receive(db, seed.articles[1].code, bins[0], 1);
    const [first] = await db.sql(`select article_code from public.kfc_pending_counts where location_id = $1 and done_at is null`, [bins[0]]);
    assert.equal(first.article_code, seed.articles[1].code);

    // Counting one frees a place for the next receipt.
    await db.rpc('kfc_count_bin', { p_article: article, p_location: bins[0], p_counted: 1, p_minimum: 0, p_key: randomUUID() });
    await receive(db, article, bins[55], 1);
    const after = await open(db);
    assert.equal(after.length, 50);
    assert.ok(after.some((r) => r.location_id === bins[55]));
  } finally { await db.close(); }
});

test('assigning a drawer its address does not tick the box', async () => {
  // kfc_assign_bin is 0153, above the harness's cached base.
  const db = await freshDb({ plus: ['0153_kfc_assign_bin.sql', ...PLUS] });
  try {
    const seed = await seedBasics(db);
    const article = seed.articles[0].code;
    // Counted long ago in an old, now empty box; received into its new drawer today.
    await db.rpc('kfc_count_bin', { p_article: article, p_location: seed.locations[1].id, p_counted: 0, p_minimum: 1, p_key: randomUUID() });
    await db.sql(`update public.kfc_stock_levels set last_counted_at = now() - interval '200 days' where location_id = $1`, [seed.locations[1].id]);
    await receive(db, article, seed.locations[0].id, 2);
    assert.equal((await open(db)).length, 1);

    // kfc_assign_bin copies that old count date onto the target drawer.
    await db.rpc('kfc_assign_bin', { p_article: article, p_shelf: 'T1', p_box: 'A', p_key: randomUUID() });
    assert.equal((await open(db)).length, 1, 'an old count date is not a count of this drawer');
  } finally { await db.close(); }
});

test('server only: anon and authenticated cannot read it', async () => {
  const db = await freshDb({ plus: PLUS });
  try {
    for (const role of ['anon', 'authenticated']) {
      for (const object of ['kfc_pending_counts', 'kfc_pending_counts_open']) {
        await db.sql(`set role ${role}`);
        await assert.rejects(db.sql(`select 1 from public.${object}`), /permission denied/, `${role} on ${object}`);
        await db.sql('reset role');
      }
    }
  } finally { await db.close(); }
});
