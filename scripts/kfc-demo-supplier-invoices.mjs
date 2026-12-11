#!/usr/bin/env node
// Six sample supplier documents for the Inkoopfacturen-reader demo (S2).
//
//   node scripts/kfc-demo-supplier-invoices.mjs <outdir> [real-articles.json]
//
// No network, no Anthropic call: these are just realistic PDFs for a human
// (or the live reader, during the actual demo) to read. Layout follows the
// pattern in src/lib/opsInvoicePdf.ts (pdf-lib, Helvetica, manual y-cursor);
// the fields mirror what src/lib/purchaseInvoiceScan.ts extracts: supplier,
// invoice_ref, invoice_date, due_date, currency, total_cents, vat_cents, and
// per line description / supplier_ref / ean / quantity / unit_price_cents /
// line_total_cents / kind ('goods' | 'charge').
//
// Supplier names, article codes and EANs below are invented for this demo —
// supabase/seed-kfc-erp-demo.sql did not exist yet when this was written, so
// nothing here is guaranteed to match the seeded article catalogue, except
// line (f)'s 4th line, which is deliberately a code used nowhere else in
// this set (so the reader has nothing to match it to: "Nieuw artikel").
//
// Everything here is deterministic: all dates are DEMO_DATE +/- a fixed
// number of days, never `new Date()`.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

const DEMO_DATE = '2026-11-20';

const addDays = (iso, days) => {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

// ---------------------------------------------------------------------------
// PDF drawing — generic enough for an invoice, an order confirmation or a
// pakbon without prices. One page by design: every document here has at
// most 8 lines, which fits comfortably below the A4 margin.
// ---------------------------------------------------------------------------

const PAGE = { width: 595, height: 842, margin: 50 };
const INK = rgb(0.12, 0.12, 0.14);
const DIM = rgb(0.45, 0.45, 0.48);
const RIGHT = PAGE.width - PAGE.margin;

/** The built-in fonts only know Western (WinAnsi) characters. */
function printable(value) {
  return [...String(value).replace(/\s+/g, ' ')]
    .map((char) => (/[\x20-\x7E\xA0-\xFF€–—]/.test(char) ? char : (char.normalize('NFKD').match(/[\x20-\x7E]/) || ['?'])[0]))
    .join('');
}

function wrap(value, font, size, width) {
  const out = [];
  let line = '';
  for (const word of printable(value).split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > width) { out.push(line); line = word; } else { line = next; }
  }
  if (line) out.push(line);
  return out;
}

const money = (cents, currency) =>
  new Intl.NumberFormat(currency === 'EUR' ? 'nl-NL' : 'en-GB', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);

/**
 * Draw one document. `columns` controls whether price columns are shown at
 * all (the pakbon has none). `lines[].kind` 'charge' lines show no quantity,
 * same as the editor (PurchaseInvoices.tsx) does for a read charge line.
 */
async function drawDoc(pdf, spec) {
  const { title, sellerLines, buyerLines, meta, currency, lines, showPrices, totals, note, footer } = spec;
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.margin;

  const put = (value, x, size = 10, font = regular, color = INK) => page.drawText(printable(value), { x, y, size, font, color });
  const putRight = (value, x, size = 10, font = regular, color = INK) => {
    const clean = printable(value);
    page.drawText(clean, { x: x - font.widthOfTextAtSize(clean, size), y, size, font, color });
  };

  put(sellerLines[0], PAGE.margin, 14, bold);
  putRight(title, RIGHT, 16, bold);
  y -= 30;
  const top = y;
  for (const row of sellerLines.slice(1)) { put(row, PAGE.margin, 9.5, regular, DIM); y -= 13; }
  const afterSeller = y;
  y = top;
  for (const row of meta) { putRight(row, RIGHT, 9.5, regular, DIM); y -= 13; }
  y = Math.min(y, afterSeller) - 18;

  put('Aan / Bill to', PAGE.margin, 8, bold, DIM);
  y -= 12;
  for (const row of buyerLines) { put(row, PAGE.margin, 10, regular); y -= 13; }
  y -= 14;

  // Description | Ref./EAN | [Aantal | Prijs p.st. | Regeltotaal]. Widths picked
  // so a 25-35 char reference + EAN combination still fits in two lines.
  const col = { desc: PAGE.margin, descWidth: 205, ref: 265, refWidth: 115, qty: 395, price: 470, total: RIGHT };
  put('Omschrijving', col.desc, 9, bold);
  put('Ref. / EAN', col.ref, 9, bold);
  if (showPrices) {
    putRight('Aantal', col.qty, 9, bold);
    putRight('Prijs p.st.', col.price, 9, bold);
    putRight('Regeltotaal', col.total, 9, bold);
  } else {
    putRight('Aantal', col.total, 9, bold);
  }
  y -= 6;
  page.drawLine({ start: { x: PAGE.margin, y }, end: { x: RIGHT, y }, thickness: 0.6, color: DIM });
  y -= 14;

  const drawAt = (value, x, yy, size, font, color) => page.drawText(printable(value), { x, y: yy, size, font, color });
  const drawRightAt = (value, x, yy, size, font, color) => {
    const clean = printable(value);
    page.drawText(clean, { x: x - font.widthOfTextAtSize(clean, size), y: yy, size, font, color });
  };

  for (const line of lines) {
    const descRows = wrap(line.description, regular, 9.5, col.descWidth);
    const refText = line.supplier_ref && line.ean ? `${line.supplier_ref} (EAN ${line.ean})` : line.supplier_ref || (line.ean ? `EAN ${line.ean}` : '—');
    const refRows = wrap(refText, regular, 7.5, col.refWidth);
    const top = y; // every column lines up with the first row of the description
    descRows.forEach((row, i) => drawAt(row, col.desc, top - i * 12, 9.5, regular, INK));
    refRows.forEach((row, i) => drawAt(row, col.ref, top - i * 10, 7.5, regular, DIM));
    if (showPrices) {
      drawRightAt(line.kind === 'charge' ? '—' : String(line.quantity), col.qty, top, 9.5, regular, INK);
      drawRightAt(line.unit_price_cents == null ? '—' : money(line.unit_price_cents, currency), col.price, top, 9.5, regular, INK);
      drawRightAt(line.line_total_cents == null ? '—' : money(line.line_total_cents, currency), col.total, top, 9.5, regular, INK);
    } else {
      drawRightAt(line.kind === 'charge' ? '—' : String(line.quantity), col.total, top, 9.5, regular, INK);
    }
    y = top - Math.max(13, descRows.length * 12, refRows.length * 10 + 3);
  }

  y -= 10;
  page.drawLine({ start: { x: 330, y: y + 6 }, end: { x: RIGHT, y: y + 6 }, thickness: 0.4, color: DIM });
  for (const [label, value, strong] of totals) {
    putRight(label, 440, strong ? 11 : 10, strong ? bold : regular);
    putRight(value, RIGHT, strong ? 11 : 10, strong ? bold : regular);
    y -= strong ? 20 : 15;
  }

  if (note) {
    y -= 10;
    for (const row of wrap(note, regular, 8.5, RIGHT - PAGE.margin)) { put(row, PAGE.margin, 8.5, regular, DIM); y -= 11; }
  }

  if (footer) {
    // ponytail: a plain small caption, not a real photo-skew transform — good
    // enough to read as "this came off someone's phone", upgrade with a
    // rotated/cropped page if a sharper look is ever needed.
    page.drawText(printable(footer), { x: PAGE.margin, y: 28, size: 8, font: regular, color: DIM });
  }
}

// ---------------------------------------------------------------------------
// The six documents
// ---------------------------------------------------------------------------

const KEYFORCARS = ['KeyForCars B.V.', 'Dorpsstraat 45', '1234 AB Hoofddorp', 'Btw-id: NL861234567B01'];

function wholesalerNl() {
  const invoice_date = addDays(DEMO_DATE, -10);
  const lines = [
    { description: 'Sleutelbehuizing 3-knops VW/Audi/Seat/Skoda HU66', supplier_ref: 'VD-HU66-3K', ean: '8711992345671', quantity: 20, unit_price_cents: 345, line_total_cents: 6900, kind: 'goods' },
    { description: 'Transponder chip ID48 (PCF7935)', supplier_ref: 'VD-ID48-PCF', ean: '8711992345688', quantity: 50, unit_price_cents: 210, line_total_cents: 10500, kind: 'goods' },
    { description: 'Afstandsbediening behuizing Ford 3-knops HU101', supplier_ref: 'VD-HU101-3K', ean: '8711992345695', quantity: 15, unit_price_cents: 295, line_total_cents: 4425, kind: 'goods' },
    { description: 'Transponder chip Philips Crypto2 ID46', supplier_ref: 'VD-ID46-CR2', ean: '8711992345701', quantity: 40, unit_price_cents: 185, line_total_cents: 7400, kind: 'goods' },
    { description: 'Sleutelbaard ongesneden HU66 (blanco)', supplier_ref: 'VD-HU66-BLANK', ean: '8711992345718', quantity: 100, unit_price_cents: 65, line_total_cents: 6500, kind: 'goods' },
    { description: 'Batterij CR2032 (los)', supplier_ref: 'VD-CR2032', ean: '8711992345725', quantity: 200, unit_price_cents: 18, line_total_cents: 3600, kind: 'goods' },
    { description: 'Transponder sleutel VVDI Super Chip', supplier_ref: 'VD-VVDI-SC', ean: '8711992345732', quantity: 10, unit_price_cents: 675, line_total_cents: 6750, kind: 'goods' },
    { description: 'Sleutelhoes silicone universeel 3-knops zwart', supplier_ref: 'VD-HOES-3K-ZW', ean: '8711992345749', quantity: 30, unit_price_cents: 125, line_total_cents: 3750, kind: 'goods' },
  ];
  const sum = lines.reduce((t, l) => t + l.line_total_cents, 0);
  const vat_cents = Math.round(sum * 0.21);
  return {
    file: '01-wholesaler-nl.pdf',
    spec: {
      title: 'FACTUUR', currency: 'EUR', showPrices: true,
      sellerLines: ['Sleutelgroothandel Van Dijk B.V.', 'Kanaalweg 12', '3526 KL Utrecht', 'info@vandijksleutels.nl', '030-2345678', 'KvK: 30123456', 'Btw-id: NL812345678B01', 'IBAN: NL12RABO0123456701'],
      buyerLines: KEYFORCARS,
      meta: [`Factuurnummer: VD-2026-04471`, `Factuurdatum: ${invoice_date}`, `Vervaldatum: ${addDays(invoice_date, 30)}`, 'Valuta: EUR'],
      lines,
      totals: [['Subtotaal excl. btw', money(sum, 'EUR')], ['Btw 21%', money(vat_cents, 'EUR')], ['Totaal incl. btw', money(sum + vat_cents, 'EUR'), true]],
      note: null, footer: null,
    },
    manifest: {
      supplier: 'Sleutelgroothandel Van Dijk B.V.', invoice_ref: 'VD-2026-04471', invoice_date, due_date: addDays(invoice_date, 30),
      currency: 'EUR', total_cents: sum + vat_cents, vat_cents, lines,
    },
  };
}

function wholesalerDe() {
  const invoice_date = addDays(DEMO_DATE, -7);
  const lines = [
    { description: 'Schlusselgehause BMW 3-Tasten HU92', supplier_ref: 'AST-HU92-3T', ean: '4006381333931', quantity: 25, unit_price_cents: 420, line_total_cents: 10500, kind: 'goods' },
    { description: 'Transponder PCF7953 (ID46)', supplier_ref: 'AST-PCF7953', ean: '4006381333948', quantity: 60, unit_price_cents: 235, line_total_cents: 14100, kind: 'goods' },
    { description: 'Fernbedienung Gehause Mercedes 3-Tasten HU64', supplier_ref: 'AST-HU64-3T', ean: '4006381333955', quantity: 20, unit_price_cents: 380, line_total_cents: 7600, kind: 'goods' },
    { description: 'Rohling HU92 unbearbeitet', supplier_ref: 'AST-HU92-ROH', ean: '4006381333962', quantity: 80, unit_price_cents: 55, line_total_cents: 4400, kind: 'goods' },
    { description: 'Chipkarte Keyless Go Universal', supplier_ref: 'AST-KGU-08', ean: '4006381333979', quantity: 8, unit_price_cents: 1250, line_total_cents: 10000, kind: 'goods' },
  ];
  const sum = lines.reduce((t, l) => t + l.line_total_cents, 0);
  return {
    file: '02-wholesaler-de.pdf',
    spec: {
      title: 'RECHNUNG', currency: 'EUR', showPrices: true,
      sellerLines: ['Autoschlussel Technik GmbH', 'Industriestrasse 44', '50667 Koln, Duitsland', 'info@autoschluessel-technik.de', '+49 221 55 12 34', 'Ust-IdNr.: DE123456789', 'IBAN: DE12 3704 0044 0532 0130 00'],
      buyerLines: KEYFORCARS,
      meta: [`Rechnungsnummer: AST-2026-9034`, `Rechnungsdatum: ${invoice_date}`, `Faelligkeitsdatum: ${addDays(invoice_date, 14)}`, 'Waehrung: EUR'],
      lines,
      totals: [['Nettobetrag', money(sum, 'EUR')], ['Umsatzsteuer 0%', money(0, 'EUR')], ['Gesamtbetrag', money(sum, 'EUR'), true]],
      note: 'Steuerschuldnerschaft des Leistungsempfaengers (reverse charge, Art. 44/§13b UStG). Btw-identificatienummer afnemer: NL861234567B01.',
      footer: null,
    },
    manifest: { supplier: 'Autoschlussel Technik GmbH', invoice_ref: 'AST-2026-9034', invoice_date, due_date: addDays(invoice_date, 14), currency: 'EUR', total_cents: sum, vat_cents: 0, lines },
  };
}

function ebayGb() {
  const invoice_date = addDays(DEMO_DATE, -5);
  const lines = [
    { description: 'Vauxhall/Opel 2 Button Remote Key Fob Case (Black)', supplier_ref: '1409887766', ean: null, quantity: 10, unit_price_cents: 249, line_total_cents: 2490, kind: 'goods' },
    { description: 'Renault Card Key Repair Button Pad Rubber', supplier_ref: '1409887790', ean: null, quantity: 15, unit_price_cents: 115, line_total_cents: 1725, kind: 'goods' },
    { description: 'Postage and packaging', supplier_ref: null, ean: null, quantity: 1, unit_price_cents: 650, line_total_cents: 650, kind: 'charge' },
  ];
  const sum = lines.reduce((t, l) => t + l.line_total_cents, 0);
  return {
    file: '03-ebay-gb.pdf',
    spec: {
      title: 'ORDER CONFIRMATION', currency: 'GBP', showPrices: true,
      sellerLines: ['eBay seller: keylocksmith_parts_uk', 'Dispatched from United Kingdom', 'ebay.co.uk'],
      buyerLines: KEYFORCARS,
      meta: [`Order number: 11-09876-54321`, `Order date: ${invoice_date}`, 'Currency: GBP'],
      lines,
      totals: [['Order total', money(sum, 'GBP'), true]],
      note: 'No VAT invoice issued for this order.',
      footer: null,
    },
    manifest: { supplier: 'eBay seller keylocksmith_parts_uk', invoice_ref: '11-09876-54321', invoice_date, due_date: null, currency: 'GBP', total_cents: sum, vat_cents: 0, lines },
  };
}

function aliexpressCn() {
  const invoice_date = addDays(DEMO_DATE, -20);
  const lines = [
    { description: 'Remote Key Shell for Toyota Corolla 3 Button (TOY43)', supplier_ref: 'KM-TOY43-3B', ean: null, quantity: 50, unit_price_cents: 135, line_total_cents: 6750, kind: 'goods' },
    { description: 'PCB Circuit Board for VW Golf Flip Key 3 Button (HU66)', supplier_ref: 'KM-HU66-PCB3', ean: null, quantity: 30, unit_price_cents: 280, line_total_cents: 8400, kind: 'goods' },
    { description: 'Key Fob Remote Case for Hyundai/Kia 3 Button (TOY48)', supplier_ref: 'KM-HYK-TOY48', ean: null, quantity: 40, unit_price_cents: 160, line_total_cents: 6400, kind: 'goods' },
    { description: 'Transponder Chip ID4D Ceramic (blank)', supplier_ref: 'KM-ID4D-CER', ean: null, quantity: 100, unit_price_cents: 45, line_total_cents: 4500, kind: 'goods' },
    { description: 'Universal Smart Key Shell 4 Button Flip (modified)', supplier_ref: 'KM-SMART-4B', ean: null, quantity: 20, unit_price_cents: 320, line_total_cents: 6400, kind: 'goods' },
    { description: 'Key Cutting Machine Replacement Cutter Blade HSS', supplier_ref: 'KM-CUT-BLADE', ean: null, quantity: 5, unit_price_cents: 890, line_total_cents: 4450, kind: 'goods' },
    { description: 'Freight (DHL Express)', supplier_ref: null, ean: null, quantity: 1, unit_price_cents: 4500, line_total_cents: 4500, kind: 'charge' },
  ];
  const sum = lines.reduce((t, l) => t + l.line_total_cents, 0);
  return {
    file: '04-aliexpress-cn.pdf',
    spec: {
      title: 'COMMERCIAL INVOICE', currency: 'USD', showPrices: true,
      sellerLines: ['Shenzhen KeyMaster Auto Parts Co., Ltd.', 'Bao an District, Shenzhen, China', 'AliExpress.com'],
      buyerLines: KEYFORCARS,
      meta: [`Order number: AE-20261105-778821`, `Order date: ${invoice_date}`, 'Currency: USD', 'Payment: prepaid'],
      lines,
      totals: [['Total (USD)', money(sum, 'USD'), true]],
      note: null, footer: null,
    },
    manifest: { supplier: 'Shenzhen KeyMaster Auto Parts Co., Ltd.', invoice_ref: 'AE-20261105-778821', invoice_date, due_date: invoice_date, currency: 'USD', total_cents: sum, vat_cents: 0, lines },
  };
}

function dhlImport() {
  const invoice_date = addDays(DEMO_DATE, -2);
  const lines = [
    { description: 'Invoerrechten (douane)', supplier_ref: null, ean: null, quantity: 1, unit_price_cents: 1405, line_total_cents: 1405, kind: 'charge' },
    { description: 'Afhandelingskosten DHL', supplier_ref: null, ean: null, quantity: 1, unit_price_cents: 1275, line_total_cents: 1275, kind: 'charge' },
  ];
  const sum = lines.reduce((t, l) => t + l.line_total_cents, 0);
  const vat_cents = Math.round(sum * 0.21);
  return {
    file: '05-dhl-import.pdf',
    spec: {
      title: 'DOUANEFACTUUR', currency: 'EUR', showPrices: true,
      sellerLines: ['DHL Express (Netherlands) B.V.', 'Beechavenue 149', '1119 PW Schiphol-Rijk', 'IBAN: NL98INGB0001234567'],
      buyerLines: KEYFORCARS,
      meta: [`Factuurnummer: DHL-INV-5520184`, `Factuurdatum: ${invoice_date}`, `Vervaldatum: ${addDays(invoice_date, 7)}`, 'Valuta: EUR'],
      lines,
      totals: [['Subtotaal excl. btw', money(sum, 'EUR')], ['Btw bij invoer 21%', money(vat_cents, 'EUR')], ['Totaal incl. btw', money(sum + vat_cents, 'EUR'), true]],
      note: 'Betreft zending AWB 7812345690, AliExpress order AE-20261105-778821 (zie 04-aliexpress-cn.pdf).',
      footer: null,
    },
    manifest: {
      supplier: 'DHL Express (Netherlands) B.V.', invoice_ref: 'DHL-INV-5520184', invoice_date, due_date: addDays(invoice_date, 7),
      currency: 'EUR', total_cents: sum + vat_cents, vat_cents, lines,
    },
  };
}

function pakbonFoto() {
  const invoice_date = addDays(DEMO_DATE, -1);
  const lines = [
    { description: 'Sleutelbehuizing 3-knops VW/Audi/Seat/Skoda HU66', supplier_ref: 'VD-HU66-3K', ean: '8711992345671', quantity: 20, unit_price_cents: null, line_total_cents: null, kind: 'goods' },
    { description: 'Transponder chip ID48 (PCF7935)', supplier_ref: 'VD-ID48-PCF', ean: '8711992345688', quantity: 50, unit_price_cents: null, line_total_cents: null, kind: 'goods' },
    { description: 'Batterij CR2032 (los)', supplier_ref: 'VD-CR2032', ean: '8711992345725', quantity: 200, unit_price_cents: null, line_total_cents: null, kind: 'goods' },
    // Deliberately a code used nowhere else here: a brand-new article the
    // demo catalogue has never seen, so the reader can only offer "Nieuw artikel".
    { description: 'Sleutelbehuizing Opel/Chevrolet 2-knops HU100', supplier_ref: 'VD-HU100-2K', ean: null, quantity: 12, unit_price_cents: null, line_total_cents: null, kind: 'goods', new_article: true },
  ];
  return {
    file: '06-pakbon-foto.pdf',
    spec: {
      title: 'PAKBON', currency: 'EUR', showPrices: false,
      sellerLines: ['Sleutelgroothandel Van Dijk B.V.', 'Kanaalweg 12', '3526 KL Utrecht'],
      buyerLines: KEYFORCARS,
      meta: [`Pakbonnummer: VD-PB-10234`, `Datum: ${invoice_date}`, 'Geen prijzen op dit document'],
      lines,
      totals: [],
      note: 'Prijzen volgen op de factuur. Getekend voor ontvangst: _______________________',
      footer: `IMG_2041.HEIC  .  ${invoice_date} 09:14  .  gefotografeerd op de balie, niet gescand`,
    },
    manifest: { supplier: 'Sleutelgroothandel Van Dijk B.V.', invoice_ref: 'VD-PB-10234', invoice_date, due_date: null, currency: 'EUR', total_cents: null, vat_cents: null, lines },
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const outdir = process.argv[2];
  if (!outdir) { console.error('Usage: node scripts/kfc-demo-supplier-invoices.mjs <outdir>'); process.exit(1); }
  mkdirSync(outdir, { recursive: true });

  const docs = [wholesalerNl(), wholesalerDe(), ebayGb(), aliexpressCn(), dhlImport(), pakbonFoto()];
  // Optional 2nd arg: JSON [{name, sku, ean: [..]}] of real catalogue articles, so the
  // reader matches against a live database. Same invented ref → same real article
  // (the pakbon repeats the Van Dijk lines); the "Nieuw artikel" line stays invented.
  if (process.argv[3]) {
    const pool = JSON.parse(readFileSync(process.argv[3], 'utf8'));
    const byRef = new Map();
    for (const { spec } of docs) {
      for (const line of spec.lines) {
        if (line.kind !== 'goods' || line.new_article) continue;
        if (!byRef.has(line.supplier_ref)) byRef.set(line.supplier_ref, pool.shift());
        const real = byRef.get(line.supplier_ref);
        if (!real) throw new Error('Not enough articles in the JSON file');
        line.description = real.name;
        line.supplier_ref = real.sku;
        if (line.ean) line.ean = real.ean[0];
      }
    }
  }
  const manifest = [];
  for (const { file, spec, manifest: entry } of docs) {
    const pdf = await PDFDocument.create();
    pdf.setTitle(`${spec.title} ${entry.invoice_ref}`);
    await drawDoc(pdf, spec);
    const bytes = await pdf.save();
    writeFileSync(`${outdir}/${file}`, bytes);
    console.error(`Wrote ${file} (${bytes.byteLength} bytes)`);
    manifest.push({ file, ...entry });
  }

  console.log(JSON.stringify(manifest, null, 2));
}

main();
