/**
 * EAN-13 for shelf labels: the 13-digit number a shop's existing drawer
 * labels carry (e.g. 3921962874003) stays on our own label, so the drawer
 * keeps its number and the barcode learned for it (kfc_articles.ean) scans.
 */

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const R = L.map((pattern) => [...pattern].map((bit) => (bit === '1' ? '0' : '1')).join(''));
const G = R.map((pattern) => [...pattern].reverse().join(''));
/** Which of L/G encodes digits 2–7, chosen by the first digit. */
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

/**
 * The GS1 check digit, one rule behind EAN-8, UPC-A, EAN-13 and GTIN-14:
 * weights 3 and 1 alternating from the right, so the length decides where the
 * 3s fall. The last digit must equal 10 minus the weighted sum, mod 10.
 */
export function gs1Valid(code: string): boolean {
  if (!/^\d{2,}$/.test(code)) return false;
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  const sum = digits.reduce((total, digit, index) => total + digit * ((digits.length - index) % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

export function ean13Valid(code: string): boolean {
  return /^\d{13}$/.test(code) && gs1Valid(code);
}

/**
 * A code that was misread. Only digits and one of the four GS1 lengths
 * (EAN-8, UPC-A, EAN-13, GTIN-14) means a product barcode, and then the check
 * digit must hold: a blurred stripe pattern that decodes as 13 digits almost
 * never passes it. Such a code must not be learned for an article nor counted.
 * Anything else (our own KFC-1-2703, a 6-digit SKU, a link) is not judged here.
 */
export function misreadBarcode(code: string): boolean {
  return [8, 12, 13, 14].includes(code.length) && /^\d+$/.test(code) && !gs1Valid(code);
}

/** The 95 modules ('1' bar, '0' space), guards included; null for anything that is not a valid EAN-13. */
export function ean13Modules(code: string): string | null {
  if (!ean13Valid(code)) return null;
  const parity = PARITY[Number(code[0])];
  let modules = '101';
  for (let index = 1; index <= 6; index++) modules += (parity[index - 1] === 'L' ? L : G)[Number(code[index])];
  modules += '01010';
  for (let index = 7; index <= 12; index++) modules += R[Number(code[index])];
  return `${modules}101`;
}
