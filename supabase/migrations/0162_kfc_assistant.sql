-- ============================================================================
-- 0162: the staff assistant (Teamassistent) that answers over real CRM data.
--
--   kfc_assistant_proposals  an action the assistant worked out but did NOT do.
--                            The chat shows title + summary; only the person
--                            who received it may confirm it, once, within 30
--                            minutes. The handler then re-checks the role and
--                            calls the ordinary CRM function -- this table is a
--                            note, never a queue that executes itself.
--
--   kfc_assistant_log        one row per answered question: who asked, which
--                            tools ran, the token counts and the cost. The
--                            question is kept (600 chars) because a wrong
--                            answer cannot be looked into without it; the tool
--                            output and the model's answer are NOT kept, so no
--                            customer data lands here.
--
-- The daily budget check reads sum(cost_cents) over today off this table.
--
-- Server only, like every kfc_* table: no anon, no authenticated. Additive and
-- idempotent.
-- ============================================================================

create table if not exists public.kfc_assistant_proposals (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null,
  kind        text not null,
  payload     jsonb not null default '{}'::jsonb,
  title       text not null,
  summary     text not null default '',
  created_at  timestamptz not null default now(),
  executed_at timestamptz,
  result      text
);

-- "What is still open for me", and the only read the confirm handler does.
create index if not exists kfc_assistant_proposals_user_idx
  on public.kfc_assistant_proposals (user_id, created_at desc);

create table if not exists public.kfc_assistant_log (
  id                 bigserial primary key,
  user_id            uuid not null,
  role               text not null,
  language           text not null,
  -- First 600 characters of the question. Never the answer, never tool output.
  question           text not null default '',
  tools_used         text[] not null default '{}',
  input_tokens       integer not null default 0,
  output_tokens      integer not null default 0,
  cache_read_tokens  integer not null default 0,
  -- Whole cents, rounded up: a budget must never undercount.
  cost_cents         integer not null default 0,
  duration_ms        integer not null default 0,
  error              text,
  created_at         timestamptz not null default now()
);

-- The budget check: sum(cost_cents) over today (Amsterdam).
create index if not exists kfc_assistant_log_day_idx
  on public.kfc_assistant_log (created_at desc);

-- Server only (0135 revoked anon EXECUTE everywhere; same rule here).
alter table public.kfc_assistant_proposals enable row level security;
revoke all on public.kfc_assistant_proposals from public, anon, authenticated;
grant select, insert, update, delete on public.kfc_assistant_proposals to service_role;

alter table public.kfc_assistant_log enable row level security;
revoke all on public.kfc_assistant_log from public, anon, authenticated;
grant select, insert on public.kfc_assistant_log to service_role;
revoke all on sequence public.kfc_assistant_log_id_seq from public, anon, authenticated;
grant usage, select on sequence public.kfc_assistant_log_id_seq to service_role;

/*
 * Claim a proposal for execution: the owner, unexecuted, not older than 30
 * minutes. Returns the row when this call won, no row when it did not --
 * SETOF, not a bare composite, because a composite function returns one row of
 * nulls where "nothing was claimed" has to be an empty result.
 *
 * In the database and not only in the handler, because two taps on "Bevestig"
 * are two requests: the UPDATE ... where executed_at is null decides which one
 * gets the row, so the second confirm can never run the action twice.
 */
create or replace function public.kfc_claim_assistant_proposal(p_id uuid, p_user uuid)
returns setof public.kfc_assistant_proposals
language sql
security definer
set search_path = public
as $$
  update public.kfc_assistant_proposals
     set executed_at = now()
   where id = p_id
     and user_id = p_user
     and executed_at is null
     and created_at > now() - interval '30 minutes'
  returning *;
$$;

revoke all on function public.kfc_claim_assistant_proposal(uuid, uuid) from public, anon, authenticated;
grant execute on function public.kfc_claim_assistant_proposal(uuid, uuid) to service_role;
