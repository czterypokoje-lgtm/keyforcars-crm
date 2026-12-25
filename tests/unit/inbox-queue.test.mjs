// Gesprekken v2: threads and calls folded into customers and a work queue (src/lib/inbox/queue.ts). Pure.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildQueue, inView, sortView, waitMinutes, waitLevel, formatWait, whatsappWindowMinutes, snoozeUntil } from '../../src/lib/inbox/queue.ts';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const ME = '11111111-1111-4111-8111-111111111111';

let n = 0;
const thread = (over = {}) => ({
  id: `t${++n}`, channel: 'whatsapp', phone: '+31611111111', email: null, name: null, subject: null, lead_id: null,
  status: 'open', ai_mode: 'draft', last_message_at: ago(10), last_inbound_at: ago(10), last_outbound_at: null, unread: 1,
  last_body: 'Wat kost een sleutel?', last_direction: 'in', last_author: 'customer', last_status: 'received',
  waiting_since: ago(10), draft_body: null, ...over,
});
const call = (over = {}) => ({
  id: `c${++n}`, channel: 'phone', phone: '+31622222222', outcome: 'failure', summary: 'Beller hing op.', first_user: null,
  duration_secs: 20, created_at: ago(30), ...over,
});
const queue = (input) => buildQueue({ threads: [], calls: [], states: [], leads: [], jobs: [], tasks: [], now: NOW, ...input });
const state = (over) => ({ contact_key: 'p:+31611111111', assigned_to: null, snoozed_until: null, snoozed_at: null, done_at: null, updated_at: ago(1), ...over });

test('one customer: a WhatsApp, a form and a call on the same number are one row', () => {
  const contacts = queue({
    threads: [thread(), thread({ channel: 'form', email: 'Sanne@Example.nl', last_message_at: ago(90), waiting_since: ago(90) })],
    calls: [call({ phone: '+31611111111', created_at: ago(200) })],
  });
  assert.equal(contacts.length, 1);
  const c = contacts[0];
  assert.equal(c.key, 'p:+31611111111');
  assert.deepEqual(c.keys, ['p:+31611111111', 'e:sanne@example.nl']);
  assert.deepEqual(c.channels, ['whatsapp', 'form', 'phone']);
  assert.equal(c.threads.length, 2);
  assert.equal(c.callIds.length, 1);
});

test('an e-mail thread joins the same customer through the address a form carried', () => {
  const contacts = queue({
    threads: [thread({ channel: 'form', email: 'sanne@example.nl' }), thread({ channel: 'email', phone: null, email: 'sanne@example.nl' })],
  });
  assert.equal(contacts.length, 1);
});

test('different numbers stay different customers; no identifier means its own row', () => {
  const contacts = queue({
    threads: [thread(), thread({ phone: '+31633333333' }), thread({ channel: 'form', phone: null, email: null, id: 'lonely' })],
    calls: [call({ phone: null, id: 'hidden' })],
  });
  assert.equal(contacts.length, 4);
  assert.ok(contacts.some((c) => c.key === 't:lonely'));
  assert.ok(contacts.some((c) => c.key === 'c:hidden'));
});

test('waiting: the clock starts at the first unanswered message, and the longest wait is on top', () => {
  const contacts = queue({
    threads: [thread({ waiting_since: ago(5) }), thread({ phone: '+31633333333', waiting_since: ago(125), last_message_at: ago(2) })],
  });
  const list = sortView(contacts.filter((c) => inView(c, 'wacht', ME)), 'wacht');
  assert.deepEqual(list.map((c) => c.phone), ['+31633333333', '+31611111111']);
  assert.equal(waitMinutes(list[0], NOW), 125);
  assert.equal(list[0].reason, 'bericht');
});

test('we answered last: waiting on the customer, not on us', () => {
  const [c] = queue({ threads: [thread({ waiting_since: null, last_outbound_at: ago(3), last_direction: 'out', last_author: 'kantoor@example.nl', unread: 0 })] });
  assert.equal(c.bucket, 'klant');
  assert.equal(c.preview.from, 'wij');
  assert.equal(c.waitingSince, null);
});

test('a form answered over WhatsApp is not still waiting', () => {
  const [c] = queue({
    threads: [
      thread({ channel: 'form', email: 'a@example.nl', waiting_since: ago(60), last_message_at: ago(60), last_inbound_at: ago(60) }),
      thread({ waiting_since: null, last_outbound_at: ago(20), last_message_at: ago(20), last_inbound_at: null, last_direction: 'out' }),
    ],
  });
  assert.equal(c.bucket, 'klant');
});

test('a closed thread is handled; a new message reopens it through the thread status', () => {
  const [closed] = queue({ threads: [thread({ status: 'closed' })] });
  assert.equal(closed.bucket, 'klaar');
  assert.equal(closed.expired, false);
});

test('calls: a failed call waits on us, a successful one does not, and neither after three days', () => {
  assert.equal(queue({ calls: [call()] })[0].bucket, 'wacht');
  assert.equal(queue({ calls: [call()] })[0].reason, 'gesprek');
  assert.equal(queue({ calls: [call({ outcome: 'success' })] })[0].bucket, 'klaar');
  assert.equal(queue({ calls: [call({ created_at: ago(4 * 24 * 60) })] })[0].bucket, 'klaar');
});

test('calls: handled through done_at, and answered by a later reply', () => {
  const key = 'p:+31622222222';
  assert.equal(queue({ calls: [call()], states: [state({ contact_key: key, done_at: ago(5) })] })[0].bucket, 'klaar');
  /* A newer call than the "handled" moment waits again. */
  assert.equal(queue({ calls: [call({ created_at: ago(2) })], states: [state({ contact_key: key, done_at: ago(5) })] })[0].bucket, 'wacht');
  const [c] = queue({
    calls: [call()],
    threads: [thread({ phone: '+31622222222', waiting_since: null, last_inbound_at: null, last_outbound_at: ago(10), last_direction: 'out' })],
  });
  assert.equal(c.bucket, 'klant');
});

test('snooze: parked until its time, back on top as a reminder, ended early by the customer', () => {
  const parked = queue({ threads: [thread()], states: [state({ snoozed_at: ago(5), snoozed_until: ago(-60) })] })[0];
  assert.equal(parked.bucket, 'snooze');
  assert.ok(parked.snoozedUntil);

  /* The customer wrote after the snooze was set: it no longer holds. */
  const woke = queue({ threads: [thread({ last_inbound_at: ago(2), waiting_since: ago(2) })], states: [state({ snoozed_at: ago(5), snoozed_until: ago(-60) })] })[0];
  assert.equal(woke.bucket, 'wacht');
  assert.equal(woke.snoozedUntil, null);

  /* We answered, snoozed, the time passed and the customer stayed silent: remind us. */
  const answered = thread({ waiting_since: null, last_inbound_at: ago(300), last_outbound_at: ago(240), last_direction: 'out' });
  const due = queue({ threads: [answered], states: [state({ snoozed_at: ago(200), snoozed_until: ago(30) })] })[0];
  assert.equal(due.bucket, 'wacht');
  assert.equal(due.reason, 'herinnering');
  assert.equal(waitMinutes(due, NOW), 30);

  /* A reply after the reminder clears it. */
  const replied = queue({ threads: [{ ...answered, last_outbound_at: ago(10) }], states: [state({ snoozed_at: ago(200), snoozed_until: ago(30) })] })[0];
  assert.equal(replied.bucket, 'klant');
});

test('state stored under any identifier counts, and the newest decision wins', () => {
  const [c] = queue({
    threads: [thread({ channel: 'form', email: 'a@example.nl' })],
    states: [
      state({ contact_key: 'e:a@example.nl', assigned_to: 'old', updated_at: ago(100) }),
      state({ contact_key: 'p:+31611111111', assigned_to: ME, updated_at: ago(1) }),
    ],
  });
  assert.equal(c.assignedTo, ME);
  assert.ok(inView(c, 'mijn', ME));
  assert.equal(inView(c, 'vrij', ME), false);
});

test('a message nobody answered for two weeks leaves the queue, marked as expired', () => {
  const old = ago(15 * 24 * 60);
  const [c] = queue({ threads: [thread({ waiting_since: old, last_inbound_at: old, last_message_at: old })] });
  assert.equal(c.bucket, 'klaar');
  assert.equal(c.expired, true);
});

test('lead, job and task: linked by thread, else by phone, else by e-mail', () => {
  const lead = (over) => ({ id: 'L1', name: 'Sanne de Vries', phone_e164: '+31611111111', email: null, brand: 'Volkswagen', model: 'Golf', year: 2019, kenteken: 'K-482-TB', service: 'Sleutel bijmaken', postcode: '3511', status: 'qualified', sale_price: null, quoted_price: 289, created_at: ago(500), ...over });
  const [c] = queue({
    threads: [thread()],
    leads: [lead(), lead({ id: 'L0', created_at: ago(5000), name: 'Oud' })],
    jobs: [{ id: 'J1', lead_id: 'L1', phone: null, scheduled_date: '2026-12-31', slot_start: '14:00:00', status: 'gepland', service_type: 'Sleutel', city: 'Utrecht' }, { id: 'J0', lead_id: 'L1', phone: null, scheduled_date: '2026-12-01', slot_start: null, status: 'geannuleerd', service_type: null, city: null }],
    tasks: [{ id: 'T2', lead_id: 'L1', description: 'Later', due_at: ago(-600) }, { id: 'T1', lead_id: 'L1', description: 'Prijs bevestigen', due_at: ago(-60) }],
  });
  assert.equal(c.name, 'Sanne de Vries');
  assert.equal(c.lead.id, 'L1');
  assert.equal(c.lead.car, 'Volkswagen Golf 2019');
  assert.equal(c.job.id, 'J1');
  assert.equal(c.job.slot, '14:00');
  assert.equal(c.task.id, 'T1');
  assert.equal(c.kind, 'leads');

  const byMail = queue({ threads: [thread({ channel: 'email', phone: null, email: 'x@example.nl' })], leads: [lead({ phone_e164: null, email: 'X@example.nl' })] })[0];
  assert.equal(byMail.lead.id, 'L1');
  const byThread = queue({ threads: [thread({ phone: '+31699999999', lead_id: 'L1' })], leads: [lead()] })[0];
  assert.equal(byThread.lead.id, 'L1');
});

test('suppliers and robots are kept out of the customer queue', () => {
  const [shop] = queue({ threads: [thread({ channel: 'email', phone: null, email: 'billing@shopify.com', subject: 'Your bill', last_body: 'Invoice' })] });
  assert.equal(shop.kind, 'systeem');
  assert.equal(inView(shop, 'wacht', ME), false);
  assert.ok(inView(shop, 'systeem', ME));
  const [order] = queue({ threads: [thread({ channel: 'email', phone: null, email: 'klant@example.nl', last_body: 'Waar blijft mijn bestelling #10432?' })] });
  assert.equal(order.kind, 'webshop');
  assert.ok(inView(order, 'wacht', ME));
});

test('wait pill: levels at the office promise of 15 minutes and at an hour', () => {
  assert.equal(waitLevel(null), 'ok');
  assert.equal(waitLevel(14), 'ok');
  assert.equal(waitLevel(15), 'warn');
  assert.equal(waitLevel(60), 'crit');
  assert.equal(formatWait(0), 'nu');
  assert.equal(formatWait(14), '14 m');
  assert.equal(formatWait(125), '2 u 05');
  assert.equal(formatWait(120), '2 u');
  assert.equal(formatWait(26 * 60), '1 d');
});

test('WhatsApp window: 24 hours after the customer last wrote', () => {
  assert.equal(whatsappWindowMinutes(null, NOW), 0);
  assert.equal(whatsappWindowMinutes(ago(60), NOW), 23 * 60);
  assert.equal(whatsappWindowMinutes(ago(25 * 60), NOW), 0);
});

test('snooze presets are Amsterdam office times', () => {
  /* 25 Dec 2026 12:00 UTC is Friday 13:00 in Amsterdam (winter, UTC+1). */
  assert.equal(snoozeUntil('1u', NOW), '2026-12-25T13:00:00.000Z');
  assert.equal(snoozeUntil('vanmiddag', NOW), '2026-12-25T13:00:00.000Z');
  assert.equal(snoozeUntil('morgen', NOW), '2026-12-26T08:00:00.000Z');
  assert.equal(snoozeUntil('week', NOW), '2026-12-28T08:00:00.000Z');
  /* Summer time (UTC+2): Monday 6 July 2026 16:30 Amsterdam; "vanmiddag" is three hours on, next week is the following Monday. */
  const summer = Date.parse('2026-07-06T14:30:00Z');
  assert.equal(snoozeUntil('vanmiddag', summer), '2026-07-06T17:00:00.000Z');
  assert.equal(snoozeUntil('morgen', summer), '2026-07-07T07:00:00.000Z');
  assert.equal(snoozeUntil('week', summer), '2026-07-13T07:00:00.000Z');
});

test('chatbot conversations keep their own channel and are found under Alle gesprekken', () => {
  const [web] = queue({ calls: [call({ channel: 'webchat', phone: null, outcome: 'success', id: 'web1' })] });
  assert.equal(web.lastChannel, 'webchat');
  /* The assistant finished it: nobody waits, so it is not in the queue, but it is not lost. */
  assert.equal(web.bucket, 'klaar');
  assert.equal(inView(web, 'wacht', ME), false);
  assert.ok(inView(web, 'alles', ME));
  /* ...and it waits to be looked at once, in its own view, until someone handles it. */
  assert.equal(web.review, true);
  assert.ok(inView(web, 'nakijken', ME));
  assert.equal(inView(web, 'klaar', ME), false);
  const [seen] = queue({ calls: [call({ channel: 'webchat', phone: null, outcome: 'success', id: 'web2' })], states: [state({ contact_key: 'c:web2', done_at: ago(1) })] });
  assert.equal(seen.review, false);
  assert.ok(inView(seen, 'klaar', ME));
  const [old] = queue({ calls: [call({ outcome: 'success', created_at: ago(4 * 24 * 60) })] });
  assert.equal(old.review, false, 'after three days it is history, not a task');

  const [bot] = queue({ calls: [call({ channel: 'whatsapp', outcome: 'unknown' })] });
  assert.equal(bot.lastChannel, 'wabot', 'the WhatsApp chatbot is not the WhatsApp inbox');
  assert.equal(bot.bucket, 'wacht');
  /* Suppliers stay out of the customer views, also out of "everything". */
  const [shop] = queue({ threads: [thread({ channel: 'email', phone: null, email: 'billing@shopify.com' })] });
  assert.equal(inView(shop, 'alles', ME), false);
});

test('a reply that failed to send does not answer a message on another channel (0181 answered_at)', () => {
  const form = thread({ channel: 'form', email: 'a@example.nl', waiting_since: ago(60), last_message_at: ago(60), last_inbound_at: ago(60), answered_at: null });
  const failed = thread({ waiting_since: null, last_inbound_at: null, last_outbound_at: ago(20), last_message_at: ago(20), last_direction: 'out', last_status: 'failed', answered_at: null });
  const [c] = queue({ threads: [form, failed] });
  assert.equal(c.bucket, 'wacht');
  assert.equal(waitMinutes(c, NOW), 60);
  /* The same send, arrived: answered. */
  assert.equal(queue({ threads: [form, { ...failed, last_status: 'sent', answered_at: ago(20) }] })[0].bucket, 'klant');
  /* A failed send after an unfinished call leaves the call waiting too. */
  const [called] = queue({ calls: [call({ phone: '+31611111111' })], threads: [{ ...failed, phone: '+31611111111' }] });
  assert.equal(called.bucket, 'wacht');
});
