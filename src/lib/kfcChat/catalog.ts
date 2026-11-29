import { SITES, VAT_RATE, type ChatSite } from './site';

/*
 * KeyForCars's own catalogue, for the chat. Not ours: the products, the
 * compatibility lists and the prices all come from KeyForCars's two
 * WooCommerce shops, read through their public Store API (no keys needed).
 *
 *   keyforcars.nl    the trade shop. Its product texts carry the compatibility
 *                    list ("Geschikt voor volgende voertuigen: Toyota Yaris
 *                    2005 – 2008") and the specs (Transponder, Frequentie,
 *                    Sleutelbaard, knoppen). Prices are for logged-in garages
 *                    only, so the chat never states them on this shop.
 *   klapsleutels.nl  the consumer shop: the same articles under the same SKU,
 *                    with a public price (the Store API gives it excl. btw; the
 *                    shop shows it incl. 21% btw, and so does the chat).
 *
 * The two are joined on SKU. Parsing is pure (parseFitmentLines, parseSpecs,
 * toChatProduct) so scripts/check-kfc-chat.mts can run it on fixtures.
 */

export interface Fitment {
  make: string;
  model: string;
  /** First model year, 0 when the list does not say. */
  from: number;
  /** Last model year, 9999 when the list does not say. */
  to: number;
}

export interface ChatProduct {
  sku: string;
  slug: string;
  urlSlug: string;
  titleNl: string;
  /** Price incl. btw on this site, or null when the site does not show one (trade shop) or has none. */
  price: number | null;
  /** True on the trade shop: the price exists but only a logged-in garage sees it. */
  priceHidden: boolean;
  inStock: boolean;
  url: string;
  /** The same article on the consumer shop, when it is there. */
  consumerUrl: string | null;
  category: string | null;
  keyType: string | null;
  buttons: number | null;
  makes: string[];
  fitment: Fitment[];
  chip: string | null;
  blade: string | null;
  frequency: string | null;
  image: string | null;
  /** Workshop stock (opening tools, repair parts): for sale, but never put in front of a car owner. */
  pro: boolean;
}

/* ── text helpers ─────────────────────────────────────────────────────── */

const ENTITIES: Record<string, string> = { '&amp;': '&', '&nbsp;': ' ', '&#8211;': '–', '&ndash;': '–', '&#8217;': '’', '&#8216;': '‘', '&quot;': '"', '&#038;': '&', '&#215;': '×', '&gt;': '>', '&lt;': '<' };

export function htmlToText(html: string | null | undefined): string {
  return (html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|div|h\d|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&[#a-z0-9]+;/gi, (e) => ENTITIES[e.toLowerCase()] ?? ' ')
    .replace(/[ \t]+/g, ' ');
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/* ── makes ────────────────────────────────────────────────────────────── */

/** The shop's own make categories, with the spellings its texts use. Longest first so "Land Rover" wins over "Rover". */
const MAKE_ALIASES: [string, string[]][] = (
  [
    ['Alfa Romeo', ['alfa romeo', 'alfa']],
    ['Aston Martin', ['aston martin']],
    ['Audi', ['audi']],
    ['BMW', ['bmw']],
    ['Buick', ['buick', 'gmc']],
    ['Cadillac', ['cadillac']],
    ['Chery', ['chery']],
    ['Chevrolet', ['chevrolet', 'chevy']],
    ['Chrysler', ['chrysler']],
    ['Citroën', ['citroën', 'citroen']],
    ['Dacia', ['dacia']],
    ['Daewoo', ['daewoo']],
    ['DAF', ['daf']],
    ['Daihatsu', ['daihatsu']],
    ['Dodge', ['dodge']],
    ['Ferrari', ['ferrari']],
    ['Fiat', ['fiat']],
    ['Ford', ['ford']],
    ['Holden', ['holden']],
    ['Honda', ['honda']],
    ['Hyundai', ['hyundai']],
    ['Infiniti', ['infiniti', 'infinity']],
    ['Isuzu', ['isuzu']],
    ['Iveco', ['iveco']],
    ['Jaguar', ['jaguar']],
    ['Jeep', ['jeep']],
    ['Kia', ['kia']],
    ['Lada', ['lada']],
    ['Lancia', ['lancia']],
    ['Land Rover', ['land rover', 'land/range rover', 'range rover', 'len rover', 'landrover']],
    ['Lexus', ['lexus']],
    ['Lincoln', ['lincoln']],
    ['Maserati', ['maserati']],
    ['Mazda', ['mazda']],
    ['McLaren', ['mclaren']],
    ['Mercedes-Benz', ['mercedes-benz', 'mercedes benz', 'mercedes']],
    ['Mini', ['mini']],
    ['Mitsubishi', ['mitsubishi']],
    ['Nissan', ['nissan']],
    ['Opel', ['opel/vauxhall', 'opel-vauxhall', 'opel', 'vauxhall']],
    ['Peugeot', ['peugeot']],
    ['Porsche', ['porsche']],
    ['Proton', ['proton']],
    ['Renault', ['renault']],
    ['Rolls Royce', ['rolls royce', 'rolls-royce']],
    ['Rover', ['rover']],
    ['Saab', ['saab']],
    ['Seat', ['seat']],
    ['Skoda', ['skoda', 'škoda']],
    ['Smart', ['smart']],
    ['SsangYong', ['ssangyong', 'ssang yong']],
    ['Subaru', ['subaru']],
    ['Suzuki', ['suzuki']],
    ['Tesla', ['tesla']],
    ['Toyota', ['toyota']],
    ['Volkswagen', ['volkswagen', 'vw']],
    ['Volvo', ['volvo']],
  ] as [string, string[]][]
).sort((a, b) => Math.max(...b[1].map((x) => x.length)) - Math.max(...a[1].map((x) => x.length)));

const ALIAS_LIST: [string, string][] = MAKE_ALIASES.flatMap(([make, aliases]) => aliases.map((a) => [a, make] as [string, string])).sort(
  (a, b) => b[0].length - a[0].length,
);

/** "Opel/Vauxhall Meriva 2003" → ["Opel", "Meriva 2003"]; null when the line does not start with a make. */
export function splitMake(line: string): [string, string] | null {
  const lower = line.toLowerCase();
  for (const [alias, make] of ALIAS_LIST) {
    if (lower.startsWith(alias) && !/[a-z0-9]/i.test(lower.charAt(alias.length))) {
      return [make, line.slice(alias.length).trim()];
    }
  }
  return null;
}

/** A shop category name ("Opel-Vauxhall", "Land/Range Rover") → our make, or null for non-make categories. */
export function makeFromCategory(name: string): string | null {
  const hit = splitMake(name.trim());
  return hit && !hit[1] ? hit[0] : null;
}

/* ── compatibility list ───────────────────────────────────────────────── */

const LIST_HEAD = /geschikt voor[^:\n]{0,40}:/i;
/** A spec line ("Transponder: …", "Frequentie: …") ends the list. */
const SPEC_LINE = /^(transponder|frequentie|sleutelbaard|noodsleutelbaard|batterij|knoppen|origineel|printen|afdrukken|programmeer|startonderbreker|chip|let op|opmerking|tango|silca)\b/i;

const YEAR = /(?:19[5-9]\d|20[0-4]\d)/g;

/**
 * The years in one list line. Dates come in many shapes ("06,08,2013 – 31,03,2015",
 * "2006/11-2013/05", "11/2004 – 6/2008"), but the four-digit years in them are
 * always first year then last year. "2016+", "2003-", "(2006 + )" run to today.
 * "-2012" has no first year.
 */
export function yearsOf(text: string, thisYear: number): { from: number; to: number } {
  const years = (text.match(YEAR) ?? []).map(Number);
  if (!years.length) return { from: 0, to: 9999 };
  if (years.length >= 2) {
    const [a, b] = [years[0], years[years.length - 1]];
    return a <= b ? { from: a, to: b } : { from: b, to: a };
  }
  const y = years[0];
  const after = text.slice(text.search(YEAR) + 4);
  const before = text.slice(0, text.search(YEAR));
  if (/^\s*(\+|[-–]\s*(\)|$|heden|nu|now))/i.test(after) || /^\s*[-–]\s*\)?\s*$/.test(after)) return { from: y, to: thisYear };
  if (/[-–]\s*$/.test(before) && !/\d\s*[-–]\s*$/.test(before)) return { from: 0, to: y };
  return { from: y, to: y };
}

/** The model part of a line: the text before the first year or date, without notes such as "(sommige)". */
export function modelOf(rest: string): string {
  const cut = rest.search(/[(]?\s*\d{1,2}[,./]\d{1,2}[,./](19|20)\d{2}|[(]?\s*\d{1,2}[,./](19|20)\d{2}|[(]?\s*(19|20)\d{2}|[(]?\s*[-–]\s*(19|20)\d{2}/);
  let model = (cut >= 0 ? rest.slice(0, cut) : rest)
    .replace(/\((?:sommige|some|enkele|also[^)]*|with[^)]*|met[^)]*)\)/gi, ' ')
    // The RDW and our model names say "C-Klasse" and "3-serie"; the supplier texts often say "C-Class" and "3-Series".
    .replace(/\bclass\b/gi, 'Klasse')
    .replace(/\bseries\b/gi, 'serie')
    .replace(/[()]/g, ' ')
    .replace(/[–-]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  model = model.replace(/[,;:.–-]+$/, '').trim();
  return model.slice(0, 60);
}

/**
 * The compatibility list in a product text, as rows. A line without a make of
 * its own ("500 (2007 – 2016)", "ACCORD 2008-") belongs to the product's make
 * when the product has exactly one; otherwise it is skipped. A line with
 * several models ("Yaris, Auris 2005-2010") gives one row per model.
 */
export function parseFitmentLines(text: string, productMakes: string[], thisYear = new Date().getFullYear()): Fitment[] {
  const head = LIST_HEAD.exec(text);
  if (!head) return [];
  const lines = text
    .slice(head.index + head[0].length)
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const rows: Fitment[] = [];
  for (const line of lines.slice(0, 40)) {
    if (SPEC_LINE.test(line)) break;
    if (/^[–-]$/.test(line)) continue;
    let make: string | null = null;
    let rest = line;
    const split = splitMake(line);
    if (split) [make, rest] = split;
    else if (productMakes.length === 1) make = productMakes[0];
    if (!make) continue;
    const { from, to } = yearsOf(rest, thisYear);
    const models = modelOf(rest)
      .split(/\s*[,/&]\s*|\s+en\s+/)
      .map((m) => m.trim())
      .filter((m) => m && /[a-z0-9]/i.test(m) && m.length <= 40);
    if (!models.length) continue;
    for (const model of models) rows.push({ make, model, from, to });
  }
  // Same row twice (a list repeated in short and long description): keep one.
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = `${fold(r.make)}|${fold(r.model)}|${r.from}|${r.to}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
}

/* ── specs ────────────────────────────────────────────────────────────── */

export interface Specs {
  chip: string | null;
  blade: string | null;
  frequency: string | null;
  buttons: number | null;
}

const field = (text: string, label: RegExp) => {
  const m = new RegExp(`(?:^|\\n)\\s*${label.source}\\s*[:;]\\s*([^\\n]{1,60})`, 'i').exec(text);
  const v = m?.[1].trim().replace(/[.;,]+$/, '');
  return v && !/^[–-]?$/.test(v) ? v : null;
};

export function parseSpecs(title: string, text: string): Specs {
  const chipRaw = field(text, /transponder/) ?? field(text, /chip/);
  const chip = chipRaw ? chipRaw.split(/[;]| modus/i)[0].trim().slice(0, 40) : null;
  const blade = field(text, /(?:nood)?sleutelbaard/);
  const freqText = field(text, /frequentie/) ?? (/(\d{3})\s?mhz/i.exec(`${title} ${text}`)?.[0] ?? null);
  const mhz = freqText ? /(\d{3})(?:[.,]\d+)?\s?mhz/i.exec(freqText)?.[1] : null;
  // 434 and 433 are the same band in these texts; the shop writes both.
  const frequency = mhz ? `${mhz === '434' ? '433' : mhz} MHz` : null;
  const knop = /(\d{1,2})\s*[- ]?\s*(?:knops?|knoppen)\b/i.exec(`${title}\n${text}`);
  const buttons = knop ? Number(knop[1]) : null;
  return { chip, blade, frequency, buttons: buttons && buttons <= 9 ? buttons : null };
}

/* ── category and key type ────────────────────────────────────────────── */

/** Our category keys (the ones tools.ts and facts.ts know), from the title and the shop's categories. */
export function categoryOf(title: string, shopCategories: string[]): string | null {
  const t = title.toLowerCase();
  const cats = shopCategories.map((c) => c.toLowerCase());
  if (cats.some((c) => c.startsWith('reparatie'))) return 'gereedschap';
  if (cats.some((c) => c.startsWith('batterij')) || /\bbatterij|\bcr\s?\d{4}\b/.test(t)) return 'batterijen';
  if (/printpla|\bpcb\b/.test(t)) return 'printplaten';
  if (/sleutelbaard|\bbaard\b|\bblade\b/.test(t)) return 'sleutelbaarden';
  if (/behuizing|\bshell\b|\bcase\b|kapje/.test(t)) return 'behuizingen';
  if (/transponder|\bchip\b/.test(t) && !/afstandsbed|sleutel met/.test(t)) return 'transponders';
  if (/smart|keyless|proximity/.test(t)) return 'smart-keys';
  if (/afstandsbed|remote|klapsleutel|sleutel/.test(t)) return 'afstandsbedieningen';
  if (cats.some((c) => c.startsWith('transponder'))) return 'transponders';
  if (cats.some((c) => c.startsWith('afstandsbed'))) return 'afstandsbedieningen';
  if (cats.some((c) => c.startsWith('sleutelbaard'))) return 'sleutelbaarden';
  if (cats.some((c) => c.startsWith('behuizing'))) return 'behuizingen';
  return null;
}

const KEY_TYPE_LABEL: Record<string, string> = {
  'smart-keys': 'smart key keyless',
  afstandsbedieningen: 'afstandsbediening klapsleutel',
  behuizingen: 'behuizing',
  printplaten: 'printplaat',
  sleutelbaarden: 'sleutelbaard',
  transponders: 'transponder',
  batterijen: 'batterij',
  gereedschap: 'gereedschap',
};

/* ── one product ──────────────────────────────────────────────────────── */

/** The Store API fields we read. */
export interface StoreProduct {
  id: number;
  name: string;
  slug: string;
  sku: string;
  permalink: string;
  short_description?: string;
  description?: string;
  is_in_stock?: boolean;
  is_purchasable?: boolean;
  prices?: { price?: string; currency_minor_unit?: number };
  categories?: { name: string; slug: string }[];
  images?: { src?: string; thumbnail?: string }[];
}

const priceOf = (p: StoreProduct | undefined): number | null => {
  const raw = p?.prices?.price;
  if (!raw) return null;
  const n = Number(raw) / 10 ** (p?.prices?.currency_minor_unit ?? 2);
  return Number.isFinite(n) && n > 0 ? Math.round(n * (1 + VAT_RATE) * 100) / 100 : null;
};

/**
 * One chat product. `trade` is the keyforcars.nl product (texts, fitment);
 * `consumer` is the same SKU on klapsleutels.nl, if it is there (price, link).
 */
export function toChatProduct(trade: StoreProduct, consumer: StoreProduct | undefined, site: ChatSite, thisYear = new Date().getFullYear()): ChatProduct {
  const title = htmlToText(trade.name).trim();
  const text = `${htmlToText(trade.short_description)}\n${htmlToText(trade.description)}`;
  const makes = [...new Set((trade.categories ?? []).map((c) => makeFromCategory(htmlToText(c.name))).filter((m): m is string => Boolean(m)))];
  const category = categoryOf(title, [...(trade.categories ?? []), ...(consumer?.categories ?? [])].map((c) => htmlToText(c.name)));
  const specs = parseSpecs(title, text);
  const onTrade = site === 'keyforcars';
  const shown = onTrade ? trade : consumer;
  return {
    sku: trade.sku,
    slug: trade.slug,
    urlSlug: (shown ?? trade).slug,
    titleNl: title,
    price: onTrade ? null : priceOf(consumer),
    priceHidden: onTrade,
    inStock: onTrade ? trade.is_in_stock !== false : Boolean(consumer && consumer.is_in_stock !== false),
    url: (shown ?? trade).permalink,
    consumerUrl: consumer?.permalink ?? null,
    category,
    keyType: category ? KEY_TYPE_LABEL[category] ?? null : null,
    buttons: specs.buttons,
    makes,
    fitment: parseFitmentLines(text, makes, thisYear),
    chip: specs.chip,
    blade: specs.blade,
    frequency: specs.frequency,
    image: trade.images?.[0]?.thumbnail ?? trade.images?.[0]?.src ?? null,
    pro: category === 'gereedschap',
  };
}

/* ── loading ──────────────────────────────────────────────────────────── */

const PAGE_SIZE = 100;
const MAX_PAGES = 40;
const TTL_MS = 60 * 60_000;

async function loadShop(origin: string): Promise<StoreProduct[]> {
  const all: StoreProduct[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetch(`${origin}/wp-json/wc/store/v1/products?per_page=${PAGE_SIZE}&page=${page}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
      next: { revalidate: 3600 },
    });
    if (!res.ok) throw new Error(`store_api_${res.status}`);
    const batch = (await res.json()) as StoreProduct[];
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    if (page >= Number(res.headers.get('x-wp-totalpages') ?? page)) break;
  }
  return all;
}

let cached: { at: number; trade: StoreProduct[]; consumer: StoreProduct[] } | null = null;
let loading: Promise<{ trade: StoreProduct[]; consumer: StoreProduct[] }> | null = null;

/** Both shops, at most once an hour per server instance. A failed refresh keeps the last good copy. */
async function loadBoth() {
  if (cached && Date.now() - cached.at < TTL_MS) return cached;
  loading ??= Promise.all([loadShop(SITES.keyforcars.origin), loadShop(SITES.klapsleutels.origin)])
    .then(([trade, consumer]) => {
      cached = { at: Date.now(), trade, consumer };
      return cached;
    })
    .catch((err) => {
      console.error('kfc chat catalogue: loading the shops failed:', err instanceof Error ? err.message : err);
      if (cached) return cached;
      throw err;
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

const built = new Map<string, ChatProduct[]>();

export async function getKfcChatProducts(site: ChatSite): Promise<ChatProduct[]> {
  const both = await loadBoth();
  const key = `${site}:${(both as { at?: number }).at ?? 0}`;
  const hit = built.get(key);
  if (hit) return hit;
  const bySku = new Map(both.consumer.filter((p) => p.sku).map((p) => [p.sku.trim().toUpperCase(), p]));
  const products = both.trade.map((p) => toChatProduct(p, p.sku ? bySku.get(p.sku.trim().toUpperCase()) : undefined, site));
  for (const k of built.keys()) if (k.startsWith(`${site}:`)) built.delete(k);
  built.set(key, products);
  return products;
}
