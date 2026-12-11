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
