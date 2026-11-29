import { checkWorkshopAgent } from '@/lib/agentAuth';
import { TOPICS, forAgent, isTopic } from '@/lib/agentKnowledge';
import { json, readBody, serviceError } from '@/lib/workshopAgent';
import { listKfcKnowledge } from '@/lib/workshopKnowledge';

export const dynamic = 'force-dynamic';

/**
 * get_workshop_answers — the KeyForCars phone agent (ElevenLabs) and the
 * WhatsApp assistant, with the same token as the other workshop tools.
 *
 * { topic?, q? } as a JSON body (POST) or as query parameters (GET).
 * `facts` are rows the office confirmed: state the answer, follow the rule.
 * `unknown` are questions without a confirmed answer: do not improvise, say
 * `say_when_unknown`. Prices are not here: they come from the price tool only.
 */
async function answer(request: Request, input: { topic?: unknown; q?: unknown }) {
  const auth = checkWorkshopAgent(request);
  if (!auth.ok) return json({ result: 'unauthorized', error: auth.error }, auth.status);
  const topic = typeof input.topic === 'string' && input.topic.trim() ? input.topic.trim() : null;
  if (topic && !isTopic(topic)) return json({ result: 'invalid_request', message: `topic must be one of: ${TOPICS.join(', ')}` }, 400);
  const q = typeof input.q === 'string' ? input.q.slice(0, 200) : null;
  try {
    const rows = (await listKfcKnowledge(['confirmed', 'proposed', 'unknown'])) ?? [];
    return json({ result: 'ok', ...forAgent(rows, { topic, q }) });
  } catch (error) {
    console.error('[workshop knowledge]', error);
    return serviceError();
  }
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  return answer(request, { topic: params.get('topic'), q: params.get('q') });
}

export async function POST(request: Request) {
  const body = await readBody(request);
  if (!body) return json({ result: 'invalid_request', message: 'Send a JSON object.' }, 400);
  return answer(request, body);
}
