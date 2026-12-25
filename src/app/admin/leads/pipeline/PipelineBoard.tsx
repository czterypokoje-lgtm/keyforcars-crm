'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { DragDropProvider, useDraggable, useDroppable, type DragEndEvent } from '@dnd-kit/react';
import { CalendarDays, CalendarPlus, ChevronDown, ChevronRight, Clock, Ellipsis, List, UserRound } from 'lucide-react';
import { waitMinutes } from '@/lib/inbox/queue';
import type { Staff } from '@/lib/inbox/queueData';
import { euro, moveTo, parseAmount, STAGES, stageOf, type Stage } from '@/lib/leadPipeline';
import type { PipelineCard } from '@/lib/leadPipelineData';
import { usePreviewLanguage } from '../../PreviewLanguage';
import { patchLead } from '../../gesprekken/_v2/api';
import { ScreenSwitch, TabBar } from '../../gesprekken/_v2/ContactList';
import { Car, ChannelTag, cx, Menu, WaitPill, whenLabel } from '../../gesprekken/_v2/ui';
import styles from '../../gesprekken/_v2/inbox.module.css';

const PAGE = 25;

interface Props {
  initial: PipelineCard[];
  now: number;
  staff: Staff[];
  me: string;
  canPlan: boolean;
  demo?: boolean;
}

export function PipelineBoard({ initial, now, staff, me, canPlan, demo = false }: Props) {
  const { t } = usePreviewLanguage();
  const router = useRouter();
  const [cards, setCards] = useState(initial);
  const [mine, setMine] = useState(false);
  /* How many cards each column shows. A column of hundreds is not read, it is scrolled past, and it made the board slow. */
  const [limits, setLimits] = useState<Partial<Record<Stage, number>>>({});
  const [showLost, setShowLost] = useState(false);
  const [selling, setSelling] = useState<PipelineCard | null>(null);
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);

  /* A reload of the page data (after a move, or router.refresh) replaces what the board holds. */
  const [loaded, setLoaded] = useState(initial);
  if (loaded !== initial) {
    setLoaded(initial);
    setCards(initial);
  }

  useEffect(() => {
    const fit = () => {
      if (!root.current) return;
      const top = root.current.getBoundingClientRect().top + window.scrollY;
      const below = root.current.parentElement ? parseFloat(getComputedStyle(root.current.parentElement).paddingBottom) || 0 : 0;
      setHeight(Math.max(460, window.innerHeight - top - below));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(id);
  }, [toast]);
  const say = (text: string) => setToast((last) => ({ id: (last?.id ?? 0) + 1, text }));

  const columns = STAGES.filter((s) => canPlan || s.id !== 'ingepland');
  const shown = useMemo(() => (mine ? cards.filter((c) => c.ownerId === me) : cards), [cards, mine, me]);
  const open = shown.filter((c) => c.stage !== 'verkocht' && c.stage !== 'verloren');
  const expected = open.reduce((sum, c) => sum + (c.value ?? 0), 0);

  const save = async (card: PipelineCard, status: 'new' | 'qualified' | 'contacted' | 'rejected' | 'sold', salePrice?: number): Promise<boolean> => {
    const stage = stageOf(status, card.hasJob);
    if (!stage) return false;
    const before = cards;
    setCards((all) => all.map((c) => (c.id === card.id ? { ...c, stage, value: salePrice ?? c.value } : c)));
    if (demo) return true;
    const result = await patchLead(card.id, salePrice === undefined ? { status } : { status, sale_price: salePrice });
    if (!result.ok) {
      setCards(before);
      say(result.error);
      return false;
    }
    router.refresh();
    return true;
  };

  const apply = (card: PipelineCard, to: Stage) => {
    const move = moveTo(card.stage, to, card.hasJob, canPlan);
    if (move.kind === 'none') return;
    if (move.kind === 'refuse') return say(t(move.why));
    if (move.kind === 'plan') {
      if (demo) return say(t('In het echte scherm opent hier “Klus inplannen” voor deze lead.'));
      return router.push(`/admin/jobs/nieuw?lead=${encodeURIComponent(card.id)}`);
    }
    if (move.kind === 'sold') {
      setAmount(card.value ? String(card.value).replace('.', ',') : '');
      setError(null);
      setSelling(card);
      return;
    }
    void save(card, move.status).then((ok) => ok && say(`${card.name}: ${t(STAGES.find((s) => s.id === to)!.label)}`));
  };

  const sell = async () => {
    if (!selling) return;
    const price = parseAmount(amount);
    if (price === null) return setError(t('Vul het bedrag in dat de klant betaalt, bijvoorbeeld 289 of 289,50.'));
    const card = selling;
    setSelling(null);
    if (await save(card, 'sold', price)) say(`${card.name}: ${t('verkocht voor')} ${euro(price)}`);
  };

  const onDragEnd = (event: DragEndEvent) => {
    const { source, target } = event.operation;
    if (event.canceled || !source || !target) return;
    const card = cards.find((c) => c.id === String(source.id));
    const to = columns.find((s) => s.id === String(target.id))?.id;
    if (card && to) apply(card, to);
  };

  const ownerName = (id: string | null) => (id ? (id === me ? t('Jij') : staff.find((s) => s.id === id)?.name ?? t('Collega')) : t('Niet toegewezen'));
  const visibleColumns = columns.filter((s) => s.id !== 'verloren' || showLost);
  const lostCount = shown.filter((c) => c.stage === 'verloren').length;

  return (
    <div ref={root} className={cx(styles.tokens, styles.app, styles.boardwrap)} style={height ? { height } : { height: 'calc(100svh - 140px)' }} data-screen="pipe">
      <section className={styles.board} style={{ flex: 1, minHeight: 0 }} aria-label={t('Pipeline')}>
        <header className={styles.bhead}>
          <h1 className={styles.sr}>{t('Pipeline')}</h1>
          <div style={{ width: 230, maxWidth: '100%' }}>
            <ScreenSwitch active="pipeline" />
          </div>
          <span className={styles.sum}>
            {open.length} {t(open.length === 1 ? 'open lead' : 'open leads')} · {euro(expected)} {t('verwacht')}
          </span>
          <div className={styles.bright}>
          <button type="button" className={styles.chip} aria-pressed={mine} onClick={() => setMine(!mine)}>
            <UserRound size={12} />
            {t('Alleen van mij')}
          </button>
          <button type="button" className={styles.chip} aria-pressed={showLost} onClick={() => setShowLost(!showLost)}>
            {showLost ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {t('Verloren')}
            {lostCount > 0 && <span className={styles.n}>{lostCount}</span>}
          </button>
          <Link className={styles.chip} href="/admin/leads/lijst">
            <List size={12} />
            {t('Lijst')}
          </Link>
          </div>
        </header>

        {selling && (
          <div className={styles.nolead} role="group" aria-label={t('Verkocht')}>
            <label htmlFor="pipe-sale">
              <b>{selling.name}</b>: {t('verkocht voor (incl. btw, in euro)')}
            </label>
            <span className={styles.inline}>
              <input id="pipe-sale" inputMode="decimal" autoFocus value={amount} placeholder="289,00" style={{ width: 110 }} onChange={(e) => { setAmount(e.target.value); setError(null); }} onKeyDown={(e) => { if (e.key === 'Enter') void sell(); if (e.key === 'Escape') setSelling(null); }} />
              <button type="button" className={cx(styles.sbtn, styles.pri)} onClick={() => void sell()}>{t('Opslaan')}</button>
              <button type="button" className={styles.sbtn} onClick={() => setSelling(null)}>{t('Annuleer')}</button>
            </span>
            {error ? <span className={styles.err} role="alert">{error}</span> : <span className={styles.hint}>{t('Dit bedrag gaat als conversiewaarde naar Google Ads.')}</span>}
          </div>
        )}

        <DragDropProvider onDragEnd={onDragEnd}>
          <div className={styles.cols} style={{ ['--cols' as string]: visibleColumns.length }}>
            {visibleColumns.map((column) => {
              const inColumn = shown
                .filter((c) => c.stage === column.id)
                .sort((a, b) => (a.waitingSince ? Date.parse(a.waitingSince) : Infinity) - (b.waitingSince ? Date.parse(b.waitingSince) : Infinity) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
              const total = inColumn.reduce((sum, c) => sum + (c.value ?? 0), 0);
              return (
                <Column key={column.id} id={column.id} label={t(column.label)} count={inColumn.length} total={total}>
                  {inColumn.length === 0 ? (
                    <div className={styles.cempty}>{column.id === 'ingepland' ? t('Leads met een geplande klus') : t('Sleep een lead hierheen')}</div>
                  ) : (
                    inColumn.slice(0, limits[column.id] ?? PAGE).map((card) => (
                      <Card key={card.id} card={card} now={now} owner={ownerName(card.ownerId)} columns={columns} canPlan={canPlan} onMove={(to) => apply(card, to)} />
                    ))
                  )}
                  {inColumn.length > (limits[column.id] ?? PAGE) && (
                    <button type="button" className={styles.more} onClick={() => setLimits((all) => ({ ...all, [column.id]: (all[column.id] ?? PAGE) + PAGE }))}>
                      {t('Toon meer')} ({inColumn.length - (limits[column.id] ?? PAGE)})
                    </button>
                  )}
                </Column>
              );
            })}
          </div>
        </DragDropProvider>
        <TabBar active="pipeline" canPlan={canPlan} />
      </section>
      {toast && <div className={styles.toast} role="status" key={toast.id}>{toast.text}</div>}
    </div>
  );
}

function Column({ id, label, count, total, children }: { id: Stage; label: string; count: number; total: number; children: React.ReactNode }) {
  const { ref, isDropTarget } = useDroppable({ id });
  return (
    <div ref={ref} className={styles.colm} data-over={isDropTarget} data-stage={id}>
      <div className={styles.colh}>
        <b>{label}</b>
        <span>
          {count}
          {total > 0 ? ` · ${euro(total)}` : ''}
        </span>
      </div>
      <div className={styles.cards}>{children}</div>
    </div>
  );
}

function Card({ card, now, owner, columns, canPlan, onMove }: { card: PipelineCard; now: number; owner: string; columns: { id: Stage; label: string }[]; canPlan: boolean; onMove: (to: Stage) => void }) {
  const { t } = usePreviewLanguage();
  const { ref, isDragging } = useDraggable({ id: card.id });
  const waited = waitMinutes(card, now);
  const href = card.hasConversation ? `/admin/gesprekken?lead=${encodeURIComponent(card.id)}` : `/admin/leads/lijst?q=${encodeURIComponent(card.phone ?? card.name)}&dagen=all`;
  const due = card.task ? Date.parse(card.task.dueAt) <= now : false;
  /* Into the agenda straight from the lead: the planning form opens with this lead filled in. */
  const plannable = canPlan && !card.hasJob && card.stage !== 'verkocht' && card.stage !== 'verloren';
  return (
    <div ref={ref} className={styles.kcard} data-dragging={isDragging} data-id={card.id}>
      <div className={styles.k1}>
        <Link className={styles.kn} href={href} title={card.hasConversation ? t('Open gesprek') : t('Open lead')} draggable={false}>
          {card.name}
        </Link>
        {waited !== null && <WaitPill minutes={waited} label={t('Wacht op antwoord')} />}
        <Menu
          label={t('Verplaats')}
          trigger={
            <button type="button" className={styles.km} aria-label={`${t('Verplaats')} ${card.name}`}>
              <Ellipsis size={14} />
            </button>
          }
          items={[{ heading: t('Zet op') }, ...columns.map((s) => ({ label: `${s.id === card.stage ? '● ' : ''}${t(s.label)}`, onSelect: () => onMove(s.id), disabled: s.id === card.stage }))]}
        />
      </div>
      {card.car || card.kenteken ? <Car brand={card.brand} label={card.car} plate={card.kenteken} /> : card.service ? <div className={styles.k2}>{card.service}</div> : null}
      {card.task ? (
        <div className={styles.knext} style={due ? undefined : { color: 'var(--ink-2)' }}>
          <Clock size={12} />
          {card.task.description} · {whenLabel(card.task.dueAt, now)}
        </div>
      ) : card.job ? (
        <div className={styles.kjob}>
          <CalendarDays size={12} />
          {[card.job.date ? new Date(`${card.job.date}T12:00:00`).toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' }) : t('Nog geen datum'), card.job.slot].filter(Boolean).join(' · ')}
        </div>
      ) : null}
      <div className={styles.k3}>
        {card.channel && <ChannelTag channel={card.channel} />}
        {owner}
        <b>{card.value ? euro(card.value) : ''}</b>
      </div>
      {plannable && (
        <button type="button" className={styles.kplan} onClick={() => onMove('ingepland')}>
          <CalendarPlus size={13} />
          {t('Inplannen in agenda')}
        </button>
      )}
    </div>
  );
}
