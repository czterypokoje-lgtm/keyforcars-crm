import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { StockError } from '@/lib/kfcInventory';
import { fetchAll } from '@/lib/kfcOrders';
import type { CrmUser } from '@/lib/crmSession';

/*
 * Purchase invoices with lines (inkoopfacturen, migration 0149).
 *
 * A draft is a header (supplier, number, date, total incl. btw, btw) plus lines
 * (article, quantity, line total excl. btw, optionally tied to a purchase order
 * line; or a 'charge' such as freight). Confirming books the crediteur entry,
 * matches each line to its receipts and corrects the article's average cost:
 * all of that happens in one database function, never here. Everything in this
 * file carries prices: callers are office only.
 */

const db = () => createSupabaseAdminClient();
const num = (value: unknown) => Number(value ?? 0);
const numOrNull = (value: unknown) => (value == null ? null : Number(value));
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const isoDate = (value: string | null | undefined) => !value || /^\d{4}-\d{2}-\d{2}$/.test(value);

export type PurchaseInvoiceStatus = 'draft' | 'confirmed' | 'cancelled';

export interface PurchaseInvoice {
  id: string; supplier_id: string; supplier_name: string; invoice_ref: string; invoice_date: string; due_date: string | null;
  total_cents: number; vat_cents: number; status: PurchaseInvoiceStatus; note: string | null;
  ledger_entry_id: number | null; ledger_posted: boolean; created_at: string; confirmed_at: string | null;
  cancelled_at: string | null; cancel_note: string | null;
  /** Summed over the lines (0 until confirmed): what went into the average, and what stayed on units already gone. */
  lines: number; stock_adjust_cents: number; variance_cents: number;
}

export interface PurchaseInvoiceLine {
  line_id: string; line_no: number; kind: 'goods' | 'charge'; po_line_id: string | null; po_id: string | null;
  article_code: string | null; article_name: string | null; sku: string | null; description: string | null;
  quantity: number; line_total_cents: number; unit_cost_cents: number;
  /** Order side of the three-way match; null on a line without an order. */
  ordered: number | null; received: number | null; invoiced_elsewhere: number; order_unit_cost_cents: number | null;
  revalued_qty: number; cost_delta_cents: number; stock_adjust_cents: number; variance_cents: number;
}

/** An order line the supplier can still bill: what the invoice editor offers. */
export interface BillableOrderLine {
  po_line_id: string; po_id: string; order_date: string; order_status: string; invoice_ref: string | null;
  article_code: string; article_name: string; sku: string;
  ordered: number; received: number; invoiced: number; unit_cost_cents: number | null;
}

export interface PurchaseInvoiceDraft {
  id?: string | null; supplier: string; invoice_ref: string; invoice_date?: string | null; due_date?: string | null;
  total_cents: number; vat_cents: number; note?: string | null;
  lines: { kind: 'goods' | 'charge'; po_line_id?: string | null; article_code?: string | null; description?: string | null; quantity: number; line_total_cents: number }[];
}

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

const HEADER = 'id, supplier_id, invoice_ref, invoice_date, due_date, total_cents, vat_cents, status, note, ledger_entry_id, ledger_posted, created_at, confirmed_at, cancelled_at, cancel_note, kfc_suppliers (name), kfc_purchase_invoice_lines (stock_adjust_cents, variance_cents)';

function toInvoice(row: Record<string, unknown>): PurchaseInvoice {
  const lines = (row.kfc_purchase_invoice_lines as { stock_adjust_cents: unknown; variance_cents: unknown }[] | null) ?? [];
  return {
    id: row.id as string, supplier_id: row.supplier_id as string, supplier_name: (row.kfc_suppliers as { name: string } | null)?.name ?? '',
    invoice_ref: row.invoice_ref as string, invoice_date: row.invoice_date as string, due_date: (row.due_date as string) ?? null,
    total_cents: num(row.total_cents), vat_cents: num(row.vat_cents), status: row.status as PurchaseInvoiceStatus, note: (row.note as string) ?? null,
    ledger_entry_id: numOrNull(row.ledger_entry_id), ledger_posted: row.ledger_posted === true, created_at: row.created_at as string,
    confirmed_at: (row.confirmed_at as string) ?? null, cancelled_at: (row.cancelled_at as string) ?? null, cancel_note: (row.cancel_note as string) ?? null,
    lines: lines.length,
    stock_adjust_cents: Math.round(lines.reduce((sum, line) => sum + num(line.stock_adjust_cents), 0)),
    variance_cents: Math.round(lines.reduce((sum, line) => sum + num(line.variance_cents), 0)),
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

export async function getPurchaseInvoice(id: string): Promise<{ invoice: PurchaseInvoice; lines: PurchaseInvoiceLine[] } | null> {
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
    ordered: numOrNull(row.ordered), received: numOrNull(row.received), invoiced_elsewhere: num(row.invoiced_elsewhere),
    order_unit_cost_cents: numOrNull(row.order_unit_cost_cents), revalued_qty: num(row.revalued_qty),
    cost_delta_cents: num(row.cost_delta_cents), stock_adjust_cents: num(row.stock_adjust_cents), variance_cents: num(row.variance_cents),
  }));
  return { invoice: toInvoice(header.data as unknown as Record<string, unknown>), lines };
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
    .select('po_line_id, quantity, kfc_purchase_invoices!inner (status, supplier_id)')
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
  const lines = input.lines.map((line, index) => {
    const where = `Regel ${index + 1}`;
    if (line.kind !== 'goods' && line.kind !== 'charge') throw new StockError(`${where}: onbekend soort regel.`);
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 || line.quantity > 1_000_000) throw new StockError(`${where}: controleer het aantal.`);
    if (!Number.isSafeInteger(line.line_total_cents) || line.line_total_cents < 0 || line.line_total_cents > 100_000_000) throw new StockError(`${where}: controleer het bedrag.`);
    const description = line.description?.trim().slice(0, 200) || null;
    if (line.kind === 'charge') {
      if (!description) throw new StockError(`${where}: geef een omschrijving (bijvoorbeeld Verzendkosten).`);
      return { kind: 'charge', description, quantity: 1, line_total_cents: line.line_total_cents };
    }
    if (line.po_line_id != null && !uuid.test(line.po_line_id)) throw new StockError(`${where}: ongeldige inkoopregel.`);
    const article = line.article_code?.trim() || null;
    if (!line.po_line_id && (!article || article.length > 80)) throw new StockError(`${where}: kies een artikel.`);
    return { kind: 'goods', po_line_id: line.po_line_id ?? null, article_code: line.po_line_id ? null : article, description, quantity: line.quantity, line_total_cents: line.line_total_cents };
  });
  const { data, error } = await db().rpc('kfc_save_purchase_invoice', {
    p_id: input.id ?? null, p_supplier: input.supplier, p_invoice_ref: ref, p_invoice_date: input.invoice_date || null, p_due_date: input.due_date || null,
    p_total_cents: input.total_cents, p_vat_cents: input.vat_cents, p_note: input.note?.trim().slice(0, 300) || null, p_lines: lines, p_user: user.id,
  });
  if (error) throw invoiceError(error, 'Opslaan mislukt');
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
  const { error } = await db().rpc('kfc_cancel_purchase_invoice', { p_invoice: id, p_user: user.id, p_note: note?.trim().slice(0, 300) || null });
  if (error) throw invoiceError(error, 'Annuleren mislukt');
}
