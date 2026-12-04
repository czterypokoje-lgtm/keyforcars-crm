'use client';

import { Fragment, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, MoreHorizontal, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cellOf, gridMakes, gridModels, makeCounts, yearSpans, type Cell, type Spot, type YearSpan } from '@/lib/workshopPriceGrid';
import { KEY_TYPES, carKey, euros, makeKey, parseEuros, type KeyType, type PriceRow } from '@/lib/workshopPriceRule';
import type { PriceListView } from '@/lib/workshopPrices';
import { generationYears } from '@/lib/workshopVehicleYears';
import { VEHICLE_MAKES } from '@/lib/workshopVehicles';
import { selectClass } from '../AppointmentDialogs';

/*
 * The price list per make, like Tarieven: pick a make and every model is a row
 * that is already there, with a column per kind of key and rows per range of
 * years under a model. Typing an amount in a cell saves that price; a cell
 * without its own price shows in grey what the assistant would fall back to.
 */

const nl = {
  service: 'Dienst', allMakes: 'Alle merken', allCars: 'Alle auto\'s', allModels: (make: string) => `Alle modellen ${make}`,
  model: 'Model', anyKey: 'Elke sleutel', perKey: 'Per soort sleutel',
  keys: { zonder_afstandsbediening: 'Zonder afstandsbediening', met_afstandsbediening: 'Met afstandsbediening', keyless: 'Keyless' } as Record<KeyType, string>,
  findModel: 'Zoek model', noModel: 'Geen model gevonden.',
  vatNew: 'Btw voor prijzen die je hier typt', vatUnknown: 'Nog niet gekozen', vatIncl: 'Inclusief btw', vatExcl: 'Exclusief btw',
  hint: 'Klik op een vak en typ het bedrag; Enter slaat op en bevestigt de prijs. Een grijs bedrag komt van een algemenere regel. Leegmaken laat de prijs vervallen.',
  hintNoVat: 'Zolang de btw niet is gekozen, wordt een getypte prijs als voorstel opgeslagen en noemt de assistent hem niet.',
  from: 'v.a.', years: 'Bouwjaren', otherYears: 'Ander bouwjaar', allYearsOpen: 'Toon bouwjaren bij elk model',
  yearsHint: 'Bouwjaren zijn een richtlijn per generatie; in een wisseljaar kan een auto nog het oude model zijn.',
  yearFrom: 'Vanaf', yearTo: 'T/m', add: 'Toevoegen', cancel: 'Annuleren',
  allYears: 'alle bouwjaren', fromYear: (y: number) => `vanaf ${y}`, upToYear: (y: number) => `t/m ${y}`,
  yearWrong: 'Vul een jaar tussen 1950 en 2100 in; t/m mag niet vóór vanaf liggen.',
  priceFor: (what: string) => `Prijs ${what}`, more: 'Meer instellingen', proposal: 'voorstel', inherited: (from: string) => `Komt van: ${from}`, general: 'algemene prijs',
};
const en: typeof nl = {
  service: 'Service', allMakes: 'All makes', allCars: 'All vehicles', allModels: (make) => `All ${make} models`,
  model: 'Model', anyKey: 'Any key', perKey: 'Per key type',
  keys: { zonder_afstandsbediening: 'Without remote', met_afstandsbediening: 'With remote', keyless: 'Keyless' },
  findModel: 'Search model', noModel: 'No model found.',
  vatNew: 'VAT for prices typed here', vatUnknown: 'Not chosen yet', vatIncl: 'Including VAT', vatExcl: 'Excluding VAT',
  hint: 'Click a cell and type the amount; Enter saves and confirms the price. A grey amount comes from a more general row. Clearing a cell retires the price.',
  hintNoVat: 'Until VAT is chosen, a typed price is saved as a proposal and the assistant does not quote it.',
  from: 'from', years: 'Years', otherYears: 'Other years', allYearsOpen: 'Show years under every model',
  yearsHint: 'Years are a guide per generation; in a changeover year a car can still be the old model.',
  yearFrom: 'From', yearTo: 'Up to', add: 'Add', cancel: 'Cancel',
  allYears: 'all years', fromYear: (y) => `from ${y}`, upToYear: (y) => `up to ${y}`,
  yearWrong: 'Enter a year between 1950 and 2100; "up to" cannot be before "from".',
  priceFor: (what) => `Price ${what}`, more: 'More settings', proposal: 'proposal', inherited: (from) => `Comes from: ${from}`, general: 'general price',
};

type Vat = '' | 'incl' | 'excl';
/** The panel gives table cells roomy padding; a grid of hundreds of prices needs rows half that height. */
const tight = { paddingBlock: '0.2rem' };
type Copy = typeof nl;

/** One price in the grid: shows it, and turns into an input when clicked. */
function PriceCell({ cell, label, from, disabled, t, onSave, onMore }: {
  cell: Cell; label: string; from: string; disabled: boolean; t: Copy;
  onSave: (text: string) => Promise<boolean>; onMore: (row: PriceRow) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  // Enter saves and the input then loses focus: the blur must not save the same price again.
  const saving = useRef(false);
  const own = cell.own;
  const start = own ? euros(own.price_cents) : '';

  const commit = async (viaEnter: boolean) => {
    if (text == null || saving.current) return;
    const typed = text.trim();
    // Leaving a cell untouched changes nothing; Enter on an untouched proposal confirms it.
    if (typed === start && !(viaEnter && own?.status === 'voorstel')) { setText(null); return; }
    if (!typed && !own) { setText(null); return; }
    if (typed && parseEuros(typed) == null) { setWrong(true); return; }
    saving.current = true;
    const ok = await onSave(typed);
    saving.current = false;
    if (ok) setText(null);
    else setWrong(true);
  };

  if (text != null) {
    return (
      <Input autoFocus inputMode="decimal" aria-label={label} aria-invalid={wrong} value={text} readOnly={disabled}
        className={`h-8 w-24 tabular-nums ${wrong ? 'border-destructive' : ''}`}
        onChange={(e) => { setText(e.target.value); setWrong(false); }}
        onBlur={() => void commit(false)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void commit(true); } else if (e.key === 'Escape') setText(null); }} />
    );
  }
  const shown = own ?? cell.inherited;
  const amount = shown ? `${shown.price_kind === 'vanaf' ? `${t.from} ` : ''}€ ${euros(shown.price_cents)}` : '—';
  return (
    <span className="inline-flex items-center gap-0.5">
      <button type="button" disabled={disabled} aria-label={`${label}: ${amount}${own?.status === 'voorstel' ? ` (${t.proposal})` : ''}`}
        title={own ? (own.status === 'voorstel' ? t.proposal : undefined) : cell.inherited ? t.inherited(from) : undefined}
        onClick={() => { setWrong(false); setText(start); }}
        className={`hover:bg-muted h-8 min-w-20 rounded-md border px-2 text-left text-sm tabular-nums ${
          own ? (own.status === 'voorstel' ? 'border-amber-400 bg-amber-50 font-medium text-amber-900' : 'border-transparent font-semibold')
            : 'text-muted-foreground border-transparent border-dashed hover:border-solid'}`}>
        {amount}
      </button>
      {own && (
        <button type="button" disabled={disabled} aria-label={`${t.more}: ${label}`} title={t.more} onClick={() => onMore(own)}
          className="text-muted-foreground hover:text-foreground hover:bg-muted rounded p-1"><MoreHorizontal className="size-3.5" /></button>
      )}
    </span>
  );
}

export default function BrandGrid({ view, english, busy, send, onMore }: {
  view: PriceListView; english: boolean; busy: boolean;
  send: (body: Record<string, unknown>) => Promise<boolean>; onMore: (row: PriceRow) => void;
}) {
  const t = english ? en : nl;
  const services = view.services.filter((s) => s.active);
  const prices = view.prices;
  const [service, setService] = useState(services.find((s) => s.code === 'sleutel-bijmaken')?.code ?? services[0]?.code ?? '');
  const [make, setMake] = useState<string | null>(null);
  const [needle, setNeedle] = useState('');
  const [split, setSplit] = useState<Record<string, boolean>>({});
  const [added, setAdded] = useState<Record<string, YearSpan[]>>({});
  const [adding, setAdding] = useState<{ key: string; from: string; to: string; wrong: boolean } | null>(null);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [allOpen, setAllOpen] = useState(false);
  // One VAT answer for what is typed here: what every priced row already says, when they agree.
  const [vat, setVat] = useState<Vat>(() => {
    const known = new Set(prices.filter((r) => r.status !== 'vervallen' && r.vat_included != null).map((r) => r.vat_included));
    return known.size === 1 ? (known.has(true) ? 'incl' : 'excl') : '';
  });

  const live = useMemo(() => prices.filter((r) => r.status !== 'vervallen' && r.service_code === service), [prices, service]);
  const makes = useMemo(() => gridMakes(prices, VEHICLE_MAKES), [prices]);
  const counts = useMemo(() => makeCounts(prices, service), [prices, service]);
  const perKey = split[service] ?? (service === 'sleutel-bijmaken' || live.some((r) => r.key_type));
  const columns: (KeyType | null)[] = perKey ? [...(live.some((r) => !r.key_type) ? [null] : []), ...KEY_TYPES] : [null];

  const models = useMemo(() => {
    if (!make) return [];
    const find = carKey(needle);
    return gridModels(prices, service, make, VEHICLE_MAKES).filter((m) => !find || carKey(m).includes(find));
  }, [prices, service, make, needle]);

  const spanKey = (model: string | null) => `${service}|${make ? makeKey(make) : ''}|${model ? carKey(model) : ''}`;
  const isOpen = (model: string | null) => opened[spanKey(model)] ?? allOpen;
  /** Ranges with a price or added here always show; the ready-made generations show when the model is opened. */
  const spansOf = (model: string | null): YearSpan[] => {
    const ready: YearSpan[] = make && model && isOpen(model) ? generationYears(make, model) : [];
    const all = [...yearSpans(prices, service, make, model), ...(added[spanKey(model)] ?? []), ...ready];
    return all.filter((s, i) => all.findIndex((o) => o[0] === s[0] && o[1] === s[1]) === i)
      .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 9999) - (b[1] ?? 9999));
  };
  const yearsText = ([from, to]: YearSpan) => (from != null && to != null ? `${from}–${to}` : from != null ? t.fromYear(from) : to != null ? t.upToYear(to) : t.allYears);
  const originOf = (row: PriceRow | null) => (row ? [row.make, row.model].filter(Boolean).join(' ') || t.general : '');

  function save(spot: Spot, cell: Cell, text: string): Promise<boolean> {
    const chosen = vat === '' ? null : vat === 'incl';
    if (cell.own) {
      const own = cell.own;
      if (!text) return send({ id: own.id, retire: true });
      const included = own.vat_included ?? chosen;
      return send({
        id: own.id, service_code: own.service_code, key_type: own.key_type, make: own.make, model: own.model, from_year: own.from_year, to_year: own.to_year,
        price: text, price_kind: own.price_kind, vat_included: included, status: included == null ? 'voorstel' : 'bevestigd', note: own.note,
      });
    }
    return send({
      service_code: spot.serviceCode, key_type: spot.keyType, make: spot.make, model: spot.model, from_year: spot.fromYear, to_year: spot.toYear,
      price: text, price_kind: 'vast', vat_included: chosen, status: chosen == null ? 'voorstel' : 'bevestigd', note: '',
    });
  }

  function addSpan(model: string | null) {
    if (!adding) return;
    const year = (s: string) => (s.trim() === '' ? null : /^\d{4}$/.test(s.trim()) && Number(s) >= 1950 && Number(s) <= 2100 ? Number(s) : undefined);
    const from = year(adding.from);
    const to = year(adding.to);
    if (from === undefined || to === undefined || (from == null && to == null) || (from != null && to != null && to < from)) { setAdding({ ...adding, wrong: true }); return; }
    setAdded({ ...added, [spanKey(model)]: [...(added[spanKey(model)] ?? []), [from, to]] });
    setAdding(null);
  }

  /** A model (or "all models") with its rows per range of years. */
  const carRows = (model: string | null, name: string, strong = false) => {
    const key = spanKey(model);
    const open = isOpen(model);
    const ready = make && model ? generationYears(make, model).length : 0;
    const line = (span: YearSpan, label: string, sub: boolean) => (
      <TableRow key={`${key}|${span[0]}|${span[1]}`} data-testid={sub ? 'grid-year-row' : 'grid-row'}>
        <TableCell style={tight} className={`${sub ? 'text-muted-foreground pl-8 text-sm' : strong ? 'font-semibold' : 'font-medium'}`}>{label}</TableCell>
        {columns.map((keyType) => {
          const spot: Spot = { serviceCode: service, keyType, make, model, fromYear: span[0], toYear: span[1] };
          const cell = cellOf(prices, spot);
          const what = [name, sub ? label : '', keyType ? t.keys[keyType] : ''].filter(Boolean).join(', ');
          return (
            <TableCell key={keyType ?? 'any'} style={tight}>
              <PriceCell cell={cell} t={t} disabled={busy} label={t.priceFor(what)} from={originOf(cell.inherited)}
                onSave={(text) => save(spot, cell, text)} onMore={onMore} />
            </TableCell>
          );
        })}
        <TableCell style={tight} className="text-right">
          {!sub && make && open && (
            <Button size="sm" variant="ghost" className="text-muted-foreground h-7" aria-label={`${t.otherYears}: ${name}`} title={t.otherYears}
              onClick={() => setAdding({ key, from: '', to: '', wrong: false })}><Plus data-icon="inline-start" />{t.otherYears}</Button>
          )}
          {!sub && make && (
            <Button size="sm" variant="ghost" className="text-muted-foreground h-7" aria-expanded={open} aria-label={`${t.years}: ${name}`}
              onClick={() => { setOpened({ ...opened, [key]: !open }); if (open && adding?.key === key) setAdding(null); }}>
              {open ? <ChevronDown data-icon="inline-start" /> : <ChevronRight data-icon="inline-start" />}{t.years}{ready > 0 && <span className="tabular-nums"> ({ready})</span>}
            </Button>
          )}
        </TableCell>
      </TableRow>
    );
    return (
      <Fragment key={key}>
        {line([null, null], name, false)}
        {spansOf(model).map((span) => line(span, yearsText(span), true))}
        {adding?.key === key && (
          <TableRow>
            <TableCell colSpan={columns.length + 2} className="pl-8">
              <form className="flex flex-wrap items-center gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); addSpan(model); }}>
                <span className="text-muted-foreground">{t.years}:</span>
                <Input autoFocus className="h-8 w-24" inputMode="numeric" maxLength={4} placeholder={t.yearFrom} aria-label={t.yearFrom}
                  value={adding.from} onChange={(e) => setAdding({ ...adding, from: e.target.value, wrong: false })} />
                <Input className="h-8 w-24" inputMode="numeric" maxLength={4} placeholder={t.yearTo} aria-label={t.yearTo}
                  value={adding.to} onChange={(e) => setAdding({ ...adding, to: e.target.value, wrong: false })} />
                <Button type="submit" size="sm">{t.add}</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(null)}>{t.cancel}</Button>
                {adding.wrong && <span role="alert" className="text-destructive">{t.yearWrong}</span>}
              </form>
            </TableCell>
          </TableRow>
        )}
      </Fragment>
    );
  };

  const chip = (key: string, label: string, selected: boolean, onClick: () => void) => {
    const count = counts.get(key) ?? 0;
    return (
      <button key={key || 'all'} type="button" aria-pressed={selected} onClick={onClick} data-testid={`brand-${key || 'all'}`}
        className={`rounded-full border px-3 py-1 text-sm ${selected ? 'bg-primary text-primary-foreground border-primary' : count ? 'hover:bg-muted font-medium' : 'text-muted-foreground hover:bg-muted'}`}>
        {label}{count > 0 && <span className={`ml-1.5 text-xs tabular-nums ${selected ? 'opacity-80' : 'text-muted-foreground'}`}>{count}</span>}
      </button>
    );
  };

  return (
    <section className="grid gap-4" data-testid="brand-grid">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 text-sm">
        <label className="grid gap-1">
          <span className="text-muted-foreground text-xs">{t.service}</span>
          <select className={`${selectClass} h-8`} value={service} onChange={(e) => { setService(e.target.value); setAdding(null); }} data-testid="grid-service">
            {services.map((s) => <option key={s.code} value={s.code}>{english ? s.name_en : s.name_nl}</option>)}
          </select>
        </label>
        <label className="grid gap-1">
          <span className="text-muted-foreground text-xs">{t.vatNew}</span>
          <select className={`${selectClass} h-8`} value={vat} onChange={(e) => setVat(e.target.value as Vat)} data-testid="grid-vat">
            <option value="">{t.vatUnknown}</option>
            <option value="incl">{t.vatIncl}</option>
            <option value="excl">{t.vatExcl}</option>
          </select>
        </label>
        <label className="flex h-8 items-center gap-1.5">
          <input type="checkbox" checked={perKey} onChange={(e) => setSplit({ ...split, [service]: e.target.checked })} />{t.perKey}
        </label>
        <label className="flex h-8 items-center gap-1.5">
          <input type="checkbox" checked={allOpen} onChange={(e) => { setAllOpen(e.target.checked); setOpened({}); }} data-testid="grid-all-years" />{t.allYearsOpen}
        </label>
      </div>
      <p className="text-muted-foreground max-w-3xl text-xs">{t.hint}{vat === '' ? ` ${t.hintNoVat}` : ''} {t.yearsHint}</p>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label={t.allMakes} data-testid="grid-makes">
        {chip('', t.allMakes, make == null, () => { setMake(null); setAdding(null); })}
        {makes.map((name) => chip(makeKey(name), name, make != null && makeKey(make) === makeKey(name), () => { setMake(name); setNeedle(''); setAdding(null); }))}
      </div>

      {make && (
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-base font-semibold">{make}</h2>
          <Input className="h-8 w-48" type="search" placeholder={t.findModel} aria-label={t.findModel} value={needle} onChange={(e) => setNeedle(e.target.value)} />
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border" data-testid="grid-table">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t.model}</TableHead>
              {columns.map((keyType) => <TableHead key={keyType ?? 'any'}>{keyType ? t.keys[keyType] : t.anyKey}</TableHead>)}
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {!make && carRows(null, t.allCars, true)}
            {make && !needle.trim() && carRows(null, t.allModels(make), true)}
            {make && models.map((model) => carRows(model, model))}
            {make && !models.length && (
              <TableRow><TableCell colSpan={columns.length + 2} className="text-muted-foreground text-sm">{t.noModel}</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
