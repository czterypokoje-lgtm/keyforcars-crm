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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { BillableOrderLine, PurchaseInvoice, PurchaseInvoiceLine, PurchaseInvoiceStatus, ReceivedNotInvoiced } from '@/lib/kfcPurchaseInvoices';

/* Purchase invoices with lines (0149): overview, editor (invoice next to the order) and the booked invoice. */

const api = '/api/admin/inkoopfacturen';
const base = '/admin/inkoop/facturen';
type SupplierOption = { id: string; name: string; terms_days: number; active: boolean };
type Current = { invoice: PurchaseInvoice; lines: PurchaseInvoiceLine[] };

const STATUS: Record<PurchaseInvoiceStatus, [string, 'default' | 'secondary' | 'outline']> = {
  draft: ['Concept', 'outline'], confirmed: ['Geboekt', 'default'], cancelled: ['Geannuleerd', 'secondary'],
};
// A bulk price is often not a whole cent per piece: show up to four decimals.
const UNIT = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 4 });
const unit = (cents: number | null | undefined) => (cents == null ? '—' : UNIT.format(cents / 100));
const toInput = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(new Date());
const wholeNumber = (value: string) => (/^\d{1,7}$/.test(value.trim()) ? Number(value.trim()) : NaN);

async function call(body: unknown): Promise<{ error?: string; id?: string }> {
  const response = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const data = await response?.json().catch(() => null);
  return response?.ok ? (data ?? {}) : { error: data?.error ?? 'Opslaan mislukt.' };
}

export default function PurchaseInvoices(props: {
  invoices: PurchaseInvoice[]; open: ReceivedNotInvoiced[]; suppliers: SupplierOption[]; current: Current | null;
  supplier: string | null; orderLines: BillableOrderLine[]; preselectOrder: string | null;
}) {
  const { current, supplier, suppliers } = props;
  if (current && current.invoice.status !== 'draft') return <Booked {...current} />;
  const chosen = suppliers.find((s) => s.id === supplier);
  if (chosen) return <Editor key={current?.invoice.id ?? chosen.id} supplier={chosen} current={current} orderLines={props.orderLines} preselectOrder={props.preselectOrder} />;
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
    if (draft) return { ...line, qty: String(draft.quantity), amount: toInput(draft.line_total_cents) };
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
      qty: String(draft.quantity), amount: toInput(draft.line_total_cents),
    });
  }
  return rows;
}

function Editor({ supplier, current, orderLines, preselectOrder }: { supplier: SupplierOption; current: Current | null; orderLines: BillableOrderLine[]; preselectOrder: string | null }) {
  const { t } = usePreviewLanguage();
  const router = useRouter();
  const draft = current?.invoice;
  const [id, setId] = useState<string | null>(draft?.id ?? null);
  const [head, setHead] = useState({
    ref: draft?.invoice_ref ?? '', date: draft?.invoice_date ?? today(), due: draft?.due_date ?? '',
    total: draft ? toInput(draft.total_cents) : '', vat: draft ? toInput(draft.vat_cents) : '', note: draft?.note ?? '',
  });
  const [rows, setRows] = useState<OrderRow[]>(() => initialRows(orderLines, current, preselectOrder));
  const [extras, setExtras] = useState<ExtraRow[]>(() => (current?.lines ?? []).filter((line) => !line.po_line_id).map((line, index) => ({
    key: index, kind: line.kind, article: line.article_code ?? '', description: line.description ?? '', qty: String(line.quantity), amount: toInput(line.line_total_cents),
  })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const setRow = (lineId: string, patch: Partial<OrderRow>) => setRows((all) => all.map((row) => (row.po_line_id === lineId ? { ...row, ...patch } : row)));
  const setExtra = (key: number, patch: Partial<ExtraRow>) => setExtras((all) => all.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const addExtra = (kind: ExtraRow['kind']) => setExtras((all) => [...all, { key: (all.at(-1)?.key ?? -1) + 1, kind, article: '', description: kind === 'charge' ? 'Verzendkosten' : '', qty: '1', amount: '' }]);

  const used = rows.filter((row) => row.qty.trim() !== '' && row.qty.trim() !== '0');
  const amounts = [...used.map((row) => toCents(row.amount)), ...extras.map((row) => toCents(row.amount))];
  const sum = amounts.reduce<number>((total, cents) => total + (cents != null && Number.isFinite(cents) ? cents : 0), 0);
  const vat = toCents(head.vat) ?? 0;
  const total = toCents(head.total);
  const gap = total != null && Number.isFinite(total) && Number.isFinite(vat) ? total - sum - vat : null;

  async function submit(book: boolean) {
    setError('');
    if (total === null || !Number.isFinite(total) || total <= 0) { setError('Vul het factuurtotaal incl. btw in.'); return; }
    if (!Number.isFinite(vat) || vat < 0 || vat > total) { setError('Controleer het btw-bedrag.'); return; }
    const lines: Record<string, unknown>[] = [];
    for (const row of used) {
      const qty = wholeNumber(row.qty); const cents = toCents(row.amount);
      if (!Number.isFinite(qty) || qty <= 0 || cents === null || !Number.isFinite(cents) || cents < 0) { setError(`${row.sku || row.article_code}: ${t('vul aantal en regelbedrag in.')}`); return; }
      lines.push({ kind: 'goods', po_line_id: row.po_line_id, quantity: qty, line_total_cents: cents });
    }
    for (const row of extras) {
      const qty = row.kind === 'charge' ? 1 : wholeNumber(row.qty); const cents = toCents(row.amount);
      const label = row.kind === 'charge' ? row.description.trim() : row.article.trim();
      if (!label || !Number.isFinite(qty) || qty <= 0 || cents === null || !Number.isFinite(cents) || cents < 0) { setError('Controleer de extra regels: omschrijving of artikelcode, aantal en bedrag.'); return; }
      lines.push(row.kind === 'charge' ? { kind: 'charge', description: label, line_total_cents: cents } : { kind: 'goods', article_code: label, quantity: qty, line_total_cents: cents });
    }
    if (!lines.length) { setError('Vul bij minstens één regel het aantal en het bedrag in.'); return; }
    if (book && gap !== null && Math.abs(gap) > 5) { setError('De regels plus de btw zijn niet gelijk aan het factuurtotaal. Controleer de bedragen voordat u boekt.'); return; }

    setBusy(true);
    const saved = await call({
      action: 'save', id, supplier: supplier.id, invoice_ref: head.ref, invoice_date: head.date || null, due_date: head.due || null,
      total_cents: total, vat_cents: vat, note: head.note, lines,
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
        </CardContent>
      </Card>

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
              <TableHead className="text-right">{t('Factuurprijs p.st.')}</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {rows.length === 0 && <TableRow><TableCell colSpan={9} className="text-muted-foreground py-8 text-center">{t('Deze leverancier heeft geen inkoopregels die nog gefactureerd kunnen worden.')}</TableCell></TableRow>}
              {rows.map((row) => {
                const qty = wholeNumber(row.qty); const cents = toCents(row.amount);
                const price = Number.isFinite(qty) && qty > 0 && cents != null && Number.isFinite(cents) ? cents / qty : null;
                const differs = price !== null && row.unit_cost_cents != null && Math.abs(price - row.unit_cost_cents) >= 0.5;
                const tooMany = Number.isFinite(qty) && qty + row.invoiced > Math.max(row.ordered, row.received);
                return (
                  <TableRow key={row.po_line_id}>
                    <TableCell className="text-muted-foreground whitespace-nowrap text-sm">{row.order_date || '—'}</TableCell>
                    <TableCell><span className="font-medium">{row.sku || row.article_code}</span> <span className="text-muted-foreground text-sm">{row.article_name}</span></TableCell>
                    <TableCell className="text-right tabular-nums">{row.ordered}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.received}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.invoiced}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.unit_cost_cents == null ? t('geen prijs') : money(row.unit_cost_cents)}</TableCell>
                    <TableCell><Input aria-label={`${t('Aantal')} ${row.sku || row.article_code}`} inputMode="numeric" value={row.qty} aria-invalid={tooMany} onChange={(e) => setRow(row.po_line_id, { qty: e.target.value })} /></TableCell>
                    <TableCell><Input aria-label={`${t('Regelbedrag excl.')} ${row.sku || row.article_code}`} inputMode="decimal" value={row.amount} onChange={(e) => setRow(row.po_line_id, { amount: e.target.value })} /></TableCell>
                    <TableCell className="text-right tabular-nums">
                      {price === null ? '—' : unit(price)}
                      {differs && <Badge variant="destructive" className="ml-2">{price! > row.unit_cost_cents! ? '+' : '−'}{unit(Math.abs(price! - row.unit_cost_cents!))}</Badge>}
                      {tooMany && <div className="text-destructive text-xs">{t('meer dan besteld en ontvangen')}</div>}
                    </TableCell>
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
          <CardDescription>{t('Kosten op de factuur die geen artikel zijn (verzendkosten, toeslagen), of een artikel zonder inkooporder. Kosten worden nu nog niet over de artikelen verdeeld.')}</CardDescription>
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
              <Button type="button" variant="ghost" size="icon" aria-label={t('Regel verwijderen')} onClick={() => setExtras((all) => all.filter((other) => other.key !== row.key))}><Trash2 className="size-4" /></Button>
            </div>
          ))}
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => addExtra('charge')}><Plus className="size-4" /> {t('Kosten')}</Button>
            <Button type="button" variant="outline" size="sm" onClick={() => addExtra('goods')}><Plus className="size-4" /> {t('Artikel zonder order')}</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="grid gap-3 pt-6 sm:grid-cols-4">
          <div className="grid gap-1.5"><Label>{t('Regels excl. btw')}</Label><p className="h-9 py-2 tabular-nums">{money(sum)}</p></div>
          <div className="grid gap-1.5">
            <Label htmlFor="pi-vat">{t('Btw €')}</Label>
            <div className="flex gap-2">
              <Input id="pi-vat" inputMode="decimal" placeholder="0" value={head.vat} onChange={(e) => setHead({ ...head, vat: e.target.value })} />
              <Button type="button" variant="outline" onClick={() => setHead({ ...head, vat: toInput(Math.round(sum * 0.21)) })}>21%</Button>
            </div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="pi-total">{t('Factuurtotaal incl. btw €')}</Label><Input id="pi-total" inputMode="decimal" required value={head.total} onChange={(e) => setHead({ ...head, total: e.target.value })} /></div>
          <div className="grid gap-1.5">
            <Label>{t('Controle')}</Label>
            <p className={`h-9 py-2 text-sm ${gap !== null && Math.abs(gap) > 5 ? 'text-destructive' : 'text-muted-foreground'}`}>
              {gap === null ? t('Vul het totaal in.') : Math.abs(gap) <= 5 ? t('Regels + btw = totaal.') : `${t('Verschil')} ${money(gap)}`}
            </p>
          </div>
          <div className="grid gap-1.5 sm:col-span-4"><Label htmlFor="pi-note">{t('Notitie')}</Label><Input id="pi-note" maxLength={300} value={head.note} onChange={(e) => setHead({ ...head, note: e.target.value })} /></div>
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

// ---------------------------------------------------------------------------
// A booked (or cancelled) invoice: the three-way match and what it did to the cost
// ---------------------------------------------------------------------------
function Booked({ invoice, lines }: Current) {
  const { t } = usePreviewLanguage();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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
            {invoice.status === 'confirmed' && !invoice.ledger_posted && ` · ${t('gekoppeld aan een eerder geboekte crediteurboeking')}`}
            {invoice.cancel_note && ` · ${t('Geannuleerd')}: ${invoice.cancel_note}`}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <Table>
            <TableHeader><TableRow>
              <TableHead>{t('Regel')}</TableHead><TableHead className="text-right">{t('Besteld')}</TableHead><TableHead className="text-right">{t('Ontvangen')}</TableHead>
              <TableHead className="text-right">{t('Gefactureerd')}</TableHead><TableHead className="text-right">{t('Orderprijs')}</TableHead><TableHead className="text-right">{t('Factuurprijs p.st.')}</TableHead>
              <TableHead className="text-right">{t('Regelbedrag excl.')}</TableHead><TableHead className="text-right">{t('In voorraadwaarde')}</TableHead><TableHead className="text-right">{t('Al verkocht')}</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {lines.map((line) => (
                <TableRow key={line.line_id}>
                  <TableCell>
                    {line.kind === 'charge'
                      ? <><Badge variant="outline">{t('Kosten')}</Badge> {line.description}</>
                      : <><Link className="font-medium underline-offset-4 hover:underline" href={`/admin/voorraad/artikel/${encodeURIComponent(line.article_code ?? '')}`}>{line.sku || line.article_code}</Link> <span className="text-muted-foreground text-sm">{line.article_name}</span>{!line.po_line_id && <Badge variant="outline" className="ml-2">{t('zonder order')}</Badge>}</>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{line.ordered ?? '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.received ?? '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.kind === 'charge' ? '—' : line.quantity}{line.invoiced_elsewhere > 0 && <span className="text-muted-foreground text-xs"> (+{line.invoiced_elsewhere})</span>}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.kind === 'charge' ? '—' : unit(line.order_unit_cost_cents)}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.kind === 'charge' ? '—' : unit(line.unit_cost_cents)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(line.line_total_cents)}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.stock_adjust_cents ? money(Math.round(line.stock_adjust_cents)) : '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.variance_cents ? money(Math.round(line.variance_cents)) : '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
