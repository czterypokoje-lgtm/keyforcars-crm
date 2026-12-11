import 'server-only';
import { INSTALL, type Install } from '@/config/install';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { WOO_SHOPS, wooConfigured, type WooShop } from '@/lib/kfcWoo';

/*
 * The facts behind the Sync-status card (/admin/webshop-sync) and /api/health.
 *
 * One place, two readers: the screen turns these into Dutch advice, the health
 * endpoint returns them as they are. Nothing here is a secret — timestamps,
 * counts, the install name and a Postgres error code at most — so the same
 * object may be served without a login.
 *
 * Cheap on purpose: one round of parallel queries, no exact count over a big
 * table (an uptime monitor may call it every minute).
 */

/** A successful nightly reconcile older than this is suspicious; the cron runs at 03:00. */
export const RECONCILE_WARN_MINUTES = 26 * 60;
/** Two missed nights: the webhooks are the only source left, and nobody is checking them. */
export const RECONCILE_DOWN_MINUTES = 48 * 60;
/** A shop that normally sells daily and has been silent this long: check the webhook in WooCommerce. */
export const WEBHOOK_WARN_MINUTES = 24 * 60;

export type HealthState = 'ok' | 'warn' | 'down';

export interface ShopHealth {
  shop: WooShop;
  /** WOO_<SHOP>_KEY / _SECRET present. Without them nothing is imported at all. */
  configured: boolean;
  lastWebhookAt: string | null;
  lastWebhookTopic: string | null;
  webhookAgeMinutes: number | null;
  webhooks24h: number;
  /** Newest reconcile run that finished without an error. */
  lastReconcileAt: string | null;
  reconcileAgeMinutes: number | null;
  lastReconcileOrders: number | null;
  /** The newest reconcile run's error, when the newest run failed. */
  reconcileError: string | null;
  state: HealthState;
}

export interface WebshopHealth {
  ok: boolean;
  install: Install;
  database: { ok: boolean; code: string | null };
  /** Migration 0133: 'missing' is a to-do, 'mismatch' means this deployment is on the wrong database. */
  marker: { expected: Install; found: string | null; state: 'ok' | 'missing' | 'mismatch' };
  /** False when the event inbox (0151) cannot be read. */
  eventsAvailable: boolean;
  events: { pending: number; failed: number; givenUp: number };
  shops: ShopHealth[];
  periodLockedUntil: string | null;
  at: string;
}

export const ageMinutes = (at: string | null | undefined): number | null =>
  at ? Math.max(0, Math.round((Date.now() - Date.parse(at)) / 60_000)) : null;

const older = (minutes: number | null, limit: number) => minutes === null || minutes > limit;

function shopState(shop: Omit<ShopHealth, 'state'>): HealthState {
  if (!shop.configured) return 'down';
  if (older(shop.reconcileAgeMinutes, RECONCILE_DOWN_MINUTES)) return 'down';
  if (older(shop.reconcileAgeMinutes, RECONCILE_WARN_MINUTES)) return 'warn';
  if (older(shop.webhookAgeMinutes, WEBHOOK_WARN_MINUTES)) return 'warn';
  return 'ok';
}

type Failure = { message: string; code?: string } | null;

export async function webshopHealth(): Promise<WebshopHealth> {
  const db = createSupabaseAdminClient();
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const events = () => db.from('kfc_woo_events').select('id', { count: 'exact', head: true });
  /* Every read of the event inbox that failed: one of them means 0151 is not applied. */
  const inboxTrouble: Failure[] = [];

  const [[marker, lock, pending, failed, givenUp], shops] = await Promise.all([
    Promise.all([
      // Doubles as the database probe: this function is granted to service_role (0133).
      db.rpc('crm_install_profile'),
      db.from('kfc_period_lock').select('locked_until').maybeSingle(),
      events().eq('status', 'pending'),
      events().eq('status', 'failed'),
      // Eight attempts is where kfc_woo_event_claim stops retrying: these need a person.
      events().eq('status', 'failed').gte('attempts', 8),
    ]),
    Promise.all((Object.keys(WOO_SHOPS) as WooShop[]).map(async (shop) => {
      const [last, day, runs] = await Promise.all([
        db.from('kfc_woo_events').select('received_at, topic').eq('shop', shop).order('received_at', { ascending: false }).limit(1).maybeSingle(),
        db.from('kfc_woo_events').select('id', { count: 'exact', head: true }).eq('shop', shop).gte('received_at', since),
        // The last few nights in one query: [0] is the newest run, the first without
        // an error is the newest success. All five failed reads as "never succeeded",
        // which is the alarm we want anyway.
        db.from('kfc_import_runs').select('finished_at, orders, error').eq('shop', shop).eq('kind', 'reconcile')
          .not('finished_at', 'is', null).order('id', { ascending: false }).limit(5),
      ]);
      inboxTrouble.push(last.error, day.error);
      const history = (runs.data ?? []) as { finished_at: string; orders: number | null; error: string | null }[];
      const ok = history.find((run) => !run.error);
      const facts = {
        shop,
        configured: wooConfigured(shop),
        lastWebhookAt: (last.data?.received_at as string | undefined) ?? null,
        lastWebhookTopic: (last.data?.topic as string | undefined) ?? null,
        webhookAgeMinutes: ageMinutes(last.data?.received_at as string | undefined),
        webhooks24h: day.count ?? 0,
        lastReconcileAt: ok?.finished_at ?? null,
        reconcileAgeMinutes: ageMinutes(ok?.finished_at),
        lastReconcileOrders: ok?.orders ?? null,
        reconcileError: history[0]?.error ?? null,
      };
      return { ...facts, state: shopState(facts) };
    })),
  ]);

  // A missing crm_install_profile (PGRST202) says the database is reachable but
  // migration 0133 has not run; anything else from it means it is not reachable.
  const code = (marker.error as Failure)?.code ?? null;
  const database = { ok: !marker.error || code === 'PGRST202', code };
  const found = typeof marker.data === 'string' && marker.data ? marker.data : null;
  const eventsAvailable = !pending.error && !failed.error && !givenUp.error && inboxTrouble.every((e) => !e);
  const counts = { pending: pending.count ?? 0, failed: failed.count ?? 0, givenUp: givenUp.count ?? 0 };
  const state = found === null ? 'missing' : found === INSTALL ? 'ok' : 'mismatch';
  return {
    ok: database.ok && state !== 'mismatch' && counts.givenUp === 0 && shops.every((s) => s.state !== 'down'),
    install: INSTALL,
    database,
    marker: { expected: INSTALL, found, state },
    eventsAvailable,
    events: counts,
    shops,
    periodLockedUntil: (lock.data?.locked_until as string | undefined) ?? null,
    at: new Date().toISOString(),
  };
}
