'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { JobKind } from '@/lib/workshopHistory';
import type { UsageGroup, UsagePart, UsageVerdict } from '@/lib/workshopUsage';
import type { LoadedUsage } from '@/lib/workshopUsageStore';
import { usePreviewLanguage } from '../../PreviewLanguage';

type Text = [nl: string, en: string];
const PART: Record<UsagePart, Text> = { key: ['Sleutel', 'Key'], shell: ['Behuizing', 'Shell'], ignition: ['Contactslot', 'Ignition lock'] };
const KIND: Partial<Record<JobKind, Text>> = {
  sleutel_ab: ['met ab', 'with remote'], sleutel_zonder_ab: ['zonder ab', 'without remote'], keyless: ['keyless', 'keyless'],
  sleutel: ['soort niet genoemd', 'kind not stated'],
};
const VERDICT: Record<UsageVerdict, { label: Text; className: string }> = {
  fits: { label: ['Past', 'Fits'], className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' },
  check: { label: ['Controleren', 'Check'], className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  none: { label: ['Geen artikel', 'No item'], className: 'bg-muted text-muted-foreground' },
};
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const PAGE = 40;
const SHOWN_ARTICLES = 4;

/**
 * "Which article for which car": the agenda's parts suggestion (kenteken or
 * make, model and year -> the articles listed for that car) run over every
 * past calendar line. Loaded apart from the page: it asks the RDW for the
 * plates in the calendar and takes a few seconds the first time.
 */
export default function UsagePanel() {
  const { english } = usePreviewLanguage();
  const tr = (text: Text) => text[english ? 1 : 0];
  const [usage, setUsage] = useState<LoadedUsage | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [view, setView] = useState<'cars' | 'articles'>('cars');
  const [verdict, setVerdict] = useState<UsageVerdict | 'all'>('all');
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<Set<number>>(new Set());

  useEffect(() => {
    let live = true;
    fetch('/api/admin/workshop/usage', { cache: 'no-store' })
      .then(async (response) => (response.ok ? await response.json() as LoadedUsage : null))
      .catch(() => null)
      .then((body) => { if (live) { setUsage(body); setState(body ? 'ready' : 'failed'); } });
    return () => { live = false; };
  }, []);

  const number = useMemo(() => new Intl.NumberFormat(english ? 'en-GB' : 'nl-NL', { maximumFractionDigits: 1 }), [english]);
  const words = useMemo(() => fold(query).split(/\s+/).filter(Boolean), [query]);
  const groups = useMemo(() => (usage?.groups ?? []).map((group, index) => ({ group, index })).filter(({ group }) => {
    if (verdict !== 'all' && group.verdict !== verdict) return false;
    if (!words.length) return true;
    const text = fold(`${group.make} ${group.model} ${group.articles.map((code) => { const info = usage?.info[code]; return `${info?.sku ?? ''} ${info?.name ?? ''}`; }).join(' ')}`);
    return words.every((word) => text.includes(word));
  }), [usage, verdict, words]);
  const articles = useMemo(() => (usage?.articles ?? []).filter((article) => {
    if (!words.length) return true;
    const info = usage?.info[article.code];
    const text = fold(`${info?.sku ?? ''} ${info?.name ?? ''} ${article.cars.map((car) => `${car.make} ${car.model}`).join(' ')}`);
    return words.every((word) => text.includes(word));
  }), [usage, words]);

  const heading = <h2 className="text-sm font-semibold">{tr(['Welk artikel bij welke auto', 'Which Item for Which Car'])}</h2>;
  if (state === 'loading') return <section className="grid gap-2" data-testid="workshop-usage">{heading}<p className="text-muted-foreground text-sm">{tr(['Kentekens opzoeken bij de RDW en artikelen erbij zoeken…', 'Looking up the plates at the RDW and finding the items…'])}</p></section>;
  if (state === 'failed' || !usage) return <section className="grid gap-2" data-testid="workshop-usage">{heading}<p className="text-muted-foreground text-sm" role="status">{tr(['Dit overzicht kan nu niet worden geladen. De tellingen hierboven kloppen nog wel.', 'This overview cannot be loaded right now. The counts above are still correct.'])}</p></section>;
  if (!usage.lines) return null;

  const stock = (code: string) => {
    const available = usage.info[code]?.available;
    return available == null ? <span className="text-muted-foreground">{tr(['geen voorraadstand', 'no stock level'])}</span>
      : <span className={available > 0 ? '' : 'text-destructive'}>{number.format(available)} {tr(['vrij', 'free'])}</span>;
  };
  const years = (group: UsageGroup) => (group.yearFrom === null ? tr(['bouwjaar niet genoemd', 'build year not stated'])
    : group.yearFrom === group.yearTo ? String(group.yearFrom) : `${group.yearFrom}–${group.yearTo}`);
  const kinds = (group: UsageGroup) => (group.part === 'key'
    ? Object.entries(group.kinds).map(([kind, total]) => `${tr(KIND[kind as JobKind] ?? [kind, kind])} ${total}`).join(' · ') : '');
  const badge = (value: UsageVerdict) => <span className={`rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ${VERDICT[value].className}`}>{tr(VERDICT[value].label)}</span>;
  const toggle = (index: number) => setOpen((prev) => { const next = new Set(prev); if (next.has(index)) next.delete(index); else next.add(index); return next; });
  const reset = () => { setShown(PAGE); setOpen(new Set()); };
  const filter = (value: UsageVerdict | 'all', text: Text, count: number) => (
    <Button key={value} type="button" size="sm" variant={verdict === value ? 'default' : 'outline'} aria-pressed={verdict === value}
      onClick={() => { setVerdict(value); reset(); }}>{tr(text)} <span className="tabular-nums opacity-70">{number.format(count)}</span></Button>
  );

  return (
    <section className="grid gap-3" data-testid="workshop-usage">
      <div className="grid gap-1">
        {heading}
        <p className="text-muted-foreground max-w-3xl text-xs">
          {tr([
            'Het voorstel dat de agenda bij een nieuwe afspraak doet (kenteken of merk, model en bouwjaar → de artikelen die voor die auto in de artikellijst staan), hier met terugwerkende kracht op elke regel uit de agenda. Het is wat het CRM zou hebben voorgesteld, niet wat er is gebruikt: de agenda schrijft het onderdeel niet op. Passen er meer artikelen bij één klus, dan staan ze allemaal genoemd.',
            'The suggestion the calendar makes for a new appointment (plate, or make, model and build year → the items listed for that car), here applied backwards to every calendar line. It is what the CRM would have suggested, not what was used: the calendar does not record the part. When several items fit one job, all are listed.',
          ])}
        </p>
        <p className="text-muted-foreground max-w-3xl text-xs" data-testid="usage-coverage">
          {tr([
            `${number.format(usage.jobs)} klussen met een onderdeel (sleutel, behuizing, contactslot). Auto bekend via kenteken: ${number.format(usage.byPlate)}, via de tekst van de regel: ${number.format(usage.byText)}, niet bekend: ${number.format(usage.noCar)}.`,
            `${number.format(usage.jobs)} jobs that take a part (key, shell, ignition lock). Car known by plate: ${number.format(usage.byPlate)}, from the words of the line: ${number.format(usage.byText)}, not known: ${number.format(usage.noCar)}.`,
          ])}
          {usage.plates.unanswered > 0 && ` ${tr([`De RDW gaf voor ${number.format(usage.plates.unanswered)} kentekens nu geen antwoord; laad de pagina later opnieuw.`, `The RDW did not answer for ${number.format(usage.plates.unanswered)} plates just now; reload the page later.`])}`}
        </p>
        {usage.fitments === 0 && <p className="text-sm" role="status">{tr(['De artikellijst heeft nog geen voertuiglijsten (kfc_article_fitments is leeg), dus er valt niets voor te stellen.', 'The item list has no vehicle lists yet (kfc_article_fitments is empty), so there is nothing to suggest.'])}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant={view === 'cars' ? 'default' : 'outline'} aria-pressed={view === 'cars'} onClick={() => { setView('cars'); reset(); }}>{tr(['Per auto', 'By Car'])}</Button>
        <Button type="button" size="sm" variant={view === 'articles' ? 'default' : 'outline'} aria-pressed={view === 'articles'} onClick={() => { setView('articles'); reset(); }}>{tr(['Per artikel', 'By Item'])}</Button>
        <Input className="w-full sm:ml-auto sm:w-64" type="search" value={query} onChange={(event) => { setQuery(event.target.value); reset(); }}
          placeholder={tr(['Zoek auto of artikel', 'Search car or item'])} aria-label={tr(['Zoek auto of artikel', 'Search car or item'])} data-testid="usage-search" />
      </div>

      {view === 'cars' && <>
        <div className="flex flex-wrap gap-2">
          {filter('all', ['Alles', 'All'], usage.suggested + usage.toCheck + usage.nothing)}
          {filter('fits', ['Artikel past', 'Item fits'], usage.suggested)}
          {filter('check', ['Controleren', 'Check'], usage.toCheck)}
          {filter('none', ['Geen artikel', 'No item'], usage.nothing)}
        </div>
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tr(['Auto', 'Car'])}</TableHead>
                <TableHead>{tr(['Onderdeel', 'Part'])}</TableHead>
                <TableHead className="text-right">{tr(['Klussen', 'Jobs'])}</TableHead>
                <TableHead className="text-right">{tr(['Laatste 12 mnd', 'Last 12 mo'])}</TableHead>
                <TableHead>{tr(['Voorgestelde artikelen', 'Suggested items'])}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.slice(0, shown).map(({ group, index }) => {
                const all = open.has(index);
                return (
                  <TableRow key={index} data-testid="usage-group" data-verdict={group.verdict}>
                    <TableCell className="align-top">
                      <div className="font-medium">{group.make} {group.model}</div>
                      <div className="text-muted-foreground text-xs">{years(group)}</div>
                    </TableCell>
                    <TableCell className="align-top">
                      <div>{tr(PART[group.part])}</div>
                      <div className="text-muted-foreground text-xs whitespace-normal">{kinds(group)}</div>
                    </TableCell>
                    <TableCell className="text-right align-top tabular-nums">{number.format(group.jobs)}</TableCell>
                    <TableCell className="text-right align-top font-medium tabular-nums">{group.recent ? number.format(group.recent) : ''}</TableCell>
                    <TableCell className="align-top whitespace-normal">
                      <div className="grid gap-1 text-xs">
                        <div>{badge(group.verdict)}</div>
                        {(all ? group.articles : group.articles.slice(0, SHOWN_ARTICLES)).map((code) => (
                          <div key={code}><span className="font-mono">{usage.info[code]?.sku || code}</span> {usage.info[code]?.name} · {stock(code)}</div>
                        ))}
                        {group.articles.length > SHOWN_ARTICLES && <button type="button" className="text-muted-foreground w-fit underline" onClick={() => toggle(index)}>
                          {all ? tr(['Minder tonen', 'Show less']) : `+ ${group.articles.length - SHOWN_ARTICLES} ${tr(['andere', 'more'])}`}
                        </button>}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
              {!groups.length && <TableRow><TableCell colSpan={5} className="text-muted-foreground">{tr(['Niets gevonden.', 'Nothing found.'])}</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
        {usage.groupCount > usage.groups.length && !words.length && verdict === 'all' && shown >= groups.length && (
          <p className="text-muted-foreground text-xs">{tr([`De ${number.format(usage.groups.length)} grootste groepen van ${number.format(usage.groupCount)}.`, `The ${number.format(usage.groups.length)} largest groups of ${number.format(usage.groupCount)}.`])}</p>
        )}
      </>}

      {view === 'articles' && (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tr(['Artikel', 'Item'])}</TableHead>
                <TableHead className="text-right" title={tr(['Klussen waarvoor dit artikel past', 'Jobs this item fits'])}>{tr(['Past op klussen', 'Fits jobs'])}</TableHead>
                <TableHead className="text-right">{tr(['waarvan 12 mnd', 'of which 12 mo'])}</TableHead>
                <TableHead className="text-right" title={tr(['Dezelfde klussen, elk verdeeld over de artikelen die passen', 'The same jobs, each shared between the items that fit'])}>{tr(['Aandeel 12 mnd', 'Share 12 mo'])}</TableHead>
                <TableHead className="text-right">{tr(['Controleren', 'Check'])}</TableHead>
                <TableHead className="text-right">{tr(['Vrije voorraad', 'Free stock'])}</TableHead>
                <TableHead>{tr(["Auto's", 'Cars'])}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {articles.slice(0, shown).map((article) => (
                <TableRow key={article.code} data-testid="usage-article">
                  <TableCell className="whitespace-normal">
                    <div className="font-mono text-xs">{usage.info[article.code]?.sku || article.code}</div>
                    <div>{usage.info[article.code]?.name}</div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{article.fits ? number.format(article.fits) : ''}</TableCell>
                  <TableCell className="text-right tabular-nums">{article.recentFits ? number.format(article.recentFits) : ''}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{article.recentShare ? number.format(article.recentShare) : ''}</TableCell>
                  <TableCell className="text-muted-foreground text-right tabular-nums">{article.check ? number.format(article.check) : ''}</TableCell>
                  <TableCell className="text-right tabular-nums">{stock(article.code)}</TableCell>
                  <TableCell className="text-muted-foreground text-xs whitespace-normal">{article.cars.map((car) => `${car.make} ${car.model} (${car.jobs})`).join(', ')}</TableCell>
                </TableRow>
              ))}
              {!articles.length && <TableRow><TableCell colSpan={7} className="text-muted-foreground">{tr(['Niets gevonden.', 'Nothing found.'])}</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
      )}

      {(view === 'cars' ? groups.length : articles.length) > shown && (
        <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setShown(shown + PAGE)}>
          {tr(['Toon meer', 'Show More'])} ({number.format((view === 'cars' ? groups.length : articles.length) - shown)})
        </Button>
      )}
    </section>
  );
}
