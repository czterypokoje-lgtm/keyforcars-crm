import type { ShopOrder } from './kfcOrders.ts';

/*
 * One webshop order → one concept verkoopfactuur (migration 0161).
 *
 * Pure: no database, no Next, so tests/unit can prove the money without a
 * shop. The reads and the insert live in /api/admin/invoices/from-order.
 *
 * Two rules decide everything here:
 *
 *   1. The webshop stores money incl. btw per line (unit_incl_cents) and no
 *      per-line rate. The rate is therefore derived once for the whole order
 *      from its own totals (tax = incl − excl) and snapped to a Dutch rate;
 *      21% when the order says nothing useful.
 *   2. The invoice total incl. btw must equal what the customer actually paid,
 *      to the cent. Rounding per unit, a coupon, or a Woo fee line (fee_lines
 *      are not imported) can leave a gap, so the gap becomes a line: Korting or
 *      Overige kosten at the order's own rate when it is real money, and an
 *      Afronding line without btw for the cent that would not divide.
 *
 * ponytail: one rate for the whole order and a 0% line for the leftover cent. A mixed-rate
 * order (9% boeken naast 21% sleutels) splits its btw a few cents wrong on the
 * concept; the office edits the concept before sending. Per-line rates need the
 * shop to import tax per line (Woo line_items[].taxes) first.
 */

/** The rates the shops actually charge; anything near one of these is one of these. */
const VAT_RATES = [21, 9, 0];

const round2 = (euro: number) => Math.round(euro * 100) / 100;
const cents = (euro: number) => Math.round(euro * 100);

/** NL · BE · DE · FR · LU cover the shops' shipping zones; anything else keeps its ISO code. */
const COUNTRY: Record<string, string> = { NL: 'Nederland', BE: 'België', DE: 'Duitsland', FR: 'Frankrijk', LU: 'Luxemburg' };

export interface InvoiceLineDraft {
  description: string;
  quantity: number;
  unit_price: number;
  discount: number;
  vat_rate: number;
}

export interface InvoiceDraft {
  client_name: string;
  client_street: string | null;
  client_postcode: string | null;
  client_city: string | null;
  client_country: string;
  /** Only ever the plain ship_email the import stored; customer_email_hash is never reversed. */
  client_email: string | null;
  client_phone: string | null;
  notes: string;
  lines: InvoiceLineDraft[];
  subtotal: number;
  vat_total: number;
  total: number;
}

type OrderForInvoice = Pick<ShopOrder,
  'shop' | 'number' | 'status' | 'fulfilment' | 'lines' | 'total_incl_cents' | 'total_excl_cents' | 'shipping_incl_cents'> &
  Partial<Pick<ShopOrder, 'country' | 'ship_name' | 'ship_company' | 'ship_street' | 'ship_postcode' | 'ship_city' | 'ship_phone' | 'ship_email'>>;

/** The order's own btw rate, snapped to a Dutch rate. 21% when the totals say nothing. */
export function orderVatRate(order: Pick<OrderForInvoice, 'total_incl_cents' | 'total_excl_cents'>): number {
  const excl = order.total_excl_cents;
  if (excl <= 0) return 21;
  const rate = ((order.total_incl_cents - excl) / excl) * 100;
  return VAT_RATES.find((candidate) => Math.abs(rate - candidate) <= 0.75) ?? 21;
}

/** Why this order cannot be invoiced, in Dutch — or null when it can. */
export function orderInvoiceRefusal(order: Pick<OrderForInvoice, 'status' | 'fulfilment' | 'lines'>): string | null {
  if (['cancelled', 'trash'].includes(order.status) || order.fulfilment === 'cancelled') {
    return 'Deze bestelling is geannuleerd; daar hoort geen factuur bij.';
  }
  if (!order.lines.some((line) => line.quantity > 0)) return 'Deze bestelling heeft geen regels om te factureren.';
  return null;
}

/**
 * The concept invoice for an order. Call orderInvoiceRefusal() first; this
 * assumes the order may be invoiced.
 */
export function shopOrderInvoice(order: OrderForInvoice): InvoiceDraft {
  const rate = orderVatRate(order);
  const factor = 1 + rate / 100;
  const excl = (inclCents: number) => round2(inclCents / 100 / factor);

  const lines: InvoiceLineDraft[] = order.lines
    .filter((line) => line.quantity > 0)
    .map((line) => ({
      description: [line.name, line.sku ? `(${line.sku})` : null].filter(Boolean).join(' ').slice(0, 300),
      quantity: line.quantity,
      unit_price: excl(line.unit_incl_cents ?? 0),
      discount: 0,
      vat_rate: rate,
    }));
  if (order.shipping_incl_cents > 0) {
    lines.push({ description: 'Verzendkosten', quantity: 1, unit_price: excl(order.shipping_incl_cents), discount: 0, vat_rate: rate });
  }

  let totals = sum(lines);
  let gap = order.total_incl_cents - cents(totals.total);
  /* More than a few cents is money, not rounding: a coupon, or a Woo fee line. It carries
     the order's btw rate, or the invoice would overstate the btw the customer may deduct. */
  if (Math.abs(gap) > 5) {
    lines.push({
      description: gap < 0 ? 'Korting' : 'Overige kosten',
      quantity: 1, unit_price: round2(gap / 100 / factor), discount: 0, vat_rate: rate,
    });
    totals = sum(lines);
    gap = order.total_incl_cents - cents(totals.total);
  }
  /* What is left is the cent that would not divide. No btw of its own: at this size a rate
     changes nothing the Belastingdienst can see, and the paid total has to match exactly. */
  if (gap !== 0) {
    lines.push({ description: 'Afronding', quantity: 1, unit_price: round2(gap / 100), discount: 0, vat_rate: 0 });
    totals = sum(lines);
  }

  const name = order.ship_company?.trim() || order.ship_name?.trim() || 'Webshopklant';
  const attn = order.ship_company?.trim() && order.ship_name?.trim() ? `\nT.a.v. ${order.ship_name!.trim()}` : '';
  return {
    client_name: name.slice(0, 200),
    client_street: order.ship_street?.trim() || null,
    client_postcode: order.ship_postcode?.trim() || null,
    client_city: order.ship_city?.trim() || null,
    client_country: COUNTRY[(order.country ?? 'NL').trim().toUpperCase()] ?? (order.country ?? 'Nederland'),
    client_email: order.ship_email?.trim().toLowerCase() || null,
    client_phone: order.ship_phone?.trim() || null,
    notes: `Webshopbestelling ${order.shop} #${order.number}${attn}`,
    lines,
    ...totals,
  };
}

/** Totals exactly as /api/admin/invoices computes them: per line, summed, rounded once. */
function sum(lines: InvoiceLineDraft[]) {
  let subtotal = 0;
  let vatTotal = 0;
  for (const line of lines) {
    const base = line.quantity * line.unit_price - line.discount;
    subtotal += base;
    vatTotal += base * (line.vat_rate / 100);
  }
  subtotal = round2(subtotal);
  vatTotal = round2(vatTotal);
  return { subtotal, vat_total: vatTotal, total: round2(subtotal + vatTotal) };
}
