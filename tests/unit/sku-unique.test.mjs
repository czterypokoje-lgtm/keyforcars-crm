// The promises migration 0157 makes about SKU uniqueness, checked against the
// file itself. The behaviour is tested for real in tests/pglite/integrity.test.mjs;
// what this guards is the part a later edit could undo without any test going
// red: a unique index (which would make the duplicates the live database
// already holds uneditable), a trigger that no longer covers both write paths,
// and SQL that the one-transaction KeyForCars bundle cannot run.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transactionProblem } from '../../scripts/build-kfc-migration-bundle.mjs';

const SQL = readFileSync(new URL('../../supabase/migrations/0157_kfc_integrity.sql', import.meta.url), 'utf8');
const bare = SQL.replace(/--[^\n]*/g, '');

test('no unique index on sku: existing duplicates have to stay editable', () => {
  assert.doesNotMatch(bare, /create\s+(unique\s+index|index)[^;]*\bsku\b/i);
  assert.doesNotMatch(bare, /add\s+constraint[^;]*unique[^;]*\bsku\b/i);
});

test('the guard is a trigger on both write paths, and it names the SKU it refuses', () => {
  assert.match(bare, /before\s+insert\s+or\s+update\s+of\s+sku\s+on\s+public\.kfc_articles/i);
  assert.match(bare, /for\s+each\s+row/i);
  assert.match(bare, /KFC_DUPLICATE_SKU:%/);
  // Case- and space-insensitive, both sides of the comparison.
  assert.match(bare, /upper\(btrim\(a\.sku\)\)\s*=\s*v_sku/i);
  // An unchanged SKU is let through, or a duplicate row could never be saved.
  assert.match(bare, /tg_op\s*=\s*'UPDATE'\s+and\s+v_sku\s*=\s*upper\(btrim\(coalesce\(old\.sku/i);
});

test('kfc_sku_duplicates is a report view, readable by the service role only', () => {
  assert.match(bare, /create\s+or\s+replace\s+view\s+public\.kfc_sku_duplicates/i);
  assert.match(bare, /revoke\s+all\s+on\s+public\.kfc_sku_duplicates\s+from\s+public,\s*anon,\s*authenticated/i);
  assert.match(bare, /grant\s+select\s+on\s+public\.kfc_sku_duplicates\s+to\s+service_role/i);
});

test('0157 fits in the one-transaction migration bundle', () => {
  assert.equal(transactionProblem(SQL), null);
});
