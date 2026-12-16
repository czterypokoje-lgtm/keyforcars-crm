import { toE164NL } from '../phone.ts';
import { modelNames } from '../kfcChat/modelNames.ts';
import { KEY_TYPES, type KeyType, type PriceRow, carKey, makeKey, pickPrice } from '../workshopPriceRule.ts';
import { VEHICLE_MAKES } from '../workshopVehicles.ts';

/*
 * The kenteken funnel on the shops' normal pages (public/embed/kfc-funnel.js):
 * plate -> car -> service -> price -> contact details -> lead in the CRM.
 *
 * Pure: what may be asked, what a valid request looks like and which price may
 * be shown. The browser's version of these checks is only there to help the
 * visitor; this is the one that counts.
 */

/** What a visitor can ask for. `code` is the werkplaats service (kfc_workshop_service) whose price list applies; null = never a price. */
export const SERVICES = {
  'extra-sleutel': { label: 'Extra sleutel laten maken', code: 'sleutel-bijmaken', keyType: true },
  'sleutels-kwijt': { label: 'Alle sleutels kwijt', code: 'alle-sleutels-kwijt', keyType: true },
  behuizing: { label: 'Behuizing kapot', code: 'behuizing-vervangen', keyType: false },
  reparatie: { label: 'Afstandsbediening repareren', code: 'afstandsbediening-reparatie', keyType: false },
  programmeren: { label: 'Sleutel programmeren', code: 'sleutel-programmeren', keyType: true },
  contactslot: { label: 'Contactslot vervangen of repareren', code: 'contactslot', keyType: false },
  anders: { label: 'Iets anders', code: null, keyType: false },
} as const;
export type ServiceId = keyof typeof SERVICES;
export const isService = (v: unknown): v is ServiceId => typeof v === 'string' && Object.hasOwn(SERVICES, v);

export const KEY_TYPE_LABELS: Record<KeyType, string> = {
  keyless: 'Keyless (startknop)',
  met_afstandsbediening: 'Sleutel met knoppen',
  zonder_afstandsbediening: 'Sleutel zonder knoppen',
};

const VAT = 1.21;

export interface Car { make: string | null; model: string | null; year: number | null; /** A motorcycle, truck, trailer ...: the list is about cars and vans. */ other?: boolean }
export interface ShownPrice { cents: number; kind: 'vast' | 'vanaf' }

/** "TESLA MOTORS" and "BMW 3-serie" typed as a make start with a make we know. */
const isMake = (key: string, make: string) => key === makeKey(make) || key.startsWith(`${makeKey(make)} `);
const covers = (model: string, said: string) => carKey(model).split(' ').every((w) => said.split(' ').includes(w));

/**
 * The price the office confirmed for this job, including btw, or null. Rows
 * must be confirmed ones. Anything the list cannot decide on (no row, or the
 * kind of key is not known) is null: the site then says the price follows by
 * phone, and never shows a guess.
 *
 * Nobody on the phone asks "which model?" here, and the RDW writes "320I" for
 * the list's "3 Serie". So a make we do not recognise has no price, and neither
 * has a model we do not recognise when this make has prices per model: the
 * general price could be the wrong one.
 */
export function priceFor(rows: PriceRow[], service: ServiceId, keyType: KeyType | null, car: Car): ShownPrice | null {
  const { code } = SERVICES[service];
  if (!code) return null;
  if (car.other || !car.make) return null;
  const list = rows.filter((r) => r.status === 'bevestigd' && r.service_code === code);
  const asked = makeKey(car.make);
  const make = [...VEHICLE_MAKES.map((m) => m.make), ...list.flatMap((r) => r.make ?? [])]
    .filter((m) => isMake(asked, m)).sort((a, b) => b.length - a.length)[0];
  if (!make) return null;
  // What follows the make in "BMW 3-serie" belongs to the model.
  const typed = [asked.slice(makeKey(make).length), car.model].filter(Boolean).join(' ').trim();
  const model = typed ? modelNames(make, typed).map(carKey).join(' ') : null;
  const answer = pickPrice(list, { serviceCode: code, keyType, make, model, year: car.year });
  if (answer.result !== 'price' || answer.row.vat_included == null) return null;
  const perModel = list.filter((r) => r.make && r.model && makeKey(r.make) === makeKey(make) && (!r.key_type || r.key_type === keyType));
  if (!answer.row.model && perModel.length) {
    const models = [...perModel.map((r) => r.model!), ...(VEHICLE_MAKES.find((m) => makeKey(m.make) === makeKey(make))?.models ?? [])];
    if (!models.some((m) => covers(m, model ?? ''))) return null;
  }
  const { price_cents, price_kind, vat_included } = answer.row;
  return { cents: vat_included ? price_cents : Math.round(price_cents * VAT), kind: price_kind };
}

export const euro = (cents: number) => `€ ${(cents / 100).toFixed(2).replace('.', ',')}`;

/* ── reading what the browser sent ────────────────────────────────────── */

type Body = Record<string, unknown>;

/** One line of text without control characters, or null. */
function line(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const t = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
}

export function cleanPlate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const plate = value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return plate.length >= 4 && plate.length <= 8 ? plate : null;
}

export function cleanYear(value: unknown): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1950 && n <= 2100 ? n : null;
}

export const cleanCar = (b: Body): Car => ({ make: line(b.make, 60), model: line(b.model, 80), year: cleanYear(b.year), ...(b.other === true && { other: true }) });
export const cleanKeyType = (v: unknown): KeyType | null => KEY_TYPES.find((k) => k === v) ?? null;

/** +31 and nine digits for a Dutch number; a number from abroad only with its country code. */
export function validPhone(value: unknown): string | null {
  const raw = line(value, 40);
  if (!raw || /[a-z]/i.test(raw)) return null;
  const e164 = toE164NL(raw.replace(/\(0\)/, ''));
  if (!e164) return null;
  return (e164.startsWith('+31') ? /^\+31[1-9]\d{8}$/ : /^\+[1-9]\d{7,14}$/).test(e164) ? e164 : null;
}

/** "1704re" -> "1704 RE". Four or five digits alone is a Belgian or German postcode. */
export function cleanPostcode(value: unknown): string | null {
  const t = line(value, 12)?.toUpperCase().replace(/\s+/g, '') ?? '';
  const nl = /^([1-9]\d{3})([A-Z]{2})$/.exec(t);
  return nl ? `${nl[1]} ${nl[2]}` : /^\d{4,5}$/.test(t) ? t : null;
}

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface WidgetLead extends Car {
  /** Made by the browser, one per request: the lead's own id, so a double click or a retry is stored once. */
  id: string;
  plate: string | null;
  service: ServiceId;
  keyType: KeyType | null;
  name: string; phone: string; phoneE164: string; email: string | null;
  street: string; postcode: string; city: string;
  message: string | null;
  /** The price the visitor had on screen, in cents, or null when none was shown. */
  shownCents: number | null;
  page: string | null;
}

export type LeadField = 'id' | 'car' | 'service' | 'name' | 'phone' | 'email' | 'street' | 'postcode' | 'city';
export type LeadCheck = { ok: true; lead: WidgetLead } | { ok: false; fields: LeadField[] };

export function checkLead(b: Body): LeadCheck {
  const id = typeof b.id === 'string' && UUID.test(b.id) ? b.id : null;
  const plate = cleanPlate(b.plate);
  const car = cleanCar(b);
  const service = isService(b.service) ? b.service : null;
  const name = line(b.name, 120);
  const phoneE164 = validPhone(b.phone);
  const emailRaw = line(b.email, 160);
  const street = line(b.street, 120);
  const postcode = cleanPostcode(b.postcode);
  const city = line(b.city, 80);

  const fields: LeadField[] = [];
  if (!id) fields.push('id');
  if (!plate && !car.make) fields.push('car');
  if (!service) fields.push('service');
  if (!name || name.length < 2) fields.push('name');
  // Belgium also writes ten digits: 0470 12 34 56 would become a Dutch number.
  const abroad = postcode != null && !/[A-Z]/.test(postcode);
  if (!phoneE164 || (abroad && /^0[1-57-9]/.test(String(b.phone).replace(/\D/g, '')) )) fields.push('phone');
  if (emailRaw && !EMAIL.test(emailRaw)) fields.push('email');
  if (!street || !/\p{L}/u.test(street) || !/\d/.test(street)) fields.push('street');
  if (!postcode) fields.push('postcode');
  if (!city || city.length < 2) fields.push('city');
  if (fields.length) return { ok: false, fields };

  const shown = Number(b.shownCents);
  const page = typeof b.page === 'string' ? b.page.split(/[?#]/)[0].slice(0, 200) : '';
  return {
    ok: true,
    lead: {
      ...car, id: id!, plate, service: service!, keyType: cleanKeyType(b.keyType),
      name: name!, phone: line(b.phone, 40)!, phoneE164: phoneE164!, email: emailRaw?.toLowerCase() ?? null,
      street: street!, postcode: postcode!, city: city!,
      // Line breaks stay: the office reads this as the customer typed it.
      message: typeof b.message === 'string' ? b.message.replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, 1000) || null : null,
      shownCents: Number.isInteger(shown) && shown > 0 && shown < 1_000_000 ? shown : null,
      page: /^\/(?!\/)[\w\-./~%]*$/.test(page) ? page : null,
    },
  };
}

/**
 * The hidden field. Browsers sometimes autofill it for real people, so only a
 * link in it counts as a bot (the same lesson /api/leads learned).
 */
export const isBot = (b: Body) => typeof b.hp === 'string' && /https?:|www\.|<|>/i.test(b.hp);

/* ── what the CRM stores ──────────────────────────────────────────────── */

/** "81-ZLR-4" is easier to read on the phone than "81ZLR4": a dash where letters meet digits. */
const readablePlate = (plate: string) => plate.replace(/([A-Z])(?=\d)|(\d)(?=[A-Z])/g, '$1$2-');

/** The row for `leads`. The price is the list's own; the browser only says whether it was on screen. */
export function leadRow(lead: WidgetLead, host: string, price: ShownPrice | null) {
  const shown = lead.shownCents != null && price?.cents === lead.shownCents ? price : null;
  return {
    id: lead.id,
    brand: lead.make, model: lead.model, year: lead.year ? String(lead.year) : null,
    kenteken: lead.plate,
    service: lead.keyType ? `${SERVICES[lead.service].label} (${KEY_TYPE_LABELS[lead.keyType]})` : SERVICES[lead.service].label,
    name: lead.name, phone: lead.phone, phone_e164: lead.phoneE164, email: lead.email,
    postcode: lead.postcode.replace(/\s/g, ''),
    location: `${lead.street}, ${lead.city}`,
    quoted_price: shown ? shown.cents / 100 : null,
    source: `widget:${host}`.slice(0, 40),
  };
}

/** Everything the row has no column for, for the note and the thread in Gesprekken. */
export function leadDetails(lead: WidgetLead, host: string, price: ShownPrice | null): Record<string, string | null> {
  const kind = price?.kind === 'vanaf' ? 'vanaf ' : '';
  const priceText = lead.shownCents == null ? 'geen prijs getoond; klant verwacht de prijs telefonisch'
    : price?.cents === lead.shownCents ? `${kind}${euro(price.cents)} incl. btw`
      : `klant zag ${euro(lead.shownCents)} incl. btw; de prijslijst zegt nu ${price ? `${kind}${euro(price.cents)}` : 'geen prijs'}`;
  return {
    Naam: lead.name, Telefoon: lead.phone, 'E-mail': lead.email,
    Adres: `${lead.street}, ${lead.postcode} ${lead.city}`,
    Kenteken: lead.plate ? readablePlate(lead.plate) : null,
    Auto: [lead.make, lead.model, lead.year].filter(Boolean).join(' ') || null,
    Dienst: SERVICES[lead.service].label,
    Sleutel: lead.keyType ? KEY_TYPE_LABELS[lead.keyType] : SERVICES[lead.service].keyType ? 'klant weet het niet' : null,
    Prijs: priceText,
    Toelichting: lead.message,
    Website: `${host}${lead.page ?? ''}`,
  };
}
