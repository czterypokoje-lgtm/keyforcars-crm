import { WAREHOUSE } from '@/config/install';
import { requireOfficeUserApi, requireWarehouseUserApi } from '@/lib/crmSession';
import { openPendingCounts, skipPendingCount } from '@/lib/kfcPendingCounts';

/*
 * The drawers that received goods and still have to be counted (0159).
 *
 *   GET                             the open list; office and warehouse read it,
 *                                   because the warehouse is who walks it
 *   POST { id, action: 'skip', note }  off the list without a count; office only,
 *                                   and the reason is not optional -- a drawer
 *                                   that skips its check has to say why
 */

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET() {
  if (!WAREHOUSE) return Response.json({ error: 'Niet beschikbaar' }, { status: 404 });
  const { response } = await requireWarehouseUserApi();
  if (response) return response;
  try {
    return Response.json({ rows: await openPendingCounts() });
  } catch {
    return Response.json({ error: 'Lijst lezen is mislukt.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!WAREHOUSE) return Response.json({ error: 'Niet beschikbaar' }, { status: 404 });
  const { user, response } = await requireOfficeUserApi();
  if (response) return response;
  const input = await request.json().catch(() => null) as { id?: unknown; action?: unknown; note?: unknown } | null;
  const note = typeof input?.note === 'string' ? input.note.trim().slice(0, 200) : '';
  if (!input || input.action !== 'skip' || typeof input.id !== 'string' || !UUID.test(input.id)) {
    return Response.json({ error: 'Ongeldige invoer.' }, { status: 400 });
  }
  if (note.length < 3) return Response.json({ error: 'Geef een reden om de telling over te slaan.' }, { status: 400 });
  try {
    const skipped = await skipPendingCount(input.id, note, user.id);
    if (!skipped) return Response.json({ error: 'Deze bak staat niet meer op de lijst.' }, { status: 409 });
    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: 'Opslaan is mislukt.' }, { status: 500 });
  }
}
