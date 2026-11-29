/*
 * KeyForCars werkplaats price list: which row answers a question (migration 0148).
 *
 * Pure on purpose: the agent endpoint, the office screen and the tests all use
 * this one rule, so the office sees exactly what the agent would say.
 *
 * A row may leave the kind of key, the make, the model and the years open.
 * The most specific row that fits wins. When the question leaves something
 * open that a row could decide on, the answer is "ask that first" instead of a
 * price: a caller who has not said "keyless" must never hear the price of a
 * plain key.
 */

export const KEY_TYPES = ['zonder_afstandsbediening', 'met_afstandsbediening', 'keyless'] as const;
export type KeyType = (typeof KEY_TYPES)[number];
export const PRICE_STATUSES = ['voorstel', 'bevestigd', 'vervallen'] as const;
export type PriceStatus = (typeof PRICE_STATUSES)[number];
export type PriceKind = 'vast' | 'vanaf';

export interface PriceRow {
  id: string; service_code: string; key_type: KeyType | null; make: string | null; model: string | null;
  from_year: number | null; to_year: number | null; price_cents: number; price_kind: PriceKind;
  vat_included: boolean | null; status: PriceStatus; note: string | null; evidence: string | null;
}
export interface PriceQuestion { serviceCode: string; keyType: KeyType | null; make: string | null; model: string | null; year: number | null }
export type MissingPart = 'key_type' | 'make' | 'model' | 'year';
export type PriceAnswer =
  | { result: 'price'; row: PriceRow }
  | { result: 'need_info'; missing: MissingPart[]; keyTypes: KeyType[] }
  | { result: 'no_price' };

/* ── Reading what was said ────────────────────────────────────────────── */

const plain = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const words = (text: string) => plain(text).split(' ').filter(Boolean);

const MAKE_ALIASES: Record<string, string> = {
  vw: 'volkswagen', 'mercedes benz': 'mercedes', benz: 'mercedes', merc: 'mercedes', alfa: 'alfa romeo',
  landrover: 'land rover', 'range rover': 'land rover', 'bmw mini': 'mini', 'mini cooper': 'mini', chevy: 'chevrolet',
};
/** "VW", "Volkswagen" and "Mercedes-Benz", "mercedes" compare equal. */
export const makeKey = (make: string): string => { const p = plain(make); return MAKE_ALIASES[p] ?? p; };

/** How a make or model is compared: "C-Klasse" and "c klasse" are the same. */
export const carKey = (name: string): string => plain(name);

/** A row for "Golf" also covers "Golf 7"; a row for "C" does not cover "CLA". */
const coversModel = (rowModel: string, asked: string[]) => words(rowModel).every((w) => asked.includes(w));

const NOT = '(?:zonder|geen|niet|no|not|without)';
const KEYLESS = '(?:keyless|smart ?key|hands ?free|startknop|start ?stop|push ?start)';
const REMOTE = '(?:ab|afstandsbediening|remote|knoppen|knopjes|buttons)';

/** The kind of key from its code or from how a customer or agent puts it. */
export function keyTypeFrom(input: unknown): KeyType | null {
  if (typeof input !== 'string') return null;
  let said = plain(input);
  if (!said) return null;
  const code = said.replaceAll(' ', '_') as KeyType;
  if (KEY_TYPES.includes(code)) return code;
  // "geen keyless, wel afstandsbediening" is not a keyless key.
  said = said.replace(new RegExp(`\\b${NOT} ${KEYLESS}\\b`, 'g'), ' ').replace(/\s+/g, ' ').trim();
  if (new RegExp(`\\b${KEYLESS}\\b`).test(said)) return 'keyless';
  // "geen idee" says nothing about the key: a "no" only counts next to the remote.
  if (new RegExp(`\\b${NOT} (?:een |a )?${REMOTE}\\b`).test(said) || /^(zonder|without)$/.test(said)
    || /\b(contactsleutel|gewone sleutel|alleen (een )?sleutel|transponder)\b/.test(said)) return 'zonder_afstandsbediening';
  if (new RegExp(`\\b${REMOTE}\\b`).test(said) || /^(met|with)$/.test(said) || /\bklapsleutel\b/.test(said)) return 'met_afstandsbediening';
  return null;
}

/* ── The rule ─────────────────────────────────────────────────────────── */

const specificity = (r: PriceRow) => (r.model ? 8 : 0) + (r.make ? 4 : 0) + (r.key_type ? 2 : 0) + (r.from_year != null || r.to_year != null ? 1 : 0);
const span = (r: PriceRow) => (r.to_year ?? 2100) - (r.from_year ?? 1950);
/** "Golf Plus" says more about the car than "Golf": between two model rows that fit, the longer name wins. */
const modelWords = (r: PriceRow) => (r.model ? words(r.model).length : 0);

/**
 * `rows` are the rows the caller may use: the agent passes confirmed rows only.
 * Retired rows never count.
 */
export function pickPrice(rows: PriceRow[], q: PriceQuestion): PriceAnswer {
  const make = q.make ? makeKey(q.make) : null;
  const model = q.model ? words(q.model) : null;
  // Rows that fit everything the question does say.
  const possible = rows.filter((r) => r.service_code === q.serviceCode && r.status !== 'vervallen'
    && (!r.key_type || !q.keyType || r.key_type === q.keyType)
    && (!r.make || !make || makeKey(r.make) === make)
    && (!r.model || !model || coversModel(r.model, model))
    && (q.year == null || ((r.from_year == null || q.year >= r.from_year) && (r.to_year == null || q.year <= r.to_year))));

  const missing: MissingPart[] = [];
  if (!q.keyType && possible.some((r) => r.key_type)) missing.push('key_type');
  if (!make && possible.some((r) => r.make)) missing.push('make');
  if (!model && possible.some((r) => r.model)) missing.push('model');
  if (q.year == null && possible.some((r) => r.from_year != null || r.to_year != null)) missing.push('year');
  if (missing.length) {
    return { result: 'need_info', missing, keyTypes: KEY_TYPES.filter((k) => possible.some((r) => r.key_type === k)) };
  }
  if (!possible.length) return { result: 'no_price' };
  const [row] = [...possible].sort((a, b) => specificity(b) - specificity(a) || modelWords(b) - modelWords(a) || span(a) - span(b) || a.id.localeCompare(b.id));
  return { result: 'price', row };
}

/* ── Saying a price ───────────────────────────────────────────────────── */

export function euros(cents: number, english = false): string {
  const whole = Math.trunc(cents / 100);
  const rest = cents % 100;
  return rest ? `${whole}${english ? '.' : ','}${String(rest).padStart(2, '0')}` : String(whole);
}

/** "€ 135 inclusief btw", "vanaf € 165 exclusief btw". Without a VAT answer the sentence leaves VAT out. */
export function priceSentence(row: Pick<PriceRow, 'price_cents' | 'price_kind' | 'vat_included'>, english = false): string {
  const from = row.price_kind === 'vanaf' ? (english ? 'from ' : 'vanaf ') : '';
  const vat = row.vat_included == null ? ''
    : english ? (row.vat_included ? ' including VAT' : ' excluding VAT') : (row.vat_included ? ' inclusief btw' : ' exclusief btw');
  return `${from}€ ${euros(row.price_cents, english)}${vat}`;
}

/* ── What the office types ────────────────────────────────────────────── */

/** "135", "94,50", "€ 135,-", "1.250,00" -> cents; null when it is not an amount. */
export function parseEuros(input: unknown): number | null {
  if (typeof input === 'number') return Number.isFinite(input) && input > 0 ? Math.round(input * 100) : null;
  if (typeof input !== 'string') return null;
  const typed = input.replace(/[€\s]/g, '').replace(/,-$/, '');
  const m = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:[.,](\d{1,2}))?$/.exec(typed);
  if (!m) return null;
  const cents = Number(m[1].replaceAll('.', '')) * 100 + (m[2] ? Number(m[2].padEnd(2, '0')) : 0);
  return cents > 0 ? cents : null;
}

export interface PriceInput {
  service_code: string; key_type: KeyType | null; make: string | null; model: string | null;
  from_year: number | null; to_year: number | null; price_cents: number; price_kind: PriceKind;
  vat_included: boolean | null; status: PriceStatus; note: string | null;
}

const line = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const t = value.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};
/** null = left open; undefined = filled in but not a year. */
const yearOf = (value: unknown): number | null | undefined => {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1950 && n <= 2100 ? n : undefined;
};

/** One price row as the office form sends it. Names the fields that are wrong instead of guessing. */
export function cleanPriceInput(body: Record<string, unknown>, serviceCodes: string[]): { ok: true; value: PriceInput } | { ok: false; fields: string[] } {
  const fields: string[] = [];
  const service_code = typeof body.service_code === 'string' && serviceCodes.includes(body.service_code) ? body.service_code : null;
  if (!service_code) fields.push('service_code');
  const key_type = body.key_type == null || body.key_type === '' ? null : KEY_TYPES.find((k) => k === body.key_type);
  if (key_type === undefined) fields.push('key_type');
  const make = line(body.make, 60);
  const model = line(body.model, 80);
  if (model && !make) fields.push('make');
  const from_year = yearOf(body.from_year);
  const to_year = yearOf(body.to_year);
  if (from_year === undefined) fields.push('from_year');
  if (to_year === undefined || (from_year != null && to_year != null && to_year < from_year)) fields.push('to_year');
  const price_cents = parseEuros(body.price);
  if (price_cents == null || price_cents < 100 || price_cents > 1_000_000) fields.push('price');
  const price_kind: PriceKind = body.price_kind === 'vanaf' ? 'vanaf' : 'vast';
  const vat_included = typeof body.vat_included === 'boolean' ? body.vat_included : null;
  const status = PRICE_STATUSES.find((s) => s === body.status) ?? 'voorstel';
  // The agent says "inclusief" or "exclusief btw" out loud, so a row it may quote must know which.
  if (status === 'bevestigd' && vat_included == null) fields.push('vat_included');
  if (fields.length || !service_code || price_cents == null) return { ok: false, fields };
  return {
    ok: true,
    value: {
      service_code, key_type: key_type ?? null, make, model, from_year: from_year ?? null, to_year: to_year ?? null,
      price_cents, price_kind, vat_included, status, note: line(body.note, 500),
    },
  };
}
