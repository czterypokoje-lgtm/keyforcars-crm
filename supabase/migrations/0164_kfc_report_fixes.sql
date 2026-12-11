-- ============================================================================
-- 0164: KeyForCars cost/margin/profit report fixes (package R audit).
--
-- Two gaps in kfc_sales_lines (0131, replaced by 0137), the single source every
-- margin and sales report (kfc_sales_report, kfc_article_movement, the owner
-- dashboard, Winst & rapporten, the article 360°) reads from:
--
--   1. A kassa counter return (kfc_pos_counter_return, 0136) books its line as
--      "Retour " || original description. kfc_sales_lines's match from a move
--      to its invoice line only tried the plain article name, so a counter
--      return never found its invoice line and fell back to the article's
--      CURRENT shelf price / 1.21 (revenue_estimated) instead of what was
--      actually refunded — wrong whenever the price changed since the sale, or
--      the original sale had a discount. Fixed by matching the "Retour " form
--      too (the move's cost was already correct: kfc_book_move is given the
--      original sale's own unit_cost_cents).
--
--   2. A creditfactuur made from /admin/facturen (the credit route, not the
--      kassa) books no stock move at all — it is a pure billing correction.
--      kfc_sales_lines is built from kfc_stock_moves, so such a credit note
--      was invisible to every report built on it: Winst & rapporten and the
--      owner dashboard kept counting the original invoice's full revenue and
--      cost after it was credited away.
--      Added: a second branch, unioned in, for exactly this case — a credit
--      note (credit_of_invoice_id is not null) that is neither a kassa return
--      (pos_session_id is null; that one already has a move, branch 1 above)
--      nor a webshop order's credit note (shop_order_id is null; that revenue
--      is already counted through the order line / return move, so adding it
--      again here would double it, see docs/voorraad-rapporten.md "omzet").
--      Revenue = the credit line's own total excl. VAT (already negative: the
--      credit route negates unit_price and discount). Cost = reversed at the
--      cost the ORIGINAL sale was stamped at (the move of the credited
--      invoice, matched by article), else the article's average or purchase
--      price (cost_estimated), same fallback order as every other line.
--
-- Nothing here changes avg_cost_cents, stock valuation or variance_cents —
-- those were already correct (0137, 0149, 0150). Idempotent; server-only like
-- 0131/0137 (service_role only, no grants to anon/authenticated).
-- ============================================================================

create or replace view public.kfc_sales_lines as
select
  m.id                                                   as move_id,
  m.created_at,
  (m.created_at at time zone 'Europe/Amsterdam')::date   as day,
  m.article_code,
  a.name,
  a.sku,
  a.category,
  m.reason,
  -m.delta                                               as quantity,  -- sale +, return −
  case
    when m.order_line_id is not null then 'webshop'
    when m.sales_invoice_id is not null and coalesce(m.note, '') like 'Kassa %' then 'kassa'
    when m.sales_invoice_id is not null then 'factuur'
    else 'overig'
  end                                                    as channel,
  so.shop,
  coalesce(so.number, si.invoice_number)                 as document,
  m.order_line_id,
  m.sales_invoice_id,
  case
    when sl.id is not null and sl.quantity > 0
      then round(coalesce(sl.total_excl_cents, 0)::numeric * (-m.delta) / sl.quantity)::bigint
    -- abs(): a kassa counter return's matched line (fix 1) carries its own negative unit_price (it is
    -- itself a credit); the sign of the result must still come only from (-m.delta), as the shelf-price
    -- fallback below already does, or a return would add revenue instead of removing it.
    when il.unit_price is not null
      then round(abs((il.unit_price * il.quantity - il.discount) / il.quantity) * 100 * (-m.delta))::bigint
    else round(coalesce(a.sale_price_cents, 0)::numeric / 1.21 * (-m.delta))::bigint
  end                                                    as revenue_cents,
  (sl.id is null and il.unit_price is null)              as revenue_estimated,
  round(coalesce(m.unit_cost_cents::numeric, a.avg_cost_cents, a.purchase_price_cents::numeric, 0) * (-m.delta))::bigint
                                                         as cost_cents,
  (m.unit_cost_cents is null)                            as cost_estimated,
  case
    when m.unit_cost_cents is not null then 'boeking'
    when a.avg_cost_cents is not null then 'gemiddeld'
    when a.purchase_price_cents is not null then 'inkoopprijs'
  end                                                    as cost_source
from public.kfc_stock_moves m
join public.kfc_articles a on a.code = m.article_code
left join public.kfc_shop_order_lines sl on sl.id = m.order_line_id
left join public.kfc_shop_orders so on so.id = sl.order_id
left join public.sales_invoices si on si.id = m.sales_invoice_id
left join lateral (
  select l.unit_price, l.quantity, l.discount
  from public.sales_invoice_lines l
  where m.sales_invoice_id is not null and l.invoice_id = m.sales_invoice_id
    -- Fix 1: a kassa counter return (0136) books "Retour " || the sale's own description.
    and l.description = any (array[
      a.name,
      left(a.name || case when a.sku <> '' then ' (' || a.sku || ')' else '' end, 300),
      left('Retour ' || a.name, 300),
      left('Retour ' || left(a.name || case when a.sku <> '' then ' (' || a.sku || ')' else '' end, 300), 300)
    ])
  order by l.line_no
  limit 1
) il on true
where m.reason in ('sale', 'return')

union all

-- Fix 2: a standalone creditfactuur (the /admin/facturen credit route) has no
-- stock move of its own. Revenue is the credit line's own total excl. VAT
-- (already negative); cost reverses what the credited sale was stamped at.
select
  null::bigint                                               as move_id,
  (si.issue_date::timestamp at time zone 'Europe/Amsterdam') as created_at,
  si.issue_date                                              as day,
  a.code                                                     as article_code,
  a.name,
  a.sku,
  a.category,
  'credit'                                                   as reason,
  (-l.quantity)::integer                                     as quantity,
  'factuur'                                                  as channel,
  null::text                                                 as shop,
  si.invoice_number                                          as document,
  null::uuid                                                 as order_line_id,
  si.id                                                       as sales_invoice_id,
  round((l.unit_price * l.quantity - l.discount) * 100)::bigint as revenue_cents,
  false                                                      as revenue_estimated,
  (-round(coalesce(oc.unit_cost_cents::numeric, a.avg_cost_cents, a.purchase_price_cents::numeric, 0) * l.quantity))::bigint as cost_cents,
  (oc.unit_cost_cents is null)                               as cost_estimated,
  case
    when oc.unit_cost_cents is not null then 'boeking'
    when a.avg_cost_cents is not null then 'gemiddeld'
    when a.purchase_price_cents is not null then 'inkoopprijs'
  end                                                         as cost_source
from public.sales_invoice_lines l
join public.sales_invoices si on si.id = l.invoice_id
join lateral (
  select a2.code, a2.name, a2.sku, a2.category, a2.avg_cost_cents, a2.purchase_price_cents
  from public.kfc_articles a2
  where a2.name = l.description
     or (a2.sku <> '' and l.description = left(a2.name || ' (' || a2.sku || ')', 300))
  limit 1
) a on true
left join lateral (
  select m2.unit_cost_cents
  from public.kfc_stock_moves m2
  where m2.sales_invoice_id = si.credit_of_invoice_id and m2.article_code = a.code and m2.reason = 'sale'
  order by m2.created_at desc, m2.id desc
  limit 1
) oc on true
where si.credit_of_invoice_id is not null
  and si.pos_session_id is null       -- a kassa return already has a move (fix 1 above)
  and si.shop_order_id is null        -- a webshop order's credit note is already counted via its order line / return move
  and si.status <> 'concept';

-- Security: same as 0131/0137 (service_role only).
revoke all on public.kfc_sales_lines from public, anon, authenticated;
grant select on public.kfc_sales_lines to service_role;

notify pgrst, 'reload schema';
