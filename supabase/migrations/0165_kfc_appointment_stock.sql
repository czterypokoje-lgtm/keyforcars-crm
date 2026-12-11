-- ============================================================================
-- 0165: Werkplaatsagenda ↔ voorraad. Parts on an appointment are reserved
-- when it is booked and leave stock as a sale when it is marked afgerond.
--
-- The reservation itself is the one jobs already use (0115/0124):
-- kfc_job_stock. A row now belongs to either a job (job_id) or an agenda
-- appointment (appointment_id), never both. Because kfc_stock_position,
-- kfc_webshop_position, kfc_protect_job_stock and the Woo stock push (0132)
-- all read kfc_job_stock by article and state, an appointment's reservation
-- holds stock against the webshop and the kassa with no change to them.
--
--   kfc_workshop_appointment.kenteken       the plate typed in the agenda
--   kfc_job_stock.appointment_id            the appointment holding the stock
--   kfc_job_stock.unit_price_cents          sale price per piece, incl. VAT,
--                                           as agreed with the customer
--   kfc_reserve_appointment_stock(...)      reserve (idempotent on p_id)
--   kfc_release_appointment_stock(...)      drop one reserved line
--   kfc_complete_appointment(...)           book every reserved line as a
--                                           'sale' move from central stock
--                                           and set the status to afgerond
--   cancel / no_show / delete               release what is still reserved
--   status afgerond                         refused while a line is still
--                                           reserved, so the stock cannot be
--                                           skipped by a plain update
--
-- Reports: kfc_sales_lines (0164) gains channel 'werkplaats'. Revenue for
-- such a move is the line's agreed price ÷ 1.21; cost is the move's own
-- stamped average cost (0137), like every other sale.
--
-- Idempotent; service_role only.
-- ============================================================================

alter table public.kfc_workshop_appointment add column if not exists kenteken text
  check (kenteken is null or kenteken ~ '^[A-Z0-9]{1,8}$');

alter table public.kfc_job_stock alter column job_id drop not null;
alter table public.kfc_job_stock add column if not exists appointment_id uuid
  references public.kfc_workshop_appointment (id) on delete cascade;
alter table public.kfc_job_stock add column if not exists unit_price_cents integer
  check (unit_price_cents is null or unit_price_cents >= 0);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'kfc_job_stock_one_owner') then
    alter table public.kfc_job_stock add constraint kfc_job_stock_one_owner check (num_nonnulls(job_id, appointment_id) = 1);
  end if;
end $$;
create index if not exists kfc_job_stock_appointment_idx on public.kfc_job_stock (appointment_id) where appointment_id is not null;

-- Reserve from central stock (vans excluded), the same rule as kfc_reserve_job_stock (0124).
create or replace function public.kfc_reserve_appointment_stock(
  p_id uuid, p_appointment uuid, p_article text, p_quantity integer, p_unit_price_cents integer default null
) returns public.kfc_job_stock language plpgsql as $$
declare v_status text; v_row public.kfc_job_stock; v_available bigint;
begin
  select status into v_status from public.kfc_workshop_appointment where id = p_appointment for update;
  if not found then raise exception 'KFC_NO_APPOINTMENT'; end if;
  select * into v_row from public.kfc_job_stock where id = p_id;
  if found then
    if v_row.appointment_id is distinct from p_appointment or v_row.article_code <> p_article or v_row.quantity <> p_quantity then
      raise exception 'KFC_RESERVATION_MISMATCH';
    end if;
    return v_row;
  end if;
  if v_status not in ('gepland', 'bevestigd') then raise exception 'KFC_JOB_CLOSED'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'KFC_BAD_QUANTITY'; end if;
  if p_unit_price_cents is not null and p_unit_price_cents < 0 then raise exception 'KFC_BAD_PRICE'; end if;
  perform public.kfc_allocate(p_article);
  select least(position.available, coalesce((
    select sum(level.quantity) from public.kfc_stock_levels level join public.kfc_locations location on location.id = level.location_id
    where level.article_code = p_article and location.kind = 'shelf' and location.technician_id is null
  ), 0) - position.reserved) into v_available
  from public.kfc_stock_position position where position.article_code = p_article;
  if not found then raise exception 'KFC_UNKNOWN_ARTICLE'; end if;
  if v_available < p_quantity then raise exception 'KFC_INSUFFICIENT'; end if;
  insert into public.kfc_job_stock (id, appointment_id, article_code, quantity, unit_price_cents)
  values (p_id, p_appointment, p_article, p_quantity,
    coalesce(p_unit_price_cents, (select sale_price_cents from public.kfc_articles where code = p_article)))
  returning * into v_row;
  return v_row;
end $$;

create or replace function public.kfc_release_appointment_stock(p_id uuid, p_appointment uuid)
returns public.kfc_job_stock language plpgsql as $$
declare v_row public.kfc_job_stock;
begin
  select * into v_row from public.kfc_job_stock where id = p_id and appointment_id = p_appointment for update;
  if not found then raise exception 'KFC_NO_RESERVATION'; end if;
  if v_row.state = 'released' then return v_row; end if;
  if v_row.state <> 'reserved' then raise exception 'KFC_RESERVATION_CLOSED'; end if;
  perform pg_advisory_xact_lock(hashtext('kfc_alloc:' || v_row.article_code));
  update public.kfc_job_stock set state = 'released' where id = p_id returning * into v_row;
  perform public.kfc_allocate(v_row.article_code);
  return v_row;
end $$;

-- Book every reserved line as a sale from the central shelf that holds the most, then close the appointment.
-- Returns 'completed', 'already' (was afgerond) or 'cancelled'.
create or replace function public.kfc_complete_appointment(p_appointment uuid, p_user uuid)
returns text language plpgsql as $$
declare v_appt public.kfc_workshop_appointment; v_line public.kfc_job_stock; v_loc uuid; v_cost integer;
begin
  select * into v_appt from public.kfc_workshop_appointment where id = p_appointment for update;
  if not found then raise exception 'KFC_NO_APPOINTMENT'; end if;
  if v_appt.status = 'afgerond' then return 'already'; end if;
  if v_appt.status = 'geannuleerd' then return 'cancelled'; end if;
  for v_line in select * from public.kfc_job_stock
    where appointment_id = p_appointment and state = 'reserved' order by article_code, id for update
  loop
    v_loc := null;
    select level.location_id into v_loc
    from public.kfc_stock_levels level join public.kfc_locations loc on loc.id = level.location_id
    where level.article_code = v_line.article_code and loc.kind = 'shelf' and loc.technician_id is null
      and level.quantity >= v_line.quantity
    order by level.quantity desc, loc.shelf, loc.box limit 1;
    if v_loc is null then raise exception 'KFC_CENTRAL_STOCK_REQUIRED: %', v_line.article_code; end if;
    -- Stock writers lock the level before their move trigger takes the article lock.
    perform public.kfc_lock_level(v_line.article_code, v_loc);
    perform pg_advisory_xact_lock(hashtext('kfc_alloc:' || v_line.article_code));
    update public.kfc_job_stock set state = 'used' where id = v_line.id;
    -- Null cost lets the 0137 trigger stamp the moving average; with no average, the last purchase price.
    select case when avg_cost_cents is null then purchase_price_cents end into v_cost
      from public.kfc_articles where code = v_line.article_code;
    perform public.kfc_book_move(v_line.article_code, v_loc, -v_line.quantity, 'sale',
      'appt-stock:' || v_line.id::text, v_cost, 'Afspraak ' || v_appt.reference, null, p_user);
  end loop;
  update public.kfc_workshop_appointment
    set status = 'afgerond', updated_at = now(), updated_by = p_user where id = p_appointment;
  return 'completed';
end $$;

create or replace function public.kfc_appointment_stock_status()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if tg_op = 'UPDATE' and new.status = 'afgerond' then
    if exists (select 1 from public.kfc_job_stock where appointment_id = new.id and state = 'reserved') then
      raise exception 'KFC_APPOINTMENT_STOCK_OPEN';
    end if;
    return new;
  end if;
  for v_id in select id from public.kfc_job_stock where appointment_id = old.id and state = 'reserved' order by article_code, id loop
    perform public.kfc_release_appointment_stock(v_id, old.id);
  end loop;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists kfc_appointment_stock_done on public.kfc_workshop_appointment;
create trigger kfc_appointment_stock_done
before update of status on public.kfc_workshop_appointment for each row
when (old.status is distinct from new.status and new.status = 'afgerond')
execute function public.kfc_appointment_stock_status();

drop trigger if exists kfc_appointment_stock_release on public.kfc_workshop_appointment;
create trigger kfc_appointment_stock_release
after update of status on public.kfc_workshop_appointment for each row
when (old.status is distinct from new.status and new.status in ('geannuleerd', 'no_show'))
execute function public.kfc_appointment_stock_status();

drop trigger if exists kfc_appointment_stock_delete on public.kfc_workshop_appointment;
create trigger kfc_appointment_stock_delete
before delete on public.kfc_workshop_appointment for each row
execute function public.kfc_appointment_stock_status();

revoke all on function public.kfc_reserve_appointment_stock(uuid, uuid, text, integer, integer) from public, anon, authenticated;
revoke all on function public.kfc_release_appointment_stock(uuid, uuid) from public, anon, authenticated;
revoke all on function public.kfc_complete_appointment(uuid, uuid) from public, anon, authenticated;
revoke all on function public.kfc_appointment_stock_status() from public, anon, authenticated;
grant execute on function public.kfc_reserve_appointment_stock(uuid, uuid, text, integer, integer) to service_role;
grant execute on function public.kfc_release_appointment_stock(uuid, uuid) to service_role;
grant execute on function public.kfc_complete_appointment(uuid, uuid) to service_role;

-- kfc_sales_lines as in 0164, plus the werkplaats channel (appointment parts).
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
    when js.id is not null then 'werkplaats'
    when m.order_line_id is not null then 'webshop'
    when m.sales_invoice_id is not null and coalesce(m.note, '') like 'Kassa %' then 'kassa'
    when m.sales_invoice_id is not null then 'factuur'
    else 'overig'
  end                                                    as channel,
  so.shop,
  coalesce(so.number, si.invoice_number, wa.reference)  as document,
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
    when js.unit_price_cents is not null
      then round(js.unit_price_cents::numeric / 1.21 * (-m.delta))::bigint
    else round(coalesce(a.sale_price_cents, 0)::numeric / 1.21 * (-m.delta))::bigint
  end                                                    as revenue_cents,
  (sl.id is null and il.unit_price is null and js.unit_price_cents is null) as revenue_estimated,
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
left join public.kfc_job_stock js on m.idempotency_key = 'appt-stock:' || js.id::text and js.appointment_id is not null
left join public.kfc_workshop_appointment wa on wa.id = js.appointment_id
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

revoke all on public.kfc_sales_lines from public, anon, authenticated;
grant select on public.kfc_sales_lines to service_role;

notify pgrst, 'reload schema';
