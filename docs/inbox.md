# Inbox: WhatsApp, e-mail en websiteformulieren in één scherm

Status: gebouwd op branch `feat/inbox`, migratie `0105_inbox.sql`. Scherm: `/admin/gesprekken`
(zowel de oude console als de Studio-weergave). Dit document is de runbook voor het aanzetten.

## Wat het doet

- Elk kanaal wordt een **thread** (`inbox_threads`) met **berichten** (`inbox_messages`).
  WhatsApp: één thread per nummer. E-mail: op `References`/`In-Reply-To`, anders dezelfde
  afzender binnen 30 dagen. Formulier: één thread per inzending, gekoppeld aan de lead.
- De assistent (Claude, `src/lib/inbox/ai.ts`) werkt per thread in één van drie standen:
  - `off` — schrijft niets.
  - `draft` (standaard) — zet een concept klaar; een medewerker leest, past aan, verstuurt.
  - `auto` — verstuurt zelf, behalve als het zelf `needs_human` zegt (prijs niet bekend,
    klacht, annulering, betaling, boosheid, spam). Dan komt er een concept + Telegram-melding.
- **Human takeover zonder knop:** zodra een medewerker in een `auto`-thread antwoordt, valt de
  thread terug naar `draft`. De assistent praat nooit door een mens heen.
- De assistent gebruikt alleen feiten met status `confirmed` uit `agent_knowledge` (dezelfde
  tabel als de telefoonagent) en dezelfde harde regels: geen prijs die niet in de feiten
  staat, geen tijd beloven, geen monteursnaam, kenteken ≠ sleutelcode, frezen ≠ werkende sleutel.
- Elke inkomende boodschap: Telegram-melding naar het kantoor (`admin_telegram`), lead
  koppelen op nummer/e-mail, en voor een onbekend WhatsApp-nummer een `whatsapp`-lead zoals de
  oude listener dat deed (`src/lib/whatsappLead.ts`).

## Veiligheid en privacy, kort

| Vraag | Antwoord |
|---|---|
| Waar staan de gesprekken? | In onze eigen Supabase, tabellen met RLS: alleen `owner` en `kantoor` lezen en schrijven. Monteurs zien niets. |
| Wie mag de webhooks aanroepen? | Niemand zonder handtekening: Meta tekent met `META_APP_SECRET` (HMAC-SHA256), Resend met `RESEND_WEBHOOK_SECRET` (Svix). Ongetekend = 401, secret niet gezet = 503. |
| Kan een bericht dubbel binnenkomen? | Nee: het provider-id is uniek in `inbox_messages`; een retry is een no-op. |
| Kan de assistent iets kapotmaken? | Het model heeft geen tools. Het levert tekst + `needs_human`; `send.ts` is de enige plek die verzendt, en alleen in stand `auto`. Een menselijke reply zet `auto` uit. |
| Wat gaat naar derden? | Meta (WhatsApp-berichten, dat is inherent), Resend (de e-mail, al onze mailprovider), Anthropic (de gesprekstekst om een concept te maken; API-verkeer wordt niet gebruikt voor training). Zet alle drie in het verwerkingsregister; Meta's *WhatsApp Business Data Processing Terms* accepteer je in Business Manager. |
| Verwerkt de assistent bijlagen of media? | Nee. Foto's, audio en bijlagen worden genoteerd als `[image]` / bestandsnaam, niet opgehaald. |
| Onofficiële WhatsApp-koppelingen (WhatsApp Web, Baileys, `wacli`, OpenClaw-kanaal)? | Niet voor klantverkeer: in strijd met de WhatsApp-voorwaarden, bannable, en de sessie staat op een server die we niet controleren. De Cloud API is de officiële weg en kost niets voor service-gesprekken binnen 24 uur. |

## Aanzetten — stap voor stap

Alles kan los van elkaar. Formulieren werken na de migratie meteen.

### 0. Migratie

```bash
cd ~/keyforcars-crm   # of de worktree
npx supabase db push   # 0105_inbox.sql
```

Voor Autosleutel24 draait de CRM op het `autoslutel` Vercel-project; de migratie hoort op
*dat* Supabase-project (niet op KeyForCars).

### 1. Formulieren (geen configuratie)

`POST /api/leads` maakt na de lead een `form`-thread met de ingevulde velden. Antwoorden gaat
per e-mail als er een e-mailadres is ingevuld; anders staat er een wa.me-link voor de telefoon
(een nummer dat ons nooit heeft geappt mag je via de API alleen met een goedgekeurde template
berichten — die is er nog niet).

### 2. Assistent

Vercel → autoslutel → Environment Variables: `ANTHROPIC_API_KEY`. Zonder deze sleutel bestaat
de knop "AI-concept" wel maar antwoordt 503; alles verder werkt.

### 3. E-mail (Resend inbound + Gmail-doorsturen)

De mailbox blijft bij Google Workspace; info@ verandert niet.

1. Resend → Domains → voeg een **subdomein** toe voor ontvangen, bv. `in.autosleutel24.nl`,
   en zet de MX-record die Resend toont (kopieer de waarde uit het dashboard, niet uit een
   voorbeeld) in de DNS. Dit raakt de bestaande MX van `autosleutel24.nl` niet.
2. Resend → Webhooks → endpoint `https://www.autosleutel24.nl/api/webhooks/resend`, event
   `email.received`. Kopieer het `whsec_…` secret naar `RESEND_WEBHOOK_SECRET`.
3. Zet `INBOX_EMAIL=crm@in.autosleutel24.nl` (documentatie; het adres zelf hoeft nergens
   geregistreerd, Resend accepteert elk adres op het subdomein).
4. Gmail (info@) → Instellingen → Doorsturen → voeg `crm@in.autosleutel24.nl` toe (Gmail
   stuurt een bevestigingscode; die komt in het CRM binnen als thread — lees de code daar).
   Maak dan een **filter**: alles doorsturen, behalve `from:(info@autosleutel24.nl)`.
5. Antwoorden vertrekken via Resend vanaf `MAIL_FROM` met `In-Reply-To`/`References`, dus ze
   staan in de klant z'n thread én de klant z'n antwoord komt via dezelfde doorstuurregel weer
   terug in dezelfde thread.

Uitzetten = het Gmail-filter verwijderen.

### 3b. E-mail zonder verlies (migratie 0152)

Vanaf het moment dat **Resend** een mail heeft, gaat die niet meer stil verloren:

| Wat | Hoe |
|---|---|
| Webhook antwoordt pas 200 als de mail **vastligt**, en dan meteen | Eerst een rij in `inbox_email_events`, dan "ok"; ophalen en opslaan gebeurt direct ná het antwoord. Lukt het vastleggen niet → 500 → Resend probeert ±27 uur opnieuw. |
| Ophalen/opslaan mislukt (Resend 429, timeout, storing) | Opnieuw na 2, 4, 8 … minuten (max. 6 uur ertussen; bij 429 zo lang als Resend vraagt), **25 dagen lang** — zo lang Resend de mail bewaart. Na 4 pogingen een waarschuwing, pas daarna `dead` + melding. |
| Webhook kwam nooit aan (endpoint uit, deploy, verkeerd secret) | `/api/cron/inbox-email` vraagt Resend elke 10 minuten welke mails er binnenkwamen en haalt op wat ontbreekt. Kwam een mail ouder dan 15 min alleen zo binnen, dan meldt Telegram dat de webhook niet levert (max. 1× per 6 uur). |
| De controle zelf draait niet (vault-secrets ontbreken, pg_cron stil) | Elke run laat een hartslag achter (`inbox_email_monitor`). De dagelijkse Vercel-run meldt het als de 10-minutenrun al 30 min niets van zich liet horen. |
| Automatische mails (noreply, nieuwsbrief, bounce, afwezig) | Worden **opgeslagen**, zonder melding, ongelezen-teller of AI-concept, en heropenen geen afgesloten gesprek. Een bekende klant of lead telt nooit als "automatisch" alleen door List-Unsubscribe-achtige headers. |
| Mail "van" ons eigen adres (`MAIL_FROM` of `INBOX_FROM`) | Met een `Reply-To` van een klant (contactformulier, Woo-melding): die klant is de afzender. Zonder: stil opgeslagen. |
| Volledige mail | `inbox_email_content`: tekst, HTML, headers, SPF/DKIM/DMARC, alle adressen. Origineel (`.eml`) en elke bijlage (met sha256) in de private bucket `inbox-mail`. |
| Twee CRM's op één Resend-account | Alleen mail voor de eigen domeinen (`INBOX_RECEIVE_DOMAINS`, anders het domein van `INBOX_EMAIL`). Is geen van beide gezet, dan wordt mail bewaard maar **niet** verwerkt, met een melding. |
| Telegram-meldingen | Gelden pas als verstuurd als minstens één chat ze kreeg; anders volgende run opnieuw. Elke melding zegt of de mail al in Gesprekken staat en wat te doen. |
| Melding "nieuwe mail" | **Hoogstens één keer** per mail. Valt Telegram op dat moment uit, dan komt die ene melding niet; de mail staat wel in Gesprekken en telt als ongelezen. (Storings- en controlemeldingen worden wél herhaald tot ze aankomen.) |

> **Wat dit NIET dekt.** Alles vóór Resend: de doorstuurregel bij de mailhost (ixlhosting voor
> KeyForCars, Google voor Autosleutel24), hun spamfilter, een volle mailbox, en de MX van het
> `in.`-subdomein. Gaat daar iets mis, dan komt er niets bij Resend aan en lijkt het een rustige
> dag. Daarvoor komen (fase 1.5) een stilte-alarm, een canary-testmail en een IMAP-controle tegen
> de mailbox. Tot dan: de mailbox `info@` blijft de bron; kijk er bij twijfel in.
> Supabase-databaseback-ups bevatten de Storage-bucket niet; de mailbox is de tweede kopie.

Aanzetten (per Supabase-project / Vercel-project):

1. Migratie `0152_inbox_email_intake.sql` draaien (SQL editor of `npx supabase db push`) —
   **vóór** de deploy van de code. Andersom antwoordt de webhook 500 (veilig: Resend probeert
   ±27 uur opnieuw, daarna haalt de controle het nog tot 30 dagen op), maar onnodig.
2. Vercel-variabelen: `CRON_SECRET`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`,
   **`INBOX_EMAIL`** (bv. `crm@in.keyforcars.nl`; verplicht sinds 0152), `INBOX_FROM` en/of
   `MAIL_FROM`. Optioneel `INBOX_RECEIVE_DOMAINS=in.keyforcars.nl,keyforcars.nl`. Redeploy.
3. Supabase → Vault → twee secrets (zonder deze draait alleen de dagelijkse Vercel-run, en die
   meldt dat):
   ```sql
   select vault.create_secret('https://<crm-domein>/api/cron/inbox-email', 'inbox_email_cron_url');
   select vault.create_secret('<CRON_SECRET>', 'inbox_email_cron_key');
   ```
4. **Eenmalig** de laatste 30 dagen nalopen. Haalt op wat de oude webhook liet vallen; mail die al
   in Gesprekken stond krijgt alleen bijlagen/volledige tekst erbij. Mail ouder dan een dag wordt
   opgeslagen en ongelezen gemarkeerd, zonder Telegram of AI-concept.
   ```bash
   curl -s -H "Authorization: Bearer <CRON_SECRET>" "https://<crm-domein>/api/cron/inbox-email?hours=720"
   ```
   Staat er `"truncated":true` in het antwoord, dan waren het meer dan 5.000 mails: draai het nog eens.

**KeyForCars (ixlhosting):** de doorsturing staat in het ixlhosting-mailpaneel bij `info@`
(*Doorsturen / Forwarder*, met **kopie bewaren**) naar `crm@in.keyforcars.nl`. DNS staat bij
mijn.host: alleen een MX-record met naam `in` naar Resend; de kern-MX blijft bij ixlhosting.

Controle: dezelfde curl als stap 4 zonder `?hours=` geeft
`{"reconcile":{…},"processed":{…},"health":{"pending":0,"processing":0,"failed":0,"dead":0,"webhookMissing":0,"alerts":[],"lastReceivedAt":"…"}}`.

| Melding / toestand | Betekenis | Wie, wat |
|---|---|---|
| ⚠️ "wordt nog opnieuw geprobeerd" | 4 pogingen mislukt; systeem blijft proberen | Niets, tenzij "NIET in Gesprekken" en dringend: beantwoord vanuit info@ |
| 🚨 "staat NIET in Gesprekken" | 25 dagen geprobeerd, opgegeven | Kijk in info@; na oplossen: `select inbox_email_requeue('<Resend-id uit de melding>')` |
| 🚨 "bijlagen/origineel niet bewaard" | Mail is zichtbaar, kopie ontbreekt | Bijlage in info@ opzoeken; requeue zoals hierboven |
| 🔌 "kwamen NIET via de webhook" | Resend-webhook staat uit of secret klopt niet | Resend → Webhooks: endpoint aanzetten; `RESEND_WEBHOOK_SECRET` controleren |
| ⏱ "10-minutencontrole draait niet" | Vault-secrets of pg_cron | Stap 3 hierboven; `CRON_SECRET` gelijk aan `inbox_email_cron_key` |
| ⚙️ "niet verwerkt: zet INBOX_EMAIL" | Domein onbekend | Stap 2; mail blijft bewaard en wordt daarna alsnog verwerkt |

### 4. WhatsApp (Meta Cloud API)

Twee routes voor het nummer:

- **Coexistence (aanbevolen als het nummer nu in de WhatsApp Business-app zit):** via
  Embedded Signup kies je "bestaand WhatsApp Business-app nummer". De app blijft werken op de
  telefoon én de API krijgt alle berichten (beide kanten gesynchroniseerd, 20 berichten/s).
  Voorwaarde: de app is bijgewerkt en het nummer is niet eerder op de API geregistreerd.
- **Nummer migreren naar de API:** de app werkt dan niet meer op dat nummer; alles loopt via het CRM.

Stappen in Meta:

1. developers.facebook.com → App (type Business) → product **WhatsApp** toevoegen aan het
   bestaande Business-portfolio. Noteer **Phone number ID** → `WHATSAPP_PHONE_NUMBER_ID`.
2. Business Settings → System Users → maak een systeemgebruiker (admin) → genereer een token
   met `whatsapp_business_messaging` + `whatsapp_business_management`, **zonder vervaldatum**
   → `WHATSAPP_ACCESS_TOKEN`. (Nooit het tijdelijke 24-uurs token uit de API Setup-pagina.)
3. App → Settings → Basic → **App Secret** → `META_APP_SECRET`.
4. Verzin een willekeurige string → `WHATSAPP_VERIFY_TOKEN`. Zet alle vier in Vercel en
   redeploy.
5. App → WhatsApp → Configuration → Webhook: callback
   `https://www.autosleutel24.nl/api/webhooks/whatsapp`, verify token = die string; "Verify and
   save". Daarna **Subscribe** op het veld `messages`.
6. Stuur een testbericht naar het nummer; het verschijnt in `/admin/gesprekken` onder WhatsApp.

Let op: als het nummer al via **ElevenLabs** aan de Cloud API hangt (de telefoonagent op
WhatsApp), is er al een WABA. Abonneer dan onze app op diezelfde WABA; twee apps mogen
webhooks ontvangen, maar twee assistenten op één nummer is onhandig — zet dan de ElevenLabs
WhatsApp-agent uit óf laat de CRM-assistent op `off`.

## Wat er bewust niet in zit

- WhatsApp-templates (berichten buiten 24 uur, of naar een nummer dat ons nooit schreef).
  Nodig zodra het kantoor vanuit het CRM een formulier-lead wil appen. Vraagt template-
  goedkeuring bij Meta + één extra `type: 'template'` tak in `sendWhatsAppText`.
- Media ophalen (foto van de sleutel via WhatsApp). Meta geeft een media-id; downloaden kan
  met hetzelfde token. Pas doen als de office erom vraagt, vanwege opslag van klantfoto's.
- Toewijzen aan een medewerker, snooze, interne notities op een thread. Notities bestaan al
  op de lead; de rest komt als er meer dan één persoon in de inbox werkt.
- Website-chatwidget. De drie gevraagde kanalen zijn er; een widget is een vierde webhook op
  dezelfde tabellen.

## Controle na deploy

```bash
# WhatsApp verify-handshake (verwacht: de challenge terug)
curl -s "https://www.autosleutel24.nl/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=<WHATSAPP_VERIFY_TOKEN>&hub.challenge=ping"
# Ongetekende POST (verwacht: 401)
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://www.autosleutel24.nl/api/webhooks/whatsapp -d '{}'
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://www.autosleutel24.nl/api/webhooks/resend -d '{}'
```

## Veilig en stabiel live

Wat er al in zit: beide webhooks weigeren alles zonder geldige handtekening en antwoorden 503
zolang hun secret ontbreekt; het provider-id is uniek, dus een retry slaat niets dubbel op;
alleen `owner` en `kantoor` kunnen lezen en schrijven (RLS); de assistent heeft geen tools,
staat standaard op `draft`, en een menselijke reply zet `auto` uit.

Extra remmen:

- `INBOX_AI_AUTO=0` in Vercel = noodstop: elke `auto`-thread gedraagt zich als `draft`,
  zonder deploy of databasewijziging. Terug met `1` of door de variabele te verwijderen.
- Drie assistent-antwoorden op rij zonder medewerker ertussen → de assistent stopt op die
  thread en meldt het op Telegram. Dit vangt gesprekken met een andere bot of autoresponder.
- `maxDuration = 120` op de drie routes, zodat een trage modelaanroep niet halverwege wordt
  afgekapt.

Uitrol in deze volgorde, elke stap los terug te draaien:

1. Migratie 0105 (lege tabellen, raakt niets bestaands).
2. `ANTHROPIC_API_KEY` → formulieren krijgen concepten. Lees er een week lang 20–30 van voordat
   iemand een thread op `auto` zet; begin met `auto` alleen op WhatsApp, waar antwoorden kort zijn.
3. Resend-webhook eerst op de preview-URL, met je eigen testmail; daarna pas op productie.
4. Meta-webhook pas als `wacli` uit kan; de registratie beëindigt die sessie toch.

Beheer:

- Secrets alleen in Vercel-env, nooit `NEXT_PUBLIC_`. Het Meta System-User-token heeft geen
  vervaldatum: bij een vermoeden van een lek direct intrekken in Business Settings en een nieuw
  maken. `RESEND_WEBHOOK_SECRET` kun je in Resend met één klik roteren.
- Fouten zijn zichtbaar op drie plekken: Vercel → Logs (`[inbox]`, `[whatsapp]`, `[resend]`),
  Resend → Webhooks (afgewezen leveringen + retries), Meta → App → Webhooks (foutpercentage).
- Supabase: zet Point-in-Time Recovery aan op het Autosleutel24-project als dat nog niet zo
  is; de inbox bevat klantcorrespondentie.
- AVG: verwerkingsregister aanvullen met Meta (WhatsApp Business Data Processing Terms),
  Resend (DPA) en Anthropic (DPA, geen training op API-verkeer); privacyverklaring noemt dat
  berichten met AI-ondersteuning worden beantwoord. Bewaartermijn nog niet geautomatiseerd:
  een nachtelijke cron die gesloten threads ouder dan 12 maanden verwijdert is tien regels,
  zodra je de termijn kiest.

## Gesprekken v2 en pipeline (`CRM_INBOX=v2`)

Status: gebouwd op branch `claude/inbox-v2`, migratie `0160_inbox_v2.sql`. Staat uit tot de
deployment `CRM_INBOX=v2` krijgt (build-time, dus opnieuw deployen). Zonder die variabele is
`/admin/gesprekken` het scherm dat het was en bestaat `/admin/leads/pipeline` niet (404).

Aanzetten, in deze volgorde:

1. Voer `supabase/migrations/0160_inbox_v2.sql` uit en daarna `0161_inbox_queue_waiting.sql`
   (0161 vervangt alleen de functie `inbox_queue`; het scherm werkt ook zonder, maar kan dan bij
   veel verkeer de langst wachtende klant missen en telt een mislukte verzending als antwoord). Alleen nieuwe objecten
   (`inbox_contact_state`, `inbox_notes`, functie `inbox_queue`); 0105 verandert niet, dus een
   deployment zonder de variabele kan dezelfde database blijven gebruiken.
2. Zet `CRM_INBOX=v2` op de deployment en deploy opnieuw.
3. Terug: haal de variabele weg en deploy opnieuw. De tabellen mogen blijven staan.

Wat er anders is:

- **Eén rij per klant.** Threads en assistentgesprekken met hetzelfde nummer of e-mailadres zijn
  één rij met één tijdlijn (`src/lib/inbox/queue.ts`, getest in `tests/unit/inbox-queue.test.mjs`).
- **Wacht op ons**, langst wachtend bovenaan. De klok start bij het eerste bericht na ons laatste
  verzonden antwoord; een mislukte verzending telt niet als antwoord. Een niet-geslaagd
  assistentgesprek wacht 3 dagen op terugbellen. Een bericht dat 14 dagen onbeantwoord is, verlaat
  de wachtrij en staat onder Afgehandeld met het label "Niet beantwoord".
- **Snooze** houdt een gesprek vast tot het gekozen moment. Schrijft de klant eerder, dan vervalt
  de snooze. Loopt hij af zonder reactie, dan komt het gesprek als herinnering terug in de wachtrij.
- **Afhandelen** sluit de open threads van de klant (zoals het oude scherm) en legt het moment
  vast; een nieuw bericht heropent het gesprek via de bestaande webhooks.
- **Toewijzen, interne notities, volgende stap.** Een notitie bij een klant met lead gaat naar
  `lead_notes`, anders naar `inbox_notes`. De volgende stap is de open `lead_followup`-taak (0123),
  dezelfde die Leadopvolging toont.
- **Pipeline** (`/admin/leads/pipeline`): kolommen komen uit de bestaande statussen
  (`src/lib/leadPipeline.ts`); Ingepland is een lead met een niet-geannuleerde klus. Verplaatsen
  stuurt dezelfde PATCH als de knoppen in de leadlijst; Verkocht vraagt het bedrag.
- De lijst wordt elke 20 seconden opnieuw gelezen zolang het tabblad zichtbaar is (geen websocket).

Niet in deze versie: WhatsApp-sjabloonberichten buiten het 24-uursvenster (het scherm biedt dan
bellen of WhatsApp openen), media uit WhatsApp, pushmeldingen.

Zonder database bekijken: `CRM_PREVIEW=1 CRM_INBOX=v2 CRM_UI=studio npx next dev` toont beide
schermen met voorbeeldgegevens; er wordt niets opgeslagen.
