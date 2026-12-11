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
