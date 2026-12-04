import { IS_KEYFORCARS } from '../config/install.ts';

/*
 * Drawer addresses for the KeyForCars key cabinets: A-07-3 = cabinet A, row 7
 * from the top, column 3 from the left. Nothing new is stored: the cabinet
 * letter is kfc_locations.shelf, the rest ("07-3") is kfc_locations.box, and
 * the address a person reads is shelf + '-' + box. Pure: no database, no React.
 */

/** The same rule as binCode in kfcInventory.ts, for each of the two parts. */
const PART = /^[A-Z0-9-]{1,24}$/;

/** shelf + box as one address: ('A', '07-3') → 'A-07-3'. Empty when both are empty. */
export function binAddress(shelf?: string | null, box?: string | null): string {
  return [shelf, box].filter(Boolean).join('-');
}

/** A typed address, split at the FIRST hyphen: 'a-07-3' → { shelf: 'A', box: '07-3' }. Null when it is not one. */
export function parseBinAddress(text: string): { shelf: string; box: string } | null {
  const value = text.trim().toUpperCase();
  const cut = value.indexOf('-');
  if (cut < 1) return null;
  const shelf = value.slice(0, cut);
  const box = value.slice(cut + 1);
  return PART.test(shelf) && PART.test(box) ? { shelf, box } : null;
}

/** Walking order: cabinet, then row, then column; numbers compare as numbers (A-7-3 before A-10-1). */
export function compareBinAddress(a: string, b: string): number {
  const left = a.split('-');
  const right = b.split('-');
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const x = left[index] ?? '';
    const y = right[index] ?? '';
    const difference = /^\d+$/.test(x) && /^\d+$/.test(y) ? Number(x) - Number(y) : x < y ? -1 : x > y ? 1 : 0;
    if (difference) return difference;
  }
  return 0;
}

/**
 * How a location is shown to people. KeyForCars reads one address (A-07-3);
 * Autosleutel24's warehouse keeps the two fields with the separator that
 * screen always had.
 */
export function binLabel(shelf?: string | null, box?: string | null, legacy = ' / '): string {
  return IS_KEYFORCARS ? binAddress(shelf, box) : [shelf, box].filter(Boolean).join(legacy);
}

/** A location as kfc_article_overview lists it ('main/A/07-3'), as people read it on KeyForCars: 'main / A-07-3'. */
export function overviewLocation(value: string): string {
  if (!IS_KEYFORCARS) return value;
  const [warehouse, shelf, ...box] = value.split('/');
  return [warehouse, binAddress(shelf, box.join('/'))].filter(Boolean).join(' / ');
}

export interface AssignLine { line: number; sku: string; address: string; shelf: string; box: string; problem: string }

/**
 * The "Adressen toewijzen" textarea: one drawer per line, SKU;ADDRESS. A tab
 * or a comma separates too, so two columns pasted from Excel work. Empty
 * lines are skipped; a line that cannot be read is returned with its problem.
 */
export function parseAssignLines(text: string): AssignLine[] {
  const out: AssignLine[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    if (!raw.trim()) return;
    const [sku = '', address = ''] = raw.split(/[;\t,]/).map((part) => part.trim().toUpperCase());
    const parsed = parseBinAddress(address);
    out.push({
      line: index + 1, sku, address, shelf: parsed?.shelf ?? '', box: parsed?.box ?? '',
      problem: !sku || !address ? 'Gebruik SKU;ADRES, bijvoorbeeld BMRC14;A-07-3.' : sku.length > 80 ? 'De SKU is te lang.' : parsed ? '' : 'Ongeldig adres. Gebruik kast-rij-kolom, bijvoorbeeld A-07-3.',
    });
  });
  return out;
}

/** Every drawer of a cabinet in reading order: A-01-1 … A-01-6, A-02-1 … */
export function cabinetAddresses(cabinet: string, rows: number, columns: number): string[] {
  const letter = cabinet.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,8}$/.test(letter) || !Number.isInteger(rows) || !Number.isInteger(columns) || rows < 1 || rows > 99 || columns < 1 || columns > 99) return [];
  return Array.from({ length: rows * columns }, (_, index) =>
    `${letter}-${String(Math.floor(index / columns) + 1).padStart(2, '0')}-${(index % columns) + 1}`);
}

/**
 * A cabinet filled in reading order (left to right, top to bottom): the SKUs
 * as they lie in the drawers, starting at startRow / startColumn. An empty
 * line or "-" is an empty drawer: it takes its place and gets no line.
 */
export function fillDrawers(input: { cabinet: string; columns?: number; startRow?: number; startColumn?: number; skus: string }): { sku: string; address: string }[] {
  const { columns = 6, startRow = 1, startColumn = 1 } = input;
  const cabinet = input.cabinet.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,8}$/.test(cabinet) || ![columns, startRow, startColumn].every(Number.isInteger) ||
      columns < 1 || columns > 99 || startRow < 1 || startColumn < 1 || startColumn > columns) return [];
  const drawers = input.skus.replace(/\s+$/, '').split(/\r?\n/);
  return drawers.flatMap((raw, index) => {
    const sku = raw.trim().toUpperCase();
    if (!sku || sku === '-') return [];
    const position = startColumn - 1 + index;
    const row = startRow + Math.floor(position / columns);
    return [{ sku, address: `${cabinet}-${String(row).padStart(2, '0')}-${(position % columns) + 1}` }];
  });
}
