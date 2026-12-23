'use client';

import { Fragment, useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { JOB_KIND_LABELS, JOB_KINDS, type HistoryMake, type HistoryModel, type JobKind, type WorkshopHistory } from '@/lib/workshopHistory';
import { usePreviewLanguage } from '../../PreviewLanguage';
import UsagePanel from './UsagePanel';

/* Short names for the "of which" line under a make or model. */
const SHORT: Record<JobKind, [string, string]> = {
  sleutel_ab: ['met ab', 'with remote'], sleutel_zonder_ab: ['zonder ab', 'without remote'], keyless: ['keyless', 'keyless'],
  sleutel: ['sleutel', 'key'], behuizing: ['behuizing', 'shell'], contactslot: ['contactslot', 'ignition'], slot: ['slot', 'lock'],
  reparatie: ['reparatie', 'repair'], overig: ['overig', 'other'],
};
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export default function HistoryView({ history }: { history: WorkshopHistory | null }) {
  const { english } = usePreviewLanguage();
  const tr = (nl: string, en: string) => (english ? en : nl);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const number = useMemo(() => new Intl.NumberFormat(english ? 'en-GB' : 'nl-NL'), [english]);
  const n = (value: number | undefined) => (value ? number.format(value) : '');
  // The last six years that have lines: older ones are a handful and would only widen the table.
  const years = useMemo(() => (history?.years ?? []).slice(-6), [history]);
  const day = (value: string | null) => (value ? new Intl.DateTimeFormat(english ? 'en-GB' : 'nl-NL', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${value}T12:00:00Z`)) : '');

  const makes = useMemo(() => {
    if (!history) return [];
    const words = fold(query).split(/\s+/).filter(Boolean);
    if (!words.length) return history.makes;
    const name = (make: HistoryMake) => fold(make.make ?? tr('onbekend merk', 'unknown make'));
    return history.makes.flatMap((make) => {
      if (words.every((word) => name(make).includes(word))) return [make];
      const models = make.models.filter((model) => words.every((word) => `${name(make)} ${fold(model.model ?? '')}`.includes(word)));
      return models.length ? [{ ...make, models }] : [];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history, query, english]);

  if (!history) return <p role="alert" className="text-sm">{tr('De historie kan nu niet worden geladen.', 'The history cannot be loaded right now.')}</p>;
  if (!history.jobs && !history.planned) {
    return (
      <div className="grid max-w-xl gap-3 text-sm">
        <h1 className="text-lg font-medium">{tr('Werkplaatshistorie', 'Workshop History')}</h1>
        <p className="text-muted-foreground">{tr('Er staan nog geen regels uit Google Agenda in de werkplaatsagenda. Laad eerst de export via "Google Agenda bijwerken" in de agenda.', 'There are no Google Calendar entries in the workshop calendar yet. Load the export first with "Update Google Calendar" in the calendar.')}</p>
        <Button asChild variant="outline" className="w-fit"><Link href="/admin/agenda">{tr('Naar de agenda', 'To the Calendar')}</Link></Button>
      </div>
    );
  }

  const kindsLine = (kinds: Partial<Record<JobKind, number>>) => JOB_KINDS.filter((kind) => kinds[kind])
    .map((kind) => `${SHORT[kind][english ? 1 : 0]} ${number.format(kinds[kind]!)}`).join(' · ');
  const toggle = (key: string) => setOpen((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const searching = query.trim().length > 0;
  const yearCells = (perYear: Record<string, number>) => years.map((year) => <TableCell key={year} className="text-right tabular-nums">{n(perYear[year])}</TableCell>);
  const modelRow = (make: HistoryMake, model: HistoryModel) => (
    <TableRow key={`${make.make}/${model.model}`} className="bg-muted/30">
      <TableCell className="pl-9">
        <div>{model.model ?? <span className="text-muted-foreground">{tr('model niet genoemd', 'model not stated')}</span>}</div>
        <div className="text-muted-foreground text-xs whitespace-normal">{kindsLine(model.kinds)}</div>
      </TableCell>
      {yearCells(model.perYear)}
      <TableCell className="text-right tabular-nums">{n(model.total)}</TableCell>
      <TableCell className="text-right font-medium tabular-nums">{n(model.recent)}</TableCell>
      <TableCell className="text-right tabular-nums">{n(model.planned)}</TableCell>
    </TableRow>
  );

  return (
    <div className="grid gap-6" data-testid="workshop-history">
      <div className="grid gap-1">
        <h1 className="text-lg font-medium">{tr('Werkplaatshistorie', 'Workshop History')}</h1>
        <p className="text-muted-foreground text-sm">
          {tr(`${number.format(history.jobs)} klussen van ${day(history.from)} tot en met ${day(history.to)}`, `${number.format(history.jobs)} jobs from ${day(history.from)} to ${day(history.to)}`)}
          {history.planned > 0 && ` · ${number.format(history.planned)} ${tr('gepland', 'planned')}`}
        </p>
        <p className="text-muted-foreground max-w-3xl text-xs">
          {tr(
            'Geteld uit de regels die de werkplaats zelf in de agenda schreef. Het is een telling van wat er staat, geen verkoopadministratie: een regel telt één keer (ook bij "2x"), en merk, model en soort werk komen uit de woorden van de regel. Staat het er niet, dan blijft het "niet genoemd" in plaats van te worden geraden.',
            'Counted from the lines the workshop wrote in the calendar itself. It counts what is written, it is not a sales ledger: a line counts once (also when it says "2x"), and make, model and kind of job come from the words of the line. What is not written stays "not stated" instead of being guessed.',
          )}
          {' '}{tr(`${number.format(history.other)} regels zijn geen klus (notities, vrije dagen) en tellen niet mee.`, `${number.format(history.other)} lines are no job (notes, days off) and are not counted.`)}
        </p>
        <Button asChild variant="outline" size="sm" className="mt-1 w-fit">
          <Link href="/admin/voorraad?view=reorder#werkplaatsvraag">{tr('Naast de voorraadtelling bekijken', 'Compare With the Stock Count')}</Link>
        </Button>
      </div>

      <section className="grid gap-2">
        <h2 className="text-sm font-semibold">{tr('Soort werk per jaar', 'Kind of Job per Year')}</h2>
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tr('Soort werk', 'Kind of job')}</TableHead>
                {years.map((year) => <TableHead key={year} className="text-right">{year}</TableHead>)}
                <TableHead className="text-right">{tr('Totaal', 'Total')}</TableHead>
                <TableHead className="text-right">{tr('Laatste 12 mnd', 'Last 12 mo')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {history.kinds.map((row) => (
                <TableRow key={row.kind} data-testid={`history-kind-${row.kind}`}>
                  <TableCell>{JOB_KIND_LABELS[row.kind][english ? 1 : 0]}</TableCell>
                  {yearCells(row.perYear)}
                  <TableCell className="text-right tabular-nums">{n(row.total)}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{n(row.recent)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>

      <UsagePanel />

      <section className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{tr('Per merk en model', 'By Make and Model')}</h2>
          <Input className="w-full sm:w-64" type="search" value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder={tr('Zoek merk of model', 'Search make or model')} aria-label={tr('Zoek merk of model', 'Search make or model')} data-testid="history-search" />
        </div>
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tr('Merk / model', 'Make / model')}</TableHead>
                {years.map((year) => <TableHead key={year} className="text-right">{year}</TableHead>)}
                <TableHead className="text-right">{tr('Totaal', 'Total')}</TableHead>
                <TableHead className="text-right">{tr('Laatste 12 mnd', 'Last 12 mo')}</TableHead>
                <TableHead className="text-right">{tr('Gepland', 'Planned')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {makes.map((make) => {
                const key = make.make ?? '';
                const shown = searching || open.has(key);
                return (
                  <Fragment key={key}>
                    <TableRow data-testid="history-make">
                      <TableCell>
                        <button type="button" className="flex items-start gap-1.5 text-left" aria-expanded={shown} onClick={() => toggle(key)}>
                          {shown ? <ChevronDown className="mt-0.5 size-4 shrink-0" /> : <ChevronRight className="mt-0.5 size-4 shrink-0" />}
                          <span>
                            <span className="font-medium">{make.make ?? tr('Merk niet genoemd', 'Make not stated')}</span>
                            <span className="text-muted-foreground block text-xs whitespace-normal">{kindsLine(make.kinds)}</span>
                          </span>
                        </button>
                      </TableCell>
                      {yearCells(make.perYear)}
                      <TableCell className="text-right tabular-nums">{n(make.total)}</TableCell>
                      <TableCell className="text-right font-medium tabular-nums">{n(make.recent)}</TableCell>
                      <TableCell className="text-right tabular-nums">{n(make.planned)}</TableCell>
                    </TableRow>
                    {shown && make.models.map((model) => modelRow(make, model))}
                  </Fragment>
                );
              })}
              {!makes.length && <TableRow><TableCell colSpan={years.length + 4} className="text-muted-foreground">{tr('Niets gevonden.', 'Nothing found.')}</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
      </section>
    </div>
  );
}
