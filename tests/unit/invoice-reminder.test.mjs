// Betalingsherinneringen: welke stap, mag hij weg, en wat staat er in de mail
// (src/lib/invoiceReminder.ts). Puur: geen database, geen Next.
//   node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REMINDER_STEPS, daysOverdue, invoicesDueReminder, nextReminderStep, reminderAmount,
  reminderLabel, reminderMail, reminderOpen, reminderProblem,
} from '../../src/lib/invoiceReminder.ts';

/** Een verzonden factuur van € 121 die op 2026-12-01 verviel. */
const sentInvoice = (extra = {}) => ({
  invoice_number: 'I-00042', issue_date: '2026-11-17', due_date: '2026-12-01', total: '121.00',
  status: 'verzonden', biller_name: 'Test Winkel', biller_iban: 'NL02ABNA0123456789', biller_phone: '020 1234567',
  client_name: 'Jan Jansen', ...extra,
});

const TODAY = '2026-12-11'; // tien dagen te laat
const NOW = Date.parse('2026-12-11T09:00:00Z');
const OLD = '2026-12-05T09:00:00Z';

test('de stap volgt uit wat er al verstuurd is, en stopt na de laatste aanmaning', () => {
  assert.equal(nextReminderStep(0), 1);
  assert.equal(nextReminderStep(1), 2);
  assert.equal(nextReminderStep(2), 3);
  assert.equal(nextReminderStep(REMINDER_STEPS), null);
  assert.deepEqual([1, 2, 3].map(reminderLabel), ['Betalingsherinnering', 'Tweede herinnering', 'Laatste aanmaning']);
});

test('dagen te laat komt van de eigen vervaldatum, anders van factuurdatum + 14', () => {
  assert.equal(daysOverdue(sentInvoice(), TODAY), 10);
  assert.equal(daysOverdue(sentInvoice({ due_date: null }), TODAY), 10); // 17-11 + 14 = 01-12
  assert.equal(daysOverdue(sentInvoice({ due_date: '2026-12-20' }), TODAY), -9);
});

test('een herinnering mag op een vervallen, openstaande factuur', () => {
  assert.equal(reminderProblem(sentInvoice(), [], { today: TODAY, now: NOW }), null);
});

test('concept, creditfactuur, betaald, een vierde en binnen 24 uur worden geweigerd', () => {
  const no = (invoice, sent = [], options = {}) => reminderProblem(invoice, sent, { today: TODAY, now: NOW, ...options });
  assert.match(no(sentInvoice({ status: 'concept', invoice_number: null })), /concept/i);
  assert.match(no(sentInvoice({ credit_of_invoice_id: 'x' })), /creditfactuur/i);
  assert.match(no(sentInvoice({ status: 'betaald' })), /niet meer open/i);
  assert.match(no(sentInvoice(), [1, 2, 3].map((step) => ({ step, sent_at: OLD }))), /al 3 herinneringen/i);
  assert.match(no(sentInvoice(), [{ step: 1, sent_at: '2026-12-11T08:00:00Z' }]), /24 uur/);
  // Niet vervallen: alleen met het vinkje "toch sturen".
  const early = sentInvoice({ due_date: '2026-12-20' });
  assert.match(no(early), /vervalt pas over 9 dagen/);
  assert.equal(no(early, [], { force: true }), null);
});

test('op KeyForCars beslist de openstaande post, niet de status', () => {
  // Grootboek zegt betaald terwijl de status achterloopt.
  assert.equal(reminderOpen(sentInvoice({ open_cents: 0 })), false);
  assert.match(reminderProblem(sentInvoice({ open_cents: 0 }), [], { today: TODAY, now: NOW }), /niet meer open/i);
  // Deels betaald: nog € 21 open, en dat is het bedrag in de brief.
  assert.equal(reminderOpen(sentInvoice({ open_cents: 2100 })), true);
  assert.equal(reminderAmount(sentInvoice({ open_cents: 2100 })), 21);
  assert.equal(reminderAmount(sentInvoice()), 121);
  // Zonder grootboek telt de status.
  assert.equal(reminderOpen(sentInvoice({ status: 'betaald' })), false);
  assert.equal(reminderOpen(sentInvoice()), true);
});

test('de brief noemt nummer, bedrag, vervaldatum, dagen te laat, IBAN en o.v.v.', () => {
  for (const step of [1, 2, 3]) {
    const { subject, text } = reminderMail(sentInvoice(), step, TODAY);
    assert.ok(subject.startsWith(reminderLabel(step)), subject);
    assert.match(subject, /I-00042/);
    assert.match(text, /I-00042/);
    assert.match(text, /€\s121,00/); // Intl zet er een harde ruimte tussen
    assert.match(text, /1 december 2026/);
    assert.match(text, /10 dagen te laat/);
    assert.match(text, /NL02ABNA0123456789/);
    assert.match(text, /onder vermelding van I-00042/);
    assert.match(text, /Beste Jan Jansen/);
  }
});

test('stap 1 is vriendelijk, stap 3 noemt het incassotraject', () => {
  const [one, two, three] = [1, 2, 3].map((step) => reminderMail(sentInvoice(), step, TODAY).text);
  assert.match(one, /aan uw aandacht ontsnapt/);
  assert.doesNotMatch(one, /incasso/i);
  assert.match(two, /eerder een betalingsherinnering/);
  assert.doesNotMatch(two, /incasso/i);
  assert.match(three, /laatste aanmaning/i);
  assert.match(three, /incassobureau/);
  assert.match(three, /wettelijke rente/);
});

test('één dag te laat is enkelvoud, een factuur die vandaag vervalt zegt dat', () => {
  assert.match(reminderMail(sentInvoice({ due_date: '2026-12-10' }), 1, TODAY).text, /\(1 dag te laat\)/);
  assert.match(reminderMail(sentInvoice({ due_date: TODAY }), 1, TODAY).text, /\(vervalt vandaag\)/);
});

test('de cron-vraag: welke facturen verdienen vandaag welke stap', () => {
  const rows = [
    { ...sentInvoice({ invoice_number: 'I-1' }), reminders: [] },                                  // 10 dagen te laat, stap 1
    { ...sentInvoice({ invoice_number: 'I-2' }), reminders: [{ step: 1, sent_at: OLD }] },          // stap 2 mag vanaf 7 dagen
    { ...sentInvoice({ invoice_number: 'I-3' }), reminders: [{ step: 1, sent_at: OLD }, { step: 2, sent_at: OLD }] }, // stap 3 pas vanaf 14
    { ...sentInvoice({ invoice_number: 'I-4', due_date: '2026-12-20' }), reminders: [] },           // nog niet vervallen
    { ...sentInvoice({ invoice_number: 'I-5', status: 'betaald' }), reminders: [] },
    { ...sentInvoice({ invoice_number: 'I-6' }), reminders: [{ step: 1, sent_at: '2026-12-11T08:00:00Z' }] }, // net gestuurd
  ];
  const due = invoicesDueReminder(rows, { today: TODAY, now: NOW });
  assert.deepEqual(due.map((d) => [d.invoice.invoice_number, d.step]), [['I-1', 1], ['I-2', 2]]);
});
