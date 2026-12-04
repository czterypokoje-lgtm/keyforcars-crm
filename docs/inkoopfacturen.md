# Inkoopfacturen met regels (migraties 0149 en 0150)

Scherm: **Geld → Inkoopfacturen** (`/admin/inkoop/facturen`). Alleen kantoor en eigenaar.

## Waarom

De kostprijs van een artikel kwam van de **inkooporder** op het moment van ontvangst. De factuur van de leverancier werd alleen als totaal bij de crediteur geboekt. Stond er op de factuur een andere prijs dan op de order, dan bleven de gemiddelde kostprijs, de voorraadwaarde en de marge fout.

Nu boek je de factuur regel voor regel naast de order. De factuur bepaalt de kostprijs.

## Een factuur boeken

1. Inkoop → bij de order **Inkoopfactuur boeken** (of Geld → Inkoopfacturen → leverancier kiezen). Bovenaan het scherm staat ook de lijst **Ontvangen, nog niet gefactureerd**.
2. Vul factuurnummer en factuurdatum in.
3. Vul per inkoopregel in wat **op de factuur** staat: het aantal en het regelbedrag excl. btw. Koop je 200 stuks voor € 564,15, dan vul je 200 en 564,15 in; de prijs per stuk (€ 2,8208) rekent het systeem zelf uit. Laat het aantal leeg bij regels die niet op deze factuur staan.
4. Verzendkosten, invoerrechten of toeslagen op de factuur: **+ Kosten** (een korting als min-bedrag). Een artikel zonder inkooporder: **+ Artikel zonder order**.
5. Vul de btw en het factuurtotaal incl. btw in zoals ze op de factuur staan. Regels + btw moet gelijk zijn aan het totaal (5 cent afronding mag), anders kun je niet boeken.
6. **Boeken**. Met **Concept opslaan** bewaar je de factuur om later af te maken.

Het scherm laat per regel besteld / ontvangen / al gefactureerd zien, en een rood label als de factuurprijs afwijkt van de orderprijs.

## Wat boeken doet

- **Crediteur.** De factuur komt bij de leverancier in het ekstre, met vervaldatum. Was dit factuurnummer al als totaal geboekt met hetzelfde bedrag, dan wordt die boeking gekoppeld en niet dubbel geboekt. Een ander bedrag wordt geweigerd.
- **Kostprijs.** De gefactureerde stuks worden gekoppeld aan de ontvangsten van die inkoopregel, oudste eerst. Het verschil tussen factuurprijs en de prijs waarvoor ontvangen is, gaat in de **gemiddelde kostprijs**, voor de stuks die nog op voorraad liggen.
- **Al verkocht.** Het deel van het verschil dat hoort bij stuks die al weg zijn, verandert de kostprijs van die oude verkopen niet (afgesloten periodes blijven dicht). Het staat op de geboekte factuur in de kolom *Al verkocht*.
- **Nog te ontvangen.** De inkoopregel krijgt de factuurprijs, zodat stuks die later binnenkomen meteen goed geboekt worden. De oorspronkelijke orderprijs blijft op de factuur zichtbaar.
- **Zonder prijs ontvangen.** Een artikel dat nog geen gemiddelde kostprijs had, krijgt de factuurprijs.
- **Laatste inkoopprijs** van het artikel wordt de factuurprijs.
- In het voorraadgrootboek staat een regel **Herwaardering** (aantal 0) met de nieuwe gemiddelde kostprijs.

Vooruitbetaald (factuur vóór de goederen): mag. Er valt dan nog niets te corrigeren; de goederen komen binnen tegen de factuurprijs. Meer factureren dan besteld én ontvangen is: geweigerd.

## Vreemde valuta

Kies bij **Valuta** de munt van de factuur (USD, CNY, GBP, …). Vul alle bedragen in **zoals ze op de factuur staan**. Dan:

- **Koers**: het aantal eenheden per 1 euro (ECB-notatie: USD 1,099 betekent € 1 = $ 1,099). **Koers ophalen** haalt de ECB-koers van de factuurdatum op; in het weekend of op een feestdag die van de laatste werkdag ervoor. Heeft de ECB geen koers, of rekent de bank anders, typ dan zelf de koers in.
- Naast elk bedrag staat het bedrag in euro. Geboekt wordt in euro: elk bedrag ÷ koers, afgerond op de cent. Bij de crediteur staat de factuur in euro.
- De controle "regels + btw = totaal" gaat over de bedragen op de factuur zelf, in de vreemde munt.
- Een ander koersverschil bij het betalen boek je voorlopig met de hand.

## Kosten verdelen

Verzendkosten, invoerrechten en andere kosten horen bij de kostprijs van de artikelen (*landed cost*). Bij **Kosten verdelen** kies je per factuur:

- **Naar waarde** (standaard): elk artikel draagt kosten naar verhouding van zijn regelbedrag.
- **Naar aantal**: elk stuk draagt evenveel.
- **Niet verdelen**: de kosten blijven buiten de kostprijs.

Bij het boeken telt het aandeel van elke regel mee in de kostprijs, de gemiddelde kostprijs, de inkoopregel en de laatste inkoopprijs. De prijslijst van de leverancier houdt de kale goederenprijs. Op de geboekte factuur zie je per regel de factuurprijs, de toegerekende kosten en de kostprijs incl. kosten.

**Kosten die later komen** (de factuur van de expediteur of de douane): maak een nieuwe inkoopfactuur bij die leverancier met alleen kostenregels. Onder **Kosten verdelen over eerdere facturen** vink je de geboekte facturen aan waar de kosten bij horen. Bij het boeken worden de kosten over hun artikelen verdeeld: wat nog op voorraad ligt gaat in de gemiddelde kostprijs, wat al verkocht is staat bij *Al verkocht*, en voor stuks die nog moeten komen gaat de prijs op de inkoopregel omhoog. Import-btw is geen kostprijs: die vul je in bij de btw van de douanefactuur, de invoerrechten in een kostenregel.

Staat er op de inkooporder al een uitgave (geen voorraad) voor dezelfde vracht, dan waarschuwt het scherm: boek het niet twee keer.

**Voorbeeld AURC01.** 200 stuks voor $ 620,00 plus $ 40,00 vracht, koers 1,099. Goederen € 564,15, vracht € 36,40: samen € 600,55, dus **€ 3,0028 per sleutel** (zonder de vracht zou het € 2,8208 zijn). Later komt de douanefactuur van € 18,00 invoerrechten, verdeeld over die factuur: € 618,55, dus **€ 3,0928 per sleutel**.

## Fout geboekt

Open de factuur → **Factuur annuleren** (reden verplicht). De kostprijscorrectie wordt teruggedraaid voor wat nog op voorraad ligt, de inkoopregel krijgt zijn oude prijs terug en de crediteurboeking wordt tegengeboekt. Boek daarna de juiste factuur; hetzelfde factuurnummer mag opnieuw.

Zijn er kosten van een andere factuur over deze factuur verdeeld (expediteur, douane), annuleer dan eerst die kostenfactuur; anders weigert het systeem.

## Nog niet in deze stap

- **Factuur uitlezen** uit pdf, foto of UBL: de regels typ je nu zelf.
- Het prijsverschil op al verkochte stuks staat op de factuur, nog niet in het brutowinstrapport.
- Een artikel zonder inkooporder krijgt alleen een nieuwe laatste inkoopprijs; zijn ontvangst is niet aan de factuur te koppelen.
- Een koersverschil tussen factuur en betaling wordt niet automatisch geboekt.

## Techniek

Migratie `0149_kfc_purchase_invoice_lines.sql`: tabellen `kfc_purchase_invoices`, `kfc_purchase_invoice_lines`, `kfc_purchase_invoice_receipts`; functies `kfc_save_purchase_invoice`, `kfc_confirm_purchase_invoice`, `kfc_cancel_purchase_invoice`, `kfc_revalue_article`; views `kfc_purchase_invoice_match`, `kfc_received_not_invoiced`; voorraadreden `revaluation`. Code: `src/lib/kfcPurchaseInvoices.ts`, `/api/admin/inkoopfacturen`, `src/app/admin/inkoop/facturen/`. Tests: `tests/pglite/purchase-invoice.test.mjs`.

Migratie `0150_kfc_purchase_invoice_landed_cost.sql`: valuta, koers en de bedragen zoals gedrukt (`doc_*`) op factuur en regels; `charge_basis` en `allocated_charge_cents`; tabellen `kfc_fx_rates`, `kfc_purchase_invoice_charge_targets`, `kfc_purchase_invoice_allocations`; functies `kfc_invoice_line_unit_cost` (de kostprijs per stuk incl. kosten) en `kfc_allocate_charge`; `kfc_save_purchase_invoice` met nieuwe parameters; de view `kfc_purchase_invoice_match` met `doc_total_cents`, `allocated_charge_cents`, `goods_unit_cost_cents` erbij. Code: `src/lib/kfcFx.ts` (ECB-koers, `GET /api/admin/inkoopfacturen?rate=USD&date=…`), `src/lib/ecbRates.ts`, `src/lib/landedCost.ts`. Tests: `tests/unit/ecb-rates.test.mjs`, `tests/unit/landed-cost.test.mjs`.

**Volgorde:** eerst migratie 0149, dan 0150 op de database, dan de code uitrollen. Zonder de migraties meldt het scherm dat ze ontbreken; de rest van het systeem werkt gewoon door.
