/*
 * A website form submission (Contact Form 7 on the WooCommerce shops) read as
 * a person and a message. Pure: no database, no Next, so tests/unit can import
 * it.
 *
 * Contact Form 7 names its fields after their type and a number (text-572,
 * email-352, textarea-213), so the name alone rarely says what a field is.
 * Three steps, each only for what the step before left open:
 *   1. the map given on the webhook URL (?name=text-572&subject=text-573)
 *   2. what the field name says (email-*, tel-*, textarea-*, *bedrijf*, your-name)
 *   3. what is left: a value that is an e-mail address or a phone number, then
 *      the first plain text field as the name and the second as the subject
 */

export const FORM_ROLES = ['name', 'email', 'phone', 'company', 'subject', 'message', 'kenteken'] as const;
export type FormRole = (typeof FORM_ROLES)[number];
export type FormMap = Partial<Record<FormRole, string>>;

export interface FormLead {
  name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
  subject: string | null;
  message: string | null;
  kenteken: string | null;
  /** Every other filled field, under the form's own field name. */
  extra: Record<string, string>;
}

const MAX: Record<FormRole, number> = { name: 120, email: 160, phone: 40, company: 120, subject: 120, message: 4000, kenteken: 12 };
const MAX_FIELDS = 40;
const FIELD_NAME = /^[A-Za-z0-9_[\]-]{1,60}$/;
/** Never part of a submission: the form plugin's own fields and captcha tokens. */
const INTERNAL = /^(_|g-recaptcha|cf-turnstile|h-captcha|recaptcha|wpcf7|action$|form_id$|nonce)/i;
const EMAIL = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;
const PHONE = /^[+(]?[\d\s().\/-]{8,22}$/;

const BY_NAME: [FormRole, RegExp][] = [
  ['email', /e-?mail/i],
  ['phone', /^tel|phone|telefoon|mobiel|gsm/i],
  ['kenteken', /kenteken|nummerplaat|license|plate/i],
  ['company', /bedrijf|company|firma|organisat/i],
  ['subject', /subject|onderwerp/i],
  ['message', /message|bericht|vraag|opmerking|comment|textarea/i],
  ['name', /(^|[-_])(name|naam)($|[-_])|fullname|voornaam|achternaam/i],
];

/** The field map from the webhook URL: only known roles, only plausible field names. */
export function readFormMap(params: URLSearchParams): FormMap {
  const map: FormMap = {};
  for (const role of FORM_ROLES) {
    const value = params.get(role)?.trim();
    if (value && FIELD_NAME.test(value)) map[role] = value;
  }
  return map;
}

/** Filled, printable fields in the form's own order; internals dropped. */
function usable(fields: unknown): [string, string][] {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return [];
  const out: [string, string][] = [];
  for (const [key, raw] of Object.entries(fields as Record<string, unknown>)) {
    if (out.length >= MAX_FIELDS) break;
    if (!FIELD_NAME.test(key) || INTERNAL.test(key)) continue;
    const parts = Array.isArray(raw) ? raw : [raw];
    const text = parts.filter((part) => typeof part === 'string' || typeof part === 'number').map(String).join(', ')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, 4000);
    if (text) out.push([key, text]);
  }
  return out;
}

export function mapFormFields(fields: unknown, map: FormMap = {}): FormLead {
  const entries = usable(fields);
  const taken = new Set<string>();
  const found: Partial<Record<FormRole, string>> = {};
  const take = (role: FormRole, entry: [string, string] | undefined) => {
    if (!entry || found[role] !== undefined || taken.has(entry[0])) return;
    found[role] = entry[1];
    taken.add(entry[0]);
  };
  const free = () => entries.filter(([key]) => !taken.has(key));

  // 1. the explicit map
  for (const role of FORM_ROLES) if (map[role]) take(role, entries.find(([key]) => key === map[role]));
  // 2. the field name
  for (const [role, pattern] of BY_NAME) take(role, free().find(([key]) => pattern.test(key)));
  // 3. the value, then the position
  take('email', free().find(([, value]) => EMAIL.test(value)));
  take('phone', free().find(([, value]) => PHONE.test(value) && value.replace(/\D/g, '').length >= 9));
  const plain = () => free().filter(([key, value]) => /^(text|your)/i.test(key) && value.length <= 200);
  take('name', plain()[0]);
  take('subject', plain()[0]);
  take('message', free().find(([, value]) => value.length > 200));

  const cut = (role: FormRole) => found[role]?.slice(0, MAX[role]).trim() || null;
  const email = cut('email')?.toLowerCase() ?? null;
  const kenteken = cut('kenteken')?.toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
  const extra: Record<string, string> = {};
  for (const [key, value] of free()) extra[key] = value.slice(0, 500);
  // An address that is not one stays visible instead of being stored as the e-mail.
  if (email && !EMAIL.test(email)) extra['e-mail (ongeldig)'] = email;
  return {
    name: cut('name'), email: email && EMAIL.test(email) ? email : null, phone: cut('phone'), company: cut('company'),
    subject: cut('subject'), message: cut('message'), kenteken, extra,
  };
}

/** True when there is somebody to answer or something to read. */
export const formLeadUsable = (lead: FormLead) => !!(lead.email || lead.phone || lead.message);
