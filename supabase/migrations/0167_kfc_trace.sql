-- ============================================================================
-- 0167: article traceability ("Herkomst") — the owner's question in one call:
-- who did we buy this article from, when, at what price, and who did we sell
-- it to, from which bin, when.
--
-- kfc_trace_article(p_article, p_from, p_to)
--   FIFO-matches every inbound lot of an article against every outbound
--   event, oldest lot first, walking the same stock_moves ledger that
--   kfc_stock_ageing (0131) already walks to find what is still on the shelf.
--
--   Inbound lot  (kfc_stock_moves, delta > 0):
--     received   a supplier receipt — supplier via purchase_order_line_id ->
--                purchase_order -> kfc_suppliers (falling back to the order's
--                free-text supplier name for pre-0130 orders); the purchase
--                invoice via kfc_purchase_invoice_receipts (the three-way
--                match of 0149), falling back to the order's own invoice_ref
--                (pre-0149 orders never got a line-level invoice).
--     count | return | assembly   stock that arrived some other way; labelled
--                as such, no supplier/invoice (there isn't one).
--   Other inbound reasons (correction, revaluation) are left out on purpose:
--   a revaluation never moves stock (delta 0, filtered by delta > 0 anyway)
--   and a correction's sign is ambiguous (found vs. missing) — ponytail:
--   narrow scope matching the brief; widen the reason list here if an owner
--   question needs it.
--
--   Outbound event (kfc_stock_moves, delta < 0, reason in ('sale', 'issue')):
--     sale       customer, document and revenue are read straight off
--                kfc_sales_lines (0164) by move_id — the one place that logic
--                already lives (webshop order, kassa, factuur, counter
--                return). No channel logic is repeated here.
--     issue      warehouse parts used on a workshop job. A job's parts only
--                have a customer once the job is invoiced — the invoice line
--                carries job_stock_id (0117) back to kfc_job_stock, which
--                this move's idempotency_key ('job-stock:<id>:...', 0115/
--                0124) points at. Not yet invoiced = no customer, no
--                document (null, not a guess).
--   The bin is the move's own location_id (kfc_locations.shelf || '-' ||
--   box, the address convention of 0153) — the shelf stock actually left
--   from, no separate tracking needed.
--
--   tracking = 'serial' (0112): one unique unit per card, so an article like
--   that never has more than one unit on hand. The FIFO walk below needs no
--   special case for it — with at most 1 in a lot and at most 1 per sale, the
--   match is exact by construction.
--
--   p_from / p_to filter the OUTPUT by the outbound event's date, never the
--   lots: a sale on day 10 may be filled from a receipt on day 1, so the
--   whole ledger is walked first and the date window is applied last.
--
--   A sale (or issue) the walk cannot fill from any receipt — stock that
--   existed before this system, or a gap in the data — comes back with every
--   in_* column null and note = 'herkomst onbekend'.
--
-- kfc_rf_invoice_lines (optional dataset for the report builder / chatbot):
--   every sales_invoice_lines row, including services and shipping that have
--   no article at all, with its own revenue excl. btw and customer. Concepts
--   excluded — a draft invoice is not a sale yet.
--
-- Server-only like 0131/0137/0164: revoke from public/anon/authenticated,
-- grant to service_role. set search_path = '' throughout; idempotent.
-- ============================================================================

create or replace function public.kfc_trace_article(p_article text, p_from date default null, p_to date default null)
returns table (
  out_move_id bigint, out_date date, out_type text, out_customer text, out_document text, out_bin text, out_revenue_cents bigint,
  in_move_id bigint, in_date date, in_type text, in_supplier text, in_po_id uuid, in_purchase_invoice text, in_unit_cost_cents numeric,
  quantity integer, note text
) language plpgsql stable set search_path = '' as $$
declare
  in_id_a bigint[]; in_date_a date[]; in_type_a text[]; in_sup_a text[]; in_po_a uuid[]; in_pi_a text[]; in_cost_a numeric[]; in_qty_a int[];
  out_id_a bigint[]; out_date_a date[]; out_type_a text[]; out_cust_a text[]; out_doc_a text[]; out_bin_a text[]; out_rev_a bigint[]; out_qty_a int[];
  n_in int; n_out int; i int := 1; j int; v_total int; v_remaining int; v_take int; v_in_window boolean;
begin
  select array_agg(t.id order by t.created_at, t.id), array_agg(t.d order by t.created_at, t.id), array_agg(t.typ order by t.created_at, t.id),
    array_agg(t.supplier order by t.created_at, t.id), array_agg(t.po_id order by t.created_at, t.id), array_agg(t.purchase_invoice order by t.created_at, t.id),
    array_agg(t.cost order by t.created_at, t.id), array_agg(t.qty order by t.created_at, t.id)
  into in_id_a, in_date_a, in_type_a, in_sup_a, in_po_a, in_pi_a, in_cost_a, in_qty_a
  from (
    select m.id, (m.created_at at time zone 'Europe/Amsterdam')::date as d,
      case m.reason when 'received' then 'inkoop' when 'count' then 'telling' when 'return' then 'retour' when 'assembly' then 'assemblage' end as typ,
      coalesce(s.name, po.supplier) as supplier, po.id as po_id,
      coalesce(inv.invoice_ref, po.invoice_ref) as purchase_invoice,
      m.unit_cost_cents::numeric as cost, m.delta as qty, m.created_at
    from public.kfc_stock_moves m
    left join public.kfc_purchase_order_lines pol on pol.id = m.purchase_order_line_id
    left join public.kfc_purchase_orders po on po.id = pol.po_id
    left join public.kfc_suppliers s on s.id = po.supplier_id
    left join lateral (
      select pi.invoice_ref from public.kfc_purchase_invoice_receipts r
        join public.kfc_purchase_invoice_lines pil on pil.id = r.invoice_line_id
        join public.kfc_purchase_invoices pi on pi.id = pil.invoice_id
      where r.move_id = m.id order by pi.invoice_date, pi.id limit 1
    ) inv on true
    where m.article_code = p_article and m.delta > 0 and m.reason in ('received', 'count', 'return', 'assembly')
  ) t;
  n_in := coalesce(array_length(in_id_a, 1), 0);

  select array_agg(t.id order by t.created_at, t.id), array_agg(t.d order by t.created_at, t.id), array_agg(t.typ order by t.created_at, t.id),
    array_agg(t.customer order by t.created_at, t.id), array_agg(t.document order by t.created_at, t.id), array_agg(t.bin order by t.created_at, t.id),
    array_agg(t.revenue order by t.created_at, t.id), array_agg(t.qty order by t.created_at, t.id)
  into out_id_a, out_date_a, out_type_a, out_cust_a, out_doc_a, out_bin_a, out_rev_a, out_qty_a
  from (
    select m.id, (m.created_at at time zone 'Europe/Amsterdam')::date as d,
      coalesce(sl.channel, case when m.reason = 'issue' then 'werkplaats' end) as typ,
      case
        when m.order_line_id is not null then coalesce(shopcust.company, shopcust.name, 'Webshopklant')
        when m.sales_invoice_id is not null then coalesce(cust.company, si.client_name)
        when m.reason = 'issue' then coalesce(jcust.company, jinv.client_name)
      end as customer,
      coalesce(sl.document, jinv.invoice_number) as document,
      case when loc.id is not null then loc.shelf || '-' || loc.box end as bin,
      sl.revenue_cents as revenue, -m.delta as qty, m.created_at
    from public.kfc_stock_moves m
    left join public.kfc_sales_lines sl on sl.move_id = m.id
    left join public.kfc_locations loc on loc.id = m.location_id
    left join public.kfc_shop_order_lines shl on shl.id = m.order_line_id
    left join public.kfc_shop_orders sho on sho.id = shl.order_id
    left join public.kfc_shop_customers shopcust on shopcust.id = sho.shop_customer_id
    left join public.sales_invoices si on si.id = m.sales_invoice_id
    left join public.kfc_customers cust on cust.id = si.customer_id
    left join public.kfc_job_stock jstock on m.reason = 'issue' and m.idempotency_key = 'job-stock:' || jstock.id::text
    left join lateral (
      select si2.invoice_number, si2.client_name, si2.customer_id from public.sales_invoice_lines sil
        join public.sales_invoices si2 on si2.id = sil.invoice_id
      where sil.job_stock_id = jstock.id order by si2.issue_date desc, si2.id desc limit 1
    ) jinv on true
    left join public.kfc_customers jcust on jcust.id = jinv.customer_id
    where m.article_code = p_article and m.delta < 0 and m.reason in ('sale', 'issue')
  ) t;
  n_out := coalesce(array_length(out_id_a, 1), 0);

  for j in 1 .. n_out loop
    v_total := out_qty_a[j];
    v_remaining := v_total;
    -- The allocation walk always runs in full (it must, to keep later sales' lots correct); only
    -- whether a row for THIS outbound event is emitted depends on the caller's date window.
    v_in_window := (p_from is null or out_date_a[j] >= p_from) and (p_to is null or out_date_a[j] <= p_to);
    while v_remaining > 0 loop
      if i <= n_in and in_qty_a[i] > 0 then
        v_take := least(v_remaining, in_qty_a[i]);
        if v_in_window then
          out_move_id := out_id_a[j]; out_date := out_date_a[j]; out_type := out_type_a[j]; out_customer := out_cust_a[j];
          out_document := out_doc_a[j]; out_bin := out_bin_a[j];
          out_revenue_cents := case when out_rev_a[j] is null then null else round(out_rev_a[j]::numeric * v_take / v_total) end;
          in_move_id := in_id_a[i]; in_date := in_date_a[i]; in_type := in_type_a[i]; in_supplier := in_sup_a[i];
          in_po_id := in_po_a[i]; in_purchase_invoice := in_pi_a[i]; in_unit_cost_cents := in_cost_a[i];
          quantity := v_take; note := null;
          return next;
        end if;
        in_qty_a[i] := in_qty_a[i] - v_take;
        v_remaining := v_remaining - v_take;
        if in_qty_a[i] = 0 then i := i + 1; end if;
      else
        if v_in_window then
          out_move_id := out_id_a[j]; out_date := out_date_a[j]; out_type := out_type_a[j]; out_customer := out_cust_a[j];
          out_document := out_doc_a[j]; out_bin := out_bin_a[j];
          out_revenue_cents := case when out_rev_a[j] is null then null else round(out_rev_a[j]::numeric * v_remaining / v_total) end;
          in_move_id := null; in_date := null; in_type := null; in_supplier := null; in_po_id := null; in_purchase_invoice := null; in_unit_cost_cents := null;
          quantity := v_remaining; note := 'herkomst onbekend';
          return next;
        end if;
        v_remaining := 0;
      end if;
    end loop;
  end loop;
  return;
end $$;

revoke all on function public.kfc_trace_article(text, date, date) from public, anon, authenticated;
grant execute on function public.kfc_trace_article(text, date, date) to service_role;

comment on function public.kfc_trace_article(text, date, date) is
  'FIFO traceability: which receipt(s) each sale/issue of an article came from. The whole ledger is always walked first so the allocation stays correct, then p_from/p_to (on the outbound event''s date) decide which rows are returned.';

-- ---------------------------------------------------------------------------
-- kfc_rf_invoice_lines: every invoice line, article or not, revenue excl. btw.
-- ---------------------------------------------------------------------------
create or replace view public.kfc_rf_invoice_lines as
select
  l.id as line_id, si.id as invoice_id, si.invoice_number, si.issue_date, si.issue_date as day,
  l.line_no, l.description, l.quantity, l.unit_price, l.discount, l.vat_rate,
  round((l.unit_price * l.quantity - l.discount) * 100)::bigint as revenue_cents,
  coalesce(c.company, si.client_name) as customer, si.status
from public.sales_invoice_lines l
join public.sales_invoices si on si.id = l.invoice_id
left join public.kfc_customers c on c.id = si.customer_id
where si.status <> 'concept';

revoke all on public.kfc_rf_invoice_lines from public, anon, authenticated;
grant select on public.kfc_rf_invoice_lines to service_role;

notify pgrst, 'reload schema';
