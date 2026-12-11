import { createHash } from 'node:crypto';

/*
 * "Klantcontext": the webshop orders behind the person in a conversation.
 *
 * Pure — no database, no Next — so tests/unit can import it and the reply
 * template can be proved without a shop. The reads live in
 * /api/admin/inbox/customer.
 *
 * Three ways to recognise a customer, none of them a guess:
 *   e-mail        SHA-256 of the sender's address against
 *                 kfc_shop_orders.customer_email_hash (the plain address is
 *                 never sent to the browser or written to a log), and the
 *                 'e:<address>' key of kfc_shop_customers (migration 0151).
 *   phone         the 'p:<digits>' key of the same table, built here with the
 *                 exact rule of kfc_shop_customer_key() in 0151 — a second,
 *                 slightly different rule would match the wrong buyer.
 *   order number  a number the customer typed in the message, looked up as
 *                 kfc_shop_orders.number. The extraction is deliberately
 *                 permissive and the database is the filter: a postcode or a
 *                 house number simply matches nothing.
 */

export type MatchKind = 'e-mail' | 'telefoon' | 'bestelnummer';

export interface CustomerOrderLine { name: string; quantity: number }

export interface CustomerOrder {
  id: string;
  shop: string;
  number: string;
  /** The shop's own status (WooCommerce), as imported. */
  status: string;
  /** The CRM's own handling state. */
  fulfilment: string;
  /** Both of the above in Dutch, built on the server so the screen needs no table of its own. */
  statusText: string;
  createdAt: string;
  shippedAt: string | null;
  lines: CustomerOrderLine[];
  carrier: string | null;
  tracking: string | null;
  trackUrl: string | null;
  /** Money refunded with nothing (or not everything) received back. */
  openReturn: { refundedCents: number; received: boolean } | null;
  matchedBy: MatchKind[];
  /** The Dutch "antwoord met orderstatus" text, built on the server. */
  reply: string;
}

export interface CustomerContext {
  orders: CustomerOrder[];
  /**
   * A CRM invoice on this e-mail address, if the office ever made one. Not per
   * order: nothing links sales_invoices to a webshop order, and the shop's own
   * invoice lives in WooCommerce — so this says "a bill on this address",
   * which is all the data supports.
   */
  invoice: { id: string; number: string } | null;
  /** What was searched on, so the screen can say so when nothing matched. */
  checked: { email: boolean; phone: boolean; numbers: string[] };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The address as kfcWoo.upsertOrder hashed it: trimmed, lower case, SHA-256 hex. */
export function emailHash(email: string | null | undefined): string | null {
  const clean = (email ?? '').trim().toLowerCase();
  return EMAIL.test(clean) ? createHash('sha256').update(clean).digest('hex') : null;
}

/** kfc_shop_customers.match_key for an address: 'e:<lower-case address>'. */
export function emailMatchKey(email: string | null | undefined): string | null {
  const clean = (email ?? '').trim().toLowerCase();
  return EMAIL.test(clean) ? `e:${clean}` : null;
}

/** The calling codes of kfc_shop_customer_key(); anything else is read as Dutch. */
const CALLING_CODE: Record<string, string> = { BE: '32', DE: '49', FR: '33', GB: '44', LU: '352' };

/**
 * kfc_shop_customers.match_key for a phone number: 'p:<digits with country
 * code>'. Mirrors kfc_shop_customer_key() in migration 0151 step by step —
 * "00" is the international prefix, a leading zero is the trunk zero of the
 * billing country, and "+31 (0)6" keeps both.
 */
export function phoneMatchKey(raw: string | null | undefined, country: string | null | undefined = 'NL'): string | null {
  let digits = (raw ?? '').replace(/\D/g, '');
  const cc = CALLING_CODE[(country ?? '').trim().toUpperCase()] ?? '31';
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = cc + digits.slice(1);
  if (digits.startsWith(`${cc}0`)) digits = cc + digits.slice(cc.length + 1);
  return digits.length >= 8 && digits.length <= 15 ? `p:${digits}` : null;
}

/** "bestelnummer 12345", "order #12345", "mijn bestelling 12345". */
const FLAGGED = /(?:#|\b(?:bestel\w*|order\w*|ordernr|nr)\b[\s.:#]{0,4})(\d{3,8})\b/gi;
const BARE = /\b(\d{4,8})\b/g;
const YEAR = /^(?:19|20)\d{2}$/;

/**
 * Order numbers a customer may have typed, the explicitly flagged ones first.
 * A bare year is dropped (people write "mijn Golf uit 2015"); everything else
 * is handed to the database, which only answers for numbers that exist.
 */
export function orderNumbersIn(text: string | null | undefined, max = 6): string[] {
  const body = (text ?? '').slice(0, 4000);
  const flagged: string[] = [];
  for (const match of body.matchAll(FLAGGED)) flagged.push(match[1]);
  const bare: string[] = [];
  for (const match of body.matchAll(BARE)) if (!YEAR.test(match[1])) bare.push(match[1]);
  return [...new Set([...flagged, ...bare])].slice(0, max);
}

/** The shop's status in the office's own words. */
export const STATUS_LABEL: Record<string, string> = {
  pending: 'wacht op betaling',
  processing: 'in behandeling',
  'on-hold': 'in de wacht',
  completed: 'afgerond',
  cancelled: 'geannuleerd',
  refunded: 'terugbetaald',
  failed: 'mislukt',
  trash: 'verwijderd',
};

/** What the warehouse has done with it. */
export const FULFILMENT_LABEL: Record<string, string> = {
  open: 'nog niet verzonden',
  picked: 'klaargezet',
  shipped: 'verzonden',
  cancelled: 'geannuleerd',
  external: 'buiten het CRM afgehandeld',
};

export const statusLabel = (order: Pick<CustomerOrder, 'status' | 'fulfilment'>) =>
  `${STATUS_LABEL[order.status] ?? order.status} · ${FULFILMENT_LABEL[order.fulfilment] ?? order.fulfilment}`;

const firstName = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0] ?? '';

const dutchDate = (iso: string) =>
  new Date(iso).toLocaleDateString('nl-NL', { timeZone: 'Europe/Amsterdam', day: 'numeric', month: 'long', year: 'numeric' });

/**
 * The reply the office inserts into the composer: status plus the parcel, in
 * the wording of the other templates (src/app/admin/gesprekken/_components).
 * No price and no promise about a date — only what the order actually says.
 */
export function orderStatusReply(
  order: Pick<CustomerOrder, 'number' | 'shop' | 'status' | 'fulfilment' | 'createdAt' | 'carrier' | 'tracking' | 'trackUrl'>,
  options: { name?: string | null; brand: string }
): string {
  const first = firstName(options.name);
  const shipped = order.fulfilment === 'shipped';
  const parcel = shipped
    ? [
        `Het pakket is verzonden${order.carrier ? ` met ${order.carrier}` : ''}${order.tracking ? ` onder trackingcode ${order.tracking}` : ''}.`,
        order.trackUrl ? `U kunt de zending volgen via ${order.trackUrl}` : null,
      ].filter(Boolean).join(' ')
    : order.fulfilment === 'cancelled'
      ? 'Deze bestelling is geannuleerd. Laat gerust weten als u hierover een vraag heeft.'
      : 'Zodra het pakket verzonden is, sturen wij u de trackingcode.';
  return [
    `Goedendag${first ? ` ${first}` : ''},`,
    '',
    `Bedankt voor uw bericht. Uw bestelling ${order.number} van ${dutchDate(order.createdAt)} (${order.shop}) staat op: ${statusLabel(order)}.`,
    parcel,
    '',
    'Met vriendelijke groet,',
    options.brand,
  ].join('\n');
}
