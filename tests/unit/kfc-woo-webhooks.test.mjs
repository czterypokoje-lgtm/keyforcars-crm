// The WooCommerce webhook registration script (scripts/kfc-woo-webhooks.mjs).
// Pure: a fake shop stands in for the REST API, nothing goes over the network.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHOPS, TOPICS, deliveryUrl, pickTopics, planWebhooks, setting, syncWebhooks } from '../../scripts/kfc-woo-webhooks.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOP = 'klapsleutels.nl';
const CRM = 'https://crm.example.test';
const URL_OURS = `${CRM}/api/woo/${SHOP}`;
const KEYS = { key: 'ck_test', secret: 'cs_test', webhookSecret: 'whsec_test' };
const hook = (id, topic, status = 'active', delivery_url = URL_OURS) => ({ id, name: `CRM ${topic}`, topic, status, delivery_url });

/** A shop that keeps its webhooks in memory and records every request. */
function fakeShop(initial = []) {
  const hooks = initial.map((h) => ({ ...h }));
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ method, url, body, authorization: init.headers?.Authorization });
    const json = (value, status = 200) => ({ ok: status < 400, status, headers: new Headers({ 'x-wp-totalpages': '1' }), json: async () => value });
    if (method === 'GET') return json(hooks);
    if (method === 'POST') { const created = { id: 900 + hooks.length, ...body }; hooks.push(created); return json(created, 201); }
    if (method === 'PUT') { const target = hooks.find((h) => String(h.id) === url.split('/').pop()); Object.assign(target, body); return json(target); }
    return json({}, 405);
  };
  return { hooks, requests, fetchImpl };
}

test('the shop list is the one the CRM uses', () => {
  const source = readFileSync(join(REPO, 'src', 'lib', 'kfcWoo.ts'), 'utf8');
  const block = source.slice(source.indexOf('export const WOO_SHOPS'), source.indexOf('} as const'));
  const inCrm = Object.fromEntries([...block.matchAll(/'([^']+)':\s*'([A-Z]+)'/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(SHOPS, inCrm);
});

test('every handled topic is offered, and the list matches the receiver', () => {
  const topics = readFileSync(join(REPO, 'src', 'lib', 'kfcWooTopics.ts'), 'utf8');
  for (const topic of TOPICS) assert.ok(topics.includes(`case '${topic}':`), `${topic} is handled by the receiver`);
  assert.deepEqual(pickTopics(undefined), TOPICS);
  assert.deepEqual(pickTopics(' Order.Updated, order.created ,order.created'), ['order.created', 'order.updated']);
  assert.throws(() => pickTopics('order.created,product.updated'), /Unknown topic: product\.updated/);
  assert.throws(() => pickTopics(' , '), /empty/);
});

test('the delivery address is the CRM origin plus the shop, https only', () => {
  assert.equal(deliveryUrl('https://crm.example.test', SHOP), URL_OURS);
  assert.equal(deliveryUrl('https://crm.example.test/', SHOP), URL_OURS);
  for (const bad of ['http://crm.example.test', 'crm.example.test', '', undefined, 'https://crm.example.test/admin', 'https://crm.example.test/?x=1', 'https://user:pw@crm.example.test']) {
    assert.throws(() => deliveryUrl(bad, SHOP), /--crm/, String(bad));
  }
});

test('plan: keep what works, switch on what is off, create what is missing, leave others alone', () => {
  const existing = [
    hook(1, 'order.created'),
    hook(2, 'order.updated', 'disabled'),
    hook(3, 'order.updated', 'paused'),
    hook(4, 'customer.created', 'active', 'https://hooks.example.test/other'),
    hook(5, 'order.deleted', 'active', `${URL_OURS}/`),
    hook(6, 'product.updated'),
  ];
  const { plan, others } = planWebhooks(existing, TOPICS, URL_OURS);
  assert.deepEqual(plan.map((s) => [s.topic, s.action, s.id]), [
    ['order.created', 'keep', 1], ['order.updated', 'enable', 2], ['order.deleted', 'keep', 5], ['order.restored', 'create', null],
    ['customer.created', 'create', null], ['customer.updated', 'create', null], ['customer.deleted', 'create', null],
  ]);
  assert.equal(plan[1].duplicates, 1);
  assert.deepEqual(others, [{ id: 4, topic: 'customer.created', status: 'active', delivery_url: 'https://hooks.example.test/other' }]);
  assert.deepEqual(planWebhooks(null, ['order.created'], URL_OURS).plan.map((s) => s.action), ['create']);
});

test('without --apply the shop is only read', async () => {
  const shop = fakeShop([hook(1, 'order.created')]);
  const result = await syncWebhooks({ shop: SHOP, crm: CRM, topics: TOPICS, ...KEYS, fetchImpl: shop.fetchImpl });
  assert.deepEqual(shop.requests.map((r) => r.method), ['GET']);
  assert.equal(shop.requests[0].url, `https://${SHOP}/wp-json/wc/v3/webhooks?per_page=100&page=1`);
  assert.equal(shop.requests[0].authorization, `Basic ${Buffer.from('ck_test:cs_test').toString('base64')}`);
  assert.equal(result.done.length, 0);
  assert.equal(result.plan.filter((s) => s.action === 'create').length, 6);
  assert.equal(shop.hooks.length, 1);
  // looking does not need the webhook secret
  await syncWebhooks({ shop: SHOP, crm: CRM, topics: TOPICS, key: 'ck', secret: 'cs', fetchImpl: fakeShop().fetchImpl });
});

test('with --apply: missing ones are created with our address and secret, a disabled one is switched on, a second run does nothing', async () => {
  const shop = fakeShop([hook(1, 'order.created'), hook(2, 'order.updated', 'disabled')]);
  const first = await syncWebhooks({ shop: SHOP, crm: CRM, topics: TOPICS, apply: true, ...KEYS, fetchImpl: shop.fetchImpl });
  assert.deepEqual(first.done.map((d) => [d.topic, d.did]), [
    ['order.updated', 'enabled'], ['order.deleted', 'created'], ['order.restored', 'created'],
    ['customer.created', 'created'], ['customer.updated', 'created'], ['customer.deleted', 'created'],
  ]);
  const posts = shop.requests.filter((r) => r.method === 'POST');
  assert.equal(posts.length, 5);
  for (const post of posts) {
    assert.deepEqual(Object.keys(post.body).sort(), ['delivery_url', 'name', 'secret', 'status', 'topic']);
    assert.deepEqual([post.body.delivery_url, post.body.secret, post.body.status], [URL_OURS, 'whsec_test', 'active']);
  }
  const put = shop.requests.find((r) => r.method === 'PUT');
  assert.equal(put.url, `https://${SHOP}/wp-json/wc/v3/webhooks/2`);
  assert.deepEqual(put.body, { status: 'active', secret: 'whsec_test' });
  assert.equal(shop.hooks.filter((h) => h.status === 'active' && h.delivery_url === URL_OURS).length, 7);

  const before = shop.requests.length;
  const second = await syncWebhooks({ shop: SHOP, crm: CRM, topics: TOPICS, apply: true, ...KEYS, fetchImpl: shop.fetchImpl });
  assert.equal(second.done.length, 0);
  assert.deepEqual(shop.requests.slice(before).map((r) => r.method), ['GET']);
});

test('--topics limits what is created', async () => {
  const shop = fakeShop();
  await syncWebhooks({ shop: SHOP, crm: CRM, topics: pickTopics('order.created,order.updated'), apply: true, ...KEYS, fetchImpl: shop.fetchImpl });
  assert.deepEqual(shop.hooks.map((h) => h.topic), ['order.created', 'order.updated']);
});

test('a host that drops the Authorization header: the key pair goes as query parameters, once', async () => {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url, authorization: init.headers?.Authorization ?? null });
    const withPair = url.includes('consumer_key=ck_test') && url.includes('consumer_secret=cs_test');
    return { ok: withPair, status: withPair ? 200 : 401, headers: new Headers({ 'x-wp-totalpages': '1' }), json: async () => [] };
  };
  const result = await syncWebhooks({ shop: SHOP, crm: CRM, topics: ['order.created'], ...KEYS, fetchImpl });
  assert.equal(result.plan[0].action, 'create');
  assert.equal(seen.length, 2);
  assert.ok(seen[0].authorization?.startsWith('Basic '));
  assert.equal(seen[1].authorization, null);
  assert.ok(seen[1].url.startsWith(`https://${SHOP}/wp-json/wc/v3/webhooks?per_page=100&page=1&consumer_key=`));
});

test('settings are read like the CRM reads them: lower-case shop part and stray spaces are fine', () => {
  assert.equal(setting({ WOO_KLAPSLEUTELS_KEY: ' ck_a ' }, 'KLAPSLEUTELS', 'KEY'), 'ck_a');
  assert.equal(setting({ WOO_klapsleutels_KEY: 'ck_b' }, 'KLAPSLEUTELS', 'KEY'), 'ck_b');
  assert.equal(setting({ woo_klapsleutels_webhook_secret: 'wh' }, 'KLAPSLEUTELS', 'WEBHOOK_SECRET'), 'wh');
  assert.equal(setting({}, 'KLAPSLEUTELS', 'KEY'), '');
});

test('missing keys, an unknown shop and a refused key stop before anything is changed', async () => {
  const shop = fakeShop();
  const base = { shop: SHOP, crm: CRM, topics: TOPICS, fetchImpl: shop.fetchImpl };
  await assert.rejects(syncWebhooks({ ...base, key: '', secret: 'cs' }), /WOO_KLAPSLEUTELS_KEY/);
  await assert.rejects(syncWebhooks({ ...base, apply: true, key: 'ck', secret: 'cs' }), /WOO_KLAPSLEUTELS_WEBHOOK_SECRET/);
  await assert.rejects(syncWebhooks({ ...base, ...KEYS, shop: 'andere-winkel.test' }), /Unknown shop/);
  assert.equal(shop.requests.length, 0);
  const refused = async () => ({ ok: false, status: 401, headers: new Headers(), json: async () => ({}) });
  await assert.rejects(syncWebhooks({ ...base, ...KEYS, apply: true, fetchImpl: refused }), /HTTP 401 \(is the key Read\/Write/);
  // the secrets never appear in an error
  await assert.rejects(syncWebhooks({ ...base, ...KEYS, apply: true, fetchImpl: refused }), (e) => !/ck_test|cs_test|whsec_test/.test(e.message));
});
