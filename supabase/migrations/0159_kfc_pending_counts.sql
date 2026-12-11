-- ============================================================================
-- 0159: count a drawer the day it received goods ("post-put-away check").
--
-- The yearly count finds a wrong drawer months after it went wrong. The cheap
-- check is the other way round: the moment goods are put away in a drawer, that
-- drawer gets counted once more the same day. A discrepancy then has one
-- candidate cause (this receipt) and one person who still remembers it, instead
-- of a year of sales, returns and transfers to pick from.
--
--   kfc_pending_counts        one open row per drawer that is waiting for its
--                             check; closed by the count, or skipped by the
--                             office with a reason
--   kfc_pending_counts_open   that list as the screen reads it: address,
--                             article name, how many receipts since, age
--
-- Who writes it: nobody by hand. Two triggers do it.
--
--   receipt  AFTER INSERT on kfc_stock_moves, reason 'received' or 'return'
--            with delta > 0 into a real shelf drawer (not quarantine, not a
--            van: nobody walks a van with the stock screen). The open row for
--            that drawer is inserted, or refreshed with the article that came
--            in last -- a drawer that receives five boxes is still one walk.
--            ('received' is the ledger's spelling for a receipt, see 0090.)
--
--   counted  AFTER UPDATE OF last_counted_at on kfc_stock_levels. NOT the
--            'count' move: kfc_count_bin (0090) inserts no move at all when the
--            count matches the system, and "it matched" is the normal, hoped-for
--            outcome of this check -- closing only on a move would leave every
--            correct drawer on the list forever. last_counted_at is set by
--            kfc_count_bin on every count, difference or not, so that is the
--            signal. The date has to be at least as new as the waiting row, so
--            kfc_assign_bin (0153), which copies an OLD count date onto the new
--            drawer, does not tick the box for a count that never happened.
--
-- Counting ANY article in the drawer closes it: the live count (one drawer,
-- every label held in front of the camera) is what the row asks for, and it
-- books a count per article in that drawer.
--
-- The cap. At most 50 drawers may wait. Full means the oldest 50 stay and a new
-- drawer is NOT added, with a notice in the log -- the list is a to-do for
-- today, and a to-do of 300 drawers is read by nobody. The receipt itself must
-- never fail over a reminder, so this raises no error.
--
-- No done_batch_id: the signal that closes a row (last_counted_at) is written
-- before the count's move exists and carries no batch id, so the column would
-- always be null. The count batch is in kfc_stock_moves, by location and time.
--
-- Server-only, like every kfc_* table. Additive and idempotent.
-- ============================================================================

create table if not exists public.kfc_pending_counts (
  id            uuid primary key default gen_random_uuid(),
  location_id   uuid not null references public.kfc_locations (id) on delete cascade,
  -- Informative: the article that came in last. The row asks for the drawer.
  article_code  text references public.kfc_articles (code) on delete set null,
  reason        text not null default 'receipt' check (reason in ('receipt', 'deviation', 'manual')),
  created_at    timestamptz not null default now(),
  -- The shop counts in Amsterdam, so "today" is Amsterdam's today, not UTC's.
  due_on        date not null default (now() at time zone 'Europe/Amsterdam')::date,
  done_at       timestamptz,
  done_by       uuid,
  note          text,
  created_by    uuid
);

-- One open row per drawer; closed rows stay as history.
create unique index if not exists kfc_pending_counts_open_uq
  on public.kfc_pending_counts (location_id) where done_at is null;
create index if not exists kfc_pending_counts_due_idx
  on public.kfc_pending_counts (due_on, created_at) where done_at is null;

comment on table public.kfc_pending_counts is
  'Drawers that received goods and are waiting for their same-day count (0159). Written by triggers only.';

-- ---------------------------------------------------------------------------
-- A receipt puts the drawer on the list.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_pending_count_on_receipt()
returns trigger language plpgsql set search_path = '' as $$
declare v_open integer;
begin
  -- Quarantine holds write-offs and a van is counted by its monteur, not here.
  if not exists (
    select 1 from public.kfc_locations l
     where l.id = new.location_id and l.kind = 'shelf' and l.technician_id is null
  ) then return null; end if;

  select count(*) into v_open from public.kfc_pending_counts where done_at is null;
  if v_open >= 50 and not exists (
    select 1 from public.kfc_pending_counts where location_id = new.location_id and done_at is null
  ) then
    raise notice 'KFC_PENDING_COUNTS_FULL: % bakken wachten al op een telling; locatie % is niet toegevoegd.', v_open, new.location_id;
    return null;
  end if;

  insert into public.kfc_pending_counts (location_id, article_code, reason, created_by)
  values (new.location_id, new.article_code, 'receipt', new.created_by)
  on conflict (location_id) where done_at is null
  do update set article_code = excluded.article_code;
  return null;
end $$;

drop trigger if exists kfc_pending_count_receipt_tg on public.kfc_stock_moves;
create trigger kfc_pending_count_receipt_tg
after insert on public.kfc_stock_moves
for each row when (new.location_id is not null and new.delta > 0 and new.reason in ('received', 'return'))
execute function public.kfc_pending_count_on_receipt();

-- ---------------------------------------------------------------------------
-- A count takes it off again.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_pending_count_counted()
returns trigger language plpgsql set search_path = '' as $$
begin
  update public.kfc_pending_counts
     set done_at = now()
   where location_id = new.location_id and done_at is null and new.last_counted_at >= created_at;
  return null;
end $$;

drop trigger if exists kfc_pending_count_counted_tg on public.kfc_stock_levels;
create trigger kfc_pending_count_counted_tg
after update of last_counted_at on public.kfc_stock_levels
for each row when (new.last_counted_at is not null and new.last_counted_at is distinct from old.last_counted_at)
execute function public.kfc_pending_count_counted();

-- ---------------------------------------------------------------------------
-- The list the screen reads.
-- ---------------------------------------------------------------------------
create or replace view public.kfc_pending_counts_open as
select p.id,
       p.location_id,
       loc.shelf,
       loc.box,
       p.article_code,
       a.name                                                            as article_name,
       p.reason,
       p.created_at,
       p.due_on,
       coalesce(r.receipts, 0)                                           as receipts,
       coalesce(r.last_receipt_at, p.created_at)                         as last_receipt_at,
       round(extract(epoch from (now() - p.created_at)) / 3600)::integer as age_hours
  from public.kfc_pending_counts p
  join public.kfc_locations loc on loc.id = p.location_id
  left join public.kfc_articles a on a.code = p.article_code
  left join lateral (
    select count(*)::integer as receipts, max(m.created_at) as last_receipt_at
      from public.kfc_stock_moves m
     where m.location_id = p.location_id and m.delta > 0 and m.reason in ('received', 'return')
       and m.created_at >= p.created_at
  ) r on true
 where p.done_at is null;

comment on view public.kfc_pending_counts_open is
  'Open post-receipt counts with the drawer address, the article that came in last, how many receipts since and the age in hours.';

-- ---------------------------------------------------------------------------
-- Server only (0135 revoked anon EXECUTE everywhere; same rule here).
-- ---------------------------------------------------------------------------
alter table public.kfc_pending_counts enable row level security;
revoke all on public.kfc_pending_counts from public, anon, authenticated;
grant select, insert, update, delete on public.kfc_pending_counts to service_role;
revoke all on public.kfc_pending_counts_open from public, anon, authenticated;
grant select on public.kfc_pending_counts_open to service_role;
revoke all on function public.kfc_pending_count_on_receipt() from public, anon, authenticated;
revoke all on function public.kfc_pending_count_counted() from public, anon, authenticated;
