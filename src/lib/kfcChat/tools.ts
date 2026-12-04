import { fitmentVerdict } from './fitment';
import { generationAllows } from './generations';
import { formatPrice, type ChatSite } from './site';
import type { ChatProduct } from './catalog';
import { KNOWLEDGE_TOPICS, knowledgeFor, type KnowledgeRow, type KnowledgeTopic } from './knowledge';
import {
  CATEGORY_INFO,
  HANDOVER_REASONS,
  SHOP_FACT_TOPICS,
  handover,
  shopFacts,
  type HandoverReason,
  type ShopFactTopic,
} from './facts';

/*
 * The tools the KeyForCars chat model may call. Ported from the Autosleutel24
 * webshop chat (repo shop, src/lib/chat/tools.ts); what changed is the
 * catalogue (KeyForCars's own, lib/kfcChat/catalog.ts) and the shop facts.
 * Each tool is a small function of its input and the catalogue handed in: no
 * network, no globals. The model never sees a price, a link or a fit that did
 * not come out of one of these.
 *
 * Input from the model is untrusted (it may be echoing text the customer typed),
 * so every tool validates it first and an unknown tool name is refused.
 */

export type { ChatProduct };

export type PlateResult =
  | { ok: true; make: string; model: string; year: number }
  | { ok: false; reason: 'not_found' | 'unavailable' | 'invalid' };

export interface ToolDeps {
  /** Which shop the customer is on: prices and links follow it. */
  site: ChatSite;
  products(): Promise<ChatProduct[]>;
  lookupPlate(plate: string): Promise<PlateResult>;
  /** The owner-confirmed business knowledge (CRM table agent_knowledge). Absent means none. */
  knowledge?(): Promise<KnowledgeRow[]>;
}

export interface ProductCard {
  title: string;
  /** "€26,47" on the consumer shop; on the trade shop the price is for logged-in garages only. */
  price: string;
  priceEur: number | null;
  slug: string;
  /** Full link to the product on the shop the customer is on. */
  path: string;
  /** The same article on klapsleutels.nl, for a private customer who lands on the trade shop. */
  consumerUrl: string | null;
  hasPhoto: boolean;
  /** The product photo as the shop serves it, or null. */
  image: string | null;
  fit: 'fits' | 'check needed';
}

const TRADE_PRICE = 'prijs na inloggen (zakelijk account)';

export const CALLBACK_REASONS = ['onsite_job', 'onsite_price', 'order_problem', 'human_requested', 'other'] as const;
export type CallbackReason = (typeof CALLBACK_REASONS)[number];

/** What the model hands over when a colleague should call the customer back. The phone number is never in here: the customer types it into a form. */
export interface LeadDraft {
  reason: CallbackReason;
  brand?: string;
  model?: string;
  year?: string;
  plate?: string;
  problem: string;
  postcode?: string;
}

export const MAX_RESULTS = 6;

/* ── input handling ───────────────────────────────────────────────────── */

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

function str(input: Record<string, unknown>, key: string, max: number): string | undefined | null {
  const v = input[key];
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') return null; // wrong type
  return v.trim().slice(0, max);
}

function asObject(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

export interface FindPartsInput {
  plate?: string;
  make?: string;
  model?: string;
  year?: number;
  keyType?: string;
  buttons?: number;
}

export function parseFindParts(raw: unknown): Parsed<FindPartsInput> {
  const o = asObject(raw);
  if (!o) return { ok: false, error: 'invalid_input' };
  const plate = str(o, 'plate', 16);
  const make = str(o, 'make', 40);
  const model = str(o, 'model', 40);
  const keyType = str(o, 'key_type', 30);
  if ([plate, make, model, keyType].includes(null as never)) return { ok: false, error: 'invalid_input' };
  let year: number | undefined;
  if (o.year !== undefined && o.year !== null && o.year !== '') {
    const y = Number(o.year);
    if (!Number.isInteger(y) || y < 1950 || y > 2100) return { ok: false, error: 'invalid_year' };
    year = y;
  }
  let buttons: number | undefined;
  if (o.buttons !== undefined && o.buttons !== null && o.buttons !== '') {
    const b = Number(o.buttons);
    if (!Number.isInteger(b) || b < 0 || b > 9) return { ok: false, error: 'invalid_buttons' };
    buttons = b;
  }
  return {
    ok: true,
    value: {
      plate: plate || undefined,
      make: make || undefined,
      model: model || undefined,
      year,
      keyType: keyType || undefined,
      buttons,
    },
  };
}

const SLUG = /^[a-z0-9][a-z0-9._-]{0,149}$/i;

export function parseSlug(raw: unknown): Parsed<string> {
  const o = asObject(raw);
  const slug = o && typeof o.slug === 'string' ? o.slug.trim() : '';
  return SLUG.test(slug) ? { ok: true, value: slug } : { ok: false, error: 'invalid_slug' };
}

/* ── find_parts ───────────────────────────────────────────────────────── */

/** On sale on this shop: in stock, not workshop stock, and with a price (or one shown after login on the trade shop). */
const isPublic = (p: ChatProduct) => p.inStock && !p.pro && (p.price != null || p.priceHidden);

function sameMake(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  return s.length >= 4 && l.length - s.length <= 6 && l.startsWith(s); // "mercedes" / "mercedesbenz", not a sentence that starts with a make
}

/**
 * The names a model may go by. The RDW gives the type ("320I", "A 180",
 * "3ER REIHE"); the catalogue lists the family ("3-serie", "A-Klasse").
 */
export function modelNames(make: string, model: string): string[] {
  const names = [model];
  const mk = fold(make);
  const m = model.trim().toUpperCase();
  if (mk === 'bmw') {
    const series = /^(\d)(?:\d{2}|ER\b|-SERIE|\s?SERIE)/.exec(m);
    if (series) names.push(`${series[1]}-serie`);
    const x = /^([XZ]\d)\b/.exec(m);
    if (x) names.push(x[1]);
  }
  if (sameMake(mk, 'mercedes')) {
    const cls = /^([A-Z]{1,3})[\s-]?\d{2,3}/.exec(m) ?? /^([A-Z]{1,3})[\s-]?(?:KLASSE|CLASS)/.exec(m);
    if (cls) names.push(`${cls[1]}-Klasse`);
  }
  return [...new Set(names)];
}

/**
 * Is there a reason to believe this part belongs to this model? Either the
 * supplier's list names the model for this make (same prefix rule as
 * fitmentVerdict), or the title does, as a whole word. The make alone is no
 * reason: most of the catalogue lists a make and nothing else. A named
 * generation from other years is a reason against.
 */
function namesModel(p: ChatProduct, makeKey: string, model: string, year: number): boolean {
  const modelKey = fold(model);
  if (!modelKey) return false;
  const word = model.toLowerCase().split(/[^a-z0-9]+/).find(Boolean) ?? '';
  const listed = p.fitment.filter((f) => {
    if (!f.model || !sameMake(fold(f.make), makeKey)) return false;
    const m = fold(f.model);
    return Boolean(m) && (modelKey.startsWith(m) || m.startsWith(modelKey));
  });
  // The title is the supplier's own summary: "3-serie E46" there outweighs a bare "3-serie" row in the list.
  if (!generationAllows(p.titleNl, makeKey, model, year)) return false;
  if (listed.length) return listed.some((f) => generationAllows(f.model, makeKey, model, year));
  // Short or numeric names (A3, 500, C1, 3) hit by accident in a title; for those only the list counts.
  if (word.length < 4 || /^\d+$/.test(word)) return false;
  const title = p.titleNl.toLowerCase();
  const makeNamed = p.makes.some((m) => sameMake(fold(m), makeKey)) || p.fitment.some((f) => sameMake(fold(f.make), makeKey));
  return makeNamed && new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`).test(title);
}

/** What a car owner is most likely after comes first. */
const CATEGORY_ORDER = ['transpondersleutels', 'afstandsbedieningen', 'smart-keys', 'behuizingen', 'printplaten', 'sleutelbaarden', 'noodsleutels', 'sleutels-zonder-chip', 'batterijen'];
function categoryRank(p: ChatProduct): number {
  const i = CATEGORY_ORDER.indexOf(p.category ?? '');
  return i === -1 ? CATEGORY_ORDER.length : i;
}

function card(p: ChatProduct, fit: ProductCard['fit']): ProductCard {
  return {
    title: p.titleNl,
    price: p.priceHidden ? TRADE_PRICE : formatPrice(p.price),
    priceEur: p.priceHidden ? null : p.price,
    slug: p.urlSlug,
    path: p.url,
    consumerUrl: p.priceHidden ? p.consumerUrl : null,
    hasPhoto: Boolean(p.image),
    image: p.image ?? null,
    fit,
  };
}

export interface FindPartsResult {
  status: 'ok' | 'no_result' | 'need_more_info' | 'plate_not_found' | 'plate_unavailable' | 'invalid_plate';
  car?: { make: string; model: string; year: number };
  count: number;
  products: ProductCard[];
  note: string;
}

const FIT_NOTE =
  '"fits" betekent: de lijst "Geschikt voor" van dit product noemt dit merk, model en bouwjaar. "check needed" is geen bevestiging: zeg dat de passing nog gecontroleerd moet worden en bied aan dat een collega terugbelt (request_callback).';
const TRADE_NOTE =
  ' Dit is de zakelijke shop: noem geen prijs, de prijs ziet een geregistreerd autobedrijf na inloggen. Is de klant particulier, geef dan de link "consumerUrl" (klapsleutels.nl) als die er is.';

export async function findParts(raw: unknown, deps: ToolDeps): Promise<FindPartsResult> {
  const parsed = parseFindParts(raw);
  if (!parsed.ok) return { status: 'need_more_info', count: 0, products: [], note: parsed.error };
  const input = parsed.value;

  let car: { make: string; model: string; year: number } | undefined;

  if (input.plate) {
    const plate = input.plate.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (plate.length < 4 || plate.length > 8) {
      return { status: 'invalid_plate', count: 0, products: [], note: 'Het kenteken lijkt niet te kloppen. Vraag de klant het te controleren of merk, model en bouwjaar te noemen.' };
    }
    const found = await deps.lookupPlate(plate);
    if (!found.ok) {
      const status = found.reason === 'not_found' ? 'plate_not_found' : found.reason === 'invalid' ? 'invalid_plate' : 'plate_unavailable';
      return {
        status,
        count: 0,
        products: [],
        note: 'Kentekencheck gaf geen auto. Vraag merk, model en bouwjaar.',
      };
    }
    car = { make: found.make, model: found.model, year: found.year };
  } else if (input.make && input.model) {
    car = { make: input.make, model: input.model, year: input.year ?? 0 };
  } else {
    return {
      status: 'need_more_info',
      count: 0,
      products: [],
      note: 'Vraag het kenteken, of merk én model (en bij voorkeur bouwjaar).',
    };
  }

  const makeKey = fold(car.make);
  const names = modelNames(car.make, car.model);
  const keyTypeKey = input.keyType ? fold(input.keyType) : '';
  const fits: { rank: number; card: ProductCard }[] = [];
  const check: { rank: number; card: ProductCard }[] = [];

  for (const p of await deps.products()) {
    // Workshop stock (opening tools, repair parts) is for sale, but not something to put in front of a car owner.
    if (!isPublic(p)) continue;
    if (input.buttons !== undefined && p.buttons !== input.buttons) continue;
    if (keyTypeKey && !fold(`${p.keyType ?? ''} ${p.category ?? ''}`).includes(keyTypeKey)) continue;

    const part = { chip: p.chip, blade: p.blade, frequency: p.frequency };
    const verdicts = names.map((model) => fitmentVerdict({ ...car!, model }, p.fitment, part));
    if (verdicts.includes('fits')) fits.push({ rank: categoryRank(p), card: card(p, 'fits') });
    // "Unknown" covers two very different things. The model is named but the years do not settle it: worth showing,
    // with the check. Only the make matches (a Chrysler smart key for a 2006 Panda): not worth showing at all.
    else if (verdicts.includes('unknown') && names.some((model) => namesModel(p, makeKey, model, car!.year))) {
      check.push({ rank: categoryRank(p), card: card(p, 'check needed') });
    }
  }

  const byRank = (a: { rank: number }, b: { rank: number }) => a.rank - b.rank;
  const products = [...fits.sort(byRank), ...check.sort(byRank)].slice(0, MAX_RESULTS).map((x) => x.card);
  if (!products.length) {
    return {
      status: 'no_result',
      car,
      count: 0,
      products: [],
      note: 'Geen product waarvan wij weten dat het bij dit model hoort. Stel niets voor en noem geen ander product. Zeg dat u het niet in de webshop vindt en bied aan dat een collega terugbelt (request_callback), of geef het telefoonnummer (handover).',
    };
  }
  const note = (car.year ? FIT_NOTE : `${FIT_NOTE} Het bouwjaar ontbreekt: vraag het, dan kan de passing bevestigd worden.`) + (deps.site === 'keyforcars' ? TRADE_NOTE : '');
  return { status: 'ok', car, count: products.length, products, note };
}

/* ── product_details ──────────────────────────────────────────────────── */

export interface ProductDetailsResult {
  status: 'ok' | 'not_found' | 'invalid_slug';
  title?: string;
  price?: string;
  priceEur?: number | null;
  path?: string;
  consumerUrl?: string | null;
  category?: string | null;
  note?: string;
  includes?: string[];
  notIncluded?: string[];
  mustCut?: boolean | null;
  mustProgram?: boolean | null;
  specs?: { chip: string | null; blade: string | null; frequency: string | null; buttons: number | null };
  fitsList?: string[];
  programmingNote?: string;
  serviceNote?: string;
  returnNote?: string;
  fitNote?: string;
}

export async function productDetails(raw: unknown, deps: ToolDeps): Promise<ProductDetailsResult> {
  const parsed = parseSlug(raw);
  if (!parsed.ok) return { status: 'invalid_slug' };
  const slug = parsed.value.toLowerCase();
  const p = (await deps.products()).find((x) => x.urlSlug.toLowerCase() === slug || x.slug.toLowerCase() === slug);
  if (!p || !isPublic(p)) return { status: 'not_found' };

  const info = p.category ? CATEGORY_INFO[p.category] : undefined;
  const years = (f: ChatProduct['fitment'][number]) =>
    f.from > 0 && f.to < 9999 ? ` ${f.from}–${f.to}` : f.from > 0 ? ` vanaf ${f.from}` : f.to < 9999 ? ` t/m ${f.to}` : '';
  return {
    status: 'ok',
    title: p.titleNl,
    price: p.priceHidden ? TRADE_PRICE : formatPrice(p.price),
    priceEur: p.priceHidden ? null : p.price,
    path: p.url,
    consumerUrl: p.priceHidden ? p.consumerUrl : null,
    category: p.category,
    note: info?.note,
    includes: info?.includes,
    notIncluded: info?.notIncluded,
    mustCut: info ? info.mustCut : null,
    mustProgram: info ? info.mustProgram : null,
    specs: { chip: p.chip, blade: p.blade, frequency: p.frequency, buttons: p.buttons },
    fitsList: p.fitment.slice(0, 20).map((f) => `${f.make} ${f.model}${years(f)}`),
    programmingNote: info
      ? undefined
      : 'Voor dit artikeltype staat niet vast wat erbij zit of of het gefreesd/ingeleerd moet worden. Zeg dat en bied aan dat een collega terugbelt.',
    serviceNote:
      'Frezen en programmeren kan in de werkplaats van Key For Cars in Heerhugowaard. Een prijs of afspraak daarvoor noemt u niet: gebruik business_facts, en anders request_callback.',
    returnNote: 'Retourvoorwaarden alleen noemen als business_facts (topic returns) ze bevestigt; anders zeggen dat u het niet zeker weet.',
    fitNote: 'Dit tool zegt niet of het op de auto van de klant past. Gebruik daarvoor find_parts.',
  };
}

/* ── handover triggers (server side, no model involved) ───────────────── */

const TRIGGERS: [HandoverReason, RegExp][] = [
  ['emergency', /\b(snelweg|a\d{1,3}\b.*(sta|stil)|kind(eren)? (zit|zitten)|baby|hond (zit|in)|gevaar|112|otoyol|çocuk|bebek|tehlike)\b/i],
  ['human_requested', /\b(mens|medewerker|echt persoon|iemand (spreken|bellen)|terugbellen|human|real person|insan|biriyle)\b/i],
  ['complaint', /\b(klacht|oplicht\w*|woedend|boos|scam\w*|complaint|şikayet|dolandırıcı)\b/i],
  ['order_problem', /\b(waar (blijft|is) mijn (bestelling|pakket)|bestelnummer|bestelling (niet|kapot|kwijt)|where is my order|siparişim)\b/i],
  ['onsite_job', /\b(buitengesloten|locked out|auto open(en)?|alle sleutels kwijt|all (my )?keys (are )?lost|sleutel(s)? kwijt|anahtarım kayıp|tüm anahtar)\b/i],
  ['onsite_price', /\b(wat kost (het|een monteur)|prijs).*(op locatie|bij mij thuis|aan huis komen|monteur komt)\b/i],
];

/** Which handover the customer's own words call for, or null. Pure; used to show the contact card even if the model forgets. */
export function handoverReasonFor(text: string): HandoverReason | null {
  for (const [reason, re] of TRIGGERS) if (re.test(text)) return reason;
  return null;
}

/* ── request_callback ─────────────────────────────────────────────────── */

/**
 * The model's summary of who should be called back and why. Everything is
 * capped and plain text; the phone number is deliberately not a field, so it
 * never passes through the model.
 */
export function parseCallback(raw: unknown): Parsed<LeadDraft> {
  const o = asObject(raw);
  if (!o) return { ok: false, error: 'invalid_input' };
  const reason = (CALLBACK_REASONS as readonly string[]).includes(o.reason as string) ? (o.reason as CallbackReason) : 'other';
  const brand = str(o, 'make', 40);
  const model = str(o, 'model', 40);
  const plate = str(o, 'plate', 16);
  const problem = str(o, 'problem', 120);
  const postcode = str(o, 'postcode', 8);
  if ([brand, model, plate, problem, postcode].includes(null as never)) return { ok: false, error: 'invalid_input' };
  if (!problem) return { ok: false, error: 'problem_required' };
  let year: string | undefined;
  if (o.year !== undefined && o.year !== null && o.year !== '') {
    const y = Number(o.year);
    if (!Number.isInteger(y) || y < 1950 || y > 2100) return { ok: false, error: 'invalid_year' };
    year = String(y);
  }
  const pc = postcode ? postcode.toUpperCase().replace(/\s+/g, '') : undefined;
  return {
    ok: true,
    value: {
      reason,
      brand: brand || undefined,
      model: model || undefined,
      year,
      plate: plate ? plate.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || undefined : undefined,
      problem,
      postcode: pc && /^\d{4}[A-Z]{0,2}$/.test(pc) ? pc : undefined,
    },
  };
}

/* ── dispatch ─────────────────────────────────────────────────────────── */

export const TOOL_NAMES = ['find_parts', 'product_details', 'shop_facts', 'handover', 'request_callback', 'business_facts'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolOutcome {
  /** JSON-serialisable result for the model. */
  result: unknown;
  isError: boolean;
  /** Products to show the customer as links. */
  cards?: ProductCard[];
  handoverReason?: HandoverReason;
  /** The car find_parts worked with, kept for the conversation record. */
  car?: { make: string; model: string; year: number };
  /** Show the customer the call-me-back form, filled with this. */
  lead?: LeadDraft;
}

export async function runTool(name: string, raw: unknown, deps: ToolDeps): Promise<ToolOutcome> {
  switch (name) {
    case 'find_parts': {
      const r = await findParts(raw, deps);
      return { result: r, isError: false, cards: r.products, car: r.car };
    }
    case 'business_facts': {
      const o = asObject(raw);
      const topic = o && typeof o.topic === 'string' ? o.topic : '';
      if (!(KNOWLEDGE_TOPICS as readonly string[]).includes(topic)) {
        return { result: { status: 'invalid_topic', topics: KNOWLEDGE_TOPICS }, isError: true };
      }
      // A database that is down reads as "nothing confirmed": the agent says it is not sure, it does not guess.
      const rows = (await deps.knowledge?.().catch(() => [])) ?? [];
      return { result: knowledgeFor(rows, topic as KnowledgeTopic), isError: false };
    }
    case 'request_callback': {
      const parsed = parseCallback(raw);
      if (!parsed.ok) {
        return { result: { status: parsed.error, note: 'Geef in "problem" kort aan waar de klant hulp bij wil.' }, isError: true };
      }
      return {
        result: {
          status: 'form_shown',
          note: 'De klant ziet nu een kort formulier voor naam en telefoonnummer. Vraag het nummer NIET in de chat. Zeg in één zin dat een collega contact opneemt zodra het formulier is verstuurd. Noem geen termijn en geen prijs.',
        },
        isError: false,
        lead: parsed.value,
      };
    }
    case 'product_details': {
      const r = await productDetails(raw, deps);
      return { result: r, isError: r.status !== 'ok' && r.status !== 'not_found' };
    }
    case 'shop_facts': {
      const o = asObject(raw);
      const topic = o && typeof o.topic === 'string' ? o.topic : undefined;
      if (topic !== undefined && !(SHOP_FACT_TOPICS as readonly string[]).includes(topic)) {
        return { result: { status: 'invalid_topic', topics: SHOP_FACT_TOPICS }, isError: true };
      }
      return { result: shopFacts(topic as ShopFactTopic | undefined), isError: false };
    }
    case 'handover': {
      const o = asObject(raw);
      const reason = o && typeof o.reason === 'string' ? o.reason : 'unknown_topic';
      const safe = (HANDOVER_REASONS as string[]).includes(reason) ? (reason as HandoverReason) : 'unknown_topic';
      return { result: handover(safe), isError: false, handoverReason: safe };
    }
    default:
      return { result: { status: 'unknown_tool' }, isError: true };
  }
}

/** Tool definitions for the Messages API. Descriptions say when, not how: the prompt carries the rules. */
export const TOOL_DEFS = [
  {
    name: 'find_parts',
    description:
      'Zoek in de webshop van Key For Cars onderdelen (sleutels, behuizingen, printplaten, transponders, sleutelbaarden) die op voorraad zijn. Geef een kenteken, OF merk + model (+ bouwjaar). Optioneel sleuteltype en aantal knoppen. Geeft maximaal 6 producten met prijs (of "na inloggen" op de zakelijke shop), link en passing ("fits" of "check needed").',
    input_schema: {
      type: 'object',
      properties: {
        plate: { type: 'string', description: 'Nederlands kenteken, bijv. "12-ABC-3"' },
        make: { type: 'string', description: 'Merk, bijv. "Volkswagen"' },
        model: { type: 'string', description: 'Model, bijv. "Golf"' },
        year: { type: 'integer', description: 'Bouwjaar, bijv. 2016' },
        key_type: { type: 'string', description: 'Sleuteltype, bijv. "klapsleutel", "smart key", "behuizing"' },
        buttons: { type: 'integer', description: 'Aantal knoppen op de sleutel' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'product_details',
    description:
      'Details van één product via de slug uit find_parts: wat zit erbij, wat niet, moet het gefreesd en/of ingeleerd worden, transponder/frequentie/sleutelbaard/knoppen, en voor welke auto\'s het volgens de lijst geschikt is.',
    input_schema: {
      type: 'object',
      properties: { slug: { type: 'string', description: 'De slug uit een find_parts-resultaat' } },
      required: ['slug'],
      additionalProperties: false,
    },
  },
  {
    name: 'shop_facts',
    description:
      'Vaste, gepubliceerde feiten over Key For Cars: bedrijfsgegevens, adres, openingstijden, diensten in de werkplaats, zakelijk account versus particulier (klapsleutels.nl). Zonder topic krijgt u alles. Voor verzending, retour, betalen, garantie en prijzen: gebruik business_facts.',
    input_schema: {
      type: 'object',
      properties: { topic: { type: 'string', enum: [...SHOP_FACT_TOPICS] } },
      additionalProperties: false,
    },
  },
  {
    name: 'handover',
    description:
      'Geef de klant het telefoonnummer en e-mailadres van Key For Cars. Gebruik bij: klus op locatie, prijs voor een klus, probleem met een bestelling, klacht, verzoek om een mens, nood, of elk onderwerp waarvan u het antwoord niet uit een tool heeft.',
    input_schema: {
      type: 'object',
      properties: { reason: { type: 'string', enum: [...HANDOVER_REASONS] } },
      required: ['reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'request_callback',
    description:
      'Toon de klant een kort formulier (naam, telefoonnummer, postcode) zodat een collega terugbelt. Gebruik bij een klus op locatie, een prijs voor een klus op locatie, een probleem met een bestelling, of een klant die een mens wil spreken. Geef mee wat u al weet over de auto en het probleem. Het telefoonnummer vult de klant zelf in het formulier in.',
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', enum: [...CALLBACK_REASONS] },
        problem: { type: 'string', description: 'Kort: waar wil de klant hulp bij, bijv. "alle sleutels kwijt" of "reservesleutel bijmaken"' },
        make: { type: 'string', description: 'Merk van de auto' },
        model: { type: 'string', description: 'Model van de auto' },
        year: { type: 'integer', description: 'Bouwjaar' },
        plate: { type: 'string', description: 'Kenteken, als de klant dat noemde' },
        postcode: { type: 'string', description: 'Postcode, als de klant die noemde' },
      },
      required: ['reason', 'problem'],
      additionalProperties: false,
    },
  },
  {
    name: 'business_facts',
    description:
      'Door de eigenaar van Key For Cars bevestigde feiten en regels: prijzen van werk in de werkplaats, betalen, garantie, verzending, retour, documenten, duur van een klus, afspraken, sleuteltypes. Gebruik dit vóór u zegt dat u iets niet weet. Geeft de feiten die u mag noemen en de vragen die u NIET mag beantwoorden.',
    input_schema: {
      type: 'object',
      properties: { topic: { type: 'string', enum: [...KNOWLEDGE_TOPICS] } },
      required: ['topic'],
      additionalProperties: false,
    },
  },
];

