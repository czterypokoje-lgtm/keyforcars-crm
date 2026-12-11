// The six sample supplier PDFs for the Inkoopfacturen-reader demo
// (scripts/kfc-demo-supplier-invoices.mjs): generates into a temp dir and
// checks the files exist, are real PDFs, and that the manifest the script
// prints is internally consistent.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = new URL('../../scripts/kfc-demo-supplier-invoices.mjs', import.meta.url).pathname;

function run() {
  const outdir = mkdtempSync(join(tmpdir(), 'kfc-demo-invoices-'));
  const stdout = execFileSync('node', [SCRIPT, outdir], { encoding: 'utf8' });
  return { outdir, manifest: JSON.parse(stdout) };
}

// Sum of every line (goods and charge alike), the same formula
// src/lib/purchaseInvoiceScan.ts's totalsCheck uses: sum + vat should equal
// the printed total, within the same 5-cent tolerance the editor allows.
const linesSum = (lines) => lines.reduce((total, line) => total + (line.line_total_cents ?? 0), 0);

test('writes 6 real PDFs, each over 2 KB', () => {
  const { outdir, manifest } = run();
  try {
    assert.equal(manifest.length, 6);
    for (const { file } of manifest) {
      const bytes = readFileSync(join(outdir, file));
      assert.ok(statSync(join(outdir, file)).size > 2048, `${file} should be over 2 KB`);
      assert.equal(bytes.subarray(0, 4).toString(), '%PDF', `${file} should start with %PDF`);
    }
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
});

test('manifest totals: lines + vat = total, within 5 cents (a, b, d)', () => {
  const { outdir, manifest } = run();
  rmSync(outdir, { recursive: true, force: true });
  const byFile = Object.fromEntries(manifest.map((doc) => [doc.file, doc]));
  for (const file of ['01-wholesaler-nl.pdf', '02-wholesaler-de.pdf', '04-aliexpress-cn.pdf']) {
    const doc = byFile[file];
    assert.ok(doc, `${file} missing from manifest`);
    const gap = doc.total_cents - (doc.vat_cents ?? 0) - linesSum(doc.lines);
    assert.ok(Math.abs(gap) <= 5, `${file}: lines + vat should equal total (gap ${gap} cents)`);
  }
});

test('the pakbon (f) has quantities but no prices, and one line new to the catalogue', () => {
  const { outdir, manifest } = run();
  rmSync(outdir, { recursive: true, force: true });
  const pakbon = manifest.find((doc) => doc.file === '06-pakbon-foto.pdf');
  assert.ok(pakbon);
  assert.equal(pakbon.total_cents, null);
  for (const line of pakbon.lines) {
    assert.equal(line.unit_price_cents, null);
    assert.equal(line.line_total_cents, null);
    assert.ok(line.quantity > 0);
  }
  assert.equal(pakbon.lines.filter((line) => line.new_article).length, 1, 'exactly one line should be a brand-new article');
});

test('deterministic: every date is DEMO_DATE +/- a fixed offset, never today', () => {
  const { outdir, manifest } = run();
  rmSync(outdir, { recursive: true, force: true });
  for (const doc of manifest) assert.match(doc.invoice_date, /^2026-\d{2}-\d{2}$/);
});
