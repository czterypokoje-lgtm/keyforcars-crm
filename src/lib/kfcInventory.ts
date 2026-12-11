import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { readPhoto, writePhoto } from '@/lib/kfcStockStore';
import { getCrmUser, seesPrices, seesPurchasePrices, type CrmUser } from '@/lib/crmSession';
import { listStaff } from '@/lib/kfcStaff';
import { MOVE_HISTORY, type StockArticle, type StockBatch, type StockBin, type StockDelta, type StockMove, type StockPosition, type StockState } from '@/lib/keyforcarsStock';
import catalog from '@/data/keyforcars-stock.json';
import { ARTICLE_CODE, WORKSHOP_PREFIX } from '@/lib/stockCatalog';
import { binAddress, binLabel, compareBinAddress, parseBinAddress } from '@/lib/kfcBinAddress';
import { gtin } from '@/lib/stockBulkCount';
import { misreadBarcode } from '@/lib/ean13';

/*
 * The KeyForCars stock ledger (migration 0090) behind the existing stock UI.
 *
 * The screens still speak StockState: workshop articles, bins, moves, photos,
 * batches. This module assembles that shape from kfc_articles, kfc_locations,
 * kfc_stock_levels and kfc_stock_moves, and turns every write into one RPC
 * call, so the server computes quantity-after under a row lock and the phone
 * never sends a delta it worked out from a stale screen. The old one-row JSON
 * record (kfc_stock_state) stays for CRM_PREVIEW and the ?demo=1 screen only.
 *
 * Prices: moves carry unit_cost_cents. A warehouse or picker user gets the
 * same payload with every amount removed (stripPrices), so hiding is done
 * where the data leaves the server, not in the component.
 */

export type Position = StockPosition;

const admin = () => createSupabaseAdminClient();
const binCode = /^[A-Z0-9-]{1,24}$/;
const articleCode = ARTICLE_CODE; // KFC-… on KeyForCars, AS24-… on Autosleutel24 (src/lib/stockCatalog.ts)
const MOVE_LIMIT = MOVE_HISTORY;

/** Thrown by the RPCs; mapped to the messages the UI already shows. */
const RPC_MESSAGES: Record<string, [string, number]> = {
  KFC_INSUFFICIENT: ['Onvoldoende voorraad op deze locatie.', 409],
  KFC_HAS_LOCATED_STOCK: ['Dit artikel heeft getelde voorraad. Kies een locatie en bak.', 409],
  KFC_LOCATION_REQUIRED: ['Kies een locatie en bak.', 400],
  KFC_NOT_SHIPPED: ['Deze regel is nog niet verzonden.', 409],
  KFC_RETURN_EXCEEDS: ['Het aantal is hoger dan het aantal dat nog retour kan.', 409],
  KFC_NO_ORDER_LINE: ['Bestelregel niet gevonden.', 404],
  KFC_ZERO_MOVE: ['Het aantal is nul.', 400],
  KFC_BAD_TRANSFER: ['Kies een andere geldige bestemming.', 400],
  KFC_NEGATIVE_COUNT: ['Een telling kan niet negatief zijn.', 400],
  KFC_PART_IS_OUTPUT: ['Het product kan niet ook een onderdeel zijn.', 400],
  KFC_NO_COMPONENTS: ['Voeg minstens één onderdeel toe.', 400],
  KFC_UNKNOWN_ARTICLE: ['Onbekend artikel.', 400],
  KFC_BAD_LABOUR: ['Controleer het arbeidsloon.', 400],
  kfc_count_photos_pkey: ['Een of meer foto\'s zijn al eerder geteld. Haal ze uit de selectie.', 409],
  // Purchase order close (0139).
  KFC_PO_NOT_ORDERED: ['Alleen een bestelde inkooporder kan worden afgesloten.', 409],
  KFC_PO_REASON_REQUIRED: ['Geef een reden voor het afsluiten.', 400],
  KFC_PO_FULLY_RECEIVED: ['Alles is al ontvangen; deze order hoeft niet afgesloten te worden.', 409],
  KFC_PO_NOT_FOUND: ['Inkooporder niet gevonden.', 404],
  KFC_PO_CLOSED: ['Deze inkooporder is afgesloten; er kan niets meer op ontvangen worden.', 409],
  KFC_PO_CANCELLED: ['Deze inkooporder is geannuleerd; er kan niets op ontvangen worden.', 409],
  // Blind receiving (0158).
  KFC_BAD_QUANTITY: ['Controleer het ontvangen aantal.', 400],
  KFC_NO_DEVIATION: ['Deze afwijking bestaat niet (meer).', 404],
  KFC_BAD_RESOLUTION: ['Deze keuze past niet bij deze afwijking.', 400],
  // Drawer addresses (0153).
  KFC_SEVERAL_LOCATIONS: ['Dit artikel ligt op meerdere locaties met voorraad. Niets gewijzigd; boek het zelf over als het naar één lade moet.', 409],
  KFC_QUARANTINE_TARGET: ['Dit adres is geen gewone lade (quarantaine of bus). Kies een ander adres.', 400],
  KFC_BAD_ADDRESS: ['Ongeldig adres. Gebruik kast-rij-kolom, bijvoorbeeld A-07-3.', 400],
  // Raised by other migrations; listed here so their errors read well everywhere.
  KFC_NOT_PICKED: ['Nog niet alles is gepickt. Pick eerst alle regels.', 409],
  KFC_PERIOD_LOCKED: ['Deze periode is afgesloten. Boek op een latere datum of laat de eigenaar de periode heropenen.', 409],
};

export class StockError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

/**
 * PostgREST returns at most 1,000 rows per call; page through for larger reads.
 * Lives here, next to StockError, so every kfc module can use it without an
 * import cycle (kfcOrders re-exports it for its existing importers).
 */
export async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, pageSize = 1000, max = 50000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < max; from += pageSize) {
    const { data, error } = await build(from, from + pageSize - 1);
    if (error) throw new StockError(`Lezen mislukt: ${error.message}`, 500);
    out.push(...(data ?? []));
    if (!data || data.length < pageSize) break;
  }
  return out;
}

function rpcError(error: { message: string }): StockError {
  for (const [code, [message, status]] of Object.entries(RPC_MESSAGES)) {
    if (error.message.includes(code)) return new StockError(message, status);
  }
  return new StockError(`Voorraad boeken mislukt: ${error.message}`, 500);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

type LocationRow = { id: string; shelf: string; box: string; kind: string };

async function locations(): Promise<Map<string, LocationRow>> {
  const { data, error } = await admin().from('kfc_locations').select('id, shelf, box, kind').eq('warehouse', 'main');
  if (error) throw new StockError(`Locaties lezen mislukt: ${error.message}`, 500);
  return new Map((data as LocationRow[]).map((row) => [row.id, row]));
}

export async function returnLocations() {
  return [...(await locations()).values()].filter((location) => location.kind === 'shelf')
    .sort((a, b) => a.shelf.localeCompare(b.shelf) || a.box.localeCompare(b.box));
}

export async function returnShopLine(line: string, quantity: number, location: string, key: string, user: CrmUser) {
  if ((await locations()).get(location)?.kind !== 'shelf') throw new StockError('Kies een geldige retourlocatie.');
  const { error } = await admin().rpc('kfc_return_line', {
    p_line: line, p_quantity: quantity, p_location: location,
    p_key: ['return', line, key].join('-'), p_created_by: user.id,
  });
  if (error) throw rpcError(error);
}

/** The whole record in the shape the screens already render. */
export async function loadState(user: CrmUser): Promise<StockState> {
  const db = admin();
  const [locs, workshop, levels, moves, photos, batches] = await Promise.all([
    locations(),
    db.from('kfc_articles').select('code, name, sku, image, category').like('code', `${WORKSHOP_PREFIX}%`).order('code'),
    // Paged: past 1,000 bins a single call silently dropped the rest, and the screen showed stock as missing.
    fetchAll<{ article_code: string; location_id: string; quantity: number; minimum: number }>((a, b) =>
      db.from('kfc_stock_levels').select('article_code, location_id, quantity, minimum').order('article_code').order('location_id').range(a, b)),
    db.from('kfc_stock_moves')
      .select('article_code, location_id, delta, quantity_after, unit_cost_cents, reason, sales_invoice_id, count_batch_id, note, photo_path, created_at, idempotency_key')
      .order('created_at', { ascending: false }).limit(MOVE_LIMIT),
    fetchAll<{ code: string; photo_version: string }>((a, b) =>
      db.from('kfc_articles').select('code, photo_version').not('photo_version', 'is', null).order('code').range(a, b)),
    db.from('kfc_count_batches').select('id, line_count, created_at, kfc_count_photos (sha256)').order('created_at', { ascending: false }).limit(500),
  ]);
  for (const result of [workshop, moves, batches]) {
    if (result.error) throw new StockError(`Voorraad lezen mislukt: ${result.error.message}`, 500);
  }
  const at = (id: string | null) => (id ? locs.get(id) : undefined);
  const state: StockState = {
    workshop: (workshop.data ?? []).map((row) => ({ id: row.code, name: row.name, sku: row.sku, image: row.image, category: row.category, sources: [] }) as StockArticle),
    bins: levels.map((row): StockBin => ({
      article: row.article_code, shelf: at(row.location_id)?.shelf ?? '', box: at(row.location_id)?.box ?? '',
      quantity: row.quantity, minimum: row.minimum,
    })),
    moves: (moves.data ?? []).map((row): StockMove => {
      const loc = at(row.location_id);
      const move: StockMove = {
        id: row.idempotency_key, article: row.article_code, operation: row.reason === 'received' ? 'receive' : row.reason,
        shelf: loc?.shelf ?? '', box: loc?.box ?? '', delta: row.delta, after: row.quantity_after, time: row.created_at,
      };
      if (row.photo_path) move.photo = true;
      if (row.note) move.note = row.note;
      if (row.unit_cost_cents !== null) move.amountCents = row.unit_cost_cents * Math.abs(row.delta);
      if (row.sales_invoice_id) move.invoiceId = row.sales_invoice_id;
      if (row.count_batch_id) move.batch = row.count_batch_id;
      return move;
    }),
    photos: Object.fromEntries(photos.map((row) => [row.code, row.photo_version])),
    batches: (batches.data ?? []).map((row): StockBatch => ({
      id: row.id, time: row.created_at, lines: row.line_count,
      photos: ((row.kfc_count_photos as { sha256: string }[] | null) ?? []).map((p) => p.sha256),
    })),
  };
  return seesPurchasePrices(user) ? state : stripPrices(state);
}

function stripPrices(state: StockState): StockState {
  return { ...state, moves: state.moves.map((move) => { const { amountCents, ...rest } = move; void amountCents; return rest; }) };
}

/** Physical · unusable · reserved · available · incoming, for articles that have any of them. */
export async function positions(): Promise<Position[]> {
  return fetchAll<Position>((a, b) => admin().from('kfc_stock_position').select('*')
    .or('physical.neq.0,reserved.neq.0,incoming.neq.0').order('article_code').range(a, b));
}

/**
 * What one booking changed, instead of the whole record: every bin of these
 * articles (so a transfer shows both sides), their five numbers, and the moves
 * just booked. Every read is filtered by article_code on an index; nothing
 * here reads a whole table, so a scan costs the same whatever the catalogue.
 */
export async function stockDelta(articles: string[], moves: StockMove[], user: CrmUser, extra: Pick<StockDelta, 'photos' | 'batch'> = {}): Promise<StockDelta> {
  const codes = [...new Set(articles)];
  const priced = seesPurchasePrices(user);
  const delta: StockDelta = {
    articles: codes, bins: [], moves: priced ? moves : moves.map((move) => { const { amountCents, ...rest } = move; void amountCents; return rest; }),
    positions: [], ...extra,
  };
  if (!codes.length) return delta;
  type Level = { article_code: string; quantity: number; minimum: number; kfc_locations: { shelf: string; box: string; kind: string } | null };
  type Line = { article_code: string; quantity: number; received: number };
  const db = admin();
  // Four reads, each filtered by article_code on an index: the levels cache
  // (its primary key), unlocated moves and reservations and order lines (their
  // article indexes). The kfc_stock_position view is not used here: it
  // aggregates the whole ledger behind left joins, so one article costs the
  // same as all of them. The five numbers below are its formula (0090).
  const [levels, unlocated, reserved, ordered] = await Promise.all([
    db.from('kfc_stock_levels').select('article_code, quantity, minimum, kfc_locations!inner (shelf, box, kind)')
      .in('article_code', codes).order('article_code').order('location_id'),
    db.from('kfc_stock_moves').select('article_code, delta').in('article_code', codes).is('location_id', null),
    db.from('kfc_reservations').select('article_code, delta').in('article_code', codes),
    db.from('kfc_purchase_order_lines').select('article_code, quantity, received, kfc_purchase_orders!inner (status)')
      .in('article_code', codes).eq('kfc_purchase_orders.status', 'ordered'),
  ]);
  for (const result of [levels, unlocated, reserved, ordered]) {
    if (result.error) throw new StockError(`Voorraad lezen mislukt: ${result.error.message}`, 500);
  }
  const rows = levels.data as unknown as Level[];
  delta.bins = rows.map((row): StockBin => ({
    article: row.article_code, shelf: row.kfc_locations?.shelf ?? '', box: row.kfc_locations?.box ?? '',
    quantity: row.quantity, minimum: row.minimum,
  }));
  const sum = <T extends { article_code: string }>(list: T[], code: string, value: (row: T) => number) =>
    list.filter((row) => row.article_code === code).reduce((total, row) => total + value(row), 0);
  delta.positions = codes.map((code): StockPosition => {
    const onShelf = sum(rows, code, (row) => (row.kfc_locations?.kind === 'shelf' ? row.quantity : 0));
    const unusable = sum(rows, code, (row) => (row.kfc_locations?.kind === 'quarantine' ? row.quantity : 0));
    const loose = sum(unlocated.data ?? [], code, (row) => row.delta);
    const held = sum(reserved.data ?? [], code, (row) => row.delta);
    const incoming = sum((ordered.data ?? []) as unknown as Line[], code, (row) => Math.max(0, row.quantity - row.received));
    return { article_code: code, physical: onShelf + unusable + loose, unusable, reserved: held, available: onShelf + loose - held, incoming };
  });
  return delta;
}

/** The moves of one bulk count, by its batch id (indexed, migration 0131). */
async function batchMoves(batchId: string): Promise<StockMove[]> {
  const locs = await locations();
  const { data, error } = await admin().from('kfc_stock_moves')
    .select('article_code, location_id, delta, quantity_after, unit_cost_cents, reason, sales_invoice_id, count_batch_id, note, photo_path, created_at, idempotency_key')
    .eq('count_batch_id', batchId).order('created_at', { ascending: false });
  if (error) throw new StockError(`Voorraad lezen mislukt: ${error.message}`, 500);
  return (data ?? []).map((row) => {
    const loc = row.location_id ? locs.get(row.location_id) : undefined;
    return toMove(row, loc?.shelf ?? '', loc?.box ?? '');
  });
}

/**
 * Barcode → article code, for scanning: the manufacturer's EAN on a product,
 * next to our own label code. Only barcodes that belong to exactly one
 * article: a barcode on two cards cannot pick one, so it stays "unknown".
 */
export async function barcodeIndex(): Promise<Record<string, string>> {
  const rows = await fetchAll<{ code: string; ean: string[] | null }>((a, b) =>
    admin().from('kfc_articles').select('code, ean').neq('ean', '{}').order('code').range(a, b));
  const index: Record<string, string> = {};
  const shared = new Set<string>();
  for (const row of rows) {
    for (const raw of row.ean ?? []) {
      const key = raw.trim().toUpperCase();
      if (!key) continue;
      if (index[key] && index[key] !== row.code) shared.add(key);
      else index[key] = row.code;
    }
  }
  for (const key of shared) delete index[key];
  return index;
}

const BARCODE = /^[0-9A-Za-z.\-]{4,40}$/;

/**
 * Teach the system a barcode while counting: the scan was unknown, the person
 * picked the article, and from now on that barcode finds it. Appends only
 * (never removes one), through the same checked write the article editor uses
 * (migration 0134): a barcode that already belongs to another article is
 * refused there, and the change lands in the article's history.
 */
export async function linkBarcode(article: string, barcode: string, user: CrmUser): Promise<void> {
  const code = gtin(barcode.trim());
  if (!articleCode.test(article) || !BARCODE.test(code)) throw new StockError('Controleer de barcode (4 tot 40 letters, cijfers, punt of streepje).');
  // A GS1 number whose check digit fails is a blurred read, not a product: binding it would make every later scan wrong.
  if (misreadBarcode(code)) throw new StockError('Barcode niet goed gelezen, probeer opnieuw.', 400);
  const db = admin();
  const current = await db.from('kfc_articles').select('ean').eq('code', article).maybeSingle();
  if (current.error) throw new StockError(`Artikel lezen mislukt: ${current.error.message}`, 500);
  if (!current.data) throw new StockError('Onbekend artikel.', 404);
  const ean = (current.data.ean as string[] | null) ?? [];
  if (ean.some((existing) => existing.trim().toUpperCase() === code.toUpperCase())) return;
  if (ean.length >= 20) throw new StockError('Dit artikel heeft al 20 barcodes.', 409);
  const { error } = await db.rpc('kfc_bulk_update_articles', {
    p_changes: [{ code: article, before: { ean }, after: { ean: [...ean, code] } }], p_user: user.id,
  });
  if (!error) return;
  const taken = /KFC_DUPLICATE_BARCODE:(\S+)/.exec(error.message);
  if (taken) throw new StockError(`Barcode ${taken[1]} hoort al bij een ander artikel.`, 409);
  if (error.message.includes('KFC_CONFLICT')) throw new StockError('Het artikel is intussen gewijzigd. Probeer het opnieuw.', 409);
  throw new StockError(`Barcode koppelen mislukt: ${error.message}`, 500);
}

export async function articleExists(code: string): Promise<boolean> {
  const { data } = await admin().from('kfc_articles').select('code').eq('code', code).maybeSingle();
  return !!data;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

async function locationId(shelf: string, box: string, create: boolean): Promise<string | null> {
  const db = admin();
  const found = await db.from('kfc_locations').select('id').eq('warehouse', 'main').eq('shelf', shelf).eq('box', box).maybeSingle();
  if (found.data) return found.data.id;
  if (!create) return null;
  const made = await db.from('kfc_locations').insert({ warehouse: 'main', shelf, box }).select('id').single();
  if (made.error?.code === '23505') {
    // Another phone created this bin a moment ago: use theirs.
    const again = await db.from('kfc_locations').select('id').eq('warehouse', 'main').eq('shelf', shelf).eq('box', box).maybeSingle();
    if (again.data) return again.data.id;
  }
  if (made.error) throw new StockError(`Locatie aanmaken mislukt: ${made.error.message}`, 500);
  return made.data.id;
}

async function levelExists(article: string, location: string): Promise<boolean> {
  const { data } = await admin().from('kfc_stock_levels').select('article_code').eq('article_code', article).eq('location_id', location).maybeSingle();
  return !!data;
}

export interface MovementInput {
  article: string; operation: string; shelf: string; box: string; quantity: number; minimum: number;
  destinationShelf?: string; destinationBox?: string; note?: string; amountCents?: number; invoiceId?: string;
  image?: Uint8Array; key: string;
}

/**
 * One booking from the stock form, with the validation the JSON version did.
 * `key` is the client's mutationId: a retry with the same key returns the move
 * already booked, a retry with different content is refused by the RPC's
 * unique key.
 *
 * Returns the moves booked, newest first: two for a transfer (out, in), none
 * for a count that found what the ledger already said.
 */
export async function bookMovement(input: MovementInput, user: CrmUser): Promise<StockMove[]> {
  const { article, operation, shelf, box, quantity, minimum } = input;
  const unlocated = shelf === '' && box === '' && ['receive', 'issue', 'sale', 'return'].includes(operation);
  if (!['count', 'receive', 'issue', 'sale', 'return', 'transfer'].includes(operation) || !articleCode.test(article) ||
      (!unlocated && (!binCode.test(shelf) || !binCode.test(box))) ||
      !Number.isSafeInteger(quantity) || quantity < (operation === 'count' ? 0 : 1) || quantity > 1_000_000 ||
      !Number.isSafeInteger(minimum) || minimum < 0 || minimum > 1_000_000) {
    throw new StockError('Controleer artikel, locatie, bakcode en aantallen.');
  }
  if (!(await articleExists(article))) throw new StockError('Onbekend artikel.');
  const photoPath = input.image ? `stock-${input.key}.jpg` : null;
  const unitCost = input.amountCents !== undefined && quantity > 0 ? Math.round(input.amountCents / quantity) : null;
  const db = admin();

  if (operation === 'count') {
    const location = await locationId(shelf, box, true);
    if (input.image) await writePhoto(photoPath!, input.image);
    const { data, error } = await db.rpc('kfc_count_bin', {
      p_article: article, p_location: location, p_counted: quantity, p_minimum: minimum, p_key: input.key,
      p_created_by: user.id, p_note: input.note || null, p_photo_path: photoPath,
    });
    if (error) throw rpcError(error);
    return data ? [toMove(data, shelf, box)] : [];
  }

  if (operation === 'transfer') {
    const { destinationShelf = '', destinationBox = '' } = input;
    if (!binCode.test(destinationShelf) || !binCode.test(destinationBox) || (destinationShelf === shelf && destinationBox === box)) {
      throw new StockError('Kies een andere geldige bestemming.');
    }
    const [from, to] = await Promise.all([locationId(shelf, box, false), locationId(destinationShelf, destinationBox, false)]);
    if (!from || !(await levelExists(article, from))) throw new StockError('Tel deze locatie eerst.', 409);
    if (!to || !(await levelExists(article, to))) throw new StockError('Tel de bestemming eerst, ook als deze leeg is.', 409);
    const { error } = await db.rpc('kfc_transfer', { p_article: article, p_from: from, p_to: to, p_quantity: quantity, p_key: input.key, p_created_by: user.id, p_note: input.note || null });
    if (error) throw rpcError(error);
    // Both sides, so the screen can show the source and the destination bin.
    const { data } = await db.from('kfc_stock_moves').select('*').in('idempotency_key', [`${input.key}:out`, `${input.key}:in`]);
    const side = (suffix: string, at: [string, string]) => {
      const row = (data ?? []).find((move) => move.idempotency_key === `${input.key}:${suffix}`);
      return row ? [toMove(row, at[0], at[1])] : [];
    };
    return [...side('out', [shelf, box]), ...side('in', [destinationShelf, destinationBox])];
  }

  let location: string | null = null;
  if (!unlocated) {
    location = await locationId(shelf, box, false);
    if (!location || !(await levelExists(article, location))) throw new StockError('Tel deze locatie eerst.', 409);
  }
  const outgoing = operation === 'issue' || operation === 'sale';
  if (input.image) await writePhoto(photoPath!, input.image);
  const { data, error } = await db.rpc('kfc_book_move', {
    p_article: article, p_location: location, p_delta: outgoing ? -quantity : quantity,
    p_reason: operation === 'receive' ? 'received' : operation, p_key: input.key,
    p_unit_cost_cents: unitCost, p_note: input.note || null, p_photo_path: photoPath, p_created_by: user.id,
    p_sales_invoice_id: input.invoiceId ?? null,
  });
  if (error) throw rpcError(error);
  return [toMove(data, shelf, box)];
}

function toMove(row: Record<string, unknown>, shelf: string, box: string): StockMove {
  const move: StockMove = {
    id: row.idempotency_key as string, article: row.article_code as string,
    operation: row.reason === 'received' ? 'receive' : (row.reason as string), shelf, box,
    delta: row.delta as number, after: (row.quantity_after as number | null), time: row.created_at as string,
  };
  if (row.photo_path) move.photo = true;
  if (row.note) move.note = row.note as string;
  if (row.unit_cost_cents !== null && row.unit_cost_cents !== undefined) move.amountCents = (row.unit_cost_cents as number) * Math.abs(move.delta);
  if (row.sales_invoice_id) move.invoiceId = row.sales_invoice_id as string;
  if (row.count_batch_id) move.batch = row.count_batch_id as string;
  return move;
}

/** Bulk photo count: lines are (article, shelf, box, quantity); every line or none. */
export async function bulkCount(batchId: string, photos: string[], lines: { article: string; shelf: string; box: string; quantity: number }[], user: CrmUser): Promise<number> {
  const mapped = [];
  for (const line of lines) {
    if (!(await articleExists(line.article))) throw new StockError(`Onbekend artikel ${line.article}.`);
    mapped.push({ article: line.article, location: await locationId(line.shelf, line.box, true), quantity: line.quantity });
  }
  const { data, error } = await admin().rpc('kfc_bulk_count', { p_batch_id: batchId, p_photos: photos, p_lines: mapped, p_created_by: user.id });
  if (error) throw rpcError(error);
  return data as number;
}

// ---------------------------------------------------------------------------
// Drawer addresses (0153): "Adressen toewijzen". A-07-3 is shelf 'A', box '07-3'
// (src/lib/kfcBinAddress.ts); kfc_assign_bin moves what the article has to that
// drawer and leaves it with one address.
// ---------------------------------------------------------------------------

export interface BinAssignRow {
  sku: string; address: string; article: string | null; name: string;
  /** Where the article lies now: address and quantity per shelf level. */
  current: { address: string; quantity: number }[];
  problem: string; saved?: boolean; moved?: number;
}

const ASSIGN_SKU = /^[^\t\r\n"\\,()%*]{1,80}$/;

/**
 * One line per drawer: a SKU (or article code) and an address. Every line is
 * resolved to exactly one article and checked; with `key` the good lines are
 * saved, each in its own transaction, and a line that fails says why. Without
 * it nothing is written: that is the preview. A retry with the same key books
 * nothing twice.
 */
export async function assignBins(lines: { sku: string; address: string }[], key: string | null, user: CrmUser): Promise<BinAssignRow[]> {
  if (!lines.length || lines.length > 500) throw new StockError('Tussen 1 en 500 regels per keer.');
  const db = admin();
  const wanted = lines.map((line) => ({ sku: line.sku.trim().toUpperCase(), typed: line.sku.trim(), address: line.address.trim().toUpperCase() }));
  const names = [...new Set(wanted.flatMap((line) => [line.sku, line.typed]).filter((sku) => ASSIGN_SKU.test(sku)))];
  const found = new Map<string, { code: string; name: string; sku: string | null }>();
  for (let from = 0; from < names.length; from += 200) {
    const chunk = names.slice(from, from + 200);
    const [bySku, byCode] = await Promise.all([
      db.from('kfc_articles').select('code, name, sku').in('sku', chunk),
      db.from('kfc_articles').select('code, name, sku').in('code', chunk),
    ]);
    if (bySku.error || byCode.error) throw new StockError('Artikelen zoeken mislukt.', 500);
    for (const row of [...bySku.data, ...byCode.data]) found.set(row.code, row);
  }
  const codesOf = new Map<string, string[]>();
  for (const row of found.values()) {
    for (const name of new Set([row.code, (row.sku ?? '').toUpperCase()])) if (name) codesOf.set(name, [...(codesOf.get(name) ?? []), row.code]);
  }
  type Level = { article_code: string; quantity: number; kfc_locations: { warehouse: string; shelf: string; box: string; kind: string; technician_id: string | null } | null };
  const codes = [...found.keys()];
  const current = new Map<string, { address: string; quantity: number }[]>();
  for (let from = 0; from < codes.length; from += 200) {
    const levels = await fetchAll<Level>((a, b) => db.from('kfc_stock_levels')
      .select('article_code, quantity, kfc_locations!inner (warehouse, shelf, box, kind, technician_id)')
      .in('article_code', codes.slice(from, from + 200)).order('article_code').order('location_id').range(a, b) as unknown as PromiseLike<{ data: Level[] | null; error: { message: string } | null }>);
    for (const level of levels) {
      const loc = level.kfc_locations;
      if (!loc || loc.warehouse !== 'main' || loc.kind !== 'shelf' || loc.technician_id) continue;
      current.set(level.article_code, [...(current.get(level.article_code) ?? []), { address: binAddress(loc.shelf, loc.box), quantity: level.quantity }]);
    }
  }
  for (const list of current.values()) list.sort((a, b) => b.quantity - a.quantity || compareBinAddress(a.address, b.address));
  const noShelf = new Set([...(await locations()).values()].filter((loc) => loc.kind !== 'shelf').map((loc) => binAddress(loc.shelf, loc.box)));

  const seen = new Set<string>();
  const rows = wanted.map((line): BinAssignRow & { shelf: string; box: string } => {
    const target = parseBinAddress(line.address);
    const matches = ASSIGN_SKU.test(line.sku) ? codesOf.get(line.sku) ?? [] : [];
    const article = matches.length === 1 ? found.get(matches[0])! : null;
    const here = article ? current.get(article.code) ?? [] : [];
    const row = { sku: line.sku, address: line.address, article: article?.code ?? null, name: article?.name ?? '', current: here, shelf: target?.shelf ?? '', box: target?.box ?? '' };
    const problem = !line.sku || !line.address ? 'Gebruik SKU;ADRES, bijvoorbeeld BMRC14;A-07-3.'
      : !target ? RPC_MESSAGES.KFC_BAD_ADDRESS[0]
      : matches.length > 1 ? 'Meerdere artikelen met deze SKU. Gebruik de artikelcode.'
      : !article ? 'Onbekende SKU of artikelcode.'
      : seen.has(article.code) ? 'Dit artikel staat al eerder in de lijst.'
      : noShelf.has(line.address) ? RPC_MESSAGES.KFC_QUARANTINE_TARGET[0]
      : here.filter((level) => level.quantity !== 0).length > 1 ? RPC_MESSAGES.KFC_SEVERAL_LOCATIONS[0]
      : '';
    if (article && target) seen.add(article.code);
    return { ...row, problem };
  });

  if (key) {
    // A few at a time: every line is its own transaction on its own article.
    const todo = rows.filter((row) => !row.problem);
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const row = todo[next++];
        const { data, error } = await db.rpc('kfc_assign_bin', { p_article: row.article, p_shelf: row.shelf, p_box: row.box, p_key: `assign-${key}-${row.article}`, p_created_by: user.id });
        if (error) row.problem = error.code === '42883' || error.code === 'PGRST202' ? 'Adressen toewijzen werkt nog niet. Voer supabase/migrations/0153_kfc_assign_bin.sql uit.' : rpcError(error).message;
        else { row.saved = true; row.moved = data as number; }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }
  return rows.map(({ shelf, box, ...row }) => { void shelf; void box; return row; });
}

/** A workshop article made on the spot (no shop listing): KFC-3-<n>. */
/** An article whose code, SKU or EAN is exactly this scan, or null. Case-insensitive for code and SKU. */
export async function findArticlesByScan(scan: string) {
  const key = scan.trim();
  if (!key || key.length > 80) return [];
  const db = admin();
  const query = () => db.from('kfc_articles').select('code, name, sku, tracking');
  const exact = key.replace(/[\\%_]/g, (char) => '\\' + char);
  // A barcode learned as 12 digits (UPC-A) and scanned as 13 (EAN-13 with a leading 0), or the other way round, is one barcode.
  const barcodes = [...new Set([key, gtin(key)])];
  const results = await Promise.all([query().ilike('code', exact), query().ilike('sku', exact), query().ilike('supplier_ref', exact), ...barcodes.map((barcode) => query().contains('ean', [barcode]))]);
  const matches = new Map<string, { id: string; name: string; sku: string; tracking: string }>();
  for (const result of results) {
    if (result.error) throw new StockError('Artikelen zoeken mislukt.', 500);
    for (const row of result.data) matches.set(row.code, { id: row.code, name: row.name, sku: row.sku ?? '', tracking: row.tracking });
  }
  return [...matches.values()];
}

/**
 * A new workshop article, opened once: an existing article with the same SKU or
 * EAN is returned instead of a second card (spec S2). The code takes the highest
 * number in use + 1, not the row count, so a deleted card cannot cause a clash.
 */
export type ArticleCondition = 'new' | 'opened' | 'used';

export async function newArticle(name: string, sku: string, ean: string | null = null, condition: ArticleCondition = 'new', ref = '', category = 'Werkplaats', tracking = condition === 'used' ? 'serial' : 'quantity', cost: number | null = null): Promise<string> {
  const { data: code, error } = await admin().rpc('kfc_quick_article_details', {
    p_prefix: WORKSHOP_PREFIX, p_name: name, p_sku: sku, p_ean: ean, p_condition: condition, p_ref: ref, p_category: category, p_tracking: tracking, p_cost: cost,
  });
  if (error?.message.includes('KFC_AMBIGUOUS_CARD')) throw new StockError('Meerdere artikelen gevonden. Kies een artikel.', 409);
  if (error) throw new StockError('Artikel aanmaken mislukt.', 500);
  return code;
}

/** Returns the new photo version, so the caller can patch it in without re-reading the record. */
export async function setArticlePhoto(code: string, image: Uint8Array): Promise<string> {
  if (!(await articleExists(code))) throw new StockError('Onbekend artikel.');
  await writePhoto(`${code}.jpg`, image);
  const version = `${Date.now()}`;
  const { error } = await admin().from('kfc_articles').update({ photo_version: version, updated_at: new Date().toISOString() }).eq('code', code);
  if (error) throw new StockError(`Foto opslaan mislukt: ${error.message}`, 500);
  return version;
}

export async function movementPhoto(key: string): Promise<Uint8Array | null> {
  const { data } = await admin().from('kfc_stock_moves').select('photo_path').eq('idempotency_key', key).maybeSingle();
  return data?.photo_path ? readPhoto(data.photo_path) : null;
}

export async function articlePhoto(code: string): Promise<Uint8Array | null> {
  const { data } = await admin().from('kfc_articles').select('photo_version').eq('code', code).maybeSingle();
  return data?.photo_version ? readPhoto(`${code}.jpg`) : null;
}

/** Same fingerprint rule as the JSON version, so a reused mutationId with other content is caught. */
export const requestFingerprint = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const newKey = () => randomUUID();
export { getCrmUser };

// ---------------------------------------------------------------------------
// Route handlers, same contract as the JSON version in voorraad-local/route.ts
// ---------------------------------------------------------------------------

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
/** Past this many articles in one bulk count a reload is the smaller answer. */
const DELTA_ARTICLES = 200;
const jpeg = (image: Uint8Array) => new Response(new Uint8Array(image), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' } });
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

/** A base64 JPEG from the form, or a StockError. */
function decodeJpeg(photo: unknown, max: number): Uint8Array {
  if (typeof photo !== 'string' || photo.length > max || !/^[A-Za-z0-9+/]+={0,2}$/.test(photo)) throw new StockError('Kies een kleinere geldige foto.');
  const image = Buffer.from(photo, 'base64');
  if (image[0] !== 0xff || image[1] !== 0xd8 || image.at(-2) !== 0xff || image.at(-1) !== 0xd9) throw new StockError('Gebruik een geldige JPEG-foto.');
  return image;
}

const bundledIds = new Set((catalog as StockArticle[]).map((article) => article.id));

/**
 * Article cards that exist only in the database (imported in Artikelbeheer or by SQL), in the catalogue's shape.
 * The stock screens work from the bundled shop catalogue (src/data/keyforcars-stock.json); without these, a card
 * added after the build could not be found, scanned or counted there. Workshop articles come with the state.
 */
export async function databaseCatalog(): Promise<StockArticle[]> {
  const rows = await fetchAll<{ code: string; name: string; sku: string | null; image: string | null; category: string | null }>((from, to) =>
    admin().from('kfc_articles').select('code, name, sku, image, category').not('code', 'like', `${WORKSHOP_PREFIX}%`).order('code').range(from, to));
  return rows.filter((row) => !bundledIds.has(row.code))
    .map((row) => ({ id: row.code, name: row.name, sku: row.sku ?? '', image: row.image ?? '', category: row.category ?? '', sources: [] }));
}

export async function kfcGet(query: URLSearchParams): Promise<Response> {
  const user = await getCrmUser();
  if (!user) return reply({ error: 'Niet ingelogd' }, 401);
  try {
    const movement = query.get('movement');
    if (movement) {
      if (!uuid.test(movement)) return reply({}, 404);
      const image = await movementPhoto(movement);
      return image ? jpeg(image) : reply({}, 404);
    }
    const photo = query.get('foto');
    if (photo) {
      if (!articleCode.test(photo)) return reply({}, 404);
      const image = await articlePhoto(photo);
      return image ? jpeg(image) : reply({}, 404);
    }
    const state = await loadState(user);
    const wantPositions = query.get('positions') === '1';
    const wantCatalog = query.get('movementCatalog') === '1';
    if (!wantPositions && !wantCatalog) return reply(state);
    const used = new Set(state.moves.map((move) => move.article));
    return reply({
      state,
      // barcodes: what a scan may match besides our own label code (see barcodeIndex). An extra:
      // if it cannot be read, scanning falls back to code and SKU and the stock screen still loads.
      ...(wantPositions ? { positions: await positions(), barcodes: await barcodeIndex().catch((error: unknown) => { console.error('[stock] barcode index failed', error); return {}; }) } : {}),
      ...(wantCatalog ? { catalog: [...catalog, ...await databaseCatalog()].filter((article) => used.has(article.id)) } : {}),
    });
  } catch (error) {
    if (error instanceof StockError) return reply({ error: error.message }, error.status);
    throw error;
  }
}

export async function kfcPost(input: Record<string, unknown>): Promise<Response> {
  const user = await getCrmUser();
  if (!user) return reply({ error: 'Niet ingelogd' }, 401);
  // `patch: 1` from the client: answer with what changed instead of the whole
  // record. A client from before that keeps getting the full state.
  const patch = input.patch === 1 || input.patch === true;
  try {
    if (input.operation === 'photo') {
      if (typeof input.article !== 'string' || !articleCode.test(input.article)) throw new StockError('Onbekend artikel.');
      const version = await setArticlePhoto(input.article, decodeJpeg(input.photo, 240_000));
      if (patch) return reply({ delta: { articles: [], bins: [], moves: [], positions: [], photos: { [input.article]: version } } });
      return reply({ state: await loadState(user) });
    }
    if (input.operation === 'linkBarcode') {
      await linkBarcode(typeof input.article === 'string' ? input.article : '', typeof input.barcode === 'string' ? input.barcode : '', user);
      return reply({ ok: true, barcodes: await barcodeIndex() });
    }
    if (input.operation === 'new') {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      const sku = typeof input.sku === 'string' ? input.sku.trim() : '';
      if (!name || name.length > 180 || sku.length > 80) throw new StockError('Controleer de artikelnaam en SKU.');
      const id = await newArticle(name, sku);
      return reply({ state: await loadState(user), id });
    }
    if (input.operation === 'bulkCount') {
      const { batchId, photos, lines } = input;
      if (typeof batchId !== 'string' || !uuid.test(batchId)) throw new StockError('Ongeldige tellingreferentie.');
      if (!Array.isArray(photos) || photos.length > 300 || !photos.every((hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))) throw new StockError('Ongeldige fotolijst.');
      if (!Array.isArray(lines) || !lines.length || lines.length > 500) throw new StockError('Tussen 1 en 500 regels per telling.');
      const seen = new Set<string>();
      const clean = lines.map((line) => {
        const { article, shelf, box, quantity } = (line ?? {}) as Record<string, unknown>;
        if (typeof article !== 'string' || !articleCode.test(article) || typeof shelf !== 'string' || typeof box !== 'string' ||
            !binCode.test(shelf) || !binCode.test(box) || typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 0 || quantity > 1_000_000) {
          throw new StockError(`Controleer artikel, locatie en aantal bij ${String(article).slice(0, 40)}.`);
        }
        const key = `${article}/${shelf}/${box}`;
        if (seen.has(key)) throw new StockError(`Dubbele regel voor ${article} op ${binLabel(shelf, box, ' · ')}.`);
        seen.add(key);
        return { article, shelf, box, quantity };
      });
      const saved = await bulkCount(batchId, photos as string[], clean, user);
      const codes = [...new Set(clean.map((line) => line.article))];
      if (patch && codes.length <= DELTA_ARTICLES) {
        if (saved === 0) return reply({ delta: { articles: [], bins: [], moves: [], positions: [] }, duplicate: true });
        const batch: StockBatch = { id: batchId, time: new Date().toISOString(), lines: clean.length, photos: photos as string[] };
        return reply({ delta: await stockDelta(codes, await batchMoves(batchId), user, { batch }), saved });
      }
      const state = await loadState(user);
      return saved === 0 ? reply({ state, duplicate: true }) : reply({ state, saved });
    }

    const requestedId = input.mutationId;
    if (requestedId !== undefined && (typeof requestedId !== 'string' || !uuid.test(requestedId))) throw new StockError('Ongeldige boekingsreferentie.');
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (note.length > 500) throw new StockError('De notitie is te lang.');
    const amountCents = input.amountCents;
    if (amountCents !== undefined && ((input.operation !== 'sale' && input.operation !== 'receive') ||
      typeof amountCents !== 'number' || !Number.isSafeInteger(amountCents) || amountCents < 0 || amountCents > 100_000_000)) {
      throw new StockError('Controleer het bedrag in euro.');
    }
    const invoiceId = input.invoiceId;
    if (invoiceId !== undefined && (input.operation !== 'sale' || typeof invoiceId !== 'string' || !uuid.test(invoiceId))) throw new StockError('Ongeldige factuur-ID.');
    if (typeof invoiceId === 'string') {
      const invoice = await admin().from('sales_invoices').select('id').eq('id', invoiceId).maybeSingle();
      if (invoice.error) throw new StockError('De factuur kon niet worden gecontroleerd.', 503);
      if (!invoice.data) throw new StockError('Factuur niet gevonden.', 404);
    }
    const image = input.photo === undefined ? undefined : decodeJpeg(input.photo, 400_000);
    const str = (value: unknown) => (typeof value === 'string' ? value : '');
    const movement = await bookMovement({
      article: str(input.article), operation: str(input.operation), shelf: str(input.shelf), box: str(input.box),
      quantity: Number(input.quantity), minimum: Number(input.minimum ?? 0),
      destinationShelf: str(input.destinationShelf), destinationBox: str(input.destinationBox),
      note, amountCents: amountCents as number | undefined, invoiceId: invoiceId as string | undefined,
      image, key: typeof requestedId === 'string' ? requestedId : newKey(),
    }, user);
    // `movement` stays the move the screen shows (the source side of a transfer), as before.
    if (patch) {
      const delta = await stockDelta([str(input.article)], movement, user);
      return reply({ delta, movement: delta.moves[0] ?? null });
    }
    return reply({ state: await loadState(user), movement: movement[0] ?? null });
  } catch (error) {
    if (error instanceof StockError) return reply({ error: error.message }, error.status);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Purchasing: what is on order at the supplier. Feeds Incoming; receiving by
// scan is the only writer of 'received' moves.
// ---------------------------------------------------------------------------

/**
 * quantity, received and unit_cost_cents are null for a user who counts blind
 * (0158): the expected number must not reach that browser at all, so the screen
 * shows the blind receive form exactly when quantity is null.
 */
export interface PurchaseLine { photos: number[]; id: string; article_code: string; name: string; sku: string; quantity: number | null; received: number | null; unit_cost_cents: number | null }
export interface PurchaseOrder {
  id: string; supplier: string; supplier_id: string | null; status: PurchaseOrderStatus; expected_on: string | null;
  note: string | null; created_at: string; ordered_at: string | null; received_at: string | null; lines: PurchaseLine[];
  /** The supplier's invoice number, and whether its PDF/photo is attached (0111). */
  invoice_ref: string | null; document_type: string | null;
  /** Closed short (0139): the rest will not come. Lines keep ordered and received. */
  closed_at: string | null; close_reason: string | null;
}
export type PurchaseOrderStatus = 'draft' | 'ordered' | 'received' | 'cancelled' | 'closed';

export async function listPurchaseOrders(user: CrmUser): Promise<PurchaseOrder[]> {
  const { data, error } = await admin().from('kfc_purchase_orders')
    .select('id, supplier, supplier_id, status, expected_on, note, created_at, ordered_at, received_at, invoice_ref, document_type, closed_at, close_reason, kfc_purchase_order_lines (id, article_code, quantity, received, unit_cost_cents, kfc_stock_moves(id,kfc_receipt_photos(move_id)), kfc_articles (name, sku))')
    .order('created_at', { ascending: false }).limit(200);
  if (error) throw new StockError(`Inkooporders lezen mislukt: ${error.message}`, 500);
  const blind = await countsBlind(user);
  const prices = !blind && seesPurchasePrices(user);
  return (data ?? []).map((row) => {
    const lines = (row.kfc_purchase_order_lines as unknown as { kfc_stock_moves: { id: number; kfc_receipt_photos: { move_id: number } | null }[]; id: string; article_code: string; quantity: number; received: number; unit_cost_cents: number | null; kfc_articles: { name: string; sku: string } | null }[]) ?? [];
    return {
      id: row.id, supplier: row.supplier, supplier_id: row.supplier_id ?? null, status: row.status, expected_on: row.expected_on, note: row.note,
      created_at: row.created_at, ordered_at: row.ordered_at, received_at: row.received_at,
      invoice_ref: row.invoice_ref ?? null, document_type: row.document_type ?? null,
      closed_at: row.closed_at ?? null, close_reason: row.close_reason ?? null,
      lines: lines.map((line) => ({
        photos: line.kfc_stock_moves.filter(move => move.kfc_receipt_photos?.move_id).map(move => move.id), id: line.id, article_code: line.article_code, name: line.kfc_articles?.name ?? line.article_code, sku: line.kfc_articles?.sku ?? '',
        quantity: blind ? null : line.quantity, received: blind ? null : line.received, unit_cost_cents: prices ? line.unit_cost_cents : null,
      })),
    };
  });
}

export interface NewPurchaseOrder { supplier: string; supplier_id?: string | null; expected_on?: string | null; note?: string | null; invoice_ref?: string | null; lines: { article: string; quantity: number; unit_cost_cents?: number | null }[] }

const cleanInvoiceRef = (value: string | null | undefined) => {
  const ref = (value ?? '').trim();
  if (ref.length > 80) throw new StockError('Factuurnummer is te lang (max. 80 tekens).');
  return ref || null;
};

/**
 * The supplier account for an order (0130): the picked supplier_id, or, for an
 * old caller that still sends a name, the supplier with that name (created
 * when new). The name on the order is the account's name at the time.
 */
async function orderSupplier(input: NewPurchaseOrder, user: CrmUser): Promise<{ id: string; name: string }> {
  const db = admin();
  if (input.supplier_id) {
    const { data } = await db.from('kfc_suppliers').select('id, name, active').eq('id', input.supplier_id).maybeSingle();
    if (!data) throw new StockError('Leverancier niet gevonden.', 404);
    if (!data.active) throw new StockError('Deze leverancier staat op inactief.', 409);
    return { id: data.id, name: data.name };
  }
  const name = input.supplier.trim();
  if (!name || name.length > 120) throw new StockError('Kies een leverancier.');
  const found = await db.from('kfc_suppliers').select('id, name').ilike('name', name.replace(/[\\%_]/g, (c) => '\\' + c)).limit(1);
  if (found.data?.[0]) return found.data[0];
  const created = await db.from('kfc_suppliers').insert({ name, created_by: user.id }).select('id, name').single();
  if (created.error) throw new StockError(`Leverancier aanmaken mislukt: ${created.error.message}`, 500);
  return created.data;
}

/** A draft purchase order. `article` may be the code (KFC-1-…) or the SKU. */
export async function createPurchaseOrder(input: NewPurchaseOrder, user: CrmUser): Promise<string> {
  const account = await orderSupplier(input, user);
  const supplier = account.name;
  if (input.expected_on && !/^\d{4}-\d{2}-\d{2}$/.test(input.expected_on)) throw new StockError('Controleer de verwachte datum.');
  if (!input.lines.length || input.lines.length > 200) throw new StockError('Tussen 1 en 200 regels per inkooporder.');
  const db = admin();
  const lines = [];
  for (const line of input.lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 100_000) throw new StockError('Controleer de aantallen.');
    if (line.unit_cost_cents != null && (!Number.isSafeInteger(line.unit_cost_cents) || line.unit_cost_cents < 0 || line.unit_cost_cents > 100_000_000)) throw new StockError('Controleer de inkoopprijs.');
    const key = line.article.trim().toUpperCase();
    const found = await db.from('kfc_articles').select('code').or(`code.eq.${key},sku.eq.${key}`).limit(2);
    if (found.error || found.data?.length !== 1) throw new StockError(`Artikel ${key} niet eenduidig gevonden.`);
    lines.push({ article_code: found.data[0].code, quantity: line.quantity, unit_cost_cents: line.unit_cost_cents ?? null });
  }
  const invoice_ref = cleanInvoiceRef(input.invoice_ref);
  const po = await db.from('kfc_purchase_orders').insert({ supplier, supplier_id: account.id, expected_on: input.expected_on || null, note: input.note?.trim() || null, invoice_ref, created_by: user.id }).select('id').single();
  if (po.error) throw new StockError(`Inkooporder aanmaken mislukt: ${po.error.message}`, 500);
  const inserted = await db.from('kfc_purchase_order_lines').insert(lines.map((line) => ({ ...line, po_id: po.data.id })));
  if (inserted.error) throw new StockError(`Regels opslaan mislukt: ${inserted.error.message}`, 500);
  return po.data.id;
}

export async function setPurchaseOrderStatus(id: string, status: 'ordered' | 'cancelled'): Promise<void> {
  const db = admin();
  const current = await db.from('kfc_purchase_orders').select('status').eq('id', id).maybeSingle();
  if (!current.data) throw new StockError('Inkooporder niet gevonden.', 404);
  if (current.data.status !== 'draft') throw new StockError('Alleen een concept kan besteld of geannuleerd worden.', 409);
  const { error } = await db.from('kfc_purchase_orders')
    .update(status === 'ordered' ? { status, ordered_at: new Date().toISOString() } : { status }).eq('id', id);
  if (error) throw new StockError(`Status wijzigen mislukt: ${error.message}`, 500);
}

/** Note on a purchase order that a purchase invoice made; also how it is found back. */
export const INVOICE_ORDER_NOTE = 'Van inkoopfactuur ';

/**
 * The purchase order that carries the goods of invoice lines without an order
 * (0149 keeps the three-way match: the invoice books prices, only a receipt
 * books stock). One 'ordered' order per invoice, so the warehouse receives
 * those goods on the Inkoop screen like any other order. It is found back by
 * supplier + invoice number + this note, so saving the same draft twice reuses
 * it instead of ordering again.
 *
 * Returns one order line id per line, in the order given; `stale` are its lines
 * the draft no longer bills (delete them after the invoice stopped pointing at
 * them) and `created` says whether the order is new (cancel it when the save
 * that asked for it fails).
 */
export async function orderForPurchaseInvoice(
  supplierId: string, invoiceRef: string, lines: { article_code: string; quantity: number; unit_cost_cents: number }[], user: CrmUser,
): Promise<{ po: string; lineIds: string[]; stale: string[]; created: boolean }> {
  const db = admin();
  const ref = cleanInvoiceRef(invoiceRef);
  if (!ref) throw new StockError('Vul het factuurnummer van de leverancier in (max. 80 tekens).');
  if (!lines.length || lines.length > 200) throw new StockError('Tussen 1 en 200 regels per inkooporder.');
  for (const line of lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 100_000) throw new StockError('Controleer de aantallen.');
    if (!Number.isSafeInteger(line.unit_cost_cents) || line.unit_cost_cents < 0 || line.unit_cost_cents > 100_000_000) throw new StockError('Controleer de inkoopprijs.');
  }
  const found = await db.from('kfc_purchase_orders')
    .select('id, kfc_purchase_order_lines (id, article_code, quantity, received, unit_cost_cents)')
    .eq('supplier_id', supplierId).eq('invoice_ref', ref).eq('note', `${INVOICE_ORDER_NOTE}${ref}`).neq('status', 'cancelled')
    .order('created_at').limit(1).maybeSingle();
  if (found.error) throw new StockError(`Inkooporder lezen mislukt: ${found.error.message}`, 500);
  const existing = (found.data?.kfc_purchase_order_lines ?? []) as unknown as { id: string; article_code: string; quantity: number; received: number; unit_cost_cents: number | null }[];
  let po = (found.data?.id as string | undefined) ?? '';
  const created = !po;
  if (created) {
    const account = await orderSupplier({ supplier: '', supplier_id: supplierId, lines: [] }, user);
    const order = await db.from('kfc_purchase_orders').insert({
      supplier: account.name, supplier_id: account.id, status: 'ordered', ordered_at: new Date().toISOString(),
      note: `${INVOICE_ORDER_NOTE}${ref}`, invoice_ref: ref, created_by: user.id,
    }).select('id').single();
    if (order.error) throw new StockError(`Inkooporder aanmaken mislukt: ${order.error.message}`, 500);
    po = order.data.id;
  }
  // One existing line per invoice line, matched on the article; the rest is new.
  const claimed = new Set<string>();
  const lineIds: string[] = [];
  const add: Record<string, unknown>[] = [];
  for (const line of lines) {
    const match = existing.find((row) => row.article_code === line.article_code && !claimed.has(row.id));
    if (!match) {
      const id = randomUUID();
      lineIds.push(id);
      add.push({ id, po_id: po, article_code: line.article_code, quantity: line.quantity, unit_cost_cents: line.unit_cost_cents });
      continue;
    }
    claimed.add(match.id);
    lineIds.push(match.id);
    // Never below what the warehouse already received: those units are in the building.
    const quantity = Math.max(line.quantity, match.received);
    if (quantity !== match.quantity || match.unit_cost_cents !== line.unit_cost_cents) {
      const changed = await db.from('kfc_purchase_order_lines').update({ quantity, unit_cost_cents: line.unit_cost_cents }).eq('id', match.id);
      if (changed.error) throw new StockError(`Inkoopregel bijwerken mislukt: ${changed.error.message}`, 500);
    }
  }
  if (add.length) {
    const inserted = await db.from('kfc_purchase_order_lines').insert(add);
    // The article code is typed by hand on the invoice; an unknown one trips the foreign key.
    if (inserted.error) {
      throw /foreign key|kfc_articles/i.test(inserted.error.message)
        ? new StockError('Een artikelcode op deze factuur bestaat niet. Kies een bestaand artikel of maak het artikel eerst aan.')
        : new StockError(`Inkoopregels opslaan mislukt: ${inserted.error.message}`, 500);
    }
  }
  return { po, lineIds, stale: existing.filter((row) => !claimed.has(row.id) && row.received === 0).map((row) => row.id), created };
}

/**
 * Close an ordered purchase order short (0139): the supplier will not deliver
 * the rest. What was received stays; the rest stops counting as incoming.
 * Calling it again on a closed order is a quiet no-op.
 */
export async function closePurchaseOrder(id: string, reason: string, user: CrmUser): Promise<void> {
  const text = reason.trim();
  if (!text) throw new StockError(RPC_MESSAGES.KFC_PO_REASON_REQUIRED[0], 400);
  if (text.length > 500) throw new StockError('De reden is te lang (max. 500 tekens).');
  const { error } = await admin().rpc('kfc_close_purchase_order', { p_po: id, p_reason: text, p_user: user.id });
  if (error) throw rpcError(error);
}

// ---------------------------------------------------------------------------
// Assembly (0112, spec S3): parts off their shelves, one product onto its shelf,
// in one database transaction. Cost = parts + labour; unknown part cost → null.
// ---------------------------------------------------------------------------

export interface AssemblyInput {
  output: string; shelf: string; box: string; quantity: number; labour_cents: number; note?: string | null; key: string;
  components: { article: string; shelf: string; box: string; quantity: number }[];
}
export interface AssemblyRow {
  id: string; output_article: string; output_name: string; quantity: number; labour_cents: number;
  unit_cost_cents: number | null; components: { article: string; quantity: number; unit_cost_cents: number | null }[]; created_at: string;
}

export async function assemble(input: AssemblyInput, user: CrmUser): Promise<AssemblyRow> {
  const output = input.output.trim().toUpperCase();
  if (!(await articleExists(output))) throw new StockError('Kies het product dat je maakt.');
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1 || input.quantity > 1000) throw new StockError('Controleer het aantal.');
  if (!Number.isSafeInteger(input.labour_cents) || input.labour_cents < 0 || input.labour_cents > 10_000_000) throw new StockError('Controleer het arbeidsloon.');
  if (!binCode.test(input.shelf) || !binCode.test(input.box)) throw new StockError('Controleer locatie en bakcode van het product.');
  if (!input.components.length || input.components.length > 50) throw new StockError('Voeg 1 tot 50 onderdelen toe.');
  const parts = [];
  for (const part of input.components) {
    const article = part.article.trim().toUpperCase();
    if (!Number.isSafeInteger(part.quantity) || part.quantity < 1 || part.quantity > 10_000) throw new StockError('Controleer de aantallen van de onderdelen.');
    if (!binCode.test(part.shelf) || !binCode.test(part.box)) throw new StockError(`Controleer de locatie van ${article}.`);
    const location = await locationId(part.shelf, part.box, false);
    if (!location || !(await levelExists(article, location))) throw new StockError(`${article} ligt niet op ${binLabel(part.shelf, part.box)}. Tel deze locatie eerst.`, 409);
    parts.push({ article, location, quantity: part.quantity });
  }
  const outputLocation = await locationId(input.shelf, input.box, true);
  const { data, error } = await admin().rpc('kfc_assemble', {
    p_output: output, p_output_location: outputLocation, p_quantity: input.quantity, p_components: parts,
    p_labour_cents: input.labour_cents, p_key: input.key, p_created_by: user.id, p_note: input.note?.trim() || null,
  });
  if (error) throw rpcError(error);
  return (await recentAssemblies(1, data.id))[0];
}

/** Purchase price per article, for the cost preview. The caller checks seesPurchasePrices. */
export async function articleCosts(codes: string[]): Promise<Record<string, number | null>> {
  const clean = [...new Set(codes.map((c) => c.trim().toUpperCase()).filter((c) => articleCode.test(c) || c.startsWith(WORKSHOP_PREFIX)))].slice(0, 60);
  if (!clean.length) return {};
  const { data } = await admin().from('kfc_articles').select('code, purchase_price_cents').in('code', clean);
  return Object.fromEntries((data ?? []).map((row) => [row.code, row.purchase_price_cents]));
}

export async function recentAssemblies(limit = 20, id?: string): Promise<AssemblyRow[]> {
  let query = admin().from('kfc_assemblies').select('id, output_article, quantity, labour_cents, unit_cost_cents, components, created_at, kfc_articles (name)')
    .order('created_at', { ascending: false }).limit(limit);
  if (id) query = query.eq('id', id);
  const { data, error } = await query;
  if (error) throw new StockError(`Montages lezen mislukt: ${error.message}`, 500);
  return (data ?? []).map((row) => ({
    id: row.id, output_article: row.output_article, output_name: (row.kfc_articles as unknown as { name: string } | null)?.name ?? row.output_article,
    quantity: row.quantity, labour_cents: row.labour_cents, unit_cost_cents: row.unit_cost_cents,
    components: row.components as AssemblyRow['components'], created_at: row.created_at,
  }));
}

/** The supplier's invoice number on an order; empty clears it. Any status: the invoice often arrives after the goods. */
export async function setPurchaseInvoiceRef(id: string, value: string): Promise<void> {
  const { data, error } = await admin().from('kfc_purchase_orders').update({ invoice_ref: cleanInvoiceRef(value) }).eq('id', id).select('id');
  if (error) throw new StockError(`Factuurnummer opslaan mislukt: ${error.message}`, 500);
  if (!data?.length) throw new StockError('Inkooporder niet gevonden.', 404);
}

const DOCUMENT_TYPES: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/** Attach (or replace) the supplier invoice or receipt: PDF, JPEG or PNG, up to 10 MB. */
export async function attachPurchaseDocument(id: string, bytes: Uint8Array, type: string): Promise<void> {
  const ext = DOCUMENT_TYPES[type];
  if (!ext) throw new StockError('Alleen PDF, JPG of PNG.');
  if (bytes.length === 0 || bytes.length > MAX_DOCUMENT_BYTES) throw new StockError('Bestand is leeg of groter dan 10 MB.');
  const exists = await admin().from('kfc_purchase_orders').select('id').eq('id', id).maybeSingle();
  if (!exists.data) throw new StockError('Inkooporder niet gevonden.', 404);
  const path = `po-${id}.${ext}`;
  await writePhoto(path, bytes, type);
  const { error } = await admin().from('kfc_purchase_orders').update({ document_path: path, document_type: type }).eq('id', id);
  if (error) throw new StockError(`Document koppelen mislukt: ${error.message}`, 500);
}

/** The attached invoice or receipt, or null. */
export async function purchaseDocument(id: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  const { data } = await admin().from('kfc_purchase_orders').select('document_path, document_type').eq('id', id).maybeSingle();
  if (!data?.document_path || !data.document_type) return null;
  const bytes = await readPhoto(data.document_path);
  return bytes ? { bytes, type: data.document_type } : null;
}

// ---------------------------------------------------------------------------
// Blind receiving (0158). The warehouse counts what arrived without being
// shown what was expected; a difference becomes a record for the office
// instead of a refusal. Office keeps the old form and the old refusal: they
// need the expected number to settle a deviation.
// ---------------------------------------------------------------------------

/** The setting. On when the row is missing too: never fall back to showing the expected quantity. */
export async function blindReceiving(): Promise<boolean> {
  const { data } = await admin().from('kfc_receipt_settings').select('blind_receiving').maybeSingle();
  return data?.blind_receiving ?? true;
}

/** True when this user must count blind: the setting is on and they are not office. */
export async function countsBlind(user: CrmUser): Promise<boolean> {
  return !seesPrices(user) && (await blindReceiving());
}

/** Office switches blind receiving on or off (Instellingen). */
export async function setBlindReceiving(on: boolean, user: CrmUser): Promise<void> {
  if (!seesPrices(user)) throw new StockError('Alleen kantoor wijzigt deze instelling.', 403);
  const { error } = await admin().from('kfc_receipt_settings')
    .upsert({ id: true, blind_receiving: on, set_by: user.id, set_at: new Date().toISOString() });
  if (error) throw new StockError(`Instelling opslaan mislukt: ${error.message}`, 500);
}

export type DeviationKind = 'surplus' | 'shortage';
export type DeviationResolution = 'accept' | 'return' | 'close_short' | 'wait';
export interface ReceiptDeviation {
  id: number; kind: DeviationKind; order_id: string; supplier: string; article_code: string; name: string; sku: string;
  expected: number; counted: number; difference: number; bin: string | null; photo: number | null;
  note: string | null; created_at: string; by: string | null;
}
export interface ReceiptResult { move: number | null; deviation: DeviationKind | null }

/** Open deviations for the Inkoop screen. Office only: the rows carry the expected quantity. */
export async function listOpenReceiptDeviations(user: CrmUser): Promise<ReceiptDeviation[]> {
  if (!seesPrices(user)) return [];
  const { data, error } = await admin().from('kfc_receipt_deviations')
    .select('id, kind, order_id, article_code, expected, counted, difference, note, created_at, created_by, move_id, kfc_articles (name, sku), kfc_purchase_orders (supplier), kfc_locations (shelf, box), kfc_stock_moves (id, kfc_receipt_photos (move_id))')
    .eq('status', 'open').order('created_at', { ascending: false }).limit(100);
  if (error) throw new StockError(`Afwijkingen lezen mislukt: ${error.message}`, 500);
  const rows = (data ?? []) as unknown as {
    id: number; kind: DeviationKind; order_id: string; article_code: string; expected: number; counted: number;
    difference: number; note: string | null; created_at: string; created_by: string | null; move_id: number | null;
    kfc_articles: { name: string; sku: string } | null; kfc_purchase_orders: { supplier: string } | null;
    kfc_locations: { shelf: string; box: string } | null;
    kfc_stock_moves: { id: number; kfc_receipt_photos: { move_id: number } | null } | null;
  }[];
  // Names for "who"; a failed staff read only costs that column.
  const emails = new Map<string, string>();
  if (rows.some((row) => row.created_by)) {
    try {
      for (const member of await listStaff()) emails.set(member.id, member.email);
    } catch { /* the deviation is shown without a name */ }
  }
  return rows.map((row) => ({
    id: row.id, kind: row.kind, order_id: row.order_id, supplier: row.kfc_purchase_orders?.supplier ?? '',
    article_code: row.article_code, name: row.kfc_articles?.name ?? row.article_code, sku: row.kfc_articles?.sku ?? '',
    expected: row.expected, counted: row.counted, difference: row.difference,
    bin: row.kfc_locations ? binLabel(row.kfc_locations.shelf, row.kfc_locations.box) : null,
    photo: row.kfc_stock_moves?.kfc_receipt_photos?.move_id ?? null,
    note: row.note, created_at: row.created_at, by: row.created_by ? emails.get(row.created_by) ?? null : null,
  }));
}

/** Office settles one deviation: surplus accept/return, shortage close_short/wait. */
export async function resolveReceiptDeviation(id: number, resolution: DeviationResolution, note: string | null, user: CrmUser): Promise<void> {
  if (!seesPrices(user)) throw new StockError('Alleen kantoor handelt afwijkingen bij ontvangst af.', 403);
  const text = note?.trim() ? note.trim().slice(0, 500) : null;
  const { error } = await admin().rpc('kfc_resolve_receipt_deviation', { p_id: id, p_resolution: resolution, p_user: user.id, p_note: text });
  if (error) throw rpcError(error);
}

/**
 * Goods received for one line, onto a shelf and box (created if new).
 *
 * Blind (warehouse, setting on): `quantity` is what was counted, `allIn` is
 * "alles van deze regel is binnen". More than open books the open units and
 * reports the surplus; less than open with allIn books it and reports the
 * shortage. The answer never names a quantity.
 */
export async function receivePurchaseLine(lineId: string, quantity: number, shelf: string, box: string, key: string, user: CrmUser, photo: string | null, mime: string | null, allIn = false): Promise<ReceiptResult> {
  const blind = await countsBlind(user);
  const least = blind && allIn ? 0 : 1;   // blind: "nothing came for this line" is an answer too
  if (!Number.isSafeInteger(quantity) || quantity < least || quantity > 100_000) throw new StockError('Controleer het ontvangen aantal.');
  if (!binCode.test(shelf) || !binCode.test(box)) throw new StockError('Controleer locatie en bakcode.');
  const location = await locationId(shelf, box, true);
  if (!blind) {
    const { data, error } = await admin().rpc('kfc_receive_with_photo', { p_line: lineId, p_quantity: quantity, p_location: location, p_key: key, p_created_by: user.id, p_photo: photo, p_mime: mime });
    if (error?.message.includes('KFC_RECEIPT_CONFLICT')) throw new StockError('Controleer de openstaande hoeveelheid en de ontvangst.', 409);
    if (error) throw rpcError(error);
    return { move: data, deviation: null };
  }
  const { data, error } = await admin().rpc('kfc_receive_blind', {
    p_line: lineId, p_counted: quantity, p_location: location, p_key: key, p_created_by: user.id,
    p_photo: photo, p_mime: mime, p_all_in: allIn,
  });
  if (error) throw rpcError(error);
  const result = (data ?? {}) as { move?: number | null; deviation?: DeviationKind | null };
  return { move: result.move ?? null, deviation: result.deviation ?? null };
}
