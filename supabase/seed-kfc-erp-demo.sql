-- ============================================================================
-- KeyForCars ERP demo dataset: suppliers, articles, purchasing (orders,
-- receipts, invoices, landed cost, blind-receiving deviations), sales
-- invoices with a credit note, POS till activity and webshop orders.
--
-- FOR A DEMO / TEST SUPABASE PROJECT ONLY. NEVER run this against the real
-- KeyForCars project (lzdwxkhlscsitstxdgar) or any database with real
-- articles or orders in it. The guard below refuses to run unless BOTH:
--   1. you set the session flag first:  select set_config('kfc.demo', 'yes', false);
--   2. the database still has fewer than 500 articles and 50 shop orders.
-- That is enough to stop an accidental run against production (4.760 real
-- articles there), but it is not a substitute for pointing psql/the SQL
-- editor at the right project — check the connection string first.
--
-- Can run standalone on a fresh KeyForCars install (0090+). It can also run
-- AFTER supabase/seed-kfc-demo.sql and supabase/seed-kfc-finance-demo.sql:
-- those touch leads/jobs/technicians/sales_invoices("kfc-demo") and one demo
-- kfc_customers row + bank lines ("Sample Locksmith (Demo)") — different
-- tables/rows than this script writes, so there is no collision either way.
--
-- Idempotent: safe to run twice. Everything this script creates is found by
-- one of:
--   kfc_suppliers.note / kfc_customers.note / kfc_purchase_orders.note = 'kfc-demo-erp'
--   kfc_articles.code, kfc_purchase_invoices.invoice_ref, sales_invoices.pos_key,
--     kfc_shop_orders.number, kfc_stock_moves.idempotency_key  like 'DEMO-%'
-- The whole thing runs through the real RPCs (kfc_receive_po_line,
-- kfc_save_purchase_invoice / kfc_confirm_purchase_invoice / kfc_cancel_purchase_invoice,
-- kfc_receive_blind / kfc_resolve_receipt_deviation, kfc_pos_open / kfc_pos_sale /
-- kfc_pos_return / kfc_pos_close, kfc_pick_line / kfc_ship_order, kfc_post_entry,
-- kfc_count_bin) so avg cost, ledgers, deviations and pending counts arise exactly
-- as they do in production. Only master data (suppliers, articles, locations,
-- customers) and the webshop orders (which normally arrive via the WooCommerce
-- webhook, never through CRM RPCs) are plain inserts.
--
-- See docs/kfc-demo-data.md for what ends up on screen and how to remove it.
-- ============================================================================

-- One single statement: a DO block, not `begin ... commit`. Postgres gives
-- every top-level statement its own implicit transaction already, so a lone
-- DO block IS "wrapped in one transaction" (one exception anywhere inside it
-- rolls back everything the block did) without the risk a later statement in
-- the same multi-statement batch runs after a failed one and only reports a
-- generic "current transaction is aborted", hiding the real error.
do $$
declare
  -- suppliers
  v_sup_nl uuid; v_sup_de uuid; v_sup_uk uuid; v_sup_cn uuid; v_sup_lock uuid; v_sup_courier uuid;
  -- customers (index 1..8; 2 = "SleutelSnel Rotterdam", the aging-bucket demo customer)
  v_cust uuid[] := array[]::uuid[];
  v_cust_names text[] := array[
    'Autosleutel Service Almere BV', 'SleutelSnel Rotterdam', 'KeyFix Garage Utrecht',
    'Slotenmakerij De Jong', 'Mobiel Sleutelwerk Noord-Holland', 'Garage Van der Berg',
    'AutoSleutel Express Eindhoven', 'KeyMaster Zuid-Limburg'
  ];
  v_cust_terms int[] := array[30, 30, 30, 14, 30, 60, 30, 14];
  -- shared loop scratch
  i int; v_n int; v_days_ago int; v_qty int; v_base_cost int; v_inv_cost int;
  v_line_total int; v_vat int; v_total int; v_ref text; v_key text;
  v_po uuid; v_line uuid; v_line2 uuid; v_invoice uuid; v_result jsonb;
  v_supplier uuid; v_article text; v_bin uuid; v_date date; v_ts timestamptz;
  v_pool text[]; v_pool_n int; v_stocked text[]; v_stocked_n int;
  v_article_codes text[]; v_bin_ids uuid[]; v_bin_n int;
  v_quarantine uuid;
  v_customer uuid; v_amount numeric; v_issue date; v_due date;
  v_sales_invoice uuid; v_credit uuid; v_entry bigint;
  v_session uuid; v_sale_invoice uuid; v_credit_invoice uuid;
  v_order uuid; v_oline uuid; v_oline2 uuid;
  v_dev_id bigint; v_move_id bigint;
begin
  -- Safety guard: refuse unless explicitly armed for a demo/test project that
  -- does not already look like a populated real install.
  if coalesce(current_setting('kfc.demo', true), '') <> 'yes' then
    raise exception 'KFC_DEMO_GUARD: run select set_config(''kfc.demo'', ''yes'', false); first, in the SAME session, then run this file again. Never on lzdwxkhlscsitstxdgar.';
  end if;
  if (select count(*) from public.kfc_articles) >= 500 then
    raise exception 'KFC_DEMO_GUARD: this database already has 500+ articles — it looks like a real install, not a demo/test project. Refusing to run.';
  end if;
  if (select count(*) from public.kfc_shop_orders) >= 50 then
    raise exception 'KFC_DEMO_GUARD: this database already has 50+ shop orders — it looks like a real install, not a demo/test project. Refusing to run.';
  end if;

  -- Idempotency: skip everything if this seed already ran.
  if exists (select 1 from public.kfc_suppliers where lower(btrim(name)) = lower(btrim('Autosleutel Groothandel Nederland BV'))) then
    raise notice 'kfc-demo-erp: seed already applied, skipping (run kfc_remove_sample_data-style cleanup first to reseed from scratch)';
    return;
  end if;

  -- =========================================================================
  -- 1. Suppliers (6)
  -- =========================================================================
  insert into public.kfc_suppliers (name, kvk, vat_number, email, order_email, contact_name, street, postcode, city, country, terms_days, lead_time_days, note) values
    ('Autosleutel Groothandel Nederland BV', '30123456', 'NL123456789B01', 'verkoop@aglgroothandel.invalid', 'bestellingen@aglgroothandel.invalid', 'Mark Willemsen', 'Handelsweg 12', '3542AB', 'Utrecht', 'NL', 30, 3, 'kfc-demo-erp'),
    ('Schlüssel Direct GmbH', null, 'DE123456789', 'verkauf@schluesseldirekt.invalid', 'bestellung@schluesseldirekt.invalid', 'Petra Hoffmann', 'Industriestraße 4', '50667', 'Köln', 'DE', 30, 5, 'kfc-demo-erp'),
    ('UK KeySupplies (eBay)', null, null, 'ukkeysupplies@ebay.invalid', null, 'James Carter', '14 Smith Road', 'B1 1AA', 'Birmingham', 'GB', 0, 10, 'kfc-demo-erp — consumentenfacturen van een particuliere eBay-verkoper, geen btw'),
    ('Shenzhen AutoKey Parts Co., Ltd.', null, null, 'sales@shenzhenautokey.invalid', 'orders@shenzhenautokey.invalid', 'Li Wei', 'Huaqiang Road 88', '518000', 'Shenzhen', 'CN', 30, 35, 'kfc-demo-erp'),
    ('Slotenmaker Benelux Onderdelen', '30987654', 'NL987654321B01', 'info@slotenmakerbenelux.invalid', null, 'Hans de Wit', 'Ambachtstraat 9', '2611AB', 'Delft', 'NL', 14, 1, 'kfc-demo-erp'),
    ('FastTrack Pakketdienst', '31122334', 'NL112233445B01', 'facturatie@fasttrackpakketdienst.invalid', null, null, null, null, 'Nieuwegein', 'NL', 14, 0, 'kfc-demo-erp — alleen verzend-/customsfacturen, geen artikelen')
  on conflict (lower(btrim(name))) do nothing;

  select id into v_sup_nl     from public.kfc_suppliers where lower(btrim(name)) = lower(btrim('Autosleutel Groothandel Nederland BV'));
  select id into v_sup_de     from public.kfc_suppliers where lower(btrim(name)) = lower(btrim('Schlüssel Direct GmbH'));
  select id into v_sup_uk     from public.kfc_suppliers where lower(btrim(name)) = lower(btrim('UK KeySupplies (eBay)'));
  select id into v_sup_cn     from public.kfc_suppliers where lower(btrim(name)) = lower(btrim('Shenzhen AutoKey Parts Co., Ltd.'));
  select id into v_sup_lock   from public.kfc_suppliers where lower(btrim(name)) = lower(btrim('Slotenmaker Benelux Onderdelen'));
  select id into v_sup_courier from public.kfc_suppliers where lower(btrim(name)) = lower(btrim('FastTrack Pakketdienst'));

  -- =========================================================================
  -- 2. Customers (8 B2B)
  -- =========================================================================
  for i in 1..8 loop
    insert into public.kfc_customers (company, contact_name, kvk, email, city, country, terms_days, note)
    values (v_cust_names[i], 'Contactpersoon ' || i, (34000000 + i * 111)::text, 'inkoop' || i || '@' || regexp_replace(lower(v_cust_names[i]), '[^a-z0-9]+', '', 'g') || '.invalid',
            (array['Almere', 'Rotterdam', 'Utrecht', 'Breda', 'Haarlem', 'Groningen', 'Eindhoven', 'Maastricht'])[i], 'NL', v_cust_terms[i], 'kfc-demo-erp')
    returning id into v_customer;
    v_cust := v_cust || v_customer;
  end loop;

  -- =========================================================================
  -- 3. Articles (40): shells, transponders, blades, batteries, tools.
  --    A few have no EAN; a few share a SKU on purpose (messy real data).
  -- =========================================================================
  insert into public.kfc_articles (code, name, sku, category, ean, sale_price_cents, purchase_price_cents, status) values
    ('DEMO-SHL-VW2B',    'Sleutelbehuizing VW 2 knoppen klapsleutel',        'SHL-VW2B',     'sleutelbehuizing', array['4006633123451'], 1895, 650, 'held'),
    ('DEMO-SHL-VW3B',    'Sleutelbehuizing VW 3 knoppen klapsleutel',        'SHL-VW3B',     'sleutelbehuizing', array['4006633123452'], 2195, 780, 'held'),
    ('DEMO-SHL-FORD3B',  'Sleutelbehuizing Ford Focus/Fiesta 3 knoppen',     'SHL-FORD3B',   'sleutelbehuizing', array['4006633123453'], 1995, 720, 'held'),
    ('DEMO-SHL-OPEL2B',  'Sleutelbehuizing Opel Corsa/Astra 2 knoppen',      'SHL-OPEL2B',   'sleutelbehuizing', array['4006633123454'], 1795, 640, 'held'),
    ('DEMO-SHL-PEUG3B',  'Sleutelbehuizing Peugeot/Citroën 3 knoppen',       'SHL-PEUG3B',   'sleutelbehuizing', array['4006633123455'], 2095, 750, 'held'),
    ('DEMO-SHL-RENAULT2B','Sleutelbehuizing Renault Clio/Megane 2 knoppen',  'SHL-RENAULT2B','sleutelbehuizing', '{}', 1895, 680, 'held'),
    ('DEMO-SHL-BMW3B',   'Sleutelbehuizing BMW 3-serie klapsleutel 3 knoppen','SHL-BMW3B',   'sleutelbehuizing', array['4006633123457'], 2495, 920, 'held'),
    ('DEMO-SHL-MERC3B',  'Sleutelbehuizing Mercedes A/C-Klasse 3 knoppen',   'SHL-MERC3B',   'sleutelbehuizing', array['4006633123458'], 2395, 890, 'held'),
    ('DEMO-SHL-TOYOTA2B','Sleutelbehuizing Toyota Aygo/Yaris 2 knoppen',     'SHL-TOYOTA2B', 'sleutelbehuizing', array['4006633123459'], 1695, 590, 'held'),
    ('DEMO-SHL-FIAT2B',  'Sleutelbehuizing Fiat Punto/500 2 knoppen',        'SHL-FIAT2B',   'sleutelbehuizing', '{}', 1595, 560, 'held'),
    ('DEMO-TRP-ID48',    'Transponder chip ID48 (gelabeld)',                 'TRP-ID48',     'transponder', array['4006633223451'], 1495, 420, 'held'),
    ('DEMO-TRP-ID46',    'Transponder chip ID46',                            'KEY-TRP-046',  'transponder', array['4006633223452'], 1295, 360, 'held'),
    ('DEMO-TRP-ID47',    'Transponder chip ID47 (Hitag 2)',                  'TRP-ID47',     'transponder', array['4006633223453'], 1395, 390, 'held'),
    ('DEMO-TRP-PCF7935', 'Transponder PCF7935AA',                            'TRP-PCF7935',  'transponder', array['4006633223454'], 1595, 480, 'held'),
    ('DEMO-TRP-PCF7936', 'Transponder PCF7936AS',                            'TRP-PCF7936',  'transponder', array['4006633223455'], 1695, 510, 'held'),
    ('DEMO-TRP-HITAG2',  'Transponder Hitag2 PCF7936 gekloond',              'TRP-HITAG2',   'transponder', array['4006633223456'], 1495, 440, 'held'),
    ('DEMO-TRP-MEGAMOS', 'Transponder Megamos Crypto ID48',                  'TRP-MEGAMOS',  'transponder', array['4006633223457'], 1795, 560, 'held'),
    ('DEMO-TRP-ID33',    'Transponder chip ID33 (oldtimer)',                 'TRP-ID33',     'transponder', '{}', 1295, 370, 'held'),
    ('DEMO-BLD-HU66',    'Sleutelblad HU66 (VAG)',                           'KEY-TRP-046B', 'sleutelblad', array['4006633323451'], 495, 110, 'held'),
    ('DEMO-BLD-HU100',   'Sleutelblad HU100 (VAG)',                          'BLD-HU100',    'sleutelblad', array['4006633323452'], 495, 115, 'held'),
    ('DEMO-BLD-VA2',     'Sleutelblad VA2 (Renault)',                        'BLD-VA2',      'sleutelblad', array['4006633323453'], 450, 105, 'held'),
    ('DEMO-BLD-TOY43',   'Sleutelblad TOY43 (Toyota)',                       'BLD-TOY43',    'sleutelblad', array['4006633323454'], 475, 108, 'held'),
    ('DEMO-BLD-NE72',    'Sleutelblad NE72 (Nissan)',                        'BLD-NE72',     'sleutelblad', array['4006633323455'], 450, 100, 'held'),
    ('DEMO-BLD-HU83',    'Sleutelblad HU83 (Opel)',                          'BLD-HU83',     'sleutelblad', array['4006633323456'], 495, 112, 'held'),
    ('DEMO-BLD-FO21',    'Sleutelblad FO21 (Ford)',                          'BLD-FO21',     'sleutelblad', array['4006633323457'], 450, 102, 'held'),
    ('DEMO-BLD-SIP22',   'Sleutelblad SIP22 (Fiat)',                         'BLD-SIP22',    'sleutelblad', array['4006633323458'], 450, 100, 'held'),
    ('DEMO-BAT-CR2032',  'Batterij CR2032 (3V, per stuk)',                   'BAT-CR2032',   'batterij', array['4006633423451'], 150, 25, 'held'),
    ('DEMO-BAT-CR1620',  'Batterij CR1620 (3V, per stuk)',                   'BAT-CR1620',   'batterij', array['4006633423452'], 150, 28, 'held'),
    ('DEMO-BAT-CR2450',  'Batterij CR2450 (3V, per stuk)',                   'BAT-CR2450',   'batterij', array['4006633423453'], 175, 32, 'held'),
    ('DEMO-BAT-CR1632',  'Batterij CR1632 (3V, per stuk)',                   'BAT-UNIV-16',  'batterij', array['4006633423454'], 150, 27, 'held'),
    ('DEMO-BAT-CR2016',  'Batterij CR2016 (3V, per stuk)',                   'BAT-UNIV-20',  'batterij', array['4006633423455'], 150, 26, 'held'),
    ('DEMO-BAT-CR2025',  'Batterij CR2025 (3V, per stuk)',                   'BAT-CR2025',   'batterij', array['4006633423456'], 150, 25, 'held'),
    ('DEMO-TL-SMARTPRO', 'SmartPro programmeerapparaat (werkplaats)',        'TL-SMARTPRO',  'gereedschap', '{}', null, 185000, 'held'),
    ('DEMO-TL-OBDSTAR',  'OBDSTAR X300 DP Plus decoder',                     'TL-OBDSTAR',   'gereedschap', '{}', null, 98000, 'held'),
    ('DEMO-TL-PINSET',   'Pinnenset decodeerpennen (set)',                   'TL-PINSET',    'gereedschap', array['4006633523451'], 7995, 3200, 'held'),
    ('DEMO-TL-KEYCUTTER-BLADE', 'Freesje sleutelfreesmachine (reserveblad)', 'TL-KEYCUTTER-BLADE', 'gereedschap', array['4006633523452'], 4995, 1800, 'held'),
    ('DEMO-TL-CRIMPTOOL', 'Krimptang connectoren',                           'TL-CRIMPTOOL', 'gereedschap', array['4006633523453'], 2495, 950, 'held'),
    ('DEMO-TL-LISHI-HU66', 'Lishi gereedschap HU66 2-in-1',                  'TL-LISHI-HU66','gereedschap', array['4006633523454'], 3995, 1650, 'held'),
    ('DEMO-TL-LISHI-HU100', 'Lishi gereedschap HU100 2-in-1',                'TL-LISHI-HU100','gereedschap', array['4006633523455'], 3995, 1650, 'held'),
    ('DEMO-TL-SMARTPRO-CABLE', 'SmartPro aansluitkabel OBD',                 'TL-SMARTPRO-CABLE', 'gereedschap', array['4006633523456'], 1495, 520, 'held')
  on conflict (code) do nothing;

  -- =========================================================================
  -- 4. Locations: bins A-01-1 .. C-05-4 (3 shelves x 5 x 4 boxes = 60 bins)
  -- =========================================================================
  insert into public.kfc_locations (warehouse, shelf, box, kind)
  select 'main', letter || '-' || lpad(num::text, 2, '0'), box::text, 'shelf'
  from unnest(array['A', 'B', 'C']) letter, generate_series(1, 5) num, generate_series(1, 4) box
  on conflict (warehouse, shelf, box) do nothing;
  select id into v_quarantine from public.kfc_locations where warehouse = 'main' and kind = 'quarantine' order by created_at limit 1;

  -- A deterministic "home bin" per demo article, cycling through the 60 bins.
  -- (Plain arrays, not a temp table: service_role has no CREATETEMP privilege.)
  select array_agg(code order by code) into v_article_codes from public.kfc_articles where code like 'DEMO-%';
  select array_agg(id order by shelf, box) into v_bin_ids from public.kfc_locations
   where warehouse = 'main' and kind = 'shelf' and shelf ~ '^[ABC]-0[1-5]$';
  v_bin_n := array_length(v_bin_ids, 1);

  -- =========================================================================
  -- 5. Golden avg-cost scenario: DEMO-SHL-VW2B, hand-computed in the test.
  --    50 @ 650 ordered, invoiced at 680 (avg -> 680.0000); then 30 more
  --    received straight at 700 (avg -> (50*680 + 30*700)/80 = 687.5000).
  -- =========================================================================
  v_bin := v_bin_ids[1 + ((array_position(v_article_codes, 'DEMO-SHL-VW2B') - 1) % v_bin_n)];
  insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
  values ('Autosleutel Groothandel Nederland BV', v_sup_nl, 'ordered', now() - interval '150 days', now() - interval '150 days', 'kfc-demo-erp')
  returning id into v_po;
  insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values (v_po, 'DEMO-SHL-VW2B', 50, 650) returning id into v_line;
  perform public.kfc_receive_po_line(v_line, 50, v_bin, 'DEMO-RCV-GOLDEN-1');
  update public.kfc_stock_moves set created_at = now() - interval '148 days' where idempotency_key = 'DEMO-RCV-GOLDEN-1';
  v_invoice := public.kfc_save_purchase_invoice(null, v_sup_nl, 'DEMO-GOLDEN-1', (now() - interval '145 days')::date, null,
    round(50 * 680 * 1.21)::integer, round(50 * 680 * 0.21)::integer, 'Demo: prijsverschil zet avg cost op 680,00',
    jsonb_build_array(jsonb_build_object('po_line_id', v_line, 'quantity', 50, 'line_total_cents', 50 * 680)),
    null, 'EUR', 1, null, 'manual', 'value', null);
  perform public.kfc_confirm_purchase_invoice(v_invoice);
  perform public.kfc_post_supplier_entry(v_sup_nl, 'payment', round(50 * 680 * 1.21)::integer, 'DEMO-PAY-GOLDEN-1', null, null, null, null, 0, 'Demo: betaald', null, null);

  insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
  values ('Autosleutel Groothandel Nederland BV', v_sup_nl, 'ordered', now() - interval '90 days', now() - interval '90 days', 'kfc-demo-erp')
  returning id into v_po;
  insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values (v_po, 'DEMO-SHL-VW2B', 30, 700) returning id into v_line;
  perform public.kfc_receive_po_line(v_line, 30, v_bin, 'DEMO-RCV-GOLDEN-2');
  update public.kfc_stock_moves set created_at = now() - interval '88 days' where idempotency_key = 'DEMO-RCV-GOLDEN-2';
  v_invoice := public.kfc_save_purchase_invoice(null, v_sup_nl, 'DEMO-GOLDEN-2', (now() - interval '85 days')::date, null,
    round(30 * 700 * 1.21)::integer, round(30 * 700 * 0.21)::integer, 'Demo: zelfde prijs als de order, geen correctie',
    jsonb_build_array(jsonb_build_object('po_line_id', v_line, 'quantity', 30, 'line_total_cents', 30 * 700)),
    null, 'EUR', 1, null, 'manual', 'value', null);
  perform public.kfc_confirm_purchase_invoice(v_invoice);
  perform public.kfc_post_supplier_entry(v_sup_nl, 'payment', round(30 * 700 * 1.21)::integer, 'DEMO-PAY-GOLDEN-2', null, null, null, null, 0, 'Demo: betaald', null, null);

  -- =========================================================================
  -- 6. ~30 ordinary EUR invoices: PO -> full receipt -> confirmed invoice.
  --    Every 3rd one has a price bump on the invoice, so avg cost moves.
  --    The NL supplier's last one (i = 30) is deliberately left unpaid, for
  --    the "supplier ledger open amount" check.
  -- =========================================================================
  -- Tools stay out of the routine buying/selling pool: a shop buys a Lishi or a
  -- SmartPro once in a while, not by the dozen, and its price would otherwise
  -- dwarf every other invoice in this loop.
  select array_agg(code order by code) into v_pool from public.kfc_articles
   where code like 'DEMO-%' and category <> 'gereedschap' and code not in ('DEMO-SHL-VW2B', 'DEMO-BAT-CR1620', 'DEMO-BAT-CR2025');
  v_pool_n := array_length(v_pool, 1);

  for i in 1..30 loop
    v_supplier := case i % 3 when 0 then v_sup_nl when 1 then v_sup_de else v_sup_lock end;
    v_article := v_pool[1 + ((i * 7) % v_pool_n)];
    select purchase_price_cents into v_base_cost from public.kfc_articles where code = v_article;
    v_bin := v_bin_ids[1 + ((array_position(v_article_codes, v_article) - 1) % v_bin_n)];
    v_qty := 8 + (i * 5) % 40;
    v_days_ago := 182 - round(i * 170.0 / 30);

    insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
    values ((select name from public.kfc_suppliers where id = v_supplier), v_supplier, 'ordered',
            now() - ((v_days_ago + 4) || ' days')::interval, now() - ((v_days_ago + 4) || ' days')::interval, 'kfc-demo-erp')
    returning id into v_po;
    insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents)
    values (v_po, v_article, v_qty, v_base_cost) returning id into v_line;

    v_key := 'DEMO-RCV-ORD-' || i;
    perform public.kfc_receive_po_line(v_line, v_qty, v_bin, v_key);
    update public.kfc_stock_moves set created_at = now() - ((v_days_ago + 2) || ' days')::interval where idempotency_key = v_key;

    v_inv_cost := case when i % 3 = 0 then v_base_cost + 30 + (i % 5) * 5 else v_base_cost end;
    v_line_total := v_qty * v_inv_cost;
    v_vat := round(v_line_total * 0.21);
    v_ref := 'DEMO-ORD-' || lpad(i::text, 3, '0');
    v_invoice := public.kfc_save_purchase_invoice(null, v_supplier, v_ref, (now() - (v_days_ago || ' days')::interval)::date, null,
      v_line_total + v_vat, v_vat, null, jsonb_build_array(jsonb_build_object('po_line_id', v_line, 'quantity', v_qty, 'line_total_cents', v_line_total)),
      null, 'EUR', 1, null, 'manual', 'value', null);
    v_result := public.kfc_confirm_purchase_invoice(v_invoice);

    -- Pay every NL invoice straight away, except the very last one (i = 30):
    -- that invoice stays open on purpose.
    if v_supplier = v_sup_nl and i <> 30 then
      perform public.kfc_post_supplier_entry(v_sup_nl, 'payment', v_line_total + v_vat, 'DEMO-PAY-ORD-' || i,
        (now() - ((v_days_ago - 4) || ' days')::interval)::date, null, null, null, 0, 'Demo: betaald', null, null);
    end if;

    -- A couple of these also get a separate courier/customs cost invoice
    -- afterward (landed cost on an already-confirmed invoice, same pattern
    -- as the foreign invoices below but booked by a different supplier).
    if i in (6, 18) then
      v_key := 'DEMO-COURIER-' || i;
      v_invoice := public.kfc_save_purchase_invoice(null, v_sup_courier, v_key, (now() - ((v_days_ago - 2) || ' days')::interval)::date, null,
        round(1815 * 1.21)::integer, round(1815 * 0.21)::integer, 'Demo: extra verzendkosten achteraf gefactureerd',
        jsonb_build_array(jsonb_build_object('kind', 'charge', 'description', 'Verzendkosten FastTrack', 'line_total_cents', 1815)),
        null, 'EUR', 1, null, 'manual', 'value', array[v_invoice]);
      perform public.kfc_confirm_purchase_invoice(v_invoice);
    end if;
  end loop;

  -- =========================================================================
  -- 7. 8 foreign-currency invoices (4 USD from the Chinese supplier with
  --    freight + import duty as charge lines, 4 GBP from the UK eBay seller
  --    with freight only and no VAT). First one reuses the exact numbers of
  --    the project's own verified test (AURC01-style), so the EUR total is
  --    trivial to hand-check.
  -- =========================================================================
  for i in 1..8 loop
    v_days_ago := 160 - i * 15;
    if i <= 4 then
      -- CN, USD, freight + import duty.
      v_article := v_pool[1 + ((i * 11) % v_pool_n)];
      v_qty := 200;
      insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
      values ('Shenzhen AutoKey Parts Co., Ltd.', v_sup_cn, 'ordered', now() - ((v_days_ago + 5) || ' days')::interval, now() - ((v_days_ago + 5) || ' days')::interval, 'kfc-demo-erp')
      returning id into v_po;
      insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values (v_po, v_article, v_qty, 300) returning id into v_line;
      v_key := 'DEMO-RCV-FX-' || i;
      perform public.kfc_receive_po_line(v_line, v_qty, (v_bin_ids[1 + ((array_position(v_article_codes, v_article) - 1) % v_bin_n)]), v_key);
      update public.kfc_stock_moves set created_at = now() - ((v_days_ago + 3) || ' days')::interval where idempotency_key = v_key;
      v_ref := 'DEMO-FX-CN-' || lpad(i::text, 2, '0');
      v_invoice := public.kfc_save_purchase_invoice(null, v_sup_cn, v_ref, (now() - (v_days_ago || ' days')::interval)::date, null,
        62000 + 4000 + 1800, 0,
        'Demo: USD factuur met freight en invoerrechten (landed cost)',
        jsonb_build_array(
          jsonb_build_object('po_line_id', v_line, 'quantity', v_qty, 'line_total_cents', 62000),
          jsonb_build_object('kind', 'charge', 'description', 'Freight', 'line_total_cents', 4000),
          jsonb_build_object('kind', 'charge', 'description', 'Invoerrechten', 'line_total_cents', 1800)
        ),
        null, 'USD', 1.099, (now() - (v_days_ago || ' days')::interval)::date, 'manual', 'value', null);
      perform public.kfc_confirm_purchase_invoice(v_invoice);
    else
      -- UK eBay seller, GBP, freight only, no VAT.
      v_article := v_pool[1 + ((i * 13) % v_pool_n)];
      v_qty := 15 + i;
      insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
      values ('UK KeySupplies (eBay)', v_sup_uk, 'ordered', now() - ((v_days_ago + 5) || ' days')::interval, now() - ((v_days_ago + 5) || ' days')::interval, 'kfc-demo-erp')
      returning id into v_po;
      insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values (v_po, v_article, v_qty, 400) returning id into v_line;
      v_key := 'DEMO-RCV-FX-' || i;
      perform public.kfc_receive_po_line(v_line, v_qty, (v_bin_ids[1 + ((array_position(v_article_codes, v_article) - 1) % v_bin_n)]), v_key);
      update public.kfc_stock_moves set created_at = now() - ((v_days_ago + 3) || ' days')::interval where idempotency_key = v_key;
      v_ref := 'DEMO-FX-UK-' || lpad(i::text, 2, '0');
      v_line_total := v_qty * 420;
      v_invoice := public.kfc_save_purchase_invoice(null, v_sup_uk, v_ref, (now() - (v_days_ago || ' days')::interval)::date, null,
        v_line_total + 350, 0, 'Demo: GBP factuur, particuliere eBay-verkoper, geen btw',
        jsonb_build_array(
          jsonb_build_object('po_line_id', v_line, 'quantity', v_qty, 'line_total_cents', v_line_total),
          jsonb_build_object('kind', 'charge', 'description', 'Royal Mail shipping', 'line_total_cents', 350)
        ),
        null, 'GBP', 0.86, (now() - (v_days_ago || ' days')::interval)::date, 'manual', 'value', null);
      perform public.kfc_confirm_purchase_invoice(v_invoice);
    end if;
  end loop;

  -- =========================================================================
  -- 8. 5 invoice-first lines (no order yet): the invoice's own order is made
  --    'ordered' the moment the draft is saved (src/lib/kfcInventory.ts
  --    orderForPurchaseInvoice, replayed here statement for statement).
  --    3 of the 5 get received; 2 stay unreceived.
  -- =========================================================================
  for i in 1..5 loop
    -- Never the NL wholesaler here: its open balance is the dedicated,
    -- hand-checked scenario above (every NL invoice paid except DEMO-ORD-030).
    v_supplier := case i % 2 when 0 then v_sup_de else v_sup_lock end;
    v_article := v_pool[1 + ((i * 17) % v_pool_n)];
    select purchase_price_cents into v_base_cost from public.kfc_articles where code = v_article;
    v_qty := 6 + i * 2;
    v_days_ago := 55 - i * 8;
    v_ref := 'DEMO-INVFIRST-' || i;

    insert into public.kfc_purchase_orders (supplier, supplier_id, status, ordered_at, created_at, note, invoice_ref)
    values ((select name from public.kfc_suppliers where id = v_supplier), v_supplier, 'ordered',
            now() - (v_days_ago || ' days')::interval, now() - (v_days_ago || ' days')::interval, 'Van inkoopfactuur ' || v_ref, v_ref)
    returning id into v_po;
    insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents)
    values (v_po, v_article, v_qty, v_base_cost) returning id into v_line;

    v_line_total := v_qty * v_base_cost;
    v_vat := round(v_line_total * 0.21);
    v_invoice := public.kfc_save_purchase_invoice(null, v_supplier, v_ref, (now() - (v_days_ago || ' days')::interval)::date, null,
      v_line_total + v_vat, v_vat, 'Demo: factuur zonder voorafgaande order (regel komt uit de factuur)',
      jsonb_build_array(jsonb_build_object('po_line_id', v_line, 'quantity', v_qty, 'line_total_cents', v_line_total)),
      null, 'EUR', 1, null, 'manual', 'value', null);
    perform public.kfc_confirm_purchase_invoice(v_invoice);

    if i <= 3 then
      v_key := 'DEMO-RCV-INVFIRST-' || i;
      v_bin := v_bin_ids[1 + ((array_position(v_article_codes, v_article) - 1) % v_bin_n)];
      perform public.kfc_receive_po_line(v_line, v_qty, v_bin, v_key);
      update public.kfc_stock_moves set created_at = now() - ((v_days_ago - 1) || ' days')::interval where idempotency_key = v_key;
    end if;
  end loop;

  -- =========================================================================
  -- 9. 4 drafts, never confirmed.
  -- =========================================================================
  for i in 1..4 loop
    v_supplier := case i % 2 when 0 then v_sup_de else v_sup_nl end;
    v_article := v_pool[1 + ((i * 19) % v_pool_n)];
    select purchase_price_cents into v_base_cost from public.kfc_articles where code = v_article;
    v_qty := 4 + i;
    v_line_total := v_qty * v_base_cost;
    v_vat := round(v_line_total * 0.21);
    perform public.kfc_save_purchase_invoice(null, v_supplier, 'DEMO-DRAFT-' || i, (now() - ((20 - i * 4) || ' days')::interval)::date, null,
      v_line_total + v_vat, v_vat, 'Demo: nog niet gecontroleerd / wacht op goedkeuring',
      jsonb_build_array(jsonb_build_object('article_code', v_article, 'quantity', v_qty, 'line_total_cents', v_line_total)),
      null, 'EUR', 1, null, 'manual', 'value', null);
  end loop;

  -- =========================================================================
  -- 10. 3 confirmed-then-cancelled invoices (wrong price / duplicate etc.)
  -- =========================================================================
  for i in 1..3 loop
    v_supplier := case i % 3 when 0 then v_sup_nl when 1 then v_sup_de else v_sup_lock end;
    v_article := v_pool[1 + ((i * 23) % v_pool_n)];
    select purchase_price_cents into v_base_cost from public.kfc_articles where code = v_article;
    v_bin := v_bin_ids[1 + ((array_position(v_article_codes, v_article) - 1) % v_bin_n)];
    v_qty := 10 + i * 3;
    v_days_ago := 95 - i * 20;

    insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
    values ((select name from public.kfc_suppliers where id = v_supplier), v_supplier, 'ordered',
            now() - ((v_days_ago + 3) || ' days')::interval, now() - ((v_days_ago + 3) || ' days')::interval, 'kfc-demo-erp')
    returning id into v_po;
    insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values (v_po, v_article, v_qty, v_base_cost) returning id into v_line;
    v_key := 'DEMO-RCV-CANCEL-' || i;
    perform public.kfc_receive_po_line(v_line, v_qty, v_bin, v_key);
    update public.kfc_stock_moves set created_at = now() - ((v_days_ago + 1) || ' days')::interval where idempotency_key = v_key;

    v_line_total := v_qty * (v_base_cost + 40);
    v_vat := round(v_line_total * 0.21);
    v_invoice := public.kfc_save_purchase_invoice(null, v_supplier, 'DEMO-CANCEL-' || i, (now() - (v_days_ago || ' days')::interval)::date, null,
      v_line_total + v_vat, v_vat, null, jsonb_build_array(jsonb_build_object('po_line_id', v_line, 'quantity', v_qty, 'line_total_cents', v_line_total)),
      null, 'EUR', 1, null, 'manual', 'value', null);
    perform public.kfc_confirm_purchase_invoice(v_invoice);
    perform public.kfc_cancel_purchase_invoice(v_invoice, null, 'Demo: verkeerde prijs op de factuur, opnieuw aanvragen');
  end loop;

  -- =========================================================================
  -- 11. Blind receiving: 2 surplus deviations (1 accepted, 1 still open),
  --     2 shortages (1 closed short, 1 still open), and one duplicate
  --     receipt attempt that books once.
  -- =========================================================================
  v_article := 'DEMO-TRP-PCF7935';
  v_bin := v_bin_ids[1 + ((array_position(v_article_codes, v_article) - 1) % v_bin_n)];
  insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
  values ('Autosleutel Groothandel Nederland BV', v_sup_nl, 'ordered', now() - interval '12 days', now() - interval '12 days', 'kfc-demo-erp')
  returning id into v_po;
  insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values (v_po, v_article, 10, 400) returning id into v_line;
  perform public.kfc_receive_blind(v_line, 14, v_bin, 'DEMO-BLIND-SURPLUS-ACCEPT', null, null, null, false);
  select id into v_dev_id from public.kfc_receipt_deviations where idempotency_key = 'DEMO-BLIND-SURPLUS-ACCEPT:afwijking';
  perform public.kfc_resolve_receipt_deviation(v_dev_id, 'accept', null, 'Demo: leverancier stuurt het teveel niet terug');

  v_article := 'DEMO-TRP-PCF7936';
  v_bin := v_bin_ids[1 + ((array_position(v_article_codes, v_article) - 1) % v_bin_n)];
  insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
  values ('Autosleutel Groothandel Nederland BV', v_sup_nl, 'ordered', now() - interval '3 days', now() - interval '3 days', 'kfc-demo-erp')
  returning id into v_po;
  insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values (v_po, v_article, 8, 420) returning id into v_line;
  perform public.kfc_receive_blind(v_line, 11, v_bin, 'DEMO-BLIND-SURPLUS-OPEN', null, null, null, false);
  -- left open on purpose, not resolved.

  v_article := 'DEMO-BLD-HU83';
  v_bin := v_bin_ids[1 + ((array_position(v_article_codes, v_article) - 1) % v_bin_n)];
  insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
  values ('Slotenmaker Benelux Onderdelen', v_sup_lock, 'ordered', now() - interval '20 days', now() - interval '20 days', 'kfc-demo-erp')
  returning id into v_po;
  insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values (v_po, v_article, 20, 110) returning id into v_line;
  perform public.kfc_receive_blind(v_line, 14, v_bin, 'DEMO-BLIND-SHORT-CLOSE', null, null, null, true);
  select id into v_dev_id from public.kfc_receipt_deviations where idempotency_key = 'DEMO-BLIND-SHORT-CLOSE:afwijking';
  perform public.kfc_resolve_receipt_deviation(v_dev_id, 'close_short', null, 'Demo: rest komt niet meer, leverancier bevestigt');

  v_article := 'DEMO-BLD-FO21';
  v_bin := v_bin_ids[1 + ((array_position(v_article_codes, v_article) - 1) % v_bin_n)];
  insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
  values ('Slotenmaker Benelux Onderdelen', v_sup_lock, 'ordered', now() - interval '2 days', now() - interval '2 days', 'kfc-demo-erp')
  returning id into v_po;
  insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values (v_po, v_article, 15, 102) returning id into v_line;
  perform public.kfc_receive_blind(v_line, 9, v_bin, 'DEMO-BLIND-SHORT-OPEN', null, null, null, true);
  -- left open on purpose, not resolved.

  v_article := 'DEMO-BLD-SIP22';
  v_bin := v_bin_ids[1 + ((array_position(v_article_codes, v_article) - 1) % v_bin_n)];
  insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
  values ('Slotenmaker Benelux Onderdelen', v_sup_lock, 'ordered', now() - interval '6 days', now() - interval '6 days', 'kfc-demo-erp')
  returning id into v_po;
  insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values (v_po, v_article, 5, 100) returning id into v_line;
  -- The same scan key sent twice (bad connection, retry): books once.
  perform public.kfc_receive_blind(v_line, 5, v_bin, 'DEMO-BLIND-DUP', null, null, null, false);
  perform public.kfc_receive_blind(v_line, 5, v_bin, 'DEMO-BLIND-DUP', null, null, null, false);

  -- =========================================================================
  -- 12. Two articles outside the normal purchasing flow:
  --     - DEMO-BAT-CR2025: opening count only, no purchase history at all.
  --     - DEMO-BAT-CR1620: no stock at all (used for the negative-stock
  --       webshop order in step 15).
  -- =========================================================================
  v_bin := v_bin_ids[1 + ((array_position(v_article_codes, 'DEMO-BAT-CR2025') - 1) % v_bin_n)];
  perform public.kfc_count_bin('DEMO-BAT-CR2025', v_bin, 40, 10, 'DEMO-COUNT-OPENING');

  -- =========================================================================
  -- 13. Minimum stock on a handful of fast-moving articles (blades, batteries).
  -- =========================================================================
  update public.kfc_stock_levels set minimum = 10
  where article_code = any (array['DEMO-BLD-HU66', 'DEMO-BLD-HU100', 'DEMO-BLD-VA2', 'DEMO-BLD-TOY43',
                                   'DEMO-BAT-CR2032', 'DEMO-BAT-CR1632', 'DEMO-BAT-CR2016']);

  -- A guaranteed, never-counted receipt: the showcase row for the pending-
  -- counts screen (step 17 below closes a handful of others, not this one).
  v_bin := v_bin_ids[1 + ((array_position(v_article_codes, 'DEMO-BLD-NE72') - 1) % v_bin_n)];
  insert into public.kfc_purchase_orders (supplier, supplier_id, status, created_at, ordered_at, note)
  values ('Slotenmaker Benelux Onderdelen', v_sup_lock, 'ordered', now() - interval '1 days', now() - interval '1 days', 'kfc-demo-erp')
  returning id into v_po;
  insert into public.kfc_purchase_order_lines (po_id, article_code, quantity, unit_cost_cents) values (v_po, 'DEMO-BLD-NE72', 25, 100) returning id into v_line;
  perform public.kfc_receive_po_line(v_line, 25, v_bin, 'DEMO-RCV-NEVERCOUNTED');

  -- =========================================================================
  -- 14. Sales invoices (25): paid, open, overdue 10/35/70 days, one credit
  --     invoice. Customer #2 (SleutelSnel Rotterdam) carries exactly the two
  --     invoices the aging-bucket test checks.
  -- =========================================================================
  for i in 1..25 loop
    if i = 11 then
      v_customer := v_cust[2]; v_amount := 250.00; v_issue := current_date - 10; v_due := current_date + 20; -- not due
    elsif i = 19 then
      v_customer := v_cust[2]; v_amount := 180.00; v_issue := current_date - 65; v_due := current_date - 35; -- overdue 35 days
    else
      v_customer := v_cust[1 + ((i * 3) % 8)];
      if v_customer = v_cust[2] then v_customer := v_cust[1]; end if; -- keep customer #2 exclusive to the two rows above
      v_amount := round((95 + (i * 37) % 420)::numeric, 2);
      if i <= 9 then v_issue := current_date - (5 + i); v_due := v_issue + 30; -- will be paid below
      elsif i <= 15 then v_issue := current_date - (2 + i); v_due := current_date + 10 + i; -- open, not due
      elsif i <= 18 then v_issue := current_date - 40; v_due := current_date - 10; -- overdue 10 days
      elsif i <= 21 then v_issue := current_date - 65; v_due := current_date - 35; -- overdue 35 days
      elsif i <= 23 then v_issue := current_date - 100; v_due := current_date - 70; -- overdue 70 days
      else v_issue := current_date - 14; v_due := current_date + 16; -- the one that gets credited (i = 24)
      end if;
    end if;

    insert into public.sales_invoices (issue_date, due_date, biller_name, biller_street, biller_postcode, biller_city, biller_email,
      client_name, customer_id, subtotal, vat_total, total, status, notes)
    values (v_issue, v_due, 'KeyForCars', 'Voorbeeldstraat 1', '3000AA', 'Rotterdam', 'facturatie@demo.keyforcars.invalid',
      (select company from public.kfc_customers where id = v_customer), v_customer,
      round(v_amount / 1.21, 2), round(v_amount - v_amount / 1.21, 2), v_amount, 'verzonden', 'kfc-demo-erp')
    returning id into v_sales_invoice;
    insert into public.sales_invoice_lines (invoice_id, line_no, description, quantity, unit_price, vat_rate)
    values (v_sales_invoice, 1, 'Sleutelwerk en onderdelen (demo)', 1, round(v_amount / 1.21, 2), 21);

    if i <= 9 then
      perform public.kfc_post_entry(v_customer, 'payment', round(v_amount * 100)::integer, 'DEMO-SALEPAY-' || i, v_issue + 1, 'Demo: betaald', null, null, v_sales_invoice);
    end if;
    if i = 24 then
      v_credit := v_sales_invoice; -- the invoice that invoice 25 will credit
    end if;
  end loop;

  -- Credit note for invoice #24 (same customer, lines negated, its own number).
  select customer_id, total from public.sales_invoices where id = v_credit into v_customer, v_amount;
  insert into public.sales_invoices (issue_date, biller_name, client_name, customer_id, subtotal, vat_total, total, status, credit_of_invoice_id, notes)
  values (current_date, 'KeyForCars', (select company from public.kfc_customers where id = v_customer), v_customer,
          -round(v_amount / 1.21, 2), -round(v_amount - v_amount / 1.21, 2), -v_amount, 'verzonden', v_credit, 'kfc-demo-erp: creditfactuur')
  returning id into v_sales_invoice;
  insert into public.sales_invoice_lines (invoice_id, line_no, description, quantity, unit_price, vat_rate)
  values (v_sales_invoice, 1, 'Retour: sleutelwerk en onderdelen (demo)', 1, -round(v_amount / 1.21, 2), 21);

  -- =========================================================================
  -- Not every pool article necessarily got bought by one of the loops above
  -- (the modulo picks do not cover all 37 slots); the POS till and the
  -- webshop only sell from ones that demonstrably have stock to pick.
  select array_agg(article_code order by article_code) into v_stocked
    from public.kfc_stock_position where article_code = any (v_pool) and available > 5;
  v_stocked_n := array_length(v_stocked, 1);

  -- 15. POS till: one session today, 14 sales and one partial return.
  -- =========================================================================
  select id into v_session from public.kfc_pos_sessions where register = 'winkel-demo' and closed_at is null;
  if v_session is null then
    select id into v_session from public.kfc_pos_open('winkel-demo', 15000, null);
  end if;
  v_sale_invoice := null;
  for i in 1..14 loop
    v_article := v_stocked[1 + ((i * 29) % v_stocked_n)];
    v_qty := 1 + (i % 3);
    select sale_price_cents into v_inv_cost from public.kfc_articles where code = v_article;
    v_sale_invoice := public.kfc_pos_sale(v_session, 'DEMO-POS-' || i, jsonb_build_array(jsonb_build_object(
        'article', v_article, 'quantity', v_qty, 'unit_price_cents', coalesce(v_inv_cost, 1000), 'discount_cents', 0, 'vat_rate', 21)),
      jsonb_build_array(jsonb_build_object('method', case when i % 3 = 0 then 'pin' else 'cash' end, 'tendered_cents', v_qty * coalesce(v_inv_cost, 1000))),
      case when i = 5 then v_cust[3] else null end, 'Kassaklant', jsonb_build_object('name', 'KeyForCars winkel'), null);
    if i = 7 then v_credit_invoice := v_sale_invoice; end if;
  end loop;
  -- A partial return on the 7th sale.
  select id into v_oline from public.sales_invoice_lines where invoice_id = v_credit_invoice order by line_no limit 1;
  v_bin := v_bin_ids[1 + ((array_position(v_article_codes, v_stocked[1 + ((7 * 29) % v_stocked_n)]) - 1) % v_bin_n)];
  perform public.kfc_pos_return(v_session, 'DEMO-POS-RETURN-1', v_credit_invoice,
    jsonb_build_array(jsonb_build_object('line_id', v_oline, 'quantity', 1)), 'cash', v_bin, 'Demo: klant twijfelde', null);
  perform public.kfc_pos_close(v_session, 15000, 0, 'Demo kassasessie', null);

  -- =========================================================================
  -- 16. Webshop orders (30) across keyforcars.nl and klapsleutels.nl: open,
  --     picked, shipped, external, cancelled, two with an unmapped SKU, and
  --     one shipped straight into negative stock (sold, never purchased).
  -- =========================================================================
  for i in 1..30 loop
    v_days_ago := 46 - round(i * 1.5);
    if v_days_ago < 0 then v_days_ago := 0; end if;
    v_article := v_stocked[1 + ((i * 31) % v_stocked_n)];
    select sale_price_cents into v_inv_cost from public.kfc_articles where code = v_article;
    v_qty := 1 + (i % 3);
    v_total := v_qty * coalesce(v_inv_cost, 1500) + 495;

    insert into public.kfc_shop_orders (shop, woo_order_id, number, status, created_at, modified_at, paid_at, currency, country,
      total_incl_cents, total_excl_cents, shipping_incl_cents, tax_cents, fulfilment, raw)
    values (case when i % 5 = 0 then 'klapsleutels.nl' else 'keyforcars.nl' end,
            850000000 + i, 'DEMO-' || lpad(i::text, 4, '0'), 'processing',
            now() - (v_days_ago || ' days')::interval, now() - (v_days_ago || ' days')::interval, now() - (v_days_ago || ' days')::interval,
            'EUR', case when i % 9 = 0 then 'BE' else 'NL' end,
            v_total, round(v_total / 1.21)::integer, 495, v_total - round(v_total / 1.21)::integer, 'open',
            jsonb_build_object('source', 'erp-demo'))
    returning id into v_order;
    insert into public.kfc_shop_order_lines (order_id, woo_line_id, sku, article_code, name, quantity, unit_incl_cents, total_excl_cents)
    values (v_order, 1, (select sku from public.kfc_articles where code = v_article), v_article,
            (select name from public.kfc_articles where code = v_article), v_qty, v_inv_cost, round(v_qty * v_inv_cost / 1.21)::integer)
    returning id into v_oline;

    if i in (15, 22) then
      -- An extra line for a SKU WooCommerce sells that has no article mapping yet.
      insert into public.kfc_shop_order_lines (order_id, woo_line_id, sku, article_code, name, quantity, unit_incl_cents, total_excl_cents)
      values (v_order, 2, 'WOO-UNKNOWN-SKU-0' || i, null, 'Onbekend artikel (niet gekoppeld)', 1, 995, 822);
      continue; -- leave this order in its natural 'open' state: it cannot ship until mapped.
    end if;

    if i = 30 then
      -- Demo of a historical data glitch: sold before ever being received.
      -- The front door (kfc_ship_order) refuses this on purpose (KFC_NOT_PICKED
      -- / KFC_CENTRAL_STOCK_REQUIRED), so this books the sale move directly,
      -- the way kfc_ship_order itself would, to show the negative-stock case
      -- on the stock screen.
      v_bin := v_bin_ids[1 + ((array_position(v_article_codes, 'DEMO-BAT-CR1620') - 1) % v_bin_n)];
      update public.kfc_shop_order_lines set article_code = 'DEMO-BAT-CR1620', sku = 'BAT-CR1620', name = 'Batterij CR1620 (3V, per stuk)',
        unit_incl_cents = 150, total_excl_cents = round(3 / 1.21)::integer, quantity = 3 where id = v_oline;
      perform public.kfc_book_move('DEMO-BAT-CR1620', v_bin, -3, 'sale', 'DEMO-NEGSTOCK-SALE', null,
        'Demo: verkocht voordat het ooit is ontvangen', null, null, v_oline);
      update public.kfc_shop_order_lines set reserved = 0, picked = 3, state = 'shipped' where id = v_oline;
      update public.kfc_shop_orders set fulfilment = 'shipped', shipped_at = now() - (v_days_ago || ' days')::interval where id = v_order;
      continue;
    end if;

    case i % 5
      when 0 then
        -- stays 'open'
      when 1 then
        perform public.kfc_pick_line(v_oline, true);
      when 2 then
        perform public.kfc_pick_line(v_oline, true);
        perform public.kfc_ship_order(v_order, 'DEMO-SHIP-' || i, null);
      when 3 then
        update public.kfc_shop_orders set fulfilment = 'external', shop_completed_at = now() - (v_days_ago || ' days')::interval where id = v_order;
      else
        update public.kfc_shop_orders set status = 'cancelled', fulfilment = 'cancelled' where id = v_order;
    end case;
  end loop;

  -- =========================================================================
  -- 17. Pending counts (0159): close a handful of the "just received" bins,
  --     leave the rest (including DEMO-BLD-NE72's bin) open.
  -- =========================================================================
  for v_article in select unnest(array['DEMO-SHL-FORD3B', 'DEMO-TRP-ID48', 'DEMO-BAT-CR2032', 'DEMO-TL-PINSET', 'DEMO-BLD-VA2'])
  loop
    select p.location_id into v_bin from public.kfc_pending_counts p where p.article_code = v_article and p.done_at is null limit 1;
    if v_bin is not null then
      perform public.kfc_count_bin(v_article, v_bin, (select quantity from public.kfc_stock_levels where article_code = v_article and location_id = v_bin), 0, 'DEMO-COUNT-CLOSE-' || v_article);
    end if;
  end loop;

  raise notice 'kfc-demo-erp: seed applied (suppliers=6, customers=8, articles=40, locations<=60, purchase invoices, sales invoices=26, pos sales=14+1 return, webshop orders=30)';
end $$;
