# KeyForCars demo/presentatiedata

`supabase/seed-kfc-erp-demo.sql` zet een volledig, aaneensluitend ERP-scenario in een
**demo/test Supabase-project**: inkoop (orders, ontvangst, facturen, landed cost,
blind-receiving-afwijkingen), verkoop (facturen + 1 creditfactuur), kassa en
webshoporders. Alles loopt door de echte RPC's (`kfc_receive_po_line`,
`kfc_save_purchase_invoice` / `kfc_confirm_purchase_invoice`, `kfc_receive_blind`,
`kfc_pos_sale`, `kfc_ship_order`, …), dus gemiddelde kostprijs, grootboeken,
afwijkingen en telverzoeken ontstaan precies zoals in productie.

Bewezen offline (geen netwerk, geen echte database) door
`tests/pglite/demo-scenario.test.mjs` — `node --test tests/pglite/demo-scenario.test.mjs`.
De cijfers hieronder komen 1-op-1 uit die test.

> **Dit script mag nooit draaien op het echte KeyForCars-project
> (Supabase-ref `lzdwxkhlscsitstxdgar`, 4.760 echte artikelen). Alleen op een
> apart demo/test Supabase-project.**

## Wat erin zit

| Onderdeel | Aantal | Bijzonderheden |
|---|---|---|
| Leveranciers | 6 | NL-groothandel (EUR, 30 dgn), Duitse groothandel (EUR), eBay-verkoper UK (GBP, geen btw), Chinese leverancier (USD, freight+invoerrechten), lokale slotenmaker, pakketdienst (alleen vrachtfacturen) |
| Klanten (B2B) | 8 | `kfc_customers`, wisselende betaaltermijnen (14/30/60 dgn) |
| Artikelen | 40 | sleutelbehuizingen, transponders, sleutelbladen, batterijen, gereedschap; 5 zonder EAN; 2 SKU-paren die sterk op elkaar lijken (geen echte duplicaten — 0157 staat dat niet toe) |
| Magazijnlocaties | 60 | bakken A-01-1 … C-05-4 |
| Inkoopfacturen | 54 | 47 bevestigd, 4 concept, 3 geannuleerd (zie verdeling onder) |
| Blind-receiving-afwijkingen | 4 | 2 overschot (1 geaccepteerd, 1 nog open), 2 tekort (1 "rest komt niet", 1 nog open) |
| Telverzoeken (0159) | ≥ 1 open | een bak die ontvangen is en nooit geteld |
| Verkoopfacturen | 26 | 25 + 1 creditfactuur; betaald, open, 10/35/70 dagen te laat |
| Kassaverkopen | 15 | 14 verkopen + 1 deelretour, in één kassasessie |
| Webshoporders | 30 | 6 per status: open · picked · shipped · external · cancelled; 2 met een niet-gekoppelde SKU; 1 die een artikel negatief verkoopt (verkocht vóór het ooit ontvangen is) |

## Exacte cijfers per scherm (uit de test)

- **Inkoopfacturen**: 54 totaal — 30 gewoon (order → ontvangst → factuur, 1 op de 3
  met een prijsverschil), 8 buitenlandse valuta (4× USD met freight + invoerrechten,
  4× GBP zonder btw), 5 "factuur eerst" (3 ontvangen, 2 nog niet), 4 concepten,
  3 geannuleerd, plus 2 vrachtfacturen van de pakketdienst achteraf (landed cost op
  een al bevestigde factuur) en de 2 facturen van het gemiddelde-kostprijs-scenario.
- **Gemiddelde kostprijs** (`DEMO-SHL-VW2B`, artikelscherm): 50 stuks besteld à
  €6,50, factuur op €6,80 → gemiddelde €6,80; daarna 30 stuks erbij à €7,00 →
  gemiddelde **€6,875** ((50×680 + 30×700) / 80). Laatste inkoopprijs: €7,00.
- **Buitenlandse factuur** (`DEMO-FX-CN-01`, $678,00 incl. freight + invoerrechten,
  koers 1,099): EUR-totaal €616,93 — exact gelijk aan de som van de regels plus
  btw (0150 staat 5 cent afrondingsverschil toe).
- **Crediteuren** (leveranciersscherm, NL-groothandel): open saldo = precies de
  ene factuur die bewust onbetaald is gelaten (`DEMO-ORD-030`); alle andere
  facturen van deze leverancier zijn betaald.
- **Debiteuren-ouderdom** (klantscherm, "SleutelSnel Rotterdam"): open €430,00
  — €250,00 nog niet vervallen, €180,00 35 dagen te laat (bucket 31-60 dagen).
- **Voorraadscherm**: `DEMO-BAT-CR1620` staat op **-3** (physical én available):
  verkocht via de webshop voordat er ooit iets van is ontvangen.
- **Datakwaliteit / niet-gekoppelde regels**: 2 webshopregels met een SKU die
  geen artikel heeft (`article_code` is `null`), op 2 verschillende orders.
- **Telverzoeken**: `DEMO-BLD-NE72` is het voorbeeld dat altijd open blijft
  staan; een paar andere bakken zijn bewust al wel geteld (afgehandeld).

## Veilig toepassen op een demo/test-project

1. Zorg dat de connectie naar het **demo/test Supabase-project** gaat — nooit
   naar `lzdwxkhlscsitstxdgar`. Controleer dit **voordat** je iets uitvoert.
2. In dezelfde sessie, vlak vóór het script:
   ```sql
   select set_config('kfc.demo', 'yes', false);
   ```
3. Voer `supabase/seed-kfc-erp-demo.sql` uit (psql, de Supabase SQL-editor, of
   als onderdeel van het deploy-script voor een demo-omgeving).

Zonder stap 2, of op een database met al 500+ artikelen of 50+ shoporders,
weigert het script met `KFC_DEMO_GUARD`. Het script is één `do $$ … $$`-blok:
alles-of-niets, en opnieuw draaien verandert niets (het herkent zichzelf aan
leverancier "Autosleutel Groothandel Nederland BV" en slaat dan alles over).

## Weer verwijderen

Het makkelijkst en veiligst op een **demo**-project: het project resetten en de
migraties opnieuw toepassen — er staat toch geen echte data op. Moet de rest
van het demo-project blijven staan, gebruik dan dit (in dependency-volgorde;
net als `supabase/kfc_remove_sample_data.sql`, maar voor déze dataset — test
dit eerst op een kopie):

```sql
begin;
delete from public.kfc_pos_return_lines where return_id in (select id from public.kfc_pos_returns where idempotency_key like 'DEMO-%');
delete from public.kfc_pos_returns where idempotency_key like 'DEMO-%';
delete from public.kfc_pos_payments where idempotency_key like 'DEMO-%';
delete from public.kfc_pos_sessions where register = 'winkel-demo';
delete from public.sales_invoice_lines where invoice_id in (select id from public.sales_invoices where notes like 'kfc-demo-erp%' or pos_key like '%DEMO-POS%');
delete from public.sales_invoices where notes like 'kfc-demo-erp%' or pos_key like '%DEMO-POS%';
delete from public.kfc_shop_order_lines where order_id in (select id from public.kfc_shop_orders where number like 'DEMO-%');
delete from public.kfc_shop_orders where number like 'DEMO-%';
delete from public.kfc_receipt_deviations where idempotency_key like 'DEMO-%';
delete from public.kfc_pending_counts where article_code like 'DEMO-%';
delete from public.kfc_purchase_invoices where invoice_ref like 'DEMO-%'; -- cascades to its lines/receipts/allocations
delete from public.kfc_supplier_ledger where note like 'Demo:%' or invoice_ref like 'DEMO-%';
delete from public.kfc_purchase_order_lines where article_code like 'DEMO-%';
delete from public.kfc_purchase_orders where note like 'kfc-demo-erp%' or note like 'Van inkoopfactuur DEMO-%';
delete from public.kfc_stock_moves where idempotency_key like 'DEMO-%';
delete from public.kfc_stock_levels where article_code like 'DEMO-%';
delete from public.kfc_supplier_articles where article_code like 'DEMO-%';
delete from public.kfc_customers where note = 'kfc-demo-erp';
delete from public.kfc_suppliers where note like 'kfc-demo-erp%';
delete from public.kfc_articles where code like 'DEMO-%';
delete from public.kfc_locations where warehouse = 'main' and kind = 'shelf' and shelf ~ '^[ABC]-0[1-5]$'
  and not exists (select 1 from public.kfc_stock_levels l where l.location_id = kfc_locations.id);
commit;
```

Nooit uitvoeren — ook niet dit verwijderblok — op `lzdwxkhlscsitstxdgar`.
