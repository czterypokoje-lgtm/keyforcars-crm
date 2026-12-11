import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import type { ReportColumn, ReportData, ReportRow, ReportSummary } from '@/lib/kfcReportColumns';
import { AGGS, datasetMeta, fieldMeta } from './catalog.ts';
import { measureAlias, type ReportSpec } from './spec.ts';

/*
 * Runs a validated ReportSpec through kfc_report_query (0166) and maps the
 * jsonb result onto a ReportData — the same shape the inventory/sales
 * reports use (src/lib/kfcInventoryReports.ts) — so the report builder's
 * table, chart, CSV and XLSX export are all src/lib/kfcReportColumns.ts
 * (toCsv, sheetValue, formatCell), never a second formatter.
 */

const db = () => createSupabaseAdminClient();
const AGG_LABEL = Object.fromEntries(AGGS.map((a) => [a.id, { nl: a.nl, en: a.en }])) as Record<string, { nl: string; en: string }>;

export interface ReportQueryResult {
  data: ReportData;
  truncated: boolean;
}

export async function runReportQuery(spec: ReportSpec): Promise<ReportQueryResult> {
  const dataset = datasetMeta(spec.dataset);
  if (!dataset) throw new Error('Onbekende dataset.');

  // GET puts args in the query string: an object would arrive as "[object Object]".
  const { data, error } = await db().rpc('kfc_report_query', { p_spec: JSON.stringify(spec) }, { get: true });
  if (error) throw new Error(`Rapport laden mislukt: ${error.message}`);
  const result = data as { rows: Record<string, unknown>[]; truncated: boolean };
  const detail = spec.group_by.length === 0 && spec.measures.length === 0;

  const columns: ReportColumn[] = [];
  if (detail) {
    const keys = spec.fields && spec.fields.length ? spec.fields : dataset.fields.map((f) => f.key);
    for (const key of keys) {
      const field = fieldMeta(spec.dataset, key);
      if (field) columns.push({ key: field.key, nl: field.nl, en: field.en, type: field.type, money: field.money });
    }
  } else {
    for (const key of spec.group_by) {
      const field = fieldMeta(spec.dataset, key);
      if (field) columns.push({ key: field.key, nl: field.nl, en: field.en, type: field.type, money: field.money });
    }
    spec.measures.forEach((measure, index) => {
      const alias = measureAlias(measure, index);
      const field = measure.field ? fieldMeta(spec.dataset, measure.field) : null;
      const counting = measure.agg === 'count' || measure.agg === 'count_distinct';
      const type: ReportColumn['type'] = counting ? 'int' : field?.type ?? 'int';
      const aggLabel = AGG_LABEL[measure.agg] ?? { nl: measure.agg, en: measure.agg };
      columns.push({
        key: alias,
        nl: measure.label || (field ? `${aggLabel.nl} ${field.nl}` : aggLabel.nl),
        en: measure.label || (field ? `${aggLabel.en} ${field.en}` : aggLabel.en),
        type, money: !counting && !!field?.money,
      });
    });
    // "Marge" (owner decision, 11 Dec 2026): derived from the sums the office already picked, never fetched separately.
    const revenue = spec.measures.findIndex((m) => m.field === 'revenue_cents' && m.agg === 'sum');
    const cost = spec.measures.findIndex((m) => m.field === 'cost_cents' && m.agg === 'sum');
    if (spec.dataset === 'sales' && revenue >= 0 && cost >= 0) {
      columns.push({ key: '__margin_pct', nl: 'Marge', en: 'Margin', type: 'pct', money: true });
      const revenueKey = measureAlias(spec.measures[revenue], revenue);
      const costKey = measureAlias(spec.measures[cost], cost);
      for (const row of result.rows) {
        const rev = Number(row[revenueKey]) || 0;
        const cst = Number(row[costKey]) || 0;
        (row as Record<string, unknown>).__margin_pct = rev ? Math.round(((rev - cst) / rev) * 1000) / 10 : null;
      }
    }
  }

  const rows: ReportRow[] = result.rows.map((row) => Object.fromEntries(columns.map((c) => [c.key, (row[c.key] ?? null) as ReportRow[string]])));
  const summary: ReportSummary[] = [{ nl: 'Rijen', en: 'Rows', value: rows.length, type: 'int' }];
  const notes = result.truncated
    ? [{ nl: `Dit rapport toont de eerste ${rows.length} rijen; verfijn de filters voor een volledig overzicht.`,
         en: `This report shows the first ${rows.length} rows; narrow the filters for the full picture.` }]
    : [];

  return { data: { columns, rows, summary, notes }, truncated: result.truncated };
}
