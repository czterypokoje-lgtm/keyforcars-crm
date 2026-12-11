-- ============================================================================
-- 0157: two data-integrity gaps found while reading the books before go-live.
--
-- A. The euro total of a foreign-currency purchase invoice.
--
--    0150 keeps an invoice in its own currency (doc_* columns) and derives the
--    euro columns with round(doc / fx_rate) -- but it rounds the header and
--    every line independently (0150 around lines 272 and 351). So for a non-EUR
--    invoice the euro total booked to the crediteur (kfc_supplier_ledger, the
--    header's total_cents) can differ by a cent or two per line from the euro
--    lines it is made of. Small, but it is the difference between the ledger and
--    the cost of the goods, and it grows with the number of lines.
--
--    Fixed by deriving, not by refusing: while an invoice is a draft and its
--    currency is not EUR, total_cents follows its own euro lines
--    (sum(line_total_cents) + vat_cents). A trigger on the lines does it, so
--    0150's confirm function is left exactly as it is -- and because the value
--    is already right before confirming starts, the crediteur entry, the
--    KFC_INVOICE_LEDGER_MISMATCH check and the screens all see one number.
--
--    What is deliberately NOT touched:
--      * EUR invoices. There the euro total IS the printed total; the shop pays
--        what the paper says, and the +/- 5 cent tolerance in the confirm
--        function is there for the supplier's own rounding.
--      * the doc-currency check in kfc_confirm_purchase_invoice (unchanged).
--      * confirmed and cancelled invoices (history stays history).
--
-- B. One SKU, one article.
--
--    A SKU is how a webshop product finds its article (kfcWooStock mapping) and
--    how the warehouse searches. Two articles with the same SKU make that
--    mapping ambiguous ("dubbel" on the Koppelingen screen) and the stock push
--    then skips the product. Nothing stopped it being typed.
--
--    A trigger refuses a SKU that another article already holds, case- and
--    space-insensitively, on insert and whenever the SKU is actually changed.
--    NOT a unique index: the live database may already hold duplicates, and an
--    index would make those rows uneditable -- which is exactly when they have
--    to be edited. The trigger lets an existing duplicate be saved as it is and
--    refuses only a new collision.
--
--    kfc_sku_duplicates lists what is already there (for the Datakwaliteit
--    screen), and this migration prints the count as a notice when it runs.
--
-- Additive and idempotent.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- A. The euro total of a draft non-EUR invoice follows its euro lines.
--
-- AFTER INSERT on the lines only. kfc_save_purchase_invoice writes the header
-- first and the lines after it (deleting the old ones in between on an edit),
-- so the last line insert leaves the right total. A recompute on DELETE would
-- see an invoice with no lines and try to write total_cents = vat_cents, which
-- the total_cents > 0 check would refuse mid-save.
--
-- One small sum per inserted line: an invoice is at most 500 lines and is
-- saved by hand, so the cost is not worth a statement-level trigger.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_purchase_invoice_euro_total()
returns trigger language plpgsql set search_path = '' as $$
declare v_total bigint;
begin
  select coalesce(sum(l.line_total_cents), 0) + i.vat_cents into v_total
    from public.kfc_purchase_invoices i
    left join public.kfc_purchase_invoice_lines l on l.invoice_id = i.id
   where i.id = new.invoice_id and i.status = 'draft' and i.currency <> 'EUR'
   group by i.vat_cents;
  -- Null: EUR, or no longer a draft. The bounds keep the table's own checks
  -- (total_cents > 0, vat_cents <= total_cents) true even with discount lines.
  if v_total is not null and v_total > 0 and v_total <= 2147483647 then
    update public.kfc_purchase_invoices
       set total_cents = v_total::integer
     where id = new.invoice_id and total_cents <> v_total and vat_cents <= v_total;
  end if;
  return null;
end $$;

drop trigger if exists kfc_purchase_invoice_euro_total_tg on public.kfc_purchase_invoice_lines;
create trigger kfc_purchase_invoice_euro_total_tg
after insert on public.kfc_purchase_invoice_lines
for each row execute function public.kfc_purchase_invoice_euro_total();

revoke all on function public.kfc_purchase_invoice_euro_total() from public, anon, authenticated;

-- Drafts that are already in the database: same derivation, once.
update public.kfc_purchase_invoices i
   set total_cents = s.total::integer, updated_at = now()
  from (
    select l.invoice_id, coalesce(sum(l.line_total_cents), 0) + i2.vat_cents as total
      from public.kfc_purchase_invoice_lines l
      join public.kfc_purchase_invoices i2 on i2.id = l.invoice_id
     where i2.status = 'draft' and i2.currency <> 'EUR'
     group by l.invoice_id, i2.vat_cents
  ) s
 where i.id = s.invoice_id and i.total_cents <> s.total and s.total > 0 and i.vat_cents <= s.total;

-- ---------------------------------------------------------------------------
-- B. One SKU, one article.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_article_sku_unique()
returns trigger language plpgsql set search_path = '' as $$
declare v_sku text := upper(btrim(coalesce(new.sku, '')));
begin
  if v_sku = '' then return new; end if;
  -- An unchanged SKU is never judged: a row that is already one of a duplicate
  -- pair must stay editable, or the duplicate can never be cleaned up.
  if tg_op = 'UPDATE' and v_sku = upper(btrim(coalesce(old.sku, ''))) then return new; end if;
  if exists (select 1 from public.kfc_articles a where a.code <> new.code and upper(btrim(a.sku)) = v_sku) then
    raise exception 'KFC_DUPLICATE_SKU:%', btrim(new.sku);
  end if;
  return new;
end $$;

drop trigger if exists kfc_article_sku_unique_tg on public.kfc_articles;
create trigger kfc_article_sku_unique_tg
before insert or update of sku on public.kfc_articles
for each row execute function public.kfc_article_sku_unique();

revoke all on function public.kfc_article_sku_unique() from public, anon, authenticated;

-- What is already in there, for the Datakwaliteit screen (read-only, no UI change needed).
create or replace view public.kfc_sku_duplicates as
select upper(btrim(a.sku))               as sku_key,
       min(btrim(a.sku))                 as sku,
       array_agg(a.code order by a.code) as codes,
       count(*)::integer                 as articles
  from public.kfc_articles a
 where btrim(coalesce(a.sku, '')) <> ''
 group by upper(btrim(a.sku))
having count(*) > 1;

comment on view public.kfc_sku_duplicates is
  'Articles that share a SKU (case- and space-insensitively). 0157 refuses new ones but leaves these: they have to stay editable.';

revoke all on public.kfc_sku_duplicates from public, anon, authenticated;
grant select on public.kfc_sku_duplicates to service_role;

-- Say out loud what the live database already holds, so it is in the migration log.
do $$
declare v_n integer; v_list text;
begin
  select count(*)::integer, string_agg(sku || ' (' || array_to_string(codes, ', ') || ')', '; ' order by sku)
    into v_n, v_list
    from (select sku, codes from public.kfc_sku_duplicates order by sku limit 20) d;
  if coalesce(v_n, 0) = 0 then
    raise notice '0157: no duplicate SKUs in kfc_articles.';
  else
    raise notice '0157: % duplicate SKU(s) already in kfc_articles (first 20): %. New ones are refused; clean these up with the view kfc_sku_duplicates.', v_n, v_list;
  end if;
end $$;
