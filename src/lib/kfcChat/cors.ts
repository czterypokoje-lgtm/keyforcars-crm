import { SITES } from './site';

/*
 * CORS for the chat widget (public/embed/kfc-chat.js) on KeyForCars's own
 * WooCommerce shops: the page lives on keyforcars.nl or klapsleutels.nl, the
 * API on the CRM's domain. Only those shops get the header. KFC_CHAT_ORIGINS
 * (comma-separated, exact scheme + host) adds more, e.g. a staging copy.
 */

function allowed(): Set<string> {
  const fromShops = Object.values(SITES).flatMap((s) => [`https://${s.host}`, `https://www.${s.host}`]);
  const extra = (process.env.KFC_CHAT_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return new Set([...fromShops, ...extra]);
}

export function chatOrigin(request: Request): string | null {
  const origin = request.headers.get('origin');
  return origin && allowed().has(origin) ? origin : null;
}

/** Adds the CORS header for an allowed shop. Never cached: every answer is per conversation. */
export function withChatCors(request: Request, response: Response): Response {
  const headers = new Headers(response.headers);
  headers.append('Vary', 'Origin');
  const origin = chatOrigin(request);
  if (origin) headers.set('Access-Control-Allow-Origin', origin);
  return new Response(response.body, { status: response.status, headers });
}

export function chatPreflight(request: Request): Response {
  const origin = chatOrigin(request);
  if (!origin) return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    },
  });
}
