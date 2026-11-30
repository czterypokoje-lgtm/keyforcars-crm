/*
 * ECB reference rates (data-api.ecb.europa.eu, format=csvdata). Pure: no fetch here.
 * A rate is units of the currency per 1 EUR (USD 1.099 means €1 = $1.099).
 * The ECB publishes nothing on weekends and TARGET holidays: pick the last rate on or before a date.
 */

export interface EcbRate { date: string; rate: number }

/** One CSV line into cells; quoted cells may contain commas and doubled quotes. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { out.push(cell); cell = ''; }
    else cell += char;
  }
  out.push(cell);
  return out;
}

/** The TIME_PERIOD / OBS_VALUE pairs of an ECB csvdata answer, oldest first. Empty values are skipped. */
export function parseEcbCsv(text: string): EcbRate[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length < 2) return [];
  const header = cells(lines[0]).map((name) => name.trim());
  const dateAt = header.indexOf('TIME_PERIOD');
  const valueAt = header.indexOf('OBS_VALUE');
  if (dateAt < 0 || valueAt < 0) return [];
  const rows: EcbRate[] = [];
  for (const line of lines.slice(1)) {
    const row = cells(line);
    const date = (row[dateAt] ?? '').trim();
    const raw = (row[valueAt] ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || raw === '') continue;
    const rate = Number(raw);
    if (!Number.isFinite(rate) || rate <= 0) continue;
    rows.push({ date, rate });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

/** The last rate on or before `date` (YYYY-MM-DD), or null. */
export function pickRate(rows: EcbRate[], date: string): EcbRate | null {
  let best: EcbRate | null = null;
  for (const row of rows) if (row.date <= date && (!best || row.date > best.date)) best = row;
  return best;
}
