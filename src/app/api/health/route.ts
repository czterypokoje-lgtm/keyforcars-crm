import { NextResponse } from 'next/server';
import { webshopHealth } from '@/app/admin/webshop-sync/status';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Public health check: 200 with ok:true, or 503 with the same body and the
 * check that failed. No login, so an uptime monitor can watch it.
 *
 * What it answers: is the database reachable, is it the right database
 * (the crm_install marker of 0133), did the nightly reconcile run for every
 * shop, are the shops still delivering webhooks, is any webhook event stuck,
 * and how far the books are closed.
 *
 * It must stay cheap and quiet: one round of parallel queries
 * (src/app/admin/webshop-sync/status.ts), nothing in the body but timestamps,
 * ages in minutes, counts and the install name. The shop's own numbers
 * (orders imported, webhooks per day) stay on the staff screen — the detail of
 * a failure goes to the server log, never to the caller.
 */
export async function GET() {
  const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' };
  try {
    const health = await webshopHealth();
    const body = {
      ok: health.ok,
      install: health.install,
      at: health.at,
      checks: {
        database: health.database,
        install_marker: health.marker,
        events: { available: health.eventsAvailable, ...health.events },
        period_locked_until: health.periodLockedUntil,
        shops: health.shops.map((shop) => ({
          shop: shop.shop,
          configured: shop.configured,
          state: shop.state,
          last_webhook_at: shop.lastWebhookAt,
          webhook_age_minutes: shop.webhookAgeMinutes,
          last_reconcile_at: shop.lastReconcileAt,
          reconcile_age_minutes: shop.reconcileAgeMinutes,
          reconcile_failed: !!shop.reconcileError,
        })),
      },
    };
    return NextResponse.json(body, { status: health.ok ? 200 : 503, headers });
  } catch (cause) {
    console.error(`[health] ${(cause as Error).message}`);
    return NextResponse.json({ ok: false, checks: { database: { ok: false, code: null } } }, { status: 503, headers });
  }
}
