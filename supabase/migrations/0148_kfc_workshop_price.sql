-- ============================================================================
-- KeyForCars werkplaats: the price list the office keeps and the agents quote.
--
-- KeyForCars prices by the kind of key, not by the car: a key with a remote
-- costs the same for most makes, a keyless key more, and a few makes are an
-- exception. So a row runs from general to specific and the most specific row
-- that fits wins:
--
--   sleutel-bijmaken · met afstandsbediening · (any make)            € 135
--   sleutel-bijmaken · met afstandsbediening · BMW                   € 165
--   sleutel-bijmaken · keyless · BMW · 3 Serie · from 2019           € 250
--
-- The phone and WhatsApp agents read this through one endpoint
-- (/api/agent/workshop/price) and never compose a price themselves. They only
-- get rows with status 'bevestigd': a row loaded from old calendar entries
-- starts as 'voorstel' and is not quoted to anyone until the office confirms
-- it. A confirmed row must say whether its price includes VAT, because the
-- agent says that out loud.
--
-- Not Autosleutel24's dispatch_pricing (0028): that one prices a job on
-- location, needs a make on every row and has no "with or without remote".
--
-- 0147 is taken by the imported calendar entries (kfc_workshop_external_event).
-- Reachable by service_role only, like the other workshop tables (0104).
-- ============================================================================

create table if not exists public.kfc_workshop_price (
  id           uuid primary key default gen_random_uuid(),
  service_code text not null references public.kfc_workshop_service (code) on update cascade,
  -- null = any kind of key (also for services where the kind of key does not matter)
  key_type     text check (key_type in ('zonder_afstandsbediening', 'met_afstandsbediening', 'keyless')),
  -- null = every make / every model / every year
  make         text check (make is null or length(trim(make)) between 1 and 60),
  model        text check (model is null or length(trim(model)) between 1 and 80),
  from_year    smallint check (from_year between 1950 and 2100),
  to_year      smallint check (to_year between 1950 and 2100),
  price_cents  integer not null check (price_cents between 100 and 1000000),
  -- 'vast' = this price; 'vanaf' = from this price (the agent says "vanaf")
  price_kind   text not null default 'vast' check (price_kind in ('vast', 'vanaf')),
  -- null = not known yet; only allowed while the row is not confirmed
  vat_included boolean,
  status       text not null default 'voorstel' check (status in ('voorstel', 'bevestigd', 'vervallen')),
  -- for the office only; never said to a customer
  note         text check (note is null or length(note) <= 500),
  -- where a proposed price came from, e.g. "111 van 211 prijzen sinds 2025"
  evidence     text check (evidence is null or length(evidence) <= 300),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid,
  check (model is null or make is not null),
  check (from_year is null or to_year is null or to_year >= from_year),
  check (status <> 'bevestigd' or vat_included is not null)
);
-- One row per combination among the rows that still count.
create unique index if not exists kfc_workshop_price_one
  on public.kfc_workshop_price (service_code, key_type, lower(make), lower(model), from_year, to_year)
  nulls not distinct where (status <> 'vervallen');
create index if not exists kfc_workshop_price_status on public.kfc_workshop_price (status, service_code);

-- What an agent was asked and could not price: shows the office which rows are missing.
-- No customer data: the car and the kind of job only.
create table if not exists public.kfc_workshop_price_miss (
  id           uuid primary key default gen_random_uuid(),
  service_code text,
  key_type     text,
  make         text,
  model        text,
  year         smallint,
  reason       text not null check (reason in ('no_price', 'unknown_service')),
  source       text not null default 'agent' check (source in ('agent', 'crm')),
  asked_at     timestamptz not null default now()
);
create index if not exists kfc_workshop_price_miss_time on public.kfc_workshop_price_miss (asked_at desc);

alter table public.kfc_workshop_price      enable row level security;
alter table public.kfc_workshop_price_miss enable row level security;
revoke all on public.kfc_workshop_price, public.kfc_workshop_price_miss from public, anon, authenticated;
grant select, insert, update, delete on public.kfc_workshop_price, public.kfc_workshop_price_miss to service_role;

notify pgrst, 'reload schema';
