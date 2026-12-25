'use client';

import { useRef } from 'react';
import Link from 'next/link';
import { AlarmClock, Bot, CalendarDays, Check, CheckCheck, Clock, Columns3, Inbox as InboxIcon, MessagesSquare, Search, Server, SlidersHorizontal, User, UserRoundX, Users, type LucideIcon } from 'lucide-react';
import type { Channel, Contact, Kind, View } from '@/lib/inbox/queue';
import { waitMinutes } from '@/lib/inbox/queue';
import { stageLabel, stageOf } from '@/lib/leadPipeline';
import { usePreviewLanguage } from '../../PreviewLanguage';
import type { Staff } from '@/lib/inbox/queueData';
import { Avatar, Car, ChannelTag, CHANNELS, cx, Menu, shortWhen, WaitPill, whenLabel } from './ui';
import styles from './inbox.module.css';

export const VIEWS: { id: View; label: string; Icon: LucideIcon; empty: [string, string] }[] = [
  { id: 'wacht', label: 'Wacht op ons', Icon: InboxIcon, empty: ['Niemand wacht op antwoord', 'Nieuwe berichten en gemiste gesprekken verschijnen hier, de langst wachtende bovenaan.'] },
  { id: 'nakijken', label: 'Assistent nakijken', Icon: Bot, empty: ['Niets na te kijken', 'Gesprekken die de assistent zelf afrondde, per telefoon of chatbot, staan hier tot iemand ze heeft bekeken.'] },
  { id: 'mijn', label: 'Van mij', Icon: User, empty: ['Niets op jouw naam', 'Wijs een gesprek aan jezelf toe om het hier te volgen.'] },
  { id: 'vrij', label: 'Niet toegewezen', Icon: UserRoundX, empty: ['Alles heeft een eigenaar', 'Wachtende gesprekken zonder eigenaar verschijnen hier.'] },
  { id: 'klant', label: 'Wacht op klant', Icon: Clock, empty: ['Geen openstaande antwoorden', 'Gesprekken waarin wij als laatste schreven staan hier.'] },
  { id: 'snooze', label: 'Gesnoozed', Icon: AlarmClock, empty: ['Niets geparkeerd', 'Snooze een gesprek om het op een later moment terug te krijgen.'] },
  { id: 'klaar', label: 'Afgehandeld', Icon: Check, empty: ['Nog niets afgehandeld', 'Afgehandelde gesprekken blijven hier vindbaar.'] },
  { id: 'alles', label: 'Alle gesprekken', Icon: MessagesSquare, empty: ['Nog geen gesprekken', 'Elk gesprek met een klant staat hier, afgehandeld of niet.'] },
  { id: 'systeem', label: 'Systeem', Icon: Server, empty: ['Geen systeemmail', 'Facturen en meldingen van platforms komen hier, buiten de klantenrij.'] },
];

export type KindFilter = 'alle' | Exclude<Kind, 'systeem'>;
const KINDS: { id: KindFilter; label: string }[] = [
  { id: 'alle', label: 'Alles' },
  { id: 'leads', label: 'Leads' },
  { id: 'webshop', label: 'Webshop' },
  { id: 'overig', label: 'Overig' },
];

const FROM: Record<Contact['preview']['from'], string> = { klant: '', wij: 'Wij: ', assistent: 'Assistent: ', gesprek: 'Gesprek: ' };
const REASON: Record<NonNullable<Contact['reason']>, string> = { bericht: 'Wacht op antwoord', gesprek: 'Gesprek niet afgerond', herinnering: 'Herinnering' };

export function ScreenSwitch({ active }: { active: 'gesprekken' | 'pipeline' }) {
  const { t } = usePreviewLanguage();
  return (
    <nav className={styles.scr} aria-label={t('Scherm')}>
      <Link href="/admin/gesprekken" aria-current={active === 'gesprekken' ? 'page' : undefined}>{t('Gesprekken')}</Link>
      <Link href="/admin/leads/pipeline" aria-current={active === 'pipeline' ? 'page' : undefined}>{t('Pipeline')}</Link>
    </nav>
  );
}

/** The thumb bar on a phone: the two screens of this module and the two the office jumps to from them. */
export function TabBar({ active, waiting, canPlan }: { active: 'gesprekken' | 'pipeline'; waiting?: number; canPlan: boolean }) {
  const { t } = usePreviewLanguage();
  return (
    <nav className={styles.tabbar} aria-label={t('Hoofdmenu')}>
      <Link href="/admin/gesprekken" className={active === 'gesprekken' ? styles.on : undefined} aria-current={active === 'gesprekken' ? 'page' : undefined}>
        <MessagesSquare size={20} />
        {t('Gesprekken')}
        {waiting ? <em>{waiting}</em> : null}
      </Link>
      <Link href="/admin/leads/pipeline" className={active === 'pipeline' ? styles.on : undefined} aria-current={active === 'pipeline' ? 'page' : undefined}>
        <Columns3 size={20} />
        {t('Pipeline')}
      </Link>
      <Link href="/admin/leads">
        <Users size={20} />
        {t('Leads')}
      </Link>
      {canPlan ? (
        <Link href="/admin/jobs">
          <CalendarDays size={20} />
          {t('Agenda')}
        </Link>
      ) : (
        <Link href="/admin/klanten">
          <User size={20} />
          {t('Klanten')}
        </Link>
      )}
    </nav>
  );
}

export interface ChannelTotal {
  id: Channel;
  /** Customers with a conversation on this channel. */
  total: number;
  /** Of those, how many wait on us or wait to be looked at. */
  open: number;
}

interface RailProps {
  view: View;
  counts: Record<View, number>;
  onView: (v: View) => void;
  channels: ChannelTotal[];
  /** The channel "Alle gesprekken" is narrowed to, if any. */
  channel: Channel | 'alle';
  onChannel: (c: Channel) => void;
}

export function Rail({ view, counts, onView, channels, channel, onChannel }: RailProps) {
  const { t } = usePreviewLanguage();
  const main = VIEWS.filter((v) => v.id !== 'systeem');
  const system = VIEWS.find((v) => v.id === 'systeem')!;
  return (
    <nav className={styles.rail} aria-label={t('Weergaven')}>
      <ScreenSwitch active="gesprekken" />
      {main.map((v) => (
        <button key={v.id} type="button" className={styles.nav} aria-current={view === v.id && (v.id !== 'alles' || channel === 'alle') ? 'true' : undefined} onClick={() => onView(v.id)}>
          <v.Icon size={16} />
          {t(v.label)}
          {counts[v.id] > 0 && <span className={cx(styles.n, v.id === 'wacht' && styles.hot)}>{counts[v.id]}</span>}
        </button>
      ))}
      {/* Every channel the office is reached on, with everything said on it: nothing lives only in "handled". */}
      {channels.length > 0 && <div className={styles.railh}>{t('Kanalen')}</div>}
      {channels.map((ch) => {
        const info = CHANNELS[ch.id];
        return (
          <button key={ch.id} type="button" className={styles.nav} aria-current={view === 'alles' && channel === ch.id ? 'true' : undefined} onClick={() => onChannel(ch.id)} title={`${ch.total} ${t('gesprekken')}, ${ch.open} ${t('open')}`}>
            <info.Icon size={16} />
            {info.label}
            <span className={styles.n}>
              {ch.open > 0 && <b className={styles.nopen}>{ch.open}</b>}
              {ch.total}
            </span>
          </button>
        );
      })}
      <button type="button" className={styles.nav} aria-current={view === system.id ? 'true' : undefined} onClick={() => onView(system.id)} style={{ marginTop: 'auto' }}>
        <system.Icon size={16} />
        {t(system.label)}
        {counts[system.id] > 0 && <span className={styles.n}>{counts[system.id]}</span>}
      </button>
    </nav>
  );
}

interface ListProps {
  view: View;
  counts: Record<View, number>;
  contacts: Contact[];
  selectedKey: string | null;
  now: number;
  me: string;
  staff: Staff[];
  query: string;
  kind: KindFilter;
  channel: Channel | 'alle';
  /** Channels that occur in this view, with how many customers each. */
  channelCounts: [Channel, number][];
  canPlan: boolean;
  onView: (v: View) => void;
  onQuery: (q: string) => void;
  onKind: (k: KindFilter) => void;
  onChannel: (c: Channel | 'alle') => void;
  onSelect: (key: string) => void;
  onSwipe: (c: Contact, direction: 'done' | 'snooze') => void;
}

export function ContactList(props: ListProps) {
  const { t } = usePreviewLanguage();
  const { view, counts, contacts, selectedKey, now, me, staff } = props;
  const current = VIEWS.find((v) => v.id === view)!;
  const ownerName = (id: string) => (id === me ? t('Jij') : staff.find((s) => s.id === id)?.name ?? t('Collega'));

  return (
    <section className={styles.list} aria-label={t(current.label)}>
      <div className={styles.scrn}>
        <ScreenSwitch active="gesprekken" />
      </div>
      <header className={styles.lhead}>
        <h2>{t(current.label)}</h2>
        <span className={styles.sort}>{view === 'wacht' || view === 'vrij' || view === 'mijn' ? t('Langst wachtend eerst') : view === 'snooze' ? t('Eerst terug bovenaan') : t('Nieuwste eerst')}</span>
        <Menu
          label={t('Weergave')}
          trigger={
            <button type="button" className={styles.iconbtn} aria-label={t('Weergave kiezen')}>
              <SlidersHorizontal size={17} />
            </button>
          }
          items={VIEWS.map((v) => ({ label: `${view === v.id ? '● ' : ''}${t(v.label)}`, hint: counts[v.id] ? String(counts[v.id]) : undefined, onSelect: () => props.onView(v.id) }))}
        />
      </header>
      <div className={styles.vchips}>
        {VIEWS.filter((v) => v.id !== 'systeem').map((v) => (
          <button key={v.id} type="button" className={styles.chip} aria-pressed={view === v.id} onClick={() => props.onView(v.id)}>
            {t(v.label)}
            {counts[v.id] > 0 && <span className={styles.n}>{counts[v.id]}</span>}
          </button>
        ))}
      </div>
      <label className={styles.search}>
        <Search size={15} />
        <span className={styles.sr}>{t('Zoek in deze weergave')}</span>
        <input type="search" value={props.query} placeholder={t('Zoek op naam, nummer of kenteken')} onChange={(e) => props.onQuery(e.target.value)} />
      </label>
      <div className={styles.fchips} role="group" aria-label={t('Kanaal')}>
        <button type="button" className={styles.chip} aria-pressed={props.channel === 'alle'} onClick={() => props.onChannel('alle')}>
          {t('Alle kanalen')}
        </button>
        {props.channelCounts.map(([id, n]) => {
          const ch = CHANNELS[id];
          return (
            <button key={id} type="button" className={styles.chip} aria-pressed={props.channel === id} onClick={() => props.onChannel(props.channel === id ? 'alle' : id)}>
              <ch.Icon size={12} />
              {ch.label}
              <span className={styles.n}>{n}</span>
            </button>
          );
        })}
        {view !== 'systeem' && (
          <Menu
            label={t('Soort gesprek')}
            trigger={
              <button type="button" className={styles.chip} aria-pressed={props.kind !== 'alle'}>
                {t('Soort')}: {t(KINDS.find((k) => k.id === props.kind)!.label)}
              </button>
            }
            items={KINDS.map((k) => ({ label: `${props.kind === k.id ? '● ' : ''}${t(k.label)}`, onSelect: () => props.onKind(k.id) }))}
          />
        )}
      </div>
      <div className={styles.rows}>
        {contacts.length === 0 ? (
          <div className={styles.empty}>
            <b>{props.query ? t('Niets gevonden') : t(current.empty[0])}</b>
            {props.query ? t('Geen gesprek in deze weergave past bij de zoekopdracht.') : t(current.empty[1])}
          </div>
        ) : (
          contacts.map((c) => (
            <Row key={c.key} contact={c} selected={c.key === selectedKey} now={now} owner={c.assignedTo ? ownerName(c.assignedTo) : null} onSelect={props.onSelect} onSwipe={props.onSwipe} />
          ))
        )}
      </div>
      <footer className={styles.keys} aria-hidden="true">
        <span><kbd>J</kbd> <kbd>K</kbd> {t('volgende / vorige')}</span>
        <span><kbd>E</kbd> {t('afhandelen')}</span>
        <span><kbd>R</kbd> {t('antwoorden')}</span>
        <span><kbd>N</kbd> {t('notitie')}</span>
      </footer>
      <TabBar active="gesprekken" waiting={counts.wacht} canPlan={props.canPlan} />
    </section>
  );
}

const SWIPE_AT = 84;

function Row({ contact: c, selected, now, owner, onSelect, onSwipe }: { contact: Contact; selected: boolean; now: number; owner: string | null; onSelect: (key: string) => void; onSwipe: ListProps['onSwipe'] }) {
  const { t } = usePreviewLanguage();
  const wrap = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; dx: number; active: boolean } | null>(null);
  const swiped = useRef(false);
  const waited = waitMinutes(c, now);
  const stage = c.lead ? stageOf(c.lead.status, Boolean(c.job)) : null;
  const open = c.bucket !== 'klaar' || c.review;

  /* Swipe on touch only: left handles the conversation, right parks it until tomorrow. A mouse keeps its text selection and hover. */
  const move = (dx: number) => {
    const row = wrap.current?.querySelector<HTMLElement>(`.${styles.row}`);
    if (!row || !wrap.current) return;
    row.style.transform = dx ? `translateX(${dx}px)` : '';
    wrap.current.dataset.sw = dx < -12 ? 'l' : dx > 12 ? 'r' : '';
  };

  return (
    <div className={styles.rw} ref={wrap}>
      {open && (
        <div className={styles.swbg} aria-hidden="true">
          <span className={styles.l}>{t('Morgen 09:00')}</span>
          <span className={styles.r}>{t('Afhandelen')}</span>
        </div>
      )}
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        data-key={c.key}
        className={cx(styles.row, c.unread > 0 && styles.unread)}
        onClick={() => {
          if (swiped.current) {
            swiped.current = false;
            return;
          }
          onSelect(c.key);
        }}
        onPointerDown={(e) => {
          if (e.pointerType !== 'touch' || !open) return;
          drag.current = { x: e.clientX, y: e.clientY, dx: 0, active: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          if (!d.active) {
            if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
              drag.current = null;
              return;
            }
            if (Math.abs(dx) < 10) return;
            d.active = true;
            e.currentTarget.classList.add(styles.drag);
          }
          d.dx = Math.max(-140, Math.min(140, dx));
          move(d.dx);
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          e.currentTarget.classList.remove(styles.drag);
          if (!d?.active) return;
          /* Swallow the click a mouse-like pointer sends after the drag; a touch sends none, so the flag must not outlive this moment. */
          swiped.current = true;
          window.setTimeout(() => { swiped.current = false; }, 0);
          move(0);
          if (d.dx <= -SWIPE_AT) onSwipe(c, 'done');
          else if (d.dx >= SWIPE_AT) onSwipe(c, 'snooze');
        }}
        onPointerCancel={(e) => {
          drag.current = null;
          e.currentTarget.classList.remove(styles.drag);
          move(0);
        }}
      >
        <Avatar name={c.name} channel={c.lastChannel} />
        <span className={styles.rb}>
          <span className={styles.r1}>
            <span className={styles.nm}>{c.name}</span>
            {waited !== null ? <WaitPill minutes={waited} label={t(REASON[c.reason ?? 'bericht'])} /> : <span className={styles.when}>{shortWhen(c.lastAt, now)}</span>}
          </span>
          <span className={styles.r2}>
            <span className={styles.pv}>
              {FROM[c.preview.from] && <span className={styles.who}>{t(FROM[c.preview.from])}</span>}
              {c.preview.text || t('Geen tekst')}
            </span>
            {c.unread > 0 && (
              <i className={styles.dot}>
                {c.unread}
                <span className={styles.sr}> {t('ongelezen')}</span>
              </i>
            )}
          </span>
          <span className={styles.r3}>
            <ChannelTag channel={c.lastChannel} />
            {c.channels.length > 1 && <span className={styles.tag} title={c.channels.map((ch) => CHANNELS[ch].label).join(', ')}>+{c.channels.length - 1}</span>}
            {c.lead?.car ? <Car brand={c.lead.brand} label={c.lead.car} /> : <span className={styles.meta}>{c.lead?.service ?? ''}</span>}
            {c.reason === 'herinnering' && <span className={cx(styles.tag, styles.crit)}><AlarmClock size={11} /> {t('Herinnering')}</span>}
            {c.hasDraft && <span className={cx(styles.tag, styles.ai)} title={t('Concept van de assistent klaar')}><Bot size={11} />{c.lead?.car ? <span className={styles.sr}>{t('Concept')}</span> : ` ${t('Concept')}`}</span>}
            {c.snoozedUntil && <span className={styles.tag}>{t('tot')} {whenLabel(c.snoozedUntil, now)}</span>}
            {c.review && <span className={cx(styles.tag, styles.ai)}>{t('Nakijken')}</span>}
            {c.expired && <span className={cx(styles.tag, styles.crit)}>{t('Niet beantwoord')}</span>}
            {c.job ? <span className={cx(styles.tag, styles.ok)}><CheckCheck size={11} /> {t('Klus')}</span> : stage && stage !== 'nieuw' && !c.lead?.car ? <span className={styles.tag}>{t(stageLabel(stage))}</span> : null}
            {owner && <span className={styles.own}>{owner}</span>}
          </span>
        </span>
      </button>
    </div>
  );
}
