import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { fetchAll } from '@/lib/kfcOrders';
import { CHANNELS, labelOf } from '@/lib/kfcReportColumns';

/*
 * Reports on the new sources: margin from the sales-lines view (every channel —
 * webshop, kassa, factuur, overig — plus standalone credit notes, 0164), stock
 * value at cost, receivables aging, dead stock.
 *
 * Margin used to be built from kfc_shop_order_lines alone (webshop only), so a
 * till or invoice sale never showed up here even though /admin/voorraad/analyse
 * and the owner dashboard already counted it through kfc_sales_lines. One
 * source now for all three: whatever that view says is what "Winst & rapporten"
 * shows. kfc_sales_lines already carries the sign for a return or a credit note
 * (negative quantity/revenue/cost), so summing revenue_cents and cost_cents per
 * bucket is enough — no separate "returned" bucket to subtract again.
 */

export interface MarginRow { month: string; shop: string; revenue_cents: number; cost_cents: number; priced_revenue_cents: number; units: number; missing_cost_rows: number; refunds_cents: number }

const monthFormat = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', timeZone: 'Europe/Amsterdam' });
type Refund = { id: string; order_id: string; amount_cents: number; created_at: string | null; raw: unknown };

function refundSubtotal(refund: Refund): number | null {
  const raw = refund.raw as { line_items?: { total?: string; total_tax?: string }[] } | null;
  if (!Array.isArray(raw?.line_items) || !raw.line_items.length) return null;
  let subtotal = 0, tax = 0;
  for (const item of raw.line_items) {
    if (!item || ![item.total, item.total_tax].every((value) => typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value))) return null;
    subtotal += Math.round(Number(item.total) * 100);
    tax += Math.round(Number(item.total_tax) * 100);
  }
  return Math.abs(subtotal + tax) === refund.amount_cents ? Math.abs(subtotal) : null;
}

export async function reports() {
  const db = createSupabaseAdminClient();
  const since = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  type SalesLine = { day: string; channel: string; shop: string | null; quantity: number; revenue_cents: number; cost_cents: number; cost_estimated: boolean };
  const [salesLines, orders, levels, balances, articles, recent, refunds] = await Promise.all([
    // Every sale, return and credit-note line, every channel (kfc_sales_lines, migrations 0131/0137/0164):
    // one source, so this screen can never disagree with /admin/voorraad/analyse or the owner dashboard.
    fetchAll<SalesLine>((a, b) => db.from('kfc_sales_lines').select('day, channel, shop, quantity, revenue_cents, cost_cents, cost_estimated').gte('day', since).order('day').range(a, b)),
    fetchAll<{ id: string; shop: string; number: string }>((a, b) => db.from('kfc_shop_orders').select('id, shop, number').order('id').range(a, b)),
    fetchAll<Record<string, unknown>>((a, b) => db.from('kfc_stock_levels').select('article_code, quantity, kfc_articles (purchase_price_cents, avg_cost_cents, name, sku), kfc_locations (kind)').order('article_code').range(a, b)),
    // Paged and checked like the rest: a failed or cut-off read would report the debtors as € 0.
    fetchAll<{ open_cents: number; overdue_cents: number; not_due: number; d1_30: number; d31_60: number; d61_90: number; d90p: number }>((a, b) =>
      db.from('kfc_customer_balance').select('customer_id, open_cents, overdue_cents, not_due, d1_30, d31_60, d61_90, d90p').order('customer_id').range(a, b)),
    db.from('kfc_articles').select('code', { count: 'exact', head: true }),
    fetchAll<{ article_code: string }>((a, b) => db.from('kfc_stock_moves').select('article_code').eq('reason', 'sale').gte('created_at', new Date(Date.now() - 90 * 864e5).toISOString()).order('id').range(a, b)),
    fetchAll<Refund>((a, b) => db.from('kfc_shop_order_refunds').select('id, order_id, amount_cents, created_at, raw')
      .or(`created_at.is.null,created_at.gte.${since}`).order('id').range(a, b)),
  ]);
  if (articles.error) throw new Error(`Artikelen tellen mislukt: ${articles.error.message}`);
  const orderOf = new Map(orders.map((order) => [order.id, order]));
  const margin = new Map<string, MarginRow>();
  function bucket(month: string, shop: string) {
    const key = `${month}|${shop}`;
    const existing = margin.get(key);
    if (existing) return existing;
    const row: MarginRow = { month, shop, revenue_cents: 0, cost_cents: 0, priced_revenue_cents: 0, units: 0, missing_cost_rows: 0, refunds_cents: 0 };
    margin.set(key, row);
    return row;
  }
  for (const row of salesLines) {
    const month = String(row.day).slice(0, 7);
    // Webshop keeps its own shop label (multi-site); every other channel is labelled by channel (Kassa, Factuur, Handmatig).
    const shop = row.channel === 'webshop' ? (row.shop || '?') : labelOf(CHANNELS, row.channel);
    const m = bucket(month, shop);
    m.revenue_cents += Number(row.revenue_cents);
    m.cost_cents += Number(row.cost_cents);
    m.units += Math.abs(Number(row.quantity));
    // priced_revenue_cents: only revenue whose cost is the real amount stamped on the move, not a fallback guess.
    if (row.cost_estimated) m.missing_cost_rows++; else m.priced_revenue_cents += Number(row.revenue_cents);
  }
  const refundDetails = refunds.map((refund) => {
    const subtotal = refundSubtotal(refund);
    const order = orderOf.get(refund.order_id);
    const shop = order?.shop ?? '?';
    if (refund.created_at && subtotal !== null) bucket(monthFormat.format(new Date(refund.created_at)), shop).refunds_cents += subtotal;
    return { id: refund.id, orderId: refund.order_id, number: order?.number, shop, date: refund.created_at, amount: refund.amount_cents, subtotal };
  }).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  const sold = new Set(recent.map((r) => r.article_code));
  const perArticle = new Map<string, { quantity: number; price: number | null; name: string; sku: string }>();
  for (const row of levels as unknown as { article_code: string; quantity: number; kfc_articles: { purchase_price_cents: number | null; avg_cost_cents: number | null; name: string; sku: string } | null; kfc_locations: { kind: string } | null }[]) {
    if (row.kfc_locations?.kind !== 'shelf' || row.quantity <= 0) continue;
    // Stock is valued at the moving average cost (0137); the last purchase price only when no average is known.
    const avg = row.kfc_articles?.avg_cost_cents ?? null;
    const a = perArticle.get(row.article_code) ?? { quantity: 0, price: avg !== null ? Number(avg) : row.kfc_articles?.purchase_price_cents ?? null, name: row.kfc_articles?.name ?? row.article_code, sku: row.kfc_articles?.sku ?? '' };
    a.quantity += row.quantity; perArticle.set(row.article_code, a);
  }
  let value = 0, unpriced = 0, deadUnits = 0; const dead: { code: string; sku: string; name: string; quantity: number }[] = [];
  for (const [code, a] of perArticle) {
    if (a.price === null) unpriced++; else value += Math.round(a.quantity * a.price);
    if (!sold.has(code)) { deadUnits += a.quantity; dead.push({ code, sku: a.sku, name: a.name, quantity: a.quantity }); }
  }
  const aging = balances.reduce((s, b) => ({ open: s.open + b.open_cents, overdue: s.overdue + b.overdue_cents, not_due: s.not_due + b.not_due, d1_30: s.d1_30 + b.d1_30, d31_60: s.d31_60 + b.d31_60, d61_90: s.d61_90 + b.d61_90, d90p: s.d90p + b.d90p }), { open: 0, overdue: 0, not_due: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90p: 0 });
  return {
    refundDetails,
    margin: [...margin.values()].sort((a, b) => b.month.localeCompare(a.month) || a.shop.localeCompare(b.shop)),
    stock: { value_cents: value, articles_with_stock: perArticle.size, unpriced, catalogue: articles.count ?? 0, dead: dead.sort((a, b) => b.quantity - a.quantity).slice(0, 25), dead_units: deadUnits },
    aging,
  };
}
