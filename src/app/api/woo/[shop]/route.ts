import { after } from 'next/server';
import { IS_KEYFORCARS } from '@/config/install';
import { isWooShop, verifyWebhook } from '@/lib/kfcWoo';
import { drainEvents, handleDirect, processEvent, storeEvent } from '@/lib/kfcWooEvents';
import { runStockPush } from '@/lib/kfcWooStock';
import { isWooPing } from '@/lib/kfcWooTopics';

export const runtime = 'nodejs';

/**
 * WooCommerce webhooks, one URL per shop: /api/woo/keyforcars.nl. Every topic
 * of a shop goes to this URL; X-WC-Webhook-Topic says which one it is
 * (src/lib/kfcWooTopics.ts). Orders and registered customers are handled, any
 * other topic is stored and ignored.
 *
 * The unsigned save-time ping is answered first (isWooPing). Then the
 * signature (HMAC-SHA256 of the raw body, base64). Then the delivery is
 * stored in kfc_woo_events (migration 0149) before the 200 goes out, and
 * handled in after(). WooCommerce sends an event once and disables a webhook
 * after 5 failures in a row, so nothing here surfaces as a non-2xx: a stored
 * event that fails is retried from the inbox, and when the inbox itself cannot
 * be reached the delivery is handled directly, as before 0149. The nightly
 * reconcile stays the last net for orders.
 */
export async function POST(request: Request, { params }: { params: Promise<{ shop: string }> }) {
  if (!IS_KEYFORCARS) return new Response(null, { status: 404 });
  const { shop } = await params;
  if (!isWooShop(shop)) return new Response(null, { status: 404 });
  const raw = await request.text();
  // Saving a webhook in WooCommerce sends one UNSIGNED test ping, body exactly
  // `webhook_id=<number>`. Answer it before the signature check, or the shop
  // shows "levering URL geeft reactie code: 401". Nothing is stored or done for
  // it. Every other unsigned body still gets 401.
  if (isWooPing(raw)) return Response.json({ ok: true, ping: true });
  if (!verifyWebhook(shop, raw, request.headers.get('x-wc-webhook-signature'))) return new Response('bad signature', { status: 401 });
  if (!raw) return Response.json({ ok: true });
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return Response.json({ ok: false }, { status: 200 }); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return Response.json({ ok: true });

  const topic = request.headers.get('x-wc-webhook-topic');
  const stored = await storeEvent({
    shop, topic, raw, payload,
    webhookId: request.headers.get('x-wc-webhook-id'),
    deliveryId: request.headers.get('x-wc-webhook-delivery-id'),
  });

  after(async () => {
    let orders = 0;
    // The same body again: it is already in the inbox, handled or waiting for its retry.
    if (stored?.fresh) orders += (await processEvent({ id: stored.id, shop, topic: topic ?? '', payload })).orders;
    else if (!stored) orders += (await handleDirect(shop, topic, payload)).orders;
    orders += (await drainEvents({ budgetMs: 4_000 })).orders;
    // A new or changed order moves reservations, so other shops' numbers change: push
    // right away (a no-op while every WOO_<SHOP>_STOCK_PUSH is off). The cron catches misses.
    if (orders) await runStockPush({ budgetMs: 8_000, limit: 50 }).catch(() => undefined);
  });
  return Response.json({ ok: true, duplicate: stored ? !stored.fresh : undefined });
}
