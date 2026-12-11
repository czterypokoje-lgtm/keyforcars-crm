import { NextResponse } from 'next/server';
import { getCrmUser, CRM_ROLES } from '@/lib/crmSession';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { createSalesInvoice, text } from '@/lib/salesInvoiceCreate';

export const dynamic = 'force-dynamic';

/**
 * Create a sales invoice — the one a monteur or the office sends to a klant,
 * not the purchase invoices in /api/admin/invoice (singular).
 *
 * Any signed-in CRM role may post one; RLS on sales_invoices is what actually
 * decides whose invoice this becomes visible to afterwards. The totals and the
 * row itself are built by src/lib/salesInvoiceCreate.ts (createSalesInvoice),
 * shared with the Teamassistent's create_invoice_concept proposal — never
 * trusted from a client-supplied total here or there.
 */

export async function POST(request: Request) {
  const user = await getCrmUser();
  if (!user || !user.role || !CRM_ROLES.includes(user.role)) {
    return NextResponse.json({ error: 'Niet ingelogd' }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Ongeldige aanvraag' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const result = await createSalesInvoice(body, user, supabase);
  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  /*
   * Remember what this user typed, so the next invoice starts from it: the
   * Van block and the payment term. Best effort — a missing table (0144 not
   * run yet) must never fail a saved invoice.
   */
  const termsDays = Number.isInteger(body.terms_days) && (body.terms_days as number) >= 0 && (body.terms_days as number) <= 180 ? (body.terms_days as number) : null;
  await supabase.from('crm_user_prefs').upsert({
    user_id: user.id,
    invoice_from: {
      name: text(body.biller_name, 200), street: text(body.biller_street, 200), postcode: text(body.biller_postcode, 20), city: text(body.biller_city, 100),
      email: text(body.biller_email, 200), phone: text(body.biller_phone, 40), kvk: text(body.biller_kvk, 40), btw: text(body.biller_btw, 40), iban: text(body.biller_iban, 40),
      website: text(body.biller_website, 200), accountName: text(body.biller_account_name, 200),
    },
    ...(termsDays !== null ? { invoice_terms_days: termsDays } : {}),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id' }).then(({ error: prefError }) => { if (prefError && !/does not exist|relation|schema cache/i.test(prefError.message)) console.error('Invoice prefs not stored', prefError.message); });

  return NextResponse.json({ id: result.id, invoiceNumber: result.invoiceNumber }, { status: 201 });
}
