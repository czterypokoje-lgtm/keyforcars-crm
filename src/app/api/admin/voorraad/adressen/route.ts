import { IS_KEYFORCARS } from '@/config/install';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { requireWarehouseUserApi } from '@/lib/crmSession';
import { StockError, assignBins } from '@/lib/kfcInventory';

export const runtime = 'nodejs';
export const maxDuration = 120;

/**
 * "Adressen toewijzen" (migration 0153): a list of SKU + drawer address
 * (A-07-3). Without `key` the lines are only resolved and checked, for the
 * preview; with `key` (one UUID per list) the good lines are saved and every
 * line comes back with its result. KeyForCars only; the roles that count stock.
 */
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export async function POST(request: Request) {
  if (!IS_KEYFORCARS || CRM_PREVIEW) return reply({}, 404);
  const { user, response } = await requireWarehouseUserApi();
  if (response) return response;
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== 'object' || !Array.isArray(input.lines)) return reply({ error: 'Ongeldige invoer.' }, 400);
  if (input.key !== undefined && (typeof input.key !== 'string' || !uuid.test(input.key))) return reply({ error: 'Ongeldige boekingsreferentie.' }, 400);
  const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, 200) : '');
  try {
    const lines = (input.lines as unknown[]).map((line) => {
      const { sku, address } = (line ?? {}) as Record<string, unknown>;
      return { sku: text(sku), address: text(address) };
    });
    return reply({ rows: await assignBins(lines, input.key ?? null, user) });
  } catch (error) {
    if (error instanceof StockError) return reply({ error: error.message }, error.status);
    throw error;
  }
}
