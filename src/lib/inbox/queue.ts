/*
 * Gesprekken v2: from threads and calls to a work queue.
 *
 * The old screen lists conversations; the office thinks in customers. This
 * module folds every thread (WhatsApp, e-mail, form) and every agent call of
 * one person into one row and answers the only question the list is for:
 * who is waiting on us, and for how long.
 *
 * Pure on purpose: no imports, no clock, no database. The server (queueData.ts)
 * hands in rows, the browser hands in `now`, and tests/unit/inbox-queue.test.mjs
 * runs it as is.
 */

/* 'wabot' and 'webchat' are the assistant's own conversations (agent_conversations): the WhatsApp chatbot and the website chatbot. 'whatsapp' is the office's WhatsApp inbox. */
export type Channel = 'whatsapp' | 'email' | 'form' | 'phone' | 'webchat' | 'wabot' | 'sms' | 'other';
export type Bucket = 'wacht' | 'klant' | 'snooze' | 'klaar';
export type Kind = 'leads' | 'webshop' | 'overig' | 'systeem';
export type View = 'wacht' | 'mijn' | 'vrij' | 'klant' | 'snooze' | 'klaar' | 'nakijken' | 'alles' | 'systeem';

/** One row of public.inbox_queue() (migration 0160). */
export interface ThreadRow {
  id: string;
  channel: 'whatsapp' | 'email' | 'form';
  phone: string | null;
  email: string | null;
  name: string | null;
  subject: string | null;
  lead_id: string | null;
  status: 'open' | 'closed';
  ai_mode: 'off' | 'draft' | 'auto';
  last_message_at: string;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  unread: number;
  last_body: string | null;
  last_direction: 'in' | 'out' | null;
  last_author: string | null;
  last_status: string | null;
  waiting_since: string | null;
  draft_body: string | null;
  /**
   * When our last reply actually went out (sent, delivered or read), from
   * migration 0161. last_outbound_at is also set by a send that failed, which
   * is not an answer. Absent on a database that only has 0160.
   */
  answered_at?: string | null;
}

/** An agent_conversations row; `phone` already normalised to E.164 by the loader. */
export interface CallRow {
  id: string;
  channel: string;
  phone: string | null;
  outcome: string | null;
  summary: string | null;
  first_user: string | null;
  duration_secs: number | null;
  created_at: string;
}

export interface StateRow {
  contact_key: string;
  assigned_to: string | null;
  snoozed_until: string | null;
  snoozed_at: string | null;
  done_at: string | null;
  updated_at: string;
}

export interface LeadRow {
  id: string;
  name: string | null;
  phone_e164: string | null;
  email: string | null;
  brand: string | null;
  model: string | null;
  year: string | number | null;
  kenteken: string | null;
  service: string | null;
  postcode: string | null;
  status: string | null;
  sale_price: number | null;
  quoted_price: number | null;
  created_at: string;
  /** Which form or channel produced the lead (leads.source). */
  source?: string | null;
  /** A Google Ads click id came with the lead. */
  gclid?: string | null;
  wbraid?: string | null;
  gbraid?: string | null;
}

/** A job; `phone` normalised to E.164 by the loader. */
export interface JobRow {
  id: string;
  lead_id: string | null;
  phone: string | null;
  scheduled_date: string | null;
  slot_start: string | null;
  status: string | null;
  service_type: string | null;
  city: string | null;
}

export interface TaskRow {
  id: string;
  lead_id: string;
  description: string;
  due_at: string;
}

export interface ContactThread {
  id: string;
  channel: 'whatsapp' | 'email' | 'form';
  status: 'open' | 'closed';
  aiMode: 'off' | 'draft' | 'auto';
  subject: string | null;
  unread: number;
  draft: string | null;
  lastInboundAt: string | null;
  lastMessageAt: string;
  /** Which way a reply to this thread goes; null when it cannot be answered from here. */
  canReply: 'whatsapp' | 'email' | null;
}

export interface Contact {
  /** Where this customer's state is stored (inbox_contact_state.contact_key). */
  key: string;
  /** Every identifier that belongs to this customer; a state row under any of them counts. */
  keys: string[];
  name: string;
  phone: string | null;
  email: string | null;
  kind: Kind;
  bucket: Bucket;
  /** Since when the customer is waiting, or null. The queue is sorted on this. */
  waitingSince: string | null;
  /** Why they are in "Wacht op ons". */
  reason: 'bericht' | 'gesprek' | 'herinnering' | null;
  /** In "Afgehandeld" only because nobody answered for too long, not because someone handled it. */
  expired: boolean;
  /**
   * The assistant finished a conversation with this customer by itself and nobody has looked at it yet.
   * Not urgent, so not in "Wacht op ons", but nothing the assistant says goes unseen.
   */
  review: boolean;
  snoozedUntil: string | null;
  assignedTo: string | null;
  unread: number;
  hasDraft: boolean;
  lastAt: string;
  lastChannel: Channel;
  channels: Channel[];
  preview: { text: string; from: 'klant' | 'wij' | 'assistent' | 'gesprek' };
  threads: ContactThread[];
  callIds: string[];
  lead: {
    id: string;
    name: string | null;
    brand: string | null;
    car: string | null;
    kenteken: string | null;
    service: string | null;
    postcode: string | null;
    status: string | null;
    salePrice: number | null;
    quotedPrice: number | null;
    createdAt: string;
    source: string | null;
    viaAds: boolean;
  } | null;
  job: {
    id: string;
    date: string | null;
    slot: string | null;
    status: string | null;
    service: string | null;
    city: string | null;
  } | null;
  task: { id: string; description: string; dueAt: string } | null;
}

export interface QueueInput {
  threads: ThreadRow[];
  calls: CallRow[];
  states: StateRow[];
  leads: LeadRow[];
  jobs: JobRow[];
  tasks: TaskRow[];
  /** Milliseconds since epoch. */
  now: number;
}

/** A message nobody answered for this long no longer holds a place in the queue. */
export const MESSAGE_STALE_DAYS = 14;
/** A call the assistant could not finish is worth ringing back for this long. */
export const CALL_STALE_DAYS = 3;

const DAY = 86_400_000;
const ms = (iso: string | null | undefined): number => {
  if (!iso) return Number.NEGATIVE_INFINITY;
  const n = Date.parse(iso);
  return Number.isNaN(n) ? Number.NEGATIVE_INFINITY : n;
};
const iso = (n: number) => new Date(n).toISOString();
/** Our last real answer on a thread; falls back to last_outbound_at before migration 0161. */
const answered = (t: ThreadRow) => ms(t.answered_at !== undefined ? t.answered_at : t.last_outbound_at);

const CALL_CHANNELS: Record<string, Channel> = { phone: 'phone', whatsapp: 'wabot', webchat: 'webchat', sms: 'sms' };
/** The channel of an assistant conversation, as the list names it. */
export const callChannel = (c: string): Channel => CALL_CHANNELS[c] ?? 'other';

/* Senders that are never a customer: platforms, payment, ads, our own tools. Same list as the old screen (topics.ts). */
const SYSTEM_SENDER =
  /(@|\.)(shopify|google|googlemail|mollie|stripe|paypal|vercel|resend|github|elevenlabs|facebookmail|meta|microsoft|apple|amazon|bol|kvk|belastingdienst|transip|hubspot|mailchimp|trustpilot|kiyoh)\.|^(no-?reply|noreply|billing|invoice|invoices|facturen?|notifications?|mailer-daemon|postmaster|support)@/i;
const SYSTEM_WORDS =
  /\b(factuur|invoice|your (next )?bill|receipt|betalingsherinnering|payout|uitbetaling|subscription|abonnement|verification code|verificatiecode|wachtwoord|password reset|newsletter|nieuwsbrief|unsubscribe)\b/i;
const ORDER_WORDS =
  /\b(bestelling|bestelnummer|order(nummer)?|verzend\w*|verzonden|levering|bezorg\w*|pakket|track\s*&?\s*trace|postnl|dhl|webshop|retour\w*|terugstur\w*)\b|#\d{4,}/i;
const REQUEST_WORDS =
  /\b(sleutel|prijs|kost(en)?|offerte|bijmaken|kwijt|verloren|reserve|kenteken|transponder|smart ?key|afstandsbediening|auto|bouwjaar|afspraak|monteur)\b/i;

function kindOf(threads: ThreadRow[], calls: CallRow[], hasLead: boolean, hasJob: boolean): Kind {
  const text = [...threads.flatMap((t) => [t.subject, t.last_body]), ...calls.flatMap((c) => [c.summary, c.first_user])]
    .filter(Boolean)
    .join('\n')
    .slice(0, 3000);
  if (threads.some((t) => t.email && SYSTEM_SENDER.test(t.email))) return 'systeem';
  const onlyMail = calls.length === 0 && threads.length > 0 && threads.every((t) => t.channel === 'email');
  if (onlyMail && !hasLead && SYSTEM_WORDS.test(text) && !ORDER_WORDS.test(text) && !REQUEST_WORDS.test(text)) return 'systeem';
  if (ORDER_WORDS.test(text) && !hasJob) return 'webshop';
  if (hasLead || hasJob || calls.length > 0 || REQUEST_WORDS.test(text)) return 'leads';
  return 'overig';
}

const carOf = (l: LeadRow) => [l.brand, l.model, l.year].filter(Boolean).join(' ') || null;

/** Which way a reply to a thread goes. Mirrors replyChannel in send.ts. */
function replyVia(t: Pick<ThreadRow, 'channel' | 'phone' | 'email'>): 'whatsapp' | 'email' | null {
  if (t.channel === 'whatsapp') return t.phone ? 'whatsapp' : null;
  return t.email ? 'email' : null;
}

/**
 * Fold threads and calls into customers.
 *
 * Two conversations are the same customer when they share a phone number or an
 * e-mail address. A form carries both, so it also ties a WhatsApp number to an
 * address that was only ever used for e-mail.
 */
export function buildQueue(input: QueueInput): Contact[] {
  const { threads, calls, now } = input;

  type Node = { thread?: ThreadRow; call?: CallRow; ids: string[] };
  const nodes: Node[] = [
    ...threads.map((thread) => ({
      thread,
      ids: [thread.phone ? `p:${thread.phone}` : null, thread.email ? `e:${thread.email.trim().toLowerCase()}` : null].filter(
        (v): v is string => Boolean(v)
      ),
    })),
    ...calls.map((call) => ({ call, ids: call.phone ? [`p:${call.phone}`] : [] })),
  ];

  /* Union-find over the nodes, joined through shared identifiers. */
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const owner = new Map<string, number>();
  nodes.forEach((node, i) => {
    for (const id of node.ids) {
      const seen = owner.get(id);
      if (seen === undefined) owner.set(id, i);
      else parent[find(i)] = find(seen);
    }
  });
  const groups = new Map<number, Node[]>();
  nodes.forEach((node, i) => {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(node);
    else groups.set(root, [node]);
  });

  const leadById = new Map(input.leads.map((l) => [l.id, l] as const));
  const newestFirst = [...input.leads].sort((a, b) => ms(b.created_at) - ms(a.created_at));
  const leadByPhone = new Map<string, LeadRow>();
  const leadByEmail = new Map<string, LeadRow>();
  for (const lead of newestFirst) {
    if (lead.phone_e164 && !leadByPhone.has(lead.phone_e164)) leadByPhone.set(lead.phone_e164, lead);
    const mail = lead.email?.trim().toLowerCase();
    if (mail && !leadByEmail.has(mail)) leadByEmail.set(mail, lead);
  }
  const stateByKey = new Map<string, StateRow>();
  for (const s of input.states) stateByKey.set(s.contact_key, s);
  const taskByLead = new Map<string, TaskRow>();
  for (const task of [...input.tasks].sort((a, b) => ms(a.due_at) - ms(b.due_at))) {
    if (!taskByLead.has(task.lead_id)) taskByLead.set(task.lead_id, task);
  }
  const liveJobs = input.jobs.filter((j) => j.status !== 'geannuleerd');

  const contacts: Contact[] = [];
  for (const group of groups.values()) {
    const ts = group.flatMap((n) => (n.thread ? [n.thread] : [])).sort((a, b) => ms(b.last_message_at) - ms(a.last_message_at));
    const cs = group.flatMap((n) => (n.call ? [n.call] : [])).sort((a, b) => ms(b.created_at) - ms(a.created_at));

    const phones = [...new Set(group.flatMap((n) => n.ids.filter((id) => id.startsWith('p:'))))];
    const mails = [...new Set(group.flatMap((n) => n.ids.filter((id) => id.startsWith('e:'))))];
    const keys = [...phones, ...mails];
    if (!keys.length) keys.push(ts.length ? `t:${ts[ts.length - 1].id}` : `c:${cs[cs.length - 1].id}`);
    const key = keys[0];

    /* The newest decision wins when one customer has state under two identifiers. */
    const state = keys
      .map((k) => stateByKey.get(k))
      .filter((s): s is StateRow => Boolean(s))
      .sort((a, b) => ms(b.updated_at) - ms(a.updated_at))[0];

    const linked = ts.map((t) => (t.lead_id ? leadById.get(t.lead_id) : undefined)).find(Boolean);
    const lead =
      linked ??
      phones.map((p) => leadByPhone.get(p.slice(2))).find(Boolean) ??
      mails.map((m) => leadByEmail.get(m.slice(2))).find(Boolean) ??
      null;
    const job =
      (lead ? liveJobs.find((j) => j.lead_id === lead.id) : undefined) ??
      liveJobs.find((j) => j.phone !== null && phones.includes(`p:${j.phone}`)) ??
      null;
    const task = lead ? taskByLead.get(lead.id) ?? null : null;

    const doneAt = ms(state?.done_at);
    const ourLast = Math.max(Number.NEGATIVE_INFINITY, ...ts.map(answered));
    const customerLast = Math.max(
      Number.NEGATIVE_INFINITY,
      ...ts.map((t) => ms(t.last_inbound_at)),
      ...cs.map((c) => ms(c.created_at))
    );

    /* Everything of the customer's that still asks for an answer, oldest first. */
    const waits: { at: number; reason: 'bericht' | 'gesprek' }[] = [];
    let expired = false;
    for (const t of ts) {
      if (t.status !== 'open' || !t.waiting_since) continue;
      const at = ms(t.waiting_since);
      if (at <= doneAt) continue;
      /* Answered on another channel: a form we replied to over WhatsApp is not still waiting. */
      const elsewhere = Math.max(Number.NEGATIVE_INFINITY, ...ts.filter((o) => o.id !== t.id).map(answered));
      if (elsewhere > at) continue;
      if (now - at > MESSAGE_STALE_DAYS * DAY) {
        expired = true;
        continue;
      }
      waits.push({ at, reason: 'bericht' });
    }
    for (const c of cs) {
      if (c.outcome === 'success') continue;
      const at = ms(c.created_at);
      if (at <= doneAt || at <= ourLast) continue;
      if (now - at > CALL_STALE_DAYS * DAY) continue;
      waits.push({ at, reason: 'gesprek' });
    }
    waits.sort((a, b) => a.at - b.at);

    const snoozedAt = ms(state?.snoozed_at);
    const snoozedUntil = ms(state?.snoozed_until);
    /* A snooze holds until its time, unless the customer writes first. */
    const snoozeLives = state?.snoozed_until != null && snoozedAt >= customerLast && snoozedAt > doneAt;
    const snoozed = snoozeLives && snoozedUntil > now;
    /* Its time has come and nothing happened since: back to the top of the queue as a reminder. */
    const reminder = snoozeLives && snoozedUntil <= now && snoozedUntil > ourLast && now - snoozedUntil <= MESSAGE_STALE_DAYS * DAY;

    const openThread = ts.find((t) => t.status === 'open' && ms(t.last_message_at) > doneAt);
    const openRecent = openThread && now - ms(openThread.last_message_at) <= MESSAGE_STALE_DAYS * DAY;

    let bucket: Bucket;
    let waitingSince: string | null = null;
    let reason: Contact['reason'] = null;
    if (snoozed) {
      bucket = 'snooze';
    } else if (waits.length) {
      bucket = 'wacht';
      waitingSince = iso(waits[0].at);
      reason = waits[0].reason;
    } else if (reminder) {
      bucket = 'wacht';
      waitingSince = iso(snoozedUntil);
      reason = 'herinnering';
    } else if (openRecent && ourLast > Number.NEGATIVE_INFINITY) {
      bucket = 'klant';
    } else {
      bucket = 'klaar';
    }
    const review =
      bucket === 'klaar' &&
      cs.some((c) => {
        const at = ms(c.created_at);
        return c.outcome === 'success' && at > doneAt && at > ourLast && now - at <= CALL_STALE_DAYS * DAY;
      });

    const newestThread = ts[0];
    const newestCall = cs[0];
    const threadIsNewest = newestThread && (!newestCall || ms(newestThread.last_message_at) >= ms(newestCall.created_at));
    const lastAt = threadIsNewest ? newestThread.last_message_at : newestCall.created_at;
    const lastChannel: Channel = threadIsNewest ? newestThread.channel : callChannel(newestCall.channel);
    const preview: Contact['preview'] = threadIsNewest
      ? {
          text: newestThread.last_body ?? newestThread.subject ?? '',
          from: newestThread.last_direction === 'out' ? (newestThread.last_author === 'ai' ? 'assistent' : 'wij') : 'klant',
        }
      : { text: newestCall.summary ?? newestCall.first_user ?? '', from: 'gesprek' };

    const order = [...ts.map((t) => ({ ch: t.channel as Channel, at: ms(t.last_message_at) })), ...cs.map((c) => ({ ch: callChannel(c.channel), at: ms(c.created_at) }))]
      .sort((a, b) => b.at - a.at)
      .map((x) => x.ch);

    const phone = phones[0]?.slice(2) ?? null;
    const email = mails[0]?.slice(2) ?? null;

    contacts.push({
      key,
      keys,
      name: lead?.name || ts.map((t) => t.name).find(Boolean) || phone || email || (newestCall && callChannel(newestCall.channel) === 'webchat' ? 'Websitebezoeker' : 'Onbekend nummer'),
      phone,
      email,
      kind: kindOf(ts, cs, Boolean(lead), Boolean(job)),
      bucket,
      waitingSince,
      reason,
      expired: bucket === 'klaar' && expired,
      review,
      snoozedUntil: snoozed ? state!.snoozed_until : null,
      assignedTo: state?.assigned_to ?? null,
      unread: ts.reduce((n, t) => n + (t.unread || 0), 0),
      hasDraft: ts.some((t) => t.status === 'open' && Boolean(t.draft_body)),
      lastAt,
      lastChannel,
      channels: [...new Set(order)],
      preview,
      threads: ts.map((t) => ({
        id: t.id,
        channel: t.channel,
        status: t.status,
        aiMode: t.ai_mode,
        subject: t.subject,
        unread: t.unread || 0,
        draft: t.draft_body,
        lastInboundAt: t.last_inbound_at,
        lastMessageAt: t.last_message_at,
        canReply: replyVia(t),
      })),
      callIds: cs.map((c) => c.id),
      lead: lead
        ? {
            id: lead.id,
            name: lead.name,
            brand: lead.brand,
            car: carOf(lead),
            kenteken: lead.kenteken,
            service: lead.service,
            postcode: lead.postcode,
            status: lead.status,
            salePrice: lead.sale_price,
            quotedPrice: lead.quoted_price,
            createdAt: lead.created_at,
            source: lead.source ?? null,
            viaAds: Boolean(lead.gclid || lead.wbraid || lead.gbraid),
          }
        : null,
      job: job
        ? {
            id: job.id,
            date: job.scheduled_date,
            slot: job.slot_start ? String(job.slot_start).slice(0, 5) : null,
            status: job.status,
            service: job.service_type,
            city: job.city,
          }
        : null,
      task: task ? { id: task.id, description: task.description, dueAt: task.due_at } : null,
    });
  }
  return contacts;
}

/** Does this customer belong in this view? `me` is the signed-in user's id. */
export function inView(c: Contact, view: View, me: string): boolean {
  if (view === 'systeem') return c.kind === 'systeem' && c.bucket !== 'klaar';
  if (c.kind === 'systeem') return false;
  switch (view) {
    case 'wacht':
      return c.bucket === 'wacht';
    case 'mijn':
      return c.assignedTo === me && (c.bucket === 'wacht' || c.bucket === 'klant');
    case 'vrij':
      return c.bucket === 'wacht' && !c.assignedTo;
    case 'klant':
      return c.bucket === 'klant';
    case 'snooze':
      return c.bucket === 'snooze';
    case 'klaar':
      return c.bucket === 'klaar' && !c.review;
    case 'nakijken':
      return c.review;
    /* Everything with a customer, handled or not: where a chatbot conversation the assistant finished is found. */
    case 'alles':
      return true;
  }
}

/**
 * The order of a view. Whoever waits longest is on top; a row does not jump
 * when a new message arrives, because its wait started with the first one.
 */
export function sortView(list: Contact[], view: View): Contact[] {
  const waiting = (c: Contact) => (c.waitingSince ? ms(c.waitingSince) : Number.POSITIVE_INFINITY);
  const copy = [...list];
  if (view === 'wacht' || view === 'vrij' || view === 'mijn') {
    return copy.sort((a, b) => waiting(a) - waiting(b) || ms(b.lastAt) - ms(a.lastAt));
  }
  if (view === 'snooze') return copy.sort((a, b) => ms(a.snoozedUntil) - ms(b.snoozedUntil));
  return copy.sort((a, b) => ms(b.lastAt) - ms(a.lastAt));
}

/** Minutes the customer has waited, or null. */
export function waitMinutes(c: Pick<Contact, 'waitingSince'>, now: number): number | null {
  if (!c.waitingSince) return null;
  return Math.max(0, Math.floor((now - ms(c.waitingSince)) / 60_000));
}

/** 15 minutes is the office's own promise (opsFollowups.ts); an hour is a lost lead. */
export function waitLevel(minutes: number | null): 'ok' | 'warn' | 'crit' {
  if (minutes === null || minutes < 15) return 'ok';
  return minutes < 60 ? 'warn' : 'crit';
}

export function formatWait(minutes: number): string {
  if (minutes < 1) return 'nu';
  if (minutes < 60) return `${minutes} m`;
  if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m && h < 10 ? `${h} u ${String(m).padStart(2, '0')}` : `${h} u`;
  }
  return `${Math.floor(minutes / (24 * 60))} d`;
}

/** WhatsApp lets a business answer freely for 24 hours after the customer's last message. */
export function whatsappWindowMinutes(lastInboundAt: string | null, now: number): number {
  if (!lastInboundAt) return 0;
  return Math.max(0, Math.floor((ms(lastInboundAt) + DAY - now) / 60_000));
}

/** When a snooze preset ends, in Europe/Amsterdam office terms, as an ISO string. */
export function snoozeUntil(preset: '1u' | 'vanmiddag' | 'morgen' | 'week', now: number): string {
  if (preset === '1u') return iso(now + 3_600_000);
  /* Wall-clock arithmetic in Amsterdam: read the local date there, then find the UTC instant of a local hour. */
  const local = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Amsterdam',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(new Date(now));
  const part = (type: string) => local.find((p) => p.type === type)?.value ?? '';
  const y = Number(part('year'));
  const mo = Number(part('month'));
  const d = Number(part('day'));
  const hour = Number(part('hour'));
  const minute = Number(part('minute'));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(part('weekday'));
  /* Offset between Amsterdam wall time and UTC at `now`; good enough across a DST change for a reminder. */
  const offset = Date.UTC(y, mo - 1, d, hour, minute) - Math.floor(now / 60_000) * 60_000;
  const at = (addDays: number, h: number) => iso(Date.UTC(y, mo - 1, d + addDays, h, 0) - offset);
  if (preset === 'vanmiddag') return hour < 14 ? at(0, 14) : at(0, Math.min(hour + 3, 23));
  if (preset === 'morgen') return at(1, 9);
  /* Next Monday 09:00. */
  const toMonday = ((8 - weekday) % 7) || 7;
  return at(toMonday, 9);
}
