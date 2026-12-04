/*
 * Pure helpers for received e-mail (0152): turning Resend's JSON into a
 * ReceivedEmail, and naming the files we copy into storage. No network, no
 * database, no path aliases and no `server-only`, so plain `node --test` can
 * import this file (tests/unit/inbox-email-parse.test.mjs).
 */

export interface ReceivedAttachment {
  /** Resend's attachment id (empty when Resend did not give one). */
  id: string;
  filename: string;
  content_type: string | null;
  size: number | null;
  content_id: string | null;
  content_disposition: string | null;
}

export interface ReceivedEmail {
  id: string;
  from: string;
  fromName: string | null;
  to: string[];
  cc: string[];
  replyTo: string[];
  /** The envelope recipients (the forwarding target), not the To: header. */
  receivedFor: string[];
  subject: string;
  /** Plain text: the text part, or the HTML part made readable when there is none. */
  text: string;
  html: string | null;
  messageId: string | null;
  references: string[];
  headers: Record<string, string>;
  authentication: Record<string, unknown> | null;
  /** Signed link to the original .eml, valid about an hour. */
  rawUrl: string | null;
  createdAt: string | null;
  attachments: ReceivedAttachment[];
}

export const parseAddress = (raw: string): { email: string; name: string | null } => {
  const m = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { email: m[2].trim().toLowerCase(), name: m[1].trim() || null };
  return { email: raw.trim().toLowerCase(), name: null };
};

const messageIds = (value: string | undefined) => (value ? value.match(/<[^>]+>/g) ?? [] : []);

/** Very small HTML → text for mails without a text part. */
export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>|<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** A list of addresses, whatever shape Resend used (array, comma string, "Name <a@b>"). */
function addresses(v: unknown): string[] {
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
  return [...new Set(items.map((x) => (typeof x === 'string' ? parseAddress(x).email : '')).filter((x) => x.includes('@')))];
}

/** Resend's GET /emails/receiving/{id} response → ReceivedEmail. */
export function parseReceivedEmail(j: Record<string, unknown>, fallbackId: string): ReceivedEmail {
  const headers: Record<string, string> = {};
  const rawHeaders = j.headers;
  if (Array.isArray(rawHeaders)) {
    for (const h of rawHeaders as { name?: string; value?: string }[]) if (h?.name) headers[h.name.toLowerCase()] = String(h.value ?? '');
  } else if (rawHeaders && typeof rawHeaders === 'object') {
    for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) headers[k.toLowerCase()] = Array.isArray(v) ? v.map(String).join(', ') : String(v ?? '');
  }
  const from = parseAddress(String(headers['from'] || j.from || ''));
  const html = str(j.html);
  const text = str(j.text) ?? (html ? htmlToText(html) : '');
  const raw = j.raw && typeof j.raw === 'object' ? (j.raw as Record<string, unknown>) : null;
  const auth = j.authentication && typeof j.authentication === 'object' ? (j.authentication as Record<string, unknown>) : null;
  return {
    id: String(j.id ?? fallbackId),
    from: from.email,
    fromName: from.name,
    to: addresses(j.to),
    cc: addresses(j.cc),
    replyTo: addresses(j.reply_to),
    receivedFor: addresses(j.received_for),
    subject: String(j.subject ?? ''),
    text,
    html,
    messageId: str(j.message_id) ?? str(headers['message-id']),
    references: [...messageIds(headers['in-reply-to']), ...messageIds(headers['references'])],
    headers,
    authentication: auth,
    rawUrl: str(raw?.download_url),
    createdAt: str(j.created_at),
    attachments: parseAttachments(j.attachments),
  };
}

export function parseAttachments(v: unknown): ReceivedAttachment[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((a): a is Record<string, unknown> => Boolean(a) && typeof a === 'object')
    .map((a) => ({
      id: String(a.id ?? ''),
      filename: String(a.filename ?? a.name ?? 'bijlage'),
      content_type: str(a.content_type),
      size: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : null,
      content_id: str(a.content_id),
      content_disposition: str(a.content_disposition),
    }));
}

/** Resend ids are UUID-like; anything else in a webhook is refused before it reaches a URL. */
export const isResendId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-z-]{8,64}$/i.test(id);

/** A file name that is safe as one storage path segment, keeping the extension. */
export function safeFileName(name: string | null | undefined): string {
  const base = String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[._]+/, '')
    .replace(/_{2,}/g, '_');
  if (!base) return 'bijlage';
  if (base.length <= 120) return base;
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 && base.length - dot <= 12 ? base.slice(dot) : '';
  return base.slice(0, 120 - ext.length) + ext;
}

/** email/<yyyy>/<mm>/<email id>/…: one folder per mail, dated by when Resend received it. */
export function emailFolder(emailId: string, receivedAt: string | null | undefined): string {
  const d = receivedAt ? new Date(receivedAt) : new Date();
  const when = Number.isNaN(d.getTime()) ? new Date() : d;
  const yyyy = String(when.getUTCFullYear());
  const mm = String(when.getUTCMonth() + 1).padStart(2, '0');
  return `email/${yyyy}/${mm}/${safeFileName(emailId)}`;
}

export const attachmentPath = (emailId: string, receivedAt: string | null | undefined, attachmentId: string, filename: string) =>
  `${emailFolder(emailId, receivedAt)}/${safeFileName(attachmentId || 'x')}-${safeFileName(filename)}`;

export const rawPath = (emailId: string, receivedAt: string | null | undefined) => `${emailFolder(emailId, receivedAt)}/original.eml`;

/**
 * Types a browser would render: stored as a download, so a signed link to a
 * customer's attachment can never run as a page.
 */
export function storageContentType(contentType: string | null | undefined): string {
  const t = (contentType ?? '').toLowerCase().split(';')[0].trim();
  if (!t || /html|svg|xml|javascript|ecmascript/.test(t)) return 'application/octet-stream';
  return t;
}

/** Strip "Re:", "Fwd:", "AW:", "WG:" (any number, any mix) from the front of a subject. */
export function cleanSubject(subject: string): string {
  let s = subject.trim();
  for (let i = 0; i < 10; i++) {
    const next = s.replace(/^\s*(re|fwd?|aw|wg|antw|doorst)\s*(\[\d+\])?\s*:\s*/i, '');
    if (next === s) break;
    s = next;
  }
  return s.trim();
}

/**
 * The domains this CRM receives mail for. INBOX_RECEIVE_DOMAINS when set
 * ("in.keyforcars.nl,keyforcars.nl"), otherwise the domain of INBOX_EMAIL (the
 * forwarding target). Empty means we cannot tell, and the caller must not
 * guess: two CRMs on one Resend team would otherwise store each other's mail.
 */
export function receiveDomains(setting: string | undefined, inboxEmail: string | undefined): string[] {
  const explicit = (setting ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
  if (explicit.length) return explicit;
  const own = (inboxEmail ?? '').trim().toLowerCase();
  const at = own.lastIndexOf('@');
  return at > 0 && at < own.length - 1 ? [own.slice(at + 1)] : [];
}

/** Whether the envelope, To or Cc names one of our domains. A forwarded mail keeps the customer's To:, so the envelope counts. */
export function addressedToUs(mail: Pick<ReceivedEmail, 'to' | 'cc' | 'receivedFor'>, domains: string[]): boolean {
  const all = [...mail.receivedFor, ...mail.to, ...mail.cc];
  return all.some((a) => domains.some((d) => a.endsWith(`@${d}`)));
}

/** RFC Message-ID as a key: lower case, no angle brackets or spaces. Null when there is none. */
export function normaliseMessageId(raw: string | null | undefined): string | null {
  const v = String(raw ?? '').trim().replace(/^<|>$/g, '').trim().toLowerCase();
  return v && v.includes('@') && !/\s/.test(v) ? v : null;
}
