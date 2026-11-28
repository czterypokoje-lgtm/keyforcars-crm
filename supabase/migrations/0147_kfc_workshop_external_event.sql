-- ============================================================================
-- KeyForCars werkplaatsagenda: entries imported from another calendar.
--
-- KeyForCars kept its planning in a Google Calendar for years: free text
-- ("15 uur seat alhambra 2009 ..."), all-day lines for cars that stay the day,
-- staff days off, entries that overlap. None of that fits an appointment
-- (kfc_workshop_appointment needs a service, a phone or e-mail and a free
-- seat), and forcing it in would break the one booking rule the CRM and the
-- phone agent share.
--
-- So imported entries live here, as they were written, and the agenda shows
-- them next to the real appointments, read-only. They never take a seat:
-- kfc_workshop_check / kfc_workshop_book do not read this table, so the free
-- times the agent offers are unchanged.
--
-- Filled by scripts/kfc-google-calendar-sql.mjs (writes SQL, connects to
-- nothing). (source, external_uid) makes a second import update, not duplicate.
-- Reachable by service_role only, like the other workshop tables (0104).
-- ============================================================================

create table if not exists public.kfc_workshop_external_event (
  id           uuid primary key default gen_random_uuid(),
  source       text not null default 'google' check (source in ('google')),
  external_uid text not null check (length(external_uid) between 1 and 400),
  starts_at    timestamptz not null,
  ends_at      timestamptz not null,
  -- All-day entries run from local midnight to local midnight (Europe/Amsterdam).
  all_day      boolean not null default false,
  title        text not null check (length(title) between 1 and 1000),
  description  text,
  location     text,
  imported_at  timestamptz not null default now(),
  check (ends_at > starts_at),
  unique (source, external_uid)
);
create index if not exists kfc_workshop_external_event_time
  on public.kfc_workshop_external_event using gist (tstzrange(starts_at, ends_at, '[)'));

alter table public.kfc_workshop_external_event enable row level security;
revoke all on public.kfc_workshop_external_event from public, anon, authenticated;
grant select, insert, update, delete on public.kfc_workshop_external_event to service_role;

notify pgrst, 'reload schema';
