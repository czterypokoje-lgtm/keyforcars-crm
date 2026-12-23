'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Part, StockLine } from '@/lib/workshopStock';
import { apiError, type CalendarText } from './calendarText';

/*
 * Parts on a workshop appointment (migration 0165). PartsPicker finds them by
 * kenteken, by make/model, or by article search; PartLines edits what was
 * picked; AppointmentStock shows and extends what an appointment holds.
 */

export interface PickedLine { id: string; article_code: string; name: string; quantity: number; price: string; cost_cents: number | null; available: number }
export interface Car { plate: string | null; make: string; model: string; year: number }

const eur = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
export const money = (cents: number | null | undefined) => (cents == null ? '—' : eur.format(cents / 100));
const toCents = (price: string) => {
  const n = Number(price.replace(',', '.'));
  return price.trim() && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
};
export const pickLine = (part: Part): PickedLine => ({
  id: crypto.randomUUID(), article_code: part.code, name: part.name, quantity: 1,
  price: part.sale_price_cents != null ? (part.sale_price_cents / 100).toFixed(2) : '', cost_cents: part.cost_cents, available: part.available,
});
export const linesBody = (lines: PickedLine[]) =>
  lines.map((l) => ({ id: l.id, article_code: l.article_code, quantity: l.quantity, unit_price_cents: toCents(l.price) }));
/** Margin excl. VAT: the price incl. 21% VAT, less the cost, times the quantity. */
const margin = (l: PickedLine) => {
  const price = toCents(l.price);
  return price == null || l.cost_cents == null ? null : Math.round((price / 1.21 - l.cost_cents) * l.quantity);
};

export function PartsPicker({ text, plate, car, service, onCar, onPick }: {
  text: CalendarText; plate: string; car: { make: string; model: string; year: string }; service?: string;
  onCar: (car: Car) => void; onPick: (part: Part) => void;
}) {
  const withService = (params: Record<string, string>) => (service ? { ...params, service } : params);
  const t = text.parts;
  const [parts, setParts] = useState<Part[] | null>(null);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function load(params: Record<string, string>) {
    setBusy(true); setMessage('');
    try {
      const response = await fetch(`/api/admin/workshop/parts?${new URLSearchParams(params)}`, { cache: 'no-store' });
      const body = await response.json().catch(() => null);
      if (!response.ok) { setMessage(body?.error ?? apiError(text, body, response.status)); return; }
      const status = body.status as string;
      if (status === 'plate_not_found') setMessage(t.plateNotFound);
      else if (status === 'plate_invalid') setMessage(t.plateInvalid);
      else if (status === 'plate_unavailable') setMessage(t.plateUnavailable);
      if (body.car) onCar(body.car as Car);
      setParts(body.parts as Part[]);
      if (status === 'ok' && !body.parts.length && !params.q) setMessage(t.none);
    } catch {
      setMessage(text.errors.service_error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy || plate.replace(/[^A-Za-z0-9]/g, '').length < 4}
          onClick={() => void load(withService({ plate }))}>{t.lookup}</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy || !car.make || !car.model}
          onClick={() => void load(withService({ make: car.make, model: car.model, ...(car.year ? { year: car.year } : {}) }))}>{t.byCar}</Button>
        <Input className="h-8 min-w-40 flex-1" placeholder={t.search} value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (query.trim().length >= 2) void load({ q: query }); } }} />
      </div>
      {busy && <p className="text-muted-foreground text-xs">{text.loading}</p>}
      {message && <p className="text-xs text-amber-700 dark:text-amber-400">{message}</p>}
      {parts && parts.length > 0 && (
        <div className="max-h-56 overflow-y-auto rounded-md border">
          <table className="w-full text-xs">
            <thead className="bg-muted/50 sticky top-0 text-left">
              <tr><th className="p-1.5">Artikel</th><th className="p-1.5">{t.stock}</th><th className="p-1.5">{t.cost}</th><th className="p-1.5">{text.price}</th><th /></tr>
            </thead>
            <tbody>
              {parts.map((p) => (
                <tr key={p.code} className="border-t">
                  <td className="p-1.5">
                    <div className="font-medium">{p.name}</div>
                    <div className="text-muted-foreground font-mono">{p.sku || p.code}
                      {p.verdict && <span className={`ml-1.5 rounded px-1 font-sans ${p.verdict === 'fits' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'}`}>
                        {p.verdict === 'fits' ? t.fits : t.check}</span>}
                    </div>
                  </td>
                  <td className={`p-1.5 tabular-nums ${p.available > 0 ? '' : 'text-destructive'}`}>{p.available}</td>
                  <td className="p-1.5 tabular-nums">{money(p.cost_cents)}</td>
                  <td className="p-1.5 tabular-nums">{money(p.sale_price_cents)}</td>
                  <td className="p-1.5 text-right"><Button type="button" size="sm" variant="ghost" disabled={p.available < 1} onClick={() => onPick(p)}>{t.add}</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * The same suggestion for a line that was imported from Google Calendar: what
 * is listed for its car, to read. Nothing can be picked: an imported line is
 * no appointment and holds no stock.
 */
export function SuggestedParts({ text, plate, car, service }: {
  text: CalendarText; plate: string | null; car: { make: string; model: string; year: number | null } | null; service?: string;
}) {
  const t = text.parts;
  const [state, setState] = useState<{ parts: Part[]; car: Car | null; message: string } | null>(null);
  const make = car?.make ?? '';
  const model = car?.model ?? '';
  const year = car?.year ?? null;

  useEffect(() => {
    let live = true;
    const ask = async (params: Record<string, string>) => {
      const response = await fetch(`/api/admin/workshop/parts?${new URLSearchParams(service ? { ...params, service } : params)}`, { cache: 'no-store' });
      const body = await response.json().catch(() => null);
      return response.ok && body ? body as { status: string; car: Car | null; parts: Part[] } : null;
    };
    (async () => {
      const byCar = make && model ? { make, model, ...(year ? { year: String(year) } : {}) } : null;
      let answer = plate ? await ask({ plate }) : null;
      // A plate the RDW does not know (or cannot be asked for now): the car as the line names it.
      if ((!answer || answer.status !== 'ok') && byCar) answer = await ask(byCar);
      if (!live) return;
      if (!answer) setState({ parts: [], car: null, message: text.errors.service_error });
      else setState({ parts: answer.parts, car: answer.car, message: answer.status !== 'ok' ? t.plateNotFound : answer.parts.length ? '' : t.noneListed });
    })().catch(() => { if (live) setState({ parts: [], car: null, message: text.errors.service_error }); });
    return () => { live = false; };
  }, [plate, make, model, year, service, t.plateNotFound, t.noneListed, text.errors.service_error]);

  return (
    <div className="grid gap-1.5" data-testid="suggested-parts">
      <div className="text-sm font-medium">{t.suggestedTitle}</div>
      {!state && <p className="text-muted-foreground text-xs">{text.loading}</p>}
      {state?.car && <p className="text-muted-foreground text-xs">{[state.car.make, state.car.model, state.car.year || null].filter(Boolean).join(' ')}</p>}
      {state?.message && <p className="text-xs text-amber-700 dark:text-amber-400">{state.message}</p>}
      {state && state.parts.length > 0 && (
        <div className="max-h-56 overflow-y-auto rounded-md border">
          <table className="w-full text-xs">
            <thead className="bg-muted/50 sticky top-0 text-left"><tr><th className="p-1.5">Artikel</th><th className="p-1.5">{t.stock}</th></tr></thead>
            <tbody>
              {state.parts.map((p) => (
                <tr key={p.code} className="border-t">
                  <td className="p-1.5">
                    <div className="font-medium">{p.name}</div>
                    <div className="text-muted-foreground font-mono">{p.sku || p.code}
                      {p.verdict && <span className={`ml-1.5 rounded px-1 font-sans ${p.verdict === 'fits' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'}`}>
                        {p.verdict === 'fits' ? t.fits : t.check}</span>}
                    </div>
                  </td>
                  <td className={`p-1.5 tabular-nums ${p.available > 0 ? '' : 'text-destructive'}`}>{p.available}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-muted-foreground text-xs">{t.suggestedHint}</p>
    </div>
  );
}

export function PartLines({ text, lines, onChange }: { text: CalendarText; lines: PickedLine[]; onChange: (lines: PickedLine[]) => void }) {
  const t = text.parts;
  if (!lines.length) return null;
  const update = (id: string, patch: Partial<PickedLine>) => onChange(lines.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const total = lines.reduce((sum, l) => sum + (margin(l) ?? 0), 0);
  return (
    <div className="grid gap-1.5" data-testid="part-lines">
      {lines.map((l) => (
        <div key={l.id} className="grid grid-cols-[1fr_4rem_6rem_auto] items-center gap-2 text-xs sm:grid-cols-[1fr_4rem_6rem_6rem_auto]">
          <span className="min-w-0 truncate" title={l.name}>{l.name}</span>
          <Input aria-label={t.qty} type="number" min={1} max={Math.max(1, l.available)} className="h-7" value={l.quantity}
            onChange={(e) => update(l.id, { quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} />
          <Input aria-label={t.price} inputMode="decimal" className="h-7" value={l.price} onChange={(e) => update(l.id, { price: e.target.value })} />
          <span className="hidden tabular-nums sm:inline" title={t.margin}>{money(margin(l))}</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange(lines.filter((x) => x.id !== l.id))}>{t.remove}</Button>
        </div>
      ))}
      <p className="text-muted-foreground text-xs">{t.margin}: <span className="tabular-nums">{money(total)}</span></p>
    </div>
  );
}

/** What one appointment holds, and adding more while it is still open. */
export function AppointmentStock({ appointmentId, open, text, plate, car, service }: {
  appointmentId: string; open: boolean; text: CalendarText; plate: string; car: { make: string; model: string; year: string }; service?: string;
}) {
  const t = text.parts;
  const [lines, setLines] = useState<StockLine[] | null>(null);
  const [picked, setPicked] = useState<PickedLine[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/admin/workshop/appointments/stock?appointment=${appointmentId}`, { signal: controller.signal, cache: 'no-store' })
      .then((r) => r.json())
      .then((body: { lines?: StockLine[]; error?: string }) => { if (body.lines) setLines(body.lines); else setError(body.error ?? text.errors.generic); })
      .catch((e) => { if (e.name !== 'AbortError') setError(text.errors.service_error); });
    return () => controller.abort();
  }, [appointmentId, text]);

  const call = useCallback(async (init: RequestInit) => {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/admin/workshop/appointments/stock',
        { cache: 'no-store', ...init, headers: { 'Content-Type': 'application/json' } });
      const body = await response.json().catch(() => null);
      if (body?.lines) setLines(body.lines);
      if (body?.failed?.length) setError(t.notReserved(body.failed.map((f: { article_code: string; error: string }) => `${f.article_code}: ${f.error}`).join('; ')));
      else if (!response.ok) setError(body?.error ?? apiError(text, body, response.status));
      return response.ok;
    } catch {
      setError(text.errors.service_error);
      return false;
    } finally {
      setBusy(false);
    }
  }, [t, text]);

  const total = (lines ?? []).reduce((sum, l) => sum + (l.unit_price_cents ?? 0) * l.quantity, 0);
  return (
    <div className="grid gap-2 border-t pt-3" data-testid="appointment-stock">
      <span className="text-sm font-medium">{t.title}</span>
      {lines && !lines.length && !open && <p className="text-muted-foreground text-xs">{t.empty}</p>}
      {lines && lines.length > 0 && (
        <ul className="grid gap-1 text-xs">
          {lines.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate">{l.quantity}× {l.name} <span className="text-muted-foreground font-mono">{l.sku || l.article_code}</span></span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="tabular-nums">{money(l.unit_price_cents)}</span>
                <span className={l.state === 'used' ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'}>{l.state === 'used' ? t.used : t.reserved}</span>
                {open && l.state === 'reserved' && (
                  <Button type="button" size="sm" variant="ghost" disabled={busy}
                    onClick={() => void call({ method: 'DELETE', body: JSON.stringify({ appointment_id: appointmentId, id: l.id }) })}>{t.remove}</Button>
                )}
              </span>
            </li>
          ))}
          <li className="text-muted-foreground flex justify-between border-t pt-1"><span>{t.total}</span><span className="tabular-nums">{money(total)}</span></li>
        </ul>
      )}
      {open && (
        <>
          <PartsPicker text={text} plate={plate} car={car} service={service} onCar={() => {}} onPick={(p) => setPicked((x) => [...x, pickLine(p)])} />
          <PartLines text={text} lines={picked} onChange={setPicked} />
          {picked.length > 0 && (
            <Button type="button" size="sm" disabled={busy} className="justify-self-start"
              onClick={async () => { if (await call({ method: 'POST', body: JSON.stringify({ appointment_id: appointmentId, lines: linesBody(picked) }) })) setPicked([]); }}>
              {t.reserve}
            </Button>
          )}
        </>
      )}
      {error && <p role="alert" className="text-destructive text-xs">{error}</p>}
    </div>
  );
}
