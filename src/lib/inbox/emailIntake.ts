import 'server-only';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { b, esc } from '@/lib/telegramText';
import {
  automatedReason,
  downloadSigned,
  getReceivedEmail,
  listReceivedAttachments,
  listReceivedEmails,
  ResendApiError,
  stripQuoted,
  TooLargeError,
  type ReceivedListItem,
} from './emailIn';
import {
  addressedToUs,
  attachmentPath,
  cleanSubject,
  isResendId,
  normaliseMessageId,
  rawPath,
  receiveDomains,
  storageContentType,
  type ReceivedEmail,
} from './emailParse.ts';
import { afterInbound, inboxLink, tellOffice } from './handleInbound';
import { addMessage, emailThread, getThread, isKnownContact, messageByExternalId, normaliseEmail, type Message, type Thread } from './store';

/*
 * Received e-mail, without losing any (0152).
 *
 *   webhook ─► recordEmailEvent ─► 200        (the row exists before Resend hears "ok";
 *                    │                          processing happens after the answer)
 *   cron ──► reconcileReceived                 (Resend's own list: adds what the webhook never brought)
 *                    │
 *                    ▼
 *            inbox_email_events ─► drainEmailEvents ─► processOne
 *                                    claim (lease)       fetch the mail, store message + whole mail,
 *                                                        copy attachments and .eml, notify once
 *                                    finish done | ignored | failed (backoff) | dead (after 25 days)
 *
 * Every step is idempotent, so the same mail may be processed twice (a retried
 * webhook, an expired lease, the cron next to the webhook) and still appears
 * once: the message is unique on `resend:<email id>`, content and attachments
 * are upserts, storage writes overwrite the same path.
 *
 * What this cannot see: mail that never reaches Resend (the mailbox's
 * forwarding rule, its spam filter or quota, the in.-subdomain's MX). That
 * needs a check against the mailbox itself; see docs/inbox.md §3b.
 */

export const INBOX_BUCKET = 'inbox-mail';
/* Longer than the longest run (cron maxDuration 300 s): a live worker never loses its lease. */
const LEASE_SECONDS = 600;
/* Resend keeps received mail 30 days; retry until shortly before that, then give up loudly. */
const MAX_AGE = '25 days';
/* Mail older than this when first stored (a backfill) is not announced or drafted for. */
const FOLLOWUP_MAX_AGE_MS = 24 * 3_600_000;
/* Resend accepts 40 MB per mail; anything larger is recorded, not retried for ever. */
const MAX_FILE_BYTES = 40 * 1024 * 1024;
/* Resend keeps received mail for 30 days; older cannot be fetched anyway. */
const MAX_RECONCILE_HOURS = 30 * 24;
/* A mail older than this that only the reconciliation found means the webhook is not reaching us. */
const WEBHOOK_GRACE_MS = 15 * 60_000;

type Schedule = (task: () => Promise<void>) => void;

export interface EmailEvent {
  id: string;
  provider: 'resend' | 'imap';
  email_id: string;
  rfc_message_id: string | null;
  svix_id: string | null;
  source: 'webhook' | 'reconcile' | 'manual';
  webhook_seen_at: string | null;
  envelope: Record<string, unknown> | null;
  received_at: string | null;
  status: 'pending' | 'processing' | 'done' | 'ignored' | 'failed' | 'dead';
  attempts: number;
  thread_id: string | null;
  message_id: string | null;
  followup_done: boolean;
  warned_at: string | null;
  dead_alerted_at: string | null;
  last_error: string | null;
  created_at: string;
}

const admin = () => createSupabaseAdminClient();

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 1500);

/* Postgres text and jsonb refuse NUL characters; a mail that carries one must not fail forever. */
const noNul = (s: string) => s.replace(/\u0000/g, '');
function cleanDeep<T>(value: T): T {
  if (typeof value === 'string') return noNul(value) as T;
  if (Array.isArray(value)) return value.map(cleanDeep) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [noNul(k), cleanDeep(v)])) as T;
  }
  return value;
}

const isoOrNull = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/* Storage refused the file for its size (project or bucket limit): retrying cannot help. */
const storageTooLarge = (message: string) => /too large|exceed|maximum allowed size|payload|413/i.test(message);

/**
 * Every address we send from: MAIL_FROM (order mail) and INBOX_FROM (replies
 * from Gesprekken). A mail "from" one of them came from us or our website.
 */
function ownAddresses(): Set<string> {
  const out = new Set<string>();
  for (const raw of [process.env.MAIL_FROM, process.env.INBOX_FROM]) {
    const v = normaliseEmail((raw ?? '').match(/<([^>]+)>/)?.[1] ?? raw ?? '');
    if (v) out.add(v);
  }
  return out;
}

const configuredDomains = () => receiveDomains(process.env.INBOX_RECEIVE_DOMAINS, process.env.INBOX_EMAIL);

/* ── Recording ──────────────────────────────────────────────────────────── */

/**
 * Writes the event row, once per mail. Throws when the database does not take
 * it: the webhook then answers 500 and Resend tries again. A webhook delivery
 * also stamps webhook_seen_at, so a mail the reconciliation found first still
 * counts as delivered by the webhook.
 */
export async function recordEmailEvent(
  input: {
    emailId: string;
    svixId?: string | null;
    source: EmailEvent['source'];
    envelope?: unknown;
    receivedAt?: unknown;
    /* The reconciliation found a mail the pre-0152 webhook already stored: it was delivered. */
    deliveredBefore?: boolean;
  },
  db: SupabaseClient = admin()
): Promise<{ id: string; created: boolean }> {
  if (!isResendId(input.emailId)) throw new Error('Ongeldig Resend e-mail-id');
  const env = (input.envelope && typeof input.envelope === 'object' ? input.envelope : {}) as Record<string, unknown>;
  const now = new Date().toISOString();
  const row = {
    provider: 'resend',
    email_id: input.emailId,
    rfc_message_id: normaliseMessageId(typeof env.message_id === 'string' ? env.message_id : null),
    svix_id: input.svixId ?? null,
    source: input.source,
    webhook_seen_at: input.source === 'webhook' || input.deliveredBefore ? now : null,
    envelope: input.envelope ? cleanDeep(input.envelope) : null,
    received_at: isoOrNull(input.receivedAt),
  };
  const inserted = await db.from('inbox_email_events').upsert(row, { onConflict: 'provider,email_id', ignoreDuplicates: true }).select('id');
  if (inserted.error) throw new Error(`inbox event: ${inserted.error.message}`);
  if (inserted.data?.length) return { id: String(inserted.data[0].id), created: true };
  const found = await db.from('inbox_email_events').select('id, webhook_seen_at').eq('provider', 'resend').eq('email_id', input.emailId).single();
  if (found.error) throw new Error(`inbox event lookup: ${found.error.message}`);
  if (input.source === 'webhook' && !found.data.webhook_seen_at) {
    await db.from('inbox_email_events').update({ webhook_seen_at: now, svix_id: input.svixId ?? null }).eq('id', found.data.id);
  }
  return { id: String(found.data.id), created: false };
}

/* ── Processing ─────────────────────────────────────────────────────────── */

async function finish(
  db: SupabaseClient,
  event: EmailEvent,
  status: 'done' | 'ignored' | 'failed',
  extra: { error?: string; reason?: string; threadId?: string | null; messageId?: string | null; retryAfterSeconds?: number | null } = {}
): Promise<EmailEvent['status'] | null> {
  const { data, error } = await db.rpc('inbox_email_finish', {
    p_id: event.id,
    p_status: status,
    p_error: extra.error ?? null,
    p_reason: extra.reason ?? null,
    p_thread: extra.threadId ?? null,
    p_message: extra.messageId ?? null,
    /* Only the worker holding this attempt may end it; a slower one whose lease ran out changes nothing. */
    p_attempt: event.attempts,
    p_retry_after_seconds: extra.retryAfterSeconds ?? null,
    p_max_age: MAX_AGE,
  });
  /* If even this fails the row stays 'processing' and is claimed again when its lease runs out. */
  if (error) {
    console.error('[inbox-mail] finish failed', event.email_id, error.message);
    return null;
  }
  return (data as EmailEvent['status'] | null) ?? null;
}

async function saveContent(db: SupabaseClient, message: Message, mail: ReceivedEmail): Promise<{ raw_status: string }> {
  const row = cleanDeep({
    message_id: message.id,
    email_id: mail.id,
    from_address: mail.from || null,
    from_name: mail.fromName,
    to_addresses: mail.to,
    cc_addresses: mail.cc,
    reply_to: mail.replyTo,
    received_for: mail.receivedFor,
    subject: mail.subject,
    text_body: mail.text,
    html_body: mail.html,
    headers: mail.headers,
    authentication: mail.authentication,
    updated_at: new Date().toISOString(),
  });
  const { data, error } = await db.from('inbox_email_content').upsert(row, { onConflict: 'message_id' }).select('raw_status').single();
  if (error) throw new Error(`inbox content: ${error.message}`);
  return { raw_status: String(data?.raw_status ?? 'pending') };
}

const sha256 = async (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Copies every attachment into our bucket. Returns what could not be copied (retried later). */
async function storeAttachments(db: SupabaseClient, mail: ReceivedEmail, message: Message, receivedAt: string | null): Promise<string[]> {
  if (!mail.attachments.length) return [];
  const existing = await db.from('inbox_attachments').select('provider_id, status').eq('email_id', mail.id);
  if (existing.error) throw new Error(`inbox attachments read: ${existing.error.message}`);
  const settled = new Set((existing.data ?? []).filter((r) => r.status === 'stored' || r.status === 'too_large').map((r) => String(r.provider_id)));
  if (mail.attachments.every((a) => a.id && settled.has(a.id))) return [];

  /* The list call hands out fresh one-hour links; the ones in the mail itself may already be stale. */
  const list = await listReceivedAttachments(mail.id);
  const problems: string[] = [];
  for (const a of list) {
    const providerId = a.id || a.filename;
    if (settled.has(providerId)) continue;
    const base = cleanDeep({
      message_id: message.id,
      email_id: mail.id,
      provider_id: providerId,
      filename: a.filename,
      content_type: a.content_type,
      size_bytes: a.size,
      content_id: a.content_id,
      disposition: a.content_disposition,
      updated_at: new Date().toISOString(),
    });
    /* A final outcome overwrites; a failure never downgrades a copy another attempt already stored. */
    const settle = async (patch: Record<string, unknown>) => {
      const r = await db.from('inbox_attachments').upsert({ ...base, ...patch }, { onConflict: 'email_id,provider_id' });
      if (r.error) throw new Error(`inbox attachment save: ${r.error.message}`);
    };
    const markFailed = async (why: string) => {
      const ins = await db.from('inbox_attachments').upsert({ ...base, status: 'failed', error: why }, { onConflict: 'email_id,provider_id', ignoreDuplicates: true });
      if (ins.error) throw new Error(`inbox attachment save: ${ins.error.message}`);
      await db.from('inbox_attachments').update({ status: 'failed', error: why, updated_at: base.updated_at }).eq('email_id', mail.id).eq('provider_id', providerId).in('status', ['pending', 'failed']);
    };
    try {
      if (a.size && a.size > MAX_FILE_BYTES) {
        await settle({ status: 'too_large', error: `${Math.round(a.size / 1024 / 1024)} MB`, storage_path: null });
        continue;
      }
      if (!a.download_url) throw new Error('Resend gaf geen downloadlink');
      const file = await downloadSigned(a.download_url, MAX_FILE_BYTES);
      const path = attachmentPath(mail.id, receivedAt, providerId, a.filename);
      const up = await db.storage
        .from(INBOX_BUCKET)
        .upload(path, file.bytes, { contentType: storageContentType(a.content_type ?? file.contentType), upsert: true });
      if (up.error && storageTooLarge(up.error.message)) {
        await settle({ status: 'too_large', error: up.error.message, storage_path: null });
        continue;
      }
      if (up.error) throw new Error(`opslag: ${up.error.message}`);
      await settle({ status: 'stored', storage_path: path, error: null, size_bytes: a.size ?? file.bytes.byteLength, sha256: await sha256(file.bytes) });
    } catch (error) {
      if (error instanceof TooLargeError) {
        await settle({ status: 'too_large', error: error.message, storage_path: null });
        continue;
      }
      await markFailed(errorText(error));
      problems.push(`bijlage ${a.filename}: ${errorText(error)}`);
    }
  }
  /* Every attachment the mail names must be settled; a list call that came back short is retried, not trusted. */
  const after = await db.from('inbox_attachments').select('provider_id, status').eq('email_id', mail.id);
  if (after.error) throw new Error(`inbox attachments read: ${after.error.message}`);
  const done = new Set((after.data ?? []).filter((r) => r.status === 'stored' || r.status === 'too_large').map((r) => String(r.provider_id)));
  const missing = mail.attachments.filter((a) => !done.has(a.id || a.filename));
  if (missing.length && !problems.length) problems.push(`bijlage(n) niet in Resends lijst: ${missing.map((a) => a.filename).join(', ')}`);
  return problems;
}

/** Keeps the original .eml next to the attachments. Returns a problem, or null. */
async function storeRaw(db: SupabaseClient, mail: ReceivedEmail, message: Message, receivedAt: string | null, rawStatus: string): Promise<string | null> {
  if (rawStatus === 'stored' || rawStatus === 'too_large' || rawStatus === 'none') return null;
  const mark = (patch: Record<string, unknown>) => db.from('inbox_email_content').update(patch).eq('message_id', message.id);
  if (!mail.rawUrl) {
    await mark({ raw_status: 'none' });
    return null;
  }
  try {
    const file = await downloadSigned(mail.rawUrl, 50 * 1024 * 1024);
    const path = rawPath(mail.id, receivedAt);
    const up = await db.storage.from(INBOX_BUCKET).upload(path, file.bytes, { contentType: 'message/rfc822', upsert: true });
    if (up.error && storageTooLarge(up.error.message)) {
      await mark({ raw_status: 'too_large' });
      return null;
    }
    if (up.error) throw new Error(`opslag: ${up.error.message}`);
    const r = await mark({ raw_path: path, raw_status: 'stored', raw_sha256: await sha256(file.bytes) });
    if (r.error) throw new Error(r.error.message);
    return null;
  } catch (error) {
    /* A huge original is not worth retrying: text, HTML and attachments are already ours. */
    if (error instanceof TooLargeError) {
      await mark({ raw_status: 'too_large' });
      return null;
    }
    await mark({ raw_status: 'failed' });
    return `origineel (.eml): ${errorText(error)}`;
  }
}

/**
 * Tells the office about a mail that keeps failing ('warn') or was given up
 * ('dead'). Marked as told only when at least one chat received it, so an
 * alert that reached nobody is tried again on the next run.
 */
async function alertOffice(db: SupabaseClient, event: EmailEvent, why: string, kind: 'warn' | 'dead') {
  const env = event.envelope ?? {};
  const from = typeof env.from === 'string' ? env.from : 'onbekende afzender';
  const subject = typeof env.subject === 'string' ? env.subject : '(geen onderwerp)';
  const visible = Boolean(event.message_id);
  const head =
    kind === 'dead'
      ? visible
        ? '🚨 E-mail staat in Gesprekken, maar bijlagen/origineel konden niet worden bewaard'
        : '🚨 E-mail kon niet worden opgehaald en staat NIET in Gesprekken'
      : visible
        ? '⚠️ E-mail staat in Gesprekken; bijlagen/origineel worden nog opnieuw geprobeerd'
        : '⚠️ E-mail wordt nog opnieuw geprobeerd en staat nog NIET in Gesprekken';
  const action = visible
    ? 'Geen haast: de klant is zichtbaar. Bijlage nodig? Vraag die op of kijk in de mailbox.'
    : 'Kijk in de mailbox info@ en beantwoord deze klant daar als het dringend is.';
  try {
    const delivered = await tellOffice(
      `${head}\nVan ${b(from)}: ${esc(subject)}\nFout: ${esc(why.slice(0, 300))}\n${esc(action)}\nOpnieuw proberen: inbox_email_requeue('${esc(event.email_id)}')\n\n${inboxLink()}`
    );
    if (delivered > 0) {
      await db
        .from('inbox_email_events')
        .update(kind === 'dead' ? { dead_alerted_at: new Date().toISOString() } : { warned_at: new Date().toISOString() })
        .eq('id', event.id);
    }
  } catch (error) {
    console.error('[inbox-mail] alert failed', error);
  }
}

/** One claimed event, start to end. Never throws: every outcome ends in finish(). */
async function processOne(event: EmailEvent, schedule: Schedule, db: SupabaseClient): Promise<EmailEvent['status'] | null> {
  let threadId = event.thread_id;
  let messageId = event.message_id;
  try {
    const mail = await getReceivedEmail(event.email_id);
    const receivedAt = isoOrNull(mail.createdAt) ?? event.received_at;

    /* Without knowing our own domains we cannot tell this CRM's mail from another's: wait, keep, alert. */
    const domains = configuredDomains();
    if (!domains.length) throw new Error('INBOX_EMAIL en INBOX_RECEIVE_DOMAINS ontbreken: onbekend voor welk domein dit CRM mail ontvangt');
    if (!addressedToUs(mail, domains)) return finish(db, event, 'ignored', { reason: `ander domein (niet ${domains.join(', ')})` });

    /*
     * Mail "from" our own address is not thrown away: website contact forms
     * and shop notifications are sent from exactly that address with the
     * customer in Reply-To. Then the customer is the sender. Without such a
     * Reply-To it is stored quietly (no notification, no draft).
     */
    const own = ownAddresses();
    const fromUs = own.has(mail.from);
    const replyToOther = fromUs ? (mail.replyTo.find((a) => !own.has(a) && normaliseEmail(a)) ?? null) : null;
    const sender = replyToOther ?? normaliseEmail(mail.from) ?? normaliseEmail(mail.replyTo[0]) ?? 'onbekende-afzender@invalid';
    let automated = fromUs && !replyToOther ? 'eigen afzendadres' : automatedReason(mail);
    /* List-style headers alone never hide a customer or lead we already deal with. */
    if (automated && (automated === 'mailinglijst' || automated.startsWith('precedence')) && (await isKnownContact(sender, db))) automated = null;

    const externalId = `resend:${event.email_id}`;
    let thread: Thread | null = null;
    let created = false;
    let message = await messageByExternalId(externalId, db);

    if (!message) {
      thread = await emailThread({
        email: sender,
        name: mail.fromName,
        subject: cleanSubject(noNul(mail.subject)) || null,
        messageId: mail.messageId,
        references: mail.references,
        reopen: !automated,
      });
      const text = noNul(mail.text);
      const body = stripQuoted(text) || text.trim() || (mail.attachments.length ? '[alleen bijlagen]' : '[geen tekst]');
      const stored = await addMessage(
        thread,
        {
          direction: 'in',
          author: 'customer',
          body,
          external_id: externalId,
          message_id: mail.messageId,
          created_at: receivedAt,
          meta: cleanDeep({
            subject: mail.subject,
            attachments: mail.attachments.map((a) => a.filename),
            to: mail.to,
            /* Which event made this message: a retry after a crash recognises its own work. */
            event_id: event.id,
            ...(automated ? { automated } : {}),
          }),
        },
        db,
        { countUnread: !automated }
      );
      if (stored) {
        created = true;
        message = stored;
        /* Recorded at once, so a crash below still knows this message is this event's own. */
        await db
          .from('inbox_email_events')
          .update({ message_id: stored.id, thread_id: stored.thread_id, rfc_message_id: normaliseMessageId(mail.messageId) })
          .eq('id', event.id);
      } else {
        message = await messageByExternalId(externalId, db);
      }
      if (!message) throw new Error('Bericht opgeslagen maar niet terug te vinden');
    }
    threadId = message.thread_id;
    messageId = message.id;

    /*
     * Notification and assistant draft: at most once, and only for a message
     * this pipeline created (also by an earlier attempt that died before it
     * could write message_id: the message carries meta.event_id). A message
     * the pre-0152 webhook stored has no event_id and was announced back
     * then. A mail older
     * than a day (a backfill) is stored and counted unread, but not announced.
     */
    if (!event.followup_done) {
      const ours = created || event.message_id === message.id || message.meta?.event_id === event.id;
      const fresh = !receivedAt || Date.now() - new Date(receivedAt).getTime() < FOLLOWUP_MAX_AGE_MS;
      const flag = await db.from('inbox_email_events').update({ followup_done: true, message_id: message.id, thread_id: message.thread_id }).eq('id', event.id);
      if (flag.error) throw new Error(`inbox event update: ${flag.error.message}`);
      if (ours && fresh) {
        const t = thread ?? (await getThread(message.thread_id, db));
        const m = message;
        if (t) schedule(() => afterInbound(t, m, { notify: !automated, assistant: !automated }));
      }
    }

    const content = await saveContent(db, message, mail);
    const problems = await storeAttachments(db, mail, message, receivedAt);
    const raw = await storeRaw(db, mail, message, receivedAt, content.raw_status);
    if (raw) problems.push(raw);
    /* The mail is already readable in Gesprekken; a failed copy is retried, not hidden. */
    if (problems.length) throw new Error(problems.join('; '));

    return finish(db, event, 'done', { threadId, messageId });
  } catch (error) {
    const why = errorText(error);
    const retryAfterSeconds = error instanceof ResendApiError && error.status === 429 ? Math.ceil(error.retryAfter ?? 60) : null;
    console.error('[inbox-mail] processing failed', event.email_id, `attempt ${event.attempts}`, why);
    const status = await finish(db, event, 'failed', { error: why, threadId, messageId, retryAfterSeconds });
    if (status === 'dead') await alertOffice(db, { ...event, message_id: messageId }, why, 'dead');
    return status;
  }
}

/**
 * Claims and processes due events until none are left or the time budget is
 * spent. With onlyId it handles just that one (the webhook's own mail).
 */
export async function drainEmailEvents(opts: {
  budgetMs: number;
  onlyId?: string;
  schedule: Schedule;
  db?: SupabaseClient;
}): Promise<Record<string, number>> {
  const db = opts.db ?? admin();
  const started = Date.now();
  const counts: Record<string, number> = {};
  while (Date.now() - started < opts.budgetMs) {
    const { data, error } = await db.rpc('inbox_email_claim', {
      p_limit: 1,
      p_lease_seconds: LEASE_SECONDS,
      p_max_age: MAX_AGE,
      p_id: opts.onlyId ?? null,
    });
    if (error) throw new Error(`inbox claim: ${error.message}`);
    const batch = (data ?? []) as EmailEvent[];
    if (!batch.length) break;
    for (const event of batch) {
      const status = (await processOne(event, opts.schedule, db)) ?? 'unknown';
      counts[status] = (counts[status] ?? 0) + 1;
    }
    if (opts.onlyId) break;
  }
  return counts;
}

/* ── Reconciliation ─────────────────────────────────────────────────────── */

async function listSince(since: Date): Promise<{ items: ReceivedListItem[]; truncated: boolean }> {
  const out: ReceivedListItem[] = [];
  let after: string | undefined;
  let startDate: string | undefined = since.toISOString();
  const MAX_PAGES = 50;
  for (let page = 0; page < MAX_PAGES; page++) {
    let result: Awaited<ReturnType<typeof listReceivedEmails>>;
    try {
      result = await listReceivedEmails({ after, limit: 100, startDate });
    } catch (error) {
      /* An API that does not know start_date yet: page by date ourselves instead. */
      if (startDate && error instanceof ResendApiError && (error.status === 400 || error.status === 422)) {
        startDate = undefined;
        page--;
        continue;
      }
      throw error;
    }
    let older = false;
    for (const item of result.data) {
      if (item.created_at && new Date(item.created_at) < since) {
        older = true;
        continue;
      }
      out.push(item);
    }
    if (!result.hasMore || older || !result.data.length) return { items: out, truncated: false };
    after = result.data[result.data.length - 1].id;
  }
  /* 5,000 mails in the window: the rest is not lost (Resend keeps it), but this run did not see it. Say so. */
  return { items: out, truncated: true };
}

/**
 * Lists what Resend received in the last `hours` and records every mail we
 * have no event for. Whether the webhook is failing is judged separately
 * (checkWebhookDelivery), on mails the webhook never delivered.
 */
export async function reconcileReceived(opts: { hours: number; db?: SupabaseClient }): Promise<{ listed: number; added: number; truncated: boolean }> {
  const db = opts.db ?? admin();
  const hours = Math.min(MAX_RECONCILE_HOURS, Math.max(1, opts.hours));
  const listed = await listSince(new Date(Date.now() - hours * 3_600_000));
  const items = listed.items.filter((i) => isResendId(i.id));
  if (!items.length) return { listed: 0, added: 0, truncated: listed.truncated };

  const known = new Set<string>();
  const storedBefore = new Set<string>();
  for (let i = 0; i < items.length; i += 100) {
    const ids = items.slice(i, i + 100).map((x) => x.id);
    const ev = await db.from('inbox_email_events').select('email_id').eq('provider', 'resend').in('email_id', ids);
    if (ev.error) throw new Error(`inbox reconcile read: ${ev.error.message}`);
    for (const r of ev.data ?? []) known.add(String(r.email_id));
    /* Stored by the pre-0152 webhook: delivered, so not evidence of a failing webhook. */
    const msg = await db.from('inbox_messages').select('external_id').in('external_id', ids.filter((id) => !known.has(id)).map((id) => `resend:${id}`));
    if (msg.error) throw new Error(`inbox reconcile read: ${msg.error.message}`);
    for (const r of msg.data ?? []) storedBefore.add(String(r.external_id).replace(/^resend:/, ''));
  }

  let added = 0;
  for (const item of items) {
    if (known.has(item.id)) continue;
    const rec = await recordEmailEvent(
      { emailId: item.id, source: 'reconcile', envelope: item, receivedAt: item.created_at, deliveredBefore: storedBefore.has(item.id) },
      db
    );
    if (rec.created) added++;
  }
  return { listed: items.length, added, truncated: listed.truncated };
}

/* ── Monitoring: who watches the watcher ────────────────────────────────── */

/** Records that a check ran (and whether it went well). */
export async function beat(key: string, ok: boolean, detail: Record<string, unknown> = {}, db: SupabaseClient = admin()) {
  const now = new Date().toISOString();
  const row: Record<string, unknown> = { key, last_run_at: now, detail: cleanDeep(detail), updated_at: now };
  if (ok) row.last_ok_at = now;
  const r = await db.from('inbox_email_monitor').upsert(row, { onConflict: 'key' });
  if (r.error) console.error('[inbox-mail] heartbeat failed', key, r.error.message);
}

/** An alert for a condition (not a single mail), at most once per `everyHours`, and marked only when delivered. */
async function conditionAlert(db: SupabaseClient, key: string, text: string, everyHours: number): Promise<boolean> {
  const row = await db.from('inbox_email_monitor').select('last_alert_at').eq('key', key).maybeSingle();
  const last = row.data?.last_alert_at ? new Date(String(row.data.last_alert_at)).getTime() : 0;
  if (Date.now() - last < everyHours * 3_600_000) return false;
  const delivered = await tellOffice(text).catch(() => 0);
  if (delivered > 0) {
    const now = new Date().toISOString();
    await db.from('inbox_email_monitor').upsert({ key, last_alert_at: now, updated_at: now }, { onConflict: 'key' });
  }
  return delivered > 0;
}

/**
 * Health of the whole intake, run at the end of every cron call:
 *   - per-mail alerts: a mail failing for a while (once), a mail given up (once);
 *   - the webhook: mails only the reconciliation found, older than 15 minutes;
 *   - configuration: no domain to receive for;
 *   - the 10-minute caller: checked from the daily caller.
 */
export async function intakeHealth(opts: { caller: 'pg_cron' | 'vercel' | 'manual' }, db: SupabaseClient = admin()) {
  const COLS =
    'id, provider, email_id, rfc_message_id, source, webhook_seen_at, status, attempts, last_error, envelope, warned_at, dead_alerted_at, thread_id, message_id, followup_done, svix_id, received_at, created_at';
  const now = Date.now();

  /* Exact counts, so a pile of old rows never hides how many are open. */
  const counts = { pending: 0, processing: 0, failed: 0, dead: 0 };
  for (const status of Object.keys(counts) as (keyof typeof counts)[]) {
    const c = await db.from('inbox_email_events').select('id', { count: 'exact', head: true }).eq('status', status);
    if (c.error) throw new Error(`inbox health: ${c.error.message}`);
    counts[status] = c.count ?? 0;
  }

  /* Only rows that still need an alert are read: old, already-reported dead rows never crowd out new ones. */
  const toAlert = await Promise.all([
    db.from('inbox_email_events').select(COLS).eq('status', 'dead').is('dead_alerted_at', null).order('created_at').limit(100),
    db.from('inbox_email_events').select(COLS).eq('status', 'failed').gte('attempts', 4).is('warned_at', null).order('created_at').limit(100),
    /* A worker killed on every run (too big, too slow) never reaches 'failed': its lease just keeps running out. */
    db
      .from('inbox_email_events')
      .select(COLS)
      .eq('status', 'processing')
      .lt('locked_until', new Date(now).toISOString())
      .gte('attempts', 3)
      .is('warned_at', null)
      .order('created_at')
      .limit(100),
  ]);
  for (const [i, q] of toAlert.entries()) {
    if (q.error) throw new Error(`inbox health: ${q.error.message}`);
    for (const r of (q.data ?? []) as EmailEvent[]) {
      if (i === 0) await alertOffice(db, r, r.last_error ?? 'onbekende fout', 'dead');
      else await alertOffice(db, r, r.last_error ?? 'verwerking telkens afgebroken (te groot of te traag?)', 'warn');
    }
  }

  const alerts: string[] = [];

  /*
   * The webhook. Suspect only when mails that only the reconciliation brought
   * in are NEWER than the last webhook delivery: a working webhook silences
   * this at once. Mails received before this intake existed (the first event)
   * never count: the pre-0152 webhook did deliver them, it just did not keep
   * automated ones.
   */
  const [lastHook, firstEvent] = await Promise.all([
    db.from('inbox_email_events').select('webhook_seen_at').not('webhook_seen_at', 'is', null).order('webhook_seen_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('inbox_email_events').select('created_at').order('created_at', { ascending: true }).limit(1).maybeSingle(),
  ]);
  const floor = Math.max(
    now - 48 * 3_600_000,
    lastHook.data?.webhook_seen_at ? new Date(String(lastHook.data.webhook_seen_at)).getTime() : 0,
    firstEvent.data?.created_at ? new Date(String(firstEvent.data.created_at)).getTime() : now
  );
  let webhookMissing = 0;
  if (floor < now - WEBHOOK_GRACE_MS) {
    const missing = await db
      .from('inbox_email_events')
      .select('id', { count: 'exact', head: true })
      .eq('provider', 'resend')
      .is('webhook_seen_at', null)
      .lt('received_at', new Date(now - WEBHOOK_GRACE_MS).toISOString())
      .gt('received_at', new Date(floor).toISOString());
    webhookMissing = missing.count ?? 0;
  }
  if (webhookMissing > 0) {
    alerts.push('webhook-missing');
    await conditionAlert(
      db,
      'webhook-missing',
      `🔌 ${b(webhookMissing)} e-mail(s) kwamen NIET via de Resend-webhook binnen; de controle heeft ze alsnog opgehaald (tot 10 min vertraging). Zet in Resend → Webhooks het endpoint weer aan en controleer RESEND_WEBHOOK_SECRET.\n${inboxLink()}`,
      6
    );
  }

  /* Configuration. */
  if (!configuredDomains().length) {
    alerts.push('config-domains');
    await conditionAlert(db, 'config-domains', '⚙️ E-mail wordt bewaard maar niet verwerkt: zet INBOX_EMAIL (of INBOX_RECEIVE_DOMAINS) in Vercel en redeploy.', 6);
  }

  /* The 10-minute caller, judged from the daily one. */
  if (opts.caller === 'vercel') {
    const pg = await db.from('inbox_email_monitor').select('last_run_at').eq('key', 'cron:pg_cron').maybeSingle();
    const lastPg = pg.data?.last_run_at ? new Date(String(pg.data.last_run_at)).getTime() : 0;
    if (now - lastPg > 30 * 60_000) {
      alerts.push('pg-cron-silent');
      await conditionAlert(
        db,
        'pg-cron-silent',
        '⏱ De 10-minutencontrole van de e-mail draait niet (alleen deze dagelijkse). Missende mails worden dan pas na een dag opgehaald. Zet de vault-secrets inbox_email_cron_url en inbox_email_cron_key (docs/inbox.md §3b) en controleer CRON_SECRET.',
        20
      );
    }
  }

  const last = await db.from('inbox_email_events').select('received_at, created_at').order('created_at', { ascending: false }).limit(1).maybeSingle();
  return {
    ...counts,
    webhookMissing,
    alerts,
    lastReceivedAt: (last.data?.received_at as string | null) ?? (last.data?.created_at as string | null) ?? null,
  };
}
