/**
 * CORS for the embed widget (public/embed/kenteken.js) on a customer's own
 * website — KeyForCars's WooCommerce shops call /api/kenteken and /api/leads
 * on crm.keyforcars.nl from their own domain.
 *
 * Only the origins in EMBED_ORIGINS (comma-separated, exact scheme + host,
 * e.g. "https://www.keyforcars.nl,https://keyforcars.nl") get the header.
 * Unset means no cross-origin access at all, which is how Autosleutel24 runs:
 * its forms live on the same domain as the API.
 */

function embedOrigins(): Set<string> {
  return new Set(
    (process.env.EMBED_ORIGINS ?? '')
      .split(',')
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
}

/** The request's Origin when it is one we embed on, else null. */
export function allowedEmbedOrigin(request: Request): string | null {
  const origin = request.headers.get('origin');
  return origin && embedOrigins().has(origin) ? origin : null;
}

/**
 * Adds the CORS header to a route's response when the caller is an allowed
 * origin. `Vary: Origin` always, because /api/kenteken is CDN-cached and one
 * origin's cached answer must not be served to another.
 */
export function withEmbedCors<T extends Response>(request: Request, response: T): T {
  response.headers.append('Vary', 'Origin');
  const origin = allowedEmbedOrigin(request);
  if (origin) response.headers.set('Access-Control-Allow-Origin', origin);
  return response;
}

/** OPTIONS preflight: 204 with the allowed method, or 403 for any other origin. */
export function embedPreflight(request: Request, methods: string): Response {
  const origin = allowedEmbedOrigin(request);
  if (!origin) return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': `${methods}, OPTIONS`,
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    },
  });
}
