// The lead pipeline board: columns read from existing statuses and jobs (src/lib/leadPipeline.ts). Pure.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stageOf, moveTo, parseAmount, isLiveJob, STAGES } from '../../src/lib/leadPipeline.ts';

test('columns come from the statuses the CRM already has', () => {
  assert.equal(stageOf('new', false), 'nieuw');
  assert.equal(stageOf(null, false), 'nieuw');
  assert.equal(stageOf('qualified', false), 'gekwalificeerd');
  assert.equal(stageOf('contacted', false), 'offerte');
  assert.equal(stageOf('sold', false), 'verkocht');
  assert.equal(stageOf('rejected', false), 'verloren');
  assert.equal(stageOf('duplicate', false), null);
  assert.equal(stageOf('spam', true), null);
  assert.deepEqual(STAGES.map((s) => s.id), ['nieuw', 'gekwalificeerd', 'offerte', 'ingepland', 'verkocht', 'verloren']);
});

test('a job puts an open lead in Ingepland; sold and lost win over the job', () => {
  assert.equal(stageOf('new', true), 'ingepland');
  assert.equal(stageOf('contacted', true), 'ingepland');
  assert.equal(stageOf('sold', true), 'verkocht');
  assert.equal(stageOf('rejected', true), 'verloren');
  assert.equal(isLiveJob('gepland'), true);
  assert.equal(isLiveJob('afgerond'), true);
  assert.equal(isLiveJob('geannuleerd'), false);
});

test('moving a card: a status change, an amount, a job to plan, or a refusal', () => {
  assert.deepEqual(moveTo('nieuw', 'nieuw', false, true), { kind: 'none' });
  assert.deepEqual(moveTo('nieuw', 'gekwalificeerd', false, true), { kind: 'status', status: 'qualified' });
  assert.deepEqual(moveTo('gekwalificeerd', 'offerte', false, true), { kind: 'status', status: 'contacted' });
  assert.deepEqual(moveTo('offerte', 'nieuw', false, true), { kind: 'status', status: 'new' });
  assert.deepEqual(moveTo('offerte', 'verkocht', false, true), { kind: 'sold' });
  assert.deepEqual(moveTo('ingepland', 'verkocht', true, true), { kind: 'sold' });
  assert.deepEqual(moveTo('offerte', 'verloren', false, true), { kind: 'status', status: 'rejected' });
  assert.deepEqual(moveTo('offerte', 'ingepland', false, true), { kind: 'plan' });
  assert.equal(moveTo('offerte', 'ingepland', false, false).kind, 'refuse');
  /* A planned lead cannot go back: its job would pull it straight into Ingepland again. */
  assert.equal(moveTo('ingepland', 'offerte', true, true).kind, 'refuse');
  /* A sale is not undone by dragging the card. */
  assert.equal(moveTo('verkocht', 'nieuw', false, true).kind, 'refuse');
  assert.equal(moveTo('verkocht', 'verloren', true, true).kind, 'refuse');
  /* A lost lead can be picked up again. */
  assert.deepEqual(moveTo('verloren', 'offerte', false, true), { kind: 'status', status: 'contacted' });
});

test('amounts: Dutch notation in, euros out, nothing free or malformed', () => {
  assert.equal(parseAmount('289'), 289);
  assert.equal(parseAmount('289,50'), 289.5);
  assert.equal(parseAmount('€ 1.250,00'), 1250);
  assert.equal(parseAmount('1.250'), 1250);
  assert.equal(parseAmount('12.5'), 12.5);
  assert.equal(parseAmount('0'), null);
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('abc'), null);
  assert.equal(parseAmount('-5'), null);
  assert.equal(parseAmount('12,345'), null);
});

test('a card finds its conversation by lead, phone or e-mail, and knows the channel and the wait', async () => {
  const { conversationOf } = await import('../../src/lib/leadPipeline.ts');
  const NOW = Date.parse('2026-12-25T12:00:00Z');
  const ago = (m) => new Date(NOW - m * 60_000).toISOString();
  const lead = { id: 'L1', phone_e164: '+31611111111', email: 'Sanne@Example.nl', source: 'hero_wizard' };
  const thread = (over) => ({ channel: 'whatsapp', phone: null, email: null, lead_id: null, status: 'open', last_message_at: ago(10), last_outbound_at: null, waiting_since: ago(10), ...over });
  const none = new Set();

  /* No conversation: the channel comes from the lead's source (a website form). */
  assert.deepEqual(conversationOf(lead, [], none, NOW), { channel: 'form', hasConversation: false, waitingSince: null });
  assert.equal(conversationOf({ ...lead, source: 'agent' }, [], none, NOW).channel, 'phone');
  assert.equal(conversationOf({ ...lead, source: 'unknown' }, [], none, NOW).channel, null);
  /* A call from the same number is a conversation to open. */
  assert.deepEqual(conversationOf(lead, [], new Set(['+31611111111']), NOW), { channel: 'phone', hasConversation: true, waitingSince: null });

  const byPhone = conversationOf(lead, [thread({ phone: '+31611111111' }), thread({ phone: '+31699999999', waiting_since: ago(500) })], none, NOW);
  assert.equal(byPhone.channel, 'whatsapp');
  assert.equal(byPhone.waitingSince, ago(10));
  assert.equal(conversationOf(lead, [thread({ channel: 'email', email: 'sanne@example.nl' })], none, NOW).channel, 'email');
  assert.equal(conversationOf(lead, [thread({ channel: 'form', lead_id: 'L1' })], none, NOW).hasConversation, true);

  /* Answered on another channel, closed, or stale: not waiting. */
  const form = thread({ channel: 'form', lead_id: 'L1', waiting_since: ago(60), last_message_at: ago(60) });
  assert.equal(conversationOf(lead, [form, thread({ phone: '+31611111111', waiting_since: null, last_outbound_at: ago(20) })], none, NOW).waitingSince, null);
  assert.equal(conversationOf(lead, [{ ...form, status: 'closed' }], none, NOW).waitingSince, null);
  assert.equal(conversationOf(lead, [{ ...form, waiting_since: ago(15 * 24 * 60) }], none, NOW).waitingSince, null);
});
