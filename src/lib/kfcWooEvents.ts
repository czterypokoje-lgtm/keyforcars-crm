import 'server-only';
import { createHash } from 'node:crypto';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { WOO_SHOPS, isWooShop, markOrderDeleted, upsertOrder, type WooOrder, type WooShop } from '@/lib/kfcWoo';
import { saveFormLead } from '@/lib/kfcShopForms';
import { wooAction, wooResourceId } from '@/lib/kfcWooTopics';

/*
 * The WooCommerce event inbox (migration 0149).
 *
 * A delivery is stored first and handled second. WooCommerce sends each event
 * once and does not retry, so an event that is only in memory is lost the
 * moment a write fails. Stored events are retried with a back-off by
 * drainEvents(), which runs after every webhook, in the stock cron and in the
 * nightly reconcile.
 *
 * Handling is safe to repeat and safe out of order: an order only overwrites
 * an older copy (kfcWoo.upsertOrder), a customer only follows a newer sighting
 * (kfc_upsert_shop_customer).
 */

export interface WooDelivery {
  shop: WooShop;
  /** X-WC-Webhook-Topic, e.g. order.updated. */
  topic: string | null;
  webhookId: string | null;
  deliveryId: string | null;
  raw: string;
  payload: unknown;
}

export interface WooOutcome {
  status: 'done' | 'ignored' | 'failed';
  result: string;
  /** Orders written; the caller pushes stock when this is not 0. */
  orders: number;
}

interface StoredEvent { id: number; shop: string; topic: string; payload: unknown }

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * Keep one delivery. `fresh` is false when the same body was stored before.
 * Null when the inbox cannot be reached (a database hiccup, or 0149 is not
 * applied yet): the caller then handles the delivery directly, as before 0149.
 */
export async function storeEvent(delivery: WooDelivery): Promise<{ id: number; fresh: boolean } | null> {
  try {
    const { data, error } = await createSupabaseAdminClient().rpc('kfc_woo_event_receive', {
      p_shop: delivery.shop,
      p_topic: (delivery.topic ?? '').trim().toLowerCase().slice(0, 80),
      p_resource_id: wooResourceId(delivery.payload),
      p_webhook_id: delivery.webhookId?.slice(0, 40) ?? null,
      p_delivery_id: delivery.deliveryId?.slice(0, 80) ?? null,
      p_body_hash: createHash('sha256').update(delivery.raw).digest('hex'),
      p_payload: delivery.payload,
    });
    if (error) {
      console.warn(`[kfc-woo] event not stored (${delivery.shop} ${delivery.topic ?? 'no topic'}): ${error.message}`);
      return null;
    }
    const row = (Array.isArray(data) ? data[0] : data) as { event_id: number | string | null; fresh: boolean } | null;
    return row?.event_id ? { id: Number(row.event_id), fresh: !!row.fresh } : null;
  } catch (cause) {
    console.warn(`[kfc-woo] event not stored (${delivery.shop} ${delivery.topic ?? 'no topic'}): ${message(cause)}`);
    return null;
  }
}

/** Do what one delivery asks. Throws when a write fails, so the caller can retry later. */
async function handle(shop: WooShop, topic: string | null, payload: unknown): Promise<WooOutcome> {
  const action = wooAction(topic, payload);
  const id = wooResourceId(payload);
  const db = createSupabaseAdminClient();
  switch (action) {
    case 'order.upsert':
    case 'order.restore': {
      const result = await upsertOrder(shop, payload as WooOrder, { force: action === 'order.restore' });
      return { status: 'done', result: `order ${id} ${result}`, orders: 1 };
    }
    case 'order.delete': {
      const result = await markOrderDeleted(shop, id!);
      if (result === 'unknown') return { status: 'ignored', result: `order ${id} deleted in the shop, not known here`, orders: 0 };
      return { status: 'done', result: result === 'closed' ? `order ${id} closed (deleted in the shop)` : `order ${id} deleted in the shop, already shipped: kept`, orders: result === 'closed' ? 1 : 0 };
    }
    case 'customer.upsert': {
      const { data, error } = await db.rpc('kfc_upsert_woo_customer', { p_shop: shop, p_customer: payload });
      if (error) throw new Error(`Customer ${shop}#${id}: ${error.message}`);
      return data
        ? { status: 'done', result: `customer ${id} saved`, orders: 0 }
        : { status: 'ignored', result: `customer ${id} has no e-mail address or phone number`, orders: 0 };
    }
    case 'customer.delete': {
      // The shop account is gone; the buyer and their orders stay (bookkeeping).
      const { error } = await db.from('kfc_shop_customer_accounts').delete().eq('shop', shop).eq('woo_customer_id', id!);
      if (error) throw new Error(`Customer ${shop}#${id}: ${error.message}`);
      return { status: 'done', result: `shop account ${id} unlinked`, orders: 0 };
    }
    case 'form.submit':
      // A site form, stored by /api/woo/<shop>/form: a lead plus a thread in Gesprekken.
      return { ...(await saveFormLead(shop, payload)), orders: 0 };
    default:
      return { status: 'ignored', result: `topic ${(topic ?? '').trim() || '(none)'} is not handled`, orders: 0 };
  }
}

/** One line in "Laatste imports" per order delivery, as the webhook route always wrote. */
async function logRun(shop: string, orders: number, error: string | null): Promise<void> {
  try {
    await createSupabaseAdminClient().from('kfc_import_runs').insert({ shop, kind: 'webhook', finished_at: new Date().toISOString(), orders, error });
  } catch { /* the log must not undo the import */ }
}

const isOrderTopic = (topic: string | null, payload: unknown) => wooAction(topic, payload).startsWith('order.');

/** Handle a delivery that could not be stored: once, with no retry (the nightly reconcile is the net). */
export async function handleDirect(shop: WooShop, topic: string | null, payload: unknown): Promise<WooOutcome> {
  try {
    const outcome = await handle(shop, topic, payload);
    if (outcome.orders) await logRun(shop, outcome.orders, null);
    return outcome;
  } catch (cause) {
    if (isOrderTopic(topic, payload)) await logRun(shop, 0, message(cause));
    return { status: 'failed', result: message(cause), orders: 0 };
  }
}

/** Handle a stored event and write the result on its row. Never throws. */
export async function processEvent(event: StoredEvent): Promise<WooOutcome> {
  const db = createSupabaseAdminClient();
  const settle = async (outcome: WooOutcome) => {
    try {
      await db.rpc('kfc_woo_event_settle', {
        p_id: event.id, p_status: outcome.status,
        p_result: outcome.status === 'failed' ? null : outcome.result,
        p_error: outcome.status === 'failed' ? outcome.result : null,
      });
    } catch { /* stays claimed for two minutes, then the worker takes it again */ }
    return outcome;
  };
  if (!isWooShop(event.shop)) return settle({ status: 'ignored', result: `unknown shop ${event.shop}`, orders: 0 });
  try {
    const outcome = await handle(event.shop, event.topic, event.payload);
    if (outcome.orders) await logRun(event.shop, outcome.orders, null);
    return await settle(outcome);
  } catch (cause) {
    if (isOrderTopic(event.topic, event.payload)) await logRun(event.shop, 0, message(cause));
    return settle({ status: 'failed', result: message(cause), orders: 0 });
  }
}

/**
 * The retry worker: events that failed (after their back-off) and events whose
 * receiver died before finishing. Small batches, so a short budget never
 * leaves many claimed rows behind.
 */
export async function drainEvents({ budgetMs = 4_000, batch = 5 }: { budgetMs?: number; batch?: number } = {}): Promise<{ handled: number; failed: number; orders: number }> {
  const db = createSupabaseAdminClient();
  const started = Date.now();
  const totals = { handled: 0, failed: 0, orders: 0 };
  try {
    while (Date.now() - started < budgetMs) {
      const { data, error } = await db.rpc('kfc_woo_event_claim', { p_limit: batch });
      const events = (error ? [] : (data ?? [])) as StoredEvent[];
      if (!events.length) break;
      for (const event of [...events].sort((a, b) => Number(a.id) - Number(b.id))) {
        const outcome = await processEvent({ ...event, id: Number(event.id) });
        if (outcome.status === 'failed') totals.failed += 1; else totals.handled += 1;
        totals.orders += outcome.orders;
      }
    }
  } catch { /* the next run continues */ }
  return totals;
}

/**
 * Nightly housekeeping: retry what is due, give every order that still has no
 * buyer one (orders imported before 0149, or whose link failed), and drop
 * handled events older than 30 days (their payload is personal data).
 */
export async function nightlyEventsAndCustomers({ budgetMs = 60_000 }: { budgetMs?: number } = {}) {
  const db = createSupabaseAdminClient();
  const started = Date.now();
  const events = await drainEvents({ budgetMs: Math.min(20_000, budgetMs / 3), batch: 20 });
  let linked = 0; let purged = 0; let error: string | null = null;
  try {
    while (Date.now() - started < budgetMs) {
      const { data, error: failure } = await db.rpc('kfc_backfill_shop_customers', { p_limit: 500 });
      if (failure) throw new Error(failure.message);
      const count = Number(data ?? 0);
      linked += count;
      if (count < 500) break;
    }
    const { data, error: failure } = await db.rpc('kfc_woo_events_purge', { p_days: 30 });
    if (failure) throw new Error(failure.message);
    purged = Number(data ?? 0);
  } catch (cause) {
    error = message(cause);
  }
  return { events, customersLinked: linked, eventsPurged: purged, error };
}

export interface EventStatus {
  /** False when the inbox tables cannot be read (0149 not applied). */
  available: boolean;
  shops: { shop: WooShop; lastAt: string | null; lastTopic: string | null; last24h: number }[];
  waiting: number;
  failed: { id: number; shop: string; topic: string; resource_id: number | null; attempts: number; received_at: string; next_attempt_at: string; error: string | null }[];
  customers: number;
  ordersWithoutCustomer: number;
}

/** For the status screen (/admin/webshop-sync). */
export async function eventStatus(): Promise<EventStatus> {
  const db = createSupabaseAdminClient();
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  let available = true;
  const shops = await Promise.all((Object.keys(WOO_SHOPS) as WooShop[]).map(async (shop) => {
    const [last, day] = await Promise.all([
      db.from('kfc_woo_events').select('received_at, topic').eq('shop', shop).order('received_at', { ascending: false }).limit(1).maybeSingle(),
      db.from('kfc_woo_events').select('id', { count: 'exact', head: true }).eq('shop', shop).gte('received_at', since),
    ]);
    if (last.error || day.error) available = false;
    return { shop, lastAt: (last.data?.received_at as string | undefined) ?? null, lastTopic: (last.data?.topic as string | undefined) ?? null, last24h: day.count ?? 0 };
  }));
  const [waiting, failed, customers, unlinked] = await Promise.all([
    db.from('kfc_woo_events').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
    db.from('kfc_woo_events').select('id, shop, topic, resource_id, attempts, received_at, next_attempt_at, error').eq('status', 'failed').order('id', { ascending: false }).limit(20),
    db.from('kfc_shop_customers').select('id', { count: 'exact', head: true }),
    db.from('kfc_shop_orders').select('id', { count: 'exact', head: true }).is('shop_customer_id', null),
  ]);
  if (waiting.error || failed.error || customers.error || unlinked.error) available = false;
  return {
    available, shops,
    waiting: waiting.count ?? 0,
    failed: (failed.data ?? []) as EventStatus['failed'],
    customers: customers.count ?? 0,
    ordersWithoutCustomer: unlinked.count ?? 0,
  };
}
