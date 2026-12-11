// What a scanned code may stand for (src/lib/stockBulkCount.ts): our label code, the SKU,
// or a barcode learned on the shop floor. Pure: no database, no Next.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { articleIndex, tallyPhoto, aggregate } from '../../src/lib/stockBulkCount.ts';

const article = (id, sku) => ({ id, sku, name: id, image: '', category: '', sources: [] });
const ARTICLES = [article('KFC-1-1', 'ALRK03'), article('KFC-1-2', 'ALRK04'), article('KFC-1-3', 'SHARED'), article('KFC-1-4', 'SHARED')];
const EAN = '8712345678906';

test('without learned barcodes the index is what it always was: code and unique SKU', () => {
  const index = articleIndex(ARTICLES);
  assert.equal(index.get('KFC-1-1'), 'KFC-1-1');
  assert.equal(index.get('ALRK03'), 'KFC-1-1');
  assert.equal(index.get('SHARED'), undefined, 'a SKU on two cards picks neither');
  assert.equal(index.get(EAN), undefined);
});

test('a learned barcode finds its article, also for a card whose SKU is shared', () => {
  const index = articleIndex(ARTICLES, { [EAN]: 'KFC-1-1', '4006381333931': 'KFC-1-3', 'abc-12.x': 'KFC-1-2' });
  assert.equal(index.get(EAN), 'KFC-1-1');
  assert.equal(index.get('4006381333931'), 'KFC-1-3', 'the barcode tells the two SHARED cards apart');
  assert.equal(index.get('ABC-12.X'), 'KFC-1-2', 'matched the way a scan is normalised: upper case');
});

test('our own codes win, and a barcode for an article that is not in the list is ignored', () => {
  const index = articleIndex(ARTICLES, { ALRK03: 'KFC-1-2', SHARED: 'KFC-1-1', '999': 'NIET-IN-LIJST' });
  assert.equal(index.get('ALRK03'), 'KFC-1-1', 'a barcode never replaces a SKU that already points somewhere');
  assert.equal(index.get('SHARED'), undefined, 'a shared SKU stays unknown even when a barcode has the same text');
  assert.equal(index.get('999'), undefined);
});

test('a photo with a manufacturer barcode counts once it is learned, and is "unknown" before', () => {
  const scan = { name: 'foto.jpg', hash: 'h1', ms: 1, codes: [{ text: EAN, format: 'EAN13', lines: 4 }, { text: EAN, format: 'EAN13', lines: 5 }] };
  const before = tallyPhoto(scan, articleIndex(ARTICLES));
  assert.equal(before.articles.size, 0);
  assert.equal(before.unknown.get(EAN), 2, 'read reliably, but no article yet');
  const after = tallyPhoto(scan, articleIndex(ARTICLES, { [EAN]: 'KFC-1-1' }));
  assert.equal(after.articles.get('KFC-1-1'), 2);
  assert.equal(after.unknown.size, 0);
  assert.deepEqual(aggregate([after], new Set()).lines, [{ article: 'KFC-1-1', seen: 2, photos: 1 }]);
});

test('a shop link in a label QR is not an unknown code', async () => {
  const { trustedUnknownCode, normaliseCode } = await import('../../src/lib/stockBulkCount.ts');
  const url = 'https://www.keyforcars.nl/product/giulietta-mito-3-knops-klapsleutel-behuizing/';
  assert.equal(trustedUnknownCode({ text: url, format: 'QRCode', lines: 0 }, normaliseCode(url)), false);
  assert.equal(trustedUnknownCode({ text: 'XYZ123', format: 'QRCode', lines: 0 }, 'XYZ123'), true);
});

test('UPC-A, EAN-13 and GTIN-14 of one product are one barcode', async () => {
  const { gtin, normaliseCode } = await import('../../src/lib/stockBulkCount.ts');
  assert.equal(gtin('012345678905'), '0012345678905');
  assert.equal(gtin('00012345678905'), '0012345678905');
  assert.equal(gtin('8712345678906'), '8712345678906');
  assert.equal(gtin('KFC-1-2703'), 'KFC-1-2703');
  assert.equal(normaliseCode(' 012345678905 '), '0012345678905');
  const index = articleIndex(ARTICLES, { '0012345678905': 'KFC-1-2' });
  assert.equal(index.get(normaliseCode('012345678905')), 'KFC-1-2', 'a hand terminal sending 12 digits finds the article learned with 13');
});

test('a barcode whose check digit fails is never trusted: not counted, not offered to bind', async () => {
  const { trustedUnknownCode, normaliseCode } = await import('../../src/lib/stockBulkCount.ts');
  const bad = '8712345678907'; // one digit off: a blurred read, not a product
  assert.equal(trustedUnknownCode({ text: bad, format: 'EAN13', lines: 9 }, normaliseCode(bad)), false, 'however many scan lines agreed');
  assert.equal(trustedUnknownCode({ text: bad, format: 'QRCode', lines: 0 }, normaliseCode(bad)), false, 'also out of a QR code');
  assert.equal(trustedUnknownCode({ text: bad, format: 'Code128', lines: 7 }, normaliseCode(bad)), false);
  assert.equal(trustedUnknownCode({ text: EAN, format: 'EAN13', lines: 3 }, normaliseCode(EAN)), true, 'the real barcode still counts');
  // A UPC-A read as 12 digits is the same barcode, and is judged on its own check digit.
  assert.equal(trustedUnknownCode({ text: '012345678905', format: 'EAN13', lines: 3 }, normaliseCode('012345678905')), true);
  assert.equal(trustedUnknownCode({ text: '012345678906', format: 'EAN13', lines: 3 }, normaliseCode('012345678906')), false);
  // Our own label codes are not GS1 numbers and keep working.
  assert.equal(trustedUnknownCode({ text: 'KFC-1-2703', format: 'Code39', lines: 3 }, 'KFC-1-2703'), false, 'Code 39 was never trusted on its own');
  assert.equal(trustedUnknownCode({ text: 'KFC-1-2703', format: 'QRCode', lines: 0 }, 'KFC-1-2703'), true);
});

test('a photo with a misread barcode counts nothing', async () => {
  const scan = { name: 'foto.jpg', hash: 'h2', ms: 1, codes: [{ text: '8712345678907', format: 'EAN13', lines: 6 }] };
  const tally = tallyPhoto(scan, articleIndex(ARTICLES));
  assert.equal(tally.unknown.size, 0);
  assert.equal(tally.status, 'empty');
});

test('hand terminal: a burst of characters is a scan, a person typing is not', async () => {
  const { wedgeTyping, stripScanSuffix, WEDGE_GAP_MS } = await import('../../src/lib/stockBulkCount.ts');
  /** Types `text` with `gap` ms between characters; returns the state after the last one. */
  const type = (text, gap) => [...text].reduce(({ state, now }, character, index) => {
    const next = wedgeTyping(state, text.slice(0, index + 1), now);
    return { state: next, now: now + gap };
  }, { state: { at: 0, run: 0 }, now: 1000 }).state;

  assert.equal(type('8712345678906', 8).wedge, true, 'a terminal types the whole barcode in milliseconds');
  assert.equal(type('ALRK', 8).wedge, true);
  assert.equal(type('8712345678906', WEDGE_GAP_MS + 60).wedge, false, 'a person typing keeps their query');
  assert.equal(type('ALR', 8).wedge, false, 'three fast characters are not yet a scan');
  // A terminal configured with a suffix gives it away at once, however slowly it arrives.
  assert.equal(wedgeTyping({ at: 0, run: 0 }, 'ALRK03\r', 99_999).wedge, true);
  assert.equal(stripScanSuffix('ALRK03\r\n'), 'ALRK03');
  assert.equal(stripScanSuffix('8712345678906\t'), '8712345678906');
  assert.equal(wedgeTyping({ at: 1000, run: 9 }, '', 1001).run, 0, 'an emptied box starts a new burst');
});
