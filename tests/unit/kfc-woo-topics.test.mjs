// What a WooCommerce webhook delivery leads to (src/lib/kfcWooTopics.ts): the topic header
// plus the shape of the body. Pure: no database, no Next.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORM_TOPIC, isWooOrderBody, isWooPing, wooAction, wooResourceId } from '../../src/lib/kfcWooTopics.ts';

const ORDER = { id: 501, number: '501', status: 'processing', date_modified_gmt: '2026-11-30T10:00:00', line_items: [], billing: { email: 'koper@example.test' } };
const CUSTOMER = { id: 42, email: 'koper@example.test', first_name: 'Test', last_name: 'Koper', date_modified_gmt: '2026-11-30T10:00:00', billing: {} };
const PRODUCT = { id: 77, name: 'Test sleutelbehuizing', status: 'publish', date_modified_gmt: '2026-11-30T10:00:00', sku: 'TEST-0001' };

test('each topic leads to its own action', () => {
  const table = [
    ['order.created', ORDER, 'order.upsert'],
    ['order.updated', ORDER, 'order.upsert'],
    ['Order.Updated ', ORDER, 'order.upsert'],
    ['order.restored', ORDER, 'order.restore'],
    ['order.deleted', { id: 501 }, 'order.delete'],
    ['customer.created', CUSTOMER, 'customer.upsert'],
    ['customer.updated', CUSTOMER, 'customer.upsert'],
    ['customer.deleted', { id: 42 }, 'customer.delete'],
    ['product.updated', PRODUCT, 'ignore'],
    ['coupon.created', { id: 9, code: 'TEST10' }, 'ignore'],
    ['action.woocommerce_checkout_order_processed', { action: 'x', arg: 501 }, 'ignore'],
  ];
  for (const [topic, body, expected] of table) assert.equal(wooAction(topic, body), expected, topic);
});

test('a body that is not an order is never stored as one', () => {
  // The bug this guards: every delivery used to be handed to the order import.
  assert.equal(wooAction('order.updated', CUSTOMER), 'ignore');
  assert.equal(wooAction('order.updated', PRODUCT), 'ignore');
  assert.equal(wooAction('order.created', { id: 501 }), 'ignore');
  assert.equal(wooAction('order.restored', { id: 501 }), 'ignore');
  assert.equal(isWooOrderBody(CUSTOMER), false);
  assert.equal(isWooOrderBody(PRODUCT), false);
  assert.equal(isWooOrderBody(ORDER), true);
});

test('without a topic header only a body that is clearly an order is taken', () => {
  assert.equal(wooAction(null, ORDER), 'order.upsert');
  assert.equal(wooAction(undefined, ORDER), 'order.upsert');
  assert.equal(wooAction('', CUSTOMER), 'ignore');
  assert.equal(wooAction(null, { id: 501 }), 'ignore');
});

test('a site form is its own action and needs its fields', () => {
  assert.equal(FORM_TOPIC, 'form.submitted');
  assert.equal(wooAction(FORM_TOPIC, { fields: { 'email-352': 'p@example.test' }, map: {} }), 'form.submit');
  assert.equal(wooAction(FORM_TOPIC, { fields: {} }), 'form.submit');
  for (const body of [{}, { fields: null }, { fields: 'tekst' }, { fields: [] }, ORDER, null]) assert.equal(wooAction(FORM_TOPIC, body), 'ignore');
  // a form body under an order topic is not an order
  assert.equal(wooAction('order.updated', { fields: { 'email-352': 'p@example.test' } }), 'ignore');
});

test('malformed bodies are ignored, whatever the topic says', () => {
  for (const body of [null, undefined, 'tekst', 12, [], [ORDER], {}, { id: '501' }, { id: 0 }, { id: -3 }, { id: 1.5 }]) {
    for (const topic of ['order.updated', 'order.deleted', 'customer.updated', 'customer.deleted', null]) {
      assert.equal(wooAction(topic, body), 'ignore', `${topic} ${JSON.stringify(body)}`);
    }
    assert.equal(wooResourceId(body), null);
  }
  assert.equal(wooResourceId(ORDER), 501);
});

test('only the unsigned save-time ping body counts as a ping', () => {
  // Saving a webhook in WooCommerce posts exactly this, without a signature; the route answers it with 200.
  assert.equal(isWooPing('webhook_id=1'), true);
  assert.equal(isWooPing('webhook_id=12345'), true);
  // Anything else unsigned must still meet the signature check (and its 401).
  for (const raw of ['webhook_id=1&x=y', 'webhook_id=', 'webhook_id=abc', ' webhook_id=1', 'webhook_id=1\n', JSON.stringify(ORDER), ''])
    assert.equal(isWooPing(raw), false, JSON.stringify(raw));
});
