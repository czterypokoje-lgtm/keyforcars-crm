# Test registry — CRM/ERP (autosleutel-crm-erp)

_First inventory: 21 Nov 2026, branch `feat/kassa`. Test code is the executable fact; this file says what must be protected, where the evidence is, and what is still missing. Success criteria live in the specs (`docs/P0-kesif.md`, migrations' header comments), not here._

## 1. Entry points

| Command | What | Needs |
|---|---|---|
| `npm run test:erp` | `node --test --env-file=.env.local "tests/erp/*.test.mjs"` — 15 scenario files | `.env.local` pointing at the **test** Supabase project `ysrebelulbmnbzyvnsic` + `CRM_TEST_EMAIL/PASSWORD`. `tests/erp/helpers.mjs` throws at import for any other project (guard verified by reading; the live Autosleutel24 env is refused before any write). |
| `node tests/erp/*.browser.mjs` | 3 Playwright scripts (article price, purchasing, inbox reports) | test project + running dev server (`ERP_TEST_BASE_URL`, default `http://localhost:3001`) + Playwright |
| `node --test tests/erp/inbox-routing.test.mjs` | pure, no database | nothing |
| `npx tsc --noEmit` | type check | — |

No CI workflow in the repo. No unit tests outside `tests/erp/`.

## 2. Asset map

| Area | Files | Level | Boundary | Assessment |
|---|---|---|---|---|
| Goods receipt (partial 8+2) | `s1-receive.test.mjs` (4) | integration | real Supabase (test project) | required; not run here |
| Assembly (parts → product) | `s3-assembly.test.mjs` (7) | integration | real Supabase | required; not run here |
| Job invoice / rates / shared stock | `s4-*.test.mjs` (3+2+2) | integration | real Supabase | required; not run here |
| Reservation (1 unit, 2 orders) | `s5-reservation.test.mjs` (2) | integration | real Supabase | required; not run here |
| Return of shipped line | `s6-return.test.mjs` (2) | integration | real Supabase | required; not run here |
| Stock movement report | `s7-stock-report.test.mjs` (3) | integration | real Supabase | required; not run here |
| Van stock | `p2-van-stock.test.mjs` (3) | integration | real Supabase | required; not run here |
| Customer accounts / lead follow-up | `p4-*.test.mjs` (2+2) | integration | real Supabase | required; not run here |
| Purchase document | `purchase-document.test.mjs` (4) | integration | real Supabase | required; not run here |
| Offers visible to technicians | `offers-visible.test.mjs` (2) | regression | real Supabase | Autosleutel24-only |
| Inbox routing | `inbox-routing.test.mjs` (3) | unit | none | **ran: 3/3 pass** |
| Browser flows | `*.browser.mjs` (3) | E2E | real Supabase + dev server | not run here |

Counts: 18 files (14 integration, 1 unit, 3 E2E scripts). Possibly stale: none found. Possibly duplicate: none found. **Missing areas: stock count (telling) and bulk count, barcode decoding, shipping labels, kassa/POS, invoice form/print.**

## 3. Required test points

States: `missing` · `in progress` · `unverified` · `covered` · `not applicable`.

| TEST-ID | State | Source | Input → expected | Level / purpose | Evidence / command |
|---|---|---|---|---|---|
| TEST-STOCK-001 | unverified | S1 | PO of 10, receive 8 then 2 → two `received` moves, PO closed, stock 10 | integration / critical path | `s1-receive.test.mjs` — needs test DB |
| TEST-STOCK-002 | **missing** | 0092 `kfc_count_bin` | count a bin to N (incl. 0) → level = N, one `count` move, retry with same key = no second move | integration / critical path | no test |
| TEST-STOCK-003 | **missing** | 0090 `kfc_bulk_count` | bulk count batch with photos → all lines or none; differences visible | integration / critical path | no test |
| TEST-STOCK-004 | unverified | S3 | assembly consumes parts, adds product, one transaction | integration / rule protection | `s3-assembly.test.mjs` |
| TEST-STOCK-005 | unverified | S5 | one unit, two paid orders → one reserved, one short | integration / rule protection | `s5-reservation.test.mjs` |
| TEST-STOCK-006 | unverified | S6 | partial return of shipped line → return move, stock up | integration / rule protection | `s6-return.test.mjs` |
| TEST-STOCK-007 | unverified | S7 | movement report totals = sum of moves | integration / rule protection | `s7-stock-report.test.mjs` |
| TEST-SCAN-001 | in progress | `voorraad/bulkScan.worker.ts` | served `public/vendor/zxing-wasm-3.1.6/zxing_reader.wasm` matches package SHA-256; Code128 `AS24-1-306996946`, `KFC-12345`, EAN-13 `8712345678906`, QR, DataMatrix decode with the worker's options | unit / critical path | ad-hoc script, **exit 0, 5/5 decoded, hash ok** (21 Nov). Move into `tests/` so it runs by default. |
| TEST-SCAN-002 | **missing** | bulk count | one phone photo with many labels (blur, angle, small) → every code read once | E2E / critical path | needs real label photos |
| TEST-SCAN-003 | **missing** (data) | `findArticlesByScan` | manufacturer EAN scan → article | integration / critical path | Autosleutel24 DB: **0 of 20 sampled articles have an EAN**, so only own labels (article code) match today |
| TEST-PROFILE-001 | covered (smoke) | product finder | `/admin/voorraad/p?q=KW02T` → redirects to `/p/KW02T`, photo + facts + stock per location | E2E smoke / critical path | manual browser check 21 Nov, live DB read-only |
| TEST-INV-001 | unverified | S4 | job invoice lines from job stock/rates | integration / rule protection | `s4-job-invoice.test.mjs`, `s4-job-rates.test.mjs` |
| TEST-INV-002 | covered (smoke) | facturen | `/admin/facturen/nieuw` renders form + live preview; existing invoice view + edit render | E2E smoke | manual browser check (preview ~20 s first load in dev) |
| TEST-INV-003 | **missing** | invoice totals | server recomputes subtotal/VAT/total from lines, rejects client totals | integration / rule protection | no test on `/api/admin/invoices` |
| TEST-SHIP-001 | **missing / unverifiable here** | verzending | create Sendcloud label for an order → label URL stored, order shipped | E2E / critical path | `SENDCLOUD_*` not set in this env; use `KFC_SHIPPING_TEST` sandbox |
| TEST-SHIP-002 | **missing (bug)** | install isolation | sender name defaults to the install's own brand | unit / regression | **Bug:** `src/app/admin/verzending/ShippingSetup.tsx:93,141` hard-code `'KeyForCars'`, shown on Autosleutel24 |
| TEST-SHIP-003 | unverifiable here | picklijst | paid Woo order → appears on pick list, pick, label | E2E / critical path | no Woo keys locally, 0 orders |
| TEST-ORDER-001 | **missing (bug)** | order detail | `/admin/bestellingen/<not-a-uuid>` → 404 | unit / regression | **Bug:** `getShopOrder` (`src/lib/kfcOrders.ts:76`) passes any string to a uuid column → 500 `invalid input syntax for type uuid` |
| TEST-POS-001 | **missing** | 0129 `kfc_pos_sale` | sale of 2 lines, cash 50 for 37,90 → paid invoice, 2 `sale` moves linked to it, cash payment 37,90 tendered 50 | integration / critical path | migration not applied anywhere yet |
| TEST-POS-002 | **missing** | 0129 | same `p_key` twice → one invoice, no double stock-out | integration / rule protection | — |
| TEST-POS-003 | **missing** | 0129 | PIN > total refused; cash short refused; closed session refused | integration / rule protection | — |
| TEST-POS-004 | **missing** | 0129 `kfc_pos_close` | expected cash = float + cash payments; difference on Z-report | integration / rule protection | — |
| TEST-INBOX-001 | covered | inbox | topic/inbox/tags routing | unit | `node --test tests/erp/inbox-routing.test.mjs` → exit 0, 3/3 |

## 4. Commands run (21 Nov 2026)

| Command | Exit | Result |
|---|---|---|
| `node --test tests/erp/inbox-routing.test.mjs` | 0 | 3 pass, 0 fail |
| `node <scratch>/barcode-check.mjs ~/Documents/autosleutel-crm-erp` | 0 | wasm hash ok, 5/5 decoded |
| `npx tsc --noEmit` (kassa files) | 0 for kassa/kfcPos/KfcShell | — |
| Browser sweep of 23 stock/invoice/shipping pages on localhost:3100 (live Autosleutel24 DB, GET only) | — | all 200; server errors: only the two bugs above |
| `npm run test:erp` | not run | refused by policy against the live env; needs the test project's env |

Not verified: every write path (count, receive, return, invoice save, label, kassa sale) — Autosleutel24's live DB has **0 stock levels, 0 moves, 0 counts, 0 POs, 0 webshop orders**, so nothing has exercised them with real data.

## 5. Next actions (highest priority first)

1. Point a copy of `.env.local` at the test project `ysrebelulbmnbzyvnsic` (URL, anon, service key, `CRM_TEST_EMAIL/PASSWORD`) and run `npm run test:erp` — turns 10 TEST-IDs from unverified into evidence.
2. Apply 0129 to the test project and add `tests/erp/pos.test.mjs` for TEST-POS-001…004.
3. Add `tests/erp/count.test.mjs` (TEST-STOCK-002/003) and move the barcode script into `tests/` (TEST-SCAN-001).
4. Fix the two bugs with a regression test each (TEST-SHIP-002, TEST-ORDER-001).
5. Before KeyForCars go-live: import EANs for articles (TEST-SCAN-003), Sendcloud sandbox label test (TEST-SHIP-001), one real Woo test order through pick → label (TEST-SHIP-003).
