/*
 * Gesprekken v2: two faults in inbox_queue() (0160), found in review.
 *
 * 1. It returned the threads with the newest last message. The customer who
 *    has waited longest is the one with the oldest, so in a busy fortnight
 *    exactly that row fell outside the limit. Open threads the customer wrote
 *    on last, within the 14 days a wait counts (queue.ts MESSAGE_STALE_DAYS),
 *    are now always included.
 * 2. The screen took inbox_threads.last_outbound_at as "our last answer", but
 *    that column is also set by a send that failed. answered_at is the last
 *    reply that went out, and the queue compares against that.
 *
 * The return type changes, so the function is dropped first. The screen works
 * with either version: without this file it behaves as it did.
 */
drop function if exists public.inbox_queue(integer);

create function public.inbox_queue(p_limit integer default 200)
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
  draft_body text,
  answered_at timestamptz
)
language sql
stable
security invoker
set search_path = public
as $$
  with picked as (
    (select t.id from public.inbox_threads t
      order by t.last_message_at desc
      limit least(greatest(coalesce(p_limit, 200), 1), 500))
    union
    (select t.id from public.inbox_threads t
      where t.status = 'open'
        and t.last_inbound_at > now() - interval '14 days'
        and (t.last_outbound_at is null or t.last_inbound_at > t.last_outbound_at)
      order by t.last_inbound_at
      limit 500)
  )
  select
    t.id, t.channel, t.phone, t.email, t.name, t.subject, t.lead_id, t.status, t.ai_mode,
    t.last_message_at, t.last_inbound_at, t.last_outbound_at, t.unread,
    left(lm.body, 400), lm.direction, lm.author, lm.status,
    w.waiting_since,
    d.body,
    a.answered_at
  from picked p
  join public.inbox_threads t on t.id = p.id
  left join lateral (
    select max(o.created_at) as answered_at
    from public.inbox_messages o
    where o.thread_id = t.id and o.direction = 'out' and o.status in ('sent', 'delivered', 'read')
  ) a on true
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
      and m.created_at > coalesce(a.answered_at, '-infinity'::timestamptz)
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
