import { invoiceDay, invoiceDueDateOf, invoiceDueDay, invoiceToday } from './invoiceDue.ts';

/**
 * Betalingsherinneringen voor een verkoopfactuur: welke stap aan de beurt is,
 * of hij verstuurd mag worden, en de Nederlandse tekst die de klant krijgt.
 *
 * Puur — geen database, geen Next — zodat de route, het factuurscherm, de
 * lijst en een latere cron het over dezelfde stap en dezelfde woorden eens
 * zijn. De cron bestaat nog niet; invoicesDueReminder() is wat hij nodig
 * heeft: een gewone array rijen in, de rijen met hun stap eruit.
 */

export const REMINDER_STEPS = 3;

/** Dagen ná de vervaldatum waarop stap 1/2/3 aan de beurt is. Alleen voor een cron: het kantoor stuurt wanneer het wil. */
export const REMINDER_AFTER_DAYS = [0, 7, 14] as const;

/** Twee herinneringen binnen een dag is een dubbelklik, geen escalatie. */
export const REMINDER_REPEAT_MS = 86_400_000;

const REMINDER_LABELS = ['Betalingsherinnering', 'Tweede herinnering', 'Laatste aanmaning'];
export const reminderLabel = (step: number) => REMINDER_LABELS[step - 1] ?? `Herinnering ${step}`;

const MONEY = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
const DATE = new Intl.DateTimeFormat('nl-NL', { dateStyle: 'long', timeZone: 'UTC' });

export interface ReminderInvoice {
  invoice_number?: string | null;
  issue_date: string;
  due_date?: string | null;
  total: number | string;
  status: 'concept' | 'verzonden' | 'betaald';
  /** Gezet op een creditfactuur (0155): die wordt nooit aangemaand. */
  credit_of_invoice_id?: string | null;
  biller_name?: string | null;
  biller_iban?: string | null;
  biller_phone?: string | null;
  client_name?: string | null;
  /**
   * Openstaand bedrag in centen uit het grootboek (kfc_invoice_open), als de factuur
   * op een klantrekening hangt. Laat weg waar dat grootboek niet bestaat: dan telt
   * alleen de status.
   */
  open_cents?: number | null;
}

export interface SentReminder { step: number; sent_at: string }

/** Staat er nog iets open? Het grootboek weet het beter dan de status; zonder grootboek is de status alles. */
export const reminderOpen = (invoice: ReminderInvoice) =>
  typeof invoice.open_cents === 'number' ? invoice.open_cents > 0 : invoice.status !== 'betaald';

/** Het bedrag waar de herinnering over gaat: wat er nog openstaat, anders het factuurtotaal. */
export const reminderAmount = (invoice: ReminderInvoice) =>
  typeof invoice.open_cents === 'number' ? invoice.open_cents / 100 : Number(invoice.total) || 0;

/** Dagen te laat; negatief als de factuur nog niet vervallen is. */
export const daysOverdue = (invoice: ReminderInvoice, today = invoiceToday()) =>
  invoiceDay(today) - invoiceDueDay(invoice);

/** Welke stap nu aan de beurt is, afgeleid uit wat er al verstuurd is. Null na de laatste aanmaning. */
export const nextReminderStep = (sentCount: number) =>
  sentCount >= REMINDER_STEPS ? null : sentCount + 1;

/**
 * Waarom deze herinnering niet weg mag, in de woorden die het kantoor leest — of
 * null als hij weg mag. `force` is het vinkje "toch sturen" voor een factuur die
 * nog niet vervallen is; de andere weigeringen zijn niet te overrulen.
 *
 * De 24-uursregel kijkt naar de laatste herinnering van welke stap ook, niet alleen
 * naar deze stap: twee keer klikken stuurt anders stap 1 en stap 2 achter elkaar.
 */
export function reminderProblem(
  invoice: ReminderInvoice,
  sent: SentReminder[],
  options: { step?: number | null; today?: string; force?: boolean; now?: number } = {},
): string | null {
  const { today = invoiceToday(), force = false, now = Date.now() } = options;
  const step = options.step ?? nextReminderStep(sent.length);

  if (invoice.status === 'concept' || !invoice.invoice_number) return 'Een concept heeft nog geen nummer: verstuur de factuur eerst.';
  if (invoice.credit_of_invoice_id) return 'Een creditfactuur wordt niet aangemaand.';
  if (!reminderOpen(invoice)) return 'Deze factuur staat niet meer open.';
  if (step == null || step > REMINDER_STEPS) return `Er zijn al ${REMINDER_STEPS} herinneringen verstuurd; een vierde voegt niets toe.`;

  const late = daysOverdue(invoice, today);
  if (late < 0 && !force) return `Deze factuur vervalt pas over ${-late} ${-late === 1 ? 'dag' : 'dagen'}.`;

  const recent = sent.find((r) => now - Date.parse(r.sent_at) < REMINDER_REPEAT_MS);
  if (recent) return `${reminderLabel(recent.step)} is minder dan 24 uur geleden verstuurd.`;

  return null;
}

/** Subject en platte tekst van de mail aan de klant — altijd Nederlands, wat de interfacetaal ook is. */
export function reminderMail(invoice: ReminderInvoice, step: number, today = invoiceToday()) {
  const number = invoice.invoice_number ?? '';
  const biller = invoice.biller_name ?? '';
  const amount = MONEY.format(reminderAmount(invoice));
  const late = daysOverdue(invoice, today);
  const when = late > 0 ? `${late} ${late === 1 ? 'dag' : 'dagen'} te laat` : late === 0 ? 'vervalt vandaag' : `vervalt over ${-late} ${-late === 1 ? 'dag' : 'dagen'}`;

  const opening = step === 1
    ? `Volgens onze administratie is factuur ${number} nog niet betaald. Mogelijk is het aan uw aandacht ontsnapt.`
    : step === 2
      ? `Wij stuurden u eerder een betalingsherinnering voor factuur ${number}. Het bedrag staat nog steeds open.`
      : `Ondanks onze eerdere herinneringen is factuur ${number} nog niet betaald. Dit is de laatste aanmaning.`;

  const parts = [
    `Beste ${String(invoice.client_name ?? '').trim() || 'klant'},`,
    opening,
    [`Factuurnummer: ${number}`, `Vervaldatum: ${DATE.format(invoiceDueDateOf(invoice))} (${when})`, `Openstaand bedrag: ${amount}`].join('\n'),
    `Wij verzoeken u ${amount} over te maken${invoice.biller_iban ? ` op IBAN ${invoice.biller_iban}` : ''} t.n.v. ${biller}, onder vermelding van ${number}. De factuur zit nogmaals als pdf in de bijlage.`,
  ];

  if (step === REMINDER_STEPS) {
    parts.push('Blijft betaling uit, dan dragen wij de vordering over aan een incassobureau. De wettelijke rente en de incassokosten komen dan voor uw rekening.');
  }

  parts.push(`Is de betaling inmiddels onderweg, of klopt er iets niet aan deze factuur? Antwoord op deze e-mail${invoice.biller_phone ? ` of bel ${invoice.biller_phone}` : ''}.`);
  parts.push(`Met vriendelijke groet,\n${biller}`);

  return { subject: `${reminderLabel(step)} factuur ${number}`, text: parts.join('\n\n') };
}

/**
 * Welke facturen vandaag een herinnering verdienen, met de stap die ze krijgen.
 * Voor een latere cron: gewone array in, niets eruit dat de database kent.
 */
export function invoicesDueReminder<T extends ReminderInvoice & { reminders?: SentReminder[] }>(
  rows: T[],
  options: { today?: string; now?: number } = {},
): { invoice: T; step: number }[] {
  const { today = invoiceToday(), now = Date.now() } = options;
  const due: { invoice: T; step: number }[] = [];
  for (const invoice of rows) {
    const sent = invoice.reminders ?? [];
    const step = nextReminderStep(sent.length);
    if (step == null) continue;
    if (reminderProblem(invoice, sent, { step, today, now })) continue;
    if (daysOverdue(invoice, today) < REMINDER_AFTER_DAYS[step - 1]) continue;
    due.push({ invoice, step });
  }
  return due;
}
