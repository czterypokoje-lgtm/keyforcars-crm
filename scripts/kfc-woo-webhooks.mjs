/**
 * Create (and check) a KeyForCars shop's WooCommerce webhooks through the shop's REST API key,
 * instead of adding seven of them by hand per shop.
 *
 *   node --env-file=.env.local scripts/kfc-woo-webhooks.mjs klapsleutels.nl --crm https://<crm>            # look only
 *   node --env-file=.env.local scripts/kfc-woo-webhooks.mjs klapsleutels.nl --crm https://<crm> --apply    # create / re-enable
 *   node --env-file=.env.local scripts/kfc-woo-webhooks.mjs klapsleutels.nl --crm https://<crm> --apply --topics order.created,order.updated
 *
 * Without --apply nothing is changed: it lists what the shop has and what it would do.
 * With --apply it creates each missing webhook and switches a paused or disabled one back on.
 * It never deletes or edits a webhook that points somewhere else, and it is safe to run again.
 *
 * Needs, for the shop's tag (KEYFORCARS, KLAPSLEUTELS):
 *   WOO_<TAG>_KEY, WOO_<TAG>_SECRET     the REST API key, permission Read/Write
 *   WOO_<TAG>_WEBHOOK_SECRET            the same value the CRM has in Vercel; it signs every delivery
 * The values are read from the environment and never printed.
 *
 * --topics: the CRM that is live must understand what you switch on. Before the receiver that reads
 * X-WC-Webhook-Topic is deployed (migration 0151, src/app/api/woo/[shop]/route.ts), register only
 * order.created,order.updated: the old receiver stores every delivery as an order.
 *
 * WooCommerce disables a webhook after 5 failed deliveries and tells nobody; running this without
 * --apply shows it (status "disabled").
 */
import { pathToFileURL } from 'node:url';

/** Shop host -> env tag. Must match WOO_SHOPS in src/lib/kfcWoo.ts (tests/unit/kfc-woo-webhooks.test.mjs checks it). */
export const SHOPS = { 'keyforcars.nl': 'KEYFORCARS', 'klapsleutels.nl': 'KLAPSLEUTELS' };

/** A shop setting from the environment, with the same tolerance as wooSetting in src/lib/kfcWoo.ts (lower-case shop part, stray spaces). */
export function setting(env, tag, name) {
  return (env[`WOO_${tag}_${name}`] ?? env[`WOO_${tag.toLowerCase()}_${name}`] ?? env[`woo_${tag.toLowerCase()}_${name.toLowerCase()}`] ?? '').trim();
}

/** Every topic the CRM handles (src/lib/kfcWooTopics.ts). */
export const TOPICS = ['order.created', 'order.updated', 'order.deleted', 'order.restored', 'customer.created', 'customer.updated', 'customer.deleted'];

const sameUrl = (a, b) => String(a ?? '').replace(/\/+$/, '') === String(b ?? '').replace(/\/+$/, '');

/** `https://<crm>/api/woo/<shop>` from the CRM's address; throws on anything that is not a plain https origin. */
export function deliveryUrl(crm, shop) {
  let url;
  try { url = new URL(String(crm ?? '')); } catch { throw new Error('--crm must be the CRM address, e.g. https://crm.example.nl'); }
  if (url.protocol !== 'https:') throw new Error('--crm must start with https:// (WooCommerce signs the delivery, but the order data itself is not encrypted without it)');
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Error('--crm must be the address only, without a path: https://crm.example.nl');
  return `${url.origin}/api/woo/${shop}`;
}

/** Topics from --topics: known ones only, in the fixed order, no doubles. */
export function pickTopics(value) {
  if (value === undefined || value === null || value === '') return [...TOPICS];
  const asked = String(value).split(',').map((topic) => topic.trim().toLowerCase()).filter(Boolean);
  const unknown = asked.filter((topic) => !TOPICS.includes(topic));
  if (unknown.length) throw new Error(`Unknown topic: ${unknown.join(', ')}. Known: ${TOPICS.join(', ')}`);
  if (!asked.length) throw new Error('--topics is empty');
  return TOPICS.filter((topic) => asked.includes(topic));
}

/**
 * What to do per topic, from the shop's current webhooks.
 *   keep     an active webhook for this topic already delivers to the CRM
 *   enable   one delivers to the CRM but is paused or disabled
 *   create   none delivers to the CRM
 * `others` are webhooks for the same topics that deliver somewhere else: reported, never touched.
 */
export function planWebhooks(existing, topics, url) {
  const list = Array.isArray(existing) ? existing : [];
  const plan = topics.map((topic) => {
    const ours = list.filter((hook) => hook?.topic === topic && sameUrl(hook.delivery_url, url));
    const active = ours.find((hook) => hook.status === 'active');
    if (active) return { topic, action: 'keep', id: active.id, status: 'active', duplicates: ours.length - 1 };
    if (ours.length) return { topic, action: 'enable', id: ours[0].id, status: ours[0].status, duplicates: ours.length - 1 };
    return { topic, action: 'create', id: null, status: null, duplicates: 0 };
  });
  const others = list.filter((hook) => topics.includes(hook?.topic) && !sameUrl(hook.delivery_url, url))
    .map((hook) => ({ id: hook.id, topic: hook.topic, status: hook.status, delivery_url: hook.delivery_url }));
  return { plan, others };
}

/**
 * Read the shop's webhooks, then (with apply) create and re-enable. `fetchImpl` is injected so the
 * test runs against a fake shop. Returns what was found and done; throws on an HTTP error.
 */
export async function syncWebhooks({ shop, crm, topics, apply = false, key, secret, webhookSecret, fetchImpl = fetch }) {
  if (!(shop in SHOPS)) throw new Error(`Unknown shop ${shop}. Known: ${Object.keys(SHOPS).join(', ')}`);
  const tag = SHOPS[shop];
  if (!key || !secret) throw new Error(`Missing WOO_${tag}_KEY or WOO_${tag}_SECRET`);
  if (apply && !webhookSecret) throw new Error(`Missing WOO_${tag}_WEBHOOK_SECRET (the CRM needs the same value to accept the deliveries)`);
  const url = deliveryUrl(crm, shop);
  const base = `https://${shop}/wp-json/wc/v3/webhooks`;
  const headers = { 'Content-Type': 'application/json' };
  const basic = { ...headers, Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}` };
  const pair = new URLSearchParams({ consumer_key: key, consumer_secret: secret }).toString();
  const call = async (path, init = {}) => {
    let response = await fetchImpl(`${base}${path}`, { ...init, headers: basic, signal: AbortSignal.timeout(30_000) });
    // Some hosts drop the Authorization header before WordPress sees it; WooCommerce's documented way around
    // that is the key pair as query parameters over HTTPS (the CRM's wooRequest does the same).
    if (response.status === 401) {
      response = await fetchImpl(`${base}${path}${path.includes('?') ? '&' : '?'}${pair}`, { ...init, headers, signal: AbortSignal.timeout(30_000) });
    }
    if (!response.ok) {
      const hint = response.status === 401 || response.status === 403 ? ' (is the key Read/Write, and does it belong to this shop?)' : '';
      // The path without its query: nothing that could carry a key goes into the message.
      throw new Error(`${shop} ${init.method ?? 'GET'} webhooks${path.split('?')[0]}: HTTP ${response.status}${hint}`);
    }
    return response;
  };

  const existing = [];
  for (let page = 1; page <= 10; page += 1) {
    const response = await call(`?per_page=100&page=${page}`);
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error(`${shop}: unexpected answer from the webhooks list`);
    existing.push(...rows);
    if (page >= Number(response.headers.get('x-wp-totalpages') ?? '1')) break;
  }

  const { plan, others } = planWebhooks(existing, topics, url);
  const done = [];
  if (apply) {
    for (const step of plan) {
      if (step.action === 'create') {
        const response = await call('', { method: 'POST', body: JSON.stringify({ name: `CRM ${step.topic}`, topic: step.topic, delivery_url: url, secret: webhookSecret, status: 'active' }) });
        const created = await response.json();
        done.push({ topic: step.topic, did: 'created', id: created?.id ?? null });
      } else if (step.action === 'enable') {
        // The secret is sent again: a webhook someone made by hand may carry another one, and the CRM would refuse it.
        await call(`/${step.id}`, { method: 'PUT', body: JSON.stringify({ status: 'active', secret: webhookSecret }) });
        done.push({ topic: step.topic, did: 'enabled', id: step.id });
      }
    }
  }
  return { shop, url, apply, plan, others, done };
}

const WORD = { keep: 'ok', enable: 'switched off', create: 'missing' };

function print(result) {
  console.log(`${result.shop} -> ${result.url}`);
  for (const step of result.plan) {
    const did = result.done.find((entry) => entry.topic === step.topic);
    const state = step.action === 'enable' ? `${WORD.enable} (${step.status})` : WORD[step.action];
    const next = did ? `${did.did}${did.id ? ` (#${did.id})` : ''}` : step.action === 'keep' ? '' : result.apply ? '' : step.action === 'create' ? 'would create' : 'would switch on';
    console.log(`  ${step.topic.padEnd(18)} ${state.padEnd(24)} ${next}${step.duplicates > 0 ? `  (${step.duplicates} more to the same address: delete the extra ones in WooCommerce)` : ''}`);
  }
  for (const other of result.others) console.log(`  note: #${other.id} ${other.topic} (${other.status}) delivers to another address and was left alone: ${other.delivery_url}`);
  const open = result.plan.filter((step) => step.action !== 'keep').length - result.done.length;
  if (!result.apply && open > 0) console.log(`\nNothing was changed. Run again with --apply to do the ${open} step(s) above.`);
  if (result.apply) console.log(`\n${result.done.length} change(s) made. Place a test order and look at /admin/webshop-sync in the CRM.`);
}

async function main(argv) {
  const args = argv.filter((arg) => !arg.startsWith('--'));
  const flag = (name) => { const at = argv.indexOf(`--${name}`); return at >= 0 ? (argv[at + 1] && !argv[at + 1].startsWith('--') ? argv[at + 1] : '') : undefined; };
  // A flag's value is not a shop name.
  const values = ['crm', 'topics'].map(flag).filter((value) => value);
  const shop = args.find((arg) => !values.includes(arg));
  if (!shop || flag('crm') === undefined) {
    console.error('Usage: node --env-file=.env.local scripts/kfc-woo-webhooks.mjs <shop> --crm https://<crm> [--apply] [--topics a,b]\nShops: ' + Object.keys(SHOPS).join(', '));
    return 1;
  }
  const tag = SHOPS[shop] ?? '';
  const result = await syncWebhooks({
    shop, crm: flag('crm'), topics: pickTopics(flag('topics')), apply: argv.includes('--apply'),
    key: tag && setting(process.env, tag, 'KEY'), secret: tag && setting(process.env, tag, 'SECRET'), webhookSecret: tag && setting(process.env, tag, 'WEBHOOK_SECRET'),
  });
  print(result);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => { console.error(error.message); process.exit(1); });
}
