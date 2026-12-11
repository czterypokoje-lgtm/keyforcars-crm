import { BRAND, IS_KEYFORCARS } from '@/config/install';
import { requireOfficeUserApi } from '@/lib/crmSession';
import {
  emailHash, emailMatchKey, orderNumbersIn, orderStatusReply, phoneMatchKey, statusLabel,
  type CustomerContext, type CustomerOrder, type MatchKind,
} from '@/lib/kfcCustomerContext';
import { postnlTrackUrl } from '@/lib/postnl';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ORDERS = 8;

/**
 * Klantcontext: the webshop orders of the person in an open conversation.
 *
 * The office opens a thread in Gesprekken and asks this route who is on the
 * other side. Nothing about the customer comes from the browser — the caller
 * sends only the id of the conversation it has open, and the sender's address,
 * number and message text are read here. The address itself is never sent
 * back; it is only hashed, exactly as the import hashes it (kfcWoo.ts).
 *
 * Office roles only (requireOfficeUserApi). The reads use the service role
 * because kfc_* tables are closed to `authenticated`, like every other
 * webshop-order route.
 */
export async function POST(request: Request) {
  if (!IS_KEYFORCARS) return reply({}, 404);
  const { response } = await requireOfficeUserApi();
  if (response) return response;

  const input = (await request.json().catch(() => null)) as { threadId?: unknown; conversationId?: unknown } | null;
  const threadId = typeof input?.threadId === 'string' && UUID.test(input.threadId) ? input.threadId : null;
  const conversationId = typeof input?.conversationId === 'string' && UUID.test(input.conversationId) ? input.conversationId : null;
  if (!threadId && !conversationId) return reply({ error: 'Ongeldig gesprek' }, 400);

  const db = createSupabaseAdminClient();
  let email: string | null = null;
  let phone: string | null = null;
  let text = '';

  let name: string | null = null;

  if (threadId) {
    const thread = await db.from('inbox_threads').select('email, phone, name, subject').eq('id', threadId).maybeSingle();
    if (thread.error) return reply({ error: 'Gesprek lezen mislukt' }, 500);
    if (!thread.data) return reply({ error: 'Gesprek niet gevonden' }, 404);
    email = thread.data.email;
    phone = thread.data.phone;
    name = thread.data.name;
    const messages = await db.from('inbox_messages').select('body').eq('thread_id', threadId).eq('direction', 'in')
      .order('created_at', { ascending: false }).limit(10);
    text = [thread.data.subject, ...(messages.data ?? []).map((m) => m.body as string)].filter(Boolean).join('\n');
  } else {
    const call = await db.from('agent_conversations').select('phone, summary, transcript').eq('id', conversationId!).maybeSingle();
    if (call.error) return reply({ error: 'Gesprek lezen mislukt' }, 500);
    if (!call.data) return reply({ error: 'Gesprek niet gevonden' }, 404);
    phone = call.data.phone;
    const turns = Array.isArray(call.data.transcript) ? (call.data.transcript as { message?: string | null }[]) : [];
    text = [call.data.summary, ...turns.map((t) => t.message ?? '')].filter(Boolean).join('\n');
  }

  const hash = emailHash(email);
  const address = emailMatchKey(email)?.slice(2) ?? null;
  const phoneKey = phoneMatchKey(phone);
  const keys = [emailMatchKey(email), phoneKey].filter((k): k is string => !!k);
  const numbers = orderNumbersIn(text);
  const checked: CustomerContext['checked'] = { email: !!hash, phone: !!phoneKey, numbers };
  const nothing = (): Response => reply({ orders: [], invoice: null, checked } satisfies CustomerContext);
  if (!keys.length && !numbers.length) return nothing();

  const COLUMNS = 'id, shop, number, status, fulfilment, created_at, shipped_at, carrier, tracking_code, ship_postcode, country, shop_customer_id';
  type Row = { id: string; shop: string; number: string; status: string; fulfilment: string; created_at: string; shipped_at: string | null; carrier: string | null; tracking_code: string | null; ship_postcode: string | null; country: string | null; shop_customer_id: string | null };

  /* The buyer rows of migration 0151 carry the phone number; the hash on the
     order itself is the fallback for an order the backfill never linked. */
  const buyers = keys.length ? await db.from('kfc_shop_customers').select('id, match_key').in('match_key', keys).limit(10) : null;
  const buyerKind = new Map<string, MatchKind>(
    (buyers?.data ?? []).map((row) => [row.id as string, (row.match_key as string).startsWith('e:') ? 'e-mail' : 'telefoon'])
  );
  const buyerIds = [...buyerKind.keys()];

  const [byBuyer, byHash, byNumber] = await Promise.all([
    buyerIds.length ? db.from('kfc_shop_orders').select(COLUMNS).in('shop_customer_id', buyerIds).order('created_at', { ascending: false }).limit(MAX_ORDERS) : Promise.resolve({ data: [], error: null }),
    hash ? db.from('kfc_shop_orders').select(COLUMNS).eq('customer_email_hash', hash).order('created_at', { ascending: false }).limit(MAX_ORDERS) : Promise.resolve({ data: [], error: null }),
    numbers.length ? db.from('kfc_shop_orders').select(COLUMNS).in('number', numbers).order('created_at', { ascending: false }).limit(MAX_ORDERS) : Promise.resolve({ data: [], error: null }),
  ]);
  if (byBuyer.error || byHash.error || byNumber.error) return reply({ error: 'Bestellingen lezen mislukt' }, 500);

  /* Which route found it, so the screen never implies more certainty than there is. */
  const found = new Map<string, { row: Row; matchedBy: Set<MatchKind> }>();
  const collect = (rows: unknown[], kind: (row: Row) => MatchKind) => {
    for (const row of rows as Row[]) {
      const seen = found.get(row.id);
      if (seen) seen.matchedBy.add(kind(row));
      else found.set(row.id, { row, matchedBy: new Set([kind(row)]) });
    }
  };
  collect(byBuyer.data ?? [], (row) => (row.shop_customer_id && buyerKind.get(row.shop_customer_id)) || 'e-mail');
  collect(byHash.data ?? [], () => 'e-mail');
  collect(byNumber.data ?? [], () => 'bestelnummer');
  if (!found.size) return nothing();

  const ids = [...found.keys()].slice(0, MAX_ORDERS);
  const [lines, refunds, returns, invoices] = await Promise.all([
    db.from('kfc_shop_order_lines').select('order_id, name, quantity').in('order_id', ids),
    db.from('kfc_shop_order_refunds').select('order_id, amount_cents').in('order_id', ids),
    db.from('kfc_shop_returns').select('order_id').in('order_id', ids),
    // The shop's own invoice stays in WooCommerce; this is a CRM invoice on the same address, if there is one.
    address ? db.from('sales_invoices').select('id, invoice_number').ilike('client_email', address).order('issue_date', { ascending: false }).limit(1) : Promise.resolve({ data: [], error: null }),
  ]);

  const linesByOrder = new Map<string, { name: string; quantity: number }[]>();
  for (const line of (lines.data ?? []) as { order_id: string; name: string; quantity: number }[]) {
    linesByOrder.set(line.order_id, [...(linesByOrder.get(line.order_id) ?? []), { name: line.name, quantity: line.quantity }]);
  }
  const refundedByOrder = new Map<string, number>();
  for (const refund of (refunds.data ?? []) as { order_id: string; amount_cents: number }[]) {
    refundedByOrder.set(refund.order_id, (refundedByOrder.get(refund.order_id) ?? 0) + Math.abs(refund.amount_cents));
  }
  /* A failed read is "unknown", never "nothing came back": the panel may not
     tell the office a parcel is still outstanding on a query that did not run. */
  const returnsKnown = !returns.error;
  const receivedBack = new Set((returns.data ?? []).map((row) => row.order_id as string));
  const invoice = (invoices.data ?? [])[0] as { id: string; invoice_number: string } | undefined;

  const result: CustomerOrder[] = ids.map((id) => {
    const { row, matchedBy } = found.get(id)!;
    const refunded = refundedByOrder.get(id) ?? 0;
    const order: CustomerOrder = {
      id: row.id, shop: row.shop, number: row.number, status: row.status, fulfilment: row.fulfilment,
      statusText: statusLabel(row), createdAt: row.created_at, shippedAt: row.shipped_at,
      lines: linesByOrder.get(id) ?? [],
      carrier: row.carrier, tracking: row.tracking_code,
      trackUrl: row.carrier === 'postnl' && row.tracking_code ? postnlTrackUrl(row.tracking_code, row.country, row.ship_postcode) : null,
      /* ponytail: refund-without-receipt, not the per-line sum of kfcReturns.openReturns();
         upgrade to returnPanel(order) here if the office needs the quantities. */
      openReturn: refunded && returnsKnown ? { refundedCents: refunded, received: receivedBack.has(id) } : null,
      matchedBy: [...matchedBy],
      reply: '',
    };
    return { ...order, reply: orderStatusReply(order, { name, brand: BRAND.name }) };
  });

  return reply({
    // Newest first, whichever of the three matches found it.
    orders: result.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    invoice: invoice ? { id: invoice.id, number: invoice.invoice_number } : null,
    checked,
  } satisfies CustomerContext);
}
