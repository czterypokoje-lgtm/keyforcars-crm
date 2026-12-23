'use client';

import { useEffect, useMemo, useState } from 'react';
import { ClipboardCopy, Wrench } from 'lucide-react';
import type { ReorderLine, StockArticle } from '@/lib/keyforcarsStock';
import { demandCheck, type DemandCandidate, type DemandCheck, type DemandRow, type DemandStatus, type ProductStyle, type WorkshopDemand } from '@/lib/workshopDemand';
import type { JobKind } from '@/lib/workshopHistory';
import { usePreviewLanguage } from '../PreviewLanguage';
import styles from './keyforcars.module.css';

type Loaded = WorkshopDemand & { today: string; lines: number };
type Text = [nl: string, en: string];

const STATUS: Record<DemandStatus, { label: Text; className: string }> = {
  missing: { label: ['Geen artikel in voorraadlijst', 'No item in the stock list'], className: 'statusOrder' },
  uncounted: { label: ['Wel artikelen, nooit geteld', 'Items exist, never counted'], className: 'statusUncounted' },
  short: { label: ['Minder geteld dan nodig', 'Counted less than needed'], className: 'statusSoon' },
  ok: { label: ['Genoeg geteld', 'Enough counted'], className: 'statusOk' },
};
const STYLE: Record<ProductStyle, Text> = {
  remote: ['met afstandsbediening', 'with remote'], keyless: ['keyless', 'keyless'],
  transponder: ['zonder afstandsbediening', 'without remote'], shell: ['behuizing', 'shell'],
};
const KIND: Partial<Record<JobKind, Text>> = {
  sleutel_ab: ['met ab', 'with remote'], sleutel_zonder_ab: ['zonder ab', 'without remote'], keyless: ['keyless', 'keyless'],
  sleutel: ['soort niet genoemd', 'kind not stated'], behuizing: ['behuizing', 'shell'],
};
const PAGE = 25;

/**
 * The workshop calendar next to the stock count, under the order proposal:
 * which cars the workshop made keys for in the last twelve months, and whether
 * anything that fits them was ever counted. It points at gaps; which of the
 * fitting articles to order stays the buyer's choice (see workshopDemand.ts).
 */
export default function WorkshopDemandPanel({ lines, days, articles, demo }: {
  lines: ReorderLine[]; days: number; articles: Map<string, StockArticle>; demo: boolean;
}) {
  const { english } = usePreviewLanguage();
  const tr = (text: Text) => text[english ? 1 : 0];
  const [demand, setDemand] = useState<Loaded | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [showAll, setShowAll] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (demo) return;
    let live = true;
    fetch('/api/admin/workshop/demand', { cache: 'no-store' })
      .then(async (response) => (response.ok ? await response.json() as Loaded : null))
      .catch(() => null)
      .then((body) => { if (live) { setDemand(body); setState(body ? 'ready' : 'failed'); } });
    return () => { live = false; };
  }, [demo]);

  const byArticle = useMemo(() => new Map(lines.map((line) => [line.article, line])), [lines]);
  const rows = useMemo(() => {
    const stockOf = (article: string) => byArticle.get(article)?.expected ?? null;
    // The server's order stays: the cars the workshop sees most come first, whatever their status.
    return (demand?.rows ?? []).map((row) => ({ row, check: demandCheck(row, stockOf, days) }));
  }, [demand, byArticle, days]);

  if (demo) return null;
  const number = new Intl.NumberFormat(english ? 'en-GB' : 'nl-NL');
  const count = (status: DemandStatus) => rows.filter((entry) => entry.check.status === status).length;
  const jobsOf = (status: DemandStatus) => rows.filter((entry) => entry.check.status === status).reduce((sum, entry) => sum + entry.row.recent, 0);
  const open = rows.filter((entry) => entry.check.status !== 'ok');
  const list = showAll ? rows : open;
  const years = (candidate: DemandCandidate) => (candidate.from && candidate.to ? `${candidate.from}–${candidate.to}`
    : candidate.from ? `${tr(['vanaf', 'from'])} ${candidate.from}` : candidate.to ? `${tr(['t/m', 'up to'])} ${candidate.to}` : '');
  const car = (row: DemandRow) => `${row.make} ${row.model}`;
  const part = (row: DemandRow) => tr(row.part === 'shell' ? ['behuizingen', 'shells'] : ['sleutels', 'keys']);
  const kinds = (row: DemandRow) => Object.entries(row.kinds).map(([kind, total]) => `${tr(KIND[kind as JobKind] ?? [kind, kind])} ${total}`).join(' · ');

  function copyList() {
    const text = [`${tr(['Vraag uit de werkplaatsagenda', 'Demand from the workshop calendar'])} · ${new Date().toLocaleDateString(english ? 'en-GB' : 'nl-NL')}`,
      ...open.map(({ row, check }) => {
        const fitting = [...row.inStock, ...row.catalogue].map((candidate) => candidate.sku);
        const more = row.catalogueCount - row.catalogue.length;
        return `${row.recent}× ${car(row)} (${part(row)}) · ${tr(STATUS[check.status].label)}`
          + (fitting.length ? ` · ${tr(['past', 'fits'])}: ${fitting.join(', ')}${more > 0 ? ` +${more}` : ''}` : '');
      })].join('\n');
    void navigator.clipboard?.writeText(text).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2000); });
  }

  const candidateLine = (candidate: DemandCandidate) => {
    const stock = candidate.articles.map((article) => byArticle.get(article));
    const counted = stock.filter((line) => line && line.expected !== null);
    const expected = counted.reduce((sum, line) => sum + (line?.expected ?? 0), 0);
    const suggest = stock.reduce((sum, line) => sum + (line?.suggest ?? 0), 0);
    const name = articles.get(candidate.articles[0] ?? '')?.name || candidate.name;
    return (
      <li key={candidate.sku}>
        <span><b>{candidate.sku}</b> {name}</span>
        <span className={styles.reorderFacts}>
          <span>{tr(STYLE[candidate.style])}</span>
          {years(candidate) && <span>{years(candidate)}</span>}
          {!candidate.articles.length ? <span>{tr(['niet in voorraadlijst', 'not in the stock list'])}</span>
            : counted.length ? <span>{tr(['Verwacht', 'Expected'])} <b>{number.format(expected)}</b></span>
              : <span>{tr(['nooit geteld', 'never counted'])}</span>}
          {suggest > 0 && <span>{tr(['Bestelvoorstel', 'Order proposal'])} <b>{number.format(suggest)}</b></span>}
        </span>
      </li>
    );
  };

  const facts = (row: DemandRow, check: DemandCheck) => (
    <span className={styles.reorderFacts}>
      <span>{tr(['Klussen 12 mnd', 'Jobs 12 mo'])} <b>{number.format(row.recent)}</b></span>
      {row.planned > 0 && <span>{tr(['Gepland', 'Planned'])} <b>{number.format(row.planned)}</b></span>}
      <span>{tr(['Nodig voor', 'Needed for'])} {days} {tr(['dagen', 'days'])} <b>{number.format(check.need)}</b></span>
      {check.articles > 0 && <span>{tr(['Geteld', 'Counted'])} <b>{check.have === null ? '—' : number.format(check.have)}</b> {tr(['in', 'in'])} {check.counted}/{check.articles} {tr(['artikelen', 'items'])}</span>}
      {row.catalogueCount > 0 && <span>{tr(['Catalogus, niet in lijst', 'Catalogue, not in list'])} <b>{row.catalogueCount}</b></span>}
    </span>
  );

  return (
    <section className={`${styles.panel} ${styles.reorder}`} aria-labelledby="workshop-demand-title" id="werkplaatsvraag" data-testid="workshop-demand">
      <div className={styles.reportToolbar}>
        <div className={styles.sectionHeading}>
          <Wrench size={20} aria-hidden="true" /><h2 id="workshop-demand-title">{tr(['Vraag uit de werkplaatsagenda', 'Demand from the Workshop Calendar'])}</h2>
          <small>{tr(['Laatste 12 maanden, naast de telling', 'Last 12 months, next to the count'])}</small>
        </div>
        <button type="button" className={styles.secondary} disabled={!open.length} onClick={copyList}>
          <ClipboardCopy size={15} aria-hidden="true" /> {copied ? tr(['Gekopieerd', 'Copied']) : tr(['Kopieer lijst', 'Copy List'])}
        </button>
      </div>

      {state === 'loading' && <p className={styles.muted}>{tr(['Werkplaatsagenda lezen…', 'Reading the workshop calendar…'])}</p>}
      {state === 'failed' && <p className={styles.muted} role="status">{tr(['De werkplaatsagenda kan nu niet worden gelezen. Het bestelvoorstel hierboven klopt nog wel.', 'The workshop calendar cannot be read right now. The order proposal above is still correct.'])}</p>}
      {state === 'ready' && demand && !demand.lines && <p className={styles.muted}>{tr(['Er staan nog geen regels uit Google Agenda in de werkplaatsagenda. Laad de export in de agenda ("Google Agenda bijwerken").', 'There are no Google Calendar entries in the workshop calendar yet. Load the export in the calendar ("Update Google Calendar").'])}</p>}

      {state === 'ready' && demand && demand.lines > 0 && <>
        <dl className={styles.reorderStats}>
          <div className={styles.statusOrder}><dt>{tr(STATUS.missing.label)}</dt><dd>{count('missing')}</dd><small>{number.format(jobsOf('missing'))} {tr(['klussen', 'jobs'])}</small></div>
          <div className={styles.statusUncounted}><dt>{tr(STATUS.uncounted.label)}</dt><dd>{count('uncounted')}</dd><small>{number.format(jobsOf('uncounted'))} {tr(['klussen', 'jobs'])}</small></div>
          <div className={styles.statusSoon}><dt>{tr(STATUS.short.label)}</dt><dd>{count('short')}</dd><small>{number.format(jobsOf('short'))} {tr(['klussen', 'jobs'])}</small></div>
          <div><dt>{tr(['Sleutel- en behuizingklussen', 'Key and shell jobs'])}</dt><dd>{number.format(demand.jobs)}</dd><small>{number.format(demand.named)} {tr(['met merk en model', 'with make and model'])}</small></div>
        </dl>
        <p className={styles.muted}>
          {tr([
            'Per automodel: hoeveel sleutels of behuizingen de werkplaats de laatste 12 maanden volgens de agenda maakte, en wat er van de passende artikelen geteld is. De agenda zegt zelden welk bouwjaar of welke sleutel het was; daarom staat de vraag per model en kiest u zelf het artikel. "Nodig" is het tempo van vorig jaar over levertijd plus bestelperiode, één stuk per klus.',
            'Per car model: how many keys or shells the workshop made in the last 12 months according to the calendar, and what was counted of the items that fit. The calendar seldom says which year or which key it was, so demand is per model and you pick the item. "Needed" is last year\'s pace over lead time plus order period, one piece per job.',
          ])}
        </p>

        {list.length ? <ul className={`${styles.reorderList} ${styles.demandList}`}>{list.slice(0, shown).map(({ row, check }) => (
          <li key={`${row.make}/${row.model}/${row.part}`} data-testid="demand-row" data-status={check.status}>
            <div className={styles.reorderBody}>
              <strong>{car(row)} <span className={styles.demandPart}>· {part(row)}</span></strong>
              {row.part === 'key' && <small>{kinds(row)}</small>}
              {facts(row, check)}
              {(row.inStock.length > 0 || row.catalogue.length > 0) && <details className={styles.demandFits}>
                <summary>{tr(['Passende artikelen', 'Items that fit'])} ({row.inStock.length + row.catalogueCount})</summary>
                <ul>
                  {row.inStock.map(candidateLine)}
                  {row.catalogue.map(candidateLine)}
                  {row.catalogueCount > row.catalogue.length && <li className={styles.muted}>+ {row.catalogueCount - row.catalogue.length} {tr(['andere uit de catalogus', 'more from the catalogue'])}</li>}
                </ul>
              </details>}
            </div>
            <div className={styles.reorderAction}>
              <span className={`${styles.reorderStatus} ${styles[STATUS[check.status].className]}`}>{tr(STATUS[check.status].label)}</span>
            </div>
          </li>
        ))}</ul> : <p className={styles.muted}>{tr(['Voor elk model dat de werkplaats zag is genoeg geteld.', 'Enough was counted for every model the workshop saw.'])}</p>}

        <div className={styles.archiveControls}>
          {list.length > shown && <button type="button" className={styles.secondary} onClick={() => setShown(shown + PAGE)}>
            {tr(['Toon meer', 'Show More'])} ({list.length - shown})
          </button>}
          {rows.length > open.length && <button type="button" className={styles.secondary} onClick={() => { setShowAll(!showAll); setShown(PAGE); }}>
            {showAll ? tr(['Alleen aandachtspunten tonen', 'Show Only What Needs Attention']) : tr(['Ook modellen met genoeg geteld tonen', 'Also Show Models With Enough Counted'])}
          </button>}
        </div>
      </>}
    </section>
  );
}
