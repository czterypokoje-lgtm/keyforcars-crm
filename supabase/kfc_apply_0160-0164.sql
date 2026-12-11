-- KeyForCars: migrations 0160, 0161, 0162, 0163, 0164 in one transaction (11 Dec 2026).
-- Run on project lzdwxkhlscsitstxdgar AFTER kfc_apply_0154-0159.sql and after the second deploy is live. Fails as a whole or applies as a whole.
begin;

-- ======== 0160_sales_invoice_reminders.sql ========
-- 0160: betalingsherinneringen per verkoopfactuur.
--
-- Run after 0159_kfc_pending_counts.sql. Idempotent.
--
-- Wat er aan een klant is gestuurd en wanneer, één rij per verstuurde herinnering.
-- Nodig voor twee dingen: de stap van de volgende herinnering (stap 1 vriendelijk,
-- 2 tweede, 3 laatste aanmaning) wordt hieruit afgeleid, en het kantoor moet kunnen
-- zien dat er al is aangemaand voordat het de telefoon pakt.
--
-- Wat hier NIET in staat: dat een betaalde factuur geen herinnering krijgt, dat er
-- geen vierde komt en dat er geen twee binnen 24 uur uitgaan. Dat hangt aan de
-- openstaande post in het grootboek (kfc_invoice_open) en aan de klok, en wordt door
-- /api/admin/invoices/[id]/remind afgedwongen — zie src/lib/invoiceReminder.ts.
-- Een check-constraint zou daar maar de helft van zien.
-- ponytail: geen unieke index op (invoice_id, step) — dezelfde stap mag na 24 uur
-- opnieuw, bijvoorbeeld als de mail bouncete. Komt er ooit een cron bij die zonder
-- iemand erbij stuurt, dan hoort er een unieke index op (invoice_id, step, dag) bij
-- met een aparte `sent_on date` kolom (een datumcast is niet immutable).

create table if not exists public.sales_invoice_reminders (
  id         uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.sales_invoices (id) on delete cascade,
  step       smallint not null check (step between 1 and 3),
  sent_to    text not null,
  subject    text not null,
  sent_at    timestamptz not null default now(),
  sent_by    uuid references auth.users (id) on delete set null
);

create index if not exists sales_invoice_reminders_invoice_idx
  on public.sales_invoice_reminders (invoice_id, sent_at desc);

alter table public.sales_invoice_reminders enable row level security;
-- Eerst terugnemen wat Supabase's default privileges in schema public al weggeven
-- (zonder deze revoke houdt `authenticated` update en delete, zoals 0093 ook ondervond).
revoke all on public.sales_invoice_reminders from anon, authenticated;
-- Geen update of delete: wat de klant heeft gekregen wordt niet herschreven.
grant select, insert on public.sales_invoice_reminders to authenticated;

do $$
begin
  -- Wie de factuur mag zien, mag haar herinneringen zien — dezelfde regel als 0032,
  -- via de factuur zelf, zodat de twee niet uit elkaar kunnen lopen.
  if not exists (select 1 from pg_policies where policyname = 'sales_invoice_reminders_access') then
    create policy sales_invoice_reminders_access on public.sales_invoice_reminders
      for all
      using (exists (select 1 from public.sales_invoices i where i.id = invoice_id))
      with check (exists (select 1 from public.sales_invoices i where i.id = invoice_id));
  end if;
end $$;

notify pgrst, 'reload schema';


-- ======== 0161_invoice_from_shop_order.sql ========
-- 0161: a verkoopfactuur that came from a webshop order, linked both ways.
--
-- Run after 0155_sales_credit_invoice.sql. Idempotent.
--
-- Until now nothing tied sales_invoices to kfc_shop_orders (src/lib/kfcCustomerContext.ts
-- says so in as many words), so "is er al een factuur voor deze bestelling?" could only be
-- answered by reading notes. One column answers it, and the partial unique index makes the
-- answer a database rule instead of a hope: one order, at most one ordinary invoice, even
-- when two people press "Factuur maken" in the same second.
--
-- A creditfactuur (0155) for that same order is deliberately outside the unique index: the
-- reversal of a webshop invoice belongs to the same order. The second index is the reverse
-- lookup — every invoice of one order, credit notes included — which the order screen does
-- on every view.
--
-- on delete set null: binning an imported order must never take a numbered invoice with it
-- (the series stays gap-free, AWR art. 52).

do $$
begin
  if to_regclass('public.kfc_shop_orders') is null then
    raise notice '0161 skipped: public.kfc_shop_orders does not exist in this install';
    return;
  end if;

  alter table public.sales_invoices
    add column if not exists shop_order_id uuid references public.kfc_shop_orders (id) on delete set null;

  create unique index if not exists sales_invoices_shop_order_unique
    on public.sales_invoices (shop_order_id)
    where shop_order_id is not null and credit_of_invoice_id is null;

  create index if not exists sales_invoices_shop_order_idx
    on public.sales_invoices (shop_order_id)
    where shop_order_id is not null;
end $$;

notify pgrst, 'reload schema';


-- ======== 0162_kfc_assistant.sql ========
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


-- ======== 0163_kfc_assistant_knowledge.sql ========
-- 0163: wat de teamassistent mag weten, en wat hij leert.
--
-- Run after 0162. Idempotent.
--
-- Twee dingen:
--
-- 1. Zoeken. De assistent moet een feit terugvinden op de woorden die een
--    monteur gebruikt ("sleutel aanleren" vs "aangeleerd"), dus een Nederlandse
--    tsvector-kolom op agent_knowledge en op de handleidingen. Een gegenereerde
--    kolom en niet alleen een expressie-index: PostgREST kan alleen op een
--    echte kolom zoeken (.textSearch), dus scheelt dat een RPC.
--
-- 2. Leren. De assistent mag een feit voorstellen (status 'proposed'), nooit
--    zelf bevestigen. De regel van 0086 blijft staan: alleen status
--    'confirmed' mag worden uitgesproken. Wie het voorstelde, wanneer, en het
--    stukje gesprek waar het uit kwam, staan erbij zodat het kantoor het op
--    /admin/agenda/antwoorden kan nalopen in plaats van op goed vertrouwen te
--    bevestigen.
--
-- Wat hier NIET in staat: dat de assistent een voorstel niet uitspreekt. Dat
-- hangt aan de leeskant (src/lib/staffAssistant/tools.knowledge.ts vraagt
-- standaard alleen status 'confirmed'); een constraint ziet daar de helft van.

-- ── 1. agent_knowledge: herkomst van een voorstel + zoeken ────────────────

alter table public.agent_knowledge
  add column if not exists evidence    text,
  add column if not exists proposed_by uuid references auth.users (id) on delete set null,
  add column if not exists proposed_at timestamptz;

comment on column public.agent_knowledge.evidence is
  'Het stukje gesprek waar een voorgesteld feit uit kwam, geredigeerd. Alleen ter beoordeling, nooit uitgesproken.';
comment on column public.agent_knowledge.proposed_by is
  'De medewerker die het feit voorstelde (assistent-tool remember). Null voor rijen uit een seed of een review.';

alter table public.agent_knowledge
  add column if not exists search tsvector
  generated always as (to_tsvector('dutch',
    coalesce(question, '') || ' ' || coalesce(answer, '') || ' ' || coalesce(rule, ''))) stored;

create index if not exists agent_knowledge_search_idx on public.agent_knowledge using gin (search);

-- ── 2. handleidingen uit de repo, in stukken ──────────────────────────────
--
-- Gevuld door scripts/kfc-seed-assistant-docs.mjs: dat leest docs/*.md uit een
-- allowlist en print de SQL. Het maakt zelf geen verbinding met een database,
-- dus het kan de live-omgeving niet raken.
create table if not exists public.kfc_assistant_docs (
  slug       text primary key,
  title      text not null,
  body       text not null,
  -- Waar het vandaan komt, bijvoorbeeld 'docs/inkoopfacturen.md'.
  source     text not null,
  updated_at timestamptz not null default now(),
  search     tsvector generated always as (to_tsvector('dutch',
    coalesce(title, '') || ' ' || coalesce(body, ''))) stored
);

create index if not exists kfc_assistant_docs_search_idx on public.kfc_assistant_docs using gin (search);

comment on table public.kfc_assistant_docs is
  'Stukken van de handleidingen in docs/, zodat de teamassistent erin kan zoeken. Geen klantgegevens.';

-- Zoals de prijslijst (0148): alleen de service-role komt erbij. De assistent
-- leest het achter zijn eigen rolcontrole; er is geen rechtstreekse clientlezing.
alter table public.kfc_assistant_docs enable row level security;
revoke all on public.kfc_assistant_docs from public, anon, authenticated;
grant select, insert, update, delete on public.kfc_assistant_docs to service_role;

notify pgrst, 'reload schema';


-- ======== 0164_kfc_report_fixes.sql ========
-- ============================================================================
-- 0164: KeyForCars cost/margin/profit report fixes (package R audit).
--
-- Two gaps in kfc_sales_lines (0131, replaced by 0137), the single source every
-- margin and sales report (kfc_sales_report, kfc_article_movement, the owner
-- dashboard, Winst & rapporten, the article 360°) reads from:
--
--   1. A kassa counter return (kfc_pos_counter_return, 0136) books its line as
--      "Retour " || original description. kfc_sales_lines's match from a move
--      to its invoice line only tried the plain article name, so a counter
--      return never found its invoice line and fell back to the article's
--      CURRENT shelf price / 1.21 (revenue_estimated) instead of what was
--      actually refunded — wrong whenever the price changed since the sale, or
--      the original sale had a discount. Fixed by matching the "Retour " form
--      too (the move's cost was already correct: kfc_book_move is given the
--      original sale's own unit_cost_cents).
--
--   2. A creditfactuur made from /admin/facturen (the credit route, not the
--      kassa) books no stock move at all — it is a pure billing correction.
--      kfc_sales_lines is built from kfc_stock_moves, so such a credit note
--      was invisible to every report built on it: Winst & rapporten and the
--      owner dashboard kept counting the original invoice's full revenue and
--      cost after it was credited away.
--      Added: a second branch, unioned in, for exactly this case — a credit
--      note (credit_of_invoice_id is not null) that is neither a kassa return
--      (pos_session_id is null; that one already has a move, branch 1 above)
--      nor a webshop order's credit note (shop_order_id is null; that revenue
--      is already counted through the order line / return move, so adding it
--      again here would double it, see docs/voorraad-rapporten.md "omzet").
--      Revenue = the credit line's own total excl. VAT (already negative: the
--      credit route negates unit_price and discount). Cost = reversed at the
--      cost the ORIGINAL sale was stamped at (the move of the credited
--      invoice, matched by article), else the article's average or purchase
--      price (cost_estimated), same fallback order as every other line.
--
-- Nothing here changes avg_cost_cents, stock valuation or variance_cents —
-- those were already correct (0137, 0149, 0150). Idempotent; server-only like
-- 0131/0137 (service_role only, no grants to anon/authenticated).
-- ============================================================================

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
    when m.order_line_id is not null then 'webshop'
    when m.sales_invoice_id is not null and coalesce(m.note, '') like 'Kassa %' then 'kassa'
    when m.sales_invoice_id is not null then 'factuur'
    else 'overig'
  end                                                    as channel,
  so.shop,
  coalesce(so.number, si.invoice_number)                 as document,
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
    else round(coalesce(a.sale_price_cents, 0)::numeric / 1.21 * (-m.delta))::bigint
  end                                                    as revenue_cents,
  (sl.id is null and il.unit_price is null)              as revenue_estimated,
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

-- Security: same as 0131/0137 (service_role only).
revoke all on public.kfc_sales_lines from public, anon, authenticated;
grant select on public.kfc_sales_lines to service_role;

notify pgrst, 'reload schema';

commit;
