import { NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { requireOfficeUserApi } from '@/lib/crmSession';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { buildInvoicePdf, type PdfInvoice, type PdfLine } from '@/lib/opsInvoicePdf';
import { sendMail } from '@/lib/email';
import { IS_KEYFORCARS } from '@/config/install';
import { SITE_CONFIG } from '@/config/site.config';
import { nextReminderStep, reminderMail, reminderProblem, type ReminderInvoice, type SentReminder } from '@/lib/invoiceReminder';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Betalingsherinnering: dezelfde definitieve pdf als /send (geen conceptstempel),
 * met een andere brief eromheen — stap 1 vriendelijk, 2 dringender, 3 de laatste
 * aanmaning met een regel over het incassotraject. Welke stap, en of hij mag, komt
 * uit src/lib/invoiceReminder.ts; wat eruit ging wordt vastgelegd in
 * sales_invoice_reminders (0160), want daar wordt de volgende stap weer uit afgeleid.
 *
 * Kantoor only: aanmanen is geen keuze van een monteur. Niets automatisch — deze
 * route wordt door een mens aangeklikt.
 *
 * Body (optioneel): { force: true } is het vinkje "toch sturen" voor een factuur die
 * nog niet vervallen is. De andere weigeringen (concept, credit, niet meer open, een
 * vierde, binnen 24 uur) zijn niet te overrulen.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { user, response } = await requireOfficeUserApi();
  if (response) return response;

  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'Ongeldig factuur-id' }, { status: 400 });
  const body = (await request.json().catch(() => null)) as { force?: boolean } | null;

  const supabase = await createSupabaseServerClient();
  const [{ data: invoice, error }, { data: lines }, sentRead] = await Promise.all([
    supabase.from('sales_invoices').select('*').eq('id', id).maybeSingle(),
    supabase.from('sales_invoice_lines').select('description, quantity, unit_price, vat_rate').eq('invoice_id', id).order('line_no'),
    supabase.from('sales_invoice_reminders').select('step, sent_at').eq('invoice_id', id).order('sent_at'),
  ]);
  if (error || !invoice) return NextResponse.json({ error: 'Factuur niet gevonden' }, { status: 404 });
  if (sentRead.error) {
    return NextResponse.json({
      error: /sales_invoice_reminders/.test(sentRead.error.message)
        ? 'Voer supabase/migrations/0160_sales_invoice_reminders.sql uit.'
        : `Herinneringen ophalen mislukt: ${sentRead.error.message}`,
    }, { status: 500 });
  }
  const sent = (sentRead.data ?? []) as SentReminder[];

  const to = typeof invoice.client_email === 'string' ? invoice.client_email.trim() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) {
    return NextResponse.json({ error: 'De klant heeft geen geldig e-mailadres op de factuur.' }, { status: 400 });
  }

  /*
   * "Openstaand" is op KeyForCars de openstaande post, niet de status: een factuur die
   * deels is betaald of met een creditnota is verrekend staat nog op 'verzonden'.
   * kfc_invoice_open is voor `authenticated` dichtgezet (0093), vandaar de admin-client.
   */
  let openCents: number | null = null;
  if (IS_KEYFORCARS && invoice.customer_id) {
    const { data: open } = await createSupabaseAdminClient()
      .from('kfc_invoice_open').select('open_cents').eq('sales_invoice_id', id).maybeSingle();
    if (open) openCents = Number(open.open_cents);
  }

  const reminder = { ...invoice, open_cents: openCents } as ReminderInvoice;
  const step = nextReminderStep(sent.length);
  const problem = reminderProblem(reminder, sent, { step, force: !!body?.force });
  if (problem || step == null) return NextResponse.json({ error: problem ?? 'Geen herinnering mogelijk.' }, { status: 409 });

  const logoPng = IS_KEYFORCARS ? null : await readFile(path.join(process.cwd(), 'public', 'logo.png')).catch(() => null);
  const pdf = await buildInvoicePdf(invoice as unknown as PdfInvoice, (lines ?? []) as unknown as PdfLine[], { draft: false, logoPng });
  const { subject, text } = reminderMail(reminder, step);

  const mailed = await sendMail({
    to,
    subject,
    text,
    replyTo: invoice.biller_email || SITE_CONFIG.email,
    attachments: [{ filename: `Factuur-${invoice.invoice_number}.pdf`, content: Buffer.from(pdf).toString('base64') }],
  });
  if (!mailed) {
    return NextResponse.json({
      error: 'De herinnering is niet verstuurd. Controleer RESEND_API_KEY en het afzenderadres en probeer opnieuw.',
    }, { status: 502 });
  }

  const { error: logError } = await supabase.from('sales_invoice_reminders')
    .insert({ invoice_id: id, step, sent_to: to, subject, sent_by: user.id });
  if (logError) {
    // De klant heeft de mail; dat de volgende stap nu niet klopt moet iemand weten.
    return NextResponse.json({
      error: `${subject} is verstuurd naar ${to}, maar niet vastgelegd: ${logError.message}`,
    }, { status: 500 });
  }

  return NextResponse.json({ sent: true, to, step, subject });
}
