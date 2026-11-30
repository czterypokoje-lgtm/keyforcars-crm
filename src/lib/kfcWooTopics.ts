/*
 * What to do with one WooCommerce webhook delivery, decided from its topic
 * (the X-WC-Webhook-Topic header) and the shape of its body. Pure: no
 * database, no Next, so tests/unit can import it.
 *
 * A shop sends one webhook per topic, all to the same URL. Without this check
 * a customer or product body would be stored as an order.
 */

export type WooAction =
  | 'order.upsert'    // order.created, order.updated: the full order
  | 'order.restore'   // order.restored: the full order, taken out of the bin
  | 'order.delete'    // order.deleted: only { id }
  | 'customer.upsert' // customer.created, customer.updated: a registered account
  | 'customer.delete' // customer.deleted: only { id }
  | 'form.submit'     // form.submitted: a site form, stored by /api/woo/<shop>/form as { fields, map }
  | 'ignore';         // products, coupons, custom actions, anything malformed

/** Not a WooCommerce topic: the CRM's own name for a site form submission in the same inbox. */
export const FORM_TOPIC = 'form.submitted';

type Body = Record<string, unknown>;
const isBody = (value: unknown): value is Body => !!value && typeof value === 'object' && !Array.isArray(value);
const positiveId = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0;

/**
 * The test ping WooCommerce sends once when a webhook is saved: a plain form
 * body `webhook_id=<number>` with no signature. Only that exact shape counts.
 */
export function isWooPing(raw: string): boolean {
  return /^webhook_id=\d+$/.test(raw);
}

/** The resource id of a delivery, or null. */
export function wooResourceId(payload: unknown): number | null {
  return isBody(payload) && positiveId(payload.id) ? payload.id : null;
}

/** A full order as the REST API sends it (not a customer, product or bare id). */
export function isWooOrderBody(payload: unknown): boolean {
  return isBody(payload) && positiveId(payload.id) && typeof payload.status === 'string'
    && typeof payload.date_modified_gmt === 'string' && Array.isArray(payload.line_items);
}

export function wooAction(topic: string | null | undefined, payload: unknown): WooAction {
  const name = (topic ?? '').trim().toLowerCase();
  const id = wooResourceId(payload);
  switch (name) {
    case 'order.created':
    case 'order.updated':
      return isWooOrderBody(payload) ? 'order.upsert' : 'ignore';
    case 'order.restored':
      return isWooOrderBody(payload) ? 'order.restore' : 'ignore';
    case 'order.deleted':
      return id ? 'order.delete' : 'ignore';
    case 'customer.created':
    case 'customer.updated':
      return id ? 'customer.upsert' : 'ignore';
    case 'customer.deleted':
      return id ? 'customer.delete' : 'ignore';
    case FORM_TOPIC:
      return isBody(payload) && isBody(payload.fields) ? 'form.submit' : 'ignore';
    case '':
      // No topic header (a proxy stripped it, or an old delivery replayed): only a body that is clearly an order is taken.
      return isWooOrderBody(payload) ? 'order.upsert' : 'ignore';
    default:
      return 'ignore';
  }
}
