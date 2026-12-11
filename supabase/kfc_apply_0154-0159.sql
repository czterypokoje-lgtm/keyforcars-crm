-- KeyForCars: migrations 0154, 0155, 0157, 0158, 0159 in one transaction (11 Dec 2026).
-- Run on project lzdwxkhlscsitstxdgar AFTER the deploy of commit c662abdc is live. Fails as a whole or applies as a whole.
begin;

-- ======== 0154_invoice_number_on_issue.sql ========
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


-- ======== 0155_sales_credit_invoice.sql ========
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


-- ======== 0157_kfc_integrity.sql ========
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


-- ======== 0158_kfc_blind_receiving.sql ========
-- ============================================================================
-- 0158: blind receiving ("blind ontvangen") with deviation records.
--
-- Until now the warehouse saw "Nog te ontvangen" next to every line and a
-- receipt above that number was simply refused (KFC_RECEIPT_CONFLICT, 0127).
-- Both halves are wrong at the moment goods arrive: the expected number tells
-- the counter what answer is wanted, and a refusal leaves someone standing at
-- the pallet with no way to report what is actually in it.
--
-- What this adds:
--   kfc_receipt_settings       singleton like kfc_period_lock (0140): one row,
--                              id = true. blind_receiving defaults to true.
--   kfc_receipt_deviations     one row per difference found at receipt:
--                              kind 'surplus' (more arrived than was open) or
--                              'shortage' ("alles binnen" but less than open).
--                              Keeps expected, counted, difference, the line,
--                              the order, the article, the bin, the receipt
--                              move (its photo hangs off that, 0127), who and
--                              when, and how the office resolved it.
--   kfc_receive_blind(...)     the blind receipt. Books what fits in the open
--                              quantity through kfc_receive_with_photo (so
--                              idempotency, photo and the period lock behave
--                              exactly as before) and records the difference
--                              instead of refusing it. The surplus units are
--                              NOT booked here: unexpected stock is the
--                              office's decision, not the counter's.
--   kfc_resolve_receipt_deviation(...)
--                              surplus  -> 'accept' books the surplus units at
--                              the line cost onto the bin they were counted in,
--                              'return' books nothing (goes back to the
--                              supplier).
--                              shortage -> 'close_short' closes the order short
--                              through kfc_close_purchase_order (0139), 'wait'
--                              only records that more is still expected.
--
-- Nothing in this file writes to kfc_stock_moves directly: every stock change
-- still goes through kfc_book_move / kfc_receive_po_line, so quantity_after is
-- computed under the row lock and the period lock trigger (0140) fires as it
-- does for any other move.
--
-- The expected quantity never reaches a warehouse browser: the server strips
-- quantity and received from the payload (kfcInventory.listPurchaseOrders) and
-- only office may read this table (listOpenReceiptDeviations). Server-only
-- like the other kfc_ tables. Idempotent.
-- ============================================================================
set search_path = public;

-- ---------------------------------------------------------------------------
-- The setting
-- ---------------------------------------------------------------------------
create table if not exists public.kfc_receipt_settings (
  id              boolean primary key default true check (id),
  blind_receiving boolean not null default true,
  set_by          uuid,
  set_at          timestamptz not null default now()
);
-- Default on for KeyForCars. A reader with no row at all also takes true
-- (kfcInventory.blindReceiving), so a missing row can never silently show the
-- expected quantity again.
insert into public.kfc_receipt_settings (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- The deviations
-- ---------------------------------------------------------------------------
create table if not exists public.kfc_receipt_deviations (
  id              bigserial primary key,
  kind            text not null check (kind in ('surplus', 'shortage')),
  po_line_id      uuid not null references public.kfc_purchase_order_lines (id) on delete cascade,
  order_id        uuid not null references public.kfc_purchase_orders (id) on delete cascade,
  article_code    text not null references public.kfc_articles (code),
  -- The bin it was counted into; 'accept' books the surplus there.
  location_id     uuid references public.kfc_locations (id),
  expected        integer not null check (expected >= 0),
  counted         integer not null check (counted >= 0),
  difference      integer not null,
  -- The receipt that was booked, or null when nothing fitted (the line was
  -- already complete). ponytail: a photo hangs off the move (0127), so a
  -- surplus on an already-complete line keeps no photo; give the deviation its
  -- own photo table if that turns out to matter.
  move_id         bigint references public.kfc_stock_moves (id) on delete set null,
  note            text,
  status          text not null default 'open' check (status in ('open', 'resolved')),
  resolution      text check (resolution in ('accept', 'return', 'close_short', 'wait')),
  created_by      uuid,
  created_at      timestamptz not null default now(),
  resolved_by     uuid,
  resolved_at     timestamptz,
  idempotency_key text not null unique,
  constraint kfc_receipt_deviations_resolved
    check (status = 'open' or (resolution is not null and resolved_at is not null))
);
create index if not exists kfc_receipt_deviations_open_idx
  on public.kfc_receipt_deviations (status, created_at desc);
create index if not exists kfc_receipt_deviations_line_idx
  on public.kfc_receipt_deviations (po_line_id);

-- ---------------------------------------------------------------------------
-- The blind receipt
--
-- p_counted is what the person counted; they were never shown the expected
-- quantity. p_all_in is their "Alles van deze regel is binnen" checkbox: only
-- then is counting less than expected a shortage rather than a part delivery.
-- Returns { move, deviation }: the caller tells the warehouse "Geboekt" or
-- "Geboekt, afwijking gemeld aan kantoor" and never a number.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_receive_blind(
  p_line uuid, p_counted integer, p_location uuid, p_key text, p_created_by uuid,
  p_photo text, p_mime text, p_all_in boolean default false
) returns jsonb language plpgsql set search_path = '' as $$
declare
  l        public.kfc_purchase_order_lines;
  d        public.kfc_receipt_deviations;
  v_status text;
  v_open   integer;
  v_book   integer;
  v_move   bigint;
  v_kind   text;
  v_devkey text := p_key || ':afwijking';
begin
  if p_counted is null or p_counted < 0 or p_counted > 100000 then raise exception 'KFC_BAD_QUANTITY'; end if;
  if p_counted = 0 and not coalesce(p_all_in, false) then raise exception 'KFC_BAD_QUANTITY'; end if;
  perform pg_advisory_xact_lock(hashtext('receipt:' || p_key));

  select * into l from public.kfc_purchase_order_lines where id = p_line for update;
  if not found then raise exception 'KFC_NO_PO_LINE'; end if;
  select status into v_status from public.kfc_purchase_orders where id = l.po_id for update;
  if v_status = 'cancelled' then raise exception 'KFC_PO_CANCELLED'; end if;
  if v_status = 'closed' then raise exception 'KFC_PO_CLOSED'; end if;
  -- 'received' is allowed: goods can still turn up for an order whose lines are
  -- all complete, and that is exactly a surplus worth recording.
  if v_status not in ('ordered', 'received') then raise exception 'KFC_RECEIPT_CONFLICT'; end if;

  v_open := greatest(l.quantity - l.received, 0);
  v_book := least(p_counted, v_open);

  -- Replay of the same receipt key: book and record nothing twice.
  select id into v_move from public.kfc_stock_moves where idempotency_key = p_key;
  select * into d from public.kfc_receipt_deviations where idempotency_key = v_devkey;
  if v_move is null and d.id is null then
    if v_book > 0 then
      v_move := public.kfc_receive_with_photo(p_line, v_book, p_location, p_key, p_created_by, p_photo, p_mime);
    end if;
    if p_counted > v_open then
      v_kind := 'surplus';
    elsif coalesce(p_all_in, false) and p_counted < v_open then
      v_kind := 'shortage';
    end if;
    if v_kind is not null then
      insert into public.kfc_receipt_deviations (kind, po_line_id, order_id, article_code, location_id,
        expected, counted, difference, move_id, created_by, idempotency_key)
      values (v_kind, p_line, l.po_id, l.article_code, p_location,
        v_open, p_counted, p_counted - v_open, v_move, p_created_by, v_devkey)
      returning * into d;
    end if;
  end if;

  return jsonb_build_object('move', v_move, 'deviation', d.kind);
end $$;

-- ---------------------------------------------------------------------------
-- The office resolves it
-- ---------------------------------------------------------------------------
create or replace function public.kfc_resolve_receipt_deviation(
  p_id bigint, p_resolution text, p_user uuid, p_note text default null
) returns public.kfc_receipt_deviations language plpgsql set search_path = '' as $$
declare
  d      public.kfc_receipt_deviations;
  l      public.kfc_purchase_order_lines;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into d from public.kfc_receipt_deviations where id = p_id for update;
  if not found then raise exception 'KFC_NO_DEVIATION'; end if;
  if d.status = 'resolved' then return d; end if;        -- replay: quiet
  if (d.kind = 'surplus'  and p_resolution not in ('accept', 'return'))
  or (d.kind = 'shortage' and p_resolution not in ('close_short', 'wait')) then
    raise exception 'KFC_BAD_RESOLUTION';
  end if;

  if p_resolution = 'accept' then
    if d.location_id is null or d.difference <= 0 then raise exception 'KFC_BAD_RESOLUTION'; end if;
    select * into l from public.kfc_purchase_order_lines where id = d.po_line_id for update;
    -- The surplus units enter stock now, at the line cost, on the bin they were
    -- counted into. The order line keeps its ordered and received quantities:
    -- the supplier sent more than the order, and the deviation row is the trail.
    perform public.kfc_book_move(d.article_code, d.location_id, d.difference, 'received',
      'afwijking:' || d.id::text || ':accept', l.unit_cost_cents,
      coalesce(v_note, 'Overschot bij ontvangst geaccepteerd'), null, p_user, null, d.po_line_id);
  elsif p_resolution = 'close_short' then
    -- 0139: what was received stays, the rest stops counting as incoming.
    perform public.kfc_close_purchase_order(d.order_id,
      coalesce(v_note, 'Tekort bij ontvangst: de rest komt niet.'), p_user);
  end if;

  update public.kfc_receipt_deviations
     set status = 'resolved', resolution = p_resolution, resolved_by = p_user,
         resolved_at = now(), note = coalesce(v_note, note)
   where id = p_id
  returning * into d;
  return d;
end $$;

-- ---------------------------------------------------------------------------
-- Server only
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['kfc_receipt_settings', 'kfc_receipt_deviations'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
grant usage, select on sequence public.kfc_receipt_deviations_id_seq to service_role;
revoke all on function public.kfc_receive_blind(uuid, integer, uuid, text, uuid, text, text, boolean) from public, anon, authenticated;
revoke all on function public.kfc_resolve_receipt_deviation(bigint, text, uuid, text) from public, anon, authenticated;
grant execute on function public.kfc_receive_blind(uuid, integer, uuid, text, uuid, text, text, boolean) to service_role;
grant execute on function public.kfc_resolve_receipt_deviation(bigint, text, uuid, text) to service_role;

notify pgrst, 'reload schema';


-- ======== 0159_kfc_pending_counts.sql ========
-- ============================================================================
-- 0159: count a drawer the day it received goods ("post-put-away check").
--
-- The yearly count finds a wrong drawer months after it went wrong. The cheap
-- check is the other way round: the moment goods are put away in a drawer, that
-- drawer gets counted once more the same day. A discrepancy then has one
-- candidate cause (this receipt) and one person who still remembers it, instead
-- of a year of sales, returns and transfers to pick from.
--
--   kfc_pending_counts        one open row per drawer that is waiting for its
--                             check; closed by the count, or skipped by the
--                             office with a reason
--   kfc_pending_counts_open   that list as the screen reads it: address,
--                             article name, how many receipts since, age
--
-- Who writes it: nobody by hand. Two triggers do it.
--
--   receipt  AFTER INSERT on kfc_stock_moves, reason 'received' or 'return'
--            with delta > 0 into a real shelf drawer (not quarantine, not a
--            van: nobody walks a van with the stock screen). The open row for
--            that drawer is inserted, or refreshed with the article that came
--            in last -- a drawer that receives five boxes is still one walk.
--            ('received' is the ledger's spelling for a receipt, see 0090.)
--
--   counted  AFTER UPDATE OF last_counted_at on kfc_stock_levels. NOT the
--            'count' move: kfc_count_bin (0090) inserts no move at all when the
--            count matches the system, and "it matched" is the normal, hoped-for
--            outcome of this check -- closing only on a move would leave every
--            correct drawer on the list forever. last_counted_at is set by
--            kfc_count_bin on every count, difference or not, so that is the
--            signal. The date has to be at least as new as the waiting row, so
--            kfc_assign_bin (0153), which copies an OLD count date onto the new
--            drawer, does not tick the box for a count that never happened.
--
-- Counting ANY article in the drawer closes it: the live count (one drawer,
-- every label held in front of the camera) is what the row asks for, and it
-- books a count per article in that drawer.
--
-- The cap. At most 50 drawers may wait. Full means the oldest 50 stay and a new
-- drawer is NOT added, with a notice in the log -- the list is a to-do for
-- today, and a to-do of 300 drawers is read by nobody. The receipt itself must
-- never fail over a reminder, so this raises no error.
--
-- No done_batch_id: the signal that closes a row (last_counted_at) is written
-- before the count's move exists and carries no batch id, so the column would
-- always be null. The count batch is in kfc_stock_moves, by location and time.
--
-- Server-only, like every kfc_* table. Additive and idempotent.
-- ============================================================================

create table if not exists public.kfc_pending_counts (
  id            uuid primary key default gen_random_uuid(),
  location_id   uuid not null references public.kfc_locations (id) on delete cascade,
  -- Informative: the article that came in last. The row asks for the drawer.
  article_code  text references public.kfc_articles (code) on delete set null,
  reason        text not null default 'receipt' check (reason in ('receipt', 'deviation', 'manual')),
  created_at    timestamptz not null default now(),
  -- The shop counts in Amsterdam, so "today" is Amsterdam's today, not UTC's.
  due_on        date not null default (now() at time zone 'Europe/Amsterdam')::date,
  done_at       timestamptz,
  done_by       uuid,
  note          text,
  created_by    uuid
);

-- One open row per drawer; closed rows stay as history.
create unique index if not exists kfc_pending_counts_open_uq
  on public.kfc_pending_counts (location_id) where done_at is null;
create index if not exists kfc_pending_counts_due_idx
  on public.kfc_pending_counts (due_on, created_at) where done_at is null;

comment on table public.kfc_pending_counts is
  'Drawers that received goods and are waiting for their same-day count (0159). Written by triggers only.';

-- ---------------------------------------------------------------------------
-- A receipt puts the drawer on the list.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_pending_count_on_receipt()
returns trigger language plpgsql set search_path = '' as $$
declare v_open integer;
begin
  -- Quarantine holds write-offs and a van is counted by its monteur, not here.
  if not exists (
    select 1 from public.kfc_locations l
     where l.id = new.location_id and l.kind = 'shelf' and l.technician_id is null
  ) then return null; end if;

  select count(*) into v_open from public.kfc_pending_counts where done_at is null;
  if v_open >= 50 and not exists (
    select 1 from public.kfc_pending_counts where location_id = new.location_id and done_at is null
  ) then
    raise notice 'KFC_PENDING_COUNTS_FULL: % bakken wachten al op een telling; locatie % is niet toegevoegd.', v_open, new.location_id;
    return null;
  end if;

  insert into public.kfc_pending_counts (location_id, article_code, reason, created_by)
  values (new.location_id, new.article_code, 'receipt', new.created_by)
  on conflict (location_id) where done_at is null
  do update set article_code = excluded.article_code;
  return null;
end $$;

drop trigger if exists kfc_pending_count_receipt_tg on public.kfc_stock_moves;
create trigger kfc_pending_count_receipt_tg
after insert on public.kfc_stock_moves
for each row when (new.location_id is not null and new.delta > 0 and new.reason in ('received', 'return'))
execute function public.kfc_pending_count_on_receipt();

-- ---------------------------------------------------------------------------
-- A count takes it off again.
-- ---------------------------------------------------------------------------
create or replace function public.kfc_pending_count_counted()
returns trigger language plpgsql set search_path = '' as $$
begin
  update public.kfc_pending_counts
     set done_at = now()
   where location_id = new.location_id and done_at is null and new.last_counted_at >= created_at;
  return null;
end $$;

drop trigger if exists kfc_pending_count_counted_tg on public.kfc_stock_levels;
create trigger kfc_pending_count_counted_tg
after update of last_counted_at on public.kfc_stock_levels
for each row when (new.last_counted_at is not null and new.last_counted_at is distinct from old.last_counted_at)
execute function public.kfc_pending_count_counted();

-- ---------------------------------------------------------------------------
-- The list the screen reads.
-- ---------------------------------------------------------------------------
create or replace view public.kfc_pending_counts_open as
select p.id,
       p.location_id,
       loc.shelf,
       loc.box,
       p.article_code,
       a.name                                                            as article_name,
       p.reason,
       p.created_at,
       p.due_on,
       coalesce(r.receipts, 0)                                           as receipts,
       coalesce(r.last_receipt_at, p.created_at)                         as last_receipt_at,
       round(extract(epoch from (now() - p.created_at)) / 3600)::integer as age_hours
  from public.kfc_pending_counts p
  join public.kfc_locations loc on loc.id = p.location_id
  left join public.kfc_articles a on a.code = p.article_code
  left join lateral (
    select count(*)::integer as receipts, max(m.created_at) as last_receipt_at
      from public.kfc_stock_moves m
     where m.location_id = p.location_id and m.delta > 0 and m.reason in ('received', 'return')
       and m.created_at >= p.created_at
  ) r on true
 where p.done_at is null;

comment on view public.kfc_pending_counts_open is
  'Open post-receipt counts with the drawer address, the article that came in last, how many receipts since and the age in hours.';

-- ---------------------------------------------------------------------------
-- Server only (0135 revoked anon EXECUTE everywhere; same rule here).
-- ---------------------------------------------------------------------------
alter table public.kfc_pending_counts enable row level security;
revoke all on public.kfc_pending_counts from public, anon, authenticated;
grant select, insert, update, delete on public.kfc_pending_counts to service_role;
revoke all on public.kfc_pending_counts_open from public, anon, authenticated;
grant select on public.kfc_pending_counts_open to service_role;
revoke all on function public.kfc_pending_count_on_receipt() from public, anon, authenticated;
revoke all on function public.kfc_pending_count_counted() from public, anon, authenticated;

commit;
