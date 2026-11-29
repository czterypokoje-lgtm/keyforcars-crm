import { requireOfficeUserApi } from '@/lib/crmSession';
import { cleanEntry, KFC_KEY_PREFIX } from '@/lib/agentKnowledge';
import { WorkshopUnavailable } from '@/lib/workshopAgenda';
import { knowledgeView, saveKfcKnowledge } from '@/lib/workshopKnowledge';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const unavailable = (error: unknown) => {
  console.error('[workshop knowledge]', error);
  return json({ error: error instanceof WorkshopUnavailable ? 'Antwoorden niet beschikbaar' : 'Onbekende fout', code: 'service_error' }, 503);
};

/** Office only: what the assistants may tell a customer. */
export async function GET() {
  const auth = await requireOfficeUserApi();
  if (auth.response) return auth.response;
  try {
    return json(await knowledgeView());
  } catch (error) {
    return unavailable(error);
  }
}

/** One row per request: { ...fields } adds a row, { key, ...fields } replaces one. Answers with the whole list. */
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
  const key = input.key == null || input.key === '' ? null : input.key;
  if (key !== null && (typeof key !== 'string' || key.length > 120 || !key.startsWith(KFC_KEY_PREFIX))) {
    return json({ error: 'Onbekend antwoord', code: 'not_found' }, 404);
  }
  const clean = cleanEntry(input);
  if (!clean.ok) return json({ error: 'Controleer de velden', code: 'invalid', fields: clean.fields }, 400);
  try {
    const result = await saveKfcKnowledge(key, clean.value);
    if (result === 'duplicate') return json({ error: 'Deze vraag bestaat al', code: 'duplicate' }, 409);
    if (result === 'not_found') return json({ error: 'Onbekend antwoord', code: 'not_found' }, 404);
    return json(await knowledgeView());
  } catch (error) {
    return unavailable(error);
  }
}
