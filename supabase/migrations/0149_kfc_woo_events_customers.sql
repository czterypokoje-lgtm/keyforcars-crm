-- ============================================================================
-- 0149: WooCommerce event inbox and webshop customers (KeyForCars).
--
-- Part 1: the inbox. Every signed webhook body is stored before anything is
-- done with it, so an event survives a crash or a failed write and can be
-- retried. WooCommerce sends each event once and never retries.
--
--   kfc_woo_events           one row per delivery. unique (shop, topic,
--                            body_hash): the same body twice is one row.
--                            status: pending · done · ignored · failed.
--   kfc_woo_event_receive    store one delivery; returns its id and whether it
--                            is new. A new row is already claimed for two
--                            minutes by the receiver that stored it.
--   kfc_woo_event_claim      take due pending/failed rows (skip locked), for the
--                            retry worker. At most 8 attempts per event.
--   kfc_woo_event_settle     done / ignored, or failed with a back-off of
--                            1, 2, 4 ... minutes (at most 6 hours).
--   kfc_woo_events_purge     delete handled rows after p_days (failed rows
--                            after three times that). The payload holds
--                            personal data, so it must not stay for ever.
--
-- Part 2: webshop customers. Until now an order kept the buyer only on the
-- order row, so "who is this customer and what did they buy before" had no
-- answer. Most buyers check out as guests, so the customer is derived from the
-- order's billing block, not from WooCommerce customer accounts.
--
--   kfc_shop_customers          one row per buyer. match_key is 'e:<email>'
--                               or, without an e-mail, 'p:<phone digits>'.
--                               Details follow the newest order or profile.
--                               account_id links a buyer to a B2B account
--                               (kfc_customers) by hand; nothing sets it here.
--   kfc_shop_customer_accounts  a registered WooCommerce account (shop + woo
--                               customer id) and the buyer it belongs to.
--   kfc_shop_orders.shop_customer_id
--   kfc_shop_customer_key       the match key from e-mail, phone and country.
--   kfc_link_order_customer     create or refresh the buyer of one order and
--                               link the order. Null when the order has
--                               neither an e-mail nor a usable phone number.
--   kfc_upsert_woo_customer     the same from a customer.created/updated
--                               webhook payload.
--   kfc_backfill_shop_customers link orders that have no buyer yet, oldest
--                               first, p_limit per call; returns how many.
--   kfc_shop_customer_overview  buyer plus order count, amount spent (paid
--                               orders minus refunds), first and last order.
--
-- kfc_customers (0093, the B2B ledger accounts) is not touched: webshop buyers
-- do not appear in the receivables screens or in the bank matching.
-- Nothing is linked by this migration itself; the CRM calls the backfill.
-- Server-only like the other kfc_ tables. Idempotent.
-- ============================================================================
set search_path = public;

-- ---------------------------------------------------------------------------
-- Part 1: event inbox.
-- ---------------------------------------------------------------------------
create table if not exists public.kfc_woo_events (
  id              bigserial primary key,
  shop            text not null,
  topic           text not null default '',
  resource_id     bigint,
  webhook_id      text,
  delivery_id     text,
  body_hash       text not null,
  payload         jsonb not null,
  status          text not null default 'pending' check (status in ('pending', 'done', 'ignored', 'failed')),
  attempts        integer not null default 0,
  claimed_until   timestamptz,
  next_attempt_at timestamptz not null default now(),
  received_at     timestamptz not null default now(),
  processed_at    timestamptz,
  result          text,
  error           text,
  unique (shop, topic, body_hash)
);
create index if not exists kfc_woo_events_due_idx on public.kfc_woo_events (next_attempt_at) where status in ('pending', 'failed');
create index if not exists kfc_woo_events_recent_idx on public.kfc_woo_events (shop, received_at desc);

create or replace function public.kfc_woo_event_receive(
  p_shop text, p_topic text, p_resource_id bigint, p_webhook_id text, p_delivery_id text, p_body_hash text, p_payload jsonb)
returns table (event_id bigint, fresh boolean)
language plpgsql set search_path = public, pg_temp as $$
declare v_id bigint;
begin
  insert into public.kfc_woo_events (shop, topic, resource_id, webhook_id, delivery_id, body_hash, payload, attempts, claimed_until)
  values (p_shop, coalesce(p_topic, ''), p_resource_id, p_webhook_id, p_delivery_id, p_body_hash, p_payload, 1, now() + interval '2 minutes')
  on conflict (shop, topic, body_hash) do nothing
  returning id into v_id;
  if v_id is not null then
    return query select v_id, true;
    return;
  end if;
  select e.id into v_id from public.kfc_woo_events e
   where e.shop = p_shop and e.topic = coalesce(p_topic, '') and e.body_hash = p_body_hash;
  return query select v_id, false;
end $$;

create or replace function public.kfc_woo_event_claim(p_limit integer default 20)
returns setof public.kfc_woo_events
language plpgsql set search_path = public, pg_temp as $$
begin
  return query
  with due as (
    select e.id from public.kfc_woo_events e
     where e.status in ('pending', 'failed') and e.attempts < 8
       and e.next_attempt_at <= now() and (e.claimed_until is null or e.claimed_until < now())
     order by e.id
     limit greatest(1, least(coalesce(p_limit, 20), 200))
     for update skip locked
  )
  update public.kfc_woo_events e
     set claimed_until = now() + interval '2 minutes', attempts = e.attempts + 1
    from due where e.id = due.id
  returning e.*;
end $$;

create or replace function public.kfc_woo_event_settle(p_id bigint, p_status text, p_result text default null, p_error text default null)
returns void
language plpgsql set search_path = public, pg_temp as $$
begin
  if p_status not in ('done', 'ignored', 'failed') then raise exception 'KFC_WOO_EVENT_STATUS'; end if;
  if p_status = 'failed' then
    update public.kfc_woo_events
       set status = 'failed', claimed_until = null,
           error = left(coalesce(nullif(btrim(p_error), ''), 'unknown error'), 500),
           next_attempt_at = now() + least(interval '6 hours', interval '1 minute' * power(2, greatest(attempts - 1, 0)))
     where id = p_id;
  else
    update public.kfc_woo_events
       set status = p_status, claimed_until = null, processed_at = now(), result = left(p_result, 200), error = null
     where id = p_id;
  end if;
end $$;

create or replace function public.kfc_woo_events_purge(p_days integer default 30)
returns integer
language plpgsql set search_path = public, pg_temp as $$
declare v_days integer := greatest(coalesce(p_days, 30), 1); v_n integer;
begin
  delete from public.kfc_woo_events
   where (status in ('done', 'ignored') and received_at < now() - make_interval(days => v_days))
      or (status in ('failed', 'pending') and received_at < now() - make_interval(days => v_days * 3));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ---------------------------------------------------------------------------
-- Part 2: webshop customers.
-- ---------------------------------------------------------------------------
create table if not exists public.kfc_shop_customers (
  id            uuid primary key default gen_random_uuid(),
  match_key     text not null unique,
  email         text,
  phone         text,
  name          text,
  company       text,
  street        text,
  postcode      text,
  city          text,
  country       text,
  account_id    uuid references public.kfc_customers (id) on delete set null,
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists kfc_shop_customers_seen_idx on public.kfc_shop_customers (last_seen_at desc);
create index if not exists kfc_shop_customers_email_idx on public.kfc_shop_customers (email) where email is not null;

create table if not exists public.kfc_shop_customer_accounts (
  shop            text not null,
  woo_customer_id bigint not null,
  customer_id     uuid not null references public.kfc_shop_customers (id) on delete cascade,
  linked_at       timestamptz not null default now(),
  primary key (shop, woo_customer_id)
);
create index if not exists kfc_shop_customer_accounts_customer_idx on public.kfc_shop_customer_accounts (customer_id);

alter table public.kfc_shop_orders
  add column if not exists shop_customer_id uuid references public.kfc_shop_customers (id) on delete set null;
create index if not exists kfc_shop_orders_customer_idx on public.kfc_shop_orders (shop_customer_id) where shop_customer_id is not null;

-- 'e:<lower-case e-mail>', else 'p:<digits with country code>', else null.
-- A national number (leading 0) gets the calling code of the billing country;
-- unknown countries are read as Dutch, where the shops are.
create or replace function public.kfc_shop_customer_key(p_email text, p_phone text, p_country text)
returns text
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_email  text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_digits text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_cc     text := case upper(btrim(coalesce(p_country, '')))
                     when 'BE' then '32' when 'DE' then '49' when 'FR' then '33' when 'GB' then '44' when 'LU' then '352' else '31' end;
begin
  if v_email is not null and v_email ~ '^[^@[:space:]]+@[^@[:space:]]+$' then return 'e:' || v_email; end if;
  if v_digits like '00%' then
    v_digits := substr(v_digits, 3);
  elsif v_digits like '0%' then
    v_digits := v_cc || substr(v_digits, 2);
  end if;
  -- "+31 (0)6 ..." typed with the trunk zero kept
  if v_digits like v_cc || '0%' then v_digits := v_cc || substr(v_digits, length(v_cc) + 2); end if;
  if length(v_digits) between 8 and 15 then return 'p:' || v_digits; end if;
  return null;
end $$;

-- Insert or refresh one buyer. Details follow the newest sighting; an older
-- sighting only fills what is still empty.
create or replace function public.kfc_upsert_shop_customer(
  p_key text, p_email text, p_phone text, p_name text, p_company text,
  p_street text, p_postcode text, p_city text, p_country text, p_seen timestamptz)
returns uuid
language plpgsql set search_path = public, pg_temp as $$
declare v_id uuid; v_seen timestamptz := coalesce(p_seen, now());
begin
  if p_key is null then return null; end if;
  insert into public.kfc_shop_customers as c
    (match_key, email, phone, name, company, street, postcode, city, country, first_seen_at, last_seen_at)
  values (p_key, nullif(lower(btrim(coalesce(p_email, ''))), ''), nullif(btrim(coalesce(p_phone, '')), ''),
          nullif(btrim(coalesce(p_name, '')), ''), nullif(btrim(coalesce(p_company, '')), ''),
          nullif(btrim(coalesce(p_street, '')), ''), nullif(btrim(coalesce(p_postcode, '')), ''),
          nullif(btrim(coalesce(p_city, '')), ''), nullif(upper(btrim(coalesce(p_country, ''))), ''), v_seen, v_seen)
  on conflict (match_key) do update set
    email    = case when excluded.last_seen_at >= c.last_seen_at then coalesce(excluded.email, c.email)       else coalesce(c.email, excluded.email) end,
    phone    = case when excluded.last_seen_at >= c.last_seen_at then coalesce(excluded.phone, c.phone)       else coalesce(c.phone, excluded.phone) end,
    name     = case when excluded.last_seen_at >= c.last_seen_at then coalesce(excluded.name, c.name)         else coalesce(c.name, excluded.name) end,
    company  = case when excluded.last_seen_at >= c.last_seen_at then coalesce(excluded.company, c.company)   else coalesce(c.company, excluded.company) end,
    street   = case when excluded.last_seen_at >= c.last_seen_at then coalesce(excluded.street, c.street)     else coalesce(c.street, excluded.street) end,
    postcode = case when excluded.last_seen_at >= c.last_seen_at then coalesce(excluded.postcode, c.postcode) else coalesce(c.postcode, excluded.postcode) end,
    city     = case when excluded.last_seen_at >= c.last_seen_at then coalesce(excluded.city, c.city)         else coalesce(c.city, excluded.city) end,
    country  = case when excluded.last_seen_at >= c.last_seen_at then coalesce(excluded.country, c.country)   else coalesce(c.country, excluded.country) end,
    first_seen_at = least(c.first_seen_at, excluded.first_seen_at),
    last_seen_at  = greatest(c.last_seen_at, excluded.last_seen_at),
    updated_at    = now()
  returning c.id into v_id;
  return v_id;
end $$;

-- The match key of an order: billing block first, the stored recipient as fallback.
create or replace function public.kfc_shop_order_customer_key(o public.kfc_shop_orders)
returns text
language sql stable set search_path = public, pg_temp as $$
  select public.kfc_shop_customer_key(
    coalesce(nullif(btrim(o.raw #>> '{billing,email}'), ''), o.ship_email),
    coalesce(nullif(btrim(o.raw #>> '{billing,phone}'), ''), o.ship_phone),
    coalesce(nullif(btrim(o.raw #>> '{billing,country}'), ''), o.country));
$$;

create or replace function public.kfc_link_order_customer(p_order uuid)
returns uuid
language plpgsql set search_path = public, pg_temp as $$
declare
  o      public.kfc_shop_orders;
  v_key  text;
  v_id   uuid;
  v_woo  text;
begin
  select * into o from public.kfc_shop_orders where id = p_order;
  if not found then return null; end if;
  v_key := public.kfc_shop_order_customer_key(o);
  if v_key is null then return null; end if;

  v_id := public.kfc_upsert_shop_customer(
    v_key,
    coalesce(nullif(btrim(o.raw #>> '{billing,email}'), ''), o.ship_email),
    coalesce(nullif(btrim(o.raw #>> '{billing,phone}'), ''), o.ship_phone),
    coalesce(nullif(btrim(concat_ws(' ', nullif(btrim(o.raw #>> '{billing,first_name}'), ''), nullif(btrim(o.raw #>> '{billing,last_name}'), ''))), ''), o.ship_name),
    coalesce(nullif(btrim(o.raw #>> '{billing,company}'), ''), o.ship_company),
    coalesce(nullif(btrim(concat_ws(' ', nullif(btrim(o.raw #>> '{billing,address_1}'), ''), nullif(btrim(o.raw #>> '{billing,address_2}'), ''))), ''), o.ship_street),
    coalesce(nullif(btrim(o.raw #>> '{billing,postcode}'), ''), o.ship_postcode),
    coalesce(nullif(btrim(o.raw #>> '{billing,city}'), ''), o.ship_city),
    coalesce(nullif(btrim(o.raw #>> '{billing,country}'), ''), o.country),
    o.created_at);

  update public.kfc_shop_orders set shop_customer_id = v_id where id = p_order and shop_customer_id is distinct from v_id;

  -- A registered WooCommerce account: remember which buyer it is (guests have customer_id 0).
  v_woo := o.raw ->> 'customer_id';
  if v_woo ~ '^[0-9]{1,18}$' and v_woo::bigint > 0 then
    insert into public.kfc_shop_customer_accounts as a (shop, woo_customer_id, customer_id)
    values (o.shop, v_woo::bigint, v_id)
    on conflict (shop, woo_customer_id) do update set customer_id = excluded.customer_id, linked_at = now()
      where a.customer_id is distinct from excluded.customer_id;
  end if;
  return v_id;
end $$;

-- customer.created / customer.updated payload of the WooCommerce REST API.
create or replace function public.kfc_upsert_woo_customer(p_shop text, p_customer jsonb)
returns uuid
language plpgsql set search_path = public, pg_temp as $$
declare
  v_woo   text := p_customer ->> 'id';
  v_email text := coalesce(nullif(btrim(p_customer ->> 'email'), ''), nullif(btrim(p_customer #>> '{billing,email}'), ''));
  v_phone text := nullif(btrim(p_customer #>> '{billing,phone}'), '');
  v_land  text := nullif(btrim(p_customer #>> '{billing,country}'), '');
  v_when  text := coalesce(nullif(p_customer ->> 'date_modified_gmt', ''), nullif(p_customer ->> 'date_created_gmt', ''));
  v_seen  timestamptz := now();
  v_key   text;
  v_id    uuid;
begin
  if p_shop is null or v_woo is null or v_woo !~ '^[0-9]{1,18}$' or v_woo::bigint <= 0 then return null; end if;
  v_key := public.kfc_shop_customer_key(v_email, v_phone, v_land);
  if v_key is null then return null; end if;
  if v_when ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}' then
    v_seen := least((left(v_when, 19))::timestamp at time zone 'UTC', now());
  end if;

  v_id := public.kfc_upsert_shop_customer(
    v_key, v_email, v_phone,
    coalesce(
      nullif(btrim(concat_ws(' ', nullif(btrim(p_customer ->> 'first_name'), ''), nullif(btrim(p_customer ->> 'last_name'), ''))), ''),
      nullif(btrim(concat_ws(' ', nullif(btrim(p_customer #>> '{billing,first_name}'), ''), nullif(btrim(p_customer #>> '{billing,last_name}'), ''))), '')),
    p_customer #>> '{billing,company}',
    concat_ws(' ', nullif(btrim(p_customer #>> '{billing,address_1}'), ''), nullif(btrim(p_customer #>> '{billing,address_2}'), '')),
    p_customer #>> '{billing,postcode}', p_customer #>> '{billing,city}', v_land, v_seen);

  insert into public.kfc_shop_customer_accounts as a (shop, woo_customer_id, customer_id)
  values (p_shop, v_woo::bigint, v_id)
  on conflict (shop, woo_customer_id) do update set customer_id = excluded.customer_id, linked_at = now()
    where a.customer_id is distinct from excluded.customer_id;
  return v_id;
end $$;

create or replace function public.kfc_backfill_shop_customers(p_limit integer default 1000)
returns integer
language plpgsql set search_path = public, pg_temp as $$
declare v_row record; v_n integer := 0;
begin
  for v_row in
    select o.id from public.kfc_shop_orders o
     where o.shop_customer_id is null and public.kfc_shop_order_customer_key(o) is not null
     order by o.created_at
     limit greatest(1, least(coalesce(p_limit, 1000), 10000))
  loop
    if public.kfc_link_order_customer(v_row.id) is not null then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end $$;

-- Order states that are not a purchase (yet): unpaid, failed, cancelled, binned.
create or replace view public.kfc_shop_customer_overview with (security_invoker = true) as
select c.id, c.match_key, c.email, c.phone, c.name, c.company, c.street, c.postcode, c.city, c.country,
       c.account_id, c.first_seen_at, c.last_seen_at, c.created_at, c.updated_at,
       coalesce(s.orders, 0)           as orders,
       coalesce(s.spent_incl_cents, 0) as spent_incl_cents,
       s.first_order_at, s.last_order_at,
       coalesce(s.shops, '{}'::text[]) as shops
  from public.kfc_shop_customers c
  left join lateral (
    select count(*) filter (where p.paid)::integer                                                    as orders,
           coalesce(sum(o.total_incl_cents - p.refunded) filter (where p.paid), 0)::bigint             as spent_incl_cents,
           min(o.created_at)                                                                           as first_order_at,
           max(o.created_at)                                                                           as last_order_at,
           array_agg(distinct o.shop order by o.shop)                                                  as shops
      from public.kfc_shop_orders o
      cross join lateral (
        select o.status not in ('pending', 'on-hold', 'failed', 'cancelled', 'trash', 'checkout-draft') as paid,
               coalesce((select sum(r.amount_cents) from public.kfc_shop_order_refunds r where r.order_id = o.id), 0) as refunded
      ) p
     where o.shop_customer_id = c.id
  ) s on true;

-- ---------------------------------------------------------------------------
-- Server-only.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['kfc_woo_events', 'kfc_shop_customers', 'kfc_shop_customer_accounts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
revoke all on sequence public.kfc_woo_events_id_seq from public, anon, authenticated;
grant usage, select on sequence public.kfc_woo_events_id_seq to service_role;
revoke all on public.kfc_shop_customer_overview from public, anon, authenticated;
grant select on public.kfc_shop_customer_overview to service_role;

revoke all on function public.kfc_woo_event_receive(text, text, bigint, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.kfc_woo_event_claim(integer) from public, anon, authenticated;
revoke all on function public.kfc_woo_event_settle(bigint, text, text, text) from public, anon, authenticated;
revoke all on function public.kfc_woo_events_purge(integer) from public, anon, authenticated;
revoke all on function public.kfc_shop_customer_key(text, text, text) from public, anon, authenticated;
revoke all on function public.kfc_upsert_shop_customer(text, text, text, text, text, text, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.kfc_shop_order_customer_key(public.kfc_shop_orders) from public, anon, authenticated;
revoke all on function public.kfc_link_order_customer(uuid) from public, anon, authenticated;
revoke all on function public.kfc_upsert_woo_customer(text, jsonb) from public, anon, authenticated;
revoke all on function public.kfc_backfill_shop_customers(integer) from public, anon, authenticated;
grant execute on function public.kfc_woo_event_receive(text, text, bigint, text, text, text, jsonb) to service_role;
grant execute on function public.kfc_woo_event_claim(integer) to service_role;
grant execute on function public.kfc_woo_event_settle(bigint, text, text, text) to service_role;
grant execute on function public.kfc_woo_events_purge(integer) to service_role;
grant execute on function public.kfc_shop_customer_key(text, text, text) to service_role;
grant execute on function public.kfc_upsert_shop_customer(text, text, text, text, text, text, text, text, text, timestamptz) to service_role;
grant execute on function public.kfc_shop_order_customer_key(public.kfc_shop_orders) to service_role;
grant execute on function public.kfc_link_order_customer(uuid) to service_role;
grant execute on function public.kfc_upsert_woo_customer(text, jsonb) to service_role;
grant execute on function public.kfc_backfill_shop_customers(integer) to service_role;
