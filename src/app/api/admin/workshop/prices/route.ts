import { requireOfficeUserApi } from '@/lib/crmSession';
import { getWorkshopSettings, isUuid, WorkshopUnavailable } from '@/lib/workshopAgenda';
import { cleanPriceInput } from '@/lib/workshopPriceRule';
import { confirmPrices, createPrice, priceListView, retirePrice, setProposalVat, updatePrice } from '@/lib/workshopPrices';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const unavailable = (error: unknown) => {
  console.error('[workshop prices]', error);
  return json({ error: error instanceof WorkshopUnavailable ? 'Prijslijst niet beschikbaar' : 'Onbekende fout', code: 'service_error' }, 503);
};

/** Office only: prices are not shown to the warehouse or the picker. */
export async function GET() {
  const auth = await requireOfficeUserApi();
  if (auth.response) return auth.response;
  try {
    return json(await priceListView());
  } catch (error) {
    return unavailable(error);
  }
}

/**
 * One row per request: { ...fields } adds a row, { id, ...fields } replaces
 * one, { id, retire: true } retires one. Two requests touch several rows:
 * { vat_all: true|false } answers VAT for every proposal that has no answer
 * yet, { confirm_ids: [...] } confirms those proposals (one without a VAT
 * answer stays a proposal). Answers with the whole list.
 */
export async function POST(request: Request) {
  const auth = await requireOfficeUserApi();
  if (auth.response) return auth.response;
  let input: Record<string, unknown>;
  try {
    input = await request.json();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('not an object');
  } catch {
    return json({ error: 'Ongeldige aanvraag', code: 'invalid' }, 400);
  }
  const id = input.id == null || input.id === '' ? null : input.id;
  if (id !== null && !isUuid(id)) return json({ error: 'Ongeldige prijsregel', code: 'invalid', fields: ['id'] }, 400);

  try {
    if (typeof input.vat_all === 'boolean') {
      await setProposalVat(input.vat_all, auth.user.id);
      return json(await priceListView());
    }
    if (Array.isArray(input.confirm_ids)) {
      const ids = input.confirm_ids;
      if (ids.length > 500 || !ids.every(isUuid)) return json({ error: 'Ongeldige prijsregels', code: 'invalid', fields: ['id'] }, 400);
      await confirmPrices(ids, auth.user.id);
      return json(await priceListView());
    }
    let result;
    if (id && input.retire === true) {
      result = await retirePrice(id, auth.user.id);
    } else {
      const services = (await getWorkshopSettings()).services.map((s) => s.code);
      const clean = cleanPriceInput(input, services);
      if (!clean.ok) return json({ error: 'Controleer de velden', code: 'invalid', fields: clean.fields }, 400);
      result = id ? await updatePrice(id, clean.value, auth.user.id) : await createPrice(clean.value, auth.user.id);
    }
    if (result === 'duplicate') return json({ error: 'Deze combinatie bestaat al', code: 'duplicate' }, 409);
    if (result === 'not_found') return json({ error: 'Prijsregel niet gevonden', code: 'not_found' }, 404);
    return json(await priceListView());
  } catch (error) {
    return unavailable(error);
  }
}
