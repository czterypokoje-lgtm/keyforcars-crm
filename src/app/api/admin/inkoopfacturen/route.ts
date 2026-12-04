import { WAREHOUSE } from '@/config/install';
import { CRM_PREVIEW } from '@/lib/supabase/env';
import { requireOfficeUserApi } from '@/lib/crmSession';
import { StockError } from '@/lib/kfcInventory';
import { rateFor } from '@/lib/kfcFx';
import { billableOrderLines, cancelPurchaseInvoice, chargeTargets, confirmPurchaseInvoice, getPurchaseInvoice, listPurchaseInvoices, savePurchaseInvoice } from '@/lib/kfcPurchaseInvoices';

export const runtime = 'nodejs';

/**
 * Purchase invoices with lines (0149): office only, everything here carries prices.
 * GET ?id=<invoice> one invoice with its three-way match; ?orderlines=<supplier> what that
 * supplier can still bill; ?rate=USD&date=2026-11-20 the ECB rate for that day (0150; { rate: null }
 * when there is none); ?targets=1 confirmed invoices of the last 120 days with goods lines, which a
 * cost invoice can be spread over; otherwise the list (?supplier=<id> narrows it).
 * POST save (draft), confirm (book: retry-safe, a confirmed invoice answers "already"), cancel.
 */
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const text = (value: unknown) => (typeof value === 'string' ? value : null);

async function gate() {
  if (!WAREHOUSE || CRM_PREVIEW) return { user: undefined, response: reply({}, 404) };
  return requireOfficeUserApi();
}

export async function GET(request: Request) {
  const { response } = await gate();
  if (response) return response;
  const params = new URL(request.url).searchParams;
  try {
    const id = params.get('id');
    if (id !== null) {
      const found = isId(id) ? await getPurchaseInvoice(id) : null;
      return found ? reply(found) : reply({ error: 'Inkoopfactuur niet gevonden.' }, 404);
    }
    const currency = params.get('rate');
    if (currency !== null) {
      const date = params.get('date') ?? '';
      if (!/^[A-Z]{3}$/.test(currency) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return reply({ error: 'Ongeldige valuta of datum.' }, 400);
      return reply((await rateFor(currency, date)) ?? { rate: null });
    }
    if (params.get('targets') !== null) return reply({ targets: await chargeTargets() });
    const orderlines = params.get('orderlines');
    if (orderlines !== null) {
      if (!isId(orderlines)) return reply({ error: 'Ongeldige leverancier.' }, 400);
      return reply({ lines: await billableOrderLines(orderlines) });
    }
    const supplier = params.get('supplier');
    if (supplier !== null && !isId(supplier)) return reply({ error: 'Ongeldige leverancier.' }, 400);
    return reply({ invoices: await listPurchaseInvoices(supplier ?? undefined) });
  } catch (error) {
    if (error instanceof StockError) return reply({ error: error.message }, error.status);
    throw error;
  }
}

export async function POST(request: Request) {
  const { user, response } = await gate();
  if (response) return response;
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== 'object') return reply({ error: 'Ongeldige invoer.' }, 400);
  try {
    switch (input.action) {
      case 'save': {
        if (!isId(input.supplier) || (input.id != null && !isId(input.id)) || typeof input.invoice_ref !== 'string' || !Array.isArray(input.lines)) {
          return reply({ error: 'Ongeldige invoer.' }, 400);
        }
        const id = await savePurchaseInvoice({
          id: input.id ?? null, supplier: input.supplier, invoice_ref: input.invoice_ref,
          invoice_date: text(input.invoice_date), due_date: text(input.due_date),
          total_cents: Number(input.total_cents), vat_cents: Number(input.vat_cents ?? 0), note: text(input.note),
          currency: text(input.currency) ?? 'EUR', fx_rate: Number(input.fx_rate ?? 1), fx_rate_date: text(input.fx_rate_date),
          fx_source: input.fx_source === 'ecb' ? 'ecb' : 'manual',
          charge_basis: input.charge_basis === 'quantity' || input.charge_basis === 'none' ? input.charge_basis : 'value',
          targets: Array.isArray(input.targets) ? input.targets.filter(isId) : [],
          lines: input.lines.map((line: Record<string, unknown>) => ({
            kind: line?.kind === 'charge' ? 'charge' : 'goods',
            po_line_id: text(line?.po_line_id), article_code: text(line?.article_code), description: text(line?.description),
            quantity: Number(line?.quantity ?? 1), line_total_cents: Number(line?.line_total_cents),
          })),
        }, user);
        return reply({ id });
      }
      case 'confirm':
        if (!isId(input.id)) return reply({ error: 'Ongeldige inkoopfactuur.' }, 400);
        return reply({ result: await confirmPurchaseInvoice(input.id, user) });
      case 'cancel':
        if (!isId(input.id)) return reply({ error: 'Ongeldige inkoopfactuur.' }, 400);
        await cancelPurchaseInvoice(input.id, user, text(input.note));
        return reply({ ok: true });
      default:
        return reply({ error: 'Onbekende actie.' }, 400);
    }
  } catch (error) {
    if (error instanceof StockError) return reply({ error: error.message }, error.status);
    throw error;
  }
}
