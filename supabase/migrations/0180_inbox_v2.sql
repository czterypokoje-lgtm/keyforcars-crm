/*
 * Gesprekken v2 (CRM_INBOX=v2): one row per customer, a work queue and a
 * pipeline next to it.
 *
 * Additive only. Nothing in 0105 changes, so a deployment that still shows the
 * old screen can share this database: it never reads these objects.
 *
 * Numbered 0180 on purpose: the same file has to apply under the same name in
 * the Autosleutel24 and the KeyForCars repositories, and the KeyForCars lines
 * already use everything up to 0168 (0160 and 0161 there are invoice work).
 */

/*
 * What the office decided about one customer: who has it, until when it is
 * parked, and when it was last handled.
 *
 * Keyed on the customer, not on a thread, because the screen shows a customer:
 * a phone call and a WhatsApp from the same number are one row there, and a
 * call has no inbox_threads row to carry a status.
 *   p:+31612345678   a phone number (E.164)
 *   e:name@host      an e-mail address (lowercase)
 *   t:<thread uuid>  a thread with neither (a form without contact details)
 *   c:<call uuid>    a call with a hidden number
 *
 * Nothing here is cleared when the customer writes again. A snooze or a
 * "handled" that is older than the customer's last message simply no longer
 * counts (src/lib/inbox/queue.ts), so no webhook has to know this table exists.
 */
create table if not exists public.inbox_contact_state (
  contact_key text primary key check (contact_key ~ '^[pect]:.+$' and length(contact_key) <= 320),
  assigned_to uuid references auth.users (id) on delete set null,
  snoozed_until timestamptz,
  /* When the snooze was set: a customer message after this moment ends it. */
  snoozed_at timestamptz,
  done_at timestamptz,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

comment on table public.inbox_contact_state is
  'Gesprekken v2: owner, snooze and handled-at per customer (phone, e-mail, or a single thread/call). Written by /api/admin/inbox/contact.';

/*
 * A note the office writes in a conversation with a customer who has no lead.
 * With a lead the note goes to lead_notes (0047) so the lead screen shows it too.
 */
create table if not exists public.inbox_notes (
  id uuid primary key default gen_random_uuid(),
  contact_key text not null check (contact_key ~ '^[pect]:.+$' and length(contact_key) <= 320),
  body text not null check (length(btrim(body)) between 1 and 4000),
  created_by uuid references auth.users (id) on delete set null,
  author_email text,
  created_at timestamptz not null default now()
);

create index if not exists inbox_notes_contact_idx on public.inbox_notes (contact_key, created_at);

comment on table public.inbox_notes is
  'Gesprekken v2: internal notes on a customer without a lead. Never sent to the customer.';

alter table public.inbox_contact_state enable row level security;
alter table public.inbox_notes enable row level security;

/* Office only, the same audience as inbox_threads (0105). */
drop policy if exists inbox_contact_state_office on public.inbox_contact_state;
create policy inbox_contact_state_office on public.inbox_contact_state
  for all
  using (public.crm_role() in ('owner', 'kantoor'))
  with check (public.crm_role() in ('owner', 'kantoor'));

drop policy if exists inbox_notes_office on public.inbox_notes;
create policy inbox_notes_office on public.inbox_notes
  for all
  using (public.crm_role() in ('owner', 'kantoor'))
  with check (public.crm_role() in ('owner', 'kantoor'));

/*
 * The list side of the screen: the newest threads with only what a row needs.
 *
 * The old screen loads every message of every thread to show one preview line.
 * This returns the last message, the open draft and, the number the queue is
 * sorted on, since when the customer has been waiting: the first message of
 * theirs after our last reply that actually went out. A failed send is not a
 * reply, so it does not stop the clock.
 *
 * security invoker: the caller's own RLS (0105) decides which rows exist.
 */
create or replace function public.inbox_queue(p_limit integer default 200)
returns table (
  id uuid,
  channel text,
  phone text,
  email text,
  name text,
  subject text,
  lead_id uuid,
  status text,
  ai_mode text,
  last_message_at timestamptz,
  last_inbound_at timestamptz,
  last_outbound_at timestamptz,
  unread integer,
  last_body text,
  last_direction text,
  last_author text,
  last_status text,
  waiting_since timestamptz,
  draft_body text
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    t.id, t.channel, t.phone, t.email, t.name, t.subject, t.lead_id, t.status, t.ai_mode,
    t.last_message_at, t.last_inbound_at, t.last_outbound_at, t.unread,
    left(lm.body, 400), lm.direction, lm.author, lm.status,
    w.waiting_since,
    d.body
  from (
    select * from public.inbox_threads
    order by last_message_at desc
    limit least(greatest(coalesce(p_limit, 200), 1), 500)
  ) t
  left join lateral (
    select m.body, m.direction, m.author, m.status
    from public.inbox_messages m
    where m.thread_id = t.id and m.status <> 'draft'
    order by m.created_at desc
    limit 1
  ) lm on true
  left join lateral (
    select min(m.created_at) as waiting_since
    from public.inbox_messages m
    where m.thread_id = t.id
      and m.direction = 'in'
      and m.created_at > coalesce(
        (select max(o.created_at) from public.inbox_messages o
          where o.thread_id = t.id and o.direction = 'out' and o.status in ('sent', 'delivered', 'read')),
        '-infinity'::timestamptz)
  ) w on true
  left join lateral (
    select m.body
    from public.inbox_messages m
    where m.thread_id = t.id and m.status = 'draft'
    order by m.created_at desc
    limit 1
  ) d on true
  order by t.last_message_at desc;
$$;

revoke all on function public.inbox_queue(integer) from public, anon;
grant execute on function public.inbox_queue(integer) to authenticated, service_role;
