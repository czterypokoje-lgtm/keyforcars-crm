import { after } from 'next/server';
import { getKfcChatProducts, warmKfcChatCatalogue } from '@/lib/kfcChat/catalog';
import { supabaseStore } from '@/lib/kfcChat/store';
import { supabaseKnowledge } from '@/lib/kfcChat/knowledge';
import { callAnthropic } from '@/lib/kfcChat/anthropic';
import { createChatHandler } from '@/lib/kfcChat/handler';
import { IP_LIMIT_PER_MINUTE, createIpLimiter, createSpendGuard, monthlyTokenLimit } from '@/lib/kfcChat/guards';
import { chatPreflight, withChatCors } from '@/lib/kfcChat/cors';
import { lookupPlateRdw } from '@/lib/kfcChat/rdw';
import { siteFromOrigin } from '@/lib/kfcChat/site';
import type { ToolDeps } from '@/lib/kfcChat/tools';

/*
 * POST /api/chat: the webshop chat agent on KeyForCars's shops (keyforcars.nl,
 * klapsleutels.nl), the same agent as on autosleutel24.nl/webshop with
 * KeyForCars's own catalogue (lib/kfcChat/catalog.ts).
 *
 * 404 unless CHAT_AGENT_ENABLED=1 and ANTHROPIC_API_KEY are both set. The
 * browser carries the conversation; every request holds the whole history and
 * is checked as hostile (lib/kfcChat/guards.ts). After each turn the
 * conversation is saved to this CRM's agent_conversations as channel
 * "webchat", so it shows under Gesprekken. The server log gets one line with
 * counts and tool names, never the customer's text.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Both shops' catalogues start loading as soon as this server instance does (they take ~15 s).
if (process.env.CHAT_AGENT_ENABLED === '1') warmKfcChatCatalogue();

// One reader for all requests of this server instance: it keeps the rows for five minutes.
const knowledge = supabaseKnowledge(process.env);

function depsFor(_ip: string, request: Request): ToolDeps {
  const site = siteFromOrigin(request.headers.get('origin'));
  return { site, products: () => getKfcChatProducts(site), knowledge, lookupPlate: lookupPlateRdw };
}

const handle = createChatHandler({
  env: () => process.env,
  ipAllowed: createIpLimiter(IP_LIMIT_PER_MINUTE, 60_000),
  spend: createSpendGuard(monthlyTokenLimit(process.env)),
  callModel: callAnthropic,
  depsFor,
  log: (line) => console.info('kfc-chat', JSON.stringify(line)),
  store: supabaseStore(process.env),
  defer: (work) => after(work),
});

export async function POST(request: Request) {
  return withChatCors(request, await handle(request));
}

export function OPTIONS(request: Request) {
  return chatPreflight(request);
}
