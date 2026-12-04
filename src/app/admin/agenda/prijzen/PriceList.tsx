'use client';

import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { KEY_TYPES, euros, pickPrice, priceSentence, type KeyType, type MissingPart, type PriceKind, type PriceRow } from '@/lib/workshopPriceRule';
import type { PriceListView, PriceMiss } from '@/lib/workshopPrices';
import { usePreviewLanguage } from '../../PreviewLanguage';
import { selectClass } from '../AppointmentDialogs';
import BrandGrid from './BrandGrid';

/* NL/EN copy. Follows the panel's PreviewLanguage switch, like the calendar. */
const nl = {
  title: 'Prijslijst werkplaats', back: 'Agenda', add: 'Prijs toevoegen', answers: 'Antwoorden',
  perMake: 'Per merk', asList: 'Lijst', viewAs: 'Weergave',
  search: 'Zoek merk of model', nothingFound: 'Niets gevonden.',
  vatAll: (n: number) => `Btw voor ${n} ${n === 1 ? 'voorstel' : 'voorstellen'} zonder btw-keuze:`,
  confirmShown: (n: number) => `Bevestig ${n} getoonde ${n === 1 ? 'voorstel' : 'voorstellen'}`,
  confirmShownAsk: (n: number) => `${n} ${n === 1 ? 'prijs' : 'prijzen'} bevestigen? De assistent mag ze daarna aan klanten noemen.`,
  intro: 'De telefoon- en WhatsApp-assistent noemen alleen prijzen met de status Bevestigd. Een voorstel wordt aan niemand genoemd.',
  notReady: 'De prijslijst staat nog niet in de database (migratie 0148). Tot die tijd noemt de assistent geen prijzen.',
  loadError: 'De prijslijst kan nu niet worden geladen.', retry: 'Opnieuw', loading: 'Laden…',
  empty: 'Nog geen prijzen. Voeg de eerste toe.',
  counts: (ok: number, open: number) => `${ok} bevestigd · ${open} ${open === 1 ? 'voorstel' : 'voorstellen'} te beoordelen`,
  showRetired: 'Toon vervallen',
  keyType: 'Soort sleutel', car: 'Auto', price: 'Prijs', status: 'Status', basis: 'Toelichting',
  anyKey: 'Elke sleutel', anyCar: 'Alle auto\'s',
  keys: { zonder_afstandsbediening: 'Zonder afstandsbediening', met_afstandsbediening: 'Met afstandsbediening', keyless: 'Keyless' } as Record<KeyType, string>,
  statuses: { voorstel: 'Voorstel', bevestigd: 'Bevestigd', vervallen: 'Vervallen' } as Record<string, string>,
  from: (y: number) => `vanaf ${y}`, upTo: (y: number) => `t/m ${y}`,
  confirm: 'Bevestigen', edit: 'Bewerken', retire: 'Laten vervallen',
  newTitle: 'Prijs toevoegen', editTitle: 'Prijs bewerken',
  formHint: 'Laat merk, model en bouwjaar leeg voor een prijs die voor alle auto\'s geldt. De meest specifieke regel wint.',
  service: 'Dienst', make: 'Merk', model: 'Model', fromYear: 'Bouwjaar vanaf', toYear: 'Bouwjaar t/m',
  kind: 'Soort prijs', fixed: 'Vaste prijs', fromPrice: 'Vanaf-prijs',
  vat: 'Btw', vatUnknown: 'Nog niet bekend', vatIncl: 'Inclusief btw', vatExcl: 'Exclusief btw',
  note: 'Notitie (alleen voor kantoor)', save: 'Opslaan', saving: 'Opslaan…', cancel: 'Annuleren',
  vatFirst: 'Kies eerst of de prijs inclusief of exclusief btw is; de assistent zegt dat erbij.',
  errors: { invalid: 'Controleer', duplicate: 'Voor deze combinatie bestaat al een prijs.', not_found: 'Deze prijs bestaat niet meer.', generic: 'Opslaan is niet gelukt.' } as Record<string, string>,
  fields: { service_code: 'dienst', key_type: 'soort sleutel', make: 'merk', from_year: 'bouwjaar vanaf', to_year: 'bouwjaar t/m', price: 'prijs', vat_included: 'btw' } as Record<string, string>,
  tryTitle: 'Wat zegt de assistent?', tryHint: 'Vul in wat een klant vertelt. Het antwoord komt uit dezelfde regel die de assistent gebruikt.',
  year: 'Bouwjaar', unknown: 'Niet genoemd',
  says: 'Zegt', asksFirst: 'Vraagt eerst', noPrice: 'Geen bevestigde prijs: de assistent noemt geen bedrag en biedt een afspraak of terugbellen aan.',
  parts: { key_type: 'soort sleutel', make: 'merk', model: 'model', year: 'bouwjaar' } as Record<MissingPart, string>,
  missesTitle: 'Gevraagd zonder prijs', missesHint: 'Vragen van de laatste 90 dagen waarop de assistent geen prijs kon noemen.',
  times: (n: number) => `${n}×`, unknownService: 'onbekende dienst',
};
const en: typeof nl = {
  title: 'Workshop Price List', back: 'Calendar', add: 'Add Price', answers: 'Answers',
  perMake: 'Per make', asList: 'List', viewAs: 'View',
  search: 'Search make or model', nothingFound: 'Nothing found.',
  vatAll: (n) => `VAT for ${n} ${n === 1 ? 'proposal' : 'proposals'} without a VAT choice:`,
  confirmShown: (n) => `Confirm ${n} shown ${n === 1 ? 'proposal' : 'proposals'}`,
  confirmShownAsk: (n) => `Confirm ${n} ${n === 1 ? 'price' : 'prices'}? The assistant may then quote them to customers.`,
  intro: 'The phone and WhatsApp assistants only quote prices with the status Confirmed. A proposal is never quoted to anyone.',
  notReady: 'The price list is not in the database yet (migration 0148). Until then the assistant quotes no prices.',
  loadError: 'The price list cannot be loaded right now.', retry: 'Retry', loading: 'Loading…',
  empty: 'No prices yet. Add the first one.',
  counts: (ok, open) => `${ok} confirmed · ${open} ${open === 1 ? 'proposal' : 'proposals'} to review`,
  showRetired: 'Show retired',
  keyType: 'Key type', car: 'Vehicle', price: 'Price', status: 'Status', basis: 'Basis',
  anyKey: 'Any key', anyCar: 'All vehicles',
  keys: { zonder_afstandsbediening: 'Without remote', met_afstandsbediening: 'With remote', keyless: 'Keyless' },
  statuses: { voorstel: 'Proposal', bevestigd: 'Confirmed', vervallen: 'Retired' },
  from: (y) => `from ${y}`, upTo: (y) => `up to ${y}`,
  confirm: 'Confirm', edit: 'Edit', retire: 'Retire',
  newTitle: 'Add Price', editTitle: 'Edit Price',
  formHint: 'Leave make, model and year empty for a price that applies to every vehicle. The most specific row wins.',
  service: 'Service', make: 'Make', model: 'Model', fromYear: 'Year from', toYear: 'Year up to',
  kind: 'Price type', fixed: 'Fixed price', fromPrice: 'From price',
  vat: 'VAT', vatUnknown: 'Not known yet', vatIncl: 'Including VAT', vatExcl: 'Excluding VAT',
  note: 'Note (office only)', save: 'Save', saving: 'Saving…', cancel: 'Cancel',
  vatFirst: 'First choose whether the price includes VAT; the assistant says so.',
  errors: { invalid: 'Check', duplicate: 'This combination already has a price.', not_found: 'This price no longer exists.', generic: 'Saving failed.' },
  fields: { service_code: 'service', key_type: 'key type', make: 'make', from_year: 'year from', to_year: 'year up to', price: 'price', vat_included: 'VAT' },
  tryTitle: 'What does the assistant say?', tryHint: 'Fill in what a customer tells. The answer comes from the same rule the assistant uses.',
  year: 'Year', unknown: 'Not mentioned',
  says: 'Says', asksFirst: 'Asks first', noPrice: 'No confirmed price: the assistant names no amount and offers an appointment or a callback.',
  parts: { key_type: 'key type', make: 'make', model: 'model', year: 'year' },
  missesTitle: 'Asked Without a Price', missesHint: 'Questions from the last 90 days the assistant could not price.',
  times: (n) => `${n}×`, unknownService: 'unknown service',
};

interface Form {
  id: string | null; service_code: string; key_type: string; make: string; model: string; from_year: string; to_year: string;
  price: string; price_kind: PriceKind; vat: '' | 'incl' | 'excl'; status: 'voorstel' | 'bevestigd'; note: string;
}

const formOf = (row: PriceRow, status: Form['status'] = row.status === 'bevestigd' ? 'bevestigd' : 'voorstel'): Form => ({
  id: row.id, service_code: row.service_code, key_type: row.key_type ?? '', make: row.make ?? '', model: row.model ?? '',
  from_year: row.from_year?.toString() ?? '', to_year: row.to_year?.toString() ?? '', price: euros(row.price_cents),
  price_kind: row.price_kind, vat: row.vat_included == null ? '' : row.vat_included ? 'incl' : 'excl', status, note: row.note ?? '',
});
const payload = (form: Form) => ({
  id: form.id, service_code: form.service_code, key_type: form.key_type || null, make: form.make, model: form.model,
  from_year: form.from_year, to_year: form.to_year, price: form.price, price_kind: form.price_kind,
  vat_included: form.vat === '' ? null : form.vat === 'incl', status: form.status, note: form.note,
});

function Field({ label, htmlFor, children, className = '' }: { label: string; htmlFor: string; children: ReactNode; className?: string }) {
  return <div className={`grid gap-1.5 ${className}`}><Label htmlFor={htmlFor}>{label}</Label>{children}</div>;
}

export default function PriceList({ initial }: { initial: PriceListView | null }) {
  const { english } = usePreviewLanguage();
  const t = english ? en : nl;
  const [view, setView] = useState(initial);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<'merk' | 'lijst'>('merk');
  const [showRetired, setShowRetired] = useState(false);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [probe, setProbe] = useState({ service: '', key: '', make: '', model: '', year: '' });

  const load = useCallback(() => {
    fetch('/api/admin/workshop/prices', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((next: PriceListView) => setView(next))
      .catch(() => setFailed(true));
  }, []);
  useEffect(() => { if (!initial) load(); }, [initial, load]);

  const services = useMemo(() => view?.services ?? [], [view]);
  const serviceName = useCallback((code: string | null) => {
    const s = services.find((x) => x.code === code);
    return s ? (english ? s.name_en : s.name_nl) : code ?? t.unknownService;
  }, [services, english, t.unknownService]);
  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (view?.prices ?? []).filter((r) => (showRetired || r.status !== 'vervallen')
      && (!needle || `${r.make ?? ''} ${r.model ?? ''}`.toLowerCase().includes(needle)));
  }, [view, showRetired, search]);
  const withoutVat = (view?.prices ?? []).filter((r) => r.status === 'voorstel' && r.vat_included == null).length;
  const confirmable = rows.filter((r) => r.status === 'voorstel' && r.vat_included != null);
  const confirmed = useMemo(() => (view?.prices ?? []).filter((r) => r.status === 'bevestigd'), [view]);
  const proposals = (view?.prices ?? []).filter((r) => r.status === 'voorstel').length;
  const groups = useMemo(() => {
    const codes = [...services.map((s) => s.code), ...rows.map((r) => r.service_code)];
    return [...new Set(codes)].map((code) => ({ code, rows: rows.filter((r) => r.service_code === code) })).filter((g) => g.rows.length);
  }, [services, rows]);

  const carOf = (row: Pick<PriceRow, 'make' | 'model' | 'from_year' | 'to_year'>) => {
    const name = [row.make, row.model].filter(Boolean).join(' ') || t.anyCar;
    const years = row.from_year != null && row.to_year != null ? `${row.from_year}–${row.to_year}`
      : row.from_year != null ? t.from(row.from_year) : row.to_year != null ? t.upTo(row.to_year) : '';
    return years ? `${name} · ${years}` : name;
  };

  async function send(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true); setMessage('');
    try {
      const response = await fetch('/api/admin/workshop/prices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const code = typeof data?.code === 'string' ? data.code : 'generic';
        const fields = Array.isArray(data?.fields) ? (data.fields as string[]).map((f) => t.fields[f] ?? f).join(', ') : '';
        setMessage(code === 'invalid' && fields ? `${t.errors.invalid}: ${fields}.` : code !== 'invalid' && t.errors[code] ? t.errors[code] : t.errors.generic);
        return false;
      }
      setView(data as PriceListView);
      return true;
    } catch {
      setMessage(t.errors.generic);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const blank = (over: Partial<Form> = {}): Form => ({
    id: null, service_code: services.find((s) => s.active)?.code ?? '', key_type: '', make: '', model: '', from_year: '', to_year: '',
    price: '', price_kind: 'vast', vat: '', status: 'bevestigd', note: '', ...over,
  });
  const open = (next: Form, hint = '') => { setMessage(hint); setForm(next); };
  // A proposal without a VAT answer cannot be confirmed in one click: the form asks for it.
  const confirmRow = (row: PriceRow) => {
    if (row.vat_included == null) open(formOf(row, 'bevestigd'), t.vatFirst);
    else void send(payload(formOf(row, 'bevestigd')));
  };
  const fromMiss = (miss: PriceMiss) => open(blank({
    ...(services.some((s) => s.code === miss.service_code) ? { service_code: miss.service_code! } : {}),
    key_type: KEY_TYPES.find((k) => k === miss.key_type) ?? '', make: miss.make ?? '', model: miss.model ?? '',
  }));

  const answer = probe.service ? pickPrice(confirmed, {
    serviceCode: probe.service, keyType: KEY_TYPES.find((k) => k === probe.key) ?? null,
    make: probe.make.trim() || null, model: probe.model.trim() || null, year: /^\d{4}$/.test(probe.year) ? Number(probe.year) : null,
  }) : null;

  if (!view) {
    return (
      <div className="grid gap-3 p-4">
        <h1 className="text-xl font-semibold">{t.title}</h1>
        {failed
          ? <p role="alert" className="text-sm">{t.loadError} <Button size="sm" variant="outline" className="ml-2" onClick={() => { setFailed(false); load(); }}>{t.retry}</Button></p>
          : <p className="text-muted-foreground text-sm">{t.loading}</p>}
      </div>
    );
  }

  return (
    <div className="grid gap-6 p-4" data-testid="workshop-prices">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <Link href="/admin/agenda" className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-sm">
            <ArrowLeft className="size-4" />{t.back}
          </Link>
          <h1 className="text-xl font-semibold">{t.title}</h1>
          <p className="text-muted-foreground max-w-2xl text-sm">{t.intro}</p>
        </div>
        <div className="flex gap-2">
          <Button asChild variant="outline"><Link href="/admin/agenda/antwoorden">{t.answers}</Link></Button>
          <Button disabled={!view.ready} onClick={() => open(blank())} data-testid="price-add"><Plus data-icon="inline-start" />{t.add}</Button>
        </div>
      </div>

      {!view.ready && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{t.notReady}</p>}
      {message && !form && <p role="status" className="text-destructive text-sm">{message}</p>}

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span data-testid="price-counts">{t.counts(confirmed.length, proposals)}</span>
        <div className="flex rounded-md border p-0.5" role="group" aria-label={t.viewAs}>
          {(['merk', 'lijst'] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} data-testid={`price-view-${m}`}
              className={`rounded px-2.5 py-1 ${mode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
              {m === 'merk' ? t.perMake : t.asList}
            </button>
          ))}
        </div>
        {mode === 'lijst' && <Input className="h-8 w-56" type="search" placeholder={t.search} aria-label={t.search} value={search} onChange={(e) => setSearch(e.target.value)} />}
        {confirmable.length > 0 && (
          <Button size="sm" variant="outline" disabled={busy} data-testid="price-confirm-shown"
            onClick={() => { if (window.confirm(t.confirmShownAsk(confirmable.length))) void send({ confirm_ids: confirmable.map((r) => r.id) }); }}>
            {t.confirmShown(confirmable.length)}
          </Button>
        )}
        {mode === 'lijst' && (
          <label className="text-muted-foreground ml-auto flex items-center gap-1.5">
            <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} />{t.showRetired}
          </label>
        )}
      </div>

      {withoutVat > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm" data-testid="price-vat-all">
          <span>{t.vatAll(withoutVat)}</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void send({ vat_all: true })}>{t.vatIncl}</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void send({ vat_all: false })}>{t.vatExcl}</Button>
        </div>
      )}

      {view.ready && mode === 'merk' && <BrandGrid view={view} english={english} busy={busy} send={send} onMore={(row) => open(formOf(row))} />}

      {mode === 'lijst' && view.ready && !view.prices.length && <p className="text-muted-foreground text-sm">{t.empty}</p>}
      {mode === 'lijst' && view.prices.length > 0 && !groups.length && <p className="text-muted-foreground text-sm">{t.nothingFound}</p>}

      {mode === 'lijst' && groups.length > 0 && (
        <div className="overflow-x-auto rounded-lg border" data-testid="price-table">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t.keyType}</TableHead>
                <TableHead>{t.car}</TableHead>
                <TableHead>{t.price}</TableHead>
                <TableHead>{t.status}</TableHead>
                <TableHead>{t.basis}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((group) => (
                <Fragment key={group.code}>
                  <TableRow className="bg-muted/50 hover:bg-muted/50" data-testid={`price-group-${group.code}`}>
                    <TableCell colSpan={6} className="text-sm font-semibold">{serviceName(group.code)}</TableCell>
                  </TableRow>
                  {group.rows.map((row) => (
                    <TableRow key={row.id} className={row.status === 'vervallen' ? 'text-muted-foreground' : ''}>
                      <TableCell>{row.key_type ? t.keys[row.key_type] : t.anyKey}</TableCell>
                      <TableCell>{carOf(row)}</TableCell>
                      <TableCell className="font-medium tabular-nums">{priceSentence(row, english)}</TableCell>
                      <TableCell>
                        <Badge variant={row.status === 'bevestigd' ? 'default' : row.status === 'voorstel' ? 'outline' : 'secondary'}
                          className={row.status === 'voorstel' ? 'border-amber-400 bg-amber-50 text-amber-900' : ''}>
                          {t.statuses[row.status]}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground max-w-xs text-xs whitespace-normal">{[row.evidence, row.note].filter(Boolean).join(' · ')}</TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1.5">
                          {row.status === 'voorstel' && <Button size="sm" disabled={busy} onClick={() => confirmRow(row)}>{t.confirm}</Button>}
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => open(formOf(row))}>{t.edit}</Button>
                          {row.status !== 'vervallen' && (
                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send({ id: row.id, retire: true })}>{t.retire}</Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {view.ready && (
        <section className="grid gap-3 rounded-lg border p-4" data-testid="price-try">
          <div>
            <h2 className="text-sm font-semibold">{t.tryTitle}</h2>
            <p className="text-muted-foreground text-xs">{t.tryHint}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Field label={t.service} htmlFor="try-service">
              <select id="try-service" className={selectClass} value={probe.service} onChange={(e) => setProbe({ ...probe, service: e.target.value })}>
                <option value="">—</option>
                {services.filter((s) => s.active).map((s) => <option key={s.code} value={s.code}>{english ? s.name_en : s.name_nl}</option>)}
              </select>
            </Field>
            <Field label={t.keyType} htmlFor="try-key">
              <select id="try-key" className={selectClass} value={probe.key} onChange={(e) => setProbe({ ...probe, key: e.target.value })}>
                <option value="">{t.unknown}</option>
                {KEY_TYPES.map((k) => <option key={k} value={k}>{t.keys[k]}</option>)}
              </select>
            </Field>
            <Field label={t.make} htmlFor="try-make"><Input id="try-make" value={probe.make} onChange={(e) => setProbe({ ...probe, make: e.target.value })} /></Field>
            <Field label={t.model} htmlFor="try-model"><Input id="try-model" value={probe.model} onChange={(e) => setProbe({ ...probe, model: e.target.value })} /></Field>
            <Field label={t.year} htmlFor="try-year"><Input id="try-year" inputMode="numeric" maxLength={4} value={probe.year} onChange={(e) => setProbe({ ...probe, year: e.target.value })} /></Field>
          </div>
          {answer && (
            <p className="text-sm" role="status" data-testid="price-try-answer">
              {answer.result === 'price' && <><span className="text-muted-foreground">{t.says}: </span><strong>{priceSentence(answer.row, english)}</strong></>}
              {answer.result === 'need_info' && <><span className="text-muted-foreground">{t.asksFirst}: </span>{answer.missing.map((part) => t.parts[part]).join(', ')}</>}
              {answer.result === 'no_price' && t.noPrice}
            </p>
          )}
        </section>
      )}

      {view.misses.length > 0 && (
        <section className="grid gap-2" data-testid="price-misses">
          <div>
            <h2 className="text-sm font-semibold">{t.missesTitle}</h2>
            <p className="text-muted-foreground text-xs">{t.missesHint}</p>
          </div>
          <ul className="grid gap-1 text-sm">
            {view.misses.map((miss, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-1.5">
                <span>
                  <span className="text-muted-foreground tabular-nums">{t.times(miss.count)} </span>
                  {serviceName(miss.service_code)} · {KEY_TYPES.some((k) => k === miss.key_type) ? t.keys[miss.key_type as KeyType] : t.anyKey} · {carOf({ make: miss.make, model: miss.model, from_year: null, to_year: null })}
                </span>
                <Button size="sm" variant="outline" disabled={!view.ready} onClick={() => fromMiss(miss)}>{t.add}</Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {form && (
        <Dialog open onOpenChange={(next) => { if (!next) { setForm(null); setMessage(''); } }}>
          <DialogContent className="sm:max-w-lg" data-testid="price-form">
            <DialogHeader>
              <DialogTitle>{form.id ? t.editTitle : t.newTitle}</DialogTitle>
              <DialogDescription>{t.formHint}</DialogDescription>
            </DialogHeader>
            <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void send(payload(form)).then((ok) => { if (ok) setForm(null); }); }}>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t.service} htmlFor="price-service">
                  <select id="price-service" className={selectClass} required value={form.service_code} onChange={(e) => setForm({ ...form, service_code: e.target.value })}>
                    {services.filter((s) => s.active || s.code === form.service_code).map((s) => <option key={s.code} value={s.code}>{english ? s.name_en : s.name_nl}</option>)}
                  </select>
                </Field>
                <Field label={t.keyType} htmlFor="price-key">
                  <select id="price-key" className={selectClass} value={form.key_type} onChange={(e) => setForm({ ...form, key_type: e.target.value })}>
                    <option value="">{t.anyKey}</option>
                    {KEY_TYPES.map((k) => <option key={k} value={k}>{t.keys[k]}</option>)}
                  </select>
                </Field>
                <Field label={t.make} htmlFor="price-make"><Input id="price-make" maxLength={60} value={form.make} onChange={(e) => setForm({ ...form, make: e.target.value })} /></Field>
                <Field label={t.model} htmlFor="price-model"><Input id="price-model" maxLength={80} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} /></Field>
                <Field label={t.fromYear} htmlFor="price-from"><Input id="price-from" inputMode="numeric" maxLength={4} value={form.from_year} onChange={(e) => setForm({ ...form, from_year: e.target.value })} /></Field>
                <Field label={t.toYear} htmlFor="price-to"><Input id="price-to" inputMode="numeric" maxLength={4} value={form.to_year} onChange={(e) => setForm({ ...form, to_year: e.target.value })} /></Field>
                <Field label={`${t.price} (€)`} htmlFor="price-amount"><Input id="price-amount" required inputMode="decimal" placeholder="135" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></Field>
                <Field label={t.kind} htmlFor="price-kind">
                  <select id="price-kind" className={selectClass} value={form.price_kind} onChange={(e) => setForm({ ...form, price_kind: e.target.value === 'vanaf' ? 'vanaf' : 'vast' })}>
                    <option value="vast">{t.fixed}</option>
                    <option value="vanaf">{t.fromPrice}</option>
                  </select>
                </Field>
                <Field label={t.vat} htmlFor="price-vat">
                  <select id="price-vat" className={selectClass} value={form.vat} onChange={(e) => setForm({ ...form, vat: e.target.value as Form['vat'] })}>
                    <option value="">{t.vatUnknown}</option>
                    <option value="incl">{t.vatIncl}</option>
                    <option value="excl">{t.vatExcl}</option>
                  </select>
                </Field>
                <Field label={t.status} htmlFor="price-status">
                  <select id="price-status" className={selectClass} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value === 'bevestigd' ? 'bevestigd' : 'voorstel' })}>
                    <option value="bevestigd">{t.statuses.bevestigd}</option>
                    <option value="voorstel">{t.statuses.voorstel}</option>
                  </select>
                </Field>
                <Field label={t.note} htmlFor="price-note" className="sm:col-span-2"><Input id="price-note" maxLength={500} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
              </div>
              {message && <p role="alert" className="text-destructive text-sm">{message}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => { setForm(null); setMessage(''); }}>{t.cancel}</Button>
                <Button type="submit" disabled={busy}>{busy ? t.saving : t.save}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
