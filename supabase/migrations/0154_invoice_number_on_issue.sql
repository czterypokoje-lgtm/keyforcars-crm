-- 0154: a sales invoice gets its number when it is issued, not when the draft is saved.
--
-- Until now sales_invoices.invoice_number came from the sequence on insert, so every
-- concept consumed a number and deleting an abandoned concept left a hole in the
-- gap-free series the Belastingdienst expects (AWR art. 52). From here a concept has
-- no number; the number is drawn the moment the status leaves 'concept' (sent, paid,
-- or a kassabon inserted as 'betaald'). Numbers already given to old concepts stay.
--
-- Second fix, KeyForCars ledger only: editing a posted invoice (its total changed while
-- it was already 'verzonden' or 'betaald') now updates the customer-ledger entry, which
-- before kept the old amount forever (the trigger only ran on status / customer_id).

alter table public.sales_invoices alter column invoice_number drop not null;
alter table public.sales_invoices alter column invoice_number drop default;

create or replace function public.sales_invoice_number_on_issue() returns trigger
language plpgsql as $$
begin
  if new.status <> 'concept' and new.invoice_number is null then
    new.invoice_number := public.next_sales_invoice_number();
  end if;
  return new;
end $$;
revoke all on function public.sales_invoice_number_on_issue() from public, anon, authenticated;

drop trigger if exists sales_invoice_number_on_issue on public.sales_invoices;
create trigger sales_invoice_number_on_issue
  before insert or update of status on public.sales_invoices
  for each row execute function public.sales_invoice_number_on_issue();

-- The ledger trigger (only where the ledger exists, i.e. KeyForCars): post once, then
-- keep the amounts in step with the invoice.
do $$
begin
  if to_regclass('public.kfc_customers') is not null and to_regclass('public.kfc_customer_ledger') is not null then
    execute $f$
      create or replace function public.kfc_post_invoice() returns trigger language plpgsql as $t$
      declare v_terms integer; v_entry bigint;
      begin
        if new.customer_id is null or new.status = 'concept' then return new; end if;
        select id into v_entry from public.kfc_customer_ledger where idempotency_key = 'inv:' || new.id::text;
        if found then
          -- ponytail: a changed customer_id is not moved (allocations may hang on the old entry); amounts are.
          update public.kfc_customer_ledger
             set amount_cents = round(new.total * 100)::integer, vat_cents = round(new.vat_total * 100)::integer,
                 note = 'Factuur ' || coalesce(new.invoice_number, '')
           where id = v_entry
             and (amount_cents <> round(new.total * 100)::integer or vat_cents <> round(new.vat_total * 100)::integer
                  or note is distinct from 'Factuur ' || coalesce(new.invoice_number, ''));
          return new;
        end if;
        select terms_days into v_terms from public.kfc_customers where id = new.customer_id;
        insert into public.kfc_customer_ledger (customer_id, entry_type, amount_cents, vat_cents, entry_date, due_date, sales_invoice_id, note, created_by, idempotency_key)
        values (new.customer_id, 'invoice', round(new.total * 100)::integer, round(new.vat_total * 100)::integer, new.issue_date,
                coalesce(new.due_date, new.issue_date + coalesce(v_terms, 30)), new.id, 'Factuur ' || coalesce(new.invoice_number, ''), new.created_by, 'inv:' || new.id::text);
        return new;
      end $t$;
    $f$;
    execute 'drop trigger if exists kfc_post_invoice on public.sales_invoices';
    execute 'create trigger kfc_post_invoice after insert or update of status, customer_id, total, vat_total on public.sales_invoices
             for each row execute function public.kfc_post_invoice()';
  end if;
end $$;

notify pgrst, 'reload schema';
