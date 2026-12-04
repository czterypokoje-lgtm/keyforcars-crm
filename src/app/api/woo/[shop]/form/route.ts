import { timingSafeEqual } from 'node:crypto';
import { after } from 'next/server';
import { IS_KEYFORCARS } from '@/config/install';
import { readFormMap } from '@/lib/kfcFormFields';
import { isWooShop, wooCredentials } from '@/lib/kfcWoo';
import { drainEvents, handleDirect, processEvent, storeEvent } from '@/lib/kfcWooEvents';
import { FORM_TOPIC } from '@/lib/kfcWooTopics';

export const runtime = 'nodejs';

const MAX_BYTES = 100_000;

/**
 * Site forms of a webshop, one URL per shop: /api/woo/keyforcars.nl/form.
 *
 * The shop's WordPress posts every Contact Form 7 submission here, server to
 * server (plugin "CF7 to Webhook"), with the shop's form secret in a header:
 *   X-Form-Secret: <WOO_<SHOP>_FORM_SECRET>      (or Authorization: Bearer ...)
 * Which field is the name, the subject and so on may be given on the URL
 * (?name=text-572&subject=text-573); without it the fields are recognised by
 * their names and values (src/lib/kfcFormFields.ts).
 *
 * Like an order webhook, the submission is stored in kfc_woo_events first
 * (topic form.submitted) and becomes a lead and a thread in Gesprekken
 * afterwards, with retries. Once the secret is right the answer is always 200:
 * the visitor's form must not show an error because the CRM had a bad moment.
 * The shop's own form mail keeps going out; this does not replace it.
 */
export async function POST(request: Request, { params }: { params: Promise<{ shop: string }> }) {
  if (!IS_KEYFORCARS) return new Response(null, { status: 404 });
  const { shop } = await params;
  if (!isWooShop(shop)) return new Response(null, { status: 404 });

  const secret = wooCredentials(shop).form;
  if (!secret) return Response.json({ ok: false, error: 'forms are not switched on for this shop' }, { status: 503 });
  if (!secretMatches(secret, request)) return new Response('bad secret', { status: 401 });

  const raw = await request.text();
  if (raw.length > MAX_BYTES) return Response.json({ ok: false, error: 'too large' }, { status: 413 });
  const fields = parseFields(raw, request.headers.get('content-type') ?? '');
  if (!fields) return Response.json({ ok: false });

  const payload = { fields, map: readFormMap(new URL(request.url).searchParams) };
  const stored = await storeEvent({ shop, topic: FORM_TOPIC, raw, payload, webhookId: null, deliveryId: null });

  after(async () => {
    // The same submission again (a resend): it is already in the inbox, handled or waiting for its retry.
    if (stored?.fresh) await processEvent({ id: stored.id, shop, topic: FORM_TOPIC, payload });
    else if (!stored) await handleDirect(shop, FORM_TOPIC, payload);
    await drainEvents({ budgetMs: 4_000 });
  });
  return Response.json({ ok: true, duplicate: stored ? !stored.fresh : undefined });
}

function secretMatches(expected: string, request: Request): boolean {
  const given = (request.headers.get('x-form-secret') ?? request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '').trim();
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** JSON (what the plugin sends) or a classic form body. Null when it is neither. */
function parseFields(raw: string, contentType: string): Record<string, unknown> | null {
  if (!raw.trim()) return null;
  if (/json/i.test(contentType) || raw.trimStart().startsWith('{')) {
    try {
      const value: unknown = JSON.parse(raw);
      return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  const fields: Record<string, unknown> = {};
  for (const [key, value] of new URLSearchParams(raw)) {
    fields[key] = key in fields ? [fields[key], value].flat() : value;
  }
  return Object.keys(fields).length ? fields : null;
}
