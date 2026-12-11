import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { INVOICE_ORDER_NOTE, StockError, orderForPurchaseInvoice } from '@/lib/kfcInventory';
import { fetchAll } from '@/lib/kfcOrders';
import type { CrmUser } from '@/lib/crmSession';
import type { ChargeBasis } from '@/lib/landedCost';

/*
 * Purchase invoices with lines (inkoopfacturen, migration 0149).
 *
 * A draft is a header (supplier, number, date, total incl. btw, btw) plus lines
 * (article, quantity, line total excl. btw, optionally tied to a purchase order
 * line; or a 'charge' such as freight). Confirming books the crediteur entry,
 * matches each line to its receipts and corrects the article's average cost:
 * all of that happens in one database function, never here. Everything in this
 * file carries prices: callers are office only.
 *
 * 0150: amounts are entered in the invoice currency with its rate (units per
 * 1 EUR); the database keeps both and books in euro. Charge lines (freight,
 * duty, a discount) are spread over the goods lines at confirm: the line's
 * unit_cost_cents is then the landed cost, goods_unit_cost_cents the price
 * without charges. A cost invoice (forwarder, customs: charge lines only)
 * names earlier confirmed invoices as targets and is spread over their goods
 * lines: the allocations.
 */

const db = () => createSupabaseAdminClient();
const num = (value: unknown) => Number(value ?? 0);
const numOrNull = (value: unknown) => (value == null ? null : Number(value));
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const isoDate = (value: string | null | undefined) => !value || /^\d{4}-\d{2}-\d{2}$/.test(value);

export type PurchaseInvoiceStatus = 'draft' | 'confirmed' | 'cancelled';
export type FxSource = 'none' | 'ecb' | 'manual';

export interface PurchaseInvoice {
  id: string; supplier_id: string; supplier_name: string; invoice_ref: string; invoice_date: string; due_date: string | null;
  /** Euro (the ledger amount). The invoice as printed, in its own currency: doc_total_cents / doc_vat_cents (0150). */
  total_cents: number; vat_cents: number; status: PurchaseInvoiceStatus; note: string | null;
  currency: string; fx_rate: number; fx_rate_date: string | null; fx_source: FxSource;
  doc_total_cents: number; doc_vat_cents: number; charge_basis: ChargeBasis;
  ledger_entry_id: number | null; ledger_posted: boolean; created_at: string; confirmed_at: string | null;
  cancelled_at: string | null; cancel_note: string | null;
  /** Summed over the lines and, for a cost invoice, its allocations (0 until confirmed): what went into the average, and what stayed on units already gone. */
  lines: number; stock_adjust_cents: number; variance_cents: number;
}

export interface PurchaseInvoiceLine {
  line_id: string; line_no: number; kind: 'goods' | 'charge'; po_line_id: string | null; po_id: string | null;
  article_code: string | null; article_name: string | null; sku: string | null; description: string | null;
  quantity: number; line_total_cents: number; unit_cost_cents: number;
  /** In the invoice currency; the euro charge share written at confirm; the euro unit price without charges. */
  doc_total_cents: number; allocated_charge_cents: number; goods_unit_cost_cents: number;
  /** Order side of the three-way match; null on a line without an order. */
  ordered: number | null; received: number | null; invoiced_elsewhere: number; order_unit_cost_cents: number | null;
  revalued_qty: number; cost_delta_cents: number; stock_adjust_cents: number; variance_cents: number;
}

/** One share of a cost invoice on a goods line of an earlier invoice (0150). */
export interface PurchaseInvoiceAllocation {
  id: number; charge_invoice_id: string; charge_ref: string; charge_status: PurchaseInvoiceStatus;
  target_invoice_id: string; target_ref: string; target_line_id: string; article_code: string | null; article_name: string | null; sku: string | null;
  quantity: number; amount_cents: number; received_units: number; stock_adjust_cents: number; variance_cents: number;
}

/** A confirmed invoice with goods lines that a cost invoice can be spread over. */
export interface ChargeTarget {
  id: string; supplier_name: string; invoice_ref: string; invoice_date: string; goods_cents: number; pieces: number;
  lines: { line_id: string; line_no: number; po_id: string | null; article_code: string; sku: string | null; article_name: string | null; quantity: number; line_total_cents: number }[];
}

/** A non-stock expense booked on a purchase order (0128): the same freight must not be booked both ways. */
export interface OrderExpense { id: string; purchase_order_id: string; description: string; amount_cents: number; date_incurred: string }

/** An order line the supplier can still bill: what the invoice editor offers. */
export interface BillableOrderLine {
  po_line_id: string; po_id: string; order_date: string; order_status: string; invoice_ref: string | null;
  article_code: string; article_name: string; sku: string;
  ordered: number; received: number; invoiced: number; unit_cost_cents: number | null;
}

export interface PurchaseInvoiceDraft {
  id?: string | null; supplier: string; invoice_ref: string; invoice_date?: string | null; due_date?: string | null;
  /** In the invoice currency. */
  total_cents: number; vat_cents: number; note?: string | null;
  currency?: string; fx_rate?: number; fx_rate_date?: string | null; fx_source?: FxSource; charge_basis?: ChargeBasis;
  /** A cost invoice: the earlier confirmed invoices it is spread over (charge lines only then). */
  targets?: string[];
  lines: { kind: 'goods' | 'charge'; po_line_id?: string | null; article_code?: string | null; description?: string | null; quantity: number; line_total_cents: number }[];
}

/** A line as kfc_save_purchase_invoice takes it. */
type SaveLine = { kind: 'goods' | 'charge'; po_line_id: string | null; article_code: string | null; description: string | null; quantity: number; line_total_cents: number };

const ERRORS: Record<string, [string, number]> = {
  KFC_INVOICE_REF: ['Vul het factuurnummer van de leverancier in (max. 80 tekens).', 400],
  KFC_BAD_AMOUNT: ['Controleer het totaal en het btw-bedrag.', 400],
  KFC_INVOICE_NO_LINES: ['Voeg minstens één regel toe.', 400],
  KFC_NO_SUPPLIER: ['Leverancier niet gevonden.', 404],
  KFC_NO_PURCHASE_INVOICE: ['Inkoopfactuur niet gevonden.', 404],
  KFC_INVOICE_NOT_DRAFT: ['Deze inkoopfactuur is al geboekt of geannuleerd en kan niet meer gewijzigd worden.', 409],
  KFC_DUPLICATE_INVOICE: ['Er bestaat al een inkoopfactuur met dit nummer voor deze leverancier.', 409],
  KFC_BAD_INVOICE_LINE: ['Controleer de regels: artikel, aantal en bedrag. Een inkoopregel mag maar één keer op de factuur staan.', 400],
  KFC_NO_PO_LINE: ['Een inkoopregel op deze factuur bestaat niet meer.', 404],
  KFC_PO_SUPPLIER: ['Een inkoopregel hoort bij een andere leverancier.', 409],
  KFC_PO_CANCELLED: ['Een inkoopregel hoort bij een geannuleerde inkooporder.', 409],
  KFC_INVOICE_TOTAL_MISMATCH: ['De regels (excl. btw) plus de btw zijn niet gelijk aan het factuurtotaal.', 409],
  KFC_INVOICE_LEDGER_MISMATCH: ['Dit factuurnummer is al bij de crediteur geboekt met een ander bedrag. Boek die boeking eerst tegen, of corrigeer het totaal.', 409],
  KFC_OVER_INVOICED: ['Er wordt meer gefactureerd dan besteld en ontvangen is. Controleer het aantal.', 409],
  KFC_CANCEL_NOTE_REQUIRED: ['Geef een reden voor het annuleren.', 400],
  KFC_BAD_CHARGE_INVOICE: ['Een kostenfactuur over eerdere facturen heeft alleen kostenregels, wordt naar waarde of naar aantal verdeeld en verwijst naar andere geboekte facturen met artikelen.', 409],
  KFC_INVOICE_HAS_CHARGES: ['Op deze factuur zijn kosten van een andere factuur verdeeld. Annuleer eerst die kostenfactuur.', 409],
  KFC_FX_RATE: ['Vul bij een vreemde valuta de wisselkoers (per 1 euro) en de koersdatum in. Bij euro is de koers 1.', 400],
  KFC_PERIOD_LOCKED: ['Deze periode is afgesloten. Boek op een latere datum of laat de eigenaar de periode heropenen.', 409],
};

function invoiceError(error: { message: string; code?: string }, fallback: string): StockError {
  for (const [code, [text, status]] of Object.entries(ERRORS)) if (error.message.includes(code)) return new StockError(text, status);
  // The tables, views and functions of 0149 are missing until the migration ran on this database.
  if (error.code === 'PGRST202' || error.code === 'PGRST205' || error.code === '42P01' || /does not exist|schema cache/i.test(error.message)) {
    return new StockError('Inkoopfacturen met regels zijn hier nog niet beschikbaar. Staat migratie 0149 op deze database?', 503);
  }
  return new StockError(`${fallback}: ${error.message}`, 500);
}

const HEADER = 'id, supplier_id, invoice_ref, invoice_date, due_date, total_cents, vat_cents, currency, fx_rate, fx_rate_date, fx_source, doc_total_cents, doc_vat_cents, charge_basis, status, note, ledger_entry_id, ledger_posted, created_at, confirmed_at, cancelled_at, cancel_note, kfc_suppliers (name), '
  // FK hints (0150): kfc_purchase_invoice_allocations links invoices and lines too, which PostgREST could take as a second path.
  + 'kfc_purchase_invoice_lines!kfc_purchase_invoice_lines_invoice_id_fkey (stock_adjust_cents, variance_cents), '
  + 'kfc_purchase_invoice_allocations!kfc_purchase_invoice_allocations_charge_invoice_id_fkey (stock_adjust_cents, variance_cents)';

function toInvoice(row: Record<string, unknown>): PurchaseInvoice {
  type Effect = { stock_adjust_cents: unknown; variance_cents: unknown };
  const lines = (row.kfc_purchase_invoice_lines as Effect[] | null) ?? [];
  // A cost invoice (0150) corrects the cost through its allocations on other invoices' lines.
  const effects = [...lines, ...((row.kfc_purchase_invoice_allocations as Effect[] | null) ?? [])];
  return {
    id: row.id as string, supplier_id: row.supplier_id as string, supplier_name: (row.kfc_suppliers as { name: string } | null)?.name ?? '',
    invoice_ref: row.invoice_ref as string, invoice_date: row.invoice_date as string, due_date: (row.due_date as string) ?? null,
    total_cents: num(row.total_cents), vat_cents: num(row.vat_cents), status: row.status as PurchaseInvoiceStatus, note: (row.note as string) ?? null,
    currency: (row.currency as string) ?? 'EUR', fx_rate: row.fx_rate == null ? 1 : Number(row.fx_rate), fx_rate_date: (row.fx_rate_date as string) ?? null,
    fx_source: (row.fx_source as FxSource) ?? 'none', doc_total_cents: num(row.doc_total_cents ?? row.total_cents), doc_vat_cents: num(row.doc_vat_cents ?? row.vat_cents),
    charge_basis: (row.charge_basis as ChargeBasis) ?? 'value',
    ledger_entry_id: numOrNull(row.ledger_entry_id), ledger_posted: row.ledger_posted === true, created_at: row.created_at as string,
    confirmed_at: (row.confirmed_at as string) ?? null, cancelled_at: (row.cancelled_at as string) ?? null, cancel_note: (row.cancel_note as string) ?? null,
    lines: lines.length,
    stock_adjust_cents: Math.round(effects.reduce((sum, line) => sum + num(line.stock_adjust_cents), 0)),
    variance_cents: Math.round(effects.reduce((sum, line) => sum + num(line.variance_cents), 0)),
  };
}

/** Newest first; one supplier when given. */
export async function listPurchaseInvoices(supplier?: string): Promise<PurchaseInvoice[]> {
  let query = db().from('kfc_purchase_invoices').select(HEADER).order('invoice_date', { ascending: false }).order('created_at', { ascending: false }).limit(500);
  if (supplier) query = query.eq('supplier_id', supplier);
  const { data, error } = await query;
  if (error) throw invoiceError(error, 'Inkoopfacturen lezen mislukt');
  return (data ?? []).map((row) => toInvoice(row as unknown as Record<string, unknown>));
}

export interface PurchaseInvoiceDetail {
  invoice: PurchaseInvoice; lines: PurchaseInvoiceLine[];
  /** A cost invoice: its targets, and (once confirmed) what it put on their lines. */
  targets: string[]; allocations: PurchaseInvoiceAllocation[];
  /** A goods invoice: what cost invoices put on its lines (confirmed and cancelled ones). */
  received: PurchaseInvoiceAllocation[];
}

export async function getPurchaseInvoice(id: string): Promise<PurchaseInvoiceDetail | null> {
  if (!uuid.test(id)) return null;
  const [header, match] = await Promise.all([
    db().from('kfc_purchase_invoices').select(HEADER).eq('id', id).maybeSingle(),
    db().from('kfc_purchase_invoice_match').select('*').eq('invoice_id', id).order('line_no'),
  ]);
  if (header.error) throw invoiceError(header.error, 'Inkoopfactuur lezen mislukt');
  if (match.error) throw invoiceError(match.error, 'Inkoopfactuur lezen mislukt');
  if (!header.data) return null;
  const lines = (match.data ?? []).map((row): PurchaseInvoiceLine => ({
    line_id: row.line_id, line_no: row.line_no, kind: row.kind, po_line_id: row.po_line_id ?? null, po_id: row.po_id ?? null,
    article_code: row.article_code ?? null, article_name: row.article_name ?? null, sku: row.sku ?? null, description: row.description ?? null,
    quantity: num(row.quantity), line_total_cents: num(row.line_total_cents), unit_cost_cents: num(row.unit_cost_cents),
    doc_total_cents: num(row.doc_total_cents ?? row.line_total_cents), allocated_charge_cents: num(row.allocated_charge_cents),
    goods_unit_cost_cents: num(row.goods_unit_cost_cents ?? row.unit_cost_cents),
    ordered: numOrNull(row.ordered), received: numOrNull(row.received), invoiced_elsewhere: num(row.invoiced_elsewhere),
    order_unit_cost_cents: numOrNull(row.order_unit_cost_cents), revalued_qty: num(row.revalued_qty),
    cost_delta_cents: num(row.cost_delta_cents), stock_adjust_cents: num(row.stock_adjust_cents), variance_cents: num(row.variance_cents),
  }));
  const [targets, given, got] = await Promise.all([
    db().from('kfc_purchase_invoice_charge_targets').select('target_invoice_id').eq('charge_invoice_id', id),
    db().from('kfc_purchase_invoice_allocations').select('*').eq('charge_invoice_id', id).order('id'),
    lines.length ? db().from('kfc_purchase_invoice_allocations').select('*').in('target_line_id', lines.map((line) => line.line_id)).order('id') : Promise.resolve({ data: [], error: null }),
  ]);
  for (const result of [targets, given, got]) if (result.error) throw invoiceError(result.error, 'Inkoopfactuur lezen mislukt');
  const [allocations, received] = await describeAllocations([given.data ?? [], got.data ?? []]);
  return {
    invoice: toInvoice(header.data as unknown as Record<string, unknown>), lines,
    targets: (targets.data ?? []).map((row) => row.target_invoice_id as string), allocations, received,
  };
}

/** Allocation rows with the invoice numbers and the article of the line they went to. */
async function describeAllocations(sets: Record<string, unknown>[][]): Promise<PurchaseInvoiceAllocation[][]> {
  const rows = sets.flat();
  if (!rows.length) return sets.map(() => []);
  const lineIds = [...new Set(rows.map((row) => row.target_line_id as string))];
  const match = await db().from('kfc_purchase_invoice_match').select('line_id, invoice_id, article_code, article_name, sku, quantity').in('line_id', lineIds);
  if (match.error) throw invoiceError(match.error, 'Inkoopfactuur lezen mislukt');
  const line = new Map((match.data ?? []).map((row) => [row.line_id as string, row]));
  const invoiceIds = [...new Set([...rows.map((row) => row.charge_invoice_id as string), ...(match.data ?? []).map((row) => row.invoice_id as string)])];
  const heads = await db().from('kfc_purchase_invoices').select('id, invoice_ref, status').in('id', invoiceIds);
  if (heads.error) throw invoiceError(heads.error, 'Inkoopfactuur lezen mislukt');
  const head = new Map((heads.data ?? []).map((row) => [row.id as string, row]));
  return sets.map((set) => set.map((row): PurchaseInvoiceAllocation => {
    const target = line.get(row.target_line_id as string);
    const charge = head.get(row.charge_invoice_id as string);
    return {
      id: num(row.id), charge_invoice_id: row.charge_invoice_id as string, charge_ref: (charge?.invoice_ref as string) ?? '',
      charge_status: (charge?.status as PurchaseInvoiceStatus) ?? 'draft',
      target_invoice_id: (target?.invoice_id as string) ?? '', target_ref: (head.get(target?.invoice_id as string)?.invoice_ref as string) ?? '',
      target_line_id: row.target_line_id as string, article_code: (target?.article_code as string) ?? null,
      article_name: (target?.article_name as string) ?? null, sku: (target?.sku as string) ?? null, quantity: num(target?.quantity),
      amount_cents: num(row.amount_cents), received_units: num(row.received_units),
      stock_adjust_cents: num(row.stock_adjust_cents), variance_cents: num(row.variance_cents),
    };
  }));
}

/** Confirmed invoices of the last 120 days that have goods lines: what a cost invoice can be spread over. Newest first. */
export async function chargeTargets(): Promise<ChargeTarget[]> {
  const since = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);
  const heads = await db().from('kfc_purchase_invoices').select('id, invoice_ref, invoice_date, kfc_suppliers (name)')
    .eq('status', 'confirmed').gte('invoice_date', since).order('invoice_date', { ascending: false }).order('created_at', { ascending: false }).limit(300);
  if (heads.error) throw invoiceError(heads.error, 'Inkoopfacturen lezen mislukt');
  const rows = (heads.data ?? []) as unknown as { id: string; invoice_ref: string; invoice_date: string; kfc_suppliers: { name: string } | null }[];
  if (!rows.length) return [];
  const lines = await fetchAll<Record<string, unknown>>((a, b) => db().from('kfc_purchase_invoice_match')
    .select('line_id, invoice_id, line_no, po_id, article_code, sku, article_name, quantity, line_total_cents')
    .in('invoice_id', rows.map((row) => row.id)).eq('kind', 'goods').order('line_id').range(a, b) as unknown as PromiseLike<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>);
  const byInvoice = new Map<string, ChargeTarget['lines']>();
  for (const line of lines) {
    const list = byInvoice.get(line.invoice_id as string) ?? [];
    list.push({
      line_id: line.line_id as string, line_no: num(line.line_no), po_id: (line.po_id as string) ?? null, article_code: line.article_code as string,
      sku: (line.sku as string) ?? null, article_name: (line.article_name as string) ?? null, quantity: num(line.quantity), line_total_cents: num(line.line_total_cents),
    });
    byInvoice.set(line.invoice_id as string, list);
  }
  return rows.filter((row) => byInvoice.has(row.id)).map((row) => {
    const goods = byInvoice.get(row.id)!.sort((a, b) => a.line_no - b.line_no);
    return {
      id: row.id, supplier_name: row.kfc_suppliers?.name ?? '', invoice_ref: row.invoice_ref, invoice_date: row.invoice_date,
      goods_cents: goods.reduce((sum, line) => sum + line.line_total_cents, 0), pieces: goods.reduce((sum, line) => sum + line.quantity, 0), lines: goods,
    };
  });
}

/** Non-stock expenses booked on these purchase orders (0128). */
export async function orderExpenses(orderIds: string[]): Promise<OrderExpense[]> {
  const ids = [...new Set(orderIds.filter((id) => uuid.test(id)))].slice(0, 500);
  if (!ids.length) return [];
  const { data, error } = await db().from('expenses').select('id, purchase_order_id, description, amount, date_incurred').in('purchase_order_id', ids);
  if (error) throw invoiceError(error, 'Uitgaven lezen mislukt');
  return (data ?? []).map((row) => ({
    id: row.id as string, purchase_order_id: row.purchase_order_id as string, description: (row.description as string) ?? '',
    amount_cents: Math.round(Number(row.amount ?? 0) * 100), date_incurred: row.date_incurred as string,
  }));
}

/** Order lines of this supplier that an invoice can still bill (ordered or received more than invoiced so far), newest order first. */
export async function billableOrderLines(supplier: string): Promise<BillableOrderLine[]> {
  if (!uuid.test(supplier)) throw new StockError('Kies een leverancier.');
  const orders = await db().from('kfc_purchase_orders')
    .select('id, status, created_at, ordered_at, invoice_ref, kfc_purchase_order_lines (id, article_code, quantity, received, unit_cost_cents, kfc_articles (name, sku))')
    .eq('supplier_id', supplier).neq('status', 'cancelled').order('created_at', { ascending: false }).limit(200);
  if (orders.error) throw invoiceError(orders.error, 'Inkooporders lezen mislukt');
  type Row = { id: string; status: string; created_at: string; ordered_at: string | null; invoice_ref: string | null;
    kfc_purchase_order_lines: { id: string; article_code: string; quantity: number; received: number; unit_cost_cents: number | null; kfc_articles: { name: string; sku: string } | null }[] | null };
  const rows = (orders.data ?? []) as unknown as Row[];
  if (!rows.length) return [];
  // Confirmed invoice quantities for these orders' lines; paged, a supplier can have thousands of lines over the years.
  const billed = await fetchAll<{ po_line_id: string; quantity: number }>((a, b) => db().from('kfc_purchase_invoice_lines')
    .select('po_line_id, quantity, kfc_purchase_invoices!kfc_purchase_invoice_lines_invoice_id_fkey!inner (status, supplier_id)')
    .eq('kfc_purchase_invoices.status', 'confirmed').eq('kfc_purchase_invoices.supplier_id', supplier).not('po_line_id', 'is', null)
    .order('id').range(a, b) as unknown as PromiseLike<{ data: { po_line_id: string; quantity: number }[] | null; error: { message: string } | null }>);
  const invoiced = new Map<string, number>();
  for (const line of billed) invoiced.set(line.po_line_id, (invoiced.get(line.po_line_id) ?? 0) + num(line.quantity));
  const out: BillableOrderLine[] = [];
  for (const order of rows) {
    for (const line of order.kfc_purchase_order_lines ?? []) {
      const done = invoiced.get(line.id) ?? 0;
      if (Math.max(line.quantity, line.received) - done <= 0) continue;
      out.push({
        po_line_id: line.id, po_id: order.id, order_date: (order.ordered_at ?? order.created_at).slice(0, 10), order_status: order.status,
        invoice_ref: order.invoice_ref ?? null, article_code: line.article_code, article_name: line.kfc_articles?.name ?? line.article_code,
        sku: line.kfc_articles?.sku ?? '', ordered: line.quantity, received: line.received, invoiced: done, unit_cost_cents: line.unit_cost_cents,
      });
    }
  }
  return out;
}

export interface ReceivedNotInvoiced {
  po_line_id: string; po_id: string; supplier_id: string | null; supplier_name: string; status: string; article_code: string; article_name: string; sku: string;
  ordered: number; received: number; invoiced: number; open_quantity: number; unit_cost_cents: number | null; last_receipt_at: string | null; total_only_invoice: boolean;
}

/** Received on an order, not yet billed by an invoice with lines: the list to chase (and the receipts without a price). */
export async function receivedNotInvoiced(): Promise<ReceivedNotInvoiced[]> {
  try {
    return await fetchAll<ReceivedNotInvoiced>((a, b) => db().from('kfc_received_not_invoiced').select('*')
      .order('last_receipt_at', { ascending: false, nullsFirst: false }).order('po_line_id').range(a, b));
  } catch (cause) {
    throw invoiceError({ message: cause instanceof Error ? cause.message : String(cause) }, 'Lijst lezen mislukt');
  }
}

export interface InvoiceStepperCounts { deviationsOpen: number; drawersOpen: number }

/**
 * Data for the booked-invoice stepper (owner UX: invoice -> receiving ->
 * deviations -> post-receipt counts, one click each way). Open receipt
 * deviations (0158) on this invoice's purchase orders, and open post-receipt
 * counts (0159) on the drawers its receipts touched. Defensive like
 * kfcPendingCounts.ts: a table not migrated yet on this database reads as
 * zero rather than failing the invoice page.
 */
export async function invoiceStepperCounts(poIds: string[], poLineIds: string[]): Promise<InvoiceStepperCounts> {
  const orders = [...new Set(poIds.filter(Boolean))];
  const lines = [...new Set(poLineIds.filter(Boolean))];
  if (!orders.length) return { deviationsOpen: 0, drawersOpen: 0 };
  try {
    const deviations = await db().from('kfc_receipt_deviations').select('id', { count: 'exact', head: true }).eq('status', 'open').in('order_id', orders);
    const deviationsOpen = deviations.error ? 0 : deviations.count ?? 0;
    let drawersOpen = 0;
    if (lines.length) {
      const moves = await db().from('kfc_stock_moves').select('location_id').eq('reason', 'received').in('purchase_order_line_id', lines);
      const locationIds = [...new Set((moves.data ?? []).map((row) => row.location_id as string | null).filter((id): id is string => !!id))];
      if (locationIds.length) {
        const pending = await db().from('kfc_pending_counts').select('id', { count: 'exact', head: true }).is('done_at', null).in('location_id', locationIds);
        drawersOpen = pending.error ? 0 : pending.count ?? 0;
      }
    }
    return { deviationsOpen, drawersOpen };
  } catch {
    return { deviationsOpen: 0, drawersOpen: 0 };
  }
}

/** Create or replace a draft; returns its id. The lines are replaced as a whole. */
export async function savePurchaseInvoice(input: PurchaseInvoiceDraft, user: CrmUser): Promise<string> {
  if (!uuid.test(input.supplier)) throw new StockError('Kies een leverancier.');
  if (input.id != null && !uuid.test(input.id)) throw new StockError('Ongeldige inkoopfactuur.');
  const ref = input.invoice_ref.trim();
  if (!ref || ref.length > 80) throw new StockError(ERRORS.KFC_INVOICE_REF[0]);
  if (!isoDate(input.invoice_date) || !isoDate(input.due_date)) throw new StockError('Controleer de datum.');
  if (!Number.isSafeInteger(input.total_cents) || input.total_cents <= 0 || input.total_cents > 100_000_000) throw new StockError('Controleer het factuurtotaal.');
  if (!Number.isSafeInteger(input.vat_cents) || input.vat_cents < 0 || input.vat_cents > input.total_cents) throw new StockError('Controleer het btw-bedrag.');
  if (!input.lines.length) throw new StockError(ERRORS.KFC_INVOICE_NO_LINES[0]);
  if (input.lines.length > 500) throw new StockError('Een factuur heeft hier maximaal 500 regels.');
  const currency = (input.currency ?? 'EUR').trim().toUpperCase();
  const rate = currency === 'EUR' ? 1 : Number(input.fx_rate);
  if (!/^[A-Z]{3}$/.test(currency)) throw new StockError(ERRORS.KFC_FX_RATE[0]);
  if (currency !== 'EUR' && (!Number.isFinite(rate) || rate <= 0 || rate === 1 || rate >= 1e10 || !input.fx_rate_date || !isoDate(input.fx_rate_date))) {
    throw new StockError(ERRORS.KFC_FX_RATE[0]);
  }
  const basis: ChargeBasis = input.charge_basis === 'quantity' || input.charge_basis === 'none' ? input.charge_basis : 'value';
  const targets = [...new Set(input.targets ?? [])];
  if (targets.length > 100 || targets.some((target) => !uuid.test(target) || target === input.id)) throw new StockError(ERRORS.KFC_BAD_CHARGE_INVOICE[0]);
  if (targets.length && (basis === 'none' || input.lines.some((line) => line.kind !== 'charge'))) throw new StockError(ERRORS.KFC_BAD_CHARGE_INVOICE[0]);
  const lines: SaveLine[] = input.lines.map((line, index): SaveLine => {
    const where = `Regel ${index + 1}`;
    if (line.kind !== 'goods' && line.kind !== 'charge') throw new StockError(`${where}: onbekend soort regel.`);
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 || line.quantity > 1_000_000) throw new StockError(`${where}: controleer het aantal.`);
    // Only a charge may be negative: a discount.
    const lowest = line.kind === 'charge' ? -100_000_000 : 0;
    if (!Number.isSafeInteger(line.line_total_cents) || line.line_total_cents < lowest || line.line_total_cents > 100_000_000) throw new StockError(`${where}: controleer het bedrag.`);
    const description = line.description?.trim().slice(0, 200) || null;
    if (line.kind === 'charge') {
      if (!description) throw new StockError(`${where}: geef een omschrijving (bijvoorbeeld Verzendkosten).`);
      return { kind: 'charge', po_line_id: null, article_code: null, description, quantity: 1, line_total_cents: line.line_total_cents };
    }
    if (line.po_line_id != null && !uuid.test(line.po_line_id)) throw new StockError(`${where}: ongeldige inkoopregel.`);
    const article = line.article_code?.trim() || null;
    if (!line.po_line_id && (!article || article.length > 80)) throw new StockError(`${where}: kies een artikel.`);
    return { kind: 'goods', po_line_id: line.po_line_id ?? null, article_code: line.po_line_id ? null : article, description, quantity: line.quantity, line_total_cents: line.line_total_cents };
  });

  // Goods without an order become a receipt task for the warehouse: one purchase order for this
  // invoice (orderForPurchaseInvoice), and these lines point at its lines. The invoice is then a
  // normal three-way-match invoice: it never writes stock, the receipt does.
  const adhoc = lines.map((line, index) => ({ line, index })).filter(({ line }) => line.kind === 'goods' && !line.po_line_id);
  let order: Awaited<ReturnType<typeof orderForPurchaseInvoice>> | null = null;
  if (adhoc.length) {
    order = await orderForPurchaseInvoice(input.supplier, ref, adhoc.map(({ line }) => ({
      article_code: line.article_code!, quantity: line.quantity,
      // The order price is in euro; the line total is as printed, in the invoice currency.
      unit_cost_cents: Math.round(line.line_total_cents / rate / line.quantity),
    })), user);
    adhoc.forEach(({ index }, i) => { lines[index] = { ...lines[index], po_line_id: order!.lineIds[i], article_code: null }; });
  }

  const { data, error } = await db().rpc('kfc_save_purchase_invoice', {
    p_id: input.id ?? null, p_supplier: input.supplier, p_invoice_ref: ref, p_invoice_date: input.invoice_date || null, p_due_date: input.due_date || null,
    p_total_cents: input.total_cents, p_vat_cents: input.vat_cents, p_note: input.note?.trim().slice(0, 300) || null, p_lines: lines, p_user: user.id,
    p_currency: currency, p_fx_rate: rate, p_fx_rate_date: currency === 'EUR' ? null : input.fx_rate_date,
    p_fx_source: currency === 'EUR' ? 'none' : input.fx_source === 'ecb' ? 'ecb' : 'manual', p_charge_basis: basis,
    p_targets: targets.length ? targets : null,
  });
  if (error) {
    // The order was made for an invoice that was never saved (a duplicate number, a total that
    // does not add up): take it off the warehouse's list again.
    if (order?.created) await db().from('kfc_purchase_orders').update({ status: 'cancelled' }).eq('id', order.po);
    throw invoiceError(error, 'Opslaan mislukt');
  }
  // Lines of the order the draft no longer bills; the invoice stopped pointing at them just now.
  // A line another invoice still bills trips the foreign key: that line simply stays.
  if (order?.stale.length) await db().from('kfc_purchase_order_lines').delete().eq('received', 0).in('id', order.stale);
  return data as string;
}

export interface ConfirmResult { id: string; already?: boolean; ledger_entry_id?: number; ledger_posted?: boolean; stock_adjust_cents?: number; variance_cents?: number }

/** Book the invoice: crediteur entry, receipt match and cost correction, all or nothing. Safe to call twice. */
export async function confirmPurchaseInvoice(id: string, user: CrmUser): Promise<ConfirmResult> {
  if (!uuid.test(id)) throw new StockError('Ongeldige inkoopfactuur.');
  const { data, error } = await db().rpc('kfc_confirm_purchase_invoice', { p_invoice: id, p_user: user.id });
  if (error) throw invoiceError(error, 'Boeken mislukt');
  return data as ConfirmResult;
}

/** Drop a draft, or undo a confirmed invoice (a reason is required then). */
export async function cancelPurchaseInvoice(id: string, user: CrmUser, note?: string | null): Promise<void> {
  if (!uuid.test(id)) throw new StockError('Ongeldige inkoopfactuur.');
  const orders = await invoiceOwnOrders(id);
  const { error } = await db().rpc('kfc_cancel_purchase_invoice', { p_invoice: id, p_user: user.id, p_note: note?.trim().slice(0, 300) || null });
  if (error) throw invoiceError(error, 'Annuleren mislukt');
  // The receipt task goes with the invoice, as long as the warehouse has not booked anything on it.
  if (orders.length) await db().from('kfc_purchase_orders').update({ status: 'cancelled' }).in('id', orders).eq('status', 'ordered');
}

/**
 * The purchase orders this invoice made itself (orderForPurchaseInvoice) and on which nothing has
 * been received yet. Read before the invoice is cancelled: its lines are the way to them.
 */
async function invoiceOwnOrders(id: string): Promise<string[]> {
  const lines = await db().from('kfc_purchase_invoice_lines').select('po_line_id').eq('invoice_id', id).not('po_line_id', 'is', null);
  if (lines.error || !lines.data?.length) return [];
  const poLines = await db().from('kfc_purchase_order_lines').select('po_id').in('id', lines.data.map((line) => line.po_line_id as string));
  if (poLines.error || !poLines.data?.length) return [];
  const ids = [...new Set(poLines.data.map((line) => line.po_id as string))];
  const [orders, received] = await Promise.all([
    db().from('kfc_purchase_orders').select('id, note').in('id', ids).eq('status', 'ordered'),
    db().from('kfc_purchase_order_lines').select('po_id').in('po_id', ids).gt('received', 0),
  ]);
  if (orders.error || received.error) return [];
  const touched = new Set((received.data ?? []).map((line) => line.po_id as string));
  return (orders.data ?? []).filter((order) => (order.note as string | null)?.startsWith(INVOICE_ORDER_NOTE) && !touched.has(order.id as string))
    .map((order) => order.id as string);
}
