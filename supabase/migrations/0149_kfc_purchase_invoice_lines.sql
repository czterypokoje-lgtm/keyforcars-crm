-- ============================================================================
-- 0149: KeyForCars purchase invoice with lines (inkoopfactuur met regels).
--
-- Before this migration a supplier invoice was one ledger entry: a total and
-- its btw (0130). Nothing compared it with the order, and the cost of an
-- article came from the purchase ORDER line at the moment of receipt (0090 /
-- 0137). When the invoice showed another price, the average cost and the stock
-- value stayed wrong.
--
-- What this adds
--   kfc_purchase_invoices          the invoice header: supplier, number, date,
--                                  total incl. btw, btw, status draft /
--                                  confirmed / cancelled
--   kfc_purchase_invoice_lines     its lines. kind 'goods' = an article
--                                  (quantity + line total excl. btw, optionally
--                                  tied to a purchase order line); kind
--                                  'charge' = freight and other costs that are
--                                  on the invoice but are not an article
--   kfc_purchase_invoice_receipts  which receipt (stock move) a confirmed line
--                                  bills, and at which cost that receipt was
--                                  booked: the three-way match, kept
--   kfc_save_purchase_invoice      create or replace a draft with its lines
--   kfc_confirm_purchase_invoice   the whole booking in one transaction, below
--   kfc_cancel_purchase_invoice    undo a confirmed invoice (or drop a draft)
--   kfc_revalue_article /          move the average by a cost difference, and
--   kfc_undo_revaluation           take such a move out again
--   kfc_purchase_invoice_match     per line: ordered / received / invoiced
--                                  elsewhere / order price next to invoice price
--   kfc_received_not_invoiced      order lines received but not yet billed by
--                                  an invoice with lines
--   stock move reason 'revaluation'  a move with quantity 0 that records a
--                                  change of the average cost in the ledger
--
-- Confirming an invoice
--   1. The lines (excl. btw) plus the btw must add up to the total (5 cents of
--      rounding allowed), else KFC_INVOICE_TOTAL_MISMATCH.
--   2. The crediteur entry is booked with kfc_post_supplier_entry (0130). When
--      the same invoice number was already booked as a total for this supplier
--      and the amount is equal, that entry is linked instead of booked twice;
--      a different amount is refused (KFC_INVOICE_LEDGER_MISMATCH).
--   3. Per goods line on an order line: the invoiced quantity is matched to the
--      receipts of that order line, oldest first, skipping what earlier
--      invoices already billed. For those units
--        difference = (invoice unit cost − cost the receipt was booked at) × units
--      The part of the difference that belongs to units still on the shelf goes
--      into the moving average:
--        share   = least(on hand, units) / units
--        average = average + difference × share / on hand
--      The rest belongs to units that already left; it is kept on the line as
--      variance_cents (a price difference on goods already sold) and does not
--      rewrite the cost of past sales, so closed periods stay closed.
--   4. An article whose average was unknown (received without a price) takes
--      the invoice unit cost as its average.
--   5. The order line takes the invoice price (rounded to cents), so units that
--      still have to arrive come in at the right cost. The price it had is kept
--      on the invoice line (po_unit_cost_cents).
--   6. The article's last purchase price becomes the invoice unit cost, as the
--      upload flow of 0096 already did.
--   A line that bills more than was ordered and more than was received is
--   refused (KFC_OVER_INVOICED). Billing more than was received so far is
--   allowed (prepaid orders); only the received units are revalued.
--
-- Amounts: line totals are whole cents excl. btw; unit cost = total ÷ quantity
-- as numeric, so a bulk price that is not a whole cent per piece stays exact.
-- Euro only. Currency and spreading freight over the articles (landed cost) are
-- the next migration; 'charge' lines are stored so that step can use them.
--
-- Idempotent; server-only like 0090 / 0130 / 0137 (service_role).
-- ============================================================================

-- A cost correction is a ledger row of its own: quantity 0, reason 'revaluation'.
alter table public.kfc_stock_moves drop constraint if exists kfc_stock_moves_reason_check;
alter table public.kfc_stock_moves add constraint kfc_stock_moves_reason_check
  check (reason in ('count', 'sale', 'return', 'received', 'transfer', 'correction', 'issue', 'assembly', 'revaluation'));

create table if not exists public.kfc_purchase_invoices (
  id              uuid primary key default gen_random_uuid(),
  supplier_id     uuid not null references public.kfc_suppliers (id),
  invoice_ref     text not null check (length(btrim(invoice_ref)) between 1 and 80),
  invoice_date    date not null default (now() at time zone 'Europe/Amsterdam')::date,
  due_date        date,
  total_cents     integer not null check (total_cents > 0),   -- incl. btw, as printed on the invoice
  vat_cents       integer not null default 0 check (vat_cents >= 0),
  status          text not null default 'draft' check (status in ('draft', 'confirmed', 'cancelled')),
  note            text,
  ledger_entry_id bigint references public.kfc_supplier_ledger (id),
  -- true: confirming booked the crediteur entry (cancelling reverses it).
  -- false: an entry booked earlier as a total was linked (cancelling leaves it).
  ledger_posted   boolean not null default false,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  confirmed_by    uuid,
  confirmed_at    timestamptz,
  cancelled_by    uuid,
  cancelled_at    timestamptz,
  cancel_note     text,
  constraint kfc_purchase_invoices_vat_le_total check (vat_cents <= total_cents)
);
-- One live invoice per supplier and invoice number (a cancelled one frees the number).
create unique index if not exists kfc_purchase_invoices_ref_idx
  on public.kfc_purchase_invoices (supplier_id, lower(btrim(invoice_ref))) where status <> 'cancelled';
create index if not exists kfc_purchase_invoices_supplier_idx on public.kfc_purchase_invoices (supplier_id, invoice_date desc);

create table if not exists public.kfc_purchase_invoice_lines (
  id                 uuid primary key default gen_random_uuid(),
  invoice_id         uuid not null references public.kfc_purchase_invoices (id) on delete cascade,
  line_no            integer not null,
  kind               text not null default 'goods' check (kind in ('goods', 'charge')),
  po_line_id         uuid references public.kfc_purchase_order_lines (id),
  article_code       text references public.kfc_articles (code),
  description        text,
  quantity           integer not null default 1 check (quantity > 0),
  line_total_cents   integer not null check (line_total_cents >= 0),   -- excl. btw
  -- Written by kfc_confirm_purchase_invoice:
  po_unit_cost_cents integer,                          -- the order line's price before this invoice
  revalued_qty       integer not null default 0,       -- received units this line billed
  cost_delta_cents   numeric(16,4) not null default 0, -- invoice cost − receipt cost over those units
  stock_adjust_cents numeric(16,4) not null default 0, -- the part that went into the average
  variance_cents     numeric(16,4) not null default 0, -- the part on units that already left
  -- What cancelling needs to put things back:
  avg_shift_cents    numeric(14,4) not null default 0, -- how much the average moved per unit
  on_hand_then       integer,                          -- units on hand when it moved
  prev_purchase_price_cents integer,                   -- the article's last purchase price before this invoice
  constraint kfc_purchase_invoice_lines_no unique (invoice_id, line_no),
  constraint kfc_purchase_invoice_lines_goods check (kind = 'charge' or article_code is not null),
  constraint kfc_purchase_invoice_lines_charge check (kind = 'goods' or (po_line_id is null and article_code is null))
);
create index if not exists kfc_purchase_invoice_lines_po_line_idx on public.kfc_purchase_invoice_lines (po_line_id) where po_line_id is not null;
create index if not exists kfc_purchase_invoice_lines_article_idx on public.kfc_purchase_invoice_lines (article_code) where article_code is not null;

create table if not exists public.kfc_purchase_invoice_receipts (
  id                      bigserial primary key,
  invoice_line_id         uuid not null references public.kfc_purchase_invoice_lines (id) on delete cascade,
  move_id                 bigint not null references public.kfc_stock_moves (id),
  quantity                integer not null check (quantity > 0),
  receipt_unit_cost_cents numeric(14,4),   -- what the receipt was booked at; null = no cost was known then
  constraint kfc_purchase_invoice_receipts_once unique (invoice_line_id, move_id)
);
create index if not exists kfc_purchase_invoice_receipts_move_idx on public.kfc_purchase_invoice_receipts (move_id);

-- ---------------------------------------------------------------------------
-- Draft: header and lines in one call (the lines are replaced as a whole).
-- p_lines: [{"kind":"goods","po_line_id":"…","quantity":200,"line_total_cents":56415},
--           {"kind":"goods","article_code":"KFC-3-12","quantity":5,"line_total_cents":1250},
--           {"kind":"charge","description":"Verzendkosten","line_total_cents":3640}]
-- ---------------------------------------------------------------------------
create or replace function public.kfc_save_purchase_invoice(
  p_id uuid, p_supplier uuid, p_invoice_ref text, p_invoice_date date, p_due_date date,
  p_total_cents integer, p_vat_cents integer, p_note text, p_lines jsonb, p_user uuid default null
) returns uuid language plpgsql set search_path = '' as $$
declare
  v_id uuid; v_status text; v_ref text; v_line jsonb; v_no integer := 0; v_kind text;
  v_qty integer; v_total integer; v_po_line uuid; v_article text; v_desc text;
  v_po_article text; v_po_supplier uuid; v_po_status text;
begin
  v_ref := btrim(coalesce(p_invoice_ref, ''));
  if v_ref = '' or length(v_ref) > 80 then raise exception 'KFC_INVOICE_REF'; end if;
  if p_total_cents is null or p_total_cents <= 0 or coalesce(p_vat_cents, 0) < 0 or coalesce(p_vat_cents, 0) > p_total_cents then
    raise exception 'KFC_BAD_AMOUNT';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 500 then
    raise exception 'KFC_INVOICE_NO_LINES';
  end if;
  if not exists (select 1 from public.kfc_suppliers where id = p_supplier) then raise exception 'KFC_NO_SUPPLIER'; end if;

  begin
    if p_id is null then
      insert into public.kfc_purchase_invoices (supplier_id, invoice_ref, invoice_date, due_date, total_cents, vat_cents, note, created_by)
      values (p_supplier, v_ref, coalesce(p_invoice_date, (now() at time zone 'Europe/Amsterdam')::date), p_due_date,
              p_total_cents, coalesce(p_vat_cents, 0), nullif(btrim(coalesce(p_note, '')), ''), p_user)
      returning id into v_id;
    else
      select status into v_status from public.kfc_purchase_invoices where id = p_id for update;
      if not found then raise exception 'KFC_NO_PURCHASE_INVOICE'; end if;
      if v_status <> 'draft' then raise exception 'KFC_INVOICE_NOT_DRAFT'; end if;
      update public.kfc_purchase_invoices
         set supplier_id = p_supplier, invoice_ref = v_ref,
             invoice_date = coalesce(p_invoice_date, (now() at time zone 'Europe/Amsterdam')::date), due_date = p_due_date,
             total_cents = p_total_cents, vat_cents = coalesce(p_vat_cents, 0),
             note = nullif(btrim(coalesce(p_note, '')), ''), updated_at = now()
       where id = p_id;
      delete from public.kfc_purchase_invoice_lines where invoice_id = p_id;
      v_id := p_id;
    end if;
  exception when unique_violation then
    raise exception 'KFC_DUPLICATE_INVOICE';
  end;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_no := v_no + 1;
    v_kind := coalesce(v_line->>'kind', 'goods');
    v_qty := coalesce((v_line->>'quantity')::integer, 1);
    v_total := (v_line->>'line_total_cents')::integer;
    v_desc := nullif(left(btrim(coalesce(v_line->>'description', '')), 200), '');
    if v_kind not in ('goods', 'charge') or v_qty <= 0 or v_qty > 1000000 or v_total is null or v_total < 0 then
      raise exception 'KFC_BAD_INVOICE_LINE';
    end if;
    v_po_line := nullif(v_line->>'po_line_id', '')::uuid;
    v_article := nullif(btrim(coalesce(v_line->>'article_code', '')), '');

    if v_kind = 'charge' then
      v_po_line := null; v_article := null;
      if v_desc is null then raise exception 'KFC_BAD_INVOICE_LINE'; end if;
    elsif v_po_line is not null then
      select l.article_code, o.supplier_id, o.status into v_po_article, v_po_supplier, v_po_status
        from public.kfc_purchase_order_lines l join public.kfc_purchase_orders o on o.id = l.po_id
       where l.id = v_po_line;
      if not found then raise exception 'KFC_NO_PO_LINE'; end if;
      if v_po_supplier is distinct from p_supplier then raise exception 'KFC_PO_SUPPLIER'; end if;
      if v_po_status = 'cancelled' then raise exception 'KFC_PO_CANCELLED'; end if;
      if v_article is not null and v_article <> v_po_article then raise exception 'KFC_BAD_INVOICE_LINE'; end if;
      -- One order line once per invoice: two lines for it would bill the same receipts twice.
      if exists (select 1 from public.kfc_purchase_invoice_lines where invoice_id = v_id and po_line_id = v_po_line) then
        raise exception 'KFC_BAD_INVOICE_LINE';
      end if;
      v_article := v_po_article;
    else
      if v_article is null or not exists (select 1 from public.kfc_articles where code = v_article) then
        raise exception 'KFC_BAD_INVOICE_LINE';
      end if;
    end if;

    insert into public.kfc_purchase_invoice_lines (invoice_id, line_no, kind, po_line_id, article_code, description, quantity, line_total_cents)
    values (v_id, v_no, v_kind, v_po_line, v_article, v_desc, v_qty, v_total);
  end loop;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- Cost correction of one article: p_delta_cents (total, + = dearer) over
-- p_units received units. Returns what went into the average and what did not.
-- Books a 'revaluation' move (quantity 0) so the ledger shows the new average.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_revalue_article(
  p_article text, p_units integer, p_delta_cents numeric, p_key text, p_note text, p_user uuid default null,
  out o_stock_adjust_cents numeric, out o_variance_cents numeric, out o_avg_shift_cents numeric, out o_on_hand integer
) language plpgsql set search_path = '' as $$
declare v_avg numeric(14,4); v_on_hand bigint; v_new numeric(14,4);
begin
  o_stock_adjust_cents := 0; o_variance_cents := 0; o_avg_shift_cents := 0; o_on_hand := null;
  if p_delta_cents is null or p_delta_cents = 0 or p_units is null or p_units <= 0 then return; end if;
  -- Same lock the average trigger (0137) takes: receipts and corrections of one article serialise.
  select avg_cost_cents into v_avg from public.kfc_articles where code = p_article for no key update;
  if not found then raise exception 'KFC_BAD_INVOICE_LINE'; end if;
  select coalesce(sum(delta), 0) into v_on_hand from public.kfc_stock_moves where article_code = p_article;
  o_on_hand := v_on_hand::integer;
  if v_on_hand <= 0 or v_avg is null then
    o_variance_cents := p_delta_cents;   -- nothing on the shelf (or no average) to correct
    return;
  end if;
  o_stock_adjust_cents := round(p_delta_cents * least(v_on_hand, p_units) / p_units, 4);
  v_new := round(v_avg + o_stock_adjust_cents / v_on_hand, 4);
  if v_new < 0 then   -- a credit larger than the stock is worth: the average stops at 0
    o_stock_adjust_cents := round(-v_avg * v_on_hand, 4);
    v_new := 0;
  end if;
  o_variance_cents := p_delta_cents - o_stock_adjust_cents;
  if o_stock_adjust_cents = 0 then return; end if;
  o_avg_shift_cents := v_new - v_avg;
  update public.kfc_articles set avg_cost_cents = v_new where code = p_article;
  -- The 0137 trigger stamps this row with the new average (unit cost and avg_cost_after_cents).
  insert into public.kfc_stock_moves (article_code, location_id, delta, reason, note, created_by, idempotency_key)
  values (p_article, null, 0, 'revaluation', left(p_note, 300), p_user, p_key);
end $$;

-- ---------------------------------------------------------------------------
-- Take a correction out again (cancel). At confirm the average moved by
-- p_avg_shift_cents per unit while p_on_hand_then units were on hand. Of those
-- units at most least(on hand now, on hand then) are still here; the value they
-- carry is taken out and spread over what is on hand now. Units that left took
-- their share with them (those sales keep their cost); units that arrived since
-- never carried it.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_undo_revaluation(
  p_article text, p_avg_shift_cents numeric, p_on_hand_then integer, p_key text, p_note text, p_user uuid default null
) returns void language plpgsql set search_path = '' as $$
declare v_avg numeric(14,4); v_on_hand bigint; v_new numeric(14,4);
begin
  if p_avg_shift_cents is null or p_avg_shift_cents = 0 or p_on_hand_then is null or p_on_hand_then <= 0 then return; end if;
  select avg_cost_cents into v_avg from public.kfc_articles where code = p_article for no key update;
  if not found or v_avg is null then return; end if;
  select coalesce(sum(delta), 0) into v_on_hand from public.kfc_stock_moves where article_code = p_article;
  if v_on_hand <= 0 then return; end if;   -- every unit that carried the correction has left
  v_new := greatest(round(v_avg - p_avg_shift_cents * least(v_on_hand, p_on_hand_then) / v_on_hand, 4), 0);
  if v_new = v_avg then return; end if;
  update public.kfc_articles set avg_cost_cents = v_new where code = p_article;
  insert into public.kfc_stock_moves (article_code, location_id, delta, reason, note, created_by, idempotency_key)
  values (p_article, null, 0, 'revaluation', left(p_note, 300), p_user, p_key);
end $$;

-- ---------------------------------------------------------------------------
-- Confirm: ledger entry, receipt match, cost correction. See the header.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_confirm_purchase_invoice(p_invoice uuid, p_user uuid default null)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_inv public.kfc_purchase_invoices; v_line record; v_move record;
  v_sum bigint; v_entry bigint; v_entry_amount integer; v_posted boolean := false; v_po uuid; v_po_count integer;
  v_unit numeric; v_left integer; v_take integer; v_basis numeric; v_delta numeric; v_reval integer;
  v_adj numeric; v_var numeric; v_invoiced bigint; v_total_adj numeric := 0; v_total_var numeric := 0;
  v_po_qty integer; v_po_received integer; v_po_cost integer; v_shift numeric; v_then integer; v_prev_price integer;
begin
  select * into v_inv from public.kfc_purchase_invoices where id = p_invoice for update;
  if not found then raise exception 'KFC_NO_PURCHASE_INVOICE'; end if;
  if v_inv.status = 'confirmed' then return jsonb_build_object('id', v_inv.id, 'already', true); end if;
  if v_inv.status <> 'draft' then raise exception 'KFC_INVOICE_NOT_DRAFT'; end if;

  select sum(line_total_cents) into v_sum from public.kfc_purchase_invoice_lines where invoice_id = p_invoice;
  if v_sum is null then raise exception 'KFC_INVOICE_NO_LINES'; end if;
  if abs(v_sum + v_inv.vat_cents - v_inv.total_cents) > 5 then raise exception 'KFC_INVOICE_TOTAL_MISMATCH'; end if;

  -- One lock order for confirm and cancel, so they cannot deadlock with each other or with a receipt:
  -- supplier ledger, then order lines (by id), then articles (by code). kfc_receive_po_line takes
  -- order line then article (0110 + the 0137 trigger): the same direction.
  perform pg_advisory_xact_lock(hashtext('kfc_supplier_ledger:' || v_inv.supplier_id::text));
  perform 1 from public.kfc_purchase_order_lines
    where id in (select po_line_id from public.kfc_purchase_invoice_lines where invoice_id = p_invoice and po_line_id is not null)
    order by id for update;
  perform 1 from public.kfc_articles
    where code in (select article_code from public.kfc_purchase_invoice_lines where invoice_id = p_invoice and article_code is not null)
    order by code for no key update;

  -- Crediteur entry: link the one already booked as a total, or book it now.
  select e.id, e.amount_cents into v_entry, v_entry_amount from public.kfc_supplier_ledger e
   where e.supplier_id = v_inv.supplier_id and e.entry_type = 'invoice' and lower(e.invoice_ref) = lower(btrim(v_inv.invoice_ref))
     and not exists (select 1 from public.kfc_supplier_ledger r where r.reverses_entry_id = e.id)
   order by e.id limit 1;
  if found then
    if v_entry_amount <> v_inv.total_cents then raise exception 'KFC_INVOICE_LEDGER_MISMATCH'; end if;
  else
    select count(distinct l.po_id), (array_agg(distinct l.po_id))[1] into v_po_count, v_po
      from public.kfc_purchase_invoice_lines il join public.kfc_purchase_order_lines l on l.id = il.po_line_id
     where il.invoice_id = p_invoice;
    v_entry := public.kfc_post_supplier_entry(v_inv.supplier_id, 'invoice', v_inv.total_cents, 'pinv:' || v_inv.id::text,
      v_inv.invoice_date, v_inv.due_date, v_inv.invoice_ref, case when v_po_count = 1 then v_po end,
      v_inv.vat_cents, v_inv.note, p_user, null);
    v_posted := true;
  end if;

  for v_line in
    select il.id, il.po_line_id, il.article_code, il.quantity, il.line_total_cents
      from public.kfc_purchase_invoice_lines il
     where il.invoice_id = p_invoice and il.kind = 'goods'
     order by il.line_no
  loop
    v_unit := v_line.line_total_cents::numeric / v_line.quantity;
    v_reval := 0; v_delta := 0; v_adj := 0; v_var := 0; v_shift := 0; v_then := null; v_po_cost := null;

    if v_line.po_line_id is not null then
      -- Read under the lock taken above: a receipt or another invoice may have committed while we waited.
      select quantity, received, unit_cost_cents into v_po_qty, v_po_received, v_po_cost
        from public.kfc_purchase_order_lines where id = v_line.po_line_id;
      select coalesce(sum(il2.quantity), 0) into v_invoiced
        from public.kfc_purchase_invoice_lines il2 join public.kfc_purchase_invoices i2 on i2.id = il2.invoice_id
       where il2.po_line_id = v_line.po_line_id and i2.status = 'confirmed';
      if v_invoiced + v_line.quantity > greatest(v_po_qty, v_po_received) then raise exception 'KFC_OVER_INVOICED'; end if;

      -- Match to the receipts of this order line, oldest first, skipping what earlier invoices billed.
      v_left := v_line.quantity;
      for v_move in
        select m.id, m.unit_cost_cents, m.avg_cost_after_cents,
               m.delta - coalesce((select sum(r.quantity) from public.kfc_purchase_invoice_receipts r
                                     join public.kfc_purchase_invoice_lines rl on rl.id = r.invoice_line_id
                                     join public.kfc_purchase_invoices ri on ri.id = rl.invoice_id
                                    where r.move_id = m.id and ri.status = 'confirmed'), 0) as open_qty
          from public.kfc_stock_moves m
         where m.purchase_order_line_id = v_line.po_line_id and m.reason = 'received' and m.delta > 0
         order by m.created_at, m.id
      loop
        exit when v_left <= 0;
        continue when v_move.open_qty <= 0;
        v_take := least(v_left, v_move.open_qty)::integer;
        -- A receipt without a price joined the stock at the average of that moment.
        v_basis := coalesce(v_move.unit_cost_cents::numeric, v_move.avg_cost_after_cents);
        insert into public.kfc_purchase_invoice_receipts (invoice_line_id, move_id, quantity, receipt_unit_cost_cents)
        values (v_line.id, v_move.id, v_take, v_basis);
        if v_basis is not null then v_delta := v_delta + (v_unit - v_basis) * v_take; end if;
        v_reval := v_reval + v_take;
        v_left := v_left - v_take;
      end loop;

      if v_reval > 0 and v_delta <> 0 then
        select r.o_stock_adjust_cents, r.o_variance_cents, r.o_avg_shift_cents, r.o_on_hand into v_adj, v_var, v_shift, v_then
          from public.kfc_revalue_article(v_line.article_code, v_reval, v_delta, 'pinv:' || v_line.id::text || ':reval',
                 'Inkoopfactuur ' || v_inv.invoice_ref || ': kostprijs gecorrigeerd', p_user) r;
      end if;

      -- Units that still have to arrive come in at the invoice price.
      if v_po_cost is distinct from round(v_unit)::integer then
        update public.kfc_purchase_order_lines set unit_cost_cents = round(v_unit)::integer where id = v_line.po_line_id;
      end if;
    end if;

    -- First known cost: stock that came in without any price takes the invoice price.
    update public.kfc_articles set avg_cost_cents = round(v_unit, 4)
     where code = v_line.article_code and avg_cost_cents is null
       and (select coalesce(sum(delta), 0) from public.kfc_stock_moves where article_code = v_line.article_code) > 0;
    if found then
      insert into public.kfc_stock_moves (article_code, location_id, delta, reason, note, created_by, idempotency_key)
      values (v_line.article_code, null, 0, 'revaluation',
              left('Inkoopfactuur ' || v_inv.invoice_ref || ': eerste bekende kostprijs', 300), p_user, 'pinv:' || v_line.id::text || ':first');
    end if;

    select purchase_price_cents into v_prev_price from public.kfc_articles where code = v_line.article_code;
    update public.kfc_articles set purchase_price_cents = round(v_unit)::integer, updated_at = now() where code = v_line.article_code;

    update public.kfc_purchase_invoice_lines
       set po_unit_cost_cents = v_po_cost, revalued_qty = v_reval, cost_delta_cents = round(v_delta, 4),
           stock_adjust_cents = v_adj, variance_cents = v_var,
           avg_shift_cents = v_shift, on_hand_then = v_then, prev_purchase_price_cents = v_prev_price
     where id = v_line.id;
    v_total_adj := v_total_adj + v_adj;
    v_total_var := v_total_var + v_var;
  end loop;

  update public.kfc_purchase_invoices
     set status = 'confirmed', ledger_entry_id = v_entry, ledger_posted = v_posted,
         confirmed_by = p_user, confirmed_at = now(), updated_at = now()
   where id = p_invoice;

  return jsonb_build_object('id', v_inv.id, 'ledger_entry_id', v_entry, 'ledger_posted', v_posted,
    'stock_adjust_cents', round(v_total_adj), 'variance_cents', round(v_total_var));
end $$;

-- ---------------------------------------------------------------------------
-- Cancel. A draft is simply dropped. A confirmed invoice:
--   * the correction is taken out of the average again for the units that are
--     still on the shelf (kfc_undo_revaluation);
--   * the order line gets the price of the latest invoice that still stands for
--     it, or else the price the order had before any invoice;
--   * the article's last purchase price is put back the same way, but only when
--     this invoice was the last thing that set it;
--   * the crediteur entry is reversed when confirming booked it.
-- A "first known cost" is left as it is: a price is better than none.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_cancel_purchase_invoice(p_invoice uuid, p_user uuid default null, p_note text default null)
returns void language plpgsql set search_path = '' as $$
declare v_inv public.kfc_purchase_invoices; v_line record; v_note text; v_price integer; v_this integer;
begin
  select * into v_inv from public.kfc_purchase_invoices where id = p_invoice for update;
  if not found then raise exception 'KFC_NO_PURCHASE_INVOICE'; end if;
  if v_inv.status = 'cancelled' then return; end if;
  v_note := nullif(btrim(coalesce(p_note, '')), '');

  if v_inv.status = 'confirmed' then
    if v_note is null then raise exception 'KFC_CANCEL_NOTE_REQUIRED'; end if;
    -- The same lock order as confirm.
    perform pg_advisory_xact_lock(hashtext('kfc_supplier_ledger:' || v_inv.supplier_id::text));
    perform 1 from public.kfc_purchase_order_lines
      where id in (select po_line_id from public.kfc_purchase_invoice_lines where invoice_id = p_invoice and po_line_id is not null)
      order by id for update;
    perform 1 from public.kfc_articles
      where code in (select article_code from public.kfc_purchase_invoice_lines where invoice_id = p_invoice and article_code is not null)
      order by code for no key update;

    for v_line in
      select id, po_line_id, article_code, quantity, line_total_cents, avg_shift_cents, on_hand_then
        from public.kfc_purchase_invoice_lines where invoice_id = p_invoice and kind = 'goods' order by line_no desc
    loop
      perform public.kfc_undo_revaluation(v_line.article_code, v_line.avg_shift_cents, v_line.on_hand_then,
        'pinv:' || v_line.id::text || ':undo', 'Inkoopfactuur ' || v_inv.invoice_ref || ' geannuleerd: kostprijscorrectie teruggedraaid', p_user);
      v_this := round(v_line.line_total_cents::numeric / v_line.quantity)::integer;

      if v_line.po_line_id is not null then
        select round(il.line_total_cents::numeric / il.quantity)::integer into v_price
          from public.kfc_purchase_invoice_lines il join public.kfc_purchase_invoices i on i.id = il.invoice_id
         where il.po_line_id = v_line.po_line_id and i.status = 'confirmed' and i.id <> p_invoice
         order by i.confirmed_at desc, il.id limit 1;
        if not found then
          -- No invoice stands any more: the price the order had before its first invoice (this one included).
          select il.po_unit_cost_cents into v_price
            from public.kfc_purchase_invoice_lines il join public.kfc_purchase_invoices i on i.id = il.invoice_id
           where il.po_line_id = v_line.po_line_id and i.confirmed_at is not null
           order by i.confirmed_at, il.id limit 1;
        end if;
        update public.kfc_purchase_order_lines set unit_cost_cents = v_price
         where id = v_line.po_line_id and unit_cost_cents is distinct from v_price;
      end if;

      -- Last purchase price: only when this invoice was the last to set it. Another value means an edit
      -- or a later invoice set it; a priced receipt after this invoice set it too, even to the same amount.
      if (select purchase_price_cents from public.kfc_articles where code = v_line.article_code) is not distinct from v_this
         and not exists (select 1 from public.kfc_stock_moves m
                          where m.article_code = v_line.article_code and m.reason = 'received' and m.delta > 0
                            and m.unit_cost_cents is not null and m.created_at > v_inv.confirmed_at) then
        select round(il.line_total_cents::numeric / il.quantity)::integer into v_price
          from public.kfc_purchase_invoice_lines il join public.kfc_purchase_invoices i on i.id = il.invoice_id
         where il.article_code = v_line.article_code and il.kind = 'goods' and i.status = 'confirmed' and i.id <> p_invoice
         order by i.confirmed_at desc, il.id limit 1;
        if not found then
          -- The price from before this invoice; when an invoice that was confirmed earlier was cancelled
          -- after this one was booked, the price from before that one.
          select il.prev_purchase_price_cents into v_price
            from public.kfc_purchase_invoice_lines il join public.kfc_purchase_invoices i on i.id = il.invoice_id
           where il.article_code = v_line.article_code and il.kind = 'goods' and i.confirmed_at is not null
             and (i.id = p_invoice or (i.status = 'cancelled' and i.cancelled_at >= v_inv.confirmed_at))
           order by i.confirmed_at, il.id limit 1;
        end if;
        update public.kfc_articles set purchase_price_cents = v_price, updated_at = now()
         where code = v_line.article_code and purchase_price_cents is distinct from v_price;
      end if;
    end loop;
    if v_inv.ledger_posted and v_inv.ledger_entry_id is not null then
      perform public.kfc_reverse_supplier_entry(v_inv.ledger_entry_id, 'pinv:' || v_inv.id::text || ':cancel', p_user, v_note);
    end if;
  end if;

  update public.kfc_purchase_invoices
     set status = 'cancelled', cancelled_by = p_user, cancelled_at = now(), cancel_note = v_note, updated_at = now()
   where id = p_invoice;
end $$;

-- ---------------------------------------------------------------------------
-- Views
-- ---------------------------------------------------------------------------
-- Three-way match per invoice line. order_unit_cost_cents is the order price as
-- it was before this invoice (a confirmed invoice overwrote the order line).
create or replace view public.kfc_purchase_invoice_match as
select il.id as line_id, il.invoice_id, il.line_no, il.kind, il.po_line_id, l.po_id,
       il.article_code, a.name as article_name, a.sku, il.description,
       il.quantity, il.line_total_cents,
       round(il.line_total_cents::numeric / il.quantity, 4) as unit_cost_cents,
       l.quantity as ordered, l.received,
       coalesce((select sum(o.quantity) from public.kfc_purchase_invoice_lines o
                   join public.kfc_purchase_invoices oi on oi.id = o.invoice_id
                  where o.po_line_id = il.po_line_id and o.id <> il.id and oi.status = 'confirmed'), 0)::integer as invoiced_elsewhere,
       case when i.status = 'draft' then l.unit_cost_cents else il.po_unit_cost_cents end as order_unit_cost_cents,
       il.revalued_qty, il.cost_delta_cents, il.stock_adjust_cents, il.variance_cents
  from public.kfc_purchase_invoice_lines il
  join public.kfc_purchase_invoices i on i.id = il.invoice_id
  left join public.kfc_purchase_order_lines l on l.id = il.po_line_id
  left join public.kfc_articles a on a.code = il.article_code;

-- Received on an order but not (fully) billed by an invoice with lines.
-- total_only_invoice: the order has a crediteur invoice that was booked as a
-- total (the old way), so it may be paid for although no lines say so.
create or replace view public.kfc_received_not_invoiced as
select l.id as po_line_id, l.po_id, o.supplier_id, o.supplier as supplier_name, o.status,
       l.article_code, a.name as article_name, a.sku,
       l.quantity as ordered, l.received, coalesce(b.invoiced, 0)::integer as invoiced,
       (l.received - coalesce(b.invoiced, 0))::integer as open_quantity,
       l.unit_cost_cents,
       (select max(m.created_at) from public.kfc_stock_moves m where m.purchase_order_line_id = l.id and m.reason = 'received') as last_receipt_at,
       exists (select 1 from public.kfc_supplier_ledger e
                where e.purchase_order_id = l.po_id and e.entry_type = 'invoice'
                  and not exists (select 1 from public.kfc_supplier_ledger r where r.reverses_entry_id = e.id)
                  and not exists (select 1 from public.kfc_purchase_invoices pi where pi.ledger_entry_id = e.id and pi.status = 'confirmed')) as total_only_invoice
  from public.kfc_purchase_order_lines l
  join public.kfc_purchase_orders o on o.id = l.po_id
  join public.kfc_articles a on a.code = l.article_code
  left join lateral (
    select sum(il.quantity) as invoiced
      from public.kfc_purchase_invoice_lines il join public.kfc_purchase_invoices i on i.id = il.invoice_id
     where il.po_line_id = l.id and i.status = 'confirmed'
  ) b on true
 where o.status <> 'cancelled' and l.received > coalesce(b.invoiced, 0);

-- Security ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['kfc_purchase_invoices', 'kfc_purchase_invoice_lines', 'kfc_purchase_invoice_receipts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
revoke all on public.kfc_purchase_invoice_match, public.kfc_received_not_invoiced from public, anon, authenticated;
grant select on public.kfc_purchase_invoice_match, public.kfc_received_not_invoiced to service_role;
grant usage, select on sequence public.kfc_purchase_invoice_receipts_id_seq to service_role;

revoke all on function public.kfc_save_purchase_invoice(uuid, uuid, text, date, date, integer, integer, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.kfc_revalue_article(text, integer, numeric, text, text, uuid) from public, anon, authenticated;
revoke all on function public.kfc_undo_revaluation(text, numeric, integer, text, text, uuid) from public, anon, authenticated;
grant execute on function public.kfc_undo_revaluation(text, numeric, integer, text, text, uuid) to service_role;
revoke all on function public.kfc_confirm_purchase_invoice(uuid, uuid) from public, anon, authenticated;
revoke all on function public.kfc_cancel_purchase_invoice(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.kfc_save_purchase_invoice(uuid, uuid, text, date, date, integer, integer, text, jsonb, uuid) to service_role;
grant execute on function public.kfc_revalue_article(text, integer, numeric, text, text, uuid) to service_role;
grant execute on function public.kfc_confirm_purchase_invoice(uuid, uuid) to service_role;
grant execute on function public.kfc_cancel_purchase_invoice(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
