import type { ColumnType } from '@/lib/kfcReportColumns';

/*
 * The report builder's catalogue: client-safe metadata only (no database
 * access, no server-only import), so it can be imported by the builder page,
 * its client component and the chatbot tool's schema alike.
 *
 * One dataset maps to one kfc_rf_* fact view of migration 0166. A field's
 * `key` is the view's own column name — kfc_report_query (0166) validates it
 * against pg_attribute again server-side, so this file only has to agree
 * with the migration, never police it.
 *
 * Dimension names are shared across datasets where the idea is the same
 * (day, article_code, category, supplier, document, …), but a dataset only
 * lists the fields its own view actually has.
 */

export type Agg = 'sum' | 'count' | 'count_distinct' | 'avg' | 'min' | 'max';
export type FilterOp = 'eq' | 'neq' | 'gte' | 'lte' | 'between' | 'in' | 'contains' | 'is_null';
export type Grain = 'day' | 'week' | 'month' | 'quarter' | 'year';
export type DatasetId = 'sales' | 'purchases' | 'moves' | 'stock' | 'costs' | 'open_items';

export interface ReportField {
  key: string;
  nl: string;
  en: string;
  type: ColumnType;
  kind: 'dim' | 'measure';
  money?: boolean;
  /** Measures only: the aggregate the builder pre-selects for this field. */
  defaultAgg?: Agg;
}

export interface Dataset {
  id: DatasetId;
  nl: string;
  en: string;
  /** The field kfc_report_query groups the date range and date grain on; absent = no date filter (stock). */
  dateField?: string;
  fields: ReportField[];
}

const d = (key: string, nl: string, en: string, type: ColumnType, extra: Partial<ReportField> = {}): ReportField =>
  ({ key, nl, en, type, kind: 'dim', ...extra });
const m = (key: string, nl: string, en: string, type: ColumnType, defaultAgg: Agg = 'sum', extra: Partial<ReportField> = {}): ReportField =>
  ({ key, nl, en, type, kind: 'measure', defaultAgg, money: type === 'money', ...extra });

export const DATASETS: Dataset[] = [
  {
    id: 'sales', nl: 'Verkoop', en: 'Sales', dateField: 'day',
    fields: [
      d('day', 'Dag', 'Day', 'date'), d('article_code', 'Artikel', 'Item', 'code'), d('article', 'Naam', 'Name', 'text'),
      d('sku', 'SKU', 'SKU', 'text'), d('category', 'Categorie', 'Category', 'text'), d('channel', 'Kanaal', 'Channel', 'badge'),
      d('shop', 'Webshop', 'Web shop', 'text'), d('document', 'Document', 'Document', 'text'), d('warehouse', 'Magazijn', 'Warehouse', 'text'),
      d('bin', 'Lade', 'Bin', 'text'), d('customer', 'Klant', 'Customer', 'text'), d('customer_type', 'Klanttype', 'Customer type', 'badge'),
      d('country', 'Land', 'Country', 'text'), d('register', 'Kassa', 'Register', 'text'), d('supplier_last', 'Leverancier (laatst)', 'Supplier (last)', 'text'),
      m('quantity', 'Aantal', 'Units', 'int'), m('revenue_cents', 'Omzet excl. btw', 'Revenue excl. VAT', 'money'),
      m('cost_cents', 'Kostprijs', 'Cost', 'money'), m('profit_cents', 'Brutowinst', 'Gross profit', 'money'),
    ],
  },
  {
    id: 'purchases', nl: 'Inkoop', en: 'Purchases', dateField: 'day',
    fields: [
      d('day', 'Besteldatum', 'Order date', 'date'), d('article_code', 'Artikel', 'Item', 'code'), d('article', 'Naam', 'Name', 'text'),
      d('sku', 'SKU', 'SKU', 'text'), d('category', 'Categorie', 'Category', 'text'), d('supplier', 'Leverancier', 'Supplier', 'text'),
      d('document', 'Document', 'Document', 'text'), d('kind', 'Soort', 'Kind', 'badge'),
      m('ordered', 'Bestelde aantal', 'Ordered', 'int'), m('received', 'Ontvangen aantal', 'Received', 'int'),
      m('invoiced_qty', 'Gefactureerd aantal', 'Invoiced qty', 'int'), m('ordered_cents', 'Bestelwaarde', 'Ordered value', 'money'),
      m('received_cents', 'Ontvangen waarde', 'Received value', 'money'), m('landed_cents', 'Kostprijs (landed)', 'Landed cost', 'money'),
      m('variance_cents', 'Prijsverschil', 'Price variance', 'money'),
    ],
  },
  {
    id: 'moves', nl: 'Voorraadmutaties', en: 'Stock movements', dateField: 'day',
    fields: [
      d('day', 'Dag', 'Day', 'date'), d('article_code', 'Artikel', 'Item', 'code'), d('article', 'Naam', 'Name', 'text'),
      d('sku', 'SKU', 'SKU', 'text'), d('category', 'Categorie', 'Category', 'text'), d('reason', 'Soort', 'Type', 'badge'),
      d('warehouse', 'Magazijn', 'Warehouse', 'text'), d('bin', 'Lade', 'Bin', 'text'), d('supplier', 'Leverancier', 'Supplier', 'text'),
      d('shop', 'Webshop', 'Web shop', 'text'), d('document', 'Document', 'Document', 'text'), d('customer', 'Klant', 'Customer', 'text'),
      m('qty_in', 'In', 'In', 'int'), m('qty_out', 'Uit', 'Out', 'int'), m('value_cents', 'Waarde', 'Value', 'money'),
    ],
  },
  {
    id: 'stock', nl: 'Voorraad', en: 'Stock',
    fields: [
      d('article_code', 'Artikel', 'Item', 'code'), d('article', 'Naam', 'Name', 'text'), d('sku', 'SKU', 'SKU', 'text'),
      d('category', 'Categorie', 'Category', 'text'), d('warehouse', 'Magazijn', 'Warehouse', 'text'), d('bin', 'Lade', 'Bin', 'text'),
      m('quantity', 'Aantal', 'Qty', 'int'), m('value_cents', 'Waarde', 'Value', 'money'),
      m('days_since_sale', 'Dagen sinds verkoop', 'Days since sale', 'days', 'avg'),
    ],
  },
  {
    id: 'costs', nl: 'Kosten', en: 'Costs', dateField: 'day',
    fields: [
      d('day', 'Dag', 'Day', 'date'), d('category', 'Categorie', 'Category', 'text'), d('supplier', 'Leverancier', 'Supplier', 'text'),
      d('status', 'Status', 'Status', 'badge'), d('document', 'Document', 'Document', 'text'),
      m('amount_cents', 'Bedrag (incl. btw)', 'Amount (incl. VAT)', 'money'),
    ],
  },
  {
    id: 'open_items', nl: 'Openstaande posten', en: 'Open items', dateField: 'day',
    fields: [
      d('kind', 'Soort', 'Kind', 'badge'), d('party', 'Partij', 'Party', 'text'), d('document', 'Document', 'Document', 'text'),
      d('day', 'Boekdatum', 'Entry date', 'date'), d('due_date', 'Vervaldatum', 'Due date', 'date'), d('age_bucket', 'Ouderdom', 'Age', 'badge'),
      m('open_cents', 'Openstaand', 'Open amount', 'money'), m('days_overdue', 'Dagen vervallen', 'Days overdue', 'days', 'avg'),
    ],
  },
];

export const datasetMeta = (id: string) => DATASETS.find((ds) => ds.id === id);
export const fieldMeta = (datasetId: string, key: string) => datasetMeta(datasetId)?.fields.find((f) => f.key === key);

export const AGGS: { id: Agg; nl: string; en: string }[] = [
  { id: 'sum', nl: 'Som', en: 'Sum' }, { id: 'count', nl: 'Aantal', en: 'Count' },
  { id: 'count_distinct', nl: 'Aantal unieke', en: 'Distinct count' }, { id: 'avg', nl: 'Gemiddelde', en: 'Average' },
  { id: 'min', nl: 'Minimum', en: 'Minimum' }, { id: 'max', nl: 'Maximum', en: 'Maximum' },
];

export const FILTER_OPS: { id: FilterOp; nl: string; en: string }[] = [
  { id: 'eq', nl: 'is', en: 'is' }, { id: 'neq', nl: 'is niet', en: 'is not' },
  { id: 'gte', nl: '≥', en: '≥' }, { id: 'lte', nl: '≤', en: '≤' }, { id: 'between', nl: 'tussen', en: 'between' },
  { id: 'in', nl: 'is één van', en: 'is one of' }, { id: 'contains', nl: 'bevat', en: 'contains' }, { id: 'is_null', nl: 'is leeg', en: 'is empty' },
];

export const GRAINS: { id: Grain; nl: string; en: string }[] = [
  { id: 'day', nl: 'Dag', en: 'Day' }, { id: 'week', nl: 'Week', en: 'Week' }, { id: 'month', nl: 'Maand', en: 'Month' },
  { id: 'quarter', nl: 'Kwartaal', en: 'Quarter' }, { id: 'year', nl: 'Jaar', en: 'Year' },
];

/** kfc_rf_sales.channel's values (kfc_sales_lines, 0131/0164/0165): display labels for the builder's table and chart. */
export const CHANNELS: { id: string; nl: string; en: string }[] = [
  { id: 'webshop', nl: 'Webshop', en: 'Web shop' }, { id: 'kassa', nl: 'Kassa', en: 'Till' },
  { id: 'factuur', nl: 'Factuur', en: 'Invoice' }, { id: 'werkplaats', nl: 'Werkplaats', en: 'Workshop' },
  { id: 'overig', nl: 'Handmatig', en: 'Manual' },
];
export const channelLabel = (value: string, english = false) => {
  const found = CHANNELS.find((c) => c.id === value);
  return found ? (english ? found.en : found.nl) : value;
};

export interface ReportTemplate {
  id: string;
  nl: string;
  en: string;
  spec: {
    dataset: DatasetId;
    group_by: string[];
    grain?: Grain;
    measures: { field: string; agg: Agg; label?: string }[];
    filters?: { field: string; op: FilterOp; value: unknown }[];
  };
}

/** Ten ready-made reports the office never has to build from scratch. */
export const TEMPLATES: ReportTemplate[] = [
  { id: 'sales_by_customer', nl: 'Verkoop per klant', en: 'Sales by customer',
    spec: { dataset: 'sales', group_by: ['customer'], measures: [{ field: 'revenue_cents', agg: 'sum' }, { field: 'cost_cents', agg: 'sum' }, { field: 'quantity', agg: 'sum' }] } },
  { id: 'sales_by_channel_month', nl: 'Verkoop per kanaal per maand', en: 'Sales by channel per month',
    spec: { dataset: 'sales', group_by: ['channel', 'day'], grain: 'month', measures: [{ field: 'revenue_cents', agg: 'sum' }, { field: 'quantity', agg: 'sum' }] } },
  { id: 'margin_by_article', nl: 'Marge per artikel', en: 'Margin by item',
    spec: { dataset: 'sales', group_by: ['article_code'], measures: [{ field: 'revenue_cents', agg: 'sum' }, { field: 'cost_cents', agg: 'sum' }] } },
  { id: 'purchases_by_supplier', nl: 'Inkoop per leverancier', en: 'Purchases by supplier',
    spec: { dataset: 'purchases', group_by: ['supplier'], measures: [{ field: 'landed_cents', agg: 'sum' }, { field: 'invoiced_qty', agg: 'sum' }] } },
  { id: 'stock_value_by_warehouse', nl: 'Voorraadwaarde per magazijn', en: 'Stock value by warehouse',
    spec: { dataset: 'stock', group_by: ['warehouse'], measures: [{ field: 'value_cents', agg: 'sum' }, { field: 'quantity', agg: 'sum' }] } },
  { id: 'costs_by_category_month', nl: 'Kosten per categorie per maand', en: 'Costs by category per month',
    spec: { dataset: 'costs', group_by: ['category', 'day'], grain: 'month', measures: [{ field: 'amount_cents', agg: 'sum' }] } },
  { id: 'open_receivables', nl: 'Openstaande debiteuren', en: 'Open receivables',
    spec: { dataset: 'open_items', group_by: ['party'], measures: [{ field: 'open_cents', agg: 'sum' }], filters: [{ field: 'kind', op: 'eq', value: 'debiteur' }] } },
  { id: 'open_payables', nl: 'Openstaande crediteuren', en: 'Open payables',
    spec: { dataset: 'open_items', group_by: ['party'], measures: [{ field: 'open_cents', agg: 'sum' }], filters: [{ field: 'kind', op: 'eq', value: 'crediteur' }] } },
  { id: 'stock_movements_by_article', nl: 'Voorraadmutaties per artikel', en: 'Stock movements by item',
    spec: { dataset: 'moves', group_by: ['article_code'], measures: [{ field: 'qty_in', agg: 'sum' }, { field: 'qty_out', agg: 'sum' }] } },
  { id: 'sales_by_country', nl: 'Verkoop per land', en: 'Sales by country',
    spec: { dataset: 'sales', group_by: ['country'], measures: [{ field: 'revenue_cents', agg: 'sum' }, { field: 'quantity', agg: 'sum' }] } },
];

export const templateMeta = (id: string) => TEMPLATES.find((t) => t.id === id);
