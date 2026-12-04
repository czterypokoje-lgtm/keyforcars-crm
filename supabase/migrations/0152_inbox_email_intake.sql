/*
 * 0152: no e-mail is lost between Resend and Gesprekken, and when something
 * does go wrong somebody hears about it.
 *
 * Until now the Resend webhook fetched the body and stored the message in one
 * go, and answered 200 even when that fetch failed. Resend only retries on a
 * non-200, so a timeout, a 429 or a Resend hiccup lost that mail for good. Mails
 * that looked automated (noreply@, List-Unsubscribe, bounces) were not stored at
 * all, attachments were kept as a filename only (Resend's download link lives an
 * hour, the mail itself 30 days), and nothing noticed a webhook that had stopped.
 *
 * Now:
 *   inbox_email_events   one row per received e-mail, written BEFORE the webhook
 *                        answers 200. Unique on (provider, provider id), so a
 *                        retried webhook and the reconciliation job (which lists
 *                        what Resend received and adds what we never saw) meet on
 *                        the same row; a later second source (IMAP) gets its own
 *                        provider and matches on rfc_message_id instead of
 *                        creating a duplicate. Processing is claimed with a lease
 *                        and retried with backoff for as long as Resend still
 *                        keeps the mail (p_max_age, default 25 days); only then
 *                        is it 'dead'. A 429 waits as long as Resend asked.
 *   inbox_email_content  the whole mail next to the short message the screen
 *                        shows: text, HTML, headers, SPF/DKIM/DMARC, addresses, and
 *                        the original .eml in storage.
 *   inbox_attachments    every attachment, copied into our own bucket.
 *   inbox_email_monitor  one row per check (cron heartbeat, webhook-missing …):
 *                        when it last ran, last succeeded, last alerted.
 *   bucket inbox-mail    private; the office reads through signed links.
 *   inbox_email_tick()   pg_cron every 10 minutes calls /api/cron/inbox-email
 *                        (reconcile + retry). Does nothing until its two vault
 *                        secrets exist, like 0101 — and the daily Vercel run of
 *                        the same route alerts when that is the case.
 *
 * Idempotent. Needs 0105. Never ran anywhere before this version.
 */

/* ── Event log ──────────────────────────────────────────────────────────── */

create table if not exists public.inbox_email_events (
  id uuid primary key default gen_random_uuid(),
  /* Where the mail came from. 'resend' today; an IMAP check would add 'imap'. */
  provider text not null default 'resend' check (provider in ('resend', 'imap')),
  /* The provider's id of the mail (Resend's email id). */
  email_id text not null,
  /* RFC 5322 Message-ID, lower-cased and without <>: the key that is the same in every source. */
  rfc_message_id text,
  /* Svix message id of the webhook delivery, when it came that way. */
  svix_id text,
  source text not null check (source in ('webhook', 'reconcile', 'manual')),
  /* Set whenever the webhook delivered this mail (also when reconciliation saw it first). */
  webhook_seen_at timestamptz,
  /* What the webhook or the list endpoint said about the mail (envelope only, no body). */
  envelope jsonb,
  received_at timestamptz,

  status text not null default 'pending'
    check (status in ('pending', 'processing', 'done', 'ignored', 'failed', 'dead')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  /* A claimed row whose worker died is claimable again once this has passed. */
  locked_until timestamptz,
  last_error text,
  /* Why a mail was deliberately not turned into a conversation (another domain). */
  ignored_reason text,

  thread_id uuid references public.inbox_threads (id) on delete set null,
  message_id uuid references public.inbox_messages (id) on delete set null,
  /* The office notification and assistant draft were handed off (at most once per mail). */
  followup_done boolean not null default false,
  /* "Still failing" warning delivered to at least one office chat. */
  warned_at timestamptz,
  /* "Gave up" alert delivered to at least one office chat. */
  dead_alerted_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (provider, email_id)
);

create index if not exists inbox_email_events_due_idx
  on public.inbox_email_events (next_attempt_at)
  where status in ('pending', 'processing', 'failed');
create index if not exists inbox_email_events_status_idx on public.inbox_email_events (status, created_at desc);
create index if not exists inbox_email_events_rfc_idx on public.inbox_email_events (rfc_message_id) where rfc_message_id is not null;
create index if not exists inbox_email_events_webhook_idx on public.inbox_email_events (received_at) where webhook_seen_at is null;

comment on table public.inbox_email_events is
  'One row per received e-mail, written before the webhook answers. Claimed (inbox_email_claim), finished (inbox_email_finish), retried with backoff until p_max_age; dead rows are reported to the office. 0152.';

/* ── The whole mail ─────────────────────────────────────────────────────── */

create table if not exists public.inbox_email_content (
  message_id uuid primary key references public.inbox_messages (id) on delete cascade,
  email_id text not null unique,
  from_address text,
  from_name text,
  to_addresses text[] not null default '{}',
  cc_addresses text[] not null default '{}',
  reply_to text[] not null default '{}',
  received_for text[] not null default '{}',
  subject text,
  text_body text,
  html_body text,
  headers jsonb,
  authentication jsonb,
  /* The original message (.eml) in bucket inbox-mail, once copied. */
  raw_path text,
  /* pending | stored | too_large | none (Resend had no original) | failed */
  raw_status text not null default 'pending' check (raw_status in ('pending', 'stored', 'too_large', 'none', 'failed')),
  raw_sha256 text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.inbox_email_content is
  'The complete received e-mail behind an inbox_messages row: full text and HTML, headers, authentication results, addresses, and the .eml path. 0152.';

create table if not exists public.inbox_attachments (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.inbox_messages (id) on delete cascade,
  email_id text not null,
  /* Resend's attachment id. */
  provider_id text not null,
  filename text,
  content_type text,
  size_bytes bigint,
  content_id text,
  disposition text,
  storage_path text,
  sha256 text,
  status text not null default 'pending' check (status in ('pending', 'stored', 'failed', 'too_large')),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (email_id, provider_id)
);

create index if not exists inbox_attachments_message_idx on public.inbox_attachments (message_id);

comment on table public.inbox_attachments is
  'Attachments of received e-mails, copied from Resend (whose links expire after an hour) into bucket inbox-mail. 0152.';

/* ── Monitor: who watches the watcher ───────────────────────────────────── */

create table if not exists public.inbox_email_monitor (
  key text primary key,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  last_alert_at timestamptz,
  detail jsonb,
  updated_at timestamptz not null default now()
);

comment on table public.inbox_email_monitor is
  'One row per inbox check (cron heartbeat per caller, webhook-missing, config): last run, last success, last alert. Lets the daily run notice that the 10-minute run stopped. 0152.';

/* ── Row level security: office reads, like 0105. Writers use the service role. ── */

alter table public.inbox_email_events enable row level security;
alter table public.inbox_email_content enable row level security;
alter table public.inbox_attachments enable row level security;
alter table public.inbox_email_monitor enable row level security;

drop policy if exists inbox_email_events_office on public.inbox_email_events;
create policy inbox_email_events_office on public.inbox_email_events
  for select using (public.crm_role() in ('owner', 'kantoor'));

drop policy if exists inbox_email_content_office on public.inbox_email_content;
create policy inbox_email_content_office on public.inbox_email_content
  for select using (public.crm_role() in ('owner', 'kantoor'));

drop policy if exists inbox_attachments_office on public.inbox_attachments;
create policy inbox_attachments_office on public.inbox_attachments
  for select using (public.crm_role() in ('owner', 'kantoor'));

drop policy if exists inbox_email_monitor_office on public.inbox_email_monitor;
create policy inbox_email_monitor_office on public.inbox_email_monitor
  for select using (public.crm_role() in ('owner', 'kantoor'));

/* ── Claim, finish, requeue ─────────────────────────────────────────────── */

/*
 * Hands out due events and leases them, so the webhook and the cron never work
 * on the same mail at once. The lease must outlast the longest run (the cron's
 * 300 s), so a live worker never loses it. A row whose lease ran out after
 * p_max_age is marked dead here instead of being claimed again.
 */
create or replace function public.inbox_email_claim(
  p_limit integer default 10,
  p_lease_seconds integer default 600,
  p_max_age interval default interval '25 days',
  p_id uuid default null
)
returns setof public.inbox_email_events
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.inbox_email_events
     set status = 'dead',
         locked_until = null,
         last_error = coalesce(last_error, 'verwerking afgebroken (lease verlopen)'),
         updated_at = now()
   where status = 'processing'
     and locked_until < now()
     and coalesce(received_at, created_at) < now() - p_max_age;

  return query
  with due as (
    select e.id
      from public.inbox_email_events e
     where (p_id is null or e.id = p_id)
       and (
         (e.status in ('pending', 'failed') and e.next_attempt_at <= now())
         or (e.status = 'processing' and e.locked_until < now())
       )
     order by e.next_attempt_at
     limit greatest(1, least(coalesce(p_limit, 10), 100))
     for update skip locked
  )
  update public.inbox_email_events e
     set status = 'processing',
         attempts = e.attempts + 1,
         locked_until = now() + make_interval(secs => greatest(60, coalesce(p_lease_seconds, 600))),
         updated_at = now()
    from due
   where e.id = due.id
  returning e.*;
end;
$$;

/*
 * Ends a claimed event.
 *   'failed'  waits p_retry_after_seconds when given (a 429's Retry-After),
 *             otherwise backs off 2, 4, 8 … minutes, at most 6 hours. Once the
 *             mail is older than p_max_age it becomes 'dead' instead: Resend
 *             keeps received mail for 30 days, so before that it can still be
 *             fetched and giving up would be premature. Age counts from when
 *             Resend received the mail, not from when we first saw it.
 * Only the worker holding the current attempt (p_attempt) can end it. Returns
 * the status the row ended in, or null when nothing changed.
 */
create or replace function public.inbox_email_finish(
  p_id uuid,
  p_status text,
  p_error text default null,
  p_reason text default null,
  p_thread uuid default null,
  p_message uuid default null,
  p_attempt integer default null,
  p_retry_after_seconds integer default null,
  p_max_age interval default interval '25 days'
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  if p_status not in ('done', 'ignored', 'failed') then
    raise exception 'inbox_email_finish: unknown status %', p_status;
  end if;

  update public.inbox_email_events e
     set status = case
                    when p_status = 'failed' and coalesce(e.received_at, e.created_at) < now() - p_max_age then 'dead'
                    else p_status
                  end,
         next_attempt_at = case
                             when p_status <> 'failed' then e.next_attempt_at
                             when p_retry_after_seconds is not null
                               then now() + make_interval(secs => least(21600, greatest(5, p_retry_after_seconds)))
                             else now() + least(interval '6 hours', make_interval(mins => power(2, least(e.attempts, 10))::integer))
                           end,
         locked_until = null,
         last_error = case when p_status = 'failed' then left(coalesce(p_error, 'onbekende fout'), 2000) else null end,
         ignored_reason = case when p_status = 'ignored' then p_reason else null end,
         thread_id = coalesce(p_thread, e.thread_id),
         message_id = coalesce(p_message, e.message_id),
         processed_at = case when p_status in ('done', 'ignored') then now() else e.processed_at end,
         updated_at = now()
   where e.id = p_id
     and e.status = 'processing'
     and (p_attempt is null or e.attempts = p_attempt)
  returning e.status into v_status;

  return v_status;
end;
$$;

/*
 * Gives a failed or dead mail a fresh start (the office's "Opnieuw verwerken").
 * Accepts what an alert shows: the event id or the provider's e-mail id.
 * Returns how many rows were requeued (0 or 1).
 */
create or replace function public.inbox_email_requeue(p_ref text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  update public.inbox_email_events
     set status = 'pending', attempts = 0, next_attempt_at = now(), locked_until = null,
         warned_at = null, dead_alerted_at = null, updated_at = now()
   where (id::text = p_ref or email_id = p_ref)
     and status in ('failed', 'dead');
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.inbox_email_claim(integer, integer, interval, uuid) from public, anon, authenticated;
revoke all on function public.inbox_email_finish(uuid, text, text, text, uuid, uuid, integer, integer, interval) from public, anon, authenticated;
revoke all on function public.inbox_email_requeue(text) from public, anon, authenticated;
grant execute on function public.inbox_email_claim(integer, integer, interval, uuid) to service_role;
grant execute on function public.inbox_email_finish(uuid, text, text, text, uuid, uuid, integer, integer, interval) to service_role;
grant execute on function public.inbox_email_requeue(text) to service_role;

/* ── Storage ────────────────────────────────────────────────────────────── */

/*
 * Private. Any file type: a customer's attachment is whatever they sent.
 * NOTE: Supabase database backups do not include Storage. The source mailbox
 * stays the second copy; see docs/inbox.md §3b.
 */
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('inbox-mail', 'inbox-mail', false, 52428800, null)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'inbox_mail_office_read') then
    create policy inbox_mail_office_read on storage.objects
      for select to authenticated
      using (bucket_id = 'inbox-mail' and public.crm_role() in ('owner', 'kantoor'));
  end if;
end;
$$;

/* ── Every 10 minutes: reconcile with Resend and retry what failed ─────── */

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

/*
 * Calls the CRM's own /api/cron/inbox-email. Off until both vault secrets
 * exist (docs/inbox.md §3b):
 *   inbox_email_cron_url   https://<crm>/api/cron/inbox-email
 *   inbox_email_cron_key   the CRON_SECRET of that Vercel project
 * The route records a heartbeat per caller; the daily Vercel run of the same
 * route alerts when this 10-minute caller has not been heard from.
 */
create or replace function public.inbox_email_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  endpoint text;
  bearer text;
begin
  select decrypted_secret into endpoint from vault.decrypted_secrets where name = 'inbox_email_cron_url';
  select decrypted_secret into bearer from vault.decrypted_secrets where name = 'inbox_email_cron_key';
  if endpoint is null or bearer is null then
    return;
  end if;
  perform net.http_post(
    url => endpoint,
    headers => jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || bearer, 'x-inbox-caller', 'pg_cron'),
    body => '{}'::jsonb,
    timeout_milliseconds => 300000
  );
end;
$$;

revoke all on function public.inbox_email_tick() from public, anon, authenticated;

select cron.schedule('inbox-email-every-10-min', '*/10 * * * *', 'select public.inbox_email_tick()');
