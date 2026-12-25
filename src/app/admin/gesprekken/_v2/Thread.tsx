'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { AlarmClock, ArrowLeft, Bot, Check, CheckCheck, CircleAlert, PanelRight, PhoneCall, RotateCcw, StickyNote, UserRound } from 'lucide-react';
import type { Contact } from '@/lib/inbox/queue';
import { callChannel, snoozeUntil } from '@/lib/inbox/queue';
import type { Staff, TimelineItem } from '@/lib/inbox/queueData';
import { usePreviewLanguage } from '../../PreviewLanguage';
import { Composer, type AiMode, type Draft } from './Composer';
import { Car, ChannelTag, CHANNELS, clock, cx, dayLabel, duration, Menu, whenLabel } from './ui';
import type { Channel } from '@/lib/inbox/queue';
import styles from './inbox.module.css';

const STATUS: Record<string, string> = { sent: 'Verzonden', delivered: 'Afgeleverd', read: 'Gelezen', failed: 'Niet verzonden' };
const OUTCOME: Record<string, string> = { success: 'Gelukt', failure: 'Niet gelukt', unknown: 'Uitkomst onbekend' };

export interface ThreadActions {
  onBack: () => void;
  onDone: (c: Contact) => void;
  onReopen: (c: Contact) => void;
  onSnooze: (c: Contact, until: string) => void;
  onUnsnooze: (c: Contact) => void;
  onAssign: (c: Contact, userId: string | null) => void;
  onTogglePanel: () => void;
  onSend: (c: Contact, threadId: string, text: string) => Promise<string | null>;
  onNote: (c: Contact, text: string) => Promise<string | null>;
  onDraft: (c: Contact, threadId: string) => Promise<Draft | string>;
  onAiMode: (c: Contact, threadId: string, mode: AiMode) => void;
}

interface Props extends ThreadActions {
  contact: Contact;
  items: TimelineItem[] | null;
  failed: string | null;
  now: number;
  me: string;
  staff: Staff[];
  composerMode: 'reply' | 'note';
  onComposerMode: (m: 'reply' | 'note') => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}

export function snoozeItems(t: (s: string) => string, now: number, pick: (until: string) => void) {
  return [
    { label: t('Over 1 uur'), hint: whenLabel(snoozeUntil('1u', now), now), onSelect: () => pick(snoozeUntil('1u', now)) },
    { label: t('Later vandaag'), hint: whenLabel(snoozeUntil('vanmiddag', now), now), onSelect: () => pick(snoozeUntil('vanmiddag', now)) },
    { label: t('Morgenochtend'), hint: whenLabel(snoozeUntil('morgen', now), now), onSelect: () => pick(snoozeUntil('morgen', now)) },
    { label: t('Volgende week'), hint: whenLabel(snoozeUntil('week', now), now), onSelect: () => pick(snoozeUntil('week', now)) },
  ];
}

export function Thread(props: Props) {
  const { t } = usePreviewLanguage();
  const { contact: c, items, now, me, staff } = props;
  const end = useRef<HTMLDivElement>(null);
  const count = items?.length ?? 0;

  /* A conversation is read from its last line: land there, and stay there when a message arrives. */
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [c.key, count]);

  const owner = c.assignedTo ? (c.assignedTo === me ? t('Jij') : staff.find((s) => s.id === c.assignedTo)?.name ?? t('Collega')) : null;
  const sub = [c.phone, c.email].filter(Boolean).join(' · ');
  const draftReasons: Record<string, string> = {};
  for (const item of items ?? []) if (item.type === 'message' && item.status === 'draft' && item.reason) draftReasons[item.threadId] = item.reason;

  return (
    <section className={styles.thread} aria-label={`${t('Gesprek met')} ${c.name}`}>
      <header className={styles.thead}>
        <button type="button" className={cx(styles.iconbtn, styles.back)} aria-label={t('Terug naar de lijst')} onClick={props.onBack}>
          <ArrowLeft size={18} />
        </button>
        <button type="button" className={styles.whob} onClick={props.onTogglePanel} title={t('Klantgegevens')}>
          <b>{c.name}</b>
          <span className={styles.subl}>
            {c.lead?.car && <Car brand={c.lead.brand} label={c.lead.car} plate={c.lead.kenteken} />}
            <ChannelTag channel={c.lastChannel} />
            {c.channels.length > 1 && <span className={styles.tag} title={c.channels.map((ch) => CHANNELS[ch].label).join(', ')}>+{c.channels.length - 1}</span>}
            <i>{sub}</i>
          </span>
        </button>
        <Menu
          label={t('Toewijzen')}
          trigger={
            <button type="button" className={cx(styles.tbtn, styles.hidep)} aria-label={`${t('Toewijzen')}: ${owner ?? t('niemand')}`}>
              <UserRound size={15} />
              <span className={styles.lbl}>{owner ?? t('Toewijzen')}</span>
            </button>
          }
          items={[
            { label: t('Aan mij'), onSelect: () => props.onAssign(c, me), disabled: c.assignedTo === me },
            ...staff.filter((s) => s.id !== me).map((s) => ({ label: s.name, hint: s.email, onSelect: () => props.onAssign(c, s.id), disabled: c.assignedTo === s.id })),
            'sep' as const,
            { label: t('Niemand'), onSelect: () => props.onAssign(c, null), disabled: !c.assignedTo },
          ]}
        />
        {(c.bucket !== 'klaar' || c.review) && (
          <Menu
            label={t('Snooze')}
            trigger={
              <button type="button" className={styles.tbtn} aria-label={t('Snooze')}>
                <AlarmClock size={15} />
                <span className={styles.lbl}>{t('Snooze')}</span>
              </button>
            }
            items={[...snoozeItems(t, now, (until) => props.onSnooze(c, until)), ...(c.snoozedUntil ? ['sep' as const, { label: t('Snooze opheffen'), onSelect: () => props.onUnsnooze(c) }] : [])]}
          />
        )}
        {c.bucket === 'klaar' && !c.review ? (
          <button type="button" className={styles.tbtn} aria-label={t('Heropenen')} title={t('Heropenen')} onClick={() => props.onReopen(c)}>
            <RotateCcw size={15} />
            <span className={styles.lbl}>{t('Heropenen')}</span>
          </button>
        ) : (
          <button type="button" className={cx(styles.tbtn, styles.pri)} aria-label={t('Afhandelen')} title={`${t('Afhandelen')} (E)`} onClick={() => props.onDone(c)}>
            <Check size={15} />
            <span className={styles.lbl}>{t('Afhandelen')}</span>
          </button>
        )}
        <button type="button" className={styles.iconbtn} aria-label={t('Klantgegevens tonen of verbergen')} onClick={props.onTogglePanel}>
          <PanelRight size={18} />
        </button>
      </header>

      {c.snoozedUntil && (
        <div className={cx(styles.banner, styles.warn)}>
          <AlarmClock size={15} />
          {t('Geparkeerd tot')} {whenLabel(c.snoozedUntil, now)}. {t('Schrijft de klant eerder, dan komt het gesprek direct terug.')}
          <button type="button" onClick={() => props.onUnsnooze(c)}>{t('Nu oppakken')}</button>
        </div>
      )}
      {c.reason === 'herinnering' && (
        <div className={cx(styles.banner, styles.warn)}>
          <AlarmClock size={15} />
          {t('Herinnering: de klant heeft niet meer gereageerd. Volg op of handel af.')}
        </div>
      )}
      {c.review && (
        <div className={cx(styles.banner, styles.ai)}>
          <Bot size={15} />
          {t('De assistent heeft dit gesprek zelf afgerond. Kijk het na en handel het af, of pak het op als er nog iets moet gebeuren.')}
        </div>
      )}
      {c.expired && (
        <div className={cx(styles.banner, styles.warn)}>
          <CircleAlert size={15} />
          {t('Dit bericht is langer dan twee weken niet beantwoord en staat daarom niet meer in de wachtrij.')}
        </div>
      )}

      <div className={styles.tl} aria-live="polite">
        {items === null ? (
          <div className={styles.loading}>{props.failed ?? t('Gesprek laden…')}</div>
        ) : items.length === 0 ? (
          <div className={styles.loading}>{t('Nog niets gezegd in dit gesprek.')}</div>
        ) : (
          items
            .filter((item) => !(item.type === 'message' && item.status === 'draft'))
            .map((item, i, list) => {
              const newDay = i === 0 || dayLabel(list[i - 1].at, now) !== dayLabel(item.at, now);
              return (
                <Fragment key={`${item.type}-${item.id}`}>
                  {newDay && <div className={styles.day}>{t(dayLabel(item.at, now))}</div>}
                  <Item item={item} firstOfThread={item.type === 'message' && list.findIndex((x) => x.type === 'message' && x.threadId === item.threadId) === i} contact={c} />
                </Fragment>
              );
            })
        )}
        <div ref={end} />
      </div>

      <Composer
        key={c.key}
        contact={c}
        now={now}
        draftReasons={draftReasons}
        mode={props.composerMode}
        onMode={props.onComposerMode}
        inputRef={props.inputRef}
        onSend={(threadId, text) => props.onSend(c, threadId, text)}
        onNote={(text) => props.onNote(c, text)}
        onDraft={(threadId) => props.onDraft(c, threadId)}
        onAiMode={(threadId, mode) => props.onAiMode(c, threadId, mode)}
      />
    </section>
  );
}

function Item({ item, firstOfThread, contact }: { item: TimelineItem; firstOfThread: boolean; contact: Contact }) {
  const { t } = usePreviewLanguage();
  const [open, setOpen] = useState(false);

  if (item.type === 'note') {
    return (
      <div className={styles.note}>
        <small><StickyNote size={12} /> {t('Interne notitie')} · {item.author?.split('@')[0] ?? t('kantoor')} · {clock(item.at)}</small>
        {item.body}
      </div>
    );
  }

  if (item.type === 'call') {
    const channel: Channel = callChannel(item.channel);
    const ch = CHANNELS[channel];
    const title = channel === 'phone' ? t('Telefoongesprek met de assistent') : ch.label;
    return (
      <div className={styles.card}>
        <div className={styles.ch1}>
          {channel === 'phone' ? <PhoneCall size={15} /> : <ch.Icon size={15} />}
          {title}
          {item.outcome && <span className={cx(styles.tag, item.outcome === 'success' ? styles.ok : item.outcome === 'failure' ? styles.crit : undefined)}>{t(OUTCOME[item.outcome] ?? item.outcome)}</span>}
          <span className={styles.t}>{[duration(item.durationSecs), clock(item.at)].filter(Boolean).join(' · ')}</span>
        </div>
        {item.summary && <p>{item.summary}</p>}
        {item.turns.length > 0 && (
          <button type="button" className={styles.link} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t('Transcript verbergen') : `${t('Transcript tonen')} (${item.turns.length})`}
          </button>
        )}
        {open && (
          <div className={styles.calltr}>
            {item.turns.map((turn, i) => (
              <p key={i}>
                <span>{turn.role === 'agent' ? t('Assistent') : t('Klant')}</span>
                {turn.message}
              </p>
            ))}
          </div>
        )}
      </div>
    );
  }

  const out = item.direction === 'out';
  const byAi = out && item.author === 'ai';
  const ch = CHANNELS[item.channel];
  const subject = firstOfThread && item.channel !== 'whatsapp' ? contact.threads.find((x) => x.id === item.threadId)?.subject : null;
  return (
    <div className={cx(styles.msg, out ? styles.out : styles.in, byAi && styles.byai, item.channel !== 'whatsapp' && styles.mail)}>
      <div className={styles.bub}>
        {subject && <span className={styles.subj}>{subject}</span>}
        {item.body}
      </div>
      <div className={styles.mf}>
        <ch.Icon size={11} aria-hidden="true" />
        {ch.label} ·
        {byAi && <><Bot size={11} /> {t('Assistent')} ·</>}
        {out && !byAi && item.author !== 'customer' && <>{item.author.split('@')[0]} ·</>}
        {clock(item.at)}
        {out && item.status === 'read' && <CheckCheck size={12} className={styles.read} aria-label={t('Gelezen')} />}
        {out && item.status === 'delivered' && <CheckCheck size={12} aria-label={t('Afgeleverd')} />}
        {out && item.status === 'sent' && <Check size={12} aria-label={t('Verzonden')} />}
        {out && item.status === 'failed' && <span className={styles.fail}>{t(STATUS.failed)}{item.error ? `: ${item.error}` : ''}</span>}
      </div>
    </div>
  );
}
