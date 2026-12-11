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
