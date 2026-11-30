# Inkoopfacturen met regels (migratie 0149)

Scherm: **Geld → Inkoopfacturen** (`/admin/inkoop/facturen`). Alleen kantoor en eigenaar.

## Waarom

De kostprijs van een artikel kwam van de **inkooporder** op het moment van ontvangst. De factuur van de leverancier werd alleen als totaal bij de crediteur geboekt. Stond er op de factuur een andere prijs dan op de order, dan bleven de gemiddelde kostprijs, de voorraadwaarde en de marge fout.

Nu boek je de factuur regel voor regel naast de order. De factuur bepaalt de kostprijs.

## Een factuur boeken

1. Inkoop → bij de order **Inkoopfactuur boeken** (of Geld → Inkoopfacturen → leverancier kiezen). Bovenaan het scherm staat ook de lijst **Ontvangen, nog niet gefactureerd**.
2. Vul factuurnummer en factuurdatum in.
3. Vul per inkoopregel in wat **op de factuur** staat: het aantal en het regelbedrag excl. btw. Koop je 200 stuks voor € 564,15, dan vul je 200 en 564,15 in; de prijs per stuk (€ 2,8208) rekent het systeem zelf uit. Laat het aantal leeg bij regels die niet op deze factuur staan.
4. Verzendkosten of toeslagen op de factuur: **+ Kosten**. Een artikel zonder inkooporder: **+ Artikel zonder order**.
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

## Fout geboekt

Open de factuur → **Factuur annuleren** (reden verplicht). De kostprijscorrectie wordt teruggedraaid voor wat nog op voorraad ligt, de inkoopregel krijgt zijn oude prijs terug en de crediteurboeking wordt tegengeboekt. Boek daarna de juiste factuur; hetzelfde factuurnummer mag opnieuw.

## Nog niet in deze stap

- **Vreemde valuta** (USD, CNY) en wisselkoers: reken nu zelf om naar euro.
- **Kosten verdelen** over de artikelen (verzendkosten, invoerrechten = *landed cost*): kostenregels worden bewaard, maar verhogen de kostprijs nog niet.
- **Factuur uitlezen** uit pdf, foto of UBL: de regels typ je nu zelf.
- Het prijsverschil op al verkochte stuks staat op de factuur, nog niet in het brutowinstrapport.
- Een artikel zonder inkooporder krijgt alleen een nieuwe laatste inkoopprijs; zijn ontvangst is niet aan de factuur te koppelen.

## Techniek

Migratie `0149_kfc_purchase_invoice_lines.sql`: tabellen `kfc_purchase_invoices`, `kfc_purchase_invoice_lines`, `kfc_purchase_invoice_receipts`; functies `kfc_save_purchase_invoice`, `kfc_confirm_purchase_invoice`, `kfc_cancel_purchase_invoice`, `kfc_revalue_article`; views `kfc_purchase_invoice_match`, `kfc_received_not_invoiced`; voorraadreden `revaluation`. Code: `src/lib/kfcPurchaseInvoices.ts`, `/api/admin/inkoopfacturen`, `src/app/admin/inkoop/facturen/`. Tests: `tests/pglite/purchase-invoice.test.mjs`.

**Volgorde:** eerst migratie 0149 op de database, dan de code uitrollen. Zonder de migratie meldt het scherm dat 0149 ontbreekt; de rest van het systeem werkt gewoon door.
