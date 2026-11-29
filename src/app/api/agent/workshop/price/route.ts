import { checkWorkshopAgent } from '@/lib/agentAuth';
import { getWorkshopSettings, json, matchService, readBody, serviceError, serviceList } from '@/lib/workshopAgent';
import { cleanText, cleanYear } from '@/lib/workshopAgenda';
import { keyTypeFrom, pickPrice, priceSentence, type KeyType, type MissingPart } from '@/lib/workshopPriceRule';
import { listPrices, logPriceMiss } from '@/lib/workshopPrices';

export const dynamic = 'force-dynamic';

const ASK: Record<MissingPart, { nl: string; en: string }> = {
  key_type: {
    nl: 'Is het een sleutel zonder afstandsbediening, met afstandsbediening, of keyless (starten met een knop)?',
    en: 'Is it a key without a remote, with a remote, or keyless (start button)?',
  },
  make: { nl: 'Van welk merk is de auto?', en: 'What make is the car?' },
  model: { nl: 'Welk model is het?', en: 'Which model is it?' },
  year: { nl: 'Wat is het bouwjaar?', en: 'What year was the car built?' },
};
const KEY_NAMES: Record<KeyType, { nl: string; en: string }> = {
  zonder_afstandsbediening: { nl: 'zonder afstandsbediening', en: 'without a remote' },
  met_afstandsbediening: { nl: 'met afstandsbediening', en: 'with a remote' },
  keyless: { nl: 'keyless', en: 'keyless' },
};
const NO_PRICE = 'There is no confirmed price for this. Do not estimate or name any amount. Say the workshop will confirm the price, and offer an appointment or a callback.';

/**
 * get_service_price — the KeyForCars phone agent (ElevenLabs) and the WhatsApp
 * assistant, with the same token as the other workshop tools.
 *
 * Body: { service, key_type?, make?, model?, year? }.
 * Results:
 *   price           say `say_nl` / `say_en` as it is; nothing else is a price
 *   need_info       ask what `missing` names (`ask_nl` / `ask_en`), then call again
 *   no_price        no confirmed price: never estimate
 *   unknown_service `services` lists what can be priced
 *   invalid_request | service_error
 *
 * Only rows the office confirmed are used. A proposed row is never quoted.
 * No customer data comes in or goes out; a question without a price is kept
 * (service, key and car only) so the office sees which rows are missing.
 */
export async function POST(request: Request) {
  const auth = checkWorkshopAgent(request);
  if (!auth.ok) return json({ result: 'unauthorized', error: auth.error }, auth.status);

  const body = await readBody(request);
  if (!body) return json({ result: 'invalid_request', message: 'Send a JSON object.' }, 400);

  const keyType = keyTypeFrom(body.key_type);
  const make = cleanText(body.make, 60);
  const model = cleanText(body.model, 80);
  const yearGiven = body.year != null && body.year !== '';
  const year = yearGiven ? cleanYear(body.year) : null;
  if (yearGiven && year == null) return json({ result: 'invalid_request', message: 'year must be the build year, for example 2018.' }, 400);

  try {
    const settings = await getWorkshopSettings();
    const service = matchService(settings.services, body.service);
    if (!service) {
      await logPriceMiss({ serviceCode: cleanText(body.service, 80), keyType, make, model, year, reason: 'unknown_service' });
      return json({ result: 'unknown_service', services: serviceList(settings.services) });
    }
    const about = { service: { code: service.code, name_nl: service.name_nl, name_en: service.name_en } };

    const answer = pickPrice((await listPrices('bevestigd')) ?? [], { serviceCode: service.code, keyType, make, model, year });

    if (answer.result === 'price') {
      const row = answer.row;
      return json({
        ...about,
        result: 'price',
        price: { amount: row.price_cents / 100, currency: 'EUR', kind: row.price_kind, vat_included: row.vat_included },
        say_nl: priceSentence(row),
        say_en: priceSentence(row, true),
        applies_to: { key_type: row.key_type, make: row.make, model: row.model, from_year: row.from_year, to_year: row.to_year },
      });
    }
    if (answer.result === 'need_info') {
      // A kind of key that was said but not understood lands here too: it is asked again, with the choices.
      return json({
        ...about,
        result: 'need_info',
        missing: answer.missing,
        ask_nl: answer.missing.map((part) => ASK[part].nl),
        ask_en: answer.missing.map((part) => ASK[part].en),
        ...(answer.missing.includes('key_type')
          ? { key_types: answer.keyTypes.map((code) => ({ code, name_nl: KEY_NAMES[code].nl, name_en: KEY_NAMES[code].en })) } : {}),
      });
    }
    await logPriceMiss({ serviceCode: service.code, keyType, make, model, year, reason: 'no_price' });
    return json({ ...about, result: 'no_price', message: NO_PRICE });
  } catch (error) {
    console.error('[workshop price]', error);
    return serviceError();
  }
}
