// A webshop order turned into a concept verkoopfactuur (src/lib/kfcOrderInvoice.ts).
// Pure: no database, no Next. Every address here is fictional.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderInvoiceRefusal, orderVatRate, shopOrderInvoice } from '../../src/lib/kfcOrderInvoice.ts';

/** An order as getShopOrder() returns it; totals in cents, lines incl. btw. */
function order(over = {}) {
  const lines = over.lines ?? [
    { id: 'l1', sku: 'KFC-100', article_code: null, name: 'Sleutelbehuizing', quantity: 2, reserved: 0, picked: 0, state: 'open', unit_incl_cents: 2420 },
    { id: 'l2', sku: '', article_code: null, name: 'Transponder', quantity: 1, reserved: 0, picked: 0, state: 'open', unit_incl_cents: 1210 },
  ];
  const base = {
    id: '11111111-2222-3333-4444-555555555555', shop: 'keyforcars.nl', woo_order_id: 7, number: '1042',
    status: 'processing', fulfilment: 'open', created_at: '2026-12-01T10:00:00Z', paid_at: null, shipped_at: null,
    shop_completed_at: null, country: 'NL', shipping_incl_cents: 695,
    ship_name: 'Test Klant', ship_street: 'Teststraat 1', ship_postcode: '1234 AB', ship_city: 'Teststad',
    ship_phone: '0612345678', ship_email: 'Koper@Example.TEST',
    lines,
  };
  // Woo's own totals: lines + shipping, unless the caller sets them (coupon, fee, rounding).
  const shipping = over.shipping_incl_cents ?? base.shipping_incl_cents;
  const incl = lines.reduce((sum, l) => sum + (l.unit_incl_cents ?? 0) * l.quantity, 0) + shipping;
  return {
    ...base, total_incl_cents: incl, total_excl_cents: Math.round(incl / 1.21), ...over,
  };
}

const paid = (invoice) => Math.round(invoice.total * 100);

test('lines go from incl. btw to excl., with the sku, and the total matches the order to the cent', () => {
  const o = order();
  const invoice = shopOrderInvoice(o);
  assert.equal(invoice.lines[0].description, 'Sleutelbehuizing (KFC-100)');
  assert.equal(invoice.lines[0].quantity, 2);
  assert.equal(invoice.lines[0].unit_price, 20);
  assert.equal(invoice.lines[0].vat_rate, 21);
  // No sku on the second line: no empty brackets behind the name.
  assert.equal(invoice.lines[1].description, 'Transponder');
  assert.equal(invoice.lines[1].unit_price, 10);
  // Shipping is a line of its own, also excl. btw.
  assert.equal(invoice.lines[2].description, 'Verzendkosten');
  assert.equal(invoice.lines[2].unit_price, 5.74);
  assert.equal(invoice.subtotal, 55.74);
  assert.equal(invoice.vat_total, 11.71);
  assert.equal(paid(invoice), o.total_incl_cents, 'the customer pays what the order said');
  assert.equal(invoice.notes, 'Webshopbestelling keyforcars.nl #1042');
  // The plain address the import stored; the hash is never touched.
  assert.equal(invoice.client_email, 'koper@example.test');
  assert.equal(invoice.client_name, 'Test Klant');
  assert.equal(invoice.client_country, 'Nederland');
});

test('a cent that will not divide lands on a rounding line, not on the total', () => {
  // 3 × €10,01 incl = €30,03; excl per unit rounds to 8,27 → 3 × 8,27 × 1,21 = €30,02.
  const o = order({ lines: [{ id: 'l1', sku: 'X', name: 'Cent', quantity: 3, state: 'open', unit_incl_cents: 1001 }], shipping_incl_cents: 0 });
  const invoice = shopOrderInvoice(o);
  const last = invoice.lines.at(-1);
  assert.equal(last.description, 'Afronding');
  assert.equal(last.vat_rate, 0, 'a rounding cent carries no btw of its own');
  assert.equal(last.unit_price, 0.01);
  assert.equal(paid(invoice), o.total_incl_cents);
  assert.equal(invoice.lines.length, 2);
});

test('a coupon becomes a Korting line and a fee becomes Overige kosten, both with btw and to the cent', () => {
  const plain = order();
  const coupon = shopOrderInvoice(order({ total_incl_cents: plain.total_incl_cents - 1000 }));
  const korting = coupon.lines.find((line) => line.description === 'Korting');
  assert.ok(korting, 'the coupon is a line of its own');
  assert.equal(korting.unit_price, -8.26, 'a discount is a negative amount, excl. btw');
  assert.equal(korting.vat_rate, 21, 'a discount lowers the btw too');
  assert.equal(paid(coupon), plain.total_incl_cents - 1000);
  // This one closes exactly, so no rounding line is added on top of it.
  assert.equal(coupon.lines.at(-1), korting);

  const fee = shopOrderInvoice(order({ total_incl_cents: plain.total_incl_cents + 250 }));
  const extra = fee.lines.find((line) => line.description === 'Overige kosten');
  assert.equal(extra.unit_price, 2.07);
  assert.equal(extra.vat_rate, 21);
  assert.equal(paid(fee), plain.total_incl_cents + 250);
});

test('the btw rate is the order\'s own, snapped to a Dutch rate, 21% when the totals say nothing', () => {
  assert.equal(orderVatRate({ total_incl_cents: 12100, total_excl_cents: 10000 }), 21);
  assert.equal(orderVatRate({ total_incl_cents: 10900, total_excl_cents: 10000 }), 9);
  // Export outside the EU: no btw at all, so excl. equals incl.
  assert.equal(orderVatRate({ total_incl_cents: 10000, total_excl_cents: 10000 }), 0);
  assert.equal(orderVatRate({ total_incl_cents: 0, total_excl_cents: 0 }), 21);
  const zero = shopOrderInvoice(order({ total_incl_cents: 6545, total_excl_cents: 6545, shipping_incl_cents: 0,
    lines: [{ id: 'l1', sku: '', name: 'Export', quantity: 1, state: 'open', unit_incl_cents: 6545 }] }));
  assert.equal(zero.lines.length, 1);
  assert.equal(zero.vat_total, 0);
  assert.equal(zero.total, 65.45);
});

test('a company order is billed to the company, with the person as t.a.v.', () => {
  const invoice = shopOrderInvoice(order({ ship_company: 'Garage Test BV' }));
  assert.equal(invoice.client_name, 'Garage Test BV');
  assert.match(invoice.notes, /^Webshopbestelling keyforcars\.nl #1042\nT\.a\.v\. Test Klant$/);
});

test('cancelled, binned and empty orders are refused; a normal one is not', () => {
  assert.equal(orderInvoiceRefusal(order()), null);
  assert.match(orderInvoiceRefusal(order({ status: 'cancelled' })), /geannuleerd/);
  assert.match(orderInvoiceRefusal(order({ status: 'trash' })), /geannuleerd/);
  assert.match(orderInvoiceRefusal(order({ fulfilment: 'cancelled' })), /geannuleerd/);
  assert.match(orderInvoiceRefusal(order({ lines: [] })), /geen regels/);
  assert.match(orderInvoiceRefusal(order({ lines: [{ id: 'l1', sku: '', name: 'Niets', quantity: 0, state: 'cancelled', unit_incl_cents: 0 }] })), /geen regels/);
});
