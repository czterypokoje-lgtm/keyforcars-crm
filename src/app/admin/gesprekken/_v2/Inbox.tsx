'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Channel, Contact, View } from '@/lib/inbox/queue';
import { inView, snoozeUntil, sortView } from '@/lib/inbox/queue';
import type { QueuePayload, Staff, TimelineItem } from '@/lib/inbox/queueData';
import { usePreviewLanguage } from '../../PreviewLanguage';
import { contactAction, getJson, patchLead, threadAction } from './api';
import type { AiMode, Draft } from './Composer';
import { ContactList, Rail, VIEWS, type ChannelTotal, type KindFilter } from './ContactList';
import { ContextPanel } from './ContextPanel';
import { Thread } from './Thread';
import { cx, whenLabel } from './ui';
import styles from './inbox.module.css';

const POLL_MS = 20_000;
const TICK_MS = 30_000;
/** MAX_IDS of /api/admin/inbox/timeline. */
const TIMELINE_IDS = 40;
/** Where a customer is looked for first when the screen opens on one (a link from the pipeline). */
const FIND_ORDER: View[] = ['wacht', 'klant', 'snooze', 'klaar', 'systeem'];

interface Props {
  initial: QueuePayload;
  staff: Staff[];
  me: { id: string; email: string | null };
  /** Whether this install plans jobs (Autosleutel24 does, KeyForCars does not). */
  canPlan: boolean;
  /** Example data, nothing saved: `next dev` with CRM_PREVIEW=1 and no database. */
  demo?: Record<string, TimelineItem[]>;
  /** Open on the customer of this lead (?lead=). */
  openLead?: string | null;
}

export function Inbox({ initial, staff, me, canPlan, demo, openLead }: Props) {
  const { t } = usePreviewLanguage();
  const isDemo = Boolean(demo);
  const [contacts, setContacts] = useState(initial.contacts);
  /* The server's clock, carried forward: wait times and snoozes must not depend on this computer's clock being right. */
  const [now, setNow] = useState(initial.now);
  const skew = useRef(0);
  const [view, setView] = useState<View>(() => {
    const target = openLead ? initial.contacts.find((c) => c.lead?.id === openLead) : null;
    return (target && FIND_ORDER.find((v) => inView(target, v, me.id))) || 'wacht';
  });
  const [selected, setSelected] = useState<string | null>(() => (openLead ? initial.contacts.find((c) => c.lead?.id === openLead)?.key ?? null : null));
  const [pane, setPane] = useState<'list' | 'thread'>(() => (openLead && selected ? 'thread' : 'list'));
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<KindFilter>('alle');
  const [channel, setChannel] = useState<Channel | 'alle'>('alle');
  const [panelWide, setPanelWide] = useState(true);
  const [panelOpen, setPanelOpen] = useState(false);
  const [composerMode, setComposerMode] = useState<'reply' | 'note'>('reply');
  const [timelines, setTimelines] = useState<Record<string, TimelineItem[]>>(demo ?? {});
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ id: number; text: string; undo?: () => void } | null>(null);
  const [offline, setOffline] = useState(false);
  const [height, setHeight] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const writes = useRef(0);
  const seq = useRef(0);

  /* Fill the window below whatever shell this install has: the list and the thread scroll, the page does not. */
  useEffect(() => {
    const fit = () => {
      if (!root.current) return;
      const top = root.current.getBoundingClientRect().top + window.scrollY;
      /* Down to the bottom of the window, less whatever padding the shell keeps under its content. */
      const below = root.current.parentElement ? parseFloat(getComputedStyle(root.current.parentElement).paddingBottom) || 0 : 0;
      setHeight(Math.max(460, window.innerHeight - top - below));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  useEffect(() => {
    skew.current = initial.now - Date.now();
    const id = window.setInterval(() => setNow(Date.now() + skew.current), TICK_MS);
    return () => window.clearInterval(id);
  }, [initial.now]);

  const refresh = useCallback(async () => {
    if (isDemo) return;
    const mine = ++seq.current;
    const result = await getJson<QueuePayload>('/api/admin/inbox/queue');
    /* A newer read started, or a write is on its way: this answer may already be stale. */
    if (mine !== seq.current || writes.current > 0) return;
    if (!result.ok) return setOffline(true);
    setOffline(false);
    skew.current = result.data.now - Date.now();
    setNow(result.data.now);
    setContacts(result.data.contacts);
  }, [isDemo]);

  /* No websocket: the queue is re-read while the tab is in view, and at once when it comes back. */
  useEffect(() => {
    if (isDemo) return;
    const tick = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const id = window.setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
    };
  }, [isDemo, refresh]);

  const counts = useMemo(() => {
    const result = {} as Record<View, number>;
    for (const v of VIEWS) result[v.id] = contacts.filter((c) => inView(c, v.id, me.id)).length;
    return result;
  }, [contacts, me.id]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = contacts.filter(
      (c) =>
        inView(c, view, me.id) &&
        (kind === 'alle' || view === 'systeem' || c.kind === kind) &&
        (channel === 'alle' || c.channels.includes(channel)) &&
        (!q || [c.name, c.phone, c.email, c.lead?.car, c.lead?.kenteken, c.lead?.service, c.preview.text].some((v) => v?.toLowerCase().includes(q)))
    );
    return sortView(list, view);
  }, [contacts, view, kind, channel, query, me.id]);

  /* The menu's channel list: every channel with customers on it, and how many of those still need someone. */
  const channelTotals = useMemo(() => {
    const tally = new Map<Channel, ChannelTotal>();
    for (const c of contacts) {
      if (c.kind === 'systeem') continue;
      for (const ch of c.channels) {
        const row = tally.get(ch) ?? { id: ch, total: 0, open: 0 };
        row.total += 1;
        if (c.bucket === 'wacht' || c.review) row.open += 1;
        tally.set(ch, row);
      }
    }
    return [...tally.values()].sort((a, b) => b.total - a.total);
  }, [contacts]);

  /* The channel chips: which channels occur in this view, most used first. */
  const channelCounts = useMemo(() => {
    const tally = new Map<Channel, number>();
    for (const c of contacts) if (inView(c, view, me.id)) for (const ch of c.channels) tally.set(ch, (tally.get(ch) ?? 0) + 1);
    return [...tally.entries()].sort((a, b) => b[1] - a[1]);
  }, [contacts, view, me.id]);

  /* The open conversation stays open when it leaves the list (answered, snoozed): the work is not done mid-sentence. */
  const active = contacts.find((c) => c.key === selected) ?? null;
  const activeKey = active?.key ?? null;
  const stamp = active ? `${active.lastAt}|${active.threads.length}|${active.callIds.length}` : '';

  useEffect(() => {
    if (!active || isDemo) return;
    let alive = true;
    const params = new URLSearchParams();
    /* Both lists are newest first; the route takes at most 40 of each, and a timeline older than that is history. */
    if (active.threads.length) params.set('threads', active.threads.slice(0, TIMELINE_IDS).map((x) => x.id).join(','));
    if (active.callIds.length) params.set('calls', active.callIds.slice(0, TIMELINE_IDS).join(','));
    for (const k of active.keys) params.append('key', k);
    if (active.lead) params.set('lead', active.lead.id);
    void getJson<{ items: TimelineItem[] }>(`/api/admin/inbox/timeline?${params}`).then((result) => {
      if (!alive) return;
      if (!result.ok) return setTimelineError(result.error);
      setTimelineError(null);
      setTimelines((all) => ({ ...all, [active.key]: result.data.items }));
    });
    return () => {
      alive = false;
    };
    // `stamp` changes when something was said; the contact object itself is new on every poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, stamp, isDemo]);

  const patch = useCallback((key: string, change: (c: Contact) => Contact) => setContacts((all) => all.map((c) => (c.key === key ? change(c) : c))), []);
  const say = useCallback((text: string, undo?: () => void) => setToast({ id: Date.now(), text, undo }), []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), toast.undo ? 7000 : 4000);
    return () => window.clearTimeout(id);
  }, [toast]);

  /** Show the change at once, send it, then re-read. A refusal puts the server's truth back and says why. */
  const write = useCallback(
    async (optimistic: (() => void) | null, request: () => Promise<{ ok: true } | { ok: false; error: string }>): Promise<string | null> => {
      optimistic?.();
      if (isDemo) return null;
      writes.current += 1;
      const result = await request();
      writes.current -= 1;
      void refresh();
      return result.ok ? null : result.error;
    },
    [isDemo, refresh]
  );
  const writeOrSay = useCallback(
    async (optimistic: (() => void) | null, request: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
      const failed = await write(optimistic, request);
      if (failed) say(failed);
      return !failed;
    },
    [write, say]
  );

  const select = useCallback(
    /* `byHand` is a click or a key: only then is the conversation marked read. One the screen opened by itself was not necessarily seen. */
    (key: string, byHand = true) => {
      setSelected(key);
      setPane('thread');
      setPanelOpen(false);
      setComposerMode('reply');
      setTimelineError(null);
      const c = contacts.find((x) => x.key === key);
      const unread = c?.threads.filter((x) => x.unread > 0) ?? [];
      if (!c || !unread.length || !byHand) return;
      patch(key, (x) => ({ ...x, unread: 0, threads: x.threads.map((th) => ({ ...th, unread: 0 })) }));
      if (!isDemo) for (const th of unread) void threadAction(th.id, 'read');
    },
    [contacts, patch, isDemo]
  );

  /* On a wide screen something is always open; a phone starts on the list. */
  useEffect(() => {
    if (selected || !visible.length || !root.current || root.current.clientWidth <= 720) return;
    select(visible[0].key, false);
  }, [selected, visible, select]);

  /** After handling one, the next in the list: the queue is worked top to bottom. */
  const advance = useCallback(
    (key: string) => {
      const i = visible.findIndex((c) => c.key === key);
      const next = i === -1 ? null : visible[i + 1] ?? visible[i - 1] ?? null;
      if (root.current && root.current.clientWidth <= 720) {
        setPane('list');
        setSelected(null);
      } else if (next) select(next.key, false);
    },
    [visible, select]
  );

  const reopen = useCallback(
    (c: Contact) => {
      const latest = c.threads[0];
      void writeOrSay(
        () => patch(c.key, (x) => ({ ...x, bucket: 'klant', expired: false, threads: x.threads.map((th, i) => (i === 0 ? { ...th, status: 'open' } : th)) })),
        () => contactAction(c.key, 'reopen', { threadIds: latest ? [latest.id] : [] })
      );
    },
    [patch, writeOrSay]
  );
  const done = useCallback(
    (c: Contact) => {
      if (c.bucket === 'klaar' && !c.review) return;
      advance(c.key);
      const open = c.threads.filter((th) => th.status === 'open').map((th) => th.id);
      void writeOrSay(
        () => patch(c.key, (x) => ({ ...x, bucket: 'klaar', review: false, waitingSince: null, reason: null, snoozedUntil: null, unread: 0, threads: x.threads.map((th) => ({ ...th, status: 'closed', unread: 0 })) })),
        () => contactAction(c.key, 'done', { threadIds: open })
      ).then((ok) => {
        if (ok) say(`${c.name}: ${t('afgehandeld')}`, () => void writeOrSay(() => patch(c.key, () => c), () => contactAction(c.key, 'reopen', { threadIds: open })));
      });
    },
    [advance, patch, writeOrSay, say, t]
  );
  const unsnooze = useCallback(
    (c: Contact) => {
      void writeOrSay(() => patch(c.key, (x) => ({ ...x, snoozedUntil: null, bucket: x.waitingSince ? 'wacht' : 'klant' })), () => contactAction(c.key, 'unsnooze'));
    },
    [patch, writeOrSay]
  );
  const snooze = useCallback(
    (c: Contact, until: string) => {
      advance(c.key);
      void writeOrSay(() => patch(c.key, (x) => ({ ...x, bucket: 'snooze', snoozedUntil: until })), () => contactAction(c.key, 'snooze', { until })).then((ok) => {
        if (ok) say(`${c.name}: ${t('terug')} ${whenLabel(until, now)}`, () => void writeOrSay(() => patch(c.key, () => c), () => contactAction(c.key, 'unsnooze')));
      });
    },
    [advance, patch, writeOrSay, say, t, now]
  );
  const assign = useCallback(
    (c: Contact, userId: string | null) => {
      void writeOrSay(() => patch(c.key, (x) => ({ ...x, assignedTo: userId })), () => contactAction(c.key, 'assign', { userId }));
    },
    [patch, writeOrSay]
  );

  const append = (key: string, item: TimelineItem) => setTimelines((all) => ({ ...all, [key]: [...(all[key] ?? []), item] }));

  const send = async (c: Contact, threadId: string, text: string): Promise<string | null> => {
    const thread = c.threads.find((x) => x.id === threadId);
    if (!thread) return t('Gesprek niet gevonden');
    const failed = await write(null, () => threadAction(threadId, 'send', { text }));
    if (failed) return failed;
    const at = new Date(now).toISOString();
    if (isDemo) append(c.key, { type: 'message', id: `demo-${Date.now()}`, at, threadId, channel: thread.channel, direction: 'out', author: me.email ?? 'kantoor', body: text, status: 'sent', error: null, reason: null });
    patch(c.key, (x) => ({
      ...x,
      bucket: 'klant',
      waitingSince: null,
      reason: null,
      snoozedUntil: null,
      hasDraft: false,
      lastAt: at,
      preview: { text, from: 'wij' },
      threads: x.threads.map((th) => (th.id === threadId ? { ...th, draft: null, status: 'open', aiMode: th.aiMode === 'auto' ? 'draft' : th.aiMode } : th)),
    }));
    return null;
  };

  const note = async (c: Contact, text: string): Promise<string | null> => {
    const failed = await write(null, () => contactAction(c.key, 'note', { text, leadId: c.lead?.id ?? null }));
    if (failed) return failed;
    append(c.key, { type: 'note', id: `local-${Date.now()}`, at: new Date(now).toISOString(), author: me.email, body: text });
    setComposerMode('reply');
    return null;
  };

  const draft = async (c: Contact, threadId: string): Promise<Draft | string> => {
    if (isDemo) return { reply: 'Goedendag, een extra sleutel kost €[prijs] incl. btw. Wij komen op locatie. Zal ik een afspraak inplannen?', needsHuman: true, reason: 'Voorbeeld: de prijs moet door een collega worden ingevuld.' };
    writes.current += 1;
    const result = await threadAction<{ draft?: Draft }>(threadId, 'draft');
    writes.current -= 1;
    void refresh();
    if (!result.ok) return result.error;
    return result.data.draft ?? t('De assistent stelt geen antwoord voor.');
  };

  const aiMode = (c: Contact, threadId: string, mode: AiMode) => {
    void writeOrSay(() => patch(c.key, (x) => ({ ...x, threads: x.threads.map((th) => (th.id === threadId ? { ...th, aiMode: mode } : th)) })), () => threadAction(threadId, 'mode', { mode }));
  };

  const leadStatus = async (c: Contact, status: 'new' | 'qualified' | 'contacted' | 'rejected' | 'sold', salePrice?: number): Promise<string | null> => {
    if (!c.lead) return t('Geen lead');
    const leadId = c.lead.id;
    return write(
      () => patch(c.key, (x) => (x.lead ? { ...x, lead: { ...x.lead, status, salePrice: salePrice ?? x.lead.salePrice } } : x)),
      () => patchLead(leadId, salePrice === undefined ? { status } : { status, sale_price: salePrice })
    );
  };

  const task = async (c: Contact, description: string, dueAt: string): Promise<string | null> => {
    if (!c.lead) return t('Geen lead');
    const leadId = c.lead.id;
    return write(() => patch(c.key, (x) => ({ ...x, task: { id: x.task?.id ?? 'local', description, dueAt } })), () => contactAction(c.key, 'task', { leadId, description, dueAt }));
  };
  const taskDone = (c: Contact) => {
    if (!c.task) return;
    const taskId = c.task.id;
    void writeOrSay(() => patch(c.key, (x) => ({ ...x, task: null })), () => contactAction(c.key, 'task_done', { taskId })).then((ok) => ok && say(t('Volgende stap afgevinkt')));
  };

  const changeView = (v: View) => {
    setView(v);
    setQuery('');
    setChannel('alle');
    setPane('list');
    setSelected(null);
  };
  /* A channel in the menu: everything ever said on it, handled or not. */
  const openChannel = (ch: Channel) => {
    setView('alles');
    setQuery('');
    setKind('alle');
    setChannel(ch);
    setPane('list');
    setSelected(null);
  };

  const togglePanel = () => {
    if (root.current && root.current.clientWidth <= 1000) setPanelOpen((o) => !o);
    else setPanelWide((w) => !w);
  };

  /* J/K walk the list, E handles, R and N go to the box. Never while typing, and never with a modifier held. */
  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || target.closest('input, textarea, select, [contenteditable], [role="menu"]')) return;
    const key = e.key.toLowerCase();
    if (key === 'j' || key === 'k') {
      if (!visible.length) return;
      e.preventDefault();
      const i = visible.findIndex((c) => c.key === selected);
      const next = visible[i === -1 ? 0 : Math.max(0, Math.min(visible.length - 1, i + (key === 'j' ? 1 : -1)))];
      select(next.key);
      root.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(next.key)}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if (key === 'e' && active) {
      e.preventDefault();
      done(active);
    } else if ((key === 'r' || key === 'n') && active) {
      e.preventDefault();
      setComposerMode(key === 'n' ? 'note' : 'reply');
      window.setTimeout(() => input.current?.focus(), 0);
    } else if (key === 'escape' && panelOpen) {
      setPanelOpen(false);
    }
  };

  return (
    <div
      ref={root}
      className={cx(styles.tokens, styles.app)}
      style={height ? { height } : { height: 'calc(100svh - 140px)' }}
      data-pane={pane}
      data-ctxw={panelWide && active ? '1' : '0'}
      data-ctxo={panelOpen ? '1' : '0'}
      onKeyDown={onKeyDown}
    >
      <h1 className={styles.sr}>{t('Gesprekken')}</h1>
      {offline && <div className={styles.offline} role="status">{t('Geen verbinding. De lijst kan verouderd zijn.')}</div>}
      <div className={styles.grid} style={{ height: '100%' }}>
        <Rail view={view} counts={counts} onView={changeView} channels={channelTotals} channel={channel} onChannel={openChannel} />
        <ContactList
          view={view}
          counts={counts}
          contacts={visible}
          selectedKey={selected}
          now={now}
          me={me.id}
          staff={staff}
          query={query}
          kind={kind}
          channel={channel}
          channelCounts={channelCounts}
          canPlan={canPlan}
          onView={changeView}
          onQuery={setQuery}
          onKind={setKind}
          onChannel={setChannel}
          onSelect={select}
          onSwipe={(c, direction) => (direction === 'done' ? done(c) : snooze(c, snoozeUntil('morgen', now)))}
        />
        {active ? (
          <Thread
            contact={active}
            items={timelines[active.key] ?? null}
            failed={timelineError}
            now={now}
            me={me.id}
            staff={staff}
            composerMode={composerMode}
            onComposerMode={setComposerMode}
            inputRef={input}
            onBack={() => { setPane('list'); setSelected(null); }}
            onDone={done}
            onReopen={reopen}
            onSnooze={snooze}
            onUnsnooze={unsnooze}
            onAssign={assign}
            onTogglePanel={togglePanel}
            onSend={send}
            onNote={note}
            onDraft={draft}
            onAiMode={aiMode}
          />
        ) : (
          <section className={styles.thread}>
            <div className={styles.loading}>{visible.length ? t('Kies een gesprek uit de lijst.') : t('Geen gesprekken in deze weergave.')}</div>
          </section>
        )}
        {active && (
          <ContextPanel
            key={active.key}
            contact={active}
            now={now}
            me={me.id}
            staff={staff}
            canPlan={canPlan}
            onClose={() => setPanelOpen(false)}
            onAssign={assign}
            onStatus={leadStatus}
            onTask={task}
            onTaskDone={taskDone}
            onToast={say}
          />
        )}
      </div>
      <button type="button" className={styles.scrim} aria-label={t('Klantgegevens sluiten')} onClick={() => setPanelOpen(false)} />
      {toast && (
        <div className={styles.toast} role="status" key={toast.id}>
          {toast.text}
          {toast.undo && (
            <button type="button" onClick={() => { toast.undo?.(); setToast(null); }}>
              {t('Ongedaan maken')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
