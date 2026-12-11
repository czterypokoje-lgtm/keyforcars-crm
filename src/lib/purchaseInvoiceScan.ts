import Anthropic from '@anthropic-ai/sdk';

/**
 * Read a supplier invoice or pakbon (photo or PDF) into a draft purchase
 * invoice: the header plus the lines.
 *
 * Same shape as receiptScan.ts — Claude reads the file directly and answers in
 * a fixed JSON schema, a reading that fails returns null and the invoice is
 * typed by hand as before. Nothing is saved or booked here: the caller matches
 * the lines to articles and shows the result for a human to confirm.
 *
 * No 'server-only' on purpose: the parsing, matching and totals below are pure
 * and run under `node --test` (tests/unit/purchase-invoice-scan.test.mjs). Only
 * scanPurchaseInvoice talks to the network.
 */

export type ScanLineKind = 'goods' | 'charge';

export interface ScanLine {
  /** As printed on the invoice. */
  description: string;
  /** The supplier's own article number, if printed. */
  supplier_ref: string | null;
  /** 8 to 14 digits, if printed. */
  ean: string | null;
  quantity: number;
  /** Integer cents in the invoice currency; rounded once. */
  unit_price_cents: number | null;
  line_total_cents: number | null;
  /** 'charge' = freight, duty, a surcharge or a discount: not an article. */
  kind: ScanLineKind;
}

export interface PurchaseInvoiceReading {
  supplier: string | null;
  invoice_ref: string | null;
  /** yyyy-mm-dd */
  invoice_date: string | null;
  due_date: string | null;
  /** ISO code; EUR when the document does not say. */
  currency: string;
  /** Integer cents in that currency, as printed. */
  total_cents: number | null;
  vat_cents: number | null;
  lines: ScanLine[];
}

export interface ScanArticle { id: string; name: string; sku: string }
export type ScanStatus = 'matched' | 'choose' | 'unmatched' | 'charge';
export interface ScanRow extends ScanLine {
  status: ScanStatus;
  articles: ScanArticle[];
  /** Which key found the article, so the office can see why it matched. */
  matched_on: string | null;
}

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
type ImageType = (typeof IMAGE_TYPES)[number];
/** Anthropic's limits: 5 MB per image, 32 MB per PDF. */
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_PDF = 32 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Pure: euro to cents, the line shape, the match keys, the totals check
// ---------------------------------------------------------------------------

/** A euro amount from the model to integer cents. Rounded once, here. */
export const centsOf = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null;

const str = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

/** A token that can be an article code or SKU: has a digit and a letter or dash. */
const skuLike = (token: string) =>
  token.length >= 4 && token.length <= 40 && /\d/.test(token) && /[A-Z-]/.test(token) && /^[A-Z0-9][A-Z0-9/.\-]*$/.test(token);

/** Codes hidden in a printed description ("Sleutelbehuizing VW HU66 KB-1234"). */
export function skuTokens(description: string): string[] {
  const tokens = description.toUpperCase().split(/[\s,;:()[\]]+/)
    .map((token) => token.replace(/^[^A-Z0-9]+/, '').replace(/[^A-Z0-9]+$/, ''))
    .filter(skuLike);
  return [...new Set(tokens)];
}

/** Lookup keys for one goods line, in priority order: EAN, supplier number, codes in the text. */
export function matchKeys(line: ScanLine): string[] {
  const keys = [line.ean, line.supplier_ref, ...skuTokens(line.description)]
    .map((key) => (key ?? '').trim())
    .filter((key) => key.length > 0 && key.length <= 80);
  return [...new Set(keys)];
}

/**
 * Match one line against the catalogue, stopping at the first key that finds
 * anything: one hit is matched, several is "kies", nothing is unmatched.
 * `lookup` is findArticlesByScan in the route; a fake one in the test.
 */
export async function matchScanLine(line: ScanLine, lookup: (key: string) => Promise<ScanArticle[]>): Promise<Pick<ScanRow, 'status' | 'articles' | 'matched_on'>> {
  if (line.kind === 'charge') return { status: 'charge', articles: [], matched_on: null };
  for (const key of matchKeys(line)) {
    const found = await lookup(key);
    if (found.length === 1) return { status: 'matched', articles: found, matched_on: key };
    if (found.length > 1) return { status: 'choose', articles: found.slice(0, 12), matched_on: key };
  }
  return { status: 'unmatched', articles: [], matched_on: null };
}

/** The model's lines into our shape. Amounts in the invoice currency, in cents. */
export function normaliseLines(raw: unknown): ScanLine[] {
  if (!Array.isArray(raw)) return [];
  const lines: ScanLine[] = [];
  for (const item of raw.slice(0, 200)) {
    const row = (item ?? {}) as Record<string, unknown>;
    const description = str(row.description, 200) ?? '';
    const kind: ScanLineKind = row.charge === true ? 'charge' : 'goods';
    const counted = typeof row.quantity === 'number' && Number.isFinite(row.quantity) ? Math.round(row.quantity) : 0;
    const quantity = kind === 'charge' ? 1 : counted > 0 ? counted : 1;
    // Round once: a unit price of 4,995 over 3 pieces is 1498,50 → 1499 cents, not 3 × 500.
    let total = centsOf(row.line_total);
    if (total === null && typeof row.unit_price === 'number') total = centsOf(row.unit_price * quantity);
    const unit = centsOf(row.unit_price) ?? (total === null ? null : Math.round(total / quantity));
    const digits = (str(row.ean, 24) ?? '').replace(/\D/g, '');
    if (!description && total === null) continue;
    lines.push({
      description,
      supplier_ref: str(row.supplier_ref, 80),
      ean: /^\d{8,14}$/.test(digits) ? digits : null,
      quantity,
      unit_price_cents: unit,
      line_total_cents: total,
      kind,
    });
  }
  return lines;
}

/**
 * The lines against the header the reader found. A pakbon without prices, or a
 * total the reader misread, has to be visible before anyone books it.
 * Tolerance 5 cents, the same slack the editor allows when booking.
 */
export function totalsCheck(reading: Pick<PurchaseInvoiceReading, 'lines' | 'total_cents' | 'vat_cents'>, tolerance = 5) {
  const sum = reading.lines.reduce((running, line) => running + (line.line_total_cents ?? 0), 0);
  const gap = reading.total_cents === null ? null : reading.total_cents - (reading.vat_cents ?? 0) - sum;
  return { sum, gap, mismatch: gap !== null && Math.abs(gap) > tolerance };
}

// ---------------------------------------------------------------------------
// The reading itself
// ---------------------------------------------------------------------------

const LINE = {
  type: 'object',
  additionalProperties: false,
  required: ['description', 'supplier_ref', 'ean', 'quantity', 'unit_price', 'line_total', 'charge'],
  properties: {
    description: { type: 'string', description: 'De regel zoals hij op het document staat, max 200 tekens' },
    supplier_ref: { type: ['string', 'null'], description: 'Artikelnummer van de leverancier op deze regel' },
    ean: { type: ['string', 'null'], description: 'Barcode/EAN, alleen als hij er staat' },
    quantity: { type: ['number', 'null'], description: 'Aantal stuks' },
    unit_price: { type: ['number', 'null'], description: 'Prijs per stuk excl. btw' },
    line_total: { type: ['number', 'null'], description: 'Regeltotaal excl. btw' },
    charge: { type: 'boolean', description: 'true bij verzendkosten, vracht, invoerrechten, toeslag of korting; false bij een artikel' },
  },
} as const;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['supplier', 'invoice_ref', 'invoice_date', 'due_date', 'currency', 'total', 'vat_amount', 'lines'],
  properties: {
    supplier: { type: ['string', 'null'], description: 'Naam van de leverancier die factureert' },
    invoice_ref: { type: ['string', 'null'], description: 'Factuurnummer of pakbonnummer van de leverancier' },
    invoice_date: { type: ['string', 'null'], description: 'Factuurdatum als YYYY-MM-DD' },
    due_date: { type: ['string', 'null'], description: 'Vervaldatum als YYYY-MM-DD' },
    currency: { type: 'string', description: 'ISO-code van de valuta op het document, bijvoorbeeld EUR of USD' },
    total: { type: ['number', 'null'], description: 'Factuurtotaal inclusief btw' },
    vat_amount: { type: ['number', 'null'], description: 'Btw-bedrag' },
    lines: { type: 'array', items: LINE },
  },
} as const;

const SYSTEM = `Je leest inkoopfacturen en pakbonnen van leveranciers voor een Nederlands autosleutelbedrijf (sleutels, behuizingen, transponders, gereedschap).
Neem over wat er staat, verzin niets: is iets niet leesbaar, geef null. Bedragen in de valuta van het document met punt als decimaalteken, exclusief btw per regel. Datum als YYYY-MM-DD.
Elke artikelregel is één regel in lines, in dezelfde volgorde als op het document. Zet charge op true bij verzendkosten, vracht, invoerrechten, toeslagen of een korting (korting als negatief bedrag).
Staat er geen prijs op (een pakbon), geef de aantallen en laat de bedragen null. Neem subtotalen, btw-regels en het eindtotaal niet op in lines.`;

export function aiReaderConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export async function scanPurchaseInvoice(bytes: Uint8Array, mimeType: string): Promise<PurchaseInvoiceReading | null> {
  if (!aiReaderConfigured()) return null;
  const isPdf = mimeType === 'application/pdf';
  if (!isPdf && !IMAGE_TYPES.includes(mimeType as ImageType)) return null;
  if (bytes.byteLength > (isPdf ? MAX_PDF : MAX_IMAGE)) return null;

  const data = Buffer.from(bytes).toString('base64');
  const block = isPdf
    ? { type: 'document' as const, source: { type: 'base64' as const, media_type: 'application/pdf' as const, data } }
    : { type: 'image' as const, source: { type: 'base64' as const, media_type: mimeType as ImageType, data } };

  const client = new Anthropic({ timeout: 50_000, maxRetries: 1 });
  try {
    const response = await client.messages.create({
      model: 'claude-sonnet-5',
      max_tokens: 8_000,
      system: SYSTEM,
      messages: [{ role: 'user', content: [block, { type: 'text', text: `Vandaag is ${new Date().toISOString().slice(0, 10)}. Lees deze inkoopfactuur of pakbon.` }] }],
      output_config: { format: { type: 'json_schema', schema: SCHEMA as unknown as Record<string, unknown> } },
    });
    const text = response.content.find((b) => b.type === 'text')?.text ?? '';
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const date = (value: unknown) => {
      const found = str(value, 10);
      return found && /^\d{4}-\d{2}-\d{2}$/.test(found) && !Number.isNaN(Date.parse(found)) ? found : null;
    };
    const currency = str(parsed.currency, 3)?.toUpperCase() ?? '';
    return {
      supplier: str(parsed.supplier, 120),
      invoice_ref: str(parsed.invoice_ref, 80),
      invoice_date: date(parsed.invoice_date),
      due_date: date(parsed.due_date),
      currency: /^[A-Z]{3}$/.test(currency) ? currency : 'EUR',
      total_cents: centsOf(parsed.total),
      vat_cents: centsOf(parsed.vat_amount),
      lines: normaliseLines(parsed.lines),
    };
  } catch (error) {
    // Never the document, never the reading: only why the call failed.
    console.error('[purchase-invoice-scan] reading failed:', error instanceof Error ? error.message : error);
    return null;
  }
}
