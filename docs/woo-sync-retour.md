# Webshop-voorraadsync en retouren (KeyForCars)

Migration `supabase/migrations/0132_kfc_woo_stock_sync.sql`. Nothing is sent to any
WooCommerce shop until the owner switches a shop on (below). Branch: `claude/woo-sync-retour-81da2d`.

## What it does

**Stock push (CRM → WooCommerce).** The CRM ledger is the master. Every stock move
(`kfc_stock_moves`: sale, POS sale, receipt, count, transfer, return, correction,
assembly), every order reservation (`kfc_reservations`) and every job reservation
(`kfc_job_stock`) queues its article in `kfc_woo_stock_outbox` through database
triggers — so the POS (0129), receipts and counts need no code of their own. Only
articles that a shop actually lists are queued, so Autosleutel24 (no shops) never
fills the queue.

The worker (`src/lib/kfcWooStock.ts`, `runStockPush`) claims due articles, computes
the sellable number per article — `kfc_webshop_position.available` (shelves minus
order and job reservations minus van stock), never below 0 — and sends only changed
numbers through `POST /products/batch` and `POST /products/<parent>/variations/batch`,
100 items per request, one request per `WOO_STOCK_PUSH_INTERVAL_MS` (default 1000 ms),
at most `WOO_STOCK_PUSH_MAX_REQUESTS` (default 30) per shop per batch. HTTP 429/503
stops that shop for the run; failed articles back off 1, 2, 4 … minutes (max 6 h).
Claims use `FOR UPDATE SKIP LOCKED`, so parallel runs are safe; a re-queue during a
push is never lost (settle only deletes the row version it claimed).

Where the worker runs:
- `GET /api/cron/kfc-woo-stock` (Bearer `CRON_SECRET`) — the main worker, see "Scheduler".
- After every WooCommerce order webhook (`/api/woo/<shop>`), with an 8 s budget.
- After a return is booked ("Retour ontvangen").
- At the end of the nightly `/api/cron/kfc-reconcile` (already scheduled 03:00).
- By hand on the status screen.

**Mapping.** `kfc_woo_products` holds every product/variation per shop with its
article by SKU (case-insensitive): `ok` (pushed), `unmapped`, `ambiguous` (SKU on
several articles, or twice in one shop), `no_stock` (the shop does not manage stock
for it; a variation whose stock is managed on the parent counts as no_stock). Built
by "Koppelingen verversen" (GET requests only). Manual links survive a refresh.

**Returns.** On a shop order (`/admin/bestellingen/<id>`) the card "Terugbetaling en
retour" shows per line: shipped · refunded (from the Woo refund's line items,
meta `_refunded_item_id`) · received back, with a status (Retour verwacht / Deels
retour / Terugbetaald en retour / Retour zonder terugbetaling). "Retour ontvangen"
(scan the item — code, SKU, EAN or supplier ref via `findArticlesByScan` — or press
the line's button): quantity, condition, location, linked refund, note.
- new / opened → `return` move to the chosen location (a shelf, or quarantine when it
  may not be sold as new);
- defect → `return` move into quarantine plus a `correction` move out of it
  ("Afgeschreven: defecte retour"), in one transaction.

`kfc_receive_return` books once per idempotency key (the browser keeps the key for
retries) and refuses more than shipped minus already returned, like 0113.
`/admin/retouren` lists refunds whose goods have not come back (last 120 days) and
recent receipts. A refund without line items is listed as "alleen bedrag".

## Screens

| Path | Who | What |
| --- | --- | --- |
| `/admin/webshop-sync` | office, KeyForCars | per shop: mode, last push, mapping counts, errors; queue length, retries; "Wachtrij nu verwerken", "Proefrun", "Alles opnieuw in de wachtrij", "Nu pushen" for one article |
| `/admin/webshop-sync/koppelingen` | office, KeyForCars | unmapped / ambiguous / no-stock products, manual link |
| `/admin/retouren` | warehouse roles | refunds awaiting goods, recent returns |
| `/admin/bestellingen/<id>` | warehouse roles (booking: owner, kantoor, magazijn) | refund ↔ return per line, "Retour ontvangen" |

API: `/api/admin/kfc-woo-stock` (office), `/api/admin/kfc-returns` (warehouse,
`canBookReturns`), `/api/cron/kfc-woo-stock` (cron). Nav: "Retouren" under Magazijn,
"Webshop-sync" (Sync-status, Koppelingen) under Kantoor in `KfcShell.tsx`.

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `WOO_KEYFORCARS_STOCK_PUSH` | off | `off` · `dry` (log what would be sent) · `on` (live) |
| `WOO_KLAPSLEUTELS_STOCK_PUSH` | off | same, klapsleutels.nl |
| `WOO_REMKEYS_STOCK_PUSH` | off | same, remkeys.com |
| `WOO_STOCK_PUSH_INTERVAL_MS` | 1000 | pause between Woo requests (min 200) |
| `WOO_STOCK_PUSH_MAX_REQUESTS` | 30 | batch requests per shop per worker batch |
| `WOO_<SHOP>_KEY` / `_SECRET` | — | existing REST keys; need **Read/Write** for the push |
| `CRON_SECRET` | — | existing; protects the cron route |

`CRM_READONLY=1` or `CRM_PREVIEW` turns `on` into `dry`. The status screen shows the
effective mode per shop. A shop without key/secret is always off.

## Switching on (per shop)

1. Apply migration 0132 to the **KeyForCars** Supabase project (it is harmless on
   Autosleutel24 — no shops, nothing queued — but not needed there).
2. Make sure the shop's REST key has Read/Write permission.
3. `/admin/webshop-sync` → "Koppelingen verversen" for the shop. Fix the rows on
   `/admin/webshop-sync/koppelingen` (Aandacht nodig): give SKUs to articles, link by
   hand, resolve doubles, and switch on "Manage stock" in Woo for products that should
   follow the CRM.
4. Set `WOO_<SHOP>_STOCK_PUSH=dry` in Vercel, redeploy, press "Alles opnieuw in de
   wachtrij", then "Proefrun" (or let the worker run). Check "Laatste runs": the
   preview lists `SKU: van→naar`.
5. Happy → set `WOO_<SHOP>_STOCK_PUSH=on`, redeploy, press **"Alles opnieuw in de
   wachtrij"** again (dry runs consume the queue, and articles whose only shops were
   off are settled; this forces one full sync), then "Wachtrij nu verwerken".
6. Switching a shop off: env var back to `off` (or removed) + redeploy.

### Scheduler

`vercel.json` was deliberately **not** changed: it is shared by both installs and a
sub-daily cron fails the deploy on a Vercel Hobby plan. Pick one:
- Vercel Pro: add `{ "path": "/api/cron/kfc-woo-stock", "schedule": "*/5 * * * *" }` to
  `vercel.json` crons (the route answers 404 on Autosleutel24).
- Any external scheduler (cron-job.org, GitHub Actions, Supabase `pg_cron` + `pg_net`):
  `GET https://<keyforcars-crm>/api/cron/kfc-woo-stock` with header
  `Authorization: Bearer <CRON_SECRET>`, every 2–5 minutes.

Without it, pushes still happen after every order webhook, every booked return and
nightly — but a POS sale or a receipt would wait for the next of those.

## Needs allow-listing on KeyForCars (owner of `src/config/install.ts` / `src/proxy.ts`)

`KEYFORCARS_OUTSIDE` in `src/config/install.ts` must get:
- `/api/cron/kfc-woo-stock` — the worker (CRON_SECRET-checked in the route). Without
  it the proxy answers 404 and only the webhook / nightly / manual paths push.

Already reachable, no change needed: `/admin/webshop-sync…`, `/admin/retouren`,
`/api/admin/kfc-woo-stock`, `/api/admin/kfc-returns` (under `/admin/` and
`/api/admin/`), `/api/woo` and `/api/cron/kfc-reconcile` (already listed).

## Known limits

- Woo can sell the last unit between our read and our push; the order webhook
  re-queues the article and the next push corrects it. The CRM never pushes below 0.
- A number changed by hand in Woo admin is only corrected when the article changes in
  the CRM again, or with "Nu pushen" / "Alles opnieuw in de wachtrij" (forced).
- Woo's own "restock refunded items" is overwritten by the next push (the CRM decides).
- Returns need the line to be shipped through the CRM (a `sale` move); orders the shop
  completed before the import (`external`) cannot be returned into stock here.
- The old 0113 "Retour boeken" API action (`kfc-orders` `return`) still works; its
  moves appear in the history as "Retour" without a condition. `ReturnLine` in
  `OrderParts.tsx` and `shopReturnHistory` in `kfcOrders.ts` are no longer used by
  the order page but were left in place.
- Not run against a database or a shop: the migration and the Woo calls are
  type-checked code only.

## Webhook inbox and webshop customers (0151)

Migration `supabase/migrations/0151_kfc_woo_events_customers.sql`. Branch `feat/kfc-woo-events-customers`.

**Inbox.** `/api/woo/<shop>` now takes every webhook topic of a shop. After the signature check the
delivery is stored in `kfc_woo_events` (the same body twice is one row), the shop gets its 200, and the
event is handled afterwards. `X-WC-Webhook-Topic` decides what happens (`src/lib/kfcWooTopics.ts`):

| Topic | Effect |
| --- | --- |
| `order.created`, `order.updated` | order stored or refreshed (as before), buyer linked |
| `order.restored` | the same, and it overwrites the `trash` the CRM wrote |
| `order.deleted` | an order that has not shipped is closed and its reservations are released; a shipped order is kept |
| `customer.created`, `customer.updated` | the shop account's buyer is stored or refreshed |
| `customer.deleted` | the account link is removed; the buyer and their orders stay |
| anything else (products, coupons) | stored, marked `ignored` |

A failed event is retried after 1, 2, 4 … minutes (at most 6 hours, 8 attempts) by `drainEvents`
(`src/lib/kfcWooEvents.ts`), which runs after every webhook, in `/api/cron/kfc-woo-stock` and in the
nightly `/api/cron/kfc-reconcile`. Handled events are deleted after 30 days, failed ones after 90
(the payload is personal data). `/admin/webshop-sync` shows per shop the last delivery and the failures.

**Webshop customers.** Every order gets a buyer in `kfc_shop_customers`: one row per e-mail address,
or per phone number when the order has no e-mail. Name and address follow the newest order. Orders
link through `kfc_shop_orders.shop_customer_id`. Most buyers are guests, so the buyer comes from the
order's billing block; a registered shop account is remembered in `kfc_shop_customer_accounts`.
`kfc_customers` (the B2B ledger accounts) is untouched: buyers do not show up in receivables or in the
bank matching. Screens: `/admin/klanten/webshop` (list, search) and `/admin/klanten/webshop/<id>`
(details and all orders); the order page links to the buyer for office roles.

### Switching on

1. Apply migration 0151 to the KeyForCars Supabase project. Until then the new code behaves as
   before: deliveries are handled directly, no buyers are created.
2. Deploy. Existing orders get their buyer during the next nightly reconcile (500 per call until
   done). To do it at once, in the SQL Editor, repeat until it returns 0:
   ```sql
   select public.kfc_backfill_shop_customers(5000);
   ```
3. In each shop (WooCommerce → Settings → Advanced → Webhooks) keep the existing order webhooks and
   add, with the same delivery URL `https://<crm>/api/woo/<shop>` and the same secret
   (`WOO_<SHOP>_WEBHOOK_SECRET`): **Order deleted**, **Order restored**, **Customer created**,
   **Customer updated**, **Customer deleted**. Status "Active", API version "WP REST API v3".
   A shop that has no webhooks yet needs **Order created** and **Order updated** as well (seven in all).

   Or let the script do it through the shop's REST key (`scripts/kfc-woo-webhooks.mjs`; it reads
   `WOO_<SHOP>_KEY`, `_SECRET` and `_WEBHOOK_SECRET` from `.env.local` and never prints them):
   ```bash
   node --env-file=.env.local scripts/kfc-woo-webhooks.mjs klapsleutels.nl --crm https://<crm>
   ```
   That only looks: it lists each topic as ok, switched off or missing. Add `--apply` to create the
   missing ones and switch a paused or disabled one back on; it never touches a webhook that delivers
   somewhere else, and a second run changes nothing. While the old receiver is still live, add
   `--topics order.created,order.updated` (it would store a customer delivery as an order). Run it
   without `--apply` now and then: WooCommerce disables a webhook after 5 failed deliveries and tells
   nobody.
4. Check `/admin/webshop-sync` → "Meldingen van de webshops": each shop shows a last delivery after a
   test order.

### Known limits (0151)

- The receiver and the event handling are type-checked and linted; the SQL is tested on PGlite
  (`tests/pglite/woo-events-customers.test.mjs`) and the topic routing in
  `tests/unit/kfc-woo-topics.test.mjs`. Nothing was run against a real shop or the live database.
- Two e-mail addresses of one person are two buyers; there is no merge screen.
- No erase/anonymise function for a buyer yet. The order rows already held the same name and
  address (0097); a removal request needs both places handled.
- Products are not connected by this change. Site forms: see the next section.
- Nothing warns when WooCommerce disables a webhook (after 5 failed deliveries); the last-delivery
  time on the status screen is the only signal.

## Site forms → Leads and Gesprekken

The contact forms on the shops are Contact Form 7. Each submission can be posted to the CRM, where it
becomes a lead (`/admin/leads`, source `form:<shop>`) with the message as a note, and a thread in
Gesprekken so the office can answer by e-mail from the CRM. The shop's own form mail keeps going out.

Endpoint: `POST https://<crm>/api/woo/<shop>/form` (`src/app/api/woo/[shop]/form/route.ts`), server to
server from WordPress. It needs the header `X-Form-Secret: <secret>` (or `Authorization: Bearer <secret>`)
and a JSON body with the form's fields. The submission goes through the same inbox as the webhooks
(`kfc_woo_events`, topic `form.submitted`): stored first, retried on failure, the same body twice is
one lead. No alert mail is sent by the CRM.

Which field is what (`src/lib/kfcFormFields.ts`): first the map on the URL, then the field name
(`email-*`, `tel-*`, `textarea-*`, `*bedrijf*`, `your-name` …), then the value (an e-mail address, a
phone number), and last the position (first plain text field = name, second = subject). Give the map
whenever a form has more than one plain text field.

### Switching on (per shop)

1. Vercel (`keyforcars-crm`): add `WOO_<SHOP>_FORM_SECRET` (`WOO_KEYFORCARS_FORM_SECRET`,
   `WOO_KLAPSLEUTELS_FORM_SECRET`) with a long random value, one per shop.
   Redeploy. Without the variable the endpoint answers 503 for that shop.
2. WordPress: install the plugin **CF7 to Webhook** (wordpress.org slug `cf7-to-zapier`). Open the
   contact form → the plugin's webhook tab → switch it on, method POST, and enter:
   - keyforcars.nl (form 283):
     `https://<crm>/api/woo/keyforcars.nl/form?name=text-572&email=email-352&company=text-bedrijf&subject=text-573&message=textarea-213`
   - klapsleutels.nl (form 546):
     `https://<crm>/api/woo/klapsleutels.nl/form?name=text-706&email=email-245&subject=text-703&message=textarea-607`
   - Custom header: `X-Form-Secret: <the value from step 1>`.
   The field names above were read from the shops' homepages on 30 Nov 2026; if a form is rebuilt,
   update the map. The plugin's labels differ per version; its documentation is at
   `cf7-to-webhook.valney.dev/docs`.
3. Test from a terminal first (expect `{"ok":true}`; 401 = wrong secret, 503 = variable missing):
   ```bash
   curl -s -X POST "https://<crm>/api/woo/keyforcars.nl/form" -H "Content-Type: application/json" -H "X-Form-Secret: <secret>" --data '{"text-572":"Test Persoon","email-352":"test@example.test","textarea-213":"Testbericht, mag weg."}'
   ```
   Then send the real form once. The lead appears in `/admin/leads`, the thread in Gesprekken, and
   `/admin/webshop-sync` shows `form.submitted` as the shop's last delivery.

### Known limits (forms)

- Not tried with the plugin or a live shop. The field mapping and the routing are unit-tested
  (`tests/unit/kfc-form-fields.test.mjs`, `tests/unit/kfc-woo-topics.test.mjs`); the endpoint and the
  lead writer are type-checked and linted only.
- CF7 to Webhook 5.0.1 and later send through WordPress's safe request function; a support thread
  reports "A valid URL was not provided" for some hosts. A public `https://` CRM address should pass.
- The shops' forms have no phone field, so these leads carry an e-mail address only.
- Spam is filtered by Contact Form 7 itself (reCAPTCHA / Akismet) before the plugin sends anything;
  the CRM adds no filter of its own.
- Other form plugins work too if they can post JSON with a custom header.
