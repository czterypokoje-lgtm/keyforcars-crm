import {
  AGGS, DATASETS, FILTER_OPS, GRAINS, datasetMeta,
  type Agg, type DatasetId, type FilterOp, type Grain,
} from './catalog.ts';

/*
 * Pure spec handling: nothing here touches a database or the DOM, so it runs
 * the same in a server component, an API route, a client component and a
 * plain node --test unit test (tests/unit/report-spec.test.mjs).
 *
 * The spec this module validates is exactly the shape kfc_report_query
 * (0166) accepts; validateSpec repeats that migration's own whitelist check
 * against the client-safe catalogue (catalog.ts) so a bad request never
 * leaves the browser, and the RPC's own check stays the real gate.
 */

export interface MeasureSpec { field: string | null; agg: Agg; label?: string }
export interface FilterSpec { field: string; op: FilterOp; value: unknown }
export interface ReportSpec {
  dataset: DatasetId;
  group_by: string[];
  grain?: Grain;
  measures: MeasureSpec[];
  filters: FilterSpec[];
  from?: string;
  to?: string;
  fields?: string[];
  limit?: number;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * Validate a raw (e.g. decoded-from-URL, or chatbot-tool-input) value against
 * the catalogue. Returns the normalized spec, or the list of problems —
 * never both, and never throws.
 */
export function validateSpec(raw: unknown): { spec: ReportSpec } | { errors: string[] } {
  const errors: string[] = [];
  const obj = asObject(raw);
  const dataset = datasetMeta(typeof obj.dataset === 'string' ? obj.dataset : '');
  if (!dataset) return { errors: ['Onbekende dataset.'] };
  const fieldOk = (key: unknown): key is string => typeof key === 'string' && dataset.fields.some((f) => f.key === key);

  const group_by = asArray(obj.group_by).filter(fieldOk);
  for (const g of asArray(obj.group_by)) if (!fieldOk(g)) errors.push(`Onbekend veld: ${String(g)}`);

  const measures: MeasureSpec[] = [];
  for (const raw of asArray(obj.measures)) {
    const m = asObject(raw);
    const field = typeof m.field === 'string' ? m.field : null;
    if (m.agg !== undefined && !AGGS.some((a) => a.id === m.agg)) { errors.push(`Onbekende aggregatie: ${String(m.agg)}`); continue; }
    const agg = AGGS.some((a) => a.id === m.agg) ? (m.agg as Agg) : 'sum';
    if (field !== null && !fieldOk(field)) { errors.push(`Onbekend veld: ${field}`); continue; }
    if (field === null && agg !== 'count') { errors.push('Een meting heeft een veld nodig (behalve aantal).'); continue; }
    measures.push({ field, agg, label: typeof m.label === 'string' ? m.label.slice(0, 60) : undefined });
  }

  const filters: FilterSpec[] = [];
  for (const raw of asArray(obj.filters)) {
    const f = asObject(raw);
    if (!fieldOk(f.field)) { errors.push(`Onbekend filterveld: ${String(f.field)}`); continue; }
    if (!FILTER_OPS.some((o) => o.id === f.op)) { errors.push(`Onbekende filteroperator: ${String(f.op)}`); continue; }
    if (f.op !== 'is_null' && (f.value === undefined || f.value === null || f.value === '')) { errors.push('Een filter heeft een waarde nodig.'); continue; }
    filters.push({ field: f.field as string, op: f.op as FilterOp, value: f.value ?? null });
  }

  const grain = GRAINS.some((g) => g.id === obj.grain) ? (obj.grain as Grain) : undefined;
  const from = typeof obj.from === 'string' && DATE.test(obj.from) ? obj.from : undefined;
  const to = typeof obj.to === 'string' && DATE.test(obj.to) ? obj.to : undefined;
  const fields = asArray(obj.fields).filter(fieldOk);
  const limit = Number.isFinite(Number(obj.limit)) && Number(obj.limit) > 0 ? Math.floor(Number(obj.limit)) : 1000;
  if (limit > 5000) errors.push('De limiet mag hoogstens 5000 zijn.');
  if (group_by.length === 0 && measures.length === 0 && fields.length === 0) {
    // A bare drill-down with no field list at all is still valid (RPC falls back to every column),
    // but a spec with neither a grouping nor a single measure is almost certainly an empty builder.
  }

  if (errors.length) return { errors };
  return { spec: { dataset: dataset.id, group_by, grain, measures, filters, from, to, fields: fields.length ? fields : undefined, limit } };
}

/** The alias kfc_report_query (0166) gives a measure column; mirrors its own SQL exactly. */
export function measureAlias(measure: MeasureSpec, index = 0): string {
  const base = (measure.label && measure.label.trim()) || `${measure.agg}_${measure.field ?? 'all'}`;
  const slug = base.toLowerCase().replace(/[^a-z0-9_]+/g, '_');
  return slug === '' || slug === '_' ? `m${index}` : slug;
}

/* ── URL encoding: compact, isomorphic (works in the browser and in Node) ── */

function utf8ToBase64(text: string): string {
  const bytes = encodeURIComponent(text).replace(/%([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  const b64 = typeof Buffer !== 'undefined' ? Buffer.from(text, 'utf8').toString('base64') : btoa(bytes);
  return b64;
}
function base64ToUtf8(b64: string): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(b64, 'base64').toString('utf8');
  const bin = atob(b64);
  let percent = '';
  for (let i = 0; i < bin.length; i += 1) percent += '%' + bin.charCodeAt(i).toString(16).padStart(2, '0');
  return decodeURIComponent(percent);
}

/** A spec as a `?s=` query value: base64url, so a bookmarked or shared link is a saved view. */
export function encodeSpec(spec: ReportSpec): string {
  return utf8ToBase64(JSON.stringify(spec)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The reverse of encodeSpec, re-validated against the catalogue — a tampered or stale link never reaches the RPC unchecked. */
export function decodeSpec(encoded: string): { spec: ReportSpec } | { errors: string[] } {
  try {
    const b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
    return validateSpec(JSON.parse(base64ToUtf8(b64)));
  } catch {
    return { errors: ['Deze link kan niet worden gelezen.'] };
  }
}

/* ── pivot: long (grouped) rows -> a row-dimension × column-dimension grid ── */

export interface PivotTable {
  rowKeys: string[];
  rowLabels: string[][];
  colKeys: string[];
  cell(rowKey: string, colKey: string): number | null;
  rowTotal(rowKey: string): number;
  colTotal(colKey: string): number;
  grandTotal: number;
}

/** One measure at a time (a pivot cell is one number): `measureKey` is the row key the RPC returned for it (see measureAlias). */
export function pivot(rows: Record<string, unknown>[], rowDims: string[], colDim: string, measureKey: string): PivotTable {
  const SEP = '\u0001';
  const rowKeys: string[] = [];
  const colKeys: string[] = [];
  const cells = new Map<string, number>();
  const rowTotals = new Map<string, number>();
  const colTotals = new Map<string, number>();
  let grandTotal = 0;
  for (const row of rows) {
    const rowKey = rowDims.map((dim) => String(row[dim] ?? '')).join(SEP);
    const colKey = String(row[colDim] ?? '');
    if (!rowKeys.includes(rowKey)) rowKeys.push(rowKey);
    if (!colKeys.includes(colKey)) colKeys.push(colKey);
    const value = Number(row[measureKey]) || 0;
    const cellKey = `${rowKey}${SEP}${colKey}`;
    cells.set(cellKey, (cells.get(cellKey) ?? 0) + value);
    rowTotals.set(rowKey, (rowTotals.get(rowKey) ?? 0) + value);
    colTotals.set(colKey, (colTotals.get(colKey) ?? 0) + value);
    grandTotal += value;
  }
  return {
    rowKeys, colKeys,
    rowLabels: rowKeys.map((key) => key.split(SEP)),
    cell: (rowKey, colKey) => cells.get(`${rowKey}${SEP}${colKey}`) ?? null,
    rowTotal: (rowKey) => rowTotals.get(rowKey) ?? 0,
    colTotal: (colKey) => colTotals.get(colKey) ?? 0,
    grandTotal,
  };
}

export { DATASETS };
