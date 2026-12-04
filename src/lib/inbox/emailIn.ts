import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { parseAttachments, parseReceivedEmail, type ReceivedAttachment, type ReceivedEmail } from './emailParse.ts';

export type { ReceivedAttachment, ReceivedEmail } from './emailParse.ts';

/*
 * Inbound e-mail through Resend (the provider we already send with).
 *
 * The mailbox itself stays where it is (Google Workspace for Autosleutel24,
 * ixlhosting for KeyForCars): info@ keeps working exactly as now. A forwarding
 * rule copies each incoming mail to the CRM address (INBOX_EMAIL, on a
 * subdomain whose MX points at Resend), Resend posts an `email.received`
 * webhook, and the body is fetched here. Turning this off is deleting one
 * forwarding rule.
 *
 * Every Resend call below THROWS on failure (ResendApiError) instead of
 * returning null: the caller (emailIntake.ts) must know a mail was not read,
 * so it can retry it rather than lose it.
 *
 * Env: RESEND_API_KEY, RESEND_WEBHOOK_SECRET (whsec_… from the Resend webhook
 * page), INBOX_EMAIL (the forwarding target, e.g. crm@in.keyforcars.nl).
 */

const TOLERANCE_SECS = 5 * 60;
const API = 'https://api.resend.com';

/** Svix signature as Resend sends it: HMAC-SHA256 of "id.timestamp.body" with the base64 part of whsec_. */
export function verifySvix(rawBody: string, headers: Headers, secret: string | undefined): boolean {
  if (!secret) return false;
  const id = headers.get('svix-id');
  const ts = headers.get('svix-timestamp');
  const sigs = headers.get('svix-signature');
  if (!id || !ts || !sigs) return false;
  const age = Math.abs(Date.now() / 1000 - Number(ts));
  if (!Number.isFinite(age) || age > TOLERANCE_SECS) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${ts}.${rawBody}`).digest();
  return sigs.split(' ').some((part) => {
    const [version, value] = part.split(',');
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/**
 * The part the customer typed, without the quoted history under it. Gmail and
 * Outlook both introduce the quote with a line we can recognise; failing that,
 * the first run of `>` lines ends the new text.
 */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) break;
    if (/^(Op|On) .{3,160}\b(schreef|wrote)\b.*:\s*$/.test(line.trim())) break;
    if (/^-{2,}\s*(Original|Oorspronkelijk)/i.test(line.trim())) break;
    if (/^(From|Van):\s.+$/.test(line.trim()) && out.length) break;
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Why a mail looks automated (bounce, out-of-office, newsletter, robot), or
 * null for a person. Since 0152 such mails are STORED, without a notification,
 * an unread count or an assistant draft; they are no longer thrown away.
 */
export function automatedReason(mail: Pick<ReceivedEmail, 'from' | 'headers' | 'subject'>): string | null {
  const h = mail.headers;
  const auto = (h['auto-submitted'] ?? '').toLowerCase();
  if (auto && auto !== 'no') return `auto-submitted: ${auto}`;
  /* Not X-Auto-Response-Suppress: Outlook/Exchange put it on ordinary mail from people. */
  if (/bulk|list|junk|auto_reply/i.test(h['precedence'] ?? '')) return `precedence: ${h['precedence']}`;
  if (h['list-id'] || h['list-unsubscribe']) return 'mailinglijst';
  if (/^(mailer-daemon|postmaster|no-?reply|noreply)@/i.test(mail.from)) return 'robotafzender';
  if (/^(automatisch antwoord|automatic reply|out of office|afwezig)/i.test(mail.subject)) return 'afwezigheidsbericht';
  return null;
}

export const isAutomated = (mail: Pick<ReceivedEmail, 'from' | 'headers' | 'subject'>): boolean => automatedReason(mail) !== null;

/* ── Resend API ─────────────────────────────────────────────────────────── */

export class ResendApiError extends Error {
  readonly status: number;
  /* Seconds Resend asked us to wait (429 Retry-After), when it said. */
  readonly retryAfter: number | null;
  constructor(message: string, status: number, retryAfter: number | null = null) {
    super(message);
    this.name = 'ResendApiError';
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

async function resendGet(path: string): Promise<Record<string, unknown>> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new ResendApiError('RESEND_API_KEY ontbreekt', 0);
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
      cache: 'no-store',
    });
  } catch (error) {
    throw new ResendApiError(`Resend onbereikbaar: ${error instanceof Error ? error.message : String(error)}`, 0);
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 300);
    const wait = Number(res.headers.get('retry-after') ?? res.headers.get('ratelimit-reset') ?? '');
    throw new ResendApiError(`Resend ${res.status} op ${path.split('?')[0]}: ${body}`, res.status, Number.isFinite(wait) && wait > 0 ? wait : null);
  }
  return (await res.json()) as Record<string, unknown>;
}

/** The full received mail. Throws when Resend cannot give it (the caller retries). */
export async function getReceivedEmail(id: string): Promise<ReceivedEmail> {
  return parseReceivedEmail(await resendGet(`/emails/receiving/${encodeURIComponent(id)}`), id);
}

export interface ReceivedListItem {
  id: string;
  created_at: string | null;
  from: string | null;
  to: string[];
  subject: string | null;
  message_id: string | null;
}

/** One page of GET /emails/receiving (newest first), envelope only. */
export async function listReceivedEmails(opts: { after?: string; limit?: number; startDate?: string }): Promise<{ data: ReceivedListItem[]; hasMore: boolean }> {
  const q = new URLSearchParams({ limit: String(Math.min(100, Math.max(1, opts.limit ?? 100))) });
  if (opts.after) q.set('after', opts.after);
  if (opts.startDate) q.set('start_date', opts.startDate);
  const j = await resendGet(`/emails/receiving?${q}`);
  const data = Array.isArray(j.data) ? (j.data as Record<string, unknown>[]) : [];
  return {
    hasMore: j.has_more === true,
    data: data
      .filter((d) => typeof d.id === 'string')
      .map((d) => ({
        id: String(d.id),
        created_at: typeof d.created_at === 'string' ? d.created_at : null,
        from: typeof d.from === 'string' ? d.from : null,
        to: Array.isArray(d.to) ? d.to.map(String) : [],
        subject: typeof d.subject === 'string' ? d.subject : null,
        message_id: typeof d.message_id === 'string' ? d.message_id : null,
      })),
  };
}

export interface AttachmentDownload extends ReceivedAttachment {
  download_url: string | null;
}

/** Every attachment of a received mail, each with a fresh signed download link (valid about an hour). */
export async function listReceivedAttachments(emailId: string): Promise<AttachmentDownload[]> {
  const out: AttachmentDownload[] = [];
  let after: string | undefined;
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({ limit: '100' });
    if (after) q.set('after', after);
    const j = await resendGet(`/emails/receiving/${encodeURIComponent(emailId)}/attachments?${q}`);
    const raw = Array.isArray(j.data) ? (j.data as Record<string, unknown>[]) : [];
    const parsed = parseAttachments(raw);
    raw.forEach((r, i) => out.push({ ...parsed[i], download_url: typeof r.download_url === 'string' ? r.download_url : null }));
    if (j.has_more !== true || !raw.length) break;
    after = String(raw[raw.length - 1].id ?? '');
    if (!after) break;
  }
  return out;
}

/**
 * Downloads a signed Resend link. Only https, at most maxBytes (checked on the
 * header and on the body), so a wrong or hostile link cannot fill memory.
 */
export async function downloadSigned(url: string, maxBytes: number): Promise<{ bytes: Uint8Array; contentType: string | null }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ResendApiError('Ongeldige downloadlink', 0);
  }
  if (parsed.protocol !== 'https:') throw new ResendApiError('Downloadlink is geen https', 0);
  /* The link comes from the authenticated Resend API, but never let it point inside a network. */
  if (/^(localhost|.*\.local|.*\.internal|\d{1,3}(\.\d{1,3}){3}|\[.*\])$/i.test(parsed.hostname)) {
    throw new ResendApiError(`Downloadlink naar een intern adres geweigerd (${parsed.hostname})`, 0);
  }
  let res: Response;
  try {
    res = await fetch(parsed, { signal: AbortSignal.timeout(60_000), cache: 'no-store' });
  } catch (error) {
    throw new ResendApiError(`Download mislukt: ${error instanceof Error ? error.message : String(error)}`, 0);
  }
  if (!res.ok) throw new ResendApiError(`Download ${res.status}`, res.status);
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) throw new TooLargeError(declared);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw new TooLargeError(bytes.byteLength);
  return { bytes, contentType: res.headers.get('content-type') };
}

export class TooLargeError extends Error {
  readonly size: number;
  constructor(size: number) {
    super(`Bestand te groot (${Math.round(size / 1024 / 1024)} MB)`);
    this.name = 'TooLargeError';
    this.size = size;
  }
}
