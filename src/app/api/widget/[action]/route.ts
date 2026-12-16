import { IS_KEYFORCARS } from '@/config/install';
import { chatOrigin, chatPreflight, withChatCors } from '@/lib/kfcChat/cors';
import { createIpLimiter } from '@/lib/kfcChat/guards';
import { lookupPlateRdw } from '@/lib/kfcChat/rdw';
import { SITES, siteFromOrigin } from '@/lib/kfcChat/site';
import { type WidgetAction, createWidgetHandler } from '@/lib/kfcWidget/handler';
import { saveWidgetLead } from '@/lib/kfcWidget/store';
import { getClientIp, rateLimit } from '@/lib/rateLimit';
import { listPrices } from '@/lib/workshopPrices';

/*
 * POST /api/widget/{vehicle,quote,lead}: the kenteken funnel on keyforcars.nl
 * and klapsleutels.nl (public/embed/kfc-funnel.js). Public, so: only those
 * shops' pages may call it, every visitor has a limit, and every value is
 * checked in lib/kfcWidget/lead.ts. Does not need the chat's AI switch.
 */
export const dynamic = 'force-dynamic';

const HOUR = 3600;
const LIMITS: Record<WidgetAction, number> = { vehicle: 30, quote: 60, lead: 8 };
// Per server instance, and shared through Upstash when that is configured.
const local = Object.fromEntries(
  Object.entries(LIMITS).map(([action, n]) => [action, createIpLimiter(n, HOUR * 1000)]),
) as Record<WidgetAction, (ip: string) => boolean>;

const handle = createWidgetHandler({
  hostFor: (request) => {
    const origin = chatOrigin(request);
    return origin && SITES[siteFromOrigin(origin)].host;
  },
  allow: async (action, request) => {
    const ip = getClientIp(request);
    return local[action](ip) && (await rateLimit(`widget-${action}:${ip}`, LIMITS[action], HOUR)).ok;
  },
  lookupPlate: lookupPlateRdw,
  prices: async () => (await listPrices('bevestigd')) ?? [],
  save: saveWidgetLead,
});

export async function POST(request: Request, { params }: { params: Promise<{ action: string }> }) {
  if (!IS_KEYFORCARS) return new Response(null, { status: 404 });
  return withChatCors(request, await handle((await params).action, request));
}

export function OPTIONS(request: Request) {
  if (!IS_KEYFORCARS) return new Response(null, { status: 404 });
  return chatPreflight(request);
}
