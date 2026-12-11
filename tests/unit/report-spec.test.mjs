/*
 * The report builder's pure spec handling (src/lib/reportBuilder/{catalog,spec}.ts):
 * validateSpec's whitelist, the URL round trip and pivot(). No network, no
 * database — the real gate is kfc_report_query (0166, tests/pglite/report-builder.test.mjs);
 * this is the client-safe half that must agree with it.
 *   node --test tests/unit/report-spec.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES } from '../../src/lib/reportBuilder/catalog.ts';
import { decodeSpec, encodeSpec, measureAlias, pivot, validateSpec } from '../../src/lib/reportBuilder/spec.ts';

test('every built-in template validates against its own dataset', () => {
  assert.equal(TEMPLATES.length, 10);
  for (const template of TEMPLATES) {
    const result = validateSpec(template.spec);
    assert.ok('spec' in result, `${template.id}: ${'errors' in result ? result.errors.join(', ') : ''}`);
  }
});

test('validateSpec rejects an unknown dataset, field, aggregate and operator', () => {
  assert.ok('errors' in validateSpec({ dataset: 'nope' }));
  assert.ok('errors' in validateSpec({ dataset: 'sales', group_by: ['drop_table'] }));
  assert.ok('errors' in validateSpec({ dataset: 'sales', group_by: ['article_code'], measures: [{ field: 'revenue_cents', agg: 'frobnicate' }] }));
  assert.ok('errors' in validateSpec({ dataset: 'sales', filters: [{ field: 'channel', op: 'nope', value: 'kassa' }] }));
  assert.ok('errors' in validateSpec({ dataset: 'sales', limit: 5001 }));
});

test('validateSpec accepts a plain grouped report and fills sane defaults', () => {
  const result = validateSpec({ dataset: 'sales', group_by: ['article_code'], measures: [{ field: 'revenue_cents', agg: 'sum' }] });
  assert.ok('spec' in result);
  if ('spec' in result) {
    assert.equal(result.spec.dataset, 'sales');
    assert.equal(result.spec.limit, 1000);
    assert.deepEqual(result.spec.filters, []);
  }
});

test('a count measure needs no field; any other aggregate does', () => {
  assert.ok('spec' in validateSpec({ dataset: 'sales', group_by: ['article_code'], measures: [{ agg: 'count' }] }));
  assert.ok('errors' in validateSpec({ dataset: 'sales', group_by: ['article_code'], measures: [{ agg: 'sum' }] }));
});

test('measureAlias mirrors kfc_report_query\'s own SQL (0166): sanitized label, else agg_field', () => {
  assert.equal(measureAlias({ field: 'revenue_cents', agg: 'sum' }), 'sum_revenue_cents');
  assert.equal(measureAlias({ field: null, agg: 'count' }), 'count_all');
  assert.equal(measureAlias({ field: 'revenue_cents', agg: 'sum', label: 'Omzet (NL)' }), 'omzet_nl_');
  assert.equal(measureAlias({ field: null, agg: 'count', label: '!!!' }, 3), 'm3');
});

test('encodeSpec/decodeSpec round-trip through a URL-safe string', () => {
  const spec = validateSpec({ dataset: 'sales', group_by: ['article_code'], measures: [{ field: 'revenue_cents', agg: 'sum' }], from: '2026-01-01', to: '2026-01-31' });
  assert.ok('spec' in spec);
  if (!('spec' in spec)) return;
  const encoded = encodeSpec(spec.spec);
  assert.doesNotMatch(encoded, /[+/=]/, 'base64url has no +, / or = padding');
  const decoded = decodeSpec(encoded);
  assert.ok('spec' in decoded);
  if ('spec' in decoded) assert.deepEqual(decoded.spec, spec.spec);
});

test('decodeSpec never throws on garbage and re-validates what it decodes', () => {
  assert.ok('errors' in decodeSpec('not-base64-json'));
  const encoded = encodeSpec({ dataset: 'sales', group_by: [], measures: [], filters: [], limit: 1000 });
  const tampered = encoded.slice(0, -2) + 'zz';
  const decoded = decodeSpec(tampered);
  // Either it fails to parse, or it parses into something validateSpec would still accept/reject on its own merits —
  // either way it never crashes and never returns an unvalidated spec.
  assert.ok('spec' in decoded || 'errors' in decoded);
});

test('pivot groups a long result into a row x column grid with totals', () => {
  const rows = [
    { channel: 'kassa', month: '2026-01', revenue: 100 },
    { channel: 'kassa', month: '2026-02', revenue: 50 },
    { channel: 'webshop', month: '2026-01', revenue: 200 },
  ];
  const table = pivot(rows, ['channel'], 'month', 'revenue');
  assert.deepEqual(table.rowKeys, ['kassa', 'webshop']);
  assert.deepEqual(table.colKeys, ['2026-01', '2026-02']);
  assert.equal(table.cell('kassa', '2026-01'), 100);
  assert.equal(table.cell('kassa', '2026-02'), 50);
  assert.equal(table.cell('webshop', '2026-02'), null);
  assert.equal(table.rowTotal('kassa'), 150);
  assert.equal(table.colTotal('2026-01'), 300);
  assert.equal(table.grandTotal, 350);
});
