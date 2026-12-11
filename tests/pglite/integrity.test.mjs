/**
 * Migration 0157 on the offline PGlite harness:
 *   A. the euro total of a non-EUR purchase invoice equals its own euro lines
 *      plus its euro btw, so the crediteur entry and the goods cost agree;
 *   B. one SKU, one article -- a new collision is refused, an existing
 *      duplicate stays editable, and kfc_sku_duplicates lists it.
 *
 *   node --test tests/pglite/integrity.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, seedBasics } from './harness.mjs';

const num = (v) => (v === null || v === undefined ? null : Number(v));

async function setup() {
  const db = await freshDb({ all: true });
  const seed = await seedBasics(db);
  return { db, seed, S: seed.supplier.id, A: seed.articles[0].code, B: seed.articles[1].code };
}

/** A draft in its own currency; amounts are as printed. Returns the invoice id. */
async function draft(ctx, ref, lines, { vat, total, currency = 'EUR', rate = 1 }) {
  const [row] = await ctx.db.rpc('kfc_save_purchase_invoice', {
    p_id: null, p_supplier: ctx.S, p_invoice_ref: ref, p_invoice_date: null, p_due_date: null,
    p_total_cents: total, p_vat_cents: vat, p_note: null, p_lines: JSON.stringify(lines), p_user: null,
    p_currency: currency, p_fx_rate: rate, p_fx_rate_date: currency === 'EUR' ? null : '2026-11-20',
    p_fx_source: 'manual', p_charge_basis: 'value', p_targets: null,
  });
  return row.kfc_save_purchase_invoice;
}

const header = async (db, id) => {
  const [row] = await db.sql(
    `select i.total_cents, i.vat_cents, i.doc_total_cents,
            (select coalesce(sum(l.line_total_cents), 0) from public.kfc_purchase_invoice_lines l where l.invoice_id = i.id) as euro_lines
       from public.kfc_purchase_invoices i where i.id = $1`, [id]);
  return { total: num(row.total_cents), vat: num(row.vat_cents), docTotal: num(row.doc_total_cents), lines: num(row.euro_lines) };
};

test('a non-EUR invoice books exactly the euro lines plus the euro btw to the crediteur', async () => {
  const ctx = await setup();
  try {
    const { db, A, B } = ctx;
    // USD at an awkward rate: every amount divides badly, so the header and the
    // lines round apart. Three lines, as printed on the invoice:
    const rate = 1.0937;
    const docLines = [3333, 4444, 5555];
    const docVat = 2800;
    const docTotal = docLines.reduce((s, v) => s + v, 0) + docVat; // 16132
    const id = await draft(ctx, 'US-1', [
      { article_code: A, quantity: 1, line_total_cents: docLines[0] },
      { article_code: B, quantity: 1, line_total_cents: docLines[1] },
      { article_code: A, quantity: 1, line_total_cents: docLines[2] },
    ], { vat: docVat, total: docTotal, currency: 'USD', rate });

    const euroLines = docLines.map((v) => Math.round(v / rate)); // 3047, 4063, 5079
    const euroVat = Math.round(docVat / rate);                   // 2560
    const rows = await db.sql(
      `select line_total_cents, doc_total_cents from public.kfc_purchase_invoice_lines where invoice_id = $1 order by line_no`, [id]);
    assert.deepEqual(rows.map((r) => num(r.line_total_cents)), euroLines, 'each line is round(doc / rate), as 0150 wrote it');
    assert.deepEqual(rows.map((r) => num(r.doc_total_cents)), docLines, 'the printed amounts are kept');

    const want = euroLines.reduce((s, v) => s + v, 0) + euroVat; // 14749
    const naive = Math.round(docTotal / rate);                   // 14750: the header on its own
    assert.notEqual(naive, want, 'these numbers really do drift, or this test proves nothing');

    const after = await header(db, id);
    assert.equal(after.vat, euroVat);
    assert.equal(after.total, want, 'the euro total follows its own lines, not the separately rounded header');
    assert.equal(after.lines + after.vat, after.total);
    assert.equal(after.docTotal, docTotal, 'the printed total is untouched');

    const [result] = await db.rpc('kfc_confirm_purchase_invoice', { p_invoice: id });
    const entry = result.kfc_confirm_purchase_invoice;
    assert.equal(entry.ledger_posted, true);
    const [ledger] = await db.sql(`select amount_cents, vat_cents from public.kfc_supplier_ledger where id = $1`, [entry.ledger_entry_id]);
    assert.equal(num(ledger.amount_cents), want, 'the crediteur is booked the same euro total');
    assert.equal(num(ledger.vat_cents), euroVat);
  } finally {
    await ctx.db.close();
  }
});

test('an EUR invoice keeps the total as printed, rounding tolerance and all', async () => {
  const ctx = await setup();
  try {
    const { db, A, B } = ctx;
    // The supplier's own rounding: the lines add up to 3 cents less than the total.
    const id = await draft(ctx, 'NL-1', [
      { article_code: A, quantity: 1, line_total_cents: 1000 },
      { article_code: B, quantity: 1, line_total_cents: 1000 },
      { article_code: A, quantity: 1, line_total_cents: 1000 },
    ], { vat: 630, total: 3633, currency: 'EUR' });

    const after = await header(db, id);
    assert.equal(after.total, 3633, 'what the paper says is what the shop owes');
    assert.equal(after.lines + after.vat, 3630);

    const [result] = await db.rpc('kfc_confirm_purchase_invoice', { p_invoice: id });
    const [ledger] = await db.sql(
      `select amount_cents from public.kfc_supplier_ledger where id = $1`, [result.kfc_confirm_purchase_invoice.ledger_entry_id]);
    assert.equal(num(ledger.amount_cents), 3633);
  } finally {
    await ctx.db.close();
  }
});

test('a SKU another article already holds is refused, whatever the case or spacing', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    // seedBasics: TEST-0001 has SKU-TEST-0001, TEST-0002 has SKU-TEST-0002.
    await assert.rejects(
      () => db.sql(`update public.kfc_articles set sku = 'sku-test-0002' where code = $1`, [A]),
      /KFC_DUPLICATE_SKU:sku-test-0002/, 'case does not make it a different SKU');
    await assert.rejects(
      () => db.sql(`insert into public.kfc_articles (code, name, sku) values ('TEST-0003', 'Test nieuw', '  SKU-TEST-0001  ')`),
      /KFC_DUPLICATE_SKU:SKU-TEST-0001/, 'spaces do not make it a different SKU either');

    // Its own SKU, written again, is not a collision: the bulk editor always
    // writes every column, so saving a name must not trip over the SKU.
    await db.sql(`update public.kfc_articles set name = 'Test naam gewijzigd', sku = 'SKU-TEST-0001' where code = $1`, [A]);
    const [row] = await db.sql(`select name from public.kfc_articles where code = $1`, [A]);
    assert.equal(row.name, 'Test naam gewijzigd');

    // An article with no SKU is never judged, and two of them do not collide.
    await db.sql(`insert into public.kfc_articles (code, name, sku) values ('TEST-0004', 'Test zonder sku', '')`);
    await db.sql(`insert into public.kfc_articles (code, name, sku) values ('TEST-0005', 'Test zonder sku 2', '')`);
    assert.deepEqual(await db.sql(`select * from public.kfc_sku_duplicates`), [], 'empty SKUs are not duplicates');
  } finally {
    await ctx.db.close();
  }
});

test('a duplicate that is already in the database stays editable and is listed', async () => {
  const ctx = await setup();
  try {
    const { db, A } = ctx;
    // The live database may already hold duplicates (that is why 0157 adds no
    // unique index). Make one the way history did: without the trigger.
    await db.pg.exec(`reset role; alter table public.kfc_articles disable trigger kfc_article_sku_unique_tg;`);
    await db.sql(`insert into public.kfc_articles (code, name, sku) values ('TEST-0006', 'Test dubbele sku', 'sku-test-0001')`);
    await db.pg.exec(`alter table public.kfc_articles enable trigger kfc_article_sku_unique_tg; set role service_role;`);

    const [dup] = await db.sql(`select sku_key, codes, articles from public.kfc_sku_duplicates`);
    assert.equal(dup.sku_key, 'SKU-TEST-0001');
    assert.equal(num(dup.articles), 2);
    assert.deepEqual(dup.codes, [A, 'TEST-0006']);

    // Both rows can still be saved as they are: that is how the duplicate gets cleaned up.
    await db.sql(`update public.kfc_articles set name = 'Opgeruimd', sku = 'sku-test-0001' where code = 'TEST-0006'`);
    // Moving it onto a third SKU that is also taken is still refused.
    await assert.rejects(
      () => db.sql(`update public.kfc_articles set sku = 'SKU-TEST-0002' where code = 'TEST-0006'`),
      /KFC_DUPLICATE_SKU/);
    // Moving it onto a free SKU resolves it.
    await db.sql(`update public.kfc_articles set sku = 'SKU-TEST-0006' where code = 'TEST-0006'`);
    assert.deepEqual(await db.sql(`select * from public.kfc_sku_duplicates`), []);
  } finally {
    await ctx.db.close();
  }
});
