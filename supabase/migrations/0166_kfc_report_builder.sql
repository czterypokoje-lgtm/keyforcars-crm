-- ============================================================================
-- 0166: KeyForCars report builder — fact views, a whitelisted query RPC and
-- saved reports, for the office report builder (/admin/rapporten/bouwer) and
-- the Teamassistent's report_query tool.
--
-- Six fact views, one dimension vocabulary across them (day, article_code,
-- article, sku, category, supplier, customer, customer_type, country,
-- channel, shop, warehouse, bin, document) — a dataset only exposes the
-- dimensions that make sense for it, but a name means the same thing in every
-- dataset that has it:
--
--   kfc_rf_sales       kfc_sales_lines (0164, extended by 0165 with the
--                      'werkplaats' channel) plus the move's ship-from
--                      location, the buyer (account, webshop or kassa) and
--                      the latest receipt's supplier before the sale
--                      (labelled "approx": the article's last known
--                      supplier, not necessarily the unit actually sold —
--                      kfc_articles has no batch/lot tracking). This view
--                      only ever reads kfc_sales_lines, never redefines it.
--   kfc_rf_purchases   kfc_purchase_line_facts (0130) per order line, with
--                      confirmed purchase-invoice amounts (invoiced quantity,
--                      landed cost, price variance) aggregated onto it from
--                      kfc_purchase_invoice_match (0150, already the landed
--                      unit cost), unioned with charge lines (freight, duty:
--                      no article, category 'kosten').
--   kfc_rf_moves       every kfc_stock_moves row, in and out, with the
--                      receipt's supplier or the sale's customer/document.
--   kfc_rf_stock       the current stock position (kfc_stock_levels), valued
--                      at the moving average (kfc_article_overview's
--                      last_received_at / last_sold_at for ageing).
--   kfc_rf_costs       expenses (0050; amount is INCL. btw — owner decision,
--                      11 Dec 2026: expenses carries no VAT column, so this is
--                      always shown incl., flagged amount_incl_vat) unioned
--                      with confirmed purchase-invoice price variance as
--                      category 'inkoopprijsverschil'. Stock purchases are
--                      NOT an expense here: their cost reaches the business
--                      through COGS on kfc_rf_sales, not twice.
--   kfc_rf_open_items  kfc_invoice_open (debiteuren) unioned with
--                      kfc_supplier_invoice_open (crediteuren): one open-items
--                      list, kind tells which side.
--
-- kfc_report_query(p_spec jsonb) is the only way the application reaches
-- these views with a user-chosen shape. Every identifier (dataset, every
-- field name in group_by / measures / filters / fields) is checked against a
-- fixed dataset whitelist and pg_attribute before it is ever used, and then
-- only through format('%I') (quote, never concatenate). Every filter VALUE
-- stays inside the jsonb argument and is read back out of it with the jsonb
-- operators inside the dynamic SQL (`$1->'filters'->i->>'value'`), bound as
-- the EXECUTE's single USING parameter — the value text itself never appears
-- in the SQL string, so there is nothing in it to break out of. No group_by
-- and no measures means "give me the rows, not a total": the drill-down a
-- report cell click asks for.
--
-- kfc_saved_reports keeps a named spec (office's own, or shared with the
-- office). RLS on; like every other report object here, service_role only —
-- the ownership check is in the API route (requireOfficeUserApi), as
-- kfc_assistant_proposals (0162) already does it for proposals.
--
-- Idempotent; server-only (service_role). Deploy after 0165.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- kfc_rf_sales
-- ---------------------------------------------------------------------------
create or replace view public.kfc_rf_sales as
select
  s.move_id, s.created_at, s.day,
  s.article_code, s.name as article, s.sku, s.category,
  s.channel, s.shop, s.document,
  loc.warehouse,
  case when loc.shelf is not null then loc.shelf || '/' || loc.box end as bin,
  coalesce(acct.company, sc.company, sc.name, si.client_name, 'Kassa (anoniem)') as customer,
  case
    when acct.id is not null then 'account'
    when s.channel = 'webshop' then 'webshop'
    when s.channel = 'kassa' then 'kassa'
    else 'overig'
  end as customer_type,
  coalesce(so.country, acct.country, si.client_country, 'NL') as country,
  pos.register,
  sup.supplier_last,
  s.quantity, s.revenue_cents, s.cost_cents, (s.revenue_cents - s.cost_cents) as profit_cents,
  s.revenue_estimated, s.cost_estimated
from public.kfc_sales_lines s
left join public.kfc_stock_moves m on m.id = s.move_id
left join public.kfc_locations loc on loc.id = m.location_id
left join public.kfc_shop_order_lines sol on sol.id = s.order_line_id
left join public.kfc_shop_orders so on so.id = sol.order_id
left join public.kfc_shop_customers sc on sc.id = so.shop_customer_id
left join public.sales_invoices si on si.id = s.sales_invoice_id
left join public.kfc_customers acct on acct.id = coalesce(sc.account_id, si.customer_id)
left join public.kfc_pos_sessions pos on pos.id = si.pos_session_id
left join lateral (
  select coalesce(spl.name, po.supplier) as supplier_last
  from public.kfc_stock_moves m2
  join public.kfc_purchase_order_lines pl on pl.id = m2.purchase_order_line_id
  join public.kfc_purchase_orders po on po.id = pl.po_id
  left join public.kfc_suppliers spl on spl.id = po.supplier_id
  where m2.article_code = s.article_code and m2.reason = 'received' and m2.created_at <= s.created_at
  order by m2.created_at desc, m2.id desc
  limit 1
) sup on true;

-- ---------------------------------------------------------------------------
-- kfc_rf_purchases: order lines with confirmed-invoice amounts, plus charges.
-- ---------------------------------------------------------------------------
create or replace view public.kfc_rf_purchases as
select
  f.order_date as day, f.article_code, f.article_name as article, f.sku, f.category,
  f.supplier_name as supplier, coalesce(inv.invoice_ref, f.invoice_ref) as document,
  f.quantity::bigint as ordered, f.received::bigint as received,
  coalesce(inv.invoiced_qty, 0)::bigint as invoiced_qty,
  f.ordered_cents, f.received_cents,
  coalesce(inv.landed_cents, 0)::bigint as landed_cents,
  coalesce(inv.variance_cents, 0)::bigint as variance_cents,
  'goods'::text as kind
from public.kfc_purchase_line_facts f
left join lateral (
  select sum(pim.quantity)::bigint as invoiced_qty,
         sum(round(pim.unit_cost_cents * pim.quantity))::bigint as landed_cents,
         sum(round(pim.variance_cents))::bigint as variance_cents,
         (array_agg(pi.invoice_ref order by pi.confirmed_at desc))[1] as invoice_ref
  from public.kfc_purchase_invoice_match pim
  join public.kfc_purchase_invoices pi on pi.id = pim.invoice_id
  where pim.po_line_id = f.line_id and pim.kind = 'goods' and pi.status = 'confirmed'
) inv on true

union all

select
  pi.invoice_date as day, null::text as article_code, coalesce(pil.description, 'Kosten') as article, null::text as sku, 'kosten' as category,
  coalesce(s.name, 'onbekend') as supplier, pi.invoice_ref as document,
  null::bigint as ordered, null::bigint as received, null::bigint as invoiced_qty,
  null::bigint as ordered_cents, null::bigint as received_cents,
  round(pil.line_total_cents)::bigint as landed_cents, 0::bigint as variance_cents,
  'charge'::text as kind
from public.kfc_purchase_invoice_lines pil
join public.kfc_purchase_invoices pi on pi.id = pil.invoice_id
left join public.kfc_suppliers s on s.id = pi.supplier_id
where pil.kind = 'charge' and pi.status = 'confirmed';

-- ---------------------------------------------------------------------------
-- kfc_rf_moves: every stock movement, with its receipt supplier or sale party.
-- ---------------------------------------------------------------------------
create or replace view public.kfc_rf_moves as
select
  m.id as move_id, (m.created_at at time zone 'Europe/Amsterdam')::date as day, m.created_at,
  m.article_code, a.name as article, a.sku, a.category,
  m.reason, loc.warehouse,
  case when loc.shelf is not null then loc.shelf || '/' || loc.box end as bin,
  case when m.delta > 0 then m.delta else null end as qty_in,
  case when m.delta < 0 then -m.delta else null end as qty_out,
  round(coalesce(m.unit_cost_cents::numeric, a.avg_cost_cents, a.purchase_price_cents::numeric, 0) * m.delta)::bigint as value_cents,
  coalesce(sup.name, po.supplier) as supplier,
  so.shop,
  coalesce(so.number, si.invoice_number) as document,
  coalesce(acct.company, sc.company, sc.name, si.client_name) as customer
from public.kfc_stock_moves m
join public.kfc_articles a on a.code = m.article_code
left join public.kfc_locations loc on loc.id = m.location_id
left join public.kfc_purchase_order_lines pl on pl.id = m.purchase_order_line_id
left join public.kfc_purchase_orders po on po.id = pl.po_id
left join public.kfc_suppliers sup on sup.id = po.supplier_id
left join public.kfc_shop_order_lines sol on sol.id = m.order_line_id
left join public.kfc_shop_orders so on so.id = sol.order_id
left join public.kfc_shop_customers sc on sc.id = so.shop_customer_id
left join public.sales_invoices si on si.id = m.sales_invoice_id
left join public.kfc_customers acct on acct.id = coalesce(sc.account_id, si.customer_id);

-- ---------------------------------------------------------------------------
-- kfc_rf_stock: current stock, valued at the moving average.
-- ---------------------------------------------------------------------------
create or replace view public.kfc_rf_stock as
select
  l.article_code, a.name as article, a.sku, a.category,
  loc.warehouse,
  case when loc.shelf is not null then loc.shelf || '/' || loc.box end as bin,
  l.quantity,
  round(greatest(l.quantity, 0) * coalesce(a.avg_cost_cents, a.purchase_price_cents::numeric, 0))::bigint as value_cents,
  (a.avg_cost_cents is null and a.purchase_price_cents is null) as value_estimated,
  o.last_received_at, o.last_sold_at,
  case when o.last_sold_at is null then null
       else (now() at time zone 'Europe/Amsterdam')::date - (o.last_sold_at at time zone 'Europe/Amsterdam')::date end as days_since_sale
from public.kfc_stock_levels l
join public.kfc_articles a on a.code = l.article_code
join public.kfc_locations loc on loc.id = l.location_id
left join public.kfc_article_overview o on o.code = l.article_code
where l.quantity <> 0;

-- ---------------------------------------------------------------------------
-- kfc_rf_costs: expenses (incl. btw) union purchase-invoice price variance.
-- ---------------------------------------------------------------------------
create or replace view public.kfc_rf_costs as
select
  e.date_incurred as day, e.category::text as category, e.supplier_name as supplier, e.status::text as status,
  e.invoice_number as document, round(e.amount * 100)::bigint as amount_cents, true as amount_incl_vat
from public.expenses e

union all

select
  i.invoice_date as day, 'inkoopprijsverschil' as category, s.name as supplier, i.status as status,
  i.invoice_ref as document, round(sum(l.variance_cents))::bigint as amount_cents, false as amount_incl_vat
from public.kfc_purchase_invoice_lines l
join public.kfc_purchase_invoices i on i.id = l.invoice_id
left join public.kfc_suppliers s on s.id = i.supplier_id
where i.status = 'confirmed' and l.variance_cents <> 0
group by i.invoice_date, i.status, s.name, i.invoice_ref;

-- ---------------------------------------------------------------------------
-- kfc_rf_open_items: debiteuren union crediteuren, one open-items list.
-- ---------------------------------------------------------------------------
create or replace view public.kfc_rf_open_items as
select
  'debiteur'::text as kind, c.company as party, coalesce(si.invoice_number, 'boeking ' || o.entry_id::text) as document,
  o.entry_date as day, o.due_date,
  case when o.due_date is null then null else greatest(current_date - o.due_date, 0) end as days_overdue,
  case
    when o.due_date is null or o.due_date >= current_date then 'niet vervallen'
    when current_date - o.due_date <= 30 then '1-30'
    when current_date - o.due_date <= 60 then '31-60'
    when current_date - o.due_date <= 90 then '61-90'
    else '90+'
  end as age_bucket,
  o.open_cents
from public.kfc_invoice_open o
left join public.kfc_customers c on c.id = o.customer_id
left join public.sales_invoices si on si.id = o.sales_invoice_id
where o.entry_type = 'invoice' and o.open_cents > 0

union all

select
  'crediteur'::text as kind, s.name as party, coalesce(o.invoice_ref, 'boeking ' || o.entry_id::text) as document,
  o.entry_date as day, o.due_date,
  case when o.due_date is null then null else greatest(current_date - o.due_date, 0) end as days_overdue,
  case
    when o.due_date is null or o.due_date >= current_date then 'niet vervallen'
    when current_date - o.due_date <= 30 then '1-30'
    when current_date - o.due_date <= 60 then '31-60'
    when current_date - o.due_date <= 90 then '61-90'
    else '90+'
  end as age_bucket,
  o.open_cents
from public.kfc_supplier_invoice_open o
left join public.kfc_suppliers s on s.id = o.supplier_id
where o.open_cents > 0;

-- ---------------------------------------------------------------------------
-- Field whitelist check: is p_field a real column of one of our fixed views?
-- p_view always comes from the CASE in kfc_report_query, never from the
-- caller directly; p_field is the caller's choice, checked here before it is
-- ever used in a format('%I', ...).
-- ---------------------------------------------------------------------------
create or replace function public.kfc_report_field_exists(p_view text, p_field text) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from pg_attribute att
    join pg_class c on c.oid = att.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = p_view and att.attname = p_field
      and att.attnum > 0 and not att.attisdropped
  )
$$;

-- ---------------------------------------------------------------------------
-- kfc_report_query: the one whitelisted entry point into the fact views.
--
-- p_spec:
--   dataset   'sales' | 'purchases' | 'moves' | 'stock' | 'costs' | 'open_items'
--   group_by  text[] of dimension field names (grouped mode)
--   grain     'day' | 'week' | 'month' | 'quarter' | 'year' (default 'day'),
--             applied when the dataset's own date column ("day") is in group_by
--   measures  [{"field": "...", "agg": "sum|count|count_distinct|avg|min|max", "label": "..."}]
--   filters   [{"field": "...", "op": "eq|neq|gte|lte|between|in|contains|is_null", "value": ...}]
--   from, to  ISO dates, filtered on the dataset's own date column when it has one
--   fields    text[] of columns to return when group_by is empty (drill-down); '*' when omitted
--   limit     rows to return, default 1000, max 5000 (KFC_LIMIT_TOO_LARGE above that)
--
-- No group_by and no measures returns the matching rows themselves: what a
-- report cell click needs. Returns {"rows": [...], "truncated": boolean}.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_report_query(p_spec jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_dataset   text := p_spec ->> 'dataset';
  v_view      text;
  v_date_col  text;
  v_grain     text := coalesce(p_spec ->> 'grain', 'day');
  v_group     jsonb := coalesce(p_spec -> 'group_by', '[]'::jsonb);
  v_measures  jsonb := coalesce(p_spec -> 'measures', '[]'::jsonb);
  v_filters   jsonb := coalesce(p_spec -> 'filters', '[]'::jsonb);
  v_fields    jsonb := coalesce(p_spec -> 'fields', '[]'::jsonb);
  v_limit     integer := coalesce((p_spec ->> 'limit')::integer, 1000);
  v_select    text[] := '{}';
  v_group_sql text[] := '{}';
  v_where     text[] := '{}';
  v_sql       text;
  v_order     text := '';
  v_result    jsonb;
  v_item      jsonb;
  v_field     text;
  v_agg       text;
  v_op        text;
  v_type      text;
  v_alias     text;
  v_idx       integer;
  v_first_measure_alias text;
begin
  if v_dataset is null then raise exception 'KFC_BAD_DATASET'; end if;
  v_view := case v_dataset
    when 'sales'      then 'kfc_rf_sales'
    when 'purchases'  then 'kfc_rf_purchases'
    when 'moves'      then 'kfc_rf_moves'
    when 'stock'      then 'kfc_rf_stock'
    when 'costs'      then 'kfc_rf_costs'
    when 'open_items' then 'kfc_rf_open_items'
  end;
  if v_view is null then raise exception 'KFC_BAD_DATASET'; end if;
  v_date_col := case when v_dataset in ('sales', 'purchases', 'moves', 'costs', 'open_items') then 'day' end;
  if v_grain not in ('day', 'week', 'month', 'quarter', 'year') then raise exception 'KFC_BAD_GRAIN'; end if;
  if p_spec ->> 'limit' is not null and (p_spec ->> 'limit')::numeric > 5000 then raise exception 'KFC_LIMIT_TOO_LARGE'; end if;
  if v_limit <= 0 then v_limit := 1000; end if;
  if v_limit > 5000 then v_limit := 5000; end if;

  if jsonb_array_length(v_group) = 0 and jsonb_array_length(v_measures) = 0 then
    -- Detail / drill-down: a fixed field list, or every column.
    if jsonb_array_length(v_fields) = 0 then
      v_select := array['*'];
    else
      for v_idx in 0 .. jsonb_array_length(v_fields) - 1 loop
        v_field := v_fields ->> v_idx;
        if not public.kfc_report_field_exists(v_view, v_field) then raise exception 'KFC_BAD_FIELD'; end if;
        v_select := v_select || format('%I', v_field);
      end loop;
    end if;
  else
    -- Grouped: dimensions, then aggregated measures.
    for v_idx in 0 .. jsonb_array_length(v_group) - 1 loop
      v_field := v_group ->> v_idx;
      if not public.kfc_report_field_exists(v_view, v_field) then raise exception 'KFC_BAD_FIELD'; end if;
      if v_field = v_date_col and v_grain <> 'day' then
        v_select := v_select || format('date_trunc(%L, %I)::date as %I', v_grain, v_field, v_field);
        v_group_sql := v_group_sql || format('date_trunc(%L, %I)', v_grain, v_field);
      else
        v_select := v_select || format('%I as %I', v_field, v_field);
        v_group_sql := v_group_sql || format('%I', v_field);
      end if;
    end loop;

    for v_idx in 0 .. jsonb_array_length(v_measures) - 1 loop
      v_item := v_measures -> v_idx;
      v_field := v_item ->> 'field';
      v_agg := v_item ->> 'agg';
      if v_agg not in ('sum', 'count', 'count_distinct', 'avg', 'min', 'max') then raise exception 'KFC_BAD_AGG'; end if;
      if v_field is not null and not public.kfc_report_field_exists(v_view, v_field) then raise exception 'KFC_BAD_FIELD'; end if;
      if v_field is null and v_agg <> 'count' then raise exception 'KFC_BAD_FIELD'; end if;
      v_alias := regexp_replace(lower(coalesce(v_item ->> 'label', v_agg || '_' || coalesce(v_field, 'all'))), '[^a-z0-9_]+', '_', 'g');
      if v_alias = '' then v_alias := 'm' || v_idx::text; end if;
      v_select := v_select || case v_agg
        when 'sum' then format('sum(%I) as %I', v_field, v_alias)
        when 'avg' then format('avg(%I) as %I', v_field, v_alias)
        when 'min' then format('min(%I) as %I', v_field, v_alias)
        when 'max' then format('max(%I) as %I', v_field, v_alias)
        when 'count_distinct' then format('count(distinct %I) as %I', v_field, v_alias)
        else case when v_field is null then format('count(*) as %I', v_alias) else format('count(%I) as %I', v_field, v_alias) end
      end;
      if v_first_measure_alias is null then v_first_measure_alias := v_alias; end if;
    end loop;
  end if;
  if array_length(v_select, 1) is null then raise exception 'KFC_BAD_FIELD'; end if;

  for v_idx in 0 .. jsonb_array_length(v_filters) - 1 loop
    v_item := v_filters -> v_idx;
    v_field := v_item ->> 'field';
    v_op := v_item ->> 'op';
    if not public.kfc_report_field_exists(v_view, v_field) then raise exception 'KFC_BAD_FIELD'; end if;
    if v_op not in ('eq', 'in', 'neq', 'gte', 'lte', 'between', 'contains', 'is_null') then raise exception 'KFC_BAD_OP'; end if;
    select att.atttypid::regtype::text into v_type
      from pg_attribute att join pg_class c on c.oid = att.attrelid join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = v_view and att.attname = v_field and att.attnum > 0 and not att.attisdropped;
    v_where := v_where || case v_op
      when 'eq'       then format($f$%I = (($1->'filters'->%s->>'value')::%s)$f$, v_field, v_idx, v_type)
      when 'neq'      then format($f$%I <> (($1->'filters'->%s->>'value')::%s)$f$, v_field, v_idx, v_type)
      when 'gte'      then format($f$%I >= (($1->'filters'->%s->>'value')::%s)$f$, v_field, v_idx, v_type)
      when 'lte'      then format($f$%I <= (($1->'filters'->%s->>'value')::%s)$f$, v_field, v_idx, v_type)
      when 'is_null'  then format($f$%I is null$f$, v_field)
      when 'contains' then format($f$%I::text ilike ('%%' || ($1->'filters'->%s->>'value') || '%%')$f$, v_field, v_idx)
      when 'in'       then format($f$%I = any(select jsonb_array_elements_text($1->'filters'->%s->'value')::%s)$f$, v_field, v_idx, v_type)
      when 'between'  then format($f$%I between (($1->'filters'->%s->'value'->>0)::%s) and (($1->'filters'->%s->'value'->>1)::%s)$f$, v_field, v_idx, v_type, v_idx, v_type)
    end;
  end loop;

  if v_date_col is not null and p_spec ->> 'from' is not null then
    v_where := v_where || format($f$%I >= ($1->>'from')::date$f$, v_date_col);
  end if;
  if v_date_col is not null and p_spec ->> 'to' is not null then
    v_where := v_where || format($f$%I <= ($1->>'to')::date$f$, v_date_col);
  end if;

  v_sql := format('select %s from public.%I', array_to_string(v_select, ', '), v_view);
  if array_length(v_where, 1) > 0 then v_sql := v_sql || ' where ' || array_to_string(v_where, ' and '); end if;
  if array_length(v_group_sql, 1) > 0 then v_sql := v_sql || ' group by ' || array_to_string(v_group_sql, ', '); end if;
  if v_first_measure_alias is not null then
    v_order := format(' order by %I desc nulls last', v_first_measure_alias);
  elsif v_date_col is not null and jsonb_array_length(v_group) = 0 and jsonb_array_length(v_measures) = 0 then
    v_order := format(' order by %I desc', v_date_col);
  end if;
  v_sql := v_sql || v_order;

  set local statement_timeout = '15s';
  execute format(
    $f$with limited as (%s limit %s)
       select jsonb_build_object(
         'rows', coalesce((select jsonb_agg(t) from (select * from limited limit %s) t), '[]'::jsonb),
         'truncated', (select count(*) from limited) > %s)$f$,
    v_sql, v_limit + 1, v_limit, v_limit
  ) using p_spec into v_result;

  return v_result;
end
$$;

-- ---------------------------------------------------------------------------
-- Saved reports
-- ---------------------------------------------------------------------------
create table if not exists public.kfc_saved_reports (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) between 1 and 160),
  spec       jsonb not null,
  owner      uuid not null,
  shared     boolean not null default false,
  pinned     boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists kfc_saved_reports_owner_idx on public.kfc_saved_reports (owner, created_at desc);
alter table public.kfc_saved_reports enable row level security;
drop trigger if exists kfc_saved_reports_updated_at on public.kfc_saved_reports;
create trigger kfc_saved_reports_updated_at before update on public.kfc_saved_reports
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Security: service_role only, as every report object in this codebase.
-- ---------------------------------------------------------------------------
revoke all on public.kfc_rf_sales, public.kfc_rf_purchases, public.kfc_rf_moves,
  public.kfc_rf_stock, public.kfc_rf_costs, public.kfc_rf_open_items, public.kfc_saved_reports
  from public, anon, authenticated;
grant select on public.kfc_rf_sales, public.kfc_rf_purchases, public.kfc_rf_moves,
  public.kfc_rf_stock, public.kfc_rf_costs, public.kfc_rf_open_items to service_role;
grant all on public.kfc_saved_reports to service_role;

revoke all on function public.kfc_report_field_exists(text, text) from public, anon, authenticated;
revoke all on function public.kfc_report_query(jsonb) from public, anon, authenticated;
grant execute on function public.kfc_report_field_exists(text, text) to service_role;
grant execute on function public.kfc_report_query(jsonb) to service_role;

notify pgrst, 'reload schema';
