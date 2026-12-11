'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus, Trash2 } from 'lucide-react';
import { usePreviewLanguage } from '@/app/admin/PreviewLanguage';
import { money, toCents } from '@/app/admin/leveranciers/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type {
  BillableOrderLine, ChargeTarget, FxSource, InvoiceStepperCounts, OrderExpense, PurchaseInvoice, PurchaseInvoiceDetail, PurchaseInvoiceStatus, ReceivedNotInvoiced,
} from '@/lib/kfcPurchaseInvoices';
import type { PurchaseInvoiceReading, ScanRow } from '@/lib/purchaseInvoiceScan';
import { allocateCharges, chargeWeights, type ChargeBasis } from '@/lib/landedCost';
import { euroToCents } from '@/lib/money';
import { purchaseInvoiceSteps } from '@/lib/purchaseInvoiceStepper';

/*
 * Purchase invoices with lines (0149): overview, editor (invoice next to the order) and the booked invoice.
 * 0150: amounts in the invoice currency with its rate; charges spread over the goods lines (landed cost);
 * a cost invoice (charge lines only) spread over earlier booked invoices.
 */

const api = '/api/admin/inkoopfacturen';
const base = '/admin/inkoop/facturen';
type SupplierOption = { id: string; name: string; terms_days: number; active: boolean };
type Current = PurchaseInvoiceDetail;

const STATUS: Record<PurchaseInvoiceStatus, [string, 'default' | 'secondary' | 'outline']> = {
  draft: ['Concept', 'outline'], confirmed: ['Geboekt', 'default'], cancelled: ['Geannuleerd', 'secondary'],
};
// A bulk price is often not a whole cent per piece: show up to four decimals.
const UNIT = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 4 });
const unit = (cents: number | null | undefined) => (cents == null ? '—' : UNIT.format(cents / 100));
const toInput = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(new Date());
const wholeNumber = (value: string) => (/^\d{1,7}$/.test(value.trim()) ? Number(value.trim()) : NaN);
const CURRENCIES = ['EUR', 'USD', 'CNY', 'GBP', 'HKD', 'PLN', 'TRY', 'JPY', 'CHF'];
const BASIS: Record<ChargeBasis, string> = { value: 'Naar waarde', quantity: 'Naar aantal', none: 'Niet verdelen' };
/** An amount in the invoice's own currency. */
const inCurrency = (cents: number, currency: string) =>
  new Intl.NumberFormat('nl-NL', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
/** "1,099" or "1.099": units of the currency per 1 EUR. */
const parseRate = (value: string) => { const v = value.trim().replace(',', '.'); return /^\d{1,9}(\.\d{1,8})?$/.test(v) ? Number(v) : NaN; };
/** A charge may be negative (a discount). */
const chargeCents = (value: string) => euroToCents(value, { signed: true });
/** Postgres round(): half away from zero. */
const roundAway = (value: number) => Math.sign(value) * Math.round(Math.abs(value));
const finite = (value: number | null): value is number => value != null && Number.isFinite(value);
/** A rough look at whether the document names the supplier that was chosen; too little to compare on counts as the same. */
const sameSupplier = (read: string, chosen: string) => {
  const clean = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const [a, b] = [clean(read), clean(chosen)];
  return a.length < 4 || b.length < 4 || a.includes(b) || b.includes(a);
};
/** What /api/admin/inkoopfacturen/scan answers: the header, the read lines with their match, and the totals check. */
type Scan = { header: Omit<PurchaseInvoiceReading, 'lines'>; rows: ScanRow[]; check: { sum: number; gap: number | null; mismatch: boolean } };
const SCAN_TYPES = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,application/pdf';

async function call(body: unknown): Promise<{ error?: string; id?: string }> {
  const response = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const data = await response?.json().catch(() => null);
  return response?.ok ? (data ?? {}) : { error: data?.error ?? 'Opslaan mislukt.' };
}

export default function PurchaseInvoices(props: {
  invoices: PurchaseInvoice[]; open: ReceivedNotInvoiced[]; suppliers: SupplierOption[]; current: Current | null;
  supplier: string | null; orderLines: BillableOrderLine[]; preselectOrder: string | null; targets: ChargeTarget[]; expenses: OrderExpense[];
  stepper: InvoiceStepperCounts | null;
}) {
  const { current, supplier, suppliers } = props;
  if (current && current.invoice.status !== 'draft') return <Booked {...current} stepper={props.stepper} />;
  const chosen = suppliers.find((s) => s.id === supplier);
  if (chosen) {
    return <Editor key={current?.invoice.id ?? chosen.id} supplier={chosen} current={current} orderLines={props.orderLines} preselectOrder={props.preselectOrder}
      targets={props.targets} expenses={props.expenses} />;
  }
  return <Overview invoices={props.invoices} open={props.open} suppliers={suppliers} />;
}

// ---------------------------------------------------------------------------
// Overview: start an invoice, what is received but not billed, all invoices
// ---------------------------------------------------------------------------
function Overview({ invoices, open, suppliers }: { invoices: PurchaseInvoice[]; open: ReceivedNotInvoiced[]; suppliers: SupplierOption[] }) {
  const { t } = usePreviewLanguage();
  const router = useRouter();
  const [supplier, setSupplier] = useState('');
  const shown = open.slice(0, 100);
  return (
    <>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (supplier) router.push(`${base}?leverancier=${supplier}`); }}>
        <div className="grid gap-1.5">
          <Label htmlFor="pi-supplier">{t('Leverancier')}</Label>
          <select id="pi-supplier" className="border-input bg-background h-9 min-w-64 rounded-md border px-3 text-sm" value={supplier} onChange={(e) => setSupplier(e.target.value)}>
            <option value="">{t('Kies een leverancier')}</option>
            {suppliers.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <Button disabled={!supplier}><Plus className="size-4" /> {t('Nieuwe inkoopfactuur')}</Button>
      </form>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('Ontvangen, nog niet gefactureerd')} ({open.length})</CardTitle>
          <CardDescription>{t('Inkoopregels waarvan de goederen binnen zijn, maar nog geen factuur met regels is geboekt. Zonder factuur is de kostprijs die van de order, of onbekend.')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>{t('Leverancier')}</TableHead><TableHead>{t('Artikel')}</TableHead><TableHead className="text-right">{t('Ontvangen')}</TableHead>
              <TableHead className="text-right">{t('Gefactureerd')}</TableHead><TableHead className="text-right">{t('Orderprijs')}</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {open.length === 0 && <TableRow><TableCell colSpan={6} className="text-muted-foreground py-8 text-center">{t('Alles wat ontvangen is, is gefactureerd.')}</TableCell></TableRow>}
              {shown.map((row) => (
                <TableRow key={row.po_line_id}>
                  <TableCell>{row.supplier_name}{row.total_only_invoice && <Badge variant="outline" className="ml-2">{t('als totaal geboekt')}</Badge>}</TableCell>
                  <TableCell><span className="font-medium">{row.sku || row.article_code}</span> <span className="text-muted-foreground text-sm">{row.article_name}</span></TableCell>
                  <TableCell className="text-right tabular-nums">{row.received}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.invoiced}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.unit_cost_cents == null ? <Badge variant="destructive">{t('geen prijs')}</Badge> : money(row.unit_cost_cents)}</TableCell>
                  <TableCell className="text-right">{row.supplier_id && <Link className="underline underline-offset-4" href={`${base}?leverancier=${row.supplier_id}&po=${row.po_id}`}>{t('Factuur boeken')}</Link>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {open.length > shown.length && <p className="text-muted-foreground mt-2 text-sm">{t('De eerste 100 regels worden getoond.')}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">{t('Inkoopfacturen')}</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>{t('Datum')}</TableHead><TableHead>{t('Leverancier')}</TableHead><TableHead>{t('Factuurnummer')}</TableHead><TableHead>Status</TableHead>
              <TableHead className="text-right">{t('Totaal incl. btw')}</TableHead><TableHead className="text-right">{t('Kostprijscorrectie')}</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {invoices.length === 0 && <TableRow><TableCell colSpan={6} className="text-muted-foreground py-8 text-center">{t('Nog geen inkoopfacturen met regels.')}</TableCell></TableRow>}
              {invoices.map((invoice) => (
                <TableRow key={invoice.id}>
                  <TableCell className="whitespace-nowrap">{invoice.invoice_date}</TableCell>
                  <TableCell>{invoice.supplier_name}</TableCell>
                  <TableCell><Link className="underline underline-offset-4" href={`${base}?id=${invoice.id}`}>{invoice.invoice_ref}</Link></TableCell>
                  <TableCell><Badge variant={STATUS[invoice.status][1]}>{t(STATUS[invoice.status][0])}</Badge></TableCell>
                  <TableCell className="text-right tabular-nums">{money(invoice.total_cents)}</TableCell>
                  <TableCell className="text-right tabular-nums">{invoice.status === 'confirmed' ? money(invoice.stock_adjust_cents + invoice.variance_cents) : '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </>
  );
}

// ---------------------------------------------------------------------------
// Editor: a new invoice or a draft. Order lines on the left, the invoice on the right.
// ---------------------------------------------------------------------------
type OrderRow = BillableOrderLine & { qty: string; amount: string };
type ExtraRow = { key: number; kind: 'goods' | 'charge'; article: string; description: string; qty: string; amount: string };

function initialRows(orderLines: BillableOrderLine[], current: Current | null, preselectOrder: string | null): OrderRow[] {
  const drafted = new Map((current?.lines ?? []).filter((line) => line.po_line_id).map((line) => [line.po_line_id!, line]));
  const rows = orderLines.map((line): OrderRow => {
    const draft = drafted.get(line.po_line_id);
    if (draft) return { ...line, qty: String(draft.quantity), amount: toInput(draft.doc_total_cents) };
    if (!current && preselectOrder === line.po_id) {
      // What arrived and is not billed yet; for a prepaid order, what is still to bill.
      const qty = Math.max(line.received - line.invoiced, 0) || Math.max(line.ordered - line.invoiced, 0);
      return { ...line, qty: String(qty), amount: line.unit_cost_cents != null ? toInput(qty * line.unit_cost_cents) : '' };
    }
    return { ...line, qty: '', amount: '' };
  });
  // A drafted order line that is no longer billable stays visible, so saving does not silently drop it.
  for (const draft of drafted.values()) {
    if (rows.some((row) => row.po_line_id === draft.po_line_id)) continue;
    rows.push({
      po_line_id: draft.po_line_id!, po_id: draft.po_id ?? '', order_date: '', order_status: '', invoice_ref: null,
      article_code: draft.article_code ?? '', article_name: draft.article_name ?? '', sku: draft.sku ?? '',
      ordered: draft.ordered ?? 0, received: draft.received ?? 0, invoiced: draft.invoiced_elsewhere, unit_cost_cents: draft.order_unit_cost_cents,
      qty: String(draft.quantity), amount: toInput(draft.doc_total_cents),
    });
  }
  return rows;
}

function Editor({ supplier, current, orderLines, preselectOrder, targets, expenses }: {
  supplier: SupplierOption; current: Current | null; orderLines: BillableOrderLine[]; preselectOrder: string | null; targets: ChargeTarget[]; expenses: OrderExpense[];
}) {
  const { t } = usePreviewLanguage();
  const router = useRouter();
  const draft = current?.invoice;
  const [id, setId] = useState<string | null>(draft?.id ?? null);
  const [head, setHead] = useState({
    ref: draft?.invoice_ref ?? '', date: draft?.invoice_date ?? today(), due: draft?.due_date ?? '',
    total: draft ? toInput(draft.doc_total_cents) : '', vat: draft ? toInput(draft.doc_vat_cents) : '', note: draft?.note ?? '',
  });
  const [fx, setFx] = useState<{ currency: string; rate: string; date: string; source: FxSource; basis: ChargeBasis }>({
    currency: draft?.currency ?? 'EUR', rate: draft && draft.currency !== 'EUR' ? String(draft.fx_rate).replace('.', ',') : '',
    date: draft?.fx_rate_date ?? '', source: draft?.fx_source ?? 'none', basis: draft?.charge_basis ?? 'value',
  });
  const [rateNote, setRateNote] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(current?.targets ?? []));
  const [rows, setRows] = useState<OrderRow[]>(() => initialRows(orderLines, current, preselectOrder));
  const [extras, setExtras] = useState<ExtraRow[]>(() => (current?.lines ?? []).filter((line) => !line.po_line_id).map((line, index) => ({
    key: index, kind: line.kind, article: line.article_code ?? '', description: line.description ?? '', qty: String(line.quantity), amount: toInput(line.doc_total_cents),
  })));
  const [busy, setBusy] = useState(false);
  const [early, setEarly] = useState(false);
  const [error, setError] = useState('');
  const [scan, setScan] = useState<Scan | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanNote, setScanNote] = useState('');
  const [quick, setQuick] = useState<{ index: number; row: ScanRow } | null>(null);

  const setRow = (lineId: string, patch: Partial<OrderRow>) => setRows((all) => all.map((row) => (row.po_line_id === lineId ? { ...row, ...patch } : row)));
  const setExtra = (key: number, patch: Partial<ExtraRow>) => setExtras((all) => all.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const addExtra = (kind: ExtraRow['kind']) => setExtras((all) => [...all, { key: (all.at(-1)?.key ?? -1) + 1, kind, article: '', description: kind === 'charge' ? 'Verzendkosten' : '', qty: '1', amount: '' }]);

  const used = rows.filter((row) => row.qty.trim() !== '' && row.qty.trim() !== '0');
  // Three-way match: the invoice books prices, only a receipt books stock. Goods lines whose
  // units are not in the warehouse yet (an article without an order first becomes a receipt
  // task on saving) may only be booked with "Factuur vóór levering boeken".
  const unreceived = used.filter((row) => row.received <= 0).length + extras.filter((row) => row.kind === 'goods').length;
  const amounts = [...used.map((row) => toCents(row.amount)), ...extras.map((row) => (row.kind === 'charge' ? chargeCents(row.amount) : toCents(row.amount)))];
  const sum = amounts.reduce<number>((total, cents) => total + (cents != null && Number.isFinite(cents) ? cents : 0), 0);
  const vat = toCents(head.vat) ?? 0;
  const total = toCents(head.total);
  const gap = total != null && Number.isFinite(total) && Number.isFinite(vat) ? total - sum - vat : null;

  // Currency: amounts are typed as printed; the euro value is round(amount / rate), as the database books it.
  const foreign = fx.currency !== 'EUR';
  const rate = foreign ? parseRate(fx.rate) : 1;
  const rateOk = Number.isFinite(rate) && rate > 0 && (!foreign || rate !== 1);
  const toEuro = (cents: number) => roundAway(cents / (rateOk ? rate : 1));
  const shown = (cents: number) => (foreign ? inCurrency(cents, fx.currency) : money(cents));

  // Preview of the landed cost per goods line (the database does the real booking, in line order).
  const goods = [
    ...used.map((row) => ({ key: `po:${row.po_line_id}`, qty: wholeNumber(row.qty), cents: toCents(row.amount) })),
    ...extras.filter((row) => row.kind === 'goods').map((row) => ({ key: `x:${row.key}`, qty: wholeNumber(row.qty), cents: toCents(row.amount) })),
  ];
  const charges = extras.filter((row) => row.kind === 'charge').reduce((acc, row) => { const cents = chargeCents(row.amount); return acc + (finite(cents) ? toEuro(cents) : 0); }, 0);
  const landed = new Map<string, number>();
  if (goods.length && goods.every((line) => Number.isFinite(line.qty) && line.qty > 0 && finite(line.cents))) {
    const euro = goods.map((line) => toEuro(line.cents!));
    const parts = fx.basis === 'none' ? euro.map(() => 0) : allocateCharges(chargeWeights(goods.map((line, i) => ({ value: euro[i], quantity: line.qty })), fx.basis), charges);
    goods.forEach((line, i) => landed.set(line.key, (euro[i] + parts[i]) / line.qty));
  }

  // A cost invoice: only charge lines, spread over earlier booked invoices (in the database's order: invoice id, line).
  const costInvoice = used.length === 0 && extras.length > 0 && extras.every((row) => row.kind === 'charge');
  const chosenTargets = costInvoice ? targets.filter((target) => chosen.has(target.id)) : [];
  const spread = new Map<string, number>();
  if (chosenTargets.length && fx.basis !== 'none') {
    const targetLines = [...chosenTargets].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).flatMap((target) => target.lines);
    const parts = allocateCharges(chargeWeights(targetLines.map((line) => ({ value: line.line_total_cents, quantity: line.quantity })), fx.basis), charges);
    targetLines.forEach((line, i) => spread.set(line.line_id, parts[i]));
  }
  const toggle = (id: string, on: boolean) => setChosen((all) => { const next = new Set(all); if (on) next.add(id); else next.delete(id); return next; });
  // A non-stock expense on one of these orders (0128) may already hold the same freight.
  const orders = new Set([...used.map((row) => row.po_id), ...chosenTargets.flatMap((target) => target.lines.map((line) => line.po_id ?? ''))]);
  const doubled = expenses.filter((expense) => orders.has(expense.purchase_order_id));

  async function fetchRate() {
    setRateNote('');
    const response = await fetch(`${api}?rate=${fx.currency}&date=${head.date}`).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (!response?.ok || !data || data.rate == null) { setRateNote('De ECB heeft geen koers voor deze datum. Vul de koers van uw bank in.'); return; }
    setFx({ ...fx, rate: String(data.rate).replace('.', ','), date: data.rate_date, source: 'ecb' });
  }

  // -------------------------------------------------------------------------
  // Reading the supplier's invoice or pakbon: it fills this form, it books nothing.
  // -------------------------------------------------------------------------

  /** Put read goods lines in the editor: on their own order line where the article is on an order, otherwise as an ad-hoc line. */
  function placeGoods(items: { row: ScanRow; code: string }[]) {
    const patch = new Map<string, { qty: string; amount: string }>();
    const extra: Omit<ExtraRow, 'key'>[] = [];
    for (const { row, code } of items) {
      const amount = row.line_total_cents != null ? toInput(row.line_total_cents) : '';
      // An empty order line first; otherwise the document overwrites a line that was filled by hand or guessed,
      // because a second line for the same article would count the goods twice.
      const target = rows.find((line) => line.article_code === code && line.qty.trim() === '' && !patch.has(line.po_line_id))
        ?? rows.find((line) => line.article_code === code && !patch.has(line.po_line_id));
      if (target) patch.set(target.po_line_id, { qty: String(row.quantity), amount });
      else extra.push({ kind: 'goods', article: code, description: '', qty: String(row.quantity), amount });
    }
    if (patch.size) setRows((all) => all.map((line) => ({ ...line, ...(patch.get(line.po_line_id) ?? {}) })));
    if (extra.length) setExtras((all) => { let key = all.at(-1)?.key ?? -1; return [...all, ...extra.map((row) => ({ ...row, key: ++key }))]; });
  }

  function applyScan(data: Scan) {
    const { header } = data;
    setHead((current) => ({
      ...current,
      ref: current.ref || header.invoice_ref || '',
      // The date starts at today; only an untouched field is overwritten.
      date: header.invoice_date && current.date === today() ? header.invoice_date : current.date,
      due: current.due || header.due_date || '',
      total: current.total || (header.total_cents != null ? toInput(header.total_cents) : ''),
      vat: current.vat || (header.vat_cents != null ? toInput(header.vat_cents) : ''),
    }));
    if (header.currency !== 'EUR' && fx.currency === 'EUR') setFx({ ...fx, currency: header.currency, rate: '', date: '', source: 'manual' });
    placeGoods(data.rows.filter((row) => row.status === 'matched').map((row) => ({ row, code: row.articles[0].id })));
    const charges = data.rows.filter((row) => row.kind === 'charge');
    if (charges.length) {
      setExtras((all) => {
        let key = all.at(-1)?.key ?? -1;
        return [...all, ...charges.map((row) => ({
          key: ++key, kind: 'charge' as const, article: '', description: (row.description || 'Kosten').slice(0, 200), qty: '1',
          amount: row.line_total_cents != null ? toInput(row.line_total_cents) : '',
        }))];
      });
    }
  }

  async function read(file: File) {
    // A second reading adds its lines again; the money must not double behind the person's back.
    if (scan && !window.confirm(t('Er is al een document ingelezen. De gevonden regels worden opnieuw toegevoegd. Doorgaan?'))) return;
    setScanBusy(true); setScanNote('');
    const body = new FormData();
    body.append('file', file);
    const response = await fetch(`${api}/scan`, { method: 'POST', body }).catch(() => null);
    const data = await response?.json().catch(() => null);
    setScanBusy(false);
    if (!response?.ok || !Array.isArray(data?.rows)) { setScanNote(data?.error ?? 'Inlezen mislukt. Probeer het nog eens of vul de factuur zelf in.'); return; }
    setScan(data as Scan);
    applyScan(data as Scan);
  }

  /** A row the office resolved: picked from several hits, or just given a new article card. */
  function resolve(index: number, code: string) {
    const row = scan?.rows[index];
    if (!row) return;
    const article = row.articles.find((item) => item.id === code) ?? { id: code, name: row.description, sku: '' };
    setScan((current) => current && { ...current, rows: current.rows.map((other, i) => (i === index ? { ...other, status: 'matched', articles: [article], matched_on: other.matched_on } : other)) });
    placeGoods([{ row, code }]);
  }

  async function submit(book: boolean) {
    setError('');
    if (total === null || !Number.isFinite(total) || total <= 0) { setError('Vul het factuurtotaal incl. btw in.'); return; }
    if (!Number.isFinite(vat) || vat < 0 || vat > total) { setError('Controleer het btw-bedrag.'); return; }
    if (foreign && (!rateOk || !fx.date)) { setError('Vul de wisselkoers (per 1 euro) en de koersdatum in, of haal de koers op.'); return; }
    const lines: Record<string, unknown>[] = [];
    for (const row of used) {
      const qty = wholeNumber(row.qty); const cents = toCents(row.amount);
      if (!Number.isFinite(qty) || qty <= 0 || cents === null || !Number.isFinite(cents) || cents < 0) { setError(`${row.sku || row.article_code}: ${t('vul aantal en regelbedrag in.')}`); return; }
      lines.push({ kind: 'goods', po_line_id: row.po_line_id, quantity: qty, line_total_cents: cents });
    }
    for (const row of extras) {
      const qty = row.kind === 'charge' ? 1 : wholeNumber(row.qty); const cents = row.kind === 'charge' ? chargeCents(row.amount) : toCents(row.amount);
      const label = row.kind === 'charge' ? row.description.trim() : row.article.trim();
      if (!label || !Number.isFinite(qty) || qty <= 0 || cents === null || !Number.isFinite(cents) || (cents < 0 && row.kind !== 'charge')) { setError('Controleer de extra regels: omschrijving of artikelcode, aantal en bedrag.'); return; }
      lines.push(row.kind === 'charge' ? { kind: 'charge', description: label, line_total_cents: cents } : { kind: 'goods', article_code: label, quantity: qty, line_total_cents: cents });
    }
    if (!lines.length) { setError('Vul bij minstens één regel het aantal en het bedrag in.'); return; }
    if (book && gap !== null && Math.abs(gap) > 5) { setError('De regels plus de btw zijn niet gelijk aan het factuurtotaal. Controleer de bedragen voordat u boekt.'); return; }
    if (book && !early && unreceived > 0) { setError('Eerst ontvangen in het magazijn (Inkoop → Ontvangen).'); return; }

    setBusy(true);
    const saved = await call({
      action: 'save', id, supplier: supplier.id, invoice_ref: head.ref, invoice_date: head.date || null, due_date: head.due || null,
      total_cents: total, vat_cents: vat, note: head.note, lines,
      currency: fx.currency, fx_rate: foreign ? rate : 1, fx_rate_date: foreign ? fx.date : null, fx_source: foreign ? fx.source : 'none', charge_basis: fx.basis,
      targets: costInvoice ? [...chosen] : [],
    });
    if (saved.error || !saved.id) { setBusy(false); setError(saved.error ?? 'Opslaan mislukt.'); return; }
    setId(saved.id);
    if (book) {
      const booked = await call({ action: 'confirm', id: saved.id });
      if (booked.error) { setBusy(false); setError(`${t('Het concept is opgeslagen, maar boeken lukte niet:')} ${t(booked.error)}`); return; }
    }
    router.push(`${base}?id=${saved.id}`);
    router.refresh();
  }

  async function discard() {
    if (!id) { router.push(base); return; }
    if (!window.confirm(t('Dit concept verwijderen?'))) return;
    setBusy(true);
    const result = await call({ action: 'cancel', id });
    setBusy(false);
    if (result.error) { setError(result.error); return; }
    router.push(base); router.refresh();
  }

  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); submit(false); }}>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{id ? t('Concept inkoopfactuur') : t('Nieuwe inkoopfactuur')} · <Link className="underline-offset-4 hover:underline" href={`/admin/leveranciers/${supplier.id}`}>{supplier.name}</Link></CardTitle>
          <CardDescription>{t('Neem de bedragen over van de factuur zelf. Vervaldatum leeg = factuurdatum + betalingstermijn')} ({supplier.terms_days} {t('dagen')}).</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-3">
          <div className="grid gap-1.5"><Label htmlFor="pi-ref">{t('Factuurnummer leverancier')}</Label><Input id="pi-ref" required maxLength={80} value={head.ref} onChange={(e) => setHead({ ...head, ref: e.target.value })} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pi-date">{t('Factuurdatum')}</Label><Input id="pi-date" type="date" required value={head.date} onChange={(e) => setHead({ ...head, date: e.target.value })} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pi-due">{t('Vervaldatum')}</Label><Input id="pi-due" type="date" value={head.due} onChange={(e) => setHead({ ...head, due: e.target.value })} /></div>
          <div className="grid gap-1.5">
            <Label htmlFor="pi-currency">{t('Valuta')}</Label>
            <select id="pi-currency" className="border-input bg-background h-9 rounded-md border px-3 text-sm" value={fx.currency}
              onChange={(e) => { setRateNote(''); setFx({ ...fx, currency: e.target.value, rate: '', date: '', source: e.target.value === 'EUR' ? 'none' : 'manual' }); }}>
              {CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
          </div>
          {foreign && <>
            <div className="grid gap-1.5">
              <Label htmlFor="pi-rate">{t('Koers')} ({fx.currency} {t('per 1 euro')})</Label>
              <div className="flex gap-2">
                <Input id="pi-rate" inputMode="decimal" placeholder="1,0990" value={fx.rate} aria-invalid={fx.rate !== '' && !rateOk} onChange={(e) => setFx({ ...fx, rate: e.target.value, source: 'manual' })} />
                <Button type="button" variant="outline" disabled={!head.date} onClick={fetchRate}>{t('Koers ophalen')}</Button>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pi-rate-date">{t('Koersdatum')}</Label>
              <Input id="pi-rate-date" type="date" value={fx.date} onChange={(e) => setFx({ ...fx, date: e.target.value, source: 'manual' })} />
            </div>
            <p className="text-muted-foreground text-sm sm:col-span-3">
              {fx.source === 'ecb' ? t('Koers van de ECB.') : t('Koers met de hand ingevuld.')} {t('Bedragen vult u in zoals ze op de factuur staan; geboekt wordt in euro tegen deze koers.')}
              {rateNote && <span className="text-destructive block">{t(rateNote)}</span>}
            </p>
          </>}
          <div className="grid gap-1.5">
            <Label htmlFor="pi-basis">{t('Kosten verdelen')}</Label>
            <select id="pi-basis" className="border-input bg-background h-9 rounded-md border px-3 text-sm" value={fx.basis} onChange={(e) => setFx({ ...fx, basis: e.target.value as ChargeBasis })}>
              {(Object.keys(BASIS) as ChargeBasis[]).map((basis) => <option key={basis} value={basis}>{t(BASIS[basis])}</option>)}
            </select>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('Factuur of pakbon inlezen')}</CardTitle>
          <CardDescription>{t('Upload het document van de leverancier (jpg, png, heic of pdf, max 12 MB). De regels worden gezocht op EAN, leveranciersnummer en artikelcode in de omschrijving, en hieronder in dit formulier gezet. Er wordt niets geboekt: u controleert de bedragen en slaat zelf op.')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input id="pi-scan" type="file" className="max-w-sm" accept={SCAN_TYPES} aria-label={t('Factuur of pakbon')} disabled={scanBusy}
              onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) read(file); }} />
            {scanBusy && <span className="text-muted-foreground text-sm">{t('Het document wordt gelezen…')}</span>}
          </div>
          {scanNote && <p role="alert" className="text-destructive text-sm">{t(scanNote)}</p>}
          {scan && (
            <>
              <p className={`text-sm tabular-nums ${scan.check.mismatch ? 'text-destructive' : 'text-muted-foreground'}`}>
                {t('Gelezen')}: {scan.header.supplier ?? t('geen leveranciersnaam')} · {scan.header.invoice_ref ?? t('geen nummer')} · {scan.header.invoice_date ?? t('geen datum')} · {scan.header.currency}
                {' · '}{t('som van de regels')} {shown(scan.check.sum)} · {t('totaal incl. btw volgens het document')} {scan.header.total_cents == null ? '—' : shown(scan.header.total_cents)}
                {' · '}{t('btw')} {scan.header.vat_cents == null ? '—' : shown(scan.header.vat_cents)}
                {scan.check.mismatch && <span className="block">{t('De regels plus de btw zijn niet gelijk aan het gelezen totaal')} ({t('verschil')} {shown(scan.check.gap ?? 0)}). {t('Controleer de bedragen op het document zelf.')}</span>}
              </p>
              {scan.header.supplier && !sameSupplier(scan.header.supplier, supplier.name) && (
                <p role="status" className="text-destructive text-sm">{t('Op het document staat een andere leverancier dan de gekozen leverancier. Controleer of u de juiste factuur inleest.')}</p>
              )}
              <Table>
                <TableHeader><TableRow>
                  <TableHead>{t('Omschrijving')}</TableHead><TableHead>{t('Leveranciersnr. / EAN')}</TableHead><TableHead className="text-right">{t('Aantal')}</TableHead>
                  <TableHead className="text-right">{t('Prijs p.st.')}</TableHead><TableHead className="text-right">{t('Regelbedrag excl.')}</TableHead><TableHead>{t('Artikel')}</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {scan.rows.length === 0 && <TableRow><TableCell colSpan={6} className="text-muted-foreground py-8 text-center">{t('Er zijn geen regels gelezen. Vul de factuur zelf in.')}</TableCell></TableRow>}
                  {scan.rows.map((row, index) => (
                    <TableRow key={index}>
                      <TableCell className="max-w-96">{row.description || '—'}</TableCell>
                      <TableCell className="text-muted-foreground text-sm">{[row.supplier_ref, row.ean].filter(Boolean).join(' · ') || '—'}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.kind === 'charge' ? '—' : row.quantity}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.unit_price_cents == null ? '—' : unit(row.unit_price_cents)}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.line_total_cents == null ? <Badge variant="outline">{t('geen prijs')}</Badge> : shown(row.line_total_cents)}</TableCell>
                      <TableCell>
                        {row.status === 'charge' && <Badge variant="outline">{t('Kosten')}</Badge>}
                        {row.status === 'matched' && <><span className="font-medium">{row.articles[0].sku || row.articles[0].id}</span> <span className="text-muted-foreground text-sm">{row.articles[0].name}</span></>}
                        {row.status === 'choose' && (
                          <select className="border-input bg-background h-9 max-w-64 rounded-md border px-3 text-sm" defaultValue="" aria-label={t('Kies een artikel')} onChange={(e) => { if (e.target.value) resolve(index, e.target.value); }}>
                            <option value="">{t('Kies…')}</option>
                            {row.articles.map((article) => <option key={article.id} value={article.id}>{article.sku || article.id} · {article.name}</option>)}
                          </select>
                        )}
                        {/* The card's cost price is in euro, so a foreign unit price goes over at the invoice rate. */}
                        {row.status === 'unmatched' && <Button type="button" variant="outline" size="sm"
                          onClick={() => setQuick({ index, row: { ...row, unit_price_cents: row.unit_price_cents == null ? null : toEuro(row.unit_price_cents) } })}><Plus className="size-4" /> {t('Nieuw artikel')}</Button>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="text-muted-foreground text-xs">{t('Gevonden regels staan hieronder al ingevuld; kostenregels onder Overige regels. Controleer aantallen en bedragen voordat u boekt.')}</p>
            </>
          )}
        </CardContent>
      </Card>

      <QuickArticle draft={quick?.row ?? null} onClose={() => setQuick(null)} onCreated={(code) => { const open = quick; setQuick(null); if (open) resolve(open.index, code); }} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('Regels van inkooporders')}</CardTitle>
          <CardDescription>{t('Vul per regel in wat op de factuur staat: het aantal en het regelbedrag excl. btw. Laat het aantal leeg als de regel niet op deze factuur staat.')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>{t('Order')}</TableHead><TableHead>{t('Artikel')}</TableHead>
              <TableHead className="text-right">{t('Besteld')}</TableHead><TableHead className="text-right">{t('Ontvangen')}</TableHead><TableHead className="text-right">{t('Al gefactureerd')}</TableHead>
              <TableHead className="text-right">{t('Orderprijs')}</TableHead><TableHead className="w-24">{t('Aantal')}</TableHead><TableHead className="w-32">{t('Regelbedrag excl.')}</TableHead>
              <TableHead className="text-right">{t('Factuurprijs p.st.')}</TableHead><TableHead className="text-right">{t('Kostprijs incl. kosten p.st.')}</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {rows.length === 0 && <TableRow><TableCell colSpan={10} className="text-muted-foreground py-8 text-center">{t('Deze leverancier heeft geen inkoopregels die nog gefactureerd kunnen worden.')}</TableCell></TableRow>}
              {rows.map((row) => {
                const qty = wholeNumber(row.qty); const cents = toCents(row.amount);
                // Compared with the order in euro.
                const price = Number.isFinite(qty) && qty > 0 && cents != null && Number.isFinite(cents) ? toEuro(cents) / qty : null;
                const differs = price !== null && row.unit_cost_cents != null && Math.abs(price - row.unit_cost_cents) >= 0.5;
                const tooMany = Number.isFinite(qty) && qty + row.invoiced > Math.max(row.ordered, row.received);
                return (
                  <TableRow key={row.po_line_id}>
                    <TableCell className="text-muted-foreground whitespace-nowrap text-sm">{row.order_date || '—'}</TableCell>
                    <TableCell><span className="font-medium">{row.sku || row.article_code}</span> <span className="text-muted-foreground text-sm">{row.article_name}</span></TableCell>
                    <TableCell className="text-right tabular-nums">{row.ordered}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.received}
                      {row.received <= 0 && (
                        <div className="text-destructive text-xs">
                          <Link className="underline underline-offset-4" href={row.po_id ? `/admin/inkoop#purchase-${row.po_id}` : '/admin/inkoop'}>{t('Nog niet ontvangen')}</Link>
                        </div>
                      )}
                      {row.received > 0 && row.received < row.ordered && <div className="text-muted-foreground text-xs">{t('Ontvangen')} {row.received} {t('van')} {row.ordered}</div>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{row.invoiced}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.unit_cost_cents == null ? t('geen prijs') : money(row.unit_cost_cents)}</TableCell>
                    <TableCell><Input aria-label={`${t('Aantal')} ${row.sku || row.article_code}`} inputMode="numeric" value={row.qty} aria-invalid={tooMany} onChange={(e) => setRow(row.po_line_id, { qty: e.target.value })} /></TableCell>
                    <TableCell>
                      <Input aria-label={`${t('Regelbedrag excl.')} ${row.sku || row.article_code}`} inputMode="decimal" value={row.amount} onChange={(e) => setRow(row.po_line_id, { amount: e.target.value })} />
                      {foreign && finite(cents) && <div className="text-muted-foreground text-xs tabular-nums">{fx.currency} · {money(toEuro(cents))}</div>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {price === null ? '—' : unit(price)}
                      {differs && <Badge variant="destructive" className="ml-2">{price! > row.unit_cost_cents! ? '+' : '−'}{unit(Math.abs(price! - row.unit_cost_cents!))}</Badge>}
                      {tooMany && <div className="text-destructive text-xs">{t('meer dan besteld en ontvangen')}</div>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{price === null ? '—' : unit(landed.get(`po:${row.po_line_id}`))}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('Overige regels')}</CardTitle>
          <CardDescription>{t('Kosten op de factuur die geen artikel zijn (verzendkosten, invoerrechten, toeslagen; een korting als min-bedrag), of een artikel zonder inkooporder. Bij het boeken worden de kosten over de artikelen op deze factuur verdeeld, zoals gekozen bij Kosten verdelen. Een artikel zonder inkooporder wordt bij het opslaan een ontvangsttaak voor het magazijn: het magazijn ontvangt de goederen bij Inkoop → Ontvangen, pas dan gaan ze op voorraad.')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2">
          {extras.map((row) => (
            <div key={row.key} className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">{t(row.kind === 'charge' ? 'Kosten' : 'Artikel')}</Badge>
              {row.kind === 'charge'
                ? <Input className="max-w-xs" aria-label={t('Omschrijving')} placeholder={t('Omschrijving')} maxLength={200} value={row.description} onChange={(e) => setExtra(row.key, { description: e.target.value })} />
                : <>
                    <Input className="max-w-48" aria-label={t('Artikelcode')} placeholder={t('Artikelcode')} maxLength={80} value={row.article} onChange={(e) => setExtra(row.key, { article: e.target.value })} />
                    <Input className="w-24" aria-label={t('Aantal')} inputMode="numeric" value={row.qty} onChange={(e) => setExtra(row.key, { qty: e.target.value })} />
                  </>}
              <Input className="w-32" aria-label={t('Bedrag excl. btw')} placeholder={t('Bedrag excl.')} inputMode="decimal" value={row.amount} onChange={(e) => setExtra(row.key, { amount: e.target.value })} />
              {(() => {
                const cents = row.kind === 'charge' ? chargeCents(row.amount) : toCents(row.amount);
                const cost = row.kind === 'goods' ? landed.get(`x:${row.key}`) : undefined;
                return <span className="text-muted-foreground text-xs tabular-nums">
                  {foreign && finite(cents) && money(toEuro(cents))}
                  {cost !== undefined && ` ${t('Kostprijs incl. kosten p.st.')}: ${unit(cost)}`}
                  {row.kind === 'goods' && <span className="text-destructive ml-2">{t('Nog niet ontvangen')}</span>}
                </span>;
              })()}
              <Button type="button" variant="ghost" size="icon" aria-label={t('Regel verwijderen')} onClick={() => setExtras((all) => all.filter((other) => other.key !== row.key))}><Trash2 className="size-4" /></Button>
            </div>
          ))}
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => addExtra('charge')}><Plus className="size-4" /> {t('Kosten')}</Button>
            <Button type="button" variant="outline" size="sm" onClick={() => addExtra('goods')}><Plus className="size-4" /> {t('Artikel zonder order')}</Button>
          </div>
          {doubled.length > 0 && (
            <p role="status" className="text-destructive text-sm">
              {t('Op een inkooporder van deze factuur is al een uitgave (geen voorraad) geboekt. Boek dezelfde vracht of kosten niet twee keer:')}{' '}
              {doubled.map((expense, index) => (
                <span key={expense.id}>{index > 0 && ', '}<Link className="underline underline-offset-4" href="/admin/uitgaven">{expense.description} {money(expense.amount_cents)} ({expense.date_incurred})</Link></span>
              ))}
            </p>
          )}
        </CardContent>
      </Card>

      {costInvoice && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('Kosten verdelen over eerdere facturen')}</CardTitle>
            <CardDescription>{t('Voor een factuur van de expediteur of de douane: kies de geboekte facturen waar deze kosten bij horen. Bij het boeken worden de kosten over hun artikelen verdeeld. Laat alles leeg als de kosten nergens bij horen.')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2">
            {targets.length === 0 && <p className="text-muted-foreground text-sm">{t('Geen geboekte facturen met artikelen in de laatste 120 dagen.')}</p>}
            {fx.basis === 'none' && chosen.size > 0 && <p className="text-destructive text-sm">{t('Kies bij Kosten verdelen naar waarde of naar aantal.')}</p>}
            {targets.map((target) => (
              <div key={target.id} className="grid gap-1">
                <label className="flex flex-wrap items-center gap-2 text-sm">
                  <input type="checkbox" checked={chosen.has(target.id)} onChange={(e) => toggle(target.id, e.target.checked)} />
                  <span className="tabular-nums">{target.invoice_date}</span> · {target.supplier_name} · <span className="font-medium">{target.invoice_ref}</span>
                  <span className="text-muted-foreground tabular-nums">{money(target.goods_cents)} · {target.pieces} {t('st.')}</span>
                </label>
                {chosen.has(target.id) && (
                  <ul className="text-muted-foreground ml-6 text-xs tabular-nums">
                    {target.lines.map((line) => (
                      <li key={line.line_id}>
                        {line.sku || line.article_code} × {line.quantity}: {unit(spread.get(line.line_id) ?? 0)} ({unit((spread.get(line.line_id) ?? 0) / line.quantity)} {t('p.st.')})
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="grid gap-3 pt-6 sm:grid-cols-4">
          <div className="grid gap-1.5"><Label>{t('Regels excl. btw')}</Label><p className="h-9 py-2 tabular-nums">{shown(sum)}{foreign && <span className="text-muted-foreground text-xs"> · {money(toEuro(sum))}</span>}</p></div>
          <div className="grid gap-1.5">
            <Label htmlFor="pi-vat">{foreign ? `${t('Btw')} ${fx.currency}` : t('Btw €')}</Label>
            <div className="flex gap-2">
              <Input id="pi-vat" inputMode="decimal" placeholder="0" value={head.vat} onChange={(e) => setHead({ ...head, vat: e.target.value })} />
              <Button type="button" variant="outline" onClick={() => setHead({ ...head, vat: toInput(Math.round(sum * 0.21)) })}>21%</Button>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="pi-total">{foreign ? `${t('Factuurtotaal incl. btw')} ${fx.currency}` : t('Factuurtotaal incl. btw €')}</Label>
            <Input id="pi-total" inputMode="decimal" required value={head.total} onChange={(e) => setHead({ ...head, total: e.target.value })} />
            {foreign && finite(total) && <span className="text-muted-foreground text-xs tabular-nums">{t('Geboekt in euro')}: {money(toEuro(total))}</span>}
          </div>
          <div className="grid gap-1.5">
            <Label>{t('Controle')}</Label>
            <p className={`h-9 py-2 text-sm ${gap !== null && Math.abs(gap) > 5 ? 'text-destructive' : 'text-muted-foreground'}`}>
              {gap === null ? t('Vul het totaal in.') : Math.abs(gap) <= 5 ? t('Regels + btw = totaal.') : `${t('Verschil')} ${shown(gap)}`}
            </p>
          </div>
          <div className="grid gap-1.5 sm:col-span-4"><Label htmlFor="pi-note">{t('Notitie')}</Label><Input id="pi-note" maxLength={300} value={head.note} onChange={(e) => setHead({ ...head, note: e.target.value })} /></div>
          {unreceived > 0 && (
            <label className="flex flex-wrap items-center gap-2 text-sm sm:col-span-4">
              <input type="checkbox" checked={early} onChange={(e) => setEarly(e.target.checked)} />
              {t('Factuur vóór levering boeken')}
              <span className="text-muted-foreground text-xs">
                {t('Van')} {unreceived} {t('regel(s) zijn de goederen nog niet ontvangen. Normaal ontvangt het magazijn eerst (Inkoop → Ontvangen); boekt u nu, dan zet de factuur alleen de kostprijs en komen de stuks op die prijs binnen.')}
              </span>
            </label>
          )}
          {error && <p role="alert" className="text-destructive text-sm sm:col-span-4">{t(error)}</p>}
          <div className="flex flex-wrap gap-2 sm:col-span-4">
            <Button type="button" disabled={busy} onClick={() => submit(true)}>{t('Boeken')}</Button>
            <Button variant="outline" disabled={busy}>{t('Concept opslaan')}</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={discard}>{id ? t('Concept verwijderen') : t('Annuleren')}</Button>
          </div>
          <p className="text-muted-foreground text-xs sm:col-span-4">{t('Boeken zet de factuur bij de crediteur en corrigeert de gemiddelde kostprijs van de ontvangen stuks die nog op voorraad liggen. Wat al verkocht is, blijft op de oude kostprijs staan; dat verschil ziet u daarna op de factuur.')}</p>
        </CardContent>
      </Card>
    </form>
  );
}

/**
 * Minimum card for a read line that is not in the catalogue, prefilled from the
 * document. Posts to the inkoop 'article' action — the same quick card as the
 * order screen, so the same rule holds: an existing SKU or EAN returns that card
 * instead of a second one.
 */
function QuickArticle({ draft, onClose, onCreated }: { draft: ScanRow | null; onClose: () => void; onCreated: (code: string) => void }) {
  const { t } = usePreviewLanguage();
  const [form, setForm] = useState({ name: '', sku: '', ean: '', ref: '', condition: 'new', category: 'Werkplaats', tracking: 'quantity', cost: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [opened, setOpened] = useState<ScanRow | null>(null);
  if (draft !== opened) {
    setOpened(draft);
    if (draft) {
      setForm({
        name: draft.description.slice(0, 180), sku: '', ean: draft.ean ?? '', ref: draft.supplier_ref ?? '',
        condition: 'new', category: 'Werkplaats', tracking: 'quantity', cost: draft.unit_price_cents == null ? '' : toInput(draft.unit_price_cents),
      });
      setError('');
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const cost = form.cost.trim() === '' ? null : toCents(form.cost);
    if (cost !== null && !Number.isFinite(cost)) { setError('Controleer de inkoopprijs.'); return; }
    setBusy(true); setError('');
    const response = await fetch('/api/admin/inkoop', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'article', ...form, cost }),
    }).catch(() => null);
    const body = await response?.json().catch(() => null);
    setBusy(false);
    if (!response?.ok || !body?.article?.id) { setError(body?.error ?? 'Opslaan mislukt.'); return; }
    onCreated(body.article.id);
  }

  return (
    <Sheet open={draft !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t('Nieuw artikel')}</SheetTitle>
          <SheetDescription>{t('Deze regel staat niet in de catalogus. Vul het minimum in; het artikel komt meteen op deze factuur.')}</SheetDescription>
        </SheetHeader>
        <form onSubmit={save} className="grid gap-3 px-4">
          <div className="grid gap-1.5"><Label htmlFor="pq-name">{t('Artikelnaam')}</Label><Input id="pq-name" required maxLength={180} autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pq-sku">SKU</Label><Input id="pq-sku" maxLength={80} value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value.toUpperCase() })} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pq-ean">EAN</Label><Input id="pq-ean" inputMode="numeric" pattern="\d{8,14}" value={form.ean} onChange={(e) => setForm({ ...form, ean: e.target.value.trim() })} placeholder={t('optioneel')} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pq-ref">{t('Leveranciersreferentie')}</Label><Input id="pq-ref" maxLength={80} value={form.ref} onChange={(e) => setForm({ ...form, ref: e.target.value })} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pq-category">{t('Categorie')}</Label><Input id="pq-category" required maxLength={80} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} /></div>
          <div className="grid gap-1.5">
            <Label htmlFor="pq-tracking">{t('Registratie')}</Label>
            <select id="pq-tracking" className="border-input bg-background h-9 rounded-md border px-3 text-sm" value={form.tracking} onChange={(e) => setForm({ ...form, tracking: e.target.value })}>
              <option value="quantity">{t('Aantal')}</option><option value="serial">{t('Serienummer')}</option>
            </select>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="pq-cost">{t('Inkoopprijs € (optioneel)')}</Label><Input id="pq-cost" inputMode="decimal" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} /></div>
          {error && <p role="alert" className="text-destructive text-sm">{t(error)}</p>}
          <div className="flex gap-2">
            <Button disabled={busy}>{t('Artikel toevoegen')}</Button>
            <Button type="button" variant="outline" onClick={onClose}>{t('Annuleren')}</Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// A booked (or cancelled) invoice: the three-way match and what it did to the cost
// ---------------------------------------------------------------------------
function Booked({ invoice, lines, allocations, received, stepper }: Current & { stepper: InvoiceStepperCounts | null }) {
  const { t } = usePreviewLanguage();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Geboekt -> Ontvangen -> Afwijkingen -> Na-telling: one click to wherever each is handled.
  const goods = lines.filter((line) => line.kind === 'goods');
  const poIds = [...new Set(goods.map((line) => line.po_id).filter((id): id is string => !!id))];
  const steps = invoice.status === 'confirmed' && stepper ? purchaseInvoiceSteps(
    {
      linesTotal: goods.length, linesReceived: goods.filter((line) => line.received != null && line.ordered != null && line.received >= line.ordered).length,
      deviationsOpen: stepper.deviationsOpen, drawersOpen: stepper.drawersOpen,
    },
    {
      receiving: poIds.length === 1 ? `/admin/inkoop#purchase-${poIds[0]}` : poIds.length > 1 ? '/admin/inkoop' : null,
      deviations: '/admin/inkoop#afwijkingen', counts: '/admin/voorraad#te-tellen-na-ontvangst',
    },
  ) : null;

  async function cancel() {
    const note = window.prompt(t('Waarom wordt deze factuur geannuleerd? De kostprijscorrectie en de crediteurboeking worden teruggedraaid.'));
    if (note === null) return;
    setBusy(true); setError('');
    const result = await call({ action: 'cancel', id: invoice.id, note });
    setBusy(false);
    if (result.error) { setError(result.error); return; }
    router.refresh();
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {invoice.invoice_ref} · <Link className="underline-offset-4 hover:underline" href={`/admin/leveranciers/${invoice.supplier_id}?tab=facturen`}>{invoice.supplier_name}</Link>{' '}
            <Badge variant={STATUS[invoice.status][1]}>{t(STATUS[invoice.status][0])}</Badge>
          </CardTitle>
          <CardDescription>
            {t('Factuurdatum')} {invoice.invoice_date} · {t('Totaal incl. btw')} {money(invoice.total_cents)} · {t('waarvan btw')} {money(invoice.vat_cents)}
            {invoice.currency !== 'EUR' && ` · ${t('Factuur in')} ${invoice.currency} ${inCurrency(invoice.doc_total_cents, invoice.currency)}, ${t('koers')} ${String(invoice.fx_rate).replace('.', ',')} ${t('per 1 euro')} (${invoice.fx_rate_date ?? '—'}, ${t(invoice.fx_source === 'ecb' ? 'ECB' : 'handmatig')})`}
            {lines.some((line) => line.kind === 'charge') && ` · ${t('Kosten verdelen')}: ${t(BASIS[invoice.charge_basis])}`}
            {invoice.status === 'confirmed' && !invoice.ledger_posted && ` · ${t('gekoppeld aan een eerder geboekte crediteurboeking')}`}
            {invoice.cancel_note && ` · ${t('Geannuleerd')}: ${invoice.cancel_note}`}
          </CardDescription>
          {steps && (
            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              {steps.map((step, index) => (
                <span key={step.key} className="flex items-center gap-1.5">
                  {index > 0 && <span className="text-muted-foreground" aria-hidden="true">→</span>}
                  {step.href
                    ? <Link href={step.href} className="underline underline-offset-4">{t(step.label)}</Link>
                    : <span className={step.done ? 'text-muted-foreground' : ''}>{t(step.label)}</span>}
                </span>
              ))}
            </div>
          )}
        </CardHeader>
        <CardContent className="grid gap-3">
          <Table>
            <TableHeader><TableRow>
              <TableHead>{t('Regel')}</TableHead><TableHead className="text-right">{t('Besteld')}</TableHead><TableHead className="text-right">{t('Ontvangen')}</TableHead>
              <TableHead className="text-right">{t('Gefactureerd')}</TableHead><TableHead className="text-right">{t('Orderprijs')}</TableHead><TableHead className="text-right">{t('Factuurprijs p.st.')}</TableHead>
              <TableHead className="text-right">{t('Toegerekende kosten')}</TableHead><TableHead className="text-right">{t('Kostprijs incl. kosten p.st.')}</TableHead>
              <TableHead className="text-right">{t('Regelbedrag excl.')}</TableHead><TableHead className="text-right">{t('In voorraadwaarde')}</TableHead><TableHead className="text-right">{t('Al verkocht')}</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {lines.map((line) => (
                <TableRow key={line.line_id}>
                  <TableCell>
                    {line.kind === 'charge'
                      ? <><Badge variant="outline">{t('Kosten')}</Badge> {line.description}</>
                      : <><Link className="font-medium underline-offset-4 hover:underline" href={`/admin/voorraad/artikel/${encodeURIComponent(line.article_code ?? '')}`}>{line.sku || line.article_code}</Link> <span className="text-muted-foreground text-sm">{line.article_name}</span>{!line.po_line_id && <Badge variant="outline" className="ml-2">{t('zonder order')}</Badge>}</>}
                    {received.filter((share) => share.target_line_id === line.line_id && share.charge_status === 'confirmed').map((share) => (
                      <div key={share.id} className="text-muted-foreground text-xs">
                        + {t('kosten van')} <Link className="underline underline-offset-4" href={`${base}?id=${share.charge_invoice_id}`}>{share.charge_ref}</Link>: {unit(share.amount_cents)}
                      </div>
                    ))}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{line.ordered ?? '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.received ?? '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.kind === 'charge' ? '—' : line.quantity}{line.invoiced_elsewhere > 0 && <span className="text-muted-foreground text-xs"> (+{line.invoiced_elsewhere})</span>}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.kind === 'charge' ? '—' : unit(line.order_unit_cost_cents)}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.kind === 'charge' ? '—' : unit(line.goods_unit_cost_cents)}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.kind === 'charge' || !line.allocated_charge_cents ? '—' : unit(line.allocated_charge_cents)}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.kind === 'charge' ? '—' : unit(line.unit_cost_cents)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {money(line.line_total_cents)}
                    {invoice.currency !== 'EUR' && <div className="text-muted-foreground text-xs">{inCurrency(line.doc_total_cents, invoice.currency)}</div>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{line.stock_adjust_cents ? money(Math.round(line.stock_adjust_cents)) : '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.variance_cents ? money(Math.round(line.variance_cents)) : '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {allocations.length > 0 && (
            <>
              <h3 className="text-sm font-medium">{t('Verdeeld over eerdere facturen')}</h3>
              <Table>
                <TableHeader><TableRow>
                  <TableHead>{t('Factuur')}</TableHead><TableHead>{t('Artikel')}</TableHead><TableHead className="text-right">{t('Bedrag')}</TableHead>
                  <TableHead className="text-right">{t('Ontvangen')}</TableHead><TableHead className="text-right">{t('In voorraadwaarde')}</TableHead><TableHead className="text-right">{t('Al verkocht')}</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {allocations.map((share) => (
                    <TableRow key={share.id}>
                      <TableCell><Link className="underline underline-offset-4" href={`${base}?id=${share.target_invoice_id}`}>{share.target_ref}</Link></TableCell>
                      <TableCell><span className="font-medium">{share.sku || share.article_code}</span> <span className="text-muted-foreground text-sm">{share.article_name}</span></TableCell>
                      <TableCell className="text-right tabular-nums">{unit(share.amount_cents)}</TableCell>
                      <TableCell className="text-right tabular-nums">{share.received_units} / {share.quantity}</TableCell>
                      <TableCell className="text-right tabular-nums">{share.stock_adjust_cents ? money(Math.round(share.stock_adjust_cents)) : '—'}</TableCell>
                      <TableCell className="text-right tabular-nums">{share.variance_cents ? money(Math.round(share.variance_cents)) : '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
          {invoice.status === 'confirmed' && (
            <p className="text-muted-foreground text-sm">
              {t('Kostprijscorrectie in de voorraadwaarde')}: {money(invoice.stock_adjust_cents)} · {t('prijsverschil op stuks die al weg waren')}: {money(invoice.variance_cents)}.
              {' '}{t('Een bedrag boven nul betekent: de factuur was duurder dan de ontvangst geboekt was.')}
            </p>
          )}
          {error && <p role="alert" className="text-destructive text-sm">{t(error)}</p>}
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline"><Link href={base}>{t('Terug naar de lijst')}</Link></Button>
            {invoice.status === 'confirmed' && <Button variant="outline" disabled={busy} onClick={cancel}>{t('Factuur annuleren')}</Button>}
          </div>
        </CardContent>
      </Card>
    </>
  );
}
