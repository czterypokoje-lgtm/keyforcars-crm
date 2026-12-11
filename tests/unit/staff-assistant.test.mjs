/*
 * The staff assistant's four pure rules (src/lib/staffAssistant/types.ts).
 * No network, no database, no model: these are the rules that must hold even
 * when the model behaves badly.
 *   node --test tests/unit/staff-assistant.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROPOSAL_TTL_MS, costCents, proposalUsable, stripMoney, toolsForRole,
} from '../../src/lib/staffAssistant/types.ts';

const tool = (name, roles) => ({ name, roles, description: '', input_schema: { type: 'object' }, run: async () => '' });
const TOOLS = [
  tool('find_order', ['office', 'warehouse']),
  tool('customer_account', ['office']),
  tool('till_today', ['office']),
  tool('pending_counts', ['office', 'warehouse']),
  tool('send_invoice_email', ['office']),
];
// workshop_calendar and report_query (tools.read.ts / tools.report.ts) are appended at the end of
// allTools() (agent.ts), after this same prefix, so the cache never has to rewrite it.
const TOOLS_WITH_NEWEST = [...TOOLS, tool('workshop_calendar', ['office', 'warehouse']), tool('report_query', ['office'])];

test('the tool list a warehouse user is sent holds no office tool', () => {
  const warehouse = toolsForRole(TOOLS, 'warehouse').map((t) => t.name);
  assert.deepEqual(warehouse, ['find_order', 'pending_counts']);
  // Not "the model is told not to": the definition is never in the request.
  for (const name of ['customer_account', 'till_today', 'send_invoice_email']) {
    assert.ok(!warehouse.includes(name), `${name} must not reach a warehouse user`);
  }
  assert.equal(toolsForRole(TOOLS, 'office').length, 5);
});

test('the order of the tools is kept, because it is the cached prefix', () => {
  assert.deepEqual(toolsForRole(TOOLS, 'office').map((t) => t.name), TOOLS.map((t) => t.name));
});

test('report_query is office only; workshop_calendar reaches both roles, and neither disturbs the cached prefix', () => {
  const warehouse = toolsForRole(TOOLS_WITH_NEWEST, 'warehouse').map((t) => t.name);
  const office = toolsForRole(TOOLS_WITH_NEWEST, 'office').map((t) => t.name);
  assert.ok(warehouse.includes('workshop_calendar'), 'warehouse sees the agenda');
  assert.ok(!warehouse.includes('report_query'), 'report_query reaches cost, margin and open balances: office only');
  assert.ok(office.includes('workshop_calendar') && office.includes('report_query'));
  // The five original tools stay in their original order and position, newest tools only ever added after them.
  assert.deepEqual(office.slice(0, TOOLS.length), TOOLS.map((t) => t.name));
  assert.deepEqual(office.slice(TOOLS.length), ['workshop_calendar', 'report_query']);
});

test('a warehouse user never receives a euro amount, in any notation', () => {
  const table = [
    ['Verkoopprijs: € 129,95', 'Verkoopprijs: [bedrag verborgen]'],
    ['Totaal 1.234,56 EUR betaald', 'Totaal [bedrag verborgen] betaald'],
    ['kostprijs EUR 7.50 per stuk', 'kostprijs [bedrag verborgen] per stuk'],
    ['saldo -€ 40,00', 'saldo -[bedrag verborgen]'],
    ['12,50 euro', '[bedrag verborgen]'],
  ];
  for (const [input, expected] of table) {
    assert.equal(stripMoney(input, 'warehouse'), expected, input);
    assert.equal(stripMoney(input, 'office'), input, 'the office sees the amount unchanged');
  }
});

test('stripping amounts leaves the numbers the warehouse does need', () => {
  const text = 'Bestelling #79214 · 3x KFC-1-18 · lade A-07-3 · beschikbaar 12, verwacht 5';
  assert.equal(stripMoney(text, 'warehouse'), text);
  // A word that merely contains "eur" is not an amount.
  assert.equal(stripMoney('Europalet 4 stuks', 'warehouse'), 'Europalet 4 stuks');
});

test('the cost of an answer, at Opus 5 list prices, in whole cents rounded up', () => {
  // 200k cached input + 20k fresh input + 2k output
  //   = 20_000/1e6*$5 + 2_000/1e6*$25 + 200_000/1e6*$0.50 = 0.10 + 0.05 + 0.10 = $0.25 -> 25 cents
  assert.equal(costCents({ input: 20_000, output: 2_000, cacheRead: 200_000 }), 25);
  // One cheap question still costs a cent: a budget that rounds down is no budget.
  assert.equal(costCents({ input: 100, output: 10 }), 1);
  assert.equal(costCents({ input: 0, output: 0 }), 0);
  // Output is five times input, and a cache read a tenth of it.
  assert.equal(costCents({ input: 1_000_000, output: 0 }), 500);
  assert.equal(costCents({ input: 0, output: 1_000_000 }), 2_500);
  assert.equal(costCents({ input: 0, output: 0, cacheRead: 1_000_000 }), 50);
});

test('a proposal is for its owner, once, within thirty minutes', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  const mine = { user_id: 'u1', created_at: '2026-12-11T11:45:00Z', executed_at: null };
  assert.equal(proposalUsable(mine, 'u1', now), true);

  // Someone else's proposal, even with the right id.
  assert.equal(proposalUsable(mine, 'u2', now), false);
  // Already executed: a second confirm may never run the action again.
  assert.equal(proposalUsable({ ...mine, executed_at: '2026-12-11T11:46:00Z' }, 'u1', now), false);
  // Expired: 30 minutes exactly still counts, a second later does not.
  assert.equal(proposalUsable({ ...mine, created_at: new Date(now - PROPOSAL_TTL_MS).toISOString() }, 'u1', now), true);
  assert.equal(proposalUsable({ ...mine, created_at: new Date(now - PROPOSAL_TTL_MS - 1_000).toISOString() }, 'u1', now), false);
  // A row from the future (clock skew, or a forged timestamp) is not usable either.
  assert.equal(proposalUsable({ ...mine, created_at: '2026-12-11T12:05:00Z' }, 'u1', now), false);
  assert.equal(proposalUsable({ ...mine, created_at: 'niet een datum' }, 'u1', now), false);
});
