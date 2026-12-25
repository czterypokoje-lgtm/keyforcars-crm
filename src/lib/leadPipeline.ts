/*
 * The lead pipeline: which column a lead stands in, and what moving it means.
 *
 * No new status values. The columns are read from what the CRM already
 * records, so the Google Ads export, the reports and the leads list keep
 * meaning what they meant:
 *   Nieuw            leads.status = new
 *   Gekwalificeerd   leads.status = qualified
 *   Gebeld / offerte leads.status = contacted
 *   Ingepland        a job that is not cancelled points at the lead (jobs.lead_id)
 *   Verkocht         leads.status = sold (needs a real amount, see the PATCH route)
 *   Verloren         leads.status = rejected
 * duplicate and spam are not sales work and never appear on the board.
 *
 * Pure: no imports, so tests/unit/lead-pipeline.test.mjs loads it directly.
 */

export type Stage = 'nieuw' | 'gekwalificeerd' | 'offerte' | 'ingepland' | 'verkocht' | 'verloren';

export const STAGES: { id: Stage; label: string }[] = [
  { id: 'nieuw', label: 'Nieuw' },
  { id: 'gekwalificeerd', label: 'Gekwalificeerd' },
  { id: 'offerte', label: 'Gebeld / offerte' },
  { id: 'ingepland', label: 'Ingepland' },
  { id: 'verkocht', label: 'Verkocht' },
  { id: 'verloren', label: 'Verloren' },
];

export const stageLabel = (stage: Stage) => STAGES.find((s) => s.id === stage)?.label ?? stage;

/** The column for a lead, or null when it does not belong on the board. */
export function stageOf(status: string | null | undefined, hasLiveJob: boolean): Stage | null {
  switch (status) {
    case 'sold':
      return 'verkocht';
    case 'rejected':
      return 'verloren';
    case 'duplicate':
    case 'spam':
      return null;
  }
  if (hasLiveJob) return 'ingepland';
  if (status === 'contacted') return 'offerte';
  if (status === 'qualified') return 'gekwalificeerd';
  return 'nieuw';
}

/** A job counts for "Ingepland" unless it was cancelled. */
export const isLiveJob = (status: string | null | undefined) => status !== 'geannuleerd';

export type Move =
  /** Nothing to do. */
  | { kind: 'none' }
  /** PATCH /api/admin/leads/[id] with this status. */
  | { kind: 'status'; status: 'new' | 'qualified' | 'contacted' | 'rejected' }
  /** Sold needs the amount first; then PATCH status=sold with sale_price. */
  | { kind: 'sold' }
  /** Ingepland is not a status: it means planning a job for this lead. */
  | { kind: 'plan' }
  /** Not possible; `why` is shown to the user. */
  | { kind: 'refuse'; why: string };

/**
 * What dropping a lead on a column has to do.
 *
 * `hasLiveJob` is whether the lead already has a job. A planned lead cannot be
 * dragged back to an earlier column: the job would still exist and the card
 * would jump straight back. Cancel the job instead.
 */
export function moveTo(from: Stage, to: Stage, hasLiveJob: boolean, canPlan: boolean): Move {
  if (from === to) return { kind: 'none' };
  /* A sale has an amount, a date and possibly a conversion already sent to Google Ads: it is not undone by a slip of the mouse. */
  if (from === 'verkocht') return { kind: 'refuse', why: 'Een verkochte lead blijft verkocht. Was dit een vergissing, wijzig de status dan in de leadlijst.' };
  if (to === 'verkocht') return { kind: 'sold' };
  if (to === 'verloren') return { kind: 'status', status: 'rejected' };
  if (to === 'ingepland') {
    if (hasLiveJob) return { kind: 'none' };
    return canPlan ? { kind: 'plan' } : { kind: 'refuse', why: 'Deze installatie plant geen klussen in.' };
  }
  if (hasLiveJob) {
    return { kind: 'refuse', why: 'Deze lead heeft een geplande klus. Annuleer de klus om de lead terug te zetten.' };
  }
  if (to === 'nieuw') return { kind: 'status', status: 'new' };
  if (to === 'gekwalificeerd') return { kind: 'status', status: 'qualified' };
  return { kind: 'status', status: 'contacted' };
}

/** "289" / "289,50" / "€ 289" to a positive amount in euros, or null. */
export function parseAmount(raw: string): number | null {
  const cleaned = raw.replace(/[€\s]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return n > 0 && n <= 99_999_999 ? Math.round(n * 100) / 100 : null;
}

export const euro = (n: number) =>
  new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);

/* ── a lead's conversation, for the card ───────────────────────────── */

export type CardChannel = 'whatsapp' | 'email' | 'form' | 'phone' | 'webchat';

/** The few fields of an inbox thread (public.inbox_queue) the board needs. */
export interface ThreadLite {
  channel: 'whatsapp' | 'email' | 'form';
  phone: string | null;
  email: string | null;
  lead_id: string | null;
  status: 'open' | 'closed';
  last_message_at: string;
  last_outbound_at: string | null;
  /** Our last reply that went out (0161); absent on a database that only has 0160. */
  answered_at?: string | null;
  waiting_since: string | null;
}

export interface LeadLite {
  id: string;
  phone_e164: string | null;
  email: string | null;
  source: string | null;
}

/** A wait older than this is no longer shown, as in Gesprekken (MESSAGE_STALE_DAYS). */
const STALE_MS = 14 * 86_400_000;

const SOURCE_CHANNEL: Record<string, CardChannel> = { phone: 'phone', agent: 'phone', whatsapp: 'whatsapp', webchat: 'webchat', chat_form: 'webchat' };

/**
 * What the board shows about a lead's conversation: the channel it came in on,
 * whether there is a conversation to open, and since when the customer waits.
 *
 * Built from one cheap read of the threads instead of the whole Gesprekken
 * queue, which is what made the board slow to open. The wait is the oldest
 * unanswered message on an open thread; a reply on another channel answers it.
 */
export function conversationOf(lead: LeadLite, threads: ThreadLite[], callPhones: ReadonlySet<string>, now: number): { channel: CardChannel | null; hasConversation: boolean; waitingSince: string | null } {
  const mail = lead.email?.trim().toLowerCase() || null;
  const mine = threads.filter((t) => t.lead_id === lead.id || (lead.phone_e164 !== null && t.phone === lead.phone_e164) || (mail !== null && t.email?.trim().toLowerCase() === mail));
  const called = lead.phone_e164 !== null && callPhones.has(lead.phone_e164);
  const newest = [...mine].sort((a, b) => Date.parse(b.last_message_at) - Date.parse(a.last_message_at))[0];
  const ourLast = Math.max(Number.NEGATIVE_INFINITY, ...mine.map((t) => {
    /* last_outbound_at is also set by a send that failed; answered_at is not. */
    const at = t.answered_at !== undefined ? t.answered_at : t.last_outbound_at;
    return at ? Date.parse(at) : Number.NEGATIVE_INFINITY;
  }));
  const waits = mine
    .filter((t) => t.status === 'open' && t.waiting_since)
    .map((t) => Date.parse(t.waiting_since!))
    .filter((at) => at >= ourLast && now - at <= STALE_MS)
    .sort((a, b) => a - b);
  const fromSource: CardChannel | null = lead.source ? SOURCE_CHANNEL[lead.source] ?? (lead.source === 'unknown' || lead.source === 'other' ? null : 'form') : null;
  return {
    channel: newest?.channel ?? (called ? 'phone' : fromSource),
    hasConversation: mine.length > 0 || called,
    waitingSince: waits.length ? new Date(waits[0]).toISOString() : null,
  };
}
