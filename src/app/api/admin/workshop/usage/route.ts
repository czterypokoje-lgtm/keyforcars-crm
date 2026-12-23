import { requireWarehouseUserApi } from '@/lib/crmSession';
import { loadWorkshopUsage } from '@/lib/workshopUsageStore';

export const dynamic = 'force-dynamic';
// Twelve thousand calendar lines, a few dozen RDW questions and the vehicle lists: seconds, not a default timeout's worth.
export const maxDuration = 60;

/**
 * The agenda's parts suggestion run over the whole calendar history: which
 * articles the CRM lists for the cars the workshop worked on
 * (src/lib/workshopUsage.ts). Cars, article codes, names and free stock only:
 * no kenteken, name or phone number leaves the server, and no prices, so the
 * warehouse roles may read it.
 */
export async function GET() {
  const auth = await requireWarehouseUserApi();
  if (auth.response) return auth.response;
  try {
    return Response.json(await loadWorkshopUsage(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[workshop usage]', error);
    return Response.json({ error: 'Werkplaatshistorie niet beschikbaar', code: 'service_error' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
