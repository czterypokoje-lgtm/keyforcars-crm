-- ============================================================================
-- 0158: blind receiving ("blind ontvangen") with deviation records.
--
-- Until now the warehouse saw "Nog te ontvangen" next to every line and a
-- receipt above that number was simply refused (KFC_RECEIPT_CONFLICT, 0127).
-- Both halves are wrong at the moment goods arrive: the expected number tells
-- the counter what answer is wanted, and a refusal leaves someone standing at
-- the pallet with no way to report what is actually in it.
--
-- What this adds:
--   kfc_receipt_settings       singleton like kfc_period_lock (0140): one row,
--                              id = true. blind_receiving defaults to true.
--   kfc_receipt_deviations     one row per difference found at receipt:
--                              kind 'surplus' (more arrived than was open) or
--                              'shortage' ("alles binnen" but less than open).
--                              Keeps expected, counted, difference, the line,
--                              the order, the article, the bin, the receipt
--                              move (its photo hangs off that, 0127), who and
--                              when, and how the office resolved it.
--   kfc_receive_blind(...)     the blind receipt. Books what fits in the open
--                              quantity through kfc_receive_with_photo (so
--                              idempotency, photo and the period lock behave
--                              exactly as before) and records the difference
--                              instead of refusing it. The surplus units are
--                              NOT booked here: unexpected stock is the
--                              office's decision, not the counter's.
--   kfc_resolve_receipt_deviation(...)
--                              surplus  -> 'accept' books the surplus units at
--                              the line cost onto the bin they were counted in,
--                              'return' books nothing (goes back to the
--                              supplier).
--                              shortage -> 'close_short' closes the order short
--                              through kfc_close_purchase_order (0139), 'wait'
--                              only records that more is still expected.
--
-- Nothing in this file writes to kfc_stock_moves directly: every stock change
-- still goes through kfc_book_move / kfc_receive_po_line, so quantity_after is
-- computed under the row lock and the period lock trigger (0140) fires as it
-- does for any other move.
--
-- The expected quantity never reaches a warehouse browser: the server strips
-- quantity and received from the payload (kfcInventory.listPurchaseOrders) and
-- only office may read this table (listOpenReceiptDeviations). Server-only
-- like the other kfc_ tables. Idempotent.
-- ============================================================================
set search_path = public;

-- ---------------------------------------------------------------------------
-- The setting
-- ---------------------------------------------------------------------------
create table if not exists public.kfc_receipt_settings (
  id              boolean primary key default true check (id),
  blind_receiving boolean not null default true,
  set_by          uuid,
  set_at          timestamptz not null default now()
);
-- Default on for KeyForCars. A reader with no row at all also takes true
-- (kfcInventory.blindReceiving), so a missing row can never silently show the
-- expected quantity again.
insert into public.kfc_receipt_settings (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- The deviations
-- ---------------------------------------------------------------------------
create table if not exists public.kfc_receipt_deviations (
  id              bigserial primary key,
  kind            text not null check (kind in ('surplus', 'shortage')),
  po_line_id      uuid not null references public.kfc_purchase_order_lines (id) on delete cascade,
  order_id        uuid not null references public.kfc_purchase_orders (id) on delete cascade,
  article_code    text not null references public.kfc_articles (code),
  -- The bin it was counted into; 'accept' books the surplus there.
  location_id     uuid references public.kfc_locations (id),
  expected        integer not null check (expected >= 0),
  counted         integer not null check (counted >= 0),
  difference      integer not null,
  -- The receipt that was booked, or null when nothing fitted (the line was
  -- already complete). ponytail: a photo hangs off the move (0127), so a
  -- surplus on an already-complete line keeps no photo; give the deviation its
  -- own photo table if that turns out to matter.
  move_id         bigint references public.kfc_stock_moves (id) on delete set null,
  note            text,
  status          text not null default 'open' check (status in ('open', 'resolved')),
  resolution      text check (resolution in ('accept', 'return', 'close_short', 'wait')),
  created_by      uuid,
  created_at      timestamptz not null default now(),
  resolved_by     uuid,
  resolved_at     timestamptz,
  idempotency_key text not null unique,
  constraint kfc_receipt_deviations_resolved
    check (status = 'open' or (resolution is not null and resolved_at is not null))
);
create index if not exists kfc_receipt_deviations_open_idx
  on public.kfc_receipt_deviations (status, created_at desc);
create index if not exists kfc_receipt_deviations_line_idx
  on public.kfc_receipt_deviations (po_line_id);

-- ---------------------------------------------------------------------------
-- The blind receipt
--
-- p_counted is what the person counted; they were never shown the expected
-- quantity. p_all_in is their "Alles van deze regel is binnen" checkbox: only
-- then is counting less than expected a shortage rather than a part delivery.
-- Returns { move, deviation }: the caller tells the warehouse "Geboekt" or
-- "Geboekt, afwijking gemeld aan kantoor" and never a number.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_receive_blind(
  p_line uuid, p_counted integer, p_location uuid, p_key text, p_created_by uuid,
  p_photo text, p_mime text, p_all_in boolean default false
) returns jsonb language plpgsql set search_path = '' as $$
declare
  l        public.kfc_purchase_order_lines;
  d        public.kfc_receipt_deviations;
  v_status text;
  v_open   integer;
  v_book   integer;
  v_move   bigint;
  v_kind   text;
  v_devkey text := p_key || ':afwijking';
begin
  if p_counted is null or p_counted < 0 or p_counted > 100000 then raise exception 'KFC_BAD_QUANTITY'; end if;
  if p_counted = 0 and not coalesce(p_all_in, false) then raise exception 'KFC_BAD_QUANTITY'; end if;
  perform pg_advisory_xact_lock(hashtext('receipt:' || p_key));

  select * into l from public.kfc_purchase_order_lines where id = p_line for update;
  if not found then raise exception 'KFC_NO_PO_LINE'; end if;
  select status into v_status from public.kfc_purchase_orders where id = l.po_id for update;
  if v_status = 'cancelled' then raise exception 'KFC_PO_CANCELLED'; end if;
  if v_status = 'closed' then raise exception 'KFC_PO_CLOSED'; end if;
  -- 'received' is allowed: goods can still turn up for an order whose lines are
  -- all complete, and that is exactly a surplus worth recording.
  if v_status not in ('ordered', 'received') then raise exception 'KFC_RECEIPT_CONFLICT'; end if;

  v_open := greatest(l.quantity - l.received, 0);
  v_book := least(p_counted, v_open);

  -- Replay of the same receipt key: book and record nothing twice.
  select id into v_move from public.kfc_stock_moves where idempotency_key = p_key;
  select * into d from public.kfc_receipt_deviations where idempotency_key = v_devkey;
  if v_move is null and d.id is null then
    if v_book > 0 then
      v_move := public.kfc_receive_with_photo(p_line, v_book, p_location, p_key, p_created_by, p_photo, p_mime);
    end if;
    if p_counted > v_open then
      v_kind := 'surplus';
    elsif coalesce(p_all_in, false) and p_counted < v_open then
      v_kind := 'shortage';
    end if;
    if v_kind is not null then
      insert into public.kfc_receipt_deviations (kind, po_line_id, order_id, article_code, location_id,
        expected, counted, difference, move_id, created_by, idempotency_key)
      values (v_kind, p_line, l.po_id, l.article_code, p_location,
        v_open, p_counted, p_counted - v_open, v_move, p_created_by, v_devkey)
      returning * into d;
    end if;
  end if;

  return jsonb_build_object('move', v_move, 'deviation', d.kind);
end $$;

-- ---------------------------------------------------------------------------
-- The office resolves it
-- ---------------------------------------------------------------------------
create or replace function public.kfc_resolve_receipt_deviation(
  p_id bigint, p_resolution text, p_user uuid, p_note text default null
) returns public.kfc_receipt_deviations language plpgsql set search_path = '' as $$
declare
  d      public.kfc_receipt_deviations;
  l      public.kfc_purchase_order_lines;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into d from public.kfc_receipt_deviations where id = p_id for update;
  if not found then raise exception 'KFC_NO_DEVIATION'; end if;
  if d.status = 'resolved' then return d; end if;        -- replay: quiet
  if (d.kind = 'surplus'  and p_resolution not in ('accept', 'return'))
  or (d.kind = 'shortage' and p_resolution not in ('close_short', 'wait')) then
    raise exception 'KFC_BAD_RESOLUTION';
  end if;

  if p_resolution = 'accept' then
    if d.location_id is null or d.difference <= 0 then raise exception 'KFC_BAD_RESOLUTION'; end if;
    select * into l from public.kfc_purchase_order_lines where id = d.po_line_id for update;
    -- The surplus units enter stock now, at the line cost, on the bin they were
    -- counted into. The order line keeps its ordered and received quantities:
    -- the supplier sent more than the order, and the deviation row is the trail.
    perform public.kfc_book_move(d.article_code, d.location_id, d.difference, 'received',
      'afwijking:' || d.id::text || ':accept', l.unit_cost_cents,
      coalesce(v_note, 'Overschot bij ontvangst geaccepteerd'), null, p_user, null, d.po_line_id);
  elsif p_resolution = 'close_short' then
    -- 0139: what was received stays, the rest stops counting as incoming.
    perform public.kfc_close_purchase_order(d.order_id,
      coalesce(v_note, 'Tekort bij ontvangst: de rest komt niet.'), p_user);
  end if;

  update public.kfc_receipt_deviations
     set status = 'resolved', resolution = p_resolution, resolved_by = p_user,
         resolved_at = now(), note = coalesce(v_note, note)
   where id = p_id
  returning * into d;
  return d;
end $$;

-- ---------------------------------------------------------------------------
-- Server only
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['kfc_receipt_settings', 'kfc_receipt_deviations'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
grant usage, select on sequence public.kfc_receipt_deviations_id_seq to service_role;
revoke all on function public.kfc_receive_blind(uuid, integer, uuid, text, uuid, text, text, boolean) from public, anon, authenticated;
revoke all on function public.kfc_resolve_receipt_deviation(bigint, text, uuid, text) from public, anon, authenticated;
grant execute on function public.kfc_receive_blind(uuid, integer, uuid, text, uuid, text, text, boolean) to service_role;
grant execute on function public.kfc_resolve_receipt_deviation(bigint, text, uuid, text) to service_role;

notify pgrst, 'reload schema';
