import { WAREHOUSE } from '@/config/install';
import { requireWarehouseUserApi, seesPrices, type CrmUser } from '@/lib/crmSession';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { assignBins, createPurchaseOrder, newKey, resolveReceiptDeviation, type DeviationResolution } from '@/lib/kfcInventory';
import { createSalesInvoice, type SalesInvoiceInput } from '@/lib/salesInvoiceCreate';
import { POST as sendInvoiceMail } from '@/app/api/admin/invoices/[id]/send/route';
import { POST as creditInvoice } from '@/app/api/admin/invoices/[id]/credit/route';

/*
 * Execute one proposal the assistant made.
 *
 * Everything the assistant "does" happens here, after a person pressed the
 * button, and nowhere else. Four locks, in this order:
 *
 *   1. the session's role (requireWarehouseUserApi, then seesPrices for the
 *      office-only kinds) -- re-checked here, never trusted from the proposal;
 *   2. kfc_claim_assistant_proposal (0162): the owner, unexecuted, younger than
 *      30 minutes, claimed under an UPDATE so a double tap loses the race;
 *   3. the payload, read field by field out of jsonb -- a stored proposal is
 *      still data the model shaped, so every value is validated again here;
 *   4. the ordinary CRM function. No business write is SQL from this file.
 *
 * A claimed proposal that then fails stays claimed: the person sees what went
 * wrong and asks again. Re-running a half-done action is the worse failure.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OFFICE_ONLY = new Set(['draft_customer_reply', 'create_purchase_order_draft', 'resolve_receipt_deviation', 'send_invoice_email', 'create_credit_invoice', 'create_invoice_concept']);

interface ProposalRow {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  title: string;
}

type Done = { ok: boolean; text: string; href?: string };

const str = (value: unknown, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
/** The handlers of /api/admin/invoices/[id]/* read only the params; the body is theirs to ignore. */
const asParams = (id: string) => ({ params: Promise.resolve({ id }) });

export async function POST(request: Request) {
  if (!WAREHOUSE) return new Response(null, { status: 404 });
  const { user, response } = await requireWarehouseUserApi();
  if (response) return response;

  const body = await request.json().catch(() => null);
  const id = str((body as Record<string, unknown> | null)?.id, 40);
  if (!UUID.test(id)) return Response.json({ ok: false, text: 'Dit voorstel bestaat niet meer.' }, { status: 400 });

  const db = createSupabaseAdminClient();
  const { data, error } = await db.rpc('kfc_claim_assistant_proposal', { p_id: id, p_user: user.id });
  if (error) return Response.json({ ok: false, text: 'Het voorstel is nu niet te lezen.' }, { status: 500 });
  const proposal = (Array.isArray(data) ? data[0] : data) as ProposalRow | null;
  if (!proposal) {
    return Response.json({
      ok: false,
      text: 'Dit voorstel is al uitgevoerd of verlopen (voorstellen gelden 30 minuten). Vraag het opnieuw.',
    }, { status: 409 });
  }
  if (OFFICE_ONLY.has(proposal.kind) && !seesPrices(user)) {
    await record(proposal.id, 'geweigerd: geen kantoorrol');
    return Response.json({ ok: false, text: 'Hier is een kantoorrol voor nodig.' }, { status: 403 });
  }

  let done: Done;
  try {
    done = await execute(proposal, user);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : 'onbekend';
    console.error('[staff-assistant] confirm failed:', reason);
    await record(proposal.id, `mislukt: ${reason}`.slice(0, 500));
    return Response.json({ ok: false, text: `Uitvoeren mislukt: ${reason}` }, { status: 500 });
  }
  await record(proposal.id, (done.ok ? 'uitgevoerd: ' : 'niet uitgevoerd: ') + done.text.slice(0, 400));
  return Response.json(done, { headers: { 'Cache-Control': 'no-store' } });
}

const record = (id: string, result: string) =>
  createSupabaseAdminClient().from('kfc_assistant_proposals').update({ result }).eq('id', id)
    .then(({ error }) => { if (error) console.error('[staff-assistant] proposal result not stored:', error.message); });

async function execute(proposal: ProposalRow, user: CrmUser): Promise<Done> {
  const payload = proposal.payload ?? {};

  if (proposal.kind === 'draft_customer_reply') {
    /* Payload only, by design: the text goes to the Gesprekken composer, where a
       person sends it. Nothing is mailed from here. */
    const text = str(payload.text, 2000);
    if (!text) return { ok: false, text: 'Er staat geen tekst in dit voorstel.' };
    return { ok: true, text, href: '/admin/gesprekken' };
  }

  if (proposal.kind === 'assign_bin') {
    const sku = str(payload.sku, 40);
    const address = str(payload.address, 24);
    if (!sku || !address) return { ok: false, text: 'Dit voorstel mist de SKU of het ladeadres.' };
    const [row] = await assignBins([{ sku, address }], newKey(), user);
    if (!row?.saved) return { ok: false, text: row?.problem || 'De lade is niet toegewezen.' };
    return { ok: true, text: `${sku} staat nu op lade ${address}.`, href: '/admin/voorraad' };
  }

  if (proposal.kind === 'create_purchase_order_draft') {
    const supplier = str(payload.supplier, 120);
    const lines = (Array.isArray(payload.lines) ? payload.lines : [])
      .map((line) => line as Record<string, unknown>)
      .map((line) => ({ article: str(line.article, 40), quantity: Number(line.quantity) }))
      .filter((line) => line.article && Number.isInteger(line.quantity) && line.quantity > 0 && line.quantity <= 10_000);
    if (!supplier || !lines.length) return { ok: false, text: 'Dit voorstel mist de leverancier of de regels.' };
    const expected = str(payload.expected_on, 10);
    await createPurchaseOrder({
      supplier,
      expected_on: /^\d{4}-\d{2}-\d{2}$/.test(expected) ? expected : null,
      note: str(payload.note, 300) || null,
      lines,
    }, user);
    return { ok: true, text: `Concept-inkooporder bij ${supplier} aangemaakt met ${lines.length} regel(s).`, href: '/admin/inkoop' };
  }

  if (proposal.kind === 'resolve_receipt_deviation') {
    const id = Number(payload.id);
    const resolution = (['accept', 'return', 'close_short', 'wait'] as const).find((name) => name === str(payload.resolution, 20));
    if (!Number.isInteger(id) || !resolution) return { ok: false, text: 'Dit voorstel mist het nummer of de keuze.' };
    await resolveReceiptDeviation(id, resolution as DeviationResolution, str(payload.note, 300) || null, user);
    return { ok: true, text: `Afwijking #${id} afgehandeld als ${resolution}.`, href: '/admin/inkoop' };
  }

  if (proposal.kind === 'send_invoice_email' || proposal.kind === 'create_credit_invoice') {
    const id = str(payload.id, 40);
    if (!UUID.test(id)) return { ok: false, text: 'Dit voorstel mist de factuur.' };
    /* The existing route handler, called as it is: it draws the invoice number,
       builds the pdf, mails it and checks the role itself. Reimplementing any of
       that here would be a second, slowly diverging copy. */
    const sent = proposal.kind === 'send_invoice_email'
      ? await sendInvoiceMail(new Request('https://crm.invalid/confirm', { method: 'POST' }), asParams(id))
      : await creditInvoice(new Request('https://crm.invalid/confirm', { method: 'POST' }), asParams(id));
    const result = await sent.json().catch(() => ({})) as Record<string, unknown>;
    if (!sent.ok) return { ok: false, text: str(result.error, 300) || 'De factuuractie is niet gelukt.' };
    return proposal.kind === 'send_invoice_email'
      ? { ok: true, text: `Factuur ${str(result.invoiceNumber, 40)} is gemaild naar ${str(result.to, 120)}.`, href: '/admin/facturen/' + id }
      : { ok: true, text: `Creditfactuur ${str(result.invoiceNumber, 40)} aangemaakt.`, href: '/admin/facturen/' + str(result.id, 40) };
  }

  if (proposal.kind === 'create_invoice_concept') {
    const supabase = await createSupabaseServerClient();
    const created = await createSalesInvoice(payload as SalesInvoiceInput, user, supabase);
    if ('error' in created) return { ok: false, text: created.error };
    return { ok: true, text: 'Conceptfactuur aangemaakt', href: '/admin/facturen/' + created.id };
  }

  return { ok: false, text: `Dit soort voorstel (${proposal.kind}) kan het CRM nog niet uitvoeren.` };
}
