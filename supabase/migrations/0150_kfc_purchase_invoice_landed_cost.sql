-- ============================================================================
-- 0150: KeyForCars purchase invoices, phase 2: foreign currency and landed cost.
--
-- 0149 booked a supplier invoice with lines in euro and left its charge lines
-- (freight, duty) out of the cost. A key bought abroad came into stock at the
-- bare goods price. This migration lets the invoice be in its own currency and
-- puts the charges into the cost of the keys: what a key really cost in euro.
--
-- What this adds
--   kfc_purchase_invoices.currency / fx_rate / fx_rate_date / fx_source
--                                  the invoice currency and its rate: units of
--                                  that currency per 1 EUR (ECB convention).
--                                  EUR always has rate 1; another currency needs
--                                  a rate other than 1 and its date (KFC_FX_RATE)
--   doc_total_cents / doc_vat_cents (invoice), doc_total_cents (line)
--                                  the amounts as printed, in the invoice
--                                  currency. The euro columns of 0149 stay what
--                                  everything downstream reads: euro =
--                                  round(doc / fx_rate), per amount
--   charge_basis                   how the charges are spread: 'value'
--                                  (default), 'quantity' or 'none'
--   kfc_purchase_invoice_lines.allocated_charge_cents
--                                  the line's euro share of the charges on its
--                                  own invoice, written at confirm
--   kfc_fx_rates                   ECB rates as fetched (src/lib/kfcFx.ts)
--   kfc_purchase_invoice_charge_targets
--                                  a cost invoice (forwarder, customs) and the
--                                  earlier invoices it belongs to
--   kfc_purchase_invoice_allocations
--                                  what a confirmed cost invoice put on each
--                                  goods line of its targets, and what that did
--   kfc_invoice_line_unit_cost     THE unit cost of an invoice line from now on:
--                                  (euro line total + allocated_charge_cents
--                                   + allocations of confirmed cost invoices)
--                                  / quantity. Confirm, cancel and the match
--                                  view use it wherever 0149 used
--                                  line_total_cents / quantity
--   kfc_allocate_charge            the spreading rule, below
--
-- Spreading (kfc_allocate_charge; src/lib/landedCost.ts is the same for the
-- editor's preview): the total C (euro) over goods lines, weight = the line's
-- euro total ('value') or its quantity ('quantity'); when every value is 0,
-- quantity. Each part is round(C × w / Σw, 4); the last line takes the rest,
-- so the parts add up to C exactly. A charge may be negative (a discount).
--
-- Confirming an invoice (on top of 0149)
--   1. The total check runs on the printed amounts: lines + btw = total in the
--      invoice currency (5 cents allowed). The crediteur entry is in euro.
--   2. Charges on the invoice itself are spread over its goods lines (unless
--      charge_basis = 'none') before the goods lines are booked, so the receipt
--      match, the revaluation, the order line price and the last purchase price
--      all take the landed unit cost.
--   3. The order-line trigger of 0130 copies the landed price into the supplier
--      price list; right after, last_price_cents goes back to the goods price
--      round(line total / quantity), so that list keeps comparing goods prices.
--
-- A cost invoice: charge lines only, a basis other than 'none', and targets that
-- are other confirmed invoices with goods lines (any supplier), else
-- KFC_BAD_CHARGE_INVOICE. Confirming it books its own crediteur entry and
-- spreads C over the goods lines of all targets together (target id, line
-- order). Per target line, with old / new = its unit cost without / with this
-- allocation:
--   received_units = least(quantity, order line received), or quantity for a
--                    line without an order
--   kfc_revalue_article(article, received_units, amount × received_units /
--                       quantity): the part on units still on hand goes into
--                       the average, the rest is variance (sold units keep
--                       their cost); its results are kept on the allocation
--   the order line price and the article's last purchase price move from
--   round(old) to round(new) only when they still hold round(old) (compare and
--   swap: a later edit or invoice is left alone); then the supplier price list
--   goes back to the goods price as above.
-- Known and accepted approximation: received_units uses the order line's total
-- received. When several invoices share one order line that is only partly
-- received, this can overstate the units that arrived for this invoice.
--
-- Cancelling
--   A cost invoice: per allocation kfc_undo_revaluation with the stored shift,
--   the two prices back from round(new) to round(old) by compare and swap (new
--   is computed while it is still confirmed), its crediteur entry reversed.
--   A goods invoice that a confirmed cost invoice still raises is refused
--   (KFC_INVOICE_HAS_CHARGES): cancel the cost invoice first.
--
-- Lock order, as 0149, for confirm and cancel: the invoice row, then (a cost
-- invoice) its target invoice rows by id, then the supplier ledger advisory
-- lock, then order lines by id and articles by code, both sets including the
-- goods lines of the targets.
--
-- Not here: reading invoices from pdf / photo / UBL, an exchange difference at
-- payment (booked by hand), price variance in the profit report.
--
-- Idempotent; server-only like 0149 (service_role). Deploy after 0149, before
-- the code.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------
alter table public.kfc_purchase_invoices add column if not exists currency text not null default 'EUR';
alter table public.kfc_purchase_invoices add column if not exists fx_rate numeric(18,8) not null default 1;
alter table public.kfc_purchase_invoices add column if not exists fx_rate_date date;
alter table public.kfc_purchase_invoices add column if not exists fx_source text not null default 'none';
alter table public.kfc_purchase_invoices add column if not exists doc_total_cents integer;
alter table public.kfc_purchase_invoices add column if not exists doc_vat_cents integer;
alter table public.kfc_purchase_invoices add column if not exists charge_basis text not null default 'value';
update public.kfc_purchase_invoices set doc_total_cents = total_cents where doc_total_cents is null;
update public.kfc_purchase_invoices set doc_vat_cents = vat_cents where doc_vat_cents is null;
alter table public.kfc_purchase_invoices alter column doc_total_cents set not null;
alter table public.kfc_purchase_invoices alter column doc_vat_cents set not null;

alter table public.kfc_purchase_invoices drop constraint if exists kfc_purchase_invoices_currency_check;
alter table public.kfc_purchase_invoices add constraint kfc_purchase_invoices_currency_check check (currency ~ '^[A-Z]{3}$');
alter table public.kfc_purchase_invoices drop constraint if exists kfc_purchase_invoices_fx_rate_check;
alter table public.kfc_purchase_invoices add constraint kfc_purchase_invoices_fx_rate_check check (fx_rate > 0);
alter table public.kfc_purchase_invoices drop constraint if exists kfc_purchase_invoices_fx_eur;
alter table public.kfc_purchase_invoices add constraint kfc_purchase_invoices_fx_eur check (currency <> 'EUR' or fx_rate = 1);
alter table public.kfc_purchase_invoices drop constraint if exists kfc_purchase_invoices_fx_source_check;
alter table public.kfc_purchase_invoices add constraint kfc_purchase_invoices_fx_source_check check (fx_source in ('none', 'ecb', 'manual'));
alter table public.kfc_purchase_invoices drop constraint if exists kfc_purchase_invoices_charge_basis_check;
alter table public.kfc_purchase_invoices add constraint kfc_purchase_invoices_charge_basis_check check (charge_basis in ('value', 'quantity', 'none'));
alter table public.kfc_purchase_invoices drop constraint if exists kfc_purchase_invoices_doc_amounts;
alter table public.kfc_purchase_invoices add constraint kfc_purchase_invoices_doc_amounts
  check (doc_total_cents > 0 and doc_vat_cents >= 0 and doc_vat_cents <= doc_total_cents);

alter table public.kfc_purchase_invoice_lines add column if not exists doc_total_cents integer;
alter table public.kfc_purchase_invoice_lines add column if not exists allocated_charge_cents numeric(16,4) not null default 0;
update public.kfc_purchase_invoice_lines set doc_total_cents = line_total_cents where doc_total_cents is null;
alter table public.kfc_purchase_invoice_lines alter column doc_total_cents set not null;

-- A charge may be negative (a discount line). 0149 created an unnamed check "line_total_cents >= 0".
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.kfc_purchase_invoice_lines'::regclass and contype = 'c'
       and conname not in ('kfc_purchase_invoice_lines_total_sign', 'kfc_purchase_invoice_lines_doc_sign')
       and pg_get_constraintdef(oid) ~ 'line_total_cents >= 0'
  loop
    execute format('alter table public.kfc_purchase_invoice_lines drop constraint %I', c);
  end loop;
end $$;
alter table public.kfc_purchase_invoice_lines drop constraint if exists kfc_purchase_invoice_lines_total_sign;
alter table public.kfc_purchase_invoice_lines add constraint kfc_purchase_invoice_lines_total_sign check (line_total_cents >= 0 or kind = 'charge');
alter table public.kfc_purchase_invoice_lines drop constraint if exists kfc_purchase_invoice_lines_doc_sign;
alter table public.kfc_purchase_invoice_lines add constraint kfc_purchase_invoice_lines_doc_sign check (doc_total_cents >= 0 or kind = 'charge');

-- ECB reference rates, as fetched (units of the currency per 1 EUR).
create table if not exists public.kfc_fx_rates (
  currency   text not null check (currency ~ '^[A-Z]{3}$'),
  rate_date  date not null,
  rate       numeric(18,8) not null check (rate > 0),
  source     text not null default 'ecb',
  fetched_at timestamptz not null default now(),
  primary key (currency, rate_date)
);

-- A cost invoice (forwarder, customs) and the earlier goods invoices it belongs to.
create table if not exists public.kfc_purchase_invoice_charge_targets (
  charge_invoice_id uuid not null references public.kfc_purchase_invoices (id) on delete cascade,
  target_invoice_id uuid not null references public.kfc_purchase_invoices (id),
  primary key (charge_invoice_id, target_invoice_id),
  constraint kfc_purchase_invoice_charge_targets_other check (charge_invoice_id <> target_invoice_id)
);
create index if not exists kfc_purchase_invoice_charge_targets_target_idx on public.kfc_purchase_invoice_charge_targets (target_invoice_id);

-- What a confirmed cost invoice put on each goods line of its targets, and what that did (as on a line in 0149).
create table if not exists public.kfc_purchase_invoice_allocations (
  id                 bigserial primary key,
  charge_invoice_id  uuid not null references public.kfc_purchase_invoices (id) on delete cascade,
  target_line_id     uuid not null references public.kfc_purchase_invoice_lines (id),
  amount_cents       numeric(16,4) not null,               -- euro, this line's share of the cost invoice
  received_units     integer not null default 0,           -- units of the line that had arrived
  stock_adjust_cents numeric(16,4) not null default 0,     -- the part that went into the average
  variance_cents     numeric(16,4) not null default 0,     -- the part on units that already left
  avg_shift_cents    numeric(14,4) not null default 0,
  on_hand_then       integer,
  constraint kfc_purchase_invoice_allocations_once unique (charge_invoice_id, target_line_id)
);
create index if not exists kfc_purchase_invoice_allocations_line_idx on public.kfc_purchase_invoice_allocations (target_line_id);

-- ---------------------------------------------------------------------------
-- The unit cost of an invoice line, in euro: goods, plus its share of the
-- charges on its own invoice, plus what confirmed cost invoices put on it.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_invoice_line_unit_cost(p_line uuid) returns numeric
language sql stable set search_path = '' as $$
  select (l.line_total_cents + l.allocated_charge_cents
          + coalesce((select sum(a.amount_cents) from public.kfc_purchase_invoice_allocations a
                        join public.kfc_purchase_invoices c on c.id = a.charge_invoice_id
                       where a.target_line_id = l.id and c.status = 'confirmed'), 0))::numeric / l.quantity
    from public.kfc_purchase_invoice_lines l
   where l.id = p_line
$$;

-- ---------------------------------------------------------------------------
-- Spread p_total (euro cents) over goods lines, in the order given. Weight =
-- the line's euro total ('value') or its quantity ('quantity'); all values 0
-- falls back to quantity. Four decimals; the last line takes the remainder, so
-- the parts add up to p_total exactly. src/lib/landedCost.ts does the same.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_allocate_charge(p_total numeric, p_basis text, p_lines uuid[])
returns table (line_id uuid, amount_cents numeric) language plpgsql stable set search_path = '' as $$
declare v_by_qty boolean; v_sum numeric; v_done numeric := 0; v_n integer; v_row record;
begin
  v_n := coalesce(array_length(p_lines, 1), 0);
  if v_n = 0 or p_total is null then return; end if;
  select coalesce(sum(l.line_total_cents), 0) into v_sum from public.kfc_purchase_invoice_lines l where l.id = any (p_lines);
  v_by_qty := p_basis = 'quantity' or v_sum = 0;
  if v_by_qty then
    select sum(l.quantity) into v_sum from public.kfc_purchase_invoice_lines l where l.id = any (p_lines);
  end if;
  for v_row in
    select u.id, u.n, l.quantity, l.line_total_cents
      from unnest(p_lines) with ordinality as u (id, n)
      join public.kfc_purchase_invoice_lines l on l.id = u.id
     order by u.n
  loop
    line_id := v_row.id;
    if v_row.n = v_n then
      amount_cents := p_total - v_done;
    else
      amount_cents := round(p_total * (case when v_by_qty then v_row.quantity else v_row.line_total_cents end) / v_sum, 4);
    end if;
    v_done := v_done + amount_cents;
    return next;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Draft. Amounts are in the invoice currency; the euro columns get round(doc / rate).
-- p_targets: a cost invoice (charge lines only) spread over these confirmed invoices.
-- ---------------------------------------------------------------------------
drop function if exists public.kfc_save_purchase_invoice(uuid, uuid, text, date, date, integer, integer, text, jsonb, uuid);
drop function if exists public.kfc_save_purchase_invoice(uuid, uuid, text, date, date, integer, integer, text, jsonb, uuid, text, numeric, date, text, text);
create or replace function public.kfc_save_purchase_invoice(
  p_id uuid, p_supplier uuid, p_invoice_ref text, p_invoice_date date, p_due_date date,
  p_total_cents integer, p_vat_cents integer, p_note text, p_lines jsonb, p_user uuid default null,
  p_currency text default 'EUR', p_fx_rate numeric default 1, p_fx_rate_date date default null,
  p_fx_source text default null, p_charge_basis text default 'value', p_targets uuid[] default null
) returns uuid language plpgsql set search_path = '' as $$
declare
  v_id uuid; v_status text; v_ref text; v_line jsonb; v_no integer := 0; v_kind text;
  v_qty integer; v_total integer; v_po_line uuid; v_article text; v_desc text;
  v_po_article text; v_po_supplier uuid; v_po_status text;
  v_cur text; v_rate numeric; v_rate_date date; v_source text; v_basis text; v_eur_total integer; v_eur_vat integer;
  v_targets uuid[];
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

  v_cur := upper(btrim(coalesce(p_currency, 'EUR')));
  v_rate := coalesce(p_fx_rate, 1);
  if v_cur !~ '^[A-Z]{3}$' or v_rate <= 0 or v_rate >= 10000000000 then raise exception 'KFC_FX_RATE'; end if;
  if v_cur = 'EUR' then
    if v_rate <> 1 then raise exception 'KFC_FX_RATE'; end if;
    v_rate_date := null; v_source := 'none';
  else
    if v_rate = 1 or p_fx_rate_date is null then raise exception 'KFC_FX_RATE'; end if;
    v_rate_date := p_fx_rate_date;
    v_source := case when p_fx_source = 'ecb' then 'ecb' else 'manual' end;
  end if;
  v_basis := coalesce(p_charge_basis, 'value');
  if v_basis not in ('value', 'quantity', 'none') then raise exception 'KFC_BAD_AMOUNT'; end if;
  v_eur_total := round(p_total_cents / v_rate)::integer;
  v_eur_vat := round(coalesce(p_vat_cents, 0) / v_rate)::integer;
  if v_eur_total <= 0 then raise exception 'KFC_BAD_AMOUNT'; end if;

  -- A cost invoice: charge lines only, spread (not 'none') over other confirmed invoices that have goods lines.
  select coalesce(array_agg(distinct t), '{}') into v_targets from unnest(coalesce(p_targets, '{}'::uuid[])) t where t is not null;
  if cardinality(v_targets) > 0 then
    if v_basis = 'none' or cardinality(v_targets) > 100 or (p_id is not null and p_id = any (v_targets))
       or exists (select 1 from jsonb_array_elements(p_lines) e where coalesce(e->>'kind', 'goods') <> 'charge')
       or exists (select 1 from unnest(v_targets) t
                   where not exists (select 1 from public.kfc_purchase_invoices i
                                      where i.id = t and i.status = 'confirmed'
                                        and exists (select 1 from public.kfc_purchase_invoice_lines l where l.invoice_id = i.id and l.kind = 'goods'))) then
      raise exception 'KFC_BAD_CHARGE_INVOICE';
    end if;
  end if;

  begin
    if p_id is null then
      insert into public.kfc_purchase_invoices (supplier_id, invoice_ref, invoice_date, due_date, total_cents, vat_cents, note, created_by,
                                                currency, fx_rate, fx_rate_date, fx_source, doc_total_cents, doc_vat_cents, charge_basis)
      values (p_supplier, v_ref, coalesce(p_invoice_date, (now() at time zone 'Europe/Amsterdam')::date), p_due_date,
              v_eur_total, v_eur_vat, nullif(btrim(coalesce(p_note, '')), ''), p_user,
              v_cur, v_rate, v_rate_date, v_source, p_total_cents, coalesce(p_vat_cents, 0), v_basis)
      returning id into v_id;
    else
      select status into v_status from public.kfc_purchase_invoices where id = p_id for update;
      if not found then raise exception 'KFC_NO_PURCHASE_INVOICE'; end if;
      if v_status <> 'draft' then raise exception 'KFC_INVOICE_NOT_DRAFT'; end if;
      update public.kfc_purchase_invoices
         set supplier_id = p_supplier, invoice_ref = v_ref,
             invoice_date = coalesce(p_invoice_date, (now() at time zone 'Europe/Amsterdam')::date), due_date = p_due_date,
             total_cents = v_eur_total, vat_cents = v_eur_vat,
             currency = v_cur, fx_rate = v_rate, fx_rate_date = v_rate_date, fx_source = v_source,
             doc_total_cents = p_total_cents, doc_vat_cents = coalesce(p_vat_cents, 0), charge_basis = v_basis,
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
    -- Only a charge may be negative (a discount).
    if v_kind not in ('goods', 'charge') or v_qty <= 0 or v_qty > 1000000 or v_total is null or (v_total < 0 and v_kind <> 'charge') then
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
      if exists (select 1 from public.kfc_purchase_invoice_lines where invoice_id = v_id and po_line_id = v_po_line) then
        raise exception 'KFC_BAD_INVOICE_LINE';
      end if;
      v_article := v_po_article;
    else
      if v_article is null or not exists (select 1 from public.kfc_articles where code = v_article) then
        raise exception 'KFC_BAD_INVOICE_LINE';
      end if;
    end if;

    insert into public.kfc_purchase_invoice_lines (invoice_id, line_no, kind, po_line_id, article_code, description, quantity, line_total_cents, doc_total_cents)
    values (v_id, v_no, v_kind, v_po_line, v_article, v_desc, v_qty, round(v_total / v_rate)::integer, v_total);
  end loop;

  delete from public.kfc_purchase_invoice_charge_targets where charge_invoice_id = v_id;
  insert into public.kfc_purchase_invoice_charge_targets (charge_invoice_id, target_invoice_id)
  select v_id, t from unnest(v_targets) t;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- Confirm: as 0149, plus the charges spread over the goods lines first; a cost
-- invoice spreads its charges over the goods lines of its targets.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_confirm_purchase_invoice(p_invoice uuid, p_user uuid default null)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_inv public.kfc_purchase_invoices; v_line record; v_move record;
  v_sum bigint; v_doc_sum bigint; v_entry bigint; v_entry_amount integer; v_posted boolean := false; v_po uuid; v_po_count integer;
  v_unit numeric; v_left integer; v_take integer; v_basis numeric; v_delta numeric; v_reval integer;
  v_adj numeric; v_var numeric; v_invoiced bigint; v_total_adj numeric := 0; v_total_var numeric := 0;
  v_po_qty integer; v_po_received integer; v_po_cost integer; v_shift numeric; v_then integer; v_prev_price integer;
  v_charge numeric; v_goods uuid[]; v_targets boolean; v_a record; v_old numeric; v_new numeric; v_alloc bigint; v_units integer;
begin
  select * into v_inv from public.kfc_purchase_invoices where id = p_invoice for update;
  if not found then raise exception 'KFC_NO_PURCHASE_INVOICE'; end if;
  if v_inv.status = 'confirmed' then return jsonb_build_object('id', v_inv.id, 'already', true); end if;
  if v_inv.status <> 'draft' then raise exception 'KFC_INVOICE_NOT_DRAFT'; end if;

  -- A cost invoice: lock its targets (id order, right after its own row) and check they still stand.
  v_targets := exists (select 1 from public.kfc_purchase_invoice_charge_targets where charge_invoice_id = p_invoice);
  if v_targets then
    perform 1 from public.kfc_purchase_invoices
      where id in (select target_invoice_id from public.kfc_purchase_invoice_charge_targets where charge_invoice_id = p_invoice)
      order by id for update;
    if v_inv.charge_basis = 'none'
       or exists (select 1 from public.kfc_purchase_invoice_lines where invoice_id = p_invoice and kind = 'goods')
       or exists (select 1 from public.kfc_purchase_invoice_charge_targets t join public.kfc_purchase_invoices i on i.id = t.target_invoice_id
                   where t.charge_invoice_id = p_invoice and i.status <> 'confirmed') then
      raise exception 'KFC_BAD_CHARGE_INVOICE';
    end if;
  end if;

  -- The total check runs on the amounts as printed (invoice currency).
  select sum(line_total_cents), sum(doc_total_cents) into v_sum, v_doc_sum from public.kfc_purchase_invoice_lines where invoice_id = p_invoice;
  if v_sum is null then raise exception 'KFC_INVOICE_NO_LINES'; end if;
  if abs(v_doc_sum + v_inv.doc_vat_cents - v_inv.doc_total_cents) > 5 then raise exception 'KFC_INVOICE_TOTAL_MISMATCH'; end if;

  -- Lock order (0149): invoice row, supplier ledger, order lines by id, articles by code.
  -- The two ordered sets include the goods lines of the targets of a cost invoice.
  perform pg_advisory_xact_lock(hashtext('kfc_supplier_ledger:' || v_inv.supplier_id::text));
  perform 1 from public.kfc_purchase_order_lines
    where id in (select po_line_id from public.kfc_purchase_invoice_lines
                  where po_line_id is not null
                    and (invoice_id = p_invoice
                         or invoice_id in (select target_invoice_id from public.kfc_purchase_invoice_charge_targets where charge_invoice_id = p_invoice)))
    order by id for update;
  perform 1 from public.kfc_articles
    where code in (select article_code from public.kfc_purchase_invoice_lines
                    where article_code is not null
                      and (invoice_id = p_invoice
                           or invoice_id in (select target_invoice_id from public.kfc_purchase_invoice_charge_targets where charge_invoice_id = p_invoice)))
    order by code for no key update;

  -- Charges on this invoice spread over its goods lines (landed cost).
  if v_inv.charge_basis <> 'none' then
    select coalesce(sum(line_total_cents), 0) into v_charge
      from public.kfc_purchase_invoice_lines where invoice_id = p_invoice and kind = 'charge';
    select array_agg(id order by line_no) into v_goods
      from public.kfc_purchase_invoice_lines where invoice_id = p_invoice and kind = 'goods';
    if v_charge <> 0 and v_goods is not null then
      update public.kfc_purchase_invoice_lines l set allocated_charge_cents = a.amount_cents
        from public.kfc_allocate_charge(v_charge, v_inv.charge_basis, v_goods) a
       where l.id = a.line_id;
    end if;
  end if;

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

  -- A cost invoice: its charges over the goods lines of all targets together (target id, line order).
  if v_targets then
    select coalesce(sum(line_total_cents), 0) into v_charge
      from public.kfc_purchase_invoice_lines where invoice_id = p_invoice and kind = 'charge';
    select array_agg(il.id order by il.invoice_id, il.line_no) into v_goods
      from public.kfc_purchase_invoice_lines il
      join public.kfc_purchase_invoice_charge_targets t on t.target_invoice_id = il.invoice_id and t.charge_invoice_id = p_invoice
     where il.kind = 'goods';
    if v_goods is null then raise exception 'KFC_BAD_CHARGE_INVOICE'; end if;
    for v_a in
      select a.line_id, a.amount_cents as amount, il.quantity, il.po_line_id, il.article_code, il.line_total_cents,
             ti.supplier_id as target_supplier, ti.invoice_ref as target_ref
        from public.kfc_allocate_charge(v_charge, v_inv.charge_basis, v_goods) a
        join public.kfc_purchase_invoice_lines il on il.id = a.line_id
        join public.kfc_purchase_invoices ti on ti.id = il.invoice_id
       order by array_position(v_goods, a.line_id)
    loop
      -- This invoice is still a draft, so the unit cost does not count it yet: old, and new with it.
      v_old := public.kfc_invoice_line_unit_cost(v_a.line_id);
      v_new := v_old + v_a.amount / v_a.quantity;
      insert into public.kfc_purchase_invoice_allocations (charge_invoice_id, target_line_id, amount_cents)
      values (p_invoice, v_a.line_id, v_a.amount) returning id into v_alloc;

      -- Units of the line that arrived (see the header: an order line shared by invoices can overstate this).
      v_units := v_a.quantity;
      if v_a.po_line_id is not null then
        select least(v_a.quantity, received) into v_units from public.kfc_purchase_order_lines where id = v_a.po_line_id;
      end if;
      v_adj := 0; v_var := 0; v_shift := 0; v_then := null;
      if v_units > 0 and v_a.amount <> 0 then
        select r.o_stock_adjust_cents, r.o_variance_cents, r.o_avg_shift_cents, r.o_on_hand into v_adj, v_var, v_shift, v_then
          from public.kfc_revalue_article(v_a.article_code, v_units, v_a.amount * v_units / v_a.quantity, 'pinv:' || v_alloc::text || ':alloc',
                 'Kosten ' || v_inv.invoice_ref || ' verdeeld over inkoopfactuur ' || v_a.target_ref, p_user) r;
      end if;
      update public.kfc_purchase_invoice_allocations
         set received_units = v_units, stock_adjust_cents = v_adj, variance_cents = v_var, avg_shift_cents = v_shift, on_hand_then = v_then
       where id = v_alloc;

      -- Order price and last purchase price follow only when nobody changed them since (compare and swap).
      if v_a.po_line_id is not null and round(v_new) <> round(v_old) then
        update public.kfc_purchase_order_lines set unit_cost_cents = round(v_new)::integer
         where id = v_a.po_line_id and unit_cost_cents = round(v_old)::integer;
        if found then
          update public.kfc_supplier_articles
             set last_price_cents = round(v_a.line_total_cents::numeric / v_a.quantity)::integer, updated_at = now()
           where supplier_id = v_a.target_supplier and article_code = v_a.article_code
             and last_price_cents is distinct from round(v_a.line_total_cents::numeric / v_a.quantity)::integer;
        end if;
      end if;
      update public.kfc_articles set purchase_price_cents = round(v_new)::integer, updated_at = now()
       where code = v_a.article_code and purchase_price_cents = round(v_old)::integer and round(v_new) <> round(v_old);
      v_total_adj := v_total_adj + v_adj;
      v_total_var := v_total_var + v_var;
    end loop;
  end if;

  for v_line in
    select il.id, il.po_line_id, il.article_code, il.quantity, il.line_total_cents
      from public.kfc_purchase_invoice_lines il
     where il.invoice_id = p_invoice and il.kind = 'goods'
     order by il.line_no
  loop
    v_unit := public.kfc_invoice_line_unit_cost(v_line.id);
    v_reval := 0; v_delta := 0; v_adj := 0; v_var := 0; v_shift := 0; v_then := null; v_po_cost := null;

    if v_line.po_line_id is not null then
      select quantity, received, unit_cost_cents into v_po_qty, v_po_received, v_po_cost
        from public.kfc_purchase_order_lines where id = v_line.po_line_id;
      select coalesce(sum(il2.quantity), 0) into v_invoiced
        from public.kfc_purchase_invoice_lines il2 join public.kfc_purchase_invoices i2 on i2.id = il2.invoice_id
       where il2.po_line_id = v_line.po_line_id and i2.status = 'confirmed';
      if v_invoiced + v_line.quantity > greatest(v_po_qty, v_po_received) then raise exception 'KFC_OVER_INVOICED'; end if;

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

      -- Units that still have to arrive come in at the landed price.
      if v_po_cost is distinct from round(v_unit)::integer then
        update public.kfc_purchase_order_lines set unit_cost_cents = round(v_unit)::integer where id = v_line.po_line_id;
      end if;
      -- The order-line trigger (0130) copied that price into the supplier price list; that list compares goods prices.
      update public.kfc_supplier_articles
         set last_price_cents = round(v_line.line_total_cents::numeric / v_line.quantity)::integer, updated_at = now()
       where supplier_id = v_inv.supplier_id and article_code = v_line.article_code
         and last_price_cents is distinct from round(v_line.line_total_cents::numeric / v_line.quantity)::integer;
    end if;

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
-- Cancel: as 0149; every unit price is the landed one (kfc_invoice_line_unit_cost).
-- A cost invoice takes its allocations out; a goods invoice that a confirmed
-- cost invoice still raises is refused (KFC_INVOICE_HAS_CHARGES).
-- ---------------------------------------------------------------------------
create or replace function public.kfc_cancel_purchase_invoice(p_invoice uuid, p_user uuid default null, p_note text default null)
returns void language plpgsql set search_path = '' as $$
declare v_inv public.kfc_purchase_invoices; v_line record; v_note text; v_price integer; v_this integer;
  v_a record; v_old numeric; v_new numeric;
begin
  select * into v_inv from public.kfc_purchase_invoices where id = p_invoice for update;
  if not found then raise exception 'KFC_NO_PURCHASE_INVOICE'; end if;
  if v_inv.status = 'cancelled' then return; end if;
  v_note := nullif(btrim(coalesce(p_note, '')), '');

  if v_inv.status = 'confirmed' then
    if v_note is null then raise exception 'KFC_CANCEL_NOTE_REQUIRED'; end if;
    -- A goods invoice that a cost invoice still raises: that one is cancelled first.
    if exists (select 1 from public.kfc_purchase_invoice_allocations a
                 join public.kfc_purchase_invoice_lines il on il.id = a.target_line_id
                 join public.kfc_purchase_invoices c on c.id = a.charge_invoice_id
                where il.invoice_id = p_invoice and c.status = 'confirmed') then
      raise exception 'KFC_INVOICE_HAS_CHARGES';
    end if;
    -- The confirm order: targets of a cost invoice (id order), supplier ledger, order lines by id, articles by code.
    perform 1 from public.kfc_purchase_invoices
      where id in (select target_invoice_id from public.kfc_purchase_invoice_charge_targets where charge_invoice_id = p_invoice)
      order by id for update;
    perform pg_advisory_xact_lock(hashtext('kfc_supplier_ledger:' || v_inv.supplier_id::text));
    perform 1 from public.kfc_purchase_order_lines
      where id in (select po_line_id from public.kfc_purchase_invoice_lines
                    where po_line_id is not null
                      and (invoice_id = p_invoice
                           or invoice_id in (select target_invoice_id from public.kfc_purchase_invoice_charge_targets where charge_invoice_id = p_invoice)))
      order by id for update;
    perform 1 from public.kfc_articles
      where code in (select article_code from public.kfc_purchase_invoice_lines
                      where article_code is not null
                        and (invoice_id = p_invoice
                             or invoice_id in (select target_invoice_id from public.kfc_purchase_invoice_charge_targets where charge_invoice_id = p_invoice)))
      order by code for no key update;

    -- A cost invoice: take each allocation out again. new = the unit cost with it (still confirmed), old = without.
    for v_a in
      select a.id, a.amount_cents, a.avg_shift_cents, a.on_hand_then, il.id as line_id, il.quantity, il.po_line_id, il.article_code,
             il.line_total_cents, ti.supplier_id as target_supplier, ti.invoice_ref as target_ref
        from public.kfc_purchase_invoice_allocations a
        join public.kfc_purchase_invoice_lines il on il.id = a.target_line_id
        join public.kfc_purchase_invoices ti on ti.id = il.invoice_id
       where a.charge_invoice_id = p_invoice
       order by a.id desc
    loop
      v_new := public.kfc_invoice_line_unit_cost(v_a.line_id);
      v_old := v_new - v_a.amount_cents / v_a.quantity;
      perform public.kfc_undo_revaluation(v_a.article_code, v_a.avg_shift_cents, v_a.on_hand_then, 'pinv:' || v_a.id::text || ':unalloc',
        'Kosten ' || v_inv.invoice_ref || ' geannuleerd: toerekening aan inkoopfactuur ' || v_a.target_ref || ' teruggedraaid', p_user);
      if v_a.po_line_id is not null and round(v_new) <> round(v_old) then
        update public.kfc_purchase_order_lines set unit_cost_cents = round(v_old)::integer
         where id = v_a.po_line_id and unit_cost_cents = round(v_new)::integer;
        if found then
          update public.kfc_supplier_articles
             set last_price_cents = round(v_a.line_total_cents::numeric / v_a.quantity)::integer, updated_at = now()
           where supplier_id = v_a.target_supplier and article_code = v_a.article_code
             and last_price_cents is distinct from round(v_a.line_total_cents::numeric / v_a.quantity)::integer;
        end if;
      end if;
      update public.kfc_articles set purchase_price_cents = round(v_old)::integer, updated_at = now()
       where code = v_a.article_code and purchase_price_cents = round(v_new)::integer and round(v_new) <> round(v_old);
    end loop;

    for v_line in
      select id, po_line_id, article_code, quantity, line_total_cents, avg_shift_cents, on_hand_then
        from public.kfc_purchase_invoice_lines where invoice_id = p_invoice and kind = 'goods' order by line_no desc
    loop
      perform public.kfc_undo_revaluation(v_line.article_code, v_line.avg_shift_cents, v_line.on_hand_then,
        'pinv:' || v_line.id::text || ':undo', 'Inkoopfactuur ' || v_inv.invoice_ref || ' geannuleerd: kostprijscorrectie teruggedraaid', p_user);
      v_this := round(public.kfc_invoice_line_unit_cost(v_line.id))::integer;

      if v_line.po_line_id is not null then
        select round(public.kfc_invoice_line_unit_cost(il.id))::integer into v_price
          from public.kfc_purchase_invoice_lines il join public.kfc_purchase_invoices i on i.id = il.invoice_id
         where il.po_line_id = v_line.po_line_id and i.status = 'confirmed' and i.id <> p_invoice
         order by i.confirmed_at desc, il.id limit 1;
        if not found then
          select il.po_unit_cost_cents into v_price
            from public.kfc_purchase_invoice_lines il join public.kfc_purchase_invoices i on i.id = il.invoice_id
           where il.po_line_id = v_line.po_line_id and i.confirmed_at is not null
           order by i.confirmed_at, il.id limit 1;
        end if;
        update public.kfc_purchase_order_lines set unit_cost_cents = v_price
         where id = v_line.po_line_id and unit_cost_cents is distinct from v_price;
      end if;

      if (select purchase_price_cents from public.kfc_articles where code = v_line.article_code) is not distinct from v_this
         and not exists (select 1 from public.kfc_stock_moves m
                          where m.article_code = v_line.article_code and m.reason = 'received' and m.delta > 0
                            and m.unit_cost_cents is not null and m.created_at > v_inv.confirmed_at) then
        select round(public.kfc_invoice_line_unit_cost(il.id))::integer into v_price
          from public.kfc_purchase_invoice_lines il join public.kfc_purchase_invoices i on i.id = il.invoice_id
         where il.article_code = v_line.article_code and il.kind = 'goods' and i.status = 'confirmed' and i.id <> p_invoice
         order by i.confirmed_at desc, il.id limit 1;
        if not found then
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
-- Match view: unit_cost_cents is the landed unit cost now; new columns at the end.
-- ---------------------------------------------------------------------------
create or replace view public.kfc_purchase_invoice_match as
select il.id as line_id, il.invoice_id, il.line_no, il.kind, il.po_line_id, l.po_id,
       il.article_code, a.name as article_name, a.sku, il.description,
       il.quantity, il.line_total_cents,
       round(public.kfc_invoice_line_unit_cost(il.id), 4) as unit_cost_cents,
       l.quantity as ordered, l.received,
       coalesce((select sum(o.quantity) from public.kfc_purchase_invoice_lines o
                   join public.kfc_purchase_invoices oi on oi.id = o.invoice_id
                  where o.po_line_id = il.po_line_id and o.id <> il.id and oi.status = 'confirmed'), 0)::integer as invoiced_elsewhere,
       case when i.status = 'draft' then l.unit_cost_cents else il.po_unit_cost_cents end as order_unit_cost_cents,
       il.revalued_qty, il.cost_delta_cents, il.stock_adjust_cents, il.variance_cents,
       il.doc_total_cents, il.allocated_charge_cents,
       round(il.line_total_cents::numeric / il.quantity, 4) as goods_unit_cost_cents
  from public.kfc_purchase_invoice_lines il
  join public.kfc_purchase_invoices i on i.id = il.invoice_id
  left join public.kfc_purchase_order_lines l on l.id = il.po_line_id
  left join public.kfc_articles a on a.code = il.article_code;

-- Security ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['kfc_fx_rates', 'kfc_purchase_invoice_charge_targets', 'kfc_purchase_invoice_allocations'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
revoke all on sequence public.kfc_purchase_invoice_allocations_id_seq from public, anon, authenticated;
grant usage, select on sequence public.kfc_purchase_invoice_allocations_id_seq to service_role;
revoke all on public.kfc_purchase_invoice_match from public, anon, authenticated;
grant select on public.kfc_purchase_invoice_match to service_role;

revoke all on function public.kfc_invoice_line_unit_cost(uuid) from public, anon, authenticated;
revoke all on function public.kfc_allocate_charge(numeric, text, uuid[]) from public, anon, authenticated;
revoke all on function public.kfc_save_purchase_invoice(uuid, uuid, text, date, date, integer, integer, text, jsonb, uuid, text, numeric, date, text, text, uuid[]) from public, anon, authenticated;
revoke all on function public.kfc_confirm_purchase_invoice(uuid, uuid) from public, anon, authenticated;
revoke all on function public.kfc_cancel_purchase_invoice(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.kfc_invoice_line_unit_cost(uuid) to service_role;
grant execute on function public.kfc_allocate_charge(numeric, text, uuid[]) to service_role;
grant execute on function public.kfc_save_purchase_invoice(uuid, uuid, text, date, date, integer, integer, text, jsonb, uuid, text, numeric, date, text, text, uuid[]) to service_role;
grant execute on function public.kfc_confirm_purchase_invoice(uuid, uuid) to service_role;
grant execute on function public.kfc_cancel_purchase_invoice(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
