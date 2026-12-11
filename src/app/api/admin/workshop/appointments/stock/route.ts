import { requireOfficeUserApi } from '@/lib/crmSession';
import { StockError } from '@/lib/kfcInventory';
import { isUuid } from '@/lib/workshopAgenda';
import { appointmentStock, parseLines, releaseStock, reserveStock } from '@/lib/workshopStock';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const failure = (error: unknown) => {
  console.error('[workshop appointment stock]', error);
  return json({ error: error instanceof StockError ? error.message : 'Onbekende fout', code: 'service_error' }, error instanceof StockError ? error.status : 503);
};
async function body(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const value = await request.json();
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Parts held by one appointment (migration 0165), office only.
 * GET ?appointment=id · POST { appointment_id, lines } reserves · DELETE { appointment_id, id } releases one line.
 */
export async function GET(request: Request) {
  const auth = await requireOfficeUserApi();
  if (auth.response) return auth.response;
  const id = new URL(request.url).searchParams.get('appointment');
  if (!isUuid(id)) return json({ error: 'Ongeldige afspraak' }, 400);
  try {
    return json({ lines: await appointmentStock(id) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  const auth = await requireOfficeUserApi();
  if (auth.response) return auth.response;
  const input = await body(request);
  const lines = parseLines(input?.lines);
  if (!input || !isUuid(input.appointment_id) || !lines?.length) return json({ error: 'Ongeldige aanvraag', code: 'invalid' }, 400);
  try {
    const failed = await reserveStock(input.appointment_id, lines);
    return json({ failed, lines: await appointmentStock(input.appointment_id) }, failed.length === lines.length ? 409 : 200);
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: Request) {
  const auth = await requireOfficeUserApi();
  if (auth.response) return auth.response;
  const input = await body(request);
  if (!input || !isUuid(input.appointment_id) || !isUuid(input.id)) return json({ error: 'Ongeldige aanvraag', code: 'invalid' }, 400);
  try {
    await releaseStock(input.appointment_id, input.id);
    return json({ lines: await appointmentStock(input.appointment_id) });
  } catch (error) {
    return failure(error);
  }
}
