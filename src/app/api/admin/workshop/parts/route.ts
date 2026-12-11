import { requireOfficeUserApi } from '@/lib/crmSession';
import { StockError } from '@/lib/kfcInventory';
import { cleanText, cleanYear } from '@/lib/workshopAgenda';
import { partsForVehicle, searchParts } from '@/lib/workshopStock';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * Parts for the agenda form, office only (it shows cost prices).
 *   ?plate=AB123C              RDW → car → articles listed for it, with free stock
 *   ?make=Opel&model=Astra&year=2012
 *   ?q=astra                   free search by code, SKU or name
 *   &service=contactslot       with a car: ignition locks for its make first (0168)
 */
export async function GET(request: Request) {
  const auth = await requireOfficeUserApi();
  if (auth.response) return auth.response;
  const params = new URL(request.url).searchParams;
  try {
    const q = params.get('q');
    if (q != null) return json({ status: 'ok', car: null, parts: await searchParts(q) });
    return json(await partsForVehicle({
      plate: cleanText(params.get('plate'), 12), make: cleanText(params.get('make'), 40),
      model: cleanText(params.get('model'), 60), year: cleanYear(params.get('year')), service: cleanText(params.get('service'), 40),
    }));
  } catch (error) {
    console.error('[workshop parts]', error);
    return json({ error: error instanceof StockError ? error.message : 'Onbekende fout', code: 'service_error' }, error instanceof StockError ? error.status : 503);
  }
}
