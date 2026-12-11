'use client';

import { PreviewProductName, PreviewText, usePreviewLanguage } from '@/app/admin/PreviewLanguage';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { PurchaseOrder } from '@/lib/kfcInventory';
import Link from 'next/link';
import { SupplierDialog } from '@/app/admin/leveranciers/shared';
import { euroToCents } from '@/lib/money';

const api = '/api/admin/inkoop';
const MONEY = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
const STATUS: Record<PurchaseOrder['status'], [string, 'default' | 'secondary' | 'outline' | 'destructive']> = {
  draft: ['Concept', 'outline'], ordered: ['Besteld', 'default'], received: ['Ontvangen', 'secondary'], cancelled: ['Geannuleerd', 'destructive'],
  closed: ['Afgesloten', 'secondary'],
};
/** Phone: 16 px text (no iOS zoom) and 44 px touch targets; compact again from sm up. */
const TOUCH = 'h-11 text-base sm:h-9 sm:text-sm';
type CatalogItem = { tracking?: string; cost?: string; id: string; name: string; sku: string };
type DraftLine = { article: string; label: string; quantity: string; cost: string };
type SupplierOption = { id: string; name: string; terms_days: number; lead_time_days: number | null; active: boolean; city: string | null };
/** One difference found at receipt (0158); mirrors ReceiptDeviation in kfcInventory.ts. */
type Deviation = {
  id: number; kind: 'surplus' | 'shortage'; order_id: string; supplier: string; article_code: string; name: string; sku: string;
  expected: number; counted: number; difference: number; bin: string | null; photo: number | null;
  note: string | null; created_at: string; by: string | null;
};
type SupplierPrice = { price_cents: number | null; supplier_sku: string | null; min_qty: number };
const centsToInput = (cents: number) => String(cents / 100).replace('.', ',');

type Reply = { ok: boolean; error?: string; message?: string };

async function post(body: unknown): Promise<Reply> {
  const response = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const data = (await response?.json().catch(() => null)) as Reply | null;
  if (response?.ok) return { ok: true, message: data?.message };
  return { ok: false, error: data?.error ?? 'Opslaan mislukt.' };
}

export default function Inkoop({ orders, canEdit, initialSupplier = '' }: { orders: PurchaseOrder[]; canEdit: boolean; initialSupplier?: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  // Open receipt deviations (0158). Office only; the API refuses anyone else, so the list stays empty there.
  const [deviations, setDeviations] = useState<Deviation[]>([]);
  const loadDeviations = () => {
    if (!canEdit) return Promise.resolve();
    return fetch(`${api}?deviations=1`).then((r) => (r.ok ? r.json() : { deviations: [] }))
      .then((body: { deviations?: Deviation[] }) => setDeviations(body.deviations ?? [])).catch(() => undefined);
  };
  useEffect(() => { void loadDeviations(); }, [canEdit]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(key: string, body: unknown): Promise<Reply> {
    setBusy(key); setError(''); setNotice('');
    const result = await post(body);
    setBusy('');
    if (!result.ok) { setError(result.error ?? 'Opslaan mislukt.'); return result; }
    if (result.message) setNotice(result.message);
    void loadDeviations();
    router.refresh();
    return result;
  }

  const open = orders.filter((o) => o.status === 'draft' || o.status === 'ordered');
  // Finished: received in full, cancelled as a draft, or closed short (0139).
  const closed = orders.filter((o) => o.status === 'received' || o.status === 'cancelled' || o.status === 'closed');

  return (
    <div className="flex flex-col gap-6">
      {error && <p role="alert" className="text-destructive text-sm"><PreviewText>{error}</PreviewText></p>}
      {notice && <p role="status" className="text-sm font-medium"><PreviewText>{notice}</PreviewText></p>}
      {canEdit && <NewOrder initialSupplier={initialSupplier} onSaved={() => router.refresh()} />}
      {canEdit && deviations.length > 0 && <Deviations rows={deviations} busy={busy} run={run} />}
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Open <span className="text-muted-foreground font-normal">· {open.length}</span>
          {deviations.length > 0 && <Badge variant="destructive" className="ml-2">{deviations.length} <PreviewText>{deviations.length === 1 ? 'afwijking' : 'afwijkingen'}</PreviewText></Badge>}
        </h2>
        {open.length === 0
          ? <p className="text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-sm"><PreviewText>{"Niets besteld. Het bestelvoorstel onder Voorraad opent hier een concept."}</PreviewText></p>
          : open.map((order) => <Order key={order.id} order={order} canEdit={canEdit} office={canEdit} busy={busy} run={run} />)}
      </section>
      {closed.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold"><PreviewText>{"Afgehandeld"}</PreviewText> <span className="text-muted-foreground font-normal">· {closed.length}</span></h2>
          {closed.slice(0, 20).map((order) => <Order key={order.id} order={order} canEdit={false} office={canEdit} busy={busy} run={run} />)}
        </section>
      )}
    </div>
  );
}

/** Base64 without a data: prefix, in chunks so a 10 MB PDF does not overflow the call stack. */
async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Supplier invoice number and the invoice/receipt itself (0111). Editable on every
 * order, closed ones too: the paperwork often arrives after the goods.
 */
function InvoiceBox({ order, office, busy, run }: { order: PurchaseOrder; office: boolean; busy: string; run: (key: string, body: unknown) => Promise<Reply> }) {
  const { t } = usePreviewLanguage();
  const [ref, setRef] = useState(order.invoice_ref ?? '');
  const [problem, setProblem] = useState('');
  if (!office) return order.invoice_ref ? <p className="text-muted-foreground w-full text-sm">{t('Factuurnr.')} {order.invoice_ref}</p> : null;

  async function upload(file: File | undefined) {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { setProblem(t('Bestand is groter dan 10 MB.')); return; }
    setProblem('');
    await run(`${order.id}/doc`, { action: 'document', id: order.id, type: file.type, data: await toBase64(file) });
  }

  return (
    <div className="flex w-full flex-wrap items-center gap-3 text-sm">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run(`${order.id}/ref`, { action: 'invoice_ref', id: order.id, invoice_ref: ref }); }}>
        <Input className="w-56" maxLength={80} value={ref} onChange={(e) => setRef(e.target.value)} placeholder={t('Factuurnummer leverancier')} aria-label={t('Factuurnummer leverancier')} />
        <Button size="sm" variant="outline" disabled={busy === `${order.id}/ref` || ref === (order.invoice_ref ?? '')}>{t('Opslaan')}</Button>
      </form>
      <a href={'/admin/uitgaven/nieuw?inkoop='+order.id} className="underline">{t('Niet-voorraadkosten registreren')}</a>
      {order.supplier_id && order.status !== 'draft' && order.status !== 'cancelled' && <Link href={`/admin/inkoop/facturen?leverancier=${order.supplier_id}&po=${order.id}`} className="underline underline-offset-4">{t('Inkoopfactuur boeken')}</Link>}
      {order.document_type && <a className="underline underline-offset-4" href={`${api}?document=${order.id}`} target="_blank" rel="noreferrer">{t('Factuur bekijken')}</a>}
      <label className={`cursor-pointer underline underline-offset-4 ${busy === `${order.id}/doc` ? 'pointer-events-none opacity-50' : ''}`}>
        {order.document_type ? t('Vervangen') : t('Factuur of bon toevoegen')}
        <input type="file" className="sr-only" accept="application/pdf,image/jpeg,image/png" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      {problem && <span className="text-destructive">{problem}</span>}
    </div>
  );
}

/** Cancelling a draft used to fire on the first tap; now it asks first. */
function CancelDraft({ order, busy, run }: { order: PurchaseOrder; busy: boolean; run: (key: string, body: unknown) => Promise<Reply> }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={busy}><PreviewText>{"Annuleer"}</PreviewText></Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle><PreviewText>{"Concept annuleren?"}</PreviewText></DialogTitle>
          <DialogDescription>{order.supplier} · {order.lines.length} {order.lines.length === 1 ? 'regel' : 'regels'}. <PreviewText>{"Het concept wordt geannuleerd en kan daarna niet meer besteld of ontvangen worden."}</PreviewText></DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className={TOUCH} onClick={() => setOpen(false)}><PreviewText>{"Terug"}</PreviewText></Button>
          {/* A failure shows in the page's role="alert" line, so the dialog closes either way. */}
          <Button type="button" variant="destructive" className={TOUCH} disabled={busy}
            onClick={async () => { await run(order.id, { action: 'status', id: order.id, status: 'cancelled' }); setOpen(false); }}>
            <PreviewText>{"Ja, annuleer concept"}</PreviewText>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Close an ordered order short (0139): the supplier will not send the rest.
 * Shows per line what was ordered, received and what will not come, and asks why.
 */
function CloseShort({ order }: { order: PurchaseOrder }) {
  const { t } = usePreviewLanguage();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  // Office only, so the quantities are never stripped here (0158); ?? 0 keeps the types honest.
  const rest = order.lines.reduce((sum, line) => sum + Math.max((line.quantity ?? 0) - (line.received ?? 0), 0), 0);
  const received = order.lines.reduce((sum, line) => sum + (line.received ?? 0), 0);
  // Posts directly (not via run) so a refusal shows inside the dialog, next to the reason.

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!reason.trim()) { setProblem(t('Geef een reden voor het afsluiten.')); return; }
    setSaving(true); setProblem('');
    const { ok, error } = await post({ action: 'close', id: order.id, reason: reason.trim() });
    setSaving(false);
    if (!ok) { setProblem(error ?? 'Opslaan mislukt.'); return; }
    setOpen(false); setReason('');
    router.refresh();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) setProblem(''); }}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className={TOUCH} disabled={saving}><PreviewText>{"Sluit order af (rest komt niet)"}</PreviewText></Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle><PreviewText>{"Order afsluiten"}</PreviewText> · {order.supplier}</DialogTitle>
          <DialogDescription>
            {received > 0
              ? <PreviewText>{"Wat ontvangen is blijft op voorraad. De rest telt niet meer als onderweg en er kan niets meer op deze order ontvangen worden."}</PreviewText>
              : <PreviewText>{"Er is nog niets ontvangen. De hele order telt niet meer als onderweg en er kan niets meer op ontvangen worden."}</PreviewText>}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={confirm} className="grid gap-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead><PreviewText>{"Artikel"}</PreviewText></TableHead>
                <TableHead className="text-right"><PreviewText>{"Besteld"}</PreviewText></TableHead>
                <TableHead className="text-right"><PreviewText>{"Ontvangen"}</PreviewText></TableHead>
                <TableHead className="text-right"><PreviewText>{"Komt niet"}</PreviewText></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.lines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell className="max-w-40 truncate"><PreviewProductName sku={line.sku}>{line.name}</PreviewProductName></TableCell>
                  <TableCell className="text-right tabular-nums">{line.quantity}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.received}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{Math.max((line.quantity ?? 0) - (line.received ?? 0), 0)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="text-sm"><PreviewText>{"Totaal dat niet komt"}</PreviewText>: <span className="font-medium tabular-nums">{rest}</span></p>
          <div className="grid gap-1.5">
            <Label htmlFor={`close-reason-${order.id}`}><PreviewText>{"Reden (verplicht)"}</PreviewText></Label>
            <Textarea id={`close-reason-${order.id}`} required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)}
              className="min-h-20 text-base sm:text-sm" placeholder={t('Bijv. leverancier heeft de rest geannuleerd, niet meer leverbaar')} aria-invalid={!!problem || undefined} />
          </div>
          {problem && <p role="alert" className="text-destructive text-sm"><PreviewText>{problem}</PreviewText></p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className={TOUCH} onClick={() => setOpen(false)}><PreviewText>{"Terug"}</PreviewText></Button>
            <Button type="submit" className={TOUCH} disabled={saving || !reason.trim()}><PreviewText>{"Order afsluiten"}</PreviewText></Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Order({ order, canEdit, office, busy, run }: { order: PurchaseOrder; canEdit: boolean; office: boolean; busy: string; run: (key: string, body: unknown) => Promise<Reply> }) {
  const { english, t } = usePreviewLanguage();
  const day = new Intl.DateTimeFormat(english ? 'en-GB' : 'nl-NL', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Amsterdam' });
  const [label, variant] = STATUS[order.status];
  const [receiving, setReceiving] = useState<Record<string, { quantity: string; shelf: string; box: string }>>({});
  const field = (line: string, key: 'quantity' | 'shelf' | 'box', value: string) =>
    setReceiving((all) => ({ ...all, [line]: { ...(all[line] ?? { quantity: '', shelf: '', box: '' }), [key]: value } }));
  const receiptKeys = useRef(new Map<string,{fingerprint:string;id:string}>());
  const [photoError,setPhotoError] = useState('');
  const showCost = order.lines.some((l) => l.unit_cost_cents !== null);
  /*
   * Blind receiving (0158). The server strips quantity, received and cost for a
   * warehouse user while the setting is on, so a null quantity *is* the signal:
   * this person counts what is in the box and never sees what was expected.
   */
  const blind = order.lines.some((l) => l.quantity === null);

  return (
    <Card id={'purchase-'+order.id}>
      <CardHeader className="flex flex-row flex-wrap items-center gap-3">
        <CardTitle className="text-base">{office && order.supplier_id ? <Link className="underline-offset-4 hover:underline" href={`/admin/leveranciers/${order.supplier_id}`}>{order.supplier}</Link> : order.supplier}</CardTitle>
        <Badge variant={variant}>{t(label)}</Badge>
        <CardDescription>
          {order.status === 'closed' && order.closed_at
            ? `${english ? "closed" : "afgesloten"} ${day.format(new Date(order.closed_at))}`
            : order.status === 'ordered' && order.expected_on ? `${english ? "expected" : "verwacht"} ${day.format(new Date(order.expected_on))}` : `${english ? "created" : "aangemaakt"} ${day.format(new Date(order.created_at))}`}
          {order.note && ` · ${order.note}`}
        </CardDescription>
        {order.status === 'closed' && order.close_reason && (
          <p className="text-muted-foreground w-full text-sm"><PreviewText>{"Reden afsluiten"}</PreviewText>: {order.close_reason}</p>
        )}
        {canEdit && order.status === 'draft' && (
          <div className="ml-auto flex gap-2">
            <Button size="sm" disabled={busy === order.id} onClick={() => run(order.id, { action: 'status', id: order.id, status: 'ordered' })}><PreviewText>{"Markeer als besteld"}</PreviewText></Button>
            <CancelDraft order={order} busy={busy === order.id} run={run} />
          </div>
        )}
        {canEdit && order.status === 'ordered' && (
          <div className="ml-auto flex gap-2">
            <CloseShort order={order} />
          </div>
        )}
        <InvoiceBox order={order} office={office} busy={busy} run={run} />
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead><PreviewText>{"Artikel"}</PreviewText></TableHead><TableHead>SKU</TableHead>
              {!blind && <><TableHead className="text-right"><PreviewText>{"Besteld"}</PreviewText></TableHead><TableHead className="text-right"><PreviewText>{"Ontvangen"}</PreviewText></TableHead><TableHead className="text-right">Open</TableHead></>}
              {showCost && !blind && <TableHead className="text-right"><PreviewText>{"Inkoopprijs"}</PreviewText></TableHead>}
              {order.status === 'ordered' && <TableHead><PreviewText>{"Ontvangst boeken"}</PreviewText></TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {order.lines.map((line) => {
              const openQty = (line.quantity ?? 0) - (line.received ?? 0);
              const draft = receiving[line.id] ?? { quantity: '', shelf: '', box: '' };
              const key = `${order.id}/${line.id}`;
              return (
                <TableRow key={line.id}>
                  <TableCell className="max-w-72 truncate font-medium"><PreviewProductName sku={line.sku}>{line.name}</PreviewProductName>{line.photos.map((id,index) => <a key={id} className="block underline" href={api+'?receiptPhoto='+id} target="_blank" rel="noreferrer">{t('Productfoto')} {index+1}</a>)}</TableCell>
                  <TableCell>{line.sku}</TableCell>
                  {!blind && <>
                    <TableCell className="text-right tabular-nums">{line.quantity}</TableCell>
                    <TableCell className="text-right tabular-nums">{line.received}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {order.status === 'closed' && openQty > 0
                        ? <span className="text-muted-foreground" title={t('Komt niet meer: order afgesloten')}>0 <span className="text-xs">({openQty} {t('komt niet')})</span></span>
                        : openQty}
                    </TableCell>
                  </>}
                  {showCost && !blind && <TableCell className="text-right tabular-nums">{line.unit_cost_cents === null ? '—' : MONEY.format(line.unit_cost_cents / 100)}</TableCell>}
                  {order.status === 'ordered' && (
                    <TableCell>
                      {blind || openQty > 0 ? (
                        <form className="flex flex-wrap gap-2" onSubmit={async (e) => {
                          e.preventDefault();
                          const form = e.currentTarget;
                          const values = new FormData(form);
                          const file = values.get('photo');
                          if (file instanceof File && file.size > 2097152) { setPhotoError(t('Maximaal 2 MB')); return; }
                          try {
                            const image = file instanceof File && file.size ? await toBase64(file) : null;
                            const payload = { action:'receive', line:line.id, quantity:Number(draft.quantity), shelf:draft.shelf, box:draft.box, scan:String(values.get('scan') || '').trim(), photo:image, mime:image && file instanceof File ? file.type : null, all_in:values.get('all_in') === 'on' };
                            // One key per attempt: a retry of the same form reuses it (books once),
                            // a next receipt mints a new one (the entry is dropped on success).
                            const fingerprint = JSON.stringify(payload);
                            let receipt = receiptKeys.current.get(line.id);
                            if (receipt?.fingerprint !== fingerprint) {
                              receipt = { fingerprint, id:crypto.randomUUID() };
                              receiptKeys.current.set(line.id,receipt);
                            }
                            setPhotoError('');
                            if ((await run(key,{...payload,key:receipt.id})).ok) {
                              receiptKeys.current.delete(line.id);
                              form.reset();
                              field(line.id,'quantity','');
                            }
                          } catch { setPhotoError(t('Foto lezen mislukt.')); }
                        }}>
                          <Input className="w-36" name="scan" maxLength={80} placeholder={t("Barcode / artikelcode")} aria-label={t("Barcode / artikelcode")} />
                          <label className="text-xs">{t('Productfoto')} <input type="file" name="photo" accept="image/jpeg,image/png" /></label>
                          {photoError && <span role="alert">{photoError}</span>}
                          {blind
                            ? <Input className="w-28" type="number" required min={0} max={100000} placeholder={t('Geteld aantal')} aria-label={t('Geteld aantal')} value={draft.quantity} onChange={(e) => field(line.id, 'quantity', e.target.value)} />
                            : <Input className="w-20" type="number" required min={1} max={openQty} placeholder={String(openQty)} value={draft.quantity} onChange={(e) => field(line.id, 'quantity', e.target.value)} />}
                          <Input className="w-28" placeholder={t("Stelling")} required value={draft.shelf} onChange={(e) => field(line.id, 'shelf', e.target.value.toUpperCase())} />
                          <Input className="w-24" placeholder={t("Bak")} required value={draft.box} onChange={(e) => field(line.id, 'box', e.target.value.toUpperCase())} />
                          {blind && (
                            <label className="flex items-center gap-2 text-sm">
                              <input type="checkbox" name="all_in" className="size-4" />
                              <PreviewText>{"Alles van deze regel is binnen"}</PreviewText>
                            </label>
                          )}
                          <Button size="sm" disabled={busy === key}><PreviewText>{"Ontvangen"}</PreviewText></Button>
                        </form>
                      ) : <span className="text-muted-foreground text-sm"><PreviewText>{"compleet"}</PreviewText></span>}
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

/**
 * Deviations found at receipt (0158), office only.
 *
 * The warehouse counted blind and the numbers did not match; here is where the
 * difference is settled. A surplus is in the building but not yet in stock
 * ('accept' books it, 'return' sends it back); a shortage is reported with
 * "alles binnen", so either the order closes short or more is still coming.
 */
function Deviations({ rows, busy, run }: { rows: Deviation[]; busy: string; run: (key: string, body: unknown) => Promise<Reply> }) {
  const { english, t } = usePreviewLanguage();
  const when = new Intl.DateTimeFormat(english ? 'en-GB' : 'nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
  const [notes, setNotes] = useState<Record<number, string>>({});

  const settle = (row: Deviation, resolution: 'accept' | 'return' | 'close_short' | 'wait') =>
    run(`afwijking/${row.id}`, { action: 'deviation', id: row.id, resolution, note: notes[row.id] ?? '' });

  return (
    <Card id="afwijkingen" className="border-destructive/40">
      <CardHeader>
        <CardTitle><PreviewText>{"Afwijkingen bij ontvangst"}</PreviewText> <span className="text-muted-foreground font-normal">· {rows.length}</span></CardTitle>
        <CardDescription><PreviewText>{"Het magazijn telde wat er aankwam zonder het verwachte aantal te zien. Een teveel staat nog niet op voorraad; een tekort wacht op jouw besluit."}</PreviewText></CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead><PreviewText>{"Artikel"}</PreviewText></TableHead>
              <TableHead><PreviewText>{"Order"}</PreviewText></TableHead>
              <TableHead className="text-right"><PreviewText>{"Verwacht"}</PreviewText></TableHead>
              <TableHead className="text-right"><PreviewText>{"Geteld"}</PreviewText></TableHead>
              <TableHead className="text-right"><PreviewText>{"Verschil"}</PreviewText></TableHead>
              <TableHead><PreviewText>{"Wie / wanneer"}</PreviewText></TableHead>
              <TableHead><PreviewText>{"Afhandelen"}</PreviewText></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="max-w-56 font-medium">
                  <PreviewProductName sku={row.sku}>{row.name}</PreviewProductName>
                  <span className="text-muted-foreground block text-xs">{row.sku || row.article_code}{row.bin ? ` · ${row.bin}` : ''}</span>
                  {row.photo !== null && <a className="block text-xs underline" href={`${api}?receiptPhoto=${row.photo}`} target="_blank" rel="noreferrer">{t('Foto bij ontvangst')}</a>}
                </TableCell>
                <TableCell><a className="underline underline-offset-4" href={`#purchase-${row.order_id}`}>{row.supplier}</a></TableCell>
                <TableCell className="text-right tabular-nums">{row.expected}</TableCell>
                <TableCell className="text-right tabular-nums">{row.counted}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">{row.difference > 0 ? `+${row.difference}` : row.difference}</TableCell>
                <TableCell className="text-sm">{row.by ?? t('onbekend')}<span className="text-muted-foreground block text-xs">{when.format(new Date(row.created_at))}</span></TableCell>
                <TableCell>
                  <div className="flex flex-col gap-2">
                    <Input className="w-56" maxLength={500} placeholder={t('Notitie (optioneel)')} aria-label={t('Notitie')}
                      value={notes[row.id] ?? ''} onChange={(e) => setNotes((all) => ({ ...all, [row.id]: e.target.value }))} />
                    <div className="flex flex-wrap gap-2">
                      {row.kind === 'surplus' ? (
                        <>
                          <Button size="sm" disabled={busy === `afwijking/${row.id}`} onClick={() => settle(row, 'accept')}><PreviewText>{"Teveel op voorraad nemen"}</PreviewText></Button>
                          <Button size="sm" variant="outline" disabled={busy === `afwijking/${row.id}`} onClick={() => settle(row, 'return')}><PreviewText>{"Retour naar leverancier"}</PreviewText></Button>
                        </>
                      ) : (
                        <>
                          <Button size="sm" variant="outline" disabled={busy === `afwijking/${row.id}`} onClick={() => settle(row, 'close_short')}><PreviewText>{"Order afsluiten (rest komt niet)"}</PreviewText></Button>
                          <Button size="sm" variant="outline" disabled={busy === `afwijking/${row.id}`} onClick={() => settle(row, 'wait')}><PreviewText>{"Rest komt later"}</PreviewText></Button>
                        </>
                      )}
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

/** Active suppliers for the picker; reloaded after a new supplier is made from the form. */
function useSuppliers() {
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [failed, setFailed] = useState(false);
  const load = () => fetch('/api/admin/leveranciers').then((r) => (r.ok ? r.json() : Promise.reject())).then((body: { suppliers: SupplierOption[] }) => { setSuppliers(body.suppliers); setFailed(false); }).catch(() => setFailed(true));
  useEffect(() => { void load(); }, []);
  return { suppliers, failed, reload: load };
}

function NewOrder({ onSaved, initialSupplier }: { onSaved: () => void; initialSupplier: string }) {
  const { t } = usePreviewLanguage();
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  // The supplier is an account (0130), not free text: picked from the list, or made on the spot.
  const { suppliers, failed: suppliersFailed, reload: reloadSuppliers } = useSuppliers();
  const [supplierId, setSupplierId] = useState(initialSupplier);
  const [prices, setPrices] = useState<{ supplier: string; map: Record<string, SupplierPrice> }>({ supplier: '', map: {} });
  const [expected, setExpected] = useState('');
  const [note, setNote] = useState('');
  const [invoiceRef, setInvoiceRef] = useState('');
  const [search, setSearch] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/admin/voorraad-local?catalog=1').then((r) => (r.ok ? r.json() : [])).then((items: CatalogItem[]) => setCatalog(items.map(({ id, name, sku }) => ({ id, name, sku })))).catch(() => undefined);
  }, []);
  const scanRequest = useRef(0);
  const [scanMatches, setScanMatches] = useState<CatalogItem[]>([]);
  const suggestions = useMemo(() => {
    const q = search.trim().toUpperCase();
    if (q.length < 2) return [];
    return catalog.filter((item) => item.sku.toUpperCase().includes(q) || item.name.toUpperCase().includes(q)).slice(0, 8);
  }, [catalog, search]);

  const matches = scanMatches.length ? scanMatches : suggestions;
  // Picking a supplier loads its agreed prices; lines without a typed price take them.
  useEffect(() => {
    if (!supplierId) return;
    let current = true;
    fetch('/api/admin/leveranciers?prices=' + supplierId).then((r) => (r.ok ? r.json() : { prices: {} })).then((body: { prices: Record<string, SupplierPrice> }) => {
      if (!current) return;
      setPrices({ supplier: supplierId, map: body.prices });
      setLines((current) => current.map((line) => line.cost === '' && body.prices[line.article]?.price_cents != null ? { ...line, cost: centsToInput(body.prices[line.article].price_cents!) } : line));
    }).catch(() => undefined);
    return () => { current = false; };
  }, [supplierId]);
  const add = (item: CatalogItem) => {
    setScanMatches([]);
    scanRequest.current++;
    const agreed = prices.supplier === supplierId ? prices.map[item.id] : undefined;
    const quantity = item.tracking === 'serial' ? 1 : Math.max(10, agreed?.min_qty ?? 1);
    const label = `${item.id} · ${item.name}${agreed?.supplier_sku ? ` · ${t('lev.')} ${agreed.supplier_sku}` : ''}`;
    const cost = agreed?.price_cents != null ? centsToInput(agreed.price_cents) : item.cost ?? '';
    setLines(current => current.some(line => line.article === item.id) ? current : [...current, { article: item.id, label, quantity: String(quantity), cost }]);
    setSearch('');
    document.getElementById('po-search')?.focus();
  };

  // S2: a scanner types the code and presses Enter. One catalogue hit → add it; none → ask the
  // database (cards opened since the catalogue was built, and EANs); still nothing → quick card.
  const [quick, setQuick] = useState<{ name: string; sku: string; ean: string; ref: string } | null>(null);
  async function lookup(value: string) {
    const request = ++scanRequest.current;
    const scan = value.trim();
    if (!scan) return;
    setError('');
    const response = await fetch(api + '?scan=' + encodeURIComponent(scan)).catch(() => null);
    if (request !== scanRequest.current) return;
    if (!response || (!response.ok && response.status !== 404)) {
      setError('Artikelen zoeken mislukt.'); return;
    }
    const result = response.ok ? await response.json() : null;
    if (request !== scanRequest.current) return;
    if (result?.articles?.length) { setScanMatches(result.articles); return; }
    if (result?.article) add(result.article);

    else setQuick(/^\d{8,14}$/.test(scan) ? { name: '', sku: '', ean: scan, ref: scan } : { name: '', sku: '', ean: '', ref: scan });
  }
  const edit = (index: number, key: 'quantity' | 'cost', value: string) => setLines(lines.map((line, i) => (i === index ? { ...line, [key]: value } : line)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    // An unreadable price used to travel as "no price" and be saved without a word (src/lib/money.ts).
    const costs = lines.map((line) => euroToCents(line.cost));
    if (costs.some((cost) => Number.isNaN(cost))) { setBusy(false); setError('Controleer de inkoopprijs: typ bijvoorbeeld 12,50.'); return; }
    const saved = await post({
      action: 'create', supplier_id: supplierId, supplier: suppliers.find((s) => s.id === supplierId)?.name ?? '', expected_on: expected || null, note, invoice_ref: invoiceRef,
      lines: lines.map((line, index) => ({ article: line.article, quantity: Number(line.quantity), unit_cost_cents: costs[index] })),
    });
    setBusy(false);
    if (!saved.ok) { setError(saved.error ?? 'Opslaan mislukt.'); return; }
    setSupplierId(''); setExpected(''); setNote(''); setInvoiceRef(''); setLines([]);
    onSaved();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle><PreviewText>{"Nieuwe inkooporder"}</PreviewText></CardTitle>
        <CardDescription><PreviewText>{"Een concept; bestellen en ontvangen gebeurt per order hieronder."}</PreviewText></CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
            <div className="grid gap-1.5">
              <Label htmlFor="po-supplier"><PreviewText>{"Leverancier"}</PreviewText></Label>
              <div className="flex gap-2">
                <select id="po-supplier" required value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className="border-input bg-background h-9 min-w-0 flex-1 rounded-md border px-3 text-sm">
                  <option value="">{t('Kies een leverancier…')}</option>
                  {suppliers.filter((s) => s.active || s.id === supplierId).map((s) => <option key={s.id} value={s.id}>{s.name}{s.city ? ` · ${s.city}` : ''}</option>)}
                </select>
                <SupplierDialog onSaved={(id) => { void reloadSuppliers().then(() => setSupplierId(id)); }} trigger={<Button type="button" variant="outline" size="sm">{t('Nieuw')}</Button>} />
              </div>
              {suppliersFailed && <span className="text-destructive text-xs">{t('Leveranciers laden mislukt.')}</span>}
              {supplierId && <Link className="text-muted-foreground text-xs underline underline-offset-4" href={`/admin/leveranciers/${supplierId}`}>{t('Leverancierskaart')}{(() => { const s = suppliers.find((x) => x.id === supplierId); return s ? ` · ${s.terms_days} ${t('dagen')}${s.lead_time_days != null ? ` · ${t('levertijd')} ${s.lead_time_days} ${t('dagen')}` : ''}` : ''; })()}</Link>}
            </div>
            <div className="grid gap-1.5"><Label htmlFor="po-expected"><PreviewText>{"Verwacht op"}</PreviewText></Label><Input id="po-expected" type="date" value={expected} onChange={(e) => setExpected(e.target.value)} /></div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="po-note"><PreviewText>{"Notitie"}</PreviewText></Label><Input id="po-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("optioneel")} /></div>
            <div className="grid gap-1.5"><Label htmlFor="po-invoice"><PreviewText>{"Factuurnummer leverancier"}</PreviewText></Label><Input id="po-invoice" maxLength={80} value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} placeholder={t("optioneel")} /></div>
          </div>
          <div className="relative grid gap-1.5">
            <Label htmlFor="po-search"><PreviewText>{"Artikel toevoegen"}</PreviewText></Label>
            <Input id="po-search" value={search} onChange={(e) => { scanRequest.current++; setScanMatches([]); setSearch(e.target.value); }} placeholder={t("Barcode, SKU of leveranciersreferentie")} autoComplete="off"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void lookup(search); } }} />
            {search.trim().length >= 2 && matches.length === 0 && (
              <button type="button" className="text-left text-sm underline underline-offset-4" onClick={() => void lookup(search)}>
                <PreviewText>{"Niet in de lijst? Zoek op barcode of maak een nieuw artikel"}</PreviewText>
              </button>
            )}
            {matches.length > 0 && (
              <div className="bg-popover text-popover-foreground absolute top-full right-0 left-0 z-20 mt-1 max-h-64 overflow-auto rounded-md border shadow-md">
                {matches.map((item) => (
                  <button type="button" key={item.id} onClick={() => add(item)} className="hover:bg-accent block w-full px-3 py-2 text-left text-sm">
                    <span className="font-medium">{item.sku} · {item.id}</span> <span className="text-muted-foreground">· <PreviewProductName sku={item.sku}>{item.name}</PreviewProductName></span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {lines.length > 0 && (
            <Table>
              <TableHeader><TableRow><TableHead><PreviewText>{"Artikel"}</PreviewText></TableHead><TableHead className="w-28 text-right"><PreviewText>{"Aantal"}</PreviewText></TableHead><TableHead className="w-40 text-right"><PreviewText>{"Inkoopprijs € (optioneel)"}</PreviewText></TableHead><TableHead className="w-12" /></TableRow></TableHeader>
              <TableBody>
                {lines.map((line, index) => (
                  <TableRow key={line.article}>
                    <TableCell className="max-w-96 truncate">{line.label}</TableCell>
                    <TableCell className="text-right"><Input className="ml-auto w-24" type="number" min={1} required value={line.quantity} onChange={(e) => edit(index, 'quantity', e.target.value)} /></TableCell>
                    <TableCell className="text-right"><Input className="ml-auto w-28" inputMode="decimal" value={line.cost} onChange={(e) => edit(index, 'cost', e.target.value)} placeholder="—" /></TableCell>
                    <TableCell><Button type="button" variant="ghost" size="icon" aria-label={t("Regel verwijderen")} onClick={() => setLines(lines.filter((_, i) => i !== index))}><Trash2 className="size-4" /></Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {error && <p role="alert" className="text-destructive text-sm"><PreviewText>{error}</PreviewText></p>}
          <div><Button disabled={busy || lines.length === 0 || !supplierId}><PreviewText>{"Concept opslaan"}</PreviewText></Button></div>
        </form>
      </CardContent>
      <QuickArticle draft={quick} onClose={() => setQuick(null)} onCreated={(item) => { setQuick(null); add(item); }} />
    </Card>
  );
}

/**
 * Minimum card for an unknown scan (spec S2). Saving adds the article to the order
 * being drafted and puts the cursor back in the search, so receiving can go on.
 * The server returns the existing card when the SKU or EAN already exists.
 */
function QuickArticle({ draft, onClose, onCreated }: { draft: { name: string; sku: string; ean: string; ref: string } | null; onClose: () => void; onCreated: (item: CatalogItem) => void }) {
  const { t } = usePreviewLanguage();
  const [form, setForm] = useState({ name: '', sku: '', ean: '', ref: '', condition: 'new', category: 'Werkplaats', tracking: 'quantity', cost: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [opened, setOpened] = useState<typeof draft>(null);
  if (draft !== opened) { setOpened(draft); if (draft) { setForm({ ...draft, condition: 'new', category: 'Werkplaats', tracking: 'quantity', cost: '' }); setError(''); } }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    const response = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'article', ...form, cost: form.cost === '' ? null : Math.round(Number(form.cost) * 100) }) }).catch(() => null);
    const body = await response?.json().catch(() => null);
    setBusy(false);
    if (!response?.ok) { setError(body?.error ?? 'Opslaan mislukt.'); return; }
    onCreated({ ...body.article, cost: form.cost });
  }

  return (
    <Sheet open={draft !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle><PreviewText>{"Nieuw artikel"}</PreviewText></SheetTitle>
          <SheetDescription><PreviewText>{"Onbekende code. Vul het minimum in; het artikel komt meteen op deze inkooporder."}</PreviewText></SheetDescription>
        </SheetHeader>
        <form onSubmit={save} className="grid gap-4 px-4">
          <div className="grid gap-1.5"><Label htmlFor="qa-name"><PreviewText>{"Artikelnaam"}</PreviewText></Label><Input id="qa-name" required maxLength={180} autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div className="grid gap-1.5"><Label htmlFor="qa-sku">SKU</Label><Input id="qa-sku" maxLength={80} value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value.toUpperCase() })} /></div>
          <div className="grid gap-1.5"><Label htmlFor="qa-ean">EAN</Label><Input id="qa-ean" inputMode="numeric" pattern="\d{8,14}" value={form.ean} onChange={(e) => setForm({ ...form, ean: e.target.value.trim() })} placeholder={t("optioneel")} /></div>
          <Label htmlFor="qa-ref"><PreviewText>Leveranciersreferentie</PreviewText></Label>
          <Input id="qa-ref" maxLength={80} value={form.ref} onChange={e => setForm({...form, ref:e.target.value})} />
          <Label htmlFor="qa-category"><PreviewText>Categorie</PreviewText></Label>
          <Input id="qa-category" required maxLength={80} value={form.category} onChange={e => setForm({...form, category:e.target.value})} />
          <Label htmlFor="qa-tracking"><PreviewText>Registratie</PreviewText></Label>
          <select id="qa-tracking" disabled={form.condition === 'used'} value={form.condition === 'used' ? 'serial' : form.tracking} onChange={e => setForm({...form, tracking:e.target.value})}><option value="quantity">{t('Aantal')}</option><option value="serial">{t('Serienummer')}</option></select>
          <Label htmlFor="qa-cost"><PreviewText>Inkoopprijs € (optioneel)</PreviewText></Label>
          <Input id="qa-cost" type="number" min="0" step="0.01" value={form.cost} onChange={e => setForm({...form, cost:e.target.value})} />
          <fieldset className="grid gap-1.5">
            <legend className="text-sm font-medium"><PreviewText>{"Staat"}</PreviewText></legend>
            <div className="flex flex-wrap gap-4 text-sm">
              {([['new', 'Nieuw'], ['opened', 'Geopend'], ['used', 'Tweedehands']] as const).map(([value, label]) => (
                <label key={value} className="flex items-center gap-2">
                  <input type="radio" name="qa-condition" value={value} checked={form.condition === value} onChange={() => setForm({ ...form, condition: value })} />
                  <PreviewText>{label}</PreviewText>
                </label>
              ))}
            </div>
            {form.condition === 'used' && <p className="text-muted-foreground text-xs"><PreviewText>{"Tweedehands krijgt een eigen kaart en een eigen intern etiket, ook zonder barcode."}</PreviewText></p>}
          </fieldset>
          {error && <p role="alert" className="text-destructive text-sm"><PreviewText>{error}</PreviewText></p>}
          <div className="flex gap-2">
            <Button disabled={busy}><PreviewText>{"Artikel toevoegen"}</PreviewText></Button>
            <Button type="button" variant="outline" onClick={onClose}><PreviewText>{"Annuleren"}</PreviewText></Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
