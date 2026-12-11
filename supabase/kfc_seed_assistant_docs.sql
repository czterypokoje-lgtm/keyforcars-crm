-- gegenereerd door scripts/kfc-seed-assistant-docs.mjs; nalopen voordat je dit uitvoert
begin;

-- docs/keyforcars-installatie.md
delete from public.kfc_assistant_docs where source = 'docs/keyforcars-installatie.md';
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-1', 'KeyForCars op autosleutel-crm-erp — installatie, go-live en terugrol', '# KeyForCars op autosleutel-crm-erp — installatie, go-live en terugrol

_Opgesteld 21 november 2026. Achtergrond en analyse: [keyforcars-gecis-analizi.md](keyforcars-gecis-analizi.md) (Turks)._

KeyForCars (winkel + WooCommerce-webshops, geen monteurs) stapt over van de oude fork
`czterypokoje-lgtm/keyforcars-crm` naar deze repository `uroborosoftware/autosleutel-crm-erp`,
met `CRM_INSTALL=keyforcars` en `CRM_WAREHOUSE=1`. De oude fork is een strikt oudere subset:
migraties 0001–0105 zijn byte-voor-byte gelijk. De KeyForCars-database staat op **0105**.

| | Autosleutel24 | KeyForCars |
|---|---|---|
| Supabase-project | `utctfircycpjmpjqmtmm` | `lzdwxkhlscsitstxdgar` |
| `CRM_INSTALL` | _(leeg)_ | `keyforcars` |
| Vercel-project | (Autosleutel24) | `keyforcars-crm` |

> **Harde regel:** de data van de twee bedrijven mengt nooit. De code dwingt dat nu af (zie §1);
> deze handleiding zorgt dat ook de database en Vercel kloppen.

---

## 1. Wat de code al doet', 'docs/keyforcars-installatie.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-2', 'keyforcars-installatie', '**Database-scheiding (install guard).** `src/lib/supabase/installGuard.ts`
- Het projectref in elke Supabase-URL (`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL`, `storage_SUPABASE_URL`)
  moet bij `CRM_INSTALL` horen: `keyforcars ↔ lzdwxkhlscsitstxdgar`, `autosleutel24 ↔ utctfircycpjmpjqmtmm`.
- Testprojecten (bijv. ERP-test `ysrebelulbmnbzyvnsic`, of `127.0.0.1` voor lokale Supabase) mogen alleen via
  `CRM_SUPABASE_TEST_PROJECTS` (komma-gescheiden). Het live project van **de andere** installatie wordt
  altijd geweigerd, ook als iemand het in die lijst zet.
- Gecontroleerd bij serverstart (`src/instrumentation.ts`), bij elk verzoek (`src/proxy.ts` → 503 voor
  alles, ook webhooks en de publieke site) en in de client-factories (`admin.ts`, `server.ts`, `env.ts`).
- Tweede slot in de database: migratie **0133** maakt een tabel `crm_install` met één rij. Staat daar
  een andere waarde dan `CRM_INSTALL`, dan weigert de app (cache 5 minuten per serverinstantie).
  Met `CRM_REQUIRE_INSTALL_MARKER=1` is een ontbrekende rij ook een fout.', 'docs/keyforcars-installatie.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-3', '2. Vooraf', '**KeyForCars is een winkel.** `src/config/install.ts` geeft 404 op (pagina''s én hun `/api/admin/...`):
monteurs/netwerk/aanbod/biedingen/kas/tarieven/monteurtarieven/`mijn-*`, leads, jobs, live, kantoor,
WhatsApp-advertenties, WhatsApp-analyse, klikfraude, attributie, en de API''s `technicians`,
`invite-technician`, `jobroom`, `offers`, `whatsapp-quotes`, `ad-campaigns`, `ad-reviews`, `profiel`,
`products`. Buiten de CRM open: `/api/woo`, `/api/cron/kfc-reconcile`, `/api/agent/workshop`,
`/api/webhooks/resend` (e-mail voor Gesprekken). **Meta WhatsApp (`/api/webhooks/whatsapp`) is dicht.**
Het menu (`KfcShell.tsx`) toont nooit een link naar een verborgen pagina.

**Werkplaats aan/uit.** Werkplaatsagenda (`/admin/agenda`) en de ElevenLabs-werkplaatsagent
(`/api/agent/workshop`) staan **aan**. Uitzetten: `KFC_WORKSHOP=0` in Vercel en opnieuw deployen
(waarde wordt bij de build ingebakken). Terug aan: variabele verwijderen en opnieuw deployen.

**Blijft aan voor KeyForCars:** Gesprekken (e-mail + formulieren) en Agentcentrum/botgesprekken
(beoordeling van ElevenLabs-telefoongesprekken, door KeyForCars zelf gebouwd).

Testen (geen database nodig): `npm run test:unit`.

---

## 2. Vooraf', 'docs/keyforcars-installatie.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-4', '3. Database (Supabase-project `lzdwxkhlscsitstxdgar`)', '1. **Alle parallelle branches gemerged in `main`** (0129 kassa, 0130 cariler, 0131 voorraadrapporten,
   0132 Woo-voorraadsync + retouren, 0133 installatiemarkering, 0134 productdata).
2. **Bundel opnieuw bouwen** en committen:
   ```bash
   node scripts/build-kfc-migration-bundle.mjs
   ```
   Controle dat hij actueel is:
   ```bash
   node scripts/build-kfc-migration-bundle.mjs --check
   ```
   De kop van `supabase/kfc_apply_0104z_0106-0134.sql` mag **geen** regel "NOT IN THIS BUNDLE" meer hebben.
   Het script weigert dubbele nummers en statements die niet in één transactie kunnen
   (`begin;`, `commit;`, `concurrently`, `alter type … add value`).
3. `npx tsc --noEmit` en `npm run test:unit` groen op `main`.
4. Beslissingen eigenaar (analyse §6): korte verkoopstop tijdens de omzetting? Werkplaats aan laten?
5. Nieuwe publieke route nodig (bijv. een Woo- of Sendcloud-webhook uit 0132)? Die moet in
   `KEYFORCARS_OUTSIDE` in `src/config/install.ts` én in `tests/unit/install-serves.test.mjs`,
   anders geeft hij 404 op KeyForCars.

---

## 3. Database (Supabase-project `lzdwxkhlscsitstxdgar`)', 'docs/keyforcars-installatie.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-5', '3.1 Back-up — eerst', '### 3.1 Back-up — eerst
- Supabase → project **lzdwxkhlscsitstxdgar** (controleer het ref in de adresbalk!) → Database → Backups:
  noteer de laatste dagelijkse back-up; met PITR: noteer het tijdstip.
- Plus een eigen dump. Neem de connection string over uit Supabase → Connect (Session pooler), het
  wachtwoord typ je zelf:
  ```bash
  pg_dump "<connection string van lzdwxkhlscsitstxdgar>" -Fc -f kfc-voor-0106.dump
  ```
  Bewaar het bestand buiten de repo.

### 3.2 Migraties — één keer, alles of niets
1. SQL Editor van **lzdwxkhlscsitstxdgar** → nieuwe query → hele inhoud van
   `supabase/kfc_apply_0104z_0106-0134.sql` plakken → Run.
2. Het bestand controleert eerst zelf of dit de juiste database is (0105 aanwezig; 0106 nog niet, tenzij
   de database al als `keyforcars` gemarkeerd is) en stopt anders. Faalt één statement, dan wordt
   **niets** gewijzigd.
3. `0104z` is op KeyForCars een no-op (het oude 0062-inboxschema bestaat daar niet).
4. Controle:
   ```sql
   select to_regclass(''public.whatsapp_quotes'') is not null as m0106,
          to_regclass(''public.crm_install'')     is not null as m0133;
   ```', 'docs/keyforcars-installatie.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-6', '3.3 Installatiemarkering', '### 3.3 Installatiemarkering
In **dezelfde** SQL Editor (KeyForCars):
```sql
insert into public.crm_install (profile) values (''keyforcars'');
select public.crm_install_profile();   -- verwacht: keyforcars
```
Autosleutel24 (`utctfircycpjmpjqmtmm`), nadat 0133 daar via de eigen migratieroute is toegepast:
```sql
insert into public.crm_install (profile) values (''autosleutel24'');
```
Nooit omgekeerd. Een tweede rij is onmogelijk (primary key). Daarna kan per Vercel-project
`CRM_REQUIRE_INSTALL_MARKER=1` aan.

---

## 4. Vercel-project `keyforcars-crm`

### 4.1 Omgevingsvariabelen (Production **en** Preview)', 'docs/keyforcars-installatie.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-7', 'keyforcars-installatie', '| Variabele | Waarde / opmerking |
|---|---|
| `CRM_INSTALL` | `keyforcars` |
| `CRM_WAREHOUSE` | `1` |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://lzdwxkhlscsitstxdgar.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | anon key van lzdwxkhlscsitstxdgar |
| `SUPABASE_SERVICE_ROLE_KEY` | service-role key van lzdwxkhlscsitstxdgar |
| `WOO_KEYFORCARS_KEY` / `_SECRET` / `_WEBHOOK_SECRET` | keyforcars.nl |
| `WOO_KLAPSLEUTELS_KEY` / `_SECRET` / `_WEBHOOK_SECRET` | klapsleutels.nl |
| `WOO_REMKEYS_KEY` / `_SECRET` / `_WEBHOOK_SECRET` | remkeys.com |
| `SENDCLOUD_PUBLIC_KEY`, `SENDCLOUD_SECRET_KEY`, `SENDCLOUD_SHIPPING_METHOD_ID` | Sendcloud-account van KeyForCars |
| `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `MAIL_FROM`, `INBOX_EMAIL` | Resend van KeyForCars (Gesprekken) |
| `CRON_SECRET` | eigen geheim, niet dat van Autosleutel24 |
| `KFC_STOCK_STORE` | `supabase` (online is er geen schrijfbare schijf) |
| `KFC_WORKSHOP_AGENT_TOKEN` | als de werkplaatsagent aan blijft |
| `KFC_REVIEW_AGENT_IDS`, `ELEVENLABS_API_KEY` | ElevenLabs van KeyForCars (botgesprekken) |
| `ANTHROPIC_API_KEY` | alleen als de AI-functies (staff-assistent, inbox) gebruikt worden |
| `KFC_WORKSHOP` | _niet zetten_ = werkplaats aan; `0` = uit |
| `CRM_REQUIRE_INSTALL_MARKER` | `1`, pas na §3.3 |
| `CRM_SUPABASE_TEST_PROJECTS` | **alleen in Preview**, als die naar een testproject wijst |', 'docs/keyforcars-installatie.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-8', 'keyforcars-installatie', 'Neem de bestaande waarden over uit het huidige `keyforcars-crm`-project en controleer dat elke
Supabase-variabele `lzdwxkhlscsitstxdgar` bevat. Een Preview die naar de live KeyForCars-database
wijst schrijft in echte data: test daar met orders/klanten die je daarna weggooit.

**Mogen NIET gezet zijn op KeyForCars** (Autosleutel24-only; de routes zijn daar dicht, maar de
geheimen horen er niet): `CRM_UI`, `NEXT_PUBLIC_CRM_READONLY`, `storage_SUPABASE_URL` /
`storage_SUPABASE_SERVICE_ROLE_KEY` (tenzij ook lzdwxkhlscsitstxdgar), `WHATSAPP_*`, `META_APP_SECRET`,
`TELEGRAM_*`, `MOLLIE_API_KEY`, `GOOGLE_ADS_*`, `BING_ADS_*`, `OPENAI_ADS_*`, `ADS_FEED_*`,
`EXPORT_SECRET`, `ADMIN_USER` / `ADMIN_PASSWORD`, `JOBROOM_*`, `LEAD_TOKEN_SECRET`, `LEAD_ALERT_EMAIL`,
`ELEVENLABS_TECHNICIAN_AGENT_ID`, `ELEVENLABS_JOB_OFFER_*`, `ELEVENLABS_BRIEFING_AGENT_ID`,
`ELEVENLABS_OUTBOUND_PHONE_NUMBER_ID`, `ELEVENLABS_WHATSAPP_PHONE_NUMBER_ID`, `AGENT_API_TOKEN`,
`OPS_API_TOKEN`, `UPSTASH_*` / `KV_*` (klikfraude), `LP_ZONE_ORIGIN`, `SHOP_ZONE_ORIGIN`,
`GOOGLE_MAPS_API_KEY`, `FUEL_EUR_PER_KM`, `KFC_DEMO_MODE`, `KFC_SHIPPING_TEST`, `KFC_LOCAL_MODEL`,
`CRM_PREVIEW`, `PREVIEW_LAN_*`.

En omgekeerd: zet op het **Autosleutel24**-project nooit `CRM_INSTALL=keyforcars` of een
KeyForCars-sleutel. De guard laat zo''n deploy met 503 stoppen.', 'docs/keyforcars-installatie.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-9', '4.2 Git-bron omzetten', '### 4.2 Git-bron omzetten
1. Vercel → `keyforcars-crm` → Settings → Git → **Disconnect** `czterypokoje-lgtm/keyforcars-crm`.
2. **Connect Git Repository** → `uroborosoftware/autosleutel-crm-erp` (de Vercel GitHub-app moet
   toegang hebben tot de organisatie `uroborosoftware`). Production Branch: `main`.
3. Gevolg: elke push naar `main` deployt **beide** projecten. Dat is de bedoeling; welke klant het is,
   bepaalt alleen `CRM_INSTALL`.
4. `vercel.json`-crons draaien op beide projecten; op KeyForCars antwoordt
   `/api/cron/openai-paid-jobs` met 404 (onschuldig), `/api/cron/kfc-reconcile` werkt.
5. Domeinen en Woo-webhook-URL''s blijven ongewijzigd (zelfde Vercel-project).

---

## 5. Preview-testlijst

Deploy eerst een Preview (zonder promote) en loop dit af:', 'docs/keyforcars-installatie.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-10', 'keyforcars-installatie', '- [ ] Inloggen werkt; `/` en `/admin` gaan naar het Dashboard.
- [ ] Menu: geen Leads, WhatsApp, Klikfraude, Advertentieklikken, Live, Kantoor, monteurschermen.
- [ ] Verborgen geven 404: `/admin/leads`, `/admin/jobs`, `/admin/whatsapp-advertenties`,
      `/admin/klikfraude`, `/admin/monteurtarieven`, en de API''s, bijvoorbeeld:
      ```bash
      curl -s -o /dev/null -w "%{http_code}\n" https://PREVIEW-URL/api/admin/monteurtarieven
      ```
      (ook `technicians`, `jobs`, `leads/by-phone`, `whatsapp-quotes`, `/api/webhooks/whatsapp`) → `404`.
- [ ] Bestellingen: Woo-orders zichtbaar; een testorder in een webshop komt binnen (`/api/woo/...`).
- [ ] Voorraad: zoeken, scannen (camera), mutatie boeken, Montage.
- [ ] Picklijst, Inkoop (ontvangst met scanner), Verzending (Sendcloud-label in testmodus).
- [ ] Kassa (0129), Klanten/Leveranciers (0130), Voorraadrapporten (0131), Woo-retour → voorraad (0132),
      Productdata/categorieën/gebruikers (0134) — volgens de testlijst van die branches.
- [ ] Facturen, Uitgaven, Bank, Financieel overzicht, Rapporten openen zonder fout.
- [ ] Gesprekken: een test-e-mail naar `INBOX_EMAIL` verschijnt.
- [ ] Werkplaatsagenda opent (of 404 bij `KFC_WORKSHOP=0`).
- [ ] Vercel-logs: geen regels met `[install-guard]`.', 'docs/keyforcars-installatie.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-11', '6. Go-live', 'Bekend, geen blokkade: links in pagina''s (niet het menu) naar verborgen schermen — bijv. "lead
openen" in Gesprekken, de knop "reistijden aanvullen" in Winst, koppelingen in Dashboard/Klanten —
eindigen op 404. Ze lezen geen data van Autosleutel24.

---

## 6. Go-live

1. Korte verkoopstop in winkel/webshops melden (als besloten).
2. §3 uitvoeren (back-up → bundel → markering).
3. §4 uitvoeren (variabelen → Git-bron) en de Preview volgens §5 laten slagen.
4. Promote naar Production. Direct controleren: inloggen, één Woo-order, één voorraadmutatie.
5. Volgende ochtend: `kfc-reconcile`-cron (03:00) zonder fouten in de logs.

## 7. Terugrollen

- **Code:** Vercel → Deployments → laatste deployment van de oude fork → **Instant Rollback**.
  Of de Git-bron terugzetten naar `czterypokoje-lgtm/keyforcars-crm`.
- **Database:** niet nodig voor een code-terugrol. De migraties 0104z–0134 voegen alleen toe;
  de oude code leest de nieuwe tabellen en `crm_install` niet.
- **Alleen bij beschadigde data:** herstel de back-up uit §3.1 (PITR of `pg_restore`). Let op: alles
  wat ná de back-up is geboekt (orders, voorraad) gaat dan verloren — eerst exporteren.

## 8. Onderhoud

- Nieuwe migratie gemerged vóór go-live → bundel opnieuw bouwen (§2.2).
- Na go-live: nieuwe migraties gaan per stuk (of in een nieuwe bundel vanaf het volgende nummer),
  niet door deze bundel nog eens te draaien.

---

## Türkçe kısa özet', 'docs/keyforcars-installatie.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-installatie-12', 'keyforcars-installatie', '- **Ayrım koruması:** Uygulama, Supabase proje ref''i `CRM_INSTALL` ile eşleşmezse çalışmaz
  (başlangıçta, her istekte 503, ve client fabrikalarında). `keyforcars ↔ lzdwxkhlscsitstxdgar`,
  `autosleutel24 ↔ utctfircycpjmpjqmtmm`. Test projeleri `CRM_SUPABASE_TEST_PROJECTS` ile açılır;
  diğer şirketin canlı veritabanı bu listeyle bile açılamaz. Ek kilit: `crm_install` tablosu (0133).
- **KeyForCars = mağaza:** leads, jobs, live, kantoor, WhatsApp, klikfraude, attributie ve teknisyen
  ekranları **ve API''leri** 404. Meta WhatsApp webhook kapalı, Resend (Gesprekken) açık.
  Atölye ajandası/ajanı açık; kapatmak için Vercel''de `KFC_WORKSHOP=0` + yeniden deploy.
- **Sıra:** tüm branch''ler `main`''e merge → `node scripts/build-kfc-migration-bundle.mjs` →
  Supabase yedeği → `supabase/kfc_apply_0104z_0106-0134.sql` dosyasını KeyForCars SQL Editor''da
  bir kez çalıştır (hepsi ya da hiçbiri) → `insert into public.crm_install (profile) values (''keyforcars'');`
  → Vercel `keyforcars-crm` env''leri (§4.1) → Git kaynağını `uroborosoftware/autosleutel-crm-erp`
  yap → Preview test listesi (§5) → canlıya al.
- **Geri dönüş:** Vercel''de eski deployment''a Instant Rollback; migration''lar sadece ekleme yaptığı
  için veritabanını geri almak gerekmez.', 'docs/keyforcars-installatie.md', now());

-- docs/keyforcars-development.md
delete from public.kfc_assistant_docs where source = 'docs/keyforcars-development.md';
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-development-1', 'KeyForCars CRM development', '# KeyForCars CRM development

This snapshot contains the workshop calendar, CRM reports and the staff assistant.

## Local setup

1. Use Node.js 24 and run `npm ci`.
2. Create `.env.local` with `CRM_INSTALL=keyforcars`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` for a development Supabase project. Keep the service-role key server-side.
3. Apply the repository migrations to that development project, including `0104_kfc_workshop_calendar.sql`. Check the target before running migrations. The optional synthetic workshop seed is in `deploy/keyforcars-demo/workshop-demo-seed.sql`.
4. Run `npm run catalog`, then `npx next dev --webpack --hostname 127.0.0.1 --port 3017`. Open `/admin/login` and sign in with an authorized development account.
5. Check types with `npx tsc --noEmit` and calendar time handling with `node --experimental-strip-types scripts/check-workshop-time.mts`.

## Feature entry points', 'docs/keyforcars-development.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-development-2', 'keyforcars-development', '- Workshop calendar: `/admin/agenda`, implemented under `src/app/admin/agenda`. The panel and agent endpoints share `src/lib/workshopAgenda.ts`.
- Imported calendar entries: the agenda also shows what KeyForCars kept in Google Calendar, as it was written, read-only and in a neutral colour (table `kfc_workshop_external_event`, migration `0147`). They are not appointments: `kfc_workshop_check` / `kfc_workshop_book` do not read them, so they never take a seat and the Workshop Agent may still offer that time. To load an export: `node scripts/kfc-google-calendar-sql.mjs <file.ics> --out <folder outside the repo>`, then run the generated files in order in the Supabase SQL editor (after `0147`). Safe to run again; undo with `delete from public.kfc_workshop_external_event where source = ''google'';`. The SQL holds customer names and phone numbers: never commit it. Tests: `tests/unit/google-calendar-import.test.mjs`, `tests/pglite/workshop-external-event.test.mjs`.
- Workshop price list: `/admin/agenda/prijzen` (office roles; button "Prijslijst" in the agenda). Tables `kfc_workshop_price` and `kfc_workshop_price_miss`, migration `0148`. KeyForCars prices by the kind of key (`zonder_afstandsbediening`, `met_afstandsbediening`, `keyless`), with rows for a make, a model or build years where the price differs; the most specific row that fits wins, and a question that leaves something open a row could decide on gets "ask that first" instead of a price. The rule is pure and shared by the scre', 'docs/keyforcars-development.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-development-3', 'keyforcars-development', 'en, the agent and the tests: `src/lib/workshopPriceRule.ts`. Only rows with status `bevestigd` are quoted, and a confirmed row must say whether VAT is included. Rows loaded from history start as `voorstel`; the office confirms them on the screen, which also shows what the agent would say and which questions had no price. Tests: `tests/unit/workshop-price-rule.test.mjs`, `tests/pglite/workshop-price.test.mjs`.
- Workshop price tool for the agents: `POST /api/agent/workshop/price` with the same `KFC_WORKSHOP_AGENT_TOKEN` (phone agent and WhatsApp assistant). Body `{ "service": "sleutel-bijmaken", "key_type": "keyless", "make": "BMW", "model": "3 Serie", "year": 2020 }`; only `service` is required, `key_type` takes the three codes or plain words. Results: `price` (say `say_nl` / `say_en` as given, nothing else), `need_info` (`missing` lists `key_type` / `make` / `model` / `year`, with `ask_nl` / `ask_en`; ask and call again), `no_price` (never estimate; offer an appointment or a callback), `unknown_service` (with `services`). In the agent prompt: a price comes from this tool only.
- Assistant answers: `/admin/agenda/antwoorden` (office roles; menu "Antwoorden assistent"). What the phone and WhatsApp assistants may tell a customer besides prices: opening hours, what to bring, how long it takes, payment, warranty, and what to ask first. Same table and rule as Autosleutel24 (`agent_knowledge`, migration `0086`: an agent states a row only when it is `confirmed`), but KeyForCars read', 'docs/keyforcars-development.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-development-4', 'keyforcars-development', 's and writes only keys that start with `kfc.`, because a database built from the shared migrations also holds the Autosleutel24 seed. The office confirms, changes, adds and retires rows on the screen. Agents read them through `GET` or `POST /api/agent/workshop/knowledge` (`topic`, `q`; same `KFC_WORKSHOP_AGENT_TOKEN`): `facts` may be stated, `unknown` lists questions without a confirmed answer, for which the agent says `say_when_unknown`. Tests: `tests/unit/kfc-knowledge.test.mjs`.
- The price list opens per make (`BrandGrid.tsx`): every make and model is already there as a row (`src/lib/workshopVehicles.ts`, built on the curated lineups in `carCatalogExtra.ts`), with a column per kind of key and rows per range of build years under a model. Typing an amount in a cell saves that price as confirmed with the VAT choice above the grid (as a proposal while VAT is not chosen); a cell without its own price shows in grey the row the agent would fall back to. Which row belongs in which cell is pure: `src/lib/workshopPriceGrid.ts`, tests in `tests/unit/workshop-price-grid.test.mjs`. Of two model rows that fit a question the longer name wins, so a row for Golf Plus beats a row for Golf.
- Under a model the grid offers ready-made ranges of build years, one per generation (`src/lib/workshopVehicleYears.ts`; "Bouwjaren" on the row, or "Toon bouwjaren bij elk model"). A range is a row only once it has a price. The years are a guide written from general knowledge (checked against published s', 'docs/keyforcars-development.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('keyforcars-development-5', 'keyforcars-development', 'ources in November 2026: a sample of 100 models over all generations, and every model still on sale or ended since 2022 for what changed in 2024-2026; the file''s header says what could not be settled): a range starts in the first year in which most cars sold were the new generation, and in a changeover year a car can still be the old model. The office can add its own range next to them.
- On the price list the office can answer VAT once for all proposals that have no answer yet and confirm the proposals shown (`POST /api/admin/workshop/prices` with `vat_all` or `confirm_ids`).
- Workshop Agent: `/api/agent/workshop/availability` and `/api/agent/workshop/appointments`. Configure the server-only `KFC_WORKSHOP_AGENT_TOKEN` before wiring the ElevenLabs tools. Verify provider configuration separately from this repository.
- Staff Assistant: `src/app/admin/StaffChat.tsx`, `src/app/api/admin/kfc-staff-chat/route.ts` and `src/lib/kfcStaffReports.ts`. It reads and reports CRM data. For natural-language chat, see `deploy/keyforcars-ollama/README.md`.
- Isolated demo deployment: `deploy/keyforcars-demo/README.md`.', 'docs/keyforcars-development.md', now());

-- docs/inkoopfacturen.md
delete from public.kfc_assistant_docs where source = 'docs/inkoopfacturen.md';
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('inkoopfacturen-1', 'Inkoopfacturen met regels (migraties 0149 en 0150)', '# Inkoopfacturen met regels (migraties 0149 en 0150)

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
6. **Boeken**. Met **Concept opslaan** bewaar je de factuur om later af te maken.', 'docs/inkoopfacturen.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('inkoopfacturen-2', 'Wat boeken doet', 'Het scherm laat per regel besteld / ontvangen / al gefactureerd zien, en een rood label als de factuurprijs afwijkt van de orderprijs.

## Wat boeken doet

- **Crediteur.** De factuur komt bij de leverancier in het ekstre, met vervaldatum. Was dit factuurnummer al als totaal geboekt met hetzelfde bedrag, dan wordt die boeking gekoppeld en niet dubbel geboekt. Een ander bedrag wordt geweigerd.
- **Kostprijs.** De gefactureerde stuks worden gekoppeld aan de ontvangsten van die inkoopregel, oudste eerst. Het verschil tussen factuurprijs en de prijs waarvoor ontvangen is, gaat in de **gemiddelde kostprijs**, voor de stuks die nog op voorraad liggen.
- **Al verkocht.** Het deel van het verschil dat hoort bij stuks die al weg zijn, verandert de kostprijs van die oude verkopen niet (afgesloten periodes blijven dicht). Het staat op de geboekte factuur in de kolom *Al verkocht*.
- **Nog te ontvangen.** De inkoopregel krijgt de factuurprijs, zodat stuks die later binnenkomen meteen goed geboekt worden. De oorspronkelijke orderprijs blijft op de factuur zichtbaar.
- **Zonder prijs ontvangen.** Een artikel dat nog geen gemiddelde kostprijs had, krijgt de factuurprijs.
- **Laatste inkoopprijs** van het artikel wordt de factuurprijs.
- In het voorraadgrootboek staat een regel **Herwaardering** (aantal 0) met de nieuwe gemiddelde kostprijs.', 'docs/inkoopfacturen.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('inkoopfacturen-3', 'Vreemde valuta', 'Vooruitbetaald (factuur vóór de goederen): mag. Er valt dan nog niets te corrigeren; de goederen komen binnen tegen de factuurprijs. Meer factureren dan besteld én ontvangen is: geweigerd.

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
- **Niet verdelen**: de kosten blijven buiten de kostprijs.', 'docs/inkoopfacturen.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('inkoopfacturen-4', 'Fout geboekt', 'Bij het boeken telt het aandeel van elke regel mee in de kostprijs, de gemiddelde kostprijs, de inkoopregel en de laatste inkoopprijs. De prijslijst van de leverancier houdt de kale goederenprijs. Op de geboekte factuur zie je per regel de factuurprijs, de toegerekende kosten en de kostprijs incl. kosten.

**Kosten die later komen** (de factuur van de expediteur of de douane): maak een nieuwe inkoopfactuur bij die leverancier met alleen kostenregels. Onder **Kosten verdelen over eerdere facturen** vink je de geboekte facturen aan waar de kosten bij horen. Bij het boeken worden de kosten over hun artikelen verdeeld: wat nog op voorraad ligt gaat in de gemiddelde kostprijs, wat al verkocht is staat bij *Al verkocht*, en voor stuks die nog moeten komen gaat de prijs op de inkoopregel omhoog. Import-btw is geen kostprijs: die vul je in bij de btw van de douanefactuur, de invoerrechten in een kostenregel.

Staat er op de inkooporder al een uitgave (geen voorraad) voor dezelfde vracht, dan waarschuwt het scherm: boek het niet twee keer.

**Voorbeeld AURC01.** 200 stuks voor $ 620,00 plus $ 40,00 vracht, koers 1,099. Goederen € 564,15, vracht € 36,40: samen € 600,55, dus **€ 3,0028 per sleutel** (zonder de vracht zou het € 2,8208 zijn). Later komt de douanefactuur van € 18,00 invoerrechten, verdeeld over die factuur: € 618,55, dus **€ 3,0928 per sleutel**.

## Fout geboekt', 'docs/inkoopfacturen.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('inkoopfacturen-5', 'Nog niet in deze stap', 'Open de factuur → **Factuur annuleren** (reden verplicht). De kostprijscorrectie wordt teruggedraaid voor wat nog op voorraad ligt, de inkoopregel krijgt zijn oude prijs terug en de crediteurboeking wordt tegengeboekt. Boek daarna de juiste factuur; hetzelfde factuurnummer mag opnieuw.

Zijn er kosten van een andere factuur over deze factuur verdeeld (expediteur, douane), annuleer dan eerst die kostenfactuur; anders weigert het systeem.

## Nog niet in deze stap

- **Factuur uitlezen** uit pdf, foto of UBL: de regels typ je nu zelf.
- Het prijsverschil op al verkochte stuks staat op de factuur, nog niet in het brutowinstrapport.
- Een artikel zonder inkooporder krijgt alleen een nieuwe laatste inkoopprijs; zijn ontvangst is niet aan de factuur te koppelen.
- Een koersverschil tussen factuur en betaling wordt niet automatisch geboekt.

## Techniek

Migratie `0149_kfc_purchase_invoice_lines.sql`: tabellen `kfc_purchase_invoices`, `kfc_purchase_invoice_lines`, `kfc_purchase_invoice_receipts`; functies `kfc_save_purchase_invoice`, `kfc_confirm_purchase_invoice`, `kfc_cancel_purchase_invoice`, `kfc_revalue_article`; views `kfc_purchase_invoice_match`, `kfc_received_not_invoiced`; voorraadreden `revaluation`. Code: `src/lib/kfcPurchaseInvoices.ts`, `/api/admin/inkoopfacturen`, `src/app/admin/inkoop/facturen/`. Tests: `tests/pglite/purchase-invoice.test.mjs`.', 'docs/inkoopfacturen.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('inkoopfacturen-6', 'inkoopfacturen', 'Migratie `0150_kfc_purchase_invoice_landed_cost.sql`: valuta, koers en de bedragen zoals gedrukt (`doc_*`) op factuur en regels; `charge_basis` en `allocated_charge_cents`; tabellen `kfc_fx_rates`, `kfc_purchase_invoice_charge_targets`, `kfc_purchase_invoice_allocations`; functies `kfc_invoice_line_unit_cost` (de kostprijs per stuk incl. kosten) en `kfc_allocate_charge`; `kfc_save_purchase_invoice` met nieuwe parameters; de view `kfc_purchase_invoice_match` met `doc_total_cents`, `allocated_charge_cents`, `goods_unit_cost_cents` erbij. Code: `src/lib/kfcFx.ts` (ECB-koers, `GET /api/admin/inkoopfacturen?rate=USD&date=…`), `src/lib/ecbRates.ts`, `src/lib/landedCost.ts`. Tests: `tests/unit/ecb-rates.test.mjs`, `tests/unit/landed-cost.test.mjs`.

**Volgorde:** eerst migratie 0149, dan 0150 op de database, dan de code uitrollen. Zonder de migraties meldt het scherm dat ze ontbreken; de rest van het systeem werkt gewoon door.', 'docs/inkoopfacturen.md', now());

-- docs/voorraad-rapporten.md
delete from public.kfc_assistant_docs where source = 'docs/voorraad-rapporten.md';
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('voorraad-rapporten-1', 'Voorraadlijsten en eigenaarsrapporten (KeyForCars)', '# Voorraadlijsten en eigenaarsrapporten (KeyForCars)

Branch `claude/voorraad-rapporten-a4d3cf`, migration `0131_kfc_inventory_reports.sql`.
Works on every install with `CRM_WAREHOUSE=1` (KeyForCars always); each install reads only its own Supabase project.

## Screens', 'docs/voorraad-rapporten.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('voorraad-rapporten-2', 'voorraad-rapporten', '| Route | Who | What |
|---|---|---|
| `/admin/voorraad/artikelen` | office, magazijn, inpak (no prices for the last two) | Article master list (ERPNext Item list): quick-filter chips (op voorraad / laag / nul / negatief / tekort / onderweg / gereserveerd / geen verkoop 90 d / zonder kostprijs), filters (categorie, status, stand, leverancier, locatie), server-side sort and paging (50–500 per page), column picker, saved views (URL + named views per browser), bulk select → export selection, labels, status / category change (office), export everything that matches (CSV `;` or Excel). Search box takes a handheld scanner; the camera button decodes with `StockCamera` + `bulkScanPool`; with "Exacte scan opent het artikel" (or any camera scan) a unique match via `findArticlesByScan` opens the article. |
| `/admin/voorraad/artikel/<code>` | same | Article 360°: master data, physical / reserved / available / incoming / minimum per location, sold 30/90/365 d, prices + list margin + realised 12-month revenue and gross profit (office), monthly sales chart, sales by channel, tabs for locations, movements with running balance (last 200, link to the full ledger), purchase-order history with unit cost, sales history (revenue / cost / profit per line), open reservations. Buttons: label, book/count, purchasing, product profile. |
| `/admin/voorraad/analyse?r=…` | stock reports: same; money reports: office | Report hub. Filters, columns and sort are URL parameters; every report exports to CSV an', 'docs/voorraad-rapporten.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('voorraad-rapporten-3', 'voorraad-rapporten', 'd Excel from the same loader as the screen (`/api/admin/voorraad-analyse?export=<id>&…`). |
| `/admin/voorraad/etiketten?codes=A,B` | same (price only for office) | Shelf / price labels: Code 39 of the SKU (article code when the SKU is not Code 39-safe), QR to the article 360°, shelf, price. 62×29, 100×50, A4 24-up. |
| `/admin/rapporten/eigenaar` | office | Owner dashboard: revenue / gross profit / margin today, this week, this month vs same days last month, stock value, shortages, open and late purchase orders, open web-shop orders (and > 2 days old), refunds, 30-day revenue chart, top 10 of the month, revenue by channel, till cash / PIN / other split. |

Reports (`r=`): `balance` (voorraadstand per locatie; group detail / article / warehouse / category), `valuation` (voorraadwaarde op datum, from the ledger), `ledger` (voorraadgrootboek, server-paged, running balance), `ageing` (FIFO buckets 0–30 … >365 d / unknown), `movers` (snel / traag / niet verkocht, days of cover), `abc` (A 80 % / B 95 % / C / D = stock without sales; by revenue, units or profit), `reorder` (kritiek / bestellen with suggested quantity = max(minimum, sales/day × (lead + 30 d)) − available − incoming), `counts` (telverschillen), `sales` (per article / category / day / month / channel / web shop), `profit` (brutowinst), `top` (top 50 by units, revenue or profit). Money reports: valuation, abc, sales, profit, top.', 'docs/voorraad-rapporten.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('voorraad-rapporten-4', 'Data rules', 'Nav: KfcShell → Overzicht → *Eigenaarsoverzicht*; Magazijn → Voorraad → *Artikellijst*, *Analyse en rapporten* (TITLES entries added for the breadcrumbs).

## Data rules', 'docs/voorraad-rapporten.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('voorraad-rapporten-5', 'voorraad-rapporten', '- **Sales line** (`kfc_sales_lines`): every `sale` / `return` move. Channel: `webshop` (order line), `kassa` (invoice + note `Kassa …`, as `kfc_pos_sale` writes it), `factuur` (other invoice), `overig` (manual booking). Revenue excl. VAT: web shop = order line `total_excl_cents` pro rata; invoice = the invoice line whose description is the article name or `name (SKU)`; otherwise shelf price ÷ 1.21 (flag `revenue_estimated`). Cost = move `unit_cost_cents`, else current purchase price (flag `cost_estimated`). Returns are negative lines. Date = move date (shipment / till / invoice booking).
- **Stock value** = (physical − unusable, floored at 0) × moving average cost (`avg_cost_cents`, 0137; purchase price only when no average is known, flag `value_estimated`). Quarantine is not valued. Valuation on a date uses the average recorded on the last move up to that day (`avg_cost_after_cents`); for dates before 0137 the last receipt/assembly unit cost up to that day. Sales cost = the cost stamped on the move (see *Gemiddelde kostprijs* below).
- **Stock state**: negatief (physical < 0), nul (= 0), laag (minimum > 0 and available ≤ sum of shelf minimums), else op voorraad.
- **Supplier** of an article = supplier of its latest non-cancelled purchase order (`kfc_purchase_orders.supplier` is text today). If the cariler session (0130) introduces a supplier table, `kfc_article_overview.suppliers / last_supplier` is the place to switch.
- **Till** (`kfc_pos_payments`, migration 0129 on `feat', 'docs/voorraad-rapporten.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('voorraad-rapporten-6', 'Migration 0131', '/kassa`) is read defensively: if the table is missing the dashboard says the till is not in use. Amounts there are incl. VAT.
- A count without a difference books no move, so it is not in *Telverschillen* (the count date is kept on the bin).

## Migration 0131

Read-only, idempotent, server-only (no grants to anon / authenticated; select / execute for `service_role`): indexes on `kfc_stock_moves` (reason+time, invoice, order line, location+time, batch) and `kfc_articles` (category, status); views `kfc_sales_lines`, `kfc_article_overview`; functions `kfc_sales_report`, `kfc_article_movement`, `kfc_stock_valuation`, `kfc_stock_ledger`, `kfc_stock_ageing`, `kfc_article_totals`. The app calls the functions with `{ get: true }` (GET), so they also work on the read-only copy. **Not applied to any database from this branch** — apply with the normal migration flow after review. Until it is applied, the new screens show "Staat migratie 0131 … op deze database?" instead of crashing.

## Gemiddelde kostprijs (migratie 0137)

**Wat het is.** Elk artikel heeft een *gemiddelde kostprijs*: wat één stuk op de plank je gemiddeld gekost heeft. De voorraadwaarde is aantal × gemiddelde kostprijs. De *laatste inkoopprijs* blijft daarnaast bestaan en wordt nog gebruikt voor het bestelvoorstel, het vergelijken van leveranciers en de "marge op prijslijst".

**Wanneer het verandert.** Alleen als er stuks binnenkomen met een bekende kostprijs:', 'docs/voorraad-rapporten.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('voorraad-rapporten-7', 'voorraad-rapporten', '- ontvangst op een inkooporder met prijs, montage (onderdelen + arbeid), retour van een klant tegen de oorspronkelijke kostprijs;
- nieuw gemiddelde = (voorraad × oud gemiddelde + aantal × kostprijs) ÷ (voorraad + aantal). Voorraad = alle locaties samen, ook quarantaine en bussen;
- staat de voorraad op 0 of lager, dan wordt het gemiddelde gewoon de kostprijs van deze ontvangst.

Het gemiddelde verandert **niet** bij verkoop, uitgifte, afschrijving, verplaatsen tussen locaties of een telverschil. Een ontvangst zónder prijs verandert het gemiddelde ook niet (de stuks tellen mee tegen het huidige gemiddelde). Een inkoopfactuur met regels (migratie 0149, zie `docs/inkoopfacturen.md`) die een andere prijs heeft dan de ontvangst, corrigeert het gemiddelde voor de stuks die nog op voorraad liggen; dat staat als *Herwaardering* in het grootboek. De oude upload van factuurregels (0096) past alleen de laatste inkoopprijs aan.

**Wat er op de boeking staat.** Een verkoop, uitgifte, verplaatsing of telling zonder eigen kostprijs krijgt de gemiddelde kostprijs van dat moment (afgerond op centen) op de boeking. Is er nog geen gemiddelde bekend, dan blijft de kostprijs leeg (nooit € 0) en tonen de rapporten "geschat".', 'docs/voorraad-rapporten.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('voorraad-rapporten-8', 'Not done / follow-ups', '**Gevolg voor de marge.** De kostprijs van een verkoop wordt vastgelegd op het moment van verkopen. Verandert de inkoopprijs later, dan blijven de marges van eerdere verkopen gelijk. Dit geldt voor verkopen geboekt ná migratie 0137; oudere verkopen zonder kostprijs op de boeking worden nog steeds geschat met het huidige gemiddelde (of de inkoopprijs) en zijn als "geschat" gemarkeerd.

Let op: de webshopverzending en de uitgifte aan klussen geven zelf de *laatste inkoopprijs* mee als kostprijs; die blijft staan. Alleen de kassa en handmatige boekingen zonder bedrag krijgen het gemiddelde.

**Startwaarde.** Bij het toepassen van 0137 krijgt elk artikel één keer de laatste inkoopprijs als startgemiddelde. Artikelen die later worden aangemaakt hebben pas een gemiddelde na hun eerste ontvangst met prijs.

**Waar je het ziet.** Artikelpagina: "Gem. kostprijs" naast "Laatste inkoopprijs" (alleen voor rollen die prijzen zien). Artikellijst: kolom "Gem. kostprijs" (kolomkiezer). Voorraadstand, voorraadwaarde op datum, ouderdom, telverschillen en het eigenaarsoverzicht rekenen met het gemiddelde.

## Not done / follow-ups', 'docs/voorraad-rapporten.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('voorraad-rapporten-9', 'voorraad-rapporten', '- English strings live inline in the new components (`english ? … : …`); the shared dictionary in `PreviewLanguage.tsx` was left alone to avoid conflicts, so the three new nav labels stay Dutch in English mode.
- No live data run: SQL and screens are typechecked and linted only (no DB, no `next build`, per the disk/database rules). First real check: open each report on a staging copy.
- Saved named views are per browser (localStorage); a shared server-side views table would be a small extra migration.
- `/admin/inkoop` has no per-PO deep link, so purchase rows link to the purchasing screen.', 'docs/voorraad-rapporten.md', now());

-- docs/kfc-go-live.md
delete from public.kfc_assistant_docs where source = 'docs/kfc-go-live.md';
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-1', 'KeyForCars CRM: canlıya alma kontrol listesi', '# KeyForCars CRM: canlıya alma kontrol listesi

*24 Kasım 2026, branch `main`. Koddan doğrulandı: `npx tsc --noEmit` `src/` için temiz,
`scripts/check-kfc-*.mts`, `check-workshop-time.mts` ve `test-keyforcars-inventory.mjs` geçiyor.
Eksik olan kod değil, kurulum ve bağlantılar. Sırayla gidin; her bölüm bir öncekine dayanır.*

---

## 0. Önce karar (patron)

| # | Karar | Neden şimdi |
|---|---|---|
| 1 | **Vercel hangi repoyu izliyor?** Yerelde üç remote var: `origin` = uroborosoftware/keyforcars-crm, `mine` = czterypokoje-lgtm/keyforcars-crm, `autoslutel`. Vercel projesi `keyforcars-crm` (team Nethoreca) bağlı; production branch `main` olmalı. | Yanlış repoya push = müşteri eski kodu görür. |
| 2 | **Verwerkersovereenkomst (veri işleme sözleşmesi) imzalı mı?** | WooCommerce anahtarları girildiği an gerçek müşteri adı/adres CRM''e akar. İmzasız girilmez. |
| 3 | **Sendcloud kullanılacak mı?** | Hayırsa CRM kendi QR etiketini basar, kargo elle yazılır. Evetse 3 env + method id. |
| 4 | **Bu fazda ElevenLabs var mı?** (werkplaats ajanı, konuşma senkronu) | Yoksa bölüm 3.6 ve 3.7 atlanır, `Gesprekken` ekranı boş kalır. |

---

## 1. Altyapı

### 1.1 Supabase (EU, mevcut proje `lzdwxkhlscsitstxdgar`)', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-2', '1.2 Vercel (proje `keyforcars-crm`, `prj_jxZy8TGIv9Ch3e4Zxrjuu9PeO1qC`)', '- [ ] `supabase` CLI kur (yerelde yok), `supabase link --project-ref lzdwxkhlscsitstxdgar`.
- [ ] Migration''lar sırayla **0000 → 0104** (`supabase db push`). Hiçbir zaman boş bir veritabanına baştan uygulanmadı (plan §1.6); hata verenleri düzeltip not alın. Özellikle:
  - `0101` → `pg_cron` ve `pg_net` extension ister (Supabase dashboard → Extensions''ta açık olmalı).
  - `0104` → `btree_gist`.
- [ ] `supabase/kfc-preview.sql` → `kfc_stock_state` + özel `kfc-stock-photos` bucket. Fotoğraflar buraya gider.
- [ ] `seed-kfc-demo.sql`, `seed-kfc-finance-demo.sql`, `deploy/keyforcars-demo/workshop-demo-seed.sql`: **canlıya asla**.
- [ ] Artikel ana listesi: `set -a; . ./.env.local; set +a; node scripts/kfc-seed-articles.mjs` (1.704 kart → `kfc_articles`; alış fiyatı null kalır, inkoop ile dolar).
- [ ] Authentication → URL Configuration: Site URL = CRM adresi, Redirect URL''e `<adres>/admin/auth/callback` ekle. Yoksa login dönmez.
- [ ] Yeni `kfc_*` tablolarında `anon`/`authenticated` için grant olmadığını bir kez kontrol et (`kfc-preview.sql` bunu yapıyor, 0090+ için `\dp` ile bak).

### 1.2 Vercel (proje `keyforcars-crm`, `prj_jxZy8TGIv9Ch3e4Zxrjuu9PeO1qC`)', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-3', '1.3 Alan adı', '- [ ] Git bağlantısı: doğru repo + production branch `main`. Function region `fra1`.
- [ ] Settings → Deployment Protection: **kapalı** veya müşteri için Protection Bypass. Açık kalırsa müşteri Vercel login sayfası görür (HANDOFF §7 ile aynı tuzak).
- [ ] Env değişkenleri: bölüm 2.
- [ ] Cron: `vercel.json` iki cron kaydeder. `openai-paid-jobs` bu install''da 404 döner (zararsız). `kfc-reconcile` (her gece 03:00) **`CRON_SECRET` olmadan 503** döner.
- [ ] Build: `prebuild` A-Key kataloğunu üretir (`npm run catalog`); Vercel''de çalışır, süre ekler ama gerekir (`src/lib/catalog.json` gitignore''da).

### 1.3 Alan adı

- [ ] `crm.<müşteri alan adı>` → CNAME `cname.vercel-dns.com` (DNS''i kim yönetiyorsa).
- [ ] `NEXT_PUBLIC_SITE_URL` bu adres.

---

## 2. Env değişkenleri

**Zorunlu (bunlar yoksa açılmaz / Vercel''de bozuk çalışır)**

| Değişken | Değer / not |
|---|---|
| `CRM_INSTALL` | `keyforcars` |
| `KFC_STOCK_STORE` | `supabase` — yoksa stok diske yazmaya çalışır, Vercel''de patlar |
| `NEXT_PUBLIC_SUPABASE_URL` | yeni proje |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yeni proje |
| `SUPABASE_SERVICE_ROLE_KEY` | yeni proje, sadece server |
| `NEXT_PUBLIC_SITE_URL` | `https://crm.…` |
| `CRON_SECRET` | rastgele; Vercel cron''u `Authorization: Bearer` ile kendisi gönderir |

**Modül başına (bölüm 3''e göre)**', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-4', '3. Modül → bağlantı → eksikse ne olur', '| Modül | Değişkenler |
|---|---|
| Siparişler (3 mağaza) | `WOO_KEYFORCARS_KEY/SECRET/WEBHOOK_SECRET`, `WOO_KLAPSLEUTELS_…`, `WOO_REMKEYS_…` |
| Kargo etiketi | `SENDCLOUD_PUBLIC_KEY`, `SENDCLOUD_SECRET_KEY`, `SENDCLOUD_SHIPPING_METHOD_ID` (opsiyonel) |
| Werkplaats ajanı | `KFC_WORKSHOP_AGENT_TOKEN` (≥ 32 karakter) |
| Konuşmalar (ElevenLabs) | `ELEVENLABS_API_KEY`, `KFC_REVIEW_AGENT_IDS` |

**Canlıda boş kalacaklar:** `KFC_DEMO_MODE`, `KFC_LOCAL_MODEL`, `CRM_PREVIEW`, `NEXT_PUBLIC_HIDE_CONSENT`, `PREVIEW_DEMO_*`. Autosleutel24''e ait hiçbir anahtar (Telegram, Mollie, Resend, Google Ads, Maps) bu projeye girmez; bu install''da onları okuyan rota ya 404 ya da kullanılmıyor.

`.env.example` bugün bu listeyle güncellendi.

---

## 3. Modül → bağlantı → eksikse ne olur', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-5', '3.1 Siparişler (WooCommerce, 3 mağaza) — ana paket', '### 3.1 Siparişler (WooCommerce, 3 mağaza) — ana paket
- Her mağazada WooCommerce → Settings → Advanced → REST API → **Read/Write** anahtar (CRM tek şey yazar: kargolanınca `completed`).
- Her mağazada 2 webhook: `order.created` ve `order.updated` → `https://<crm>/api/woo/keyforcars.nl` (ve `klapsleutels.nl`, `remkeys.com`). Secret = `WOO_<SHOP>_WEBHOOK_SECRET`.
- İlk yükleme (backfill): `Bestellingen` ekranından, owner, mağaza + tarih seçerek (`/api/admin/kfc-orders` → `importPage`). Webhook''tan önce yapılmazsa eski siparişler gelmez.
- Gece 03:00 `kfc-reconcile`: son 72 saat + kaçan `completed` yazımları. `kfc_import_runs` tablosu izlenmeli.
- **Tuzak:** WooCommerce 5 başarısız teslimattan sonra webhook''u kapatır. CRM 5xx verirse siparişler sessizce durur; reconcile yakalar ama 1 gün gecikir.

### 3.2 Picklijst → etiket → kargo
- Sendcloud anahtarları varsa parsel orada açılır, kargo + takip geri gelir. Yoksa `bestellingen/<id>/label` kendi QR etiketi.
- `Verzendinstellingen` ekranı (gönderici adresi) canlıda bir kez doldurulmalı.
- Sipariş `processing` değilse etiket verilmez (tasarım gereği).', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-6', '3.3 Stok (Artikelen, productzoeker, sayım, raf, etiket)', '### 3.3 Stok (Artikelen, productzoeker, sayım, raf, etiket)
- 1.1''deki migration + `kfc-preview.sql` + `kfc-seed-articles.mjs` + `KFC_STOCK_STORE=supabase`. Bu install''da (`CRM_PREVIEW` yokken) defter tabloları (`kfc_stock_moves`) kullanılır, JSON değil.
- El terminali etiketleri okumalı (kabul testi 6.7).
- **Barkodlar:** mağaza verisinde ve profillerde sıfır EAN var. Sayımda barkod bağlama özelliği (`Koppel barcode … aan …` düğmesi, `kfc_articles.ean`, çakışma koruması 0134) **güncel KeyForCars dalında** var: `autoslutel/sync/kfc-2026-11-22` / `uroborosoftware/autosleutel-crm-erp`. Bu yerel `main` (20 Kas) o kodu ve 0106–0142 migration''larını içermiyor. Sayımın patlaması bundan: müşteri eski kodla, 0105''te duran veritabanıyla saydı. Çözüm: o daldaki `docs/keyforcars-installatie.md` runbook''u (yedek → `kfc_apply_0104z_0106-0134.sql` → `kfc_apply_0135-0140.sql` → install marker) + o dalın deploy''u.

### 3.4 Müşteri hesapları, faturalar, banka
- Dış bağlantı yok. Banka = CAMT.053 veya CSV dosyası yükleme (`/admin/bank`). Fatura = PDF; **e-posta gönderimi yok** (Resend kodu sadece lead/sipariş maili için, bu install''da pasif). Müşteriye fatura e-postası isteniyorsa yeni iş.', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-7', '3.5 Leads', '### 3.5 Leads
- `/api/leads`, WhatsApp ve ElevenLabs webhook''ları bu install''da 404. **Site formları için kapı var (11 Aralık):** her mağazanın iletişim/offerte formu `https://<crm>/api/woo/<shop>/form` adresine `X-Form-Secret` başlığıyla post eder; secret = `WOO_<SHOP>_FORM_SECRET`. Secret yoksa 503 döner ve form Gesprekken''e düşmez. Gelen form Gesprekken''de "Websiteformulier" kanalında görünür.

### 3.6 Gesprekken (ElevenLabs konuşmaları)
- Elle senkron: `ELEVENLABS_API_KEY` + `KFC_REVIEW_AGENT_IDS`.
- Otomatik (30 dk): Supabase edge function `kfc-conversation-sync` deploy + secret''ları (`KFC_ELEVENLABS_HISTORY_KEY`, `KFC_HISTORY_TRIGGER_KEY`, `KFC_REVIEW_AGENT_IDS`) + Vault''ta `kfc_history_sync_enabled=true`, `kfc_history_sync_url`, `kfc_history_trigger_key` (0101 bunları okur). Bunlar yoksa cron sessizce hiçbir şey yapmaz.

### 3.7 Werkplaatsagenda + ajan
- `/admin/agenda` çalışır, `kfc_workshop_hours` ve `kfc_workshop_service` 0104 ile varsayılan dolu; müşteri saatlerini `/api/admin/workshop/settings` üzerinden düzeltir.
- ElevenLabs tarafında Workshop Service ajanının iki tool''u `…/api/agent/workshop/availability` ve `…/appointments`, header `Bearer <KFC_WORKSHOP_AGENT_TOKEN>`. Konsol kurulumu bu repoda belgelenmedi; `docs/elevenlabs-console-setup.md` Autosleutel ajanlarını anlatır, KeyForCars için ayrı yazılmalı.', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-8', '3.8 Staff Assistant (sohbet)', '### 3.8 Staff Assistant (sohbet)
- Vercel''de model yok: deterministik intent''lerle çalışır (sipariş no, SKU, rapor). Doğal dil için `deploy/keyforcars-ollama` (VPS, loopback Ollama) + `KFC_LOCAL_MODEL=1`. Opsiyonel.

### 3.9 Boş kalacak ekranlar (veri kaynağı yok)
`Advertentieklikken`, `Klikfraude`, `WhatsApp en advertenties`, Google/Bing reklam maliyeti: hepsi autosleutel24.nl''nin kendi `proxy.ts` toplayıcısından beslenir; KeyForCars''ın WordPress mağazalarında toplayıcı yok (plan §1.4). Google/Bing API istemcisi bilerek yazılmadı. **Öneri:** go-live için menüden gizle (`KEYFORCARS_NAV`, `AdminNav.tsx`) ya da "binnenkort" etiketi; aksi halde müşteri "bozuk" sanır.
`Boekhoudtest` menü maddesi de müşteriye gösterilecek bir şey değil.

---

## 4. Kullanıcılar ve roller
- Roller: `owner`, `kantoor`, `magazijn`, `inpak` (`monteur` bu install''da anlamsız).
- Oluşturma: yeni projenin URL + service-role key ile `node scripts/crm-user.mjs <e-posta> <rol>`. **`--invite` kullanma**: davet maili yönlendirmesi Autosleutel''e bakar. Şifreyi owner Supabase → Authentication → Users''tan koyar.
- Uygulama içi kullanıcı yönetimi yok (`/api/admin/crm-users` sadece GET). Her yeni çalışan = script. Kabul edilebilir; değilse yeni iş.

---', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-9', '5. Güvenlik kapısı (teslimden önce, atlanmaz)', '## 5. Güvenlik kapısı (teslimden önce, atlanmaz)
- [ ] Bu projede Autosleutel24''ün hiçbir Supabase anahtarı yok (`.env.local` kontrol: yeni proje ref''i `lzdwxkhlscsitstxdgar`).
- [ ] `KFC_DEMO_MODE` ve `CRM_PREVIEW` prod''da tanımsız.
- [ ] Deployment Protection kararı verildi (1.2).
- [ ] `KFC_WORKSHOP_AGENT_TOKEN`, `CRON_SECRET`, Woo webhook secret''ları rastgele ≥ 32 karakter; chat''e/dokümana yapıştırılmadı.
- [ ] Woo anahtarları ancak sözleşme imzalandıktan sonra (0. bölüm, 2).
- [ ] Vercel''deki env''ler "Sensitive" işaretli.

---', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-10', '6. Go-live günü kabul testi', '## 6. Go-live günü kabul testi
1. Her rolden bir kullanıcı giriş yapar; `owner` fiyat görür, `magazijn` görmez.
2. `/` → `/admin/overzicht`''e döner; `/admin/monteurs`, `/blog`, `/api/leads` → 404.
3. Bir mağazada test siparişi: 1 dakika içinde `Bestellingen`''de; pick → etiket → verzonden → mağazada `completed` olur.
4. `curl -H "Authorization: Bearer $CRON_SECRET" https://<crm>/api/cron/kfc-reconcile` → `ran` 3 mağaza, `skipped` boş.
5. İki telefondan aynı artikelde sayım; ikinci "opnieuw proberen" alır, ilki kaybolmaz.
6. CAMT.053 dosyası yüklenir, açık fatura eşleşir.
7. El terminali basılı etiketi okur, doğru ürün açılır.
8. NL/EN geçişi her ekranda (sağ alt).
9. Telefonda (gerçek cihaz) picklijst ve sayım kullanılabilir.
10. `curl -s https://<crm>/api/health` → 200. 503 ise gövde hangi kontrolün düştüğünü söyler (veritabanı, install işareti, mağaza başına son webhook / son reconcile, bekleyen olaylar). Aynı adres uptime monitöre verilir.
11. Facturen: concept oluştur (numarasız), "Verzonden" yap → sıradaki I-numarası; "Creditfactuur maken" → aynı seride credit, müşteri bakiyesi 0.
12. Veritabanında bugün çalıştırılması gereken SQL, sırayla, deploy yeşil olduktan sonra: `0154_invoice_number_on_issue.sql`, `0155_sales_credit_invoice.sql`, `0157_kfc_integrity.sql` (NOTICE çıktısındaki tekrar eden SKU''lar elle temizlenir), `0158_kfc_blind_receiving.sql` (kör teslim alma açık başlar; Instellingen''den kapatılabilir), `0159_kfc_pending_counts.sql`.
12b. İkinci deploy sonrası, te', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-11', '7. WooCommerce''ten sadece siparişleri aldık; başka ne var, neden almadık', 'k dosya: `supabase/kfc_apply_0160-0164.sql` (betalingsherinnering 0160, siparişten fatura 0161, Teamassistent 0162 + bilgi/öğrenme 0163, rapor düzeltmeleri 0164). Ardından `node scripts/kfc-seed-assistant-docs.mjs > /tmp/docs.sql` çıktısını da çalıştırın (asistanın el kitabı bilgisi). Vercel env: `ANTHROPIC_API_KEY`; isteğe bağlı `KFC_ASSISTANT_DAILY_BUDGET_CENTS` (varsayılan 1500).
13. Inkoop zinciri: siparişsiz fatura satırı kaydet → Inkoop''ta "Van inkoopfactuur …" order görünür → magazijn olarak teslim al (beklenen adet gizli) → fazla/eksik sayımda kantoor''da "Afwijkingen bij ontvangst" → Voorraad''da "Te tellen na ontvangst" kartından raf sayımı → fatura "Boeken".

---

## 7. WooCommerce''ten sadece siparişleri aldık; başka ne var, neden almadık

**Neden sadece sipariş:** 18 Kasım kararı (plan §P): sözleşme imzalanmadan müşteri kişisel verisi bize gelmesin. Bu yüzden `kfcWoo.ts` siparişte e-postayı SHA-256 hash''ler, sadece etiket için gereken teslimat adresini tutar; `customers` uç noktasına hiç gitmez. İkincisi, "lead" WooCommerce''te bir kavram değil; aşağıda.', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-12', 'kfc-go-live', '| Kaynak | Woo REST''te var mı | Ne verir | Öneri |
|---|---|---|---|
| `/wc/v3/products` + `variations` | Evet | SKU, fiyat, **stok adedi**, resim, kategori, EAN (meta) | **Faz 2''nin ilki.** Plan §1.10''daki "ana artikel listesi hazır değil" sorununu çözer, stok senkronunun (Picqer al/yap kararı) ön şartı. PII yok, hemen alınabilir. |
| `/wc/v3/customers` | Evet (sadece kayıtlı; misafir siparişler burada yok) | ad, e-posta, adresler, sipariş sayısı, toplam harcama | Sözleşmeden sonra. `Klanten` ekranı bugün B2B cari hesap (`kfc_customers`); webshop müşterisi ayrı bir liste olur. |
| `/wc/v3/coupons`, `/orders/{id}/notes`, `/orders/{id}/refunds`, `/products/reviews` | Evet | kupon kullanımı, sipariş notları, iadeler, yorumlar | İade zaten siparişle geliyor. Diğerleri rapor isteniyorsa. |
| `/wc-analytics/*` (Woo Admin) | Evet | hazır satış raporları | Gerek yok, CRM kendi hesaplıyor. |
| **Lead''ler** (iletişim formu, WhatsApp tıklaması, telefon, terk edilmiş sepet, canlı sohbet) | **Hayır.** Bunlar WordPress eklentilerinde (Contact Form 7 / WPForms / Gravity / Fluent, sepet eklentileri) kendi tablolarında durur. | | Her eklentinin webhook''u (çoğunda var) → CRM''de yeni bir giriş noktası. Bugün `/api/leads` bu install''da 404 ve Autosleutel''in form şemasını bekler; KeyForCars için `/api/woo/<shop>` gibi imza kontrollü küçük bir `/api/kfc/lead` rotası + 3 mağazada form webhook''u gerekir (plan §1.4''teki "mağazalara küçük toplayıcı" bu). PII olduğu için yine sözleşme sonrası. |', 'docs/kfc-go-live.md', now());
insert into public.kfc_assistant_docs (slug, title, body, source, updated_at) values ('kfc-go-live-13', 'kfc-go-live', 'Kısa cevap: alınmaması bir unutma değil, iki sebep: kişisel veri kararı ve lead''lerin Woo''da olmaması. Sırası: önce `products` (riski yok, stok için gerekli), sözleşme imzalanınca `customers` ve form webhook''ları.', 'docs/kfc-go-live.md', now());

commit;
