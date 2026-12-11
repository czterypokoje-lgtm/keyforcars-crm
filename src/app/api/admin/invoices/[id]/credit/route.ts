import { NextResponse } from 'next/server';
import { requireOfficeUserApi } from '@/lib/crmSession';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { IS_KEYFORCARS } from '@/config/install';

export const dynamic = 'force-dynamic';

/**
 * Creditfactuur: reverse a sent or paid invoice with a second document instead of
 * editing or deleting the first one (DELETE on this invoice refuses for the same
 * reason — the number series must stay gap-free, AWR art. 52).
 *
 * The new row is the original with every amount negated, status 'verzonden' at once
 * so migration 0154 draws it a number, and credit_of_invoice_id pointing back. The
 * KeyForCars ledger side is not done here but in the kfc_post_invoice trigger (0155):
 * a credit_note allocated to the original invoice's entry, whatever writes the row.
 *
 * Office only — crediting money back is not a monteur's call.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The header fields copied over verbatim: who billed whom. */
const COPY = [
  'biller_name', 'biller_street', 'biller_postcode', 'biller_city', 'biller_country',
  'biller_email', 'biller_phone', 'biller_kvk', 'biller_btw', 'biller_iban',
  'client_name', 'client_street', 'client_postcode', 'client_city', 'client_country',
  'client_email', 'client_phone', 'client_btw',
] as const;

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { user, response } = await requireOfficeUserApi();
  if (response) return response;

  const { id } = await params;
  if (!UUID.test(id)) {
    return NextResponse.json({ error: 'Ongeldig factuur-id' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const { data: invoice, error } = await supabase.from('sales_invoices').select('*').eq('id', id).maybeSingle();
  if (error) return NextResponse.json({ error: `Factuur ophalen mislukt: ${error.message}` }, { status: 500 });
  if (!invoice) return NextResponse.json({ error: 'Factuur niet gevonden' }, { status: 404 });

  if (invoice.status === 'concept') {
    return NextResponse.json(
      { error: 'Een concept wordt aangepast of verwijderd, niet gecrediteerd.' },
      { status: 409 }
    );
  }
  if (invoice.credit_of_invoice_id) {
    return NextResponse.json({ error: 'Dit is zelf een creditfactuur.' }, { status: 409 });
  }

  const { data: already, error: alreadyError } = await supabase
    .from('sales_invoices')
    .select('invoice_number')
    .eq('credit_of_invoice_id', id)
    .limit(1)
    .maybeSingle();
  if (alreadyError && /credit_of_invoice_id/.test(alreadyError.message)) {
    return NextResponse.json({ error: 'Voer supabase/migrations/0155_sales_credit_invoice.sql uit.' }, { status: 500 });
  }
  if (already) {
    return NextResponse.json(
      { error: `Factuur ${invoice.invoice_number} is al gecrediteerd met ${already.invoice_number ?? 'een creditfactuur'}.` },
      { status: 409 }
    );
  }

  const { data: lines, error: lineError } = await supabase
    .from('sales_invoice_lines')
    .select('line_no, description, quantity, unit_price, discount, vat_rate')
    .eq('invoice_id', id)
    .order('line_no');
  if (lineError) return NextResponse.json({ error: `Regels ophalen mislukt: ${lineError.message}` }, { status: 500 });
  if (!lines?.length) {
    return NextResponse.json({ error: 'Deze factuur heeft geen regels om te crediteren.' }, { status: 409 });
  }

  const header: Record<string, unknown> = {
    ...Object.fromEntries(COPY.map((key) => [key, invoice[key] ?? null])),
    // customer_id exists only where migration 0093 ran (KeyForCars); the ledger hangs on it.
    ...(IS_KEYFORCARS ? { customer_id: invoice.customer_id ?? null } : {}),
    notes: `Creditfactuur voor factuur ${invoice.invoice_number ?? ''}`.trimEnd(),
    credit_applied: -(Number(invoice.credit_applied) || 0),
    subtotal: -Number(invoice.subtotal),
    vat_total: -Number(invoice.vat_total),
    total: -Number(invoice.total),
    /* Not a concept: a creditfactuur is issued the moment it is made, and 0154 numbers it here. */
    status: 'verzonden',
    credit_of_invoice_id: id,
    created_by: user.id,
  };

  const { data: credit, error: insertError } = await supabase
    .from('sales_invoices')
    .insert(header)
    .select('id, invoice_number')
    .single();

  if (insertError || !credit) {
    return NextResponse.json(
      {
        error: /credit_of_invoice_id/.test(insertError?.message ?? '')
          ? 'Voer supabase/migrations/0155_sales_credit_invoice.sql uit.'
          : `Creditfactuur maken mislukt: ${insertError?.message ?? 'onbekend'}`,
      },
      { status: 500 }
    );
  }

  /* The lines mirrored: quantity stays positive (sales_invoice_lines checks it > 0),
     price and discount flip sign — the same shape the kassa's retourbon uses (0136). */
  const { error: copyError } = await supabase.from('sales_invoice_lines').insert(
    lines.map((line, index) => ({
      invoice_id: credit.id,
      line_no: index,
      description: line.description,
      quantity: line.quantity,
      unit_price: -Number(line.unit_price),
      discount: -(Number(line.discount) || 0),
      vat_rate: line.vat_rate,
    }))
  );

  if (copyError) {
    return NextResponse.json(
      { error: `Creditfactuur ${credit.invoice_number} aangemaakt, maar regels kopiëren mislukte: ${copyError.message}` },
      { status: 500 }
    );
  }

  return NextResponse.json({ id: credit.id, invoiceNumber: credit.invoice_number }, { status: 201 });
}
