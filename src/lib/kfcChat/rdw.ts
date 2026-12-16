import type { PlateResult } from './tools';

/*
 * Kenteken → make, model, year, straight from the RDW open data (dataset
 * m9d7-ebf2, "Gekentekende voertuigen", CC-0). Same source as the CRM's
 * /api/kenteken, which a KeyForCars install does not serve to the outside.
 * RDW_APP_TOKEN (a free Socrata app token) lifts the anonymous rate limit.
 *
 * The plate is not stored or logged here; the RDW answer is cached for a day
 * (registration data of a plate does not change).
 */
const RDW_URL = 'https://opendata.rdw.nl/resource/m9d7-ebf2.json';

export async function lookupPlateRdw(plate: string): Promise<PlateResult> {
  const kenteken = plate.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (kenteken.length < 4 || kenteken.length > 8) return { ok: false, reason: 'invalid' };
  try {
    const token = process.env.RDW_APP_TOKEN?.trim();
    const res = await fetch(`${RDW_URL}?kenteken=${encodeURIComponent(kenteken)}`, {
      headers: token ? { 'X-App-Token': token } : undefined,
      signal: AbortSignal.timeout(5000),
      next: { revalidate: 86400 },
    });
    if (!res.ok) return { ok: false, reason: 'unavailable' };
    const rows = (await res.json()) as { merk?: string; handelsbenaming?: string; datum_eerste_toelating?: string; voertuigsoort?: string; europese_voertuigcategorie?: string }[];
    const v = Array.isArray(rows) ? rows[0] : undefined;
    if (!v?.merk) return { ok: false, reason: 'not_found' };
    const year = Number(String(v.datum_eerste_toelating ?? '').slice(0, 4)) || 0;
    // Trucks are "Bedrijfsauto" too; N1 is a van.
    const other = v.voertuigsoort !== 'Personenauto' && !(v.voertuigsoort === 'Bedrijfsauto' && v.europese_voertuigcategorie === 'N1');
    return { ok: true, make: v.merk.trim(), model: (v.handelsbenaming ?? '').trim(), year, ...(other && { other }) };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}
