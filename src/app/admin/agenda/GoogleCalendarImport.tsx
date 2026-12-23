'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { amsterdamParts } from '@/lib/amsterdamTime';
import { horizonDay, parseIcs, toRows, zipEntries, type ExternalEventRow } from '@/lib/googleCalendarImport';
import { apiError, locale, type CalendarText } from './calendarText';

/*
 * Office-only: bring the Google Calendar entries in the agenda up to date from
 * a fresh export. The browser reads the file (.ics, or the .zip Google hands
 * over) and sends the rows in parts to /api/admin/workshop/external-events, so
 * the file itself is never uploaded or stored. Running it again is harmless:
 * an entry that exists is updated, and what is no longer in the export is
 * removed only after every row has arrived.
 */

type Candidate = { name: string; rows: ExternalEventRow[] };
type Phase =
  | { step: 'pick'; reading?: boolean; error?: string }
  | { step: 'ready'; candidates: Candidate[]; chosen: number }
  | { step: 'sending'; candidates: Candidate[]; chosen: number; sent: number }
  | { step: 'confirm'; candidates: Candidate[]; chosen: number; run: string; stale: number; busy?: boolean }
  | { step: 'failed'; candidates: Candidate[]; chosen: number; error: string }
  | { step: 'done'; total: number; removed: number; kept: number };

const PART = 500; // well under IMPORT_MAX_ROWS, so one request stays small on a phone connection

async function inflate(compressed: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The calendars in a file the person chose: one for an .ics, one per .ics inside a .zip. Largest first. */
async function calendarsIn(file: File): Promise<Candidate[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const horizon = horizonDay(Date.now());
  const decoder = new TextDecoder('utf-8');
  const rowsOf = (text: string) => toRows(parseIcs(text), horizon).rows;
  const candidates: Candidate[] = [];
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    for (const entry of zipEntries(bytes)) {
      if (!/\.ics$/i.test(entry.name) || (entry.method !== 0 && entry.method !== 8)) continue;
      const data = entry.method === 0 ? entry.compressed : await inflate(entry.compressed);
      candidates.push({ name: entry.name.split('/').pop() ?? entry.name, rows: rowsOf(decoder.decode(data)) });
    }
  } else {
    candidates.push({ name: file.name, rows: rowsOf(decoder.decode(bytes)) });
  }
  return candidates.filter((c) => c.rows.length > 0).sort((a, b) => b.rows.length - a.rows.length);
}

export function GoogleCalendarImport({ open, onOpenChange, text, english, onDone }: {
  open: boolean; onOpenChange: (open: boolean) => void; text: CalendarText; english: boolean; onDone: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ step: 'pick' });
  const fileInput = useRef<HTMLInputElement>(null);
  const g = text.google;
  const busy = phase.step === 'sending' || (phase.step === 'confirm' && !!phase.busy) || (phase.step === 'pick' && !!phase.reading);
  const day = (iso: string) => new Intl.DateTimeFormat(locale(english), { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${amsterdamParts(iso).day}T12:00:00Z`));

  async function call(payload: Record<string, unknown>) {
    const response = await fetch('/api/admin/workshop/external-events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok || !body) throw new Error(apiError(text, body as { code?: string } | null, response.status));
    return body;
  }

  async function choose(file: File | undefined) {
    if (!file) return;
    setPhase({ step: 'pick', reading: true });
    try {
      const candidates = await calendarsIn(file);
      setPhase(candidates.length ? { step: 'ready', candidates, chosen: 0 } : { step: 'pick', error: g.noEntries });
    } catch {
      setPhase({ step: 'pick', error: g.badFile });
    }
  }

  function finished(body: Record<string, unknown>, candidates: Candidate[], chosen: number, run: string) {
    if (body.result === 'confirm') { setPhase({ step: 'confirm', candidates, chosen, run, stale: Number(body.stale) }); return; }
    setPhase({ step: 'done', total: Number(body.total), removed: Number(body.removed), kept: Number(body.kept ?? 0) });
    onDone();
  }

  async function send(candidates: Candidate[], chosen: number) {
    const rows = candidates[chosen].rows;
    setPhase({ step: 'sending', candidates, chosen, sent: 0 });
    try {
      const run = String((await call({ action: 'begin' })).run);
      for (let i = 0; i < rows.length; i += PART) {
        await call({ action: 'rows', run, rows: rows.slice(i, i + PART) });
        setPhase({ step: 'sending', candidates, chosen, sent: Math.min(rows.length, i + PART) });
      }
      finished(await call({ action: 'finish', run, expected: rows.length, remove: 'auto' }), candidates, chosen, run);
    } catch (error) {
      setPhase({ step: 'failed', candidates, chosen, error: error instanceof Error ? error.message : text.errors.generic });
    }
  }

  async function settle(remove: 'yes' | 'no') {
    if (phase.step !== 'confirm') return;
    const { candidates, chosen, run } = phase;
    setPhase({ ...phase, busy: true });
    try {
      finished(await call({ action: 'finish', run, expected: candidates[chosen].rows.length, remove }), candidates, chosen, run);
    } catch (error) {
      setPhase({ step: 'failed', candidates, chosen, error: error instanceof Error ? error.message : text.errors.generic });
    }
  }

  const close = (next: boolean) => {
    if (busy) return; // closing halfway would leave the person guessing whether it finished
    if (!next) setPhase({ step: 'pick' });
    onOpenChange(next);
  };
  const current = 'candidates' in phase ? phase.candidates[phase.chosen] : null;

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-lg" data-testid="google-import">
        <DialogHeader>
          <DialogTitle>{g.title}</DialogTitle>
          <DialogDescription>{g.hint}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 text-sm">
          {phase.step === 'pick' && (
            <>
              <p className="text-muted-foreground">{g.where}</p>
              <input ref={fileInput} type="file" accept=".ics,.zip,text/calendar,application/zip" className="sr-only" data-testid="google-import-file"
                aria-label={g.choose} onChange={(event) => { void choose(event.target.files?.[0]); event.target.value = ''; }} />
              {phase.error && <p role="alert" className="text-destructive">{phase.error}</p>}
              {phase.reading && <p role="status">{g.reading}</p>}
            </>
          )}

          {(phase.step === 'ready' || phase.step === 'sending' || phase.step === 'confirm' || phase.step === 'failed') && current && (
            <>
              {phase.candidates.length > 1 && (
                <fieldset className="grid gap-1.5" disabled={phase.step !== 'ready'}>
                  <legend className="mb-1 font-medium">{g.which}</legend>
                  {phase.candidates.map((candidate, index) => (
                    <label key={candidate.name} className="flex items-center gap-2">
                      <input type="radio" name="google-calendar" checked={index === phase.chosen}
                        onChange={() => { if (phase.step === 'ready') setPhase({ ...phase, chosen: index }); }} />
                      <span className="min-w-0 break-words">{candidate.name} <span className="text-muted-foreground">· {g.entries(candidate.rows.length)}</span></span>
                    </label>
                  ))}
                </fieldset>
              )}
              <p data-testid="google-import-summary">
                <span className="font-medium">{g.entries(current.rows.length)}</span>, {g.span(day(current.rows[0].starts_at), day(current.rows[current.rows.length - 1].starts_at))}
              </p>
            </>
          )}

          {phase.step === 'sending' && current && (
            <div className="grid gap-1.5" role="status">
              <Progress value={Math.round((phase.sent / current.rows.length) * 100)} />
              <span className="text-muted-foreground">{g.sending(phase.sent, current.rows.length)}</span>
            </div>
          )}
          {phase.step === 'confirm' && <p role="alert" className="font-medium">{g.confirm(phase.stale)}</p>}
          {phase.step === 'failed' && <p role="alert" className="text-destructive">{phase.error}</p>}
          {phase.step === 'done' && (
            <p role="status" data-testid="google-import-done">{g.done(phase.total, phase.removed)}{phase.kept > 0 && ` ${g.kept(phase.kept)}`}</p>
          )}
        </div>

        <DialogFooter>
          {phase.step === 'pick' && (
            <>
              <Button variant="outline" onClick={() => close(false)} disabled={busy}>{text.cancel}</Button>
              <Button onClick={() => fileInput.current?.click()} disabled={busy}>{g.choose}</Button>
            </>
          )}
          {phase.step === 'ready' && (
            <>
              <Button variant="outline" onClick={() => setPhase({ step: 'pick' })}>{g.other}</Button>
              <Button onClick={() => void send(phase.candidates, phase.chosen)} data-testid="google-import-start">{g.start}</Button>
            </>
          )}
          {phase.step === 'confirm' && (
            <>
              <Button variant="outline" onClick={() => void settle('no')} disabled={busy}>{g.keep}</Button>
              <Button variant="destructive" onClick={() => void settle('yes')} disabled={busy}>{g.remove(phase.stale)}</Button>
            </>
          )}
          {phase.step === 'failed' && (
            <>
              <Button variant="outline" onClick={() => close(false)}>{text.close}</Button>
              <Button onClick={() => void send(phase.candidates, phase.chosen)}>{text.retry}</Button>
            </>
          )}
          {phase.step === 'done' && <Button onClick={() => close(false)}>{text.close}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
