// CORS for the kenteken embed widget (src/lib/embedCors.ts). Pure: no Next.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withEmbedCors, embedPreflight } from '../../src/lib/embedCors.ts';

const req = (origin) => new Request('https://crm.example/api/kenteken?q=AB12CD', { headers: origin ? { origin } : {} });

test('only EMBED_ORIGINS get Access-Control-Allow-Origin', () => {
  process.env.EMBED_ORIGINS = 'https://www.keyforcars.nl, https://klapsleutels.nl/';
  const ok = withEmbedCors(req('https://www.keyforcars.nl'), new Response('{}'));
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://www.keyforcars.nl');
  assert.equal(ok.headers.get('vary'), 'Origin');

  const slash = withEmbedCors(req('https://klapsleutels.nl'), new Response('{}'));
  assert.equal(slash.headers.get('access-control-allow-origin'), 'https://klapsleutels.nl');

  for (const origin of ['https://evil.example', 'https://keyforcars.nl', null]) {
    const r = withEmbedCors(req(origin), new Response('{}'));
    assert.equal(r.headers.get('access-control-allow-origin'), null, String(origin));
    assert.equal(r.headers.get('vary'), 'Origin');
  }
});

test('unset EMBED_ORIGINS allows no origin (Autosleutel24)', () => {
  delete process.env.EMBED_ORIGINS;
  const r = withEmbedCors(req('https://www.keyforcars.nl'), new Response('{}'));
  assert.equal(r.headers.get('access-control-allow-origin'), null);
});

test('preflight: 204 for an allowed origin, 403 otherwise', () => {
  process.env.EMBED_ORIGINS = 'https://www.keyforcars.nl';
  const ok = embedPreflight(req('https://www.keyforcars.nl'), 'POST');
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
  assert.equal(ok.headers.get('access-control-allow-headers'), 'Content-Type');
  assert.equal(embedPreflight(req('https://evil.example'), 'POST').status, 403);
});
