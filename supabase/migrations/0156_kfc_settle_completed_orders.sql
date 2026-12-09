/*
 * 0156: a webshop order that the shop completed itself leaves the stock.
 *
 * Until now only kfc_ship_order (the "Verzonden" button in the CRM) wrote a 'sale' move, and it refuses an
 * order whose shop status is not 'processing'. An order that was completed in WooCommerce therefore never
 * left the stock: first seen as completed it became fulfilment 'external' without a move; seen earlier as
 * processing it stayed fulfilment 'open' for ever, released by the allocator and impossible to ship.
 *
 *   kfc_settle_completed_order(order)   one order: status 'completed', fulfilment open/picked/external.
 *                                       Per line that is not 'shipped' yet: releases what it still holds,
 *                                       books 'sale' from the central shelf bins (fullest first), marks
 *                                       the line 'shipped'. The order becomes 'external'. Returns what it did.
 *   kfc_settle_completed_orders(limit)  every such order that still has an unsettled line, oldest first.
 *                                       One failing order does not stop the others.
 *   kfc_trim_reservations(article)      after such a sale: when open orders now hold more than there is,
 *                                       takes it back from the newest order first (the line becomes 'short').
 *                                       Needed because the shop's 'completed' reaches the ledger before the
 *                                       sale does: the allocator has by then promised the freed pieces to
 *                                       the next waiting order. Picked lines are not touched.
 *
 * Rules:
 *   - A count taken after the shop completed the order already misses those pieces: such a line is marked
 *     'shipped' and books nothing. The same for an article that has no stock history at all. The moment of
 *     completion is the shop's date_completed_gmt, else the order's modified_at.
 *   - Stock never goes below zero here (kfc_ship_order refuses that too): what is not on a shelf is not
 *     booked and comes back as "short".
 *   - Stock reserved for a job is not taken (trigger kfc_protect_job_stock): that part is "short" too.
 *   - A line that already has a 'sale' move is only marked. Idempotent: a second call does nothing.
 *
 * Nothing calls these functions from inside the database. The app calls them for KeyForCars only
 * (src/lib/kfcWoo.ts and the nightly reconcile); another install that applies this file sees no change.
 * Server-only like 0091. Idempotent.
 */

create or replace function public.kfc_trim_reservations(p_article text)
returns integer
language plpgsql
set search_path = public
as $$
declare v_avail integer; v_line record; v_take integer; v_freed integer := 0;
begin
  if p_article is null then return 0; end if;
  perform pg_advisory_xact_lock(hashtext('kfc_alloc:' || p_article));
  select available into v_avail from public.kfc_webshop_position where article_code = p_article;
  v_avail := coalesce(v_avail, 0);
  for v_line in
    select l.id, l.reserved
      from public.kfc_shop_order_lines l join public.kfc_shop_orders o on o.id = l.order_id
     where l.article_code = p_article and l.reserved > 0 and l.state in ('reserved', 'short')
       and o.status = 'processing' and o.fulfilment in ('open', 'picked')
     order by o.created_at desc, l.woo_line_id desc
  loop
    exit when v_avail >= 0;
    v_take := least(v_line.reserved, -v_avail);
    insert into public.kfc_reservations (article_code, order_line_id, delta) values (p_article, v_line.id, -v_take);
    update public.kfc_shop_order_lines set reserved = reserved - v_take, state = 'short' where id = v_line.id;
    v_avail := v_avail + v_take;
    v_freed := v_freed + v_take;
  end loop;
  return v_freed;
end $$;

create or replace function public.kfc_settle_completed_order(p_order uuid)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_order public.kfc_shop_orders; v_line record; v_bin record; v_cost integer;
  v_done timestamptz; v_since timestamptz; v_left integer; v_take integer; v_n integer; v_unlocated bigint;
  v_stop boolean; v_key text;
  v_lines integer := 0; v_pieces integer := 0; v_short integer := 0; v_before integer := 0;
begin
  select * into v_order from public.kfc_shop_orders where id = p_order for update;
  if not found then raise exception 'KFC_NO_ORDER'; end if;
  if v_order.status <> 'completed' or v_order.fulfilment not in ('open', 'picked', 'external') then
    return jsonb_build_object('settled', false, 'lines', 0, 'pieces', 0, 'short', 0, 'before_count', 0);
  end if;

  v_done := case when v_order.raw ->> 'date_completed_gmt' ~ '^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d'
                 then (left(v_order.raw ->> 'date_completed_gmt', 19))::timestamp at time zone 'UTC' end;
  v_done := coalesce(v_done, v_order.modified_at);

  perform 1 from public.kfc_shop_order_lines where order_id = p_order order by id for update;
  for v_line in
    select * from public.kfc_shop_order_lines where order_id = p_order and quantity > 0 and state <> 'shipped' order by id
  loop
    v_lines := v_lines + 1;
    if v_line.reserved > 0 then
      insert into public.kfc_reservations (article_code, order_line_id, delta) values (v_line.article_code, v_line.id, -v_line.reserved);
    end if;

    if v_line.article_code is not null
       and not exists (select 1 from public.kfc_stock_moves where order_line_id = v_line.id and reason = 'sale') then
      -- The last time this article was counted; never counted: its first stock move.
      select greatest(
               (select max(last_counted_at) from public.kfc_stock_levels where article_code = v_line.article_code),
               (select max(created_at) from public.kfc_stock_moves where article_code = v_line.article_code and reason = 'count'))
        into v_since;
      if v_since is null then
        select min(created_at) into v_since from public.kfc_stock_moves where article_code = v_line.article_code;
      end if;

      if v_since is null or v_done <= v_since then
        v_before := v_before + v_line.quantity;
      else
        select purchase_price_cents into v_cost from public.kfc_articles where code = v_line.article_code;
        v_key := 'shop-completed:' || v_line.id::text;
        v_left := v_line.quantity; v_n := 0; v_stop := false;

        -- Same bins and the same order as kfc_ship_order (0138).
        perform 1 from public.kfc_stock_levels l join public.kfc_locations loc on loc.id = l.location_id
         where l.article_code = v_line.article_code and loc.technician_id is null and loc.kind = 'shelf'
         order by l.location_id for update of l;
        for v_bin in
          select l.location_id, l.quantity
            from public.kfc_stock_levels l join public.kfc_locations loc on loc.id = l.location_id
           where l.article_code = v_line.article_code and loc.technician_id is null and loc.kind = 'shelf' and l.quantity > 0
           order by l.quantity desc, l.location_id
        loop
          exit when v_left <= 0 or v_stop;
          v_take := least(v_left, v_bin.quantity);
          begin
            perform public.kfc_book_move(v_line.article_code, v_bin.location_id, -v_take, 'sale',
              v_key || case when v_n = 0 then '' else ':' || (v_n + 1)::text end,
              v_cost, 'Webshop: afgerond buiten het CRM', null, null, v_line.id);
            v_n := v_n + 1;
            v_left := v_left - v_take;
            v_pieces := v_pieces + v_take;
          exception when others then
            if sqlerrm not like '%KFC_STOCK_RESERVED_FOR_JOB%' then raise; end if;
            v_stop := true;
          end;
        end loop;

        -- Unlocated stock only counts for an article that has no bin at all (kfc_book_move refuses it otherwise).
        if v_left > 0 and not v_stop and v_n = 0
           and not exists (select 1 from public.kfc_stock_levels where article_code = v_line.article_code) then
          perform pg_advisory_xact_lock(hashtext('kfc_alloc:' || v_line.article_code));
          select coalesce(sum(delta), 0) into v_unlocated
            from public.kfc_stock_moves where article_code = v_line.article_code and location_id is null;
          v_take := least(v_left, greatest(v_unlocated, 0))::integer;
          if v_take > 0 then
            begin
              perform public.kfc_book_move(v_line.article_code, null, -v_take, 'sale', v_key,
                v_cost, 'Webshop: afgerond buiten het CRM', null, null, v_line.id);
              v_left := v_left - v_take;
              v_pieces := v_pieces + v_take;
            exception when others then
              if sqlerrm not like '%KFC_STOCK_RESERVED_FOR_JOB%' then raise; end if;
            end;
          end if;
        end if;

        v_short := v_short + v_left;
        if v_left < v_line.quantity then perform public.kfc_trim_reservations(v_line.article_code); end if;
      end if;
    end if;

    update public.kfc_shop_order_lines set reserved = 0, state = 'shipped' where id = v_line.id;
  end loop;

  if v_order.fulfilment <> 'external' then
    update public.kfc_shop_orders set fulfilment = 'external' where id = p_order;
  end if;
  return jsonb_build_object('settled', v_lines > 0, 'lines', v_lines, 'pieces', v_pieces, 'short', v_short, 'before_count', v_before);
end $$;

create or replace function public.kfc_settle_completed_orders(p_limit integer default 200)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_id uuid; v_result jsonb; v_error text;
  v_orders integer := 0; v_pieces integer := 0; v_short integer := 0; v_before integer := 0; v_failed integer := 0;
begin
  for v_id in
    select o.id from public.kfc_shop_orders o
     where o.status = 'completed' and o.fulfilment in ('open', 'picked', 'external')
       and exists (select 1 from public.kfc_shop_order_lines l where l.order_id = o.id and l.quantity > 0 and l.state <> 'shipped')
     order by o.created_at, o.id
     limit greatest(coalesce(p_limit, 200), 1)
  loop
    begin
      v_result := public.kfc_settle_completed_order(v_id);
      v_orders := v_orders + 1;
      v_pieces := v_pieces + (v_result ->> 'pieces')::integer;
      v_short := v_short + (v_result ->> 'short')::integer;
      v_before := v_before + (v_result ->> 'before_count')::integer;
    exception when others then
      v_failed := v_failed + 1;
      v_error := sqlerrm;
    end;
  end loop;
  return jsonb_build_object('orders', v_orders, 'pieces', v_pieces, 'short', v_short, 'before_count', v_before,
                            'failed', v_failed, 'error', v_error);
end $$;

revoke all on function public.kfc_settle_completed_order(uuid) from public, anon, authenticated;
revoke all on function public.kfc_settle_completed_orders(integer) from public, anon, authenticated;
revoke all on function public.kfc_trim_reservations(text) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.kfc_settle_completed_order(uuid) to service_role;
    grant execute on function public.kfc_settle_completed_orders(integer) to service_role;
    grant execute on function public.kfc_trim_reservations(text) to service_role;
  end if;
end $$;

notify pgrst, 'reload schema';
