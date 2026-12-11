import { requireOfficeUserApi } from '@/lib/crmSession';
import { WAREHOUSE, BRAND, IS_KEYFORCARS } from '@/config/install';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { SITE_CONFIG } from '@/config/site.config';
import { getShopOrder } from '@/lib/kfcOrders';
import { orderInvoiceRefusal, shopOrderInvoice } from '@/lib/kfcOrderInvoice';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/*
 * "Factuur maken" on a webshop order: one concept verkoopfactuur, linked to
 * the order by sales_invoices.shop_order_id (migration 0161).
 *
 * The lines and the totals come from src/lib/kfcOrderInvoice.ts; the header is
 * inserted here with the same rounding as /api/admin/invoices (that route has
 * no shared function to call — see the report). Concept, so it has no number
 * yet (0154) and does not touch the customer ledger (0155).
 */

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* Same fallback as /api/admin/invoices: the company's own details, never the other install's. */
const BILLER = IS_KEYFORCARS
  ? { fullName: BRAND.name, email: null, phone: null, kvk: null, btw: null, iban: null }
  : SITE_CONFIG;

export async function POST(request: Request) {
  if (!WAREHOUSE || CRM_PREVIEW) return reply({}, 404);
  const { user, response } = await requireOfficeUserApi();
  if (response) return response;

  const input = await request.json().catch(() => null);
  const orderId = input && typeof input === 'object' ? (input as { order_id?: unknown }).order_id : null;
  if (typeof orderId !== 'string' || !uuid.test(orderId)) return reply({ error: 'Ongeldige bestelling.' }, 400);

  const order = await getShopOrder(orderId);
  if (!order) return reply({ error: 'Bestelling niet gevonden.' }, 404);
  const refusal = orderInvoiceRefusal(order);
  if (refusal) return reply({ error: refusal }, 409);

  const supabase = await createSupabaseServerClient();
  const existing = await supabase.from('sales_invoices')
    .select('id, invoice_number').eq('shop_order_id', orderId).is('credit_of_invoice_id', null).maybeSingle();
  if (existing.error) {
    return reply({ error: /shop_order_id/.test(existing.error.message)
      ? 'Voer supabase/migrations/0161_invoice_from_shop_order.sql uit.'
      : `Factuur zoeken mislukt: ${existing.error.message}` }, 500);
  }
  if (existing.data) {
    return reply({ error: `Er is al een factuur voor deze bestelling: ${existing.data.invoice_number ?? 'concept'}.`, id: existing.data.id }, 409);
  }

  const draft = shopOrderInvoice(order);
  const { lines, ...client } = draft;
  const invoice = await supabase.from('sales_invoices').insert({
    ...client,
    biller_name: BILLER.fullName,
    biller_email: BILLER.email,
    biller_phone: BILLER.phone,
    biller_kvk: BILLER.kvk,
    biller_btw: BILLER.btw,
    biller_iban: BILLER.iban,
    shop_order_id: orderId,
    created_by: user.id,
  }).select('id, invoice_number').single();

  if (invoice.error || !invoice.data) {
    const message = invoice.error?.message ?? 'onbekend';
    // The unique index of 0161 is the backstop for two clicks in the same second.
    if (invoice.error?.code === '23505') return reply({ error: 'Er is al een factuur voor deze bestelling.' }, 409);
    return reply({ error: /shop_order_id/.test(message)
      ? 'Voer supabase/migrations/0161_invoice_from_shop_order.sql uit.'
      : `Factuur opslaan mislukt: ${message}` }, 500);
  }

  const lineError = (await supabase.from('sales_invoice_lines').insert(
    lines.map((line, index) => ({
      invoice_id: invoice.data.id,
      line_no: index,
      description: line.description,
      quantity: line.quantity,
      unit_price: line.unit_price,
      discount: line.discount,
      vat_rate: line.vat_rate,
    }))
  )).error;
  if (lineError) {
    // An empty header is worse than none: the office would see a €0 concept it cannot explain.
    await supabase.from('sales_invoices').delete().eq('id', invoice.data.id);
    return reply({ error: `Factuurregels opslaan mislukt: ${lineError.message}` }, 500);
  }

  return reply({ id: invoice.data.id, invoiceNumber: invoice.data.invoice_number }, 201);
}
