-- 0155: een creditfactuur voor een verkoopfactuur.
--
-- Run after 0154_invoice_number_on_issue.sql. Idempotent.
--
-- A sent or paid invoice is never deleted — it carries a number from a gap-free series
-- the Belastingdienst expects to be complete (AWR art. 52). It is reversed with a credit
-- invoice: the same parties, the lines negated, a number of its own from that same series,
-- and sales_invoices.credit_of_invoice_id pointing at the original. The kassa already
-- writes exactly such a row for a counter return (0136); the column is added here too,
-- so an install that never ran the POS migration still has it.
--
-- Ledger, KeyForCars only (guarded with to_regclass, like 0144 and 0154): a negative
-- 'invoice' entry would wreck kfc_invoice_open and every aging bucket built on it. So a
-- credit invoice posts entry_type 'credit_note' through kfc_post_entry, allocated to the
-- original invoice's entry — the open amount of that invoice drops exactly as a payment
-- would, and the customer's balance follows. Key 'inv:' || id, so each invoice (normal or
-- credit) still owns one ledger entry. Everything 0154 does for a normal invoice stays,
-- including the amount sync after an edited total.
--
-- kfc_post_invoice becomes security definer: it writes kfc_customer_ledger and now calls
-- kfc_post_entry, and both are revoked from `authenticated` (0093). Without it the office
-- cannot send an invoice at all on KeyForCars — the trigger would be denied the ledger.

alter table public.sales_invoices
  add column if not exists credit_of_invoice_id uuid references public.sales_invoices (id);
create index if not exists sales_invoices_credit_of on public.sales_invoices (credit_of_invoice_id)
  where credit_of_invoice_id is not null;

do $$
begin
  if to_regclass('public.kfc_customers') is not null and to_regclass('public.kfc_customer_ledger') is not null then
    execute $f$
      create or replace function public.kfc_post_invoice() returns trigger
      language plpgsql security definer set search_path = public, pg_temp as $t$
      declare v_terms integer; v_entry bigint; v_origin bigint; v_cents integer;
      begin
        if new.customer_id is null or new.status = 'concept' then return new; end if;

        -- A creditfactuur: a credit_note on the original, never a negative invoice entry.
        if new.total < 0 then
          if new.credit_of_invoice_id is null then raise exception 'KFC_CREDIT_WITHOUT_ORIGINAL'; end if;
          v_cents := round(-new.total * 100)::integer;
          select id into v_origin from public.kfc_customer_ledger
           where sales_invoice_id = new.credit_of_invoice_id and entry_type = 'invoice'
           order by id limit 1;
          -- ponytail: posted once (kfc_post_entry is idempotent on the key). A later change of a
          -- credit invoice's total is NOT synced the way 0154 syncs a normal one — the allocation
          -- would have to be rebuilt. Reverse the entry (kfc_reverse_entry) and credit again.
          perform public.kfc_post_entry(
            new.customer_id, 'credit_note', v_cents, 'inv:' || new.id::text, new.issue_date,
            'Creditfactuur ' || coalesce(new.invoice_number, ''), new.created_by,
            case when v_origin is null then null
                 else jsonb_build_array(jsonb_build_object('invoice_entry_id', v_origin, 'amount_cents', v_cents)) end,
            new.id);
          return new;
        end if;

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
    execute 'revoke all on function public.kfc_post_invoice() from public, anon, authenticated';
    execute 'drop trigger if exists kfc_post_invoice on public.sales_invoices';
    execute 'create trigger kfc_post_invoice after insert or update of status, customer_id, total, vat_total on public.sales_invoices
             for each row execute function public.kfc_post_invoice()';
  end if;
end $$;

notify pgrst, 'reload schema';
