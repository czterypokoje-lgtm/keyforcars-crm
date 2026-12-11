# KeyForCars CRM: canlıya alma kontrol listesi

*24 Kasım 2026, branch `main`. Koddan doğrulandı: `npx tsc --noEmit` `src/` için temiz,
`scripts/check-kfc-*.mts`, `check-workshop-time.mts` ve `test-keyforcars-inventory.mjs` geçiyor.
Eksik olan kod değil, kurulum ve bağlantılar. Sırayla gidin; her bölüm bir öncekine dayanır.*

---

## 0. Önce karar (patron)

| # | Karar | Neden şimdi |
|---|---|---|
| 1 | **Vercel hangi repoyu izliyor?** Yerelde üç remote var: `origin` = uroborosoftware/keyforcars-crm, `mine` = czterypokoje-lgtm/keyforcars-crm, `autoslutel`. Vercel projesi `keyforcars-crm` (team Nethoreca) bağlı; production branch `main` olmalı. | Yanlış repoya push = müşteri eski kodu görür. |
| 2 | **Verwerkersovereenkomst (veri işleme sözleşmesi) imzalı mı?** | WooCommerce anahtarları girildiği an gerçek müşteri adı/adres CRM'e akar. İmzasız girilmez. |
| 3 | **Sendcloud kullanılacak mı?** | Hayırsa CRM kendi QR etiketini basar, kargo elle yazılır. Evetse 3 env + method id. |
| 4 | **Bu fazda ElevenLabs var mı?** (werkplaats ajanı, konuşma senkronu) | Yoksa bölüm 3.6 ve 3.7 atlanır, `Gesprekken` ekranı boş kalır. |

---

## 1. Altyapı

### 1.1 Supabase (EU, mevcut proje `lzdwxkhlscsitstxdgar`)

- [ ] `supabase` CLI kur (yerelde yok), `supabase link --project-ref lzdwxkhlscsitstxdgar`.
- [ ] Migration'lar sırayla **0000 → 0104** (`supabase db push`). Hiçbir zaman boş bir veritabanına baştan uygulanmadı (plan §1.6); hata verenleri düzeltip not alın. Özellikle:
  - `0101` → `pg_cron` ve `pg_net` extension ister (Supabase dashboard → Extensions'ta açık olmalı).
  - `0104` → `btree_gist`.
- [ ] `supabase/kfc-preview.sql` → `kfc_stock_state` + özel `kfc-stock-photos` bucket. Fotoğraflar buraya gider.
- [ ] `seed-kfc-demo.sql`, `seed-kfc-finance-demo.sql`, `deploy/keyforcars-demo/workshop-demo-seed.sql`: **canlıya asla**.
- [ ] Artikel ana listesi: `set -a; . ./.env.local; set +a; node scripts/kfc-seed-articles.mjs` (1.704 kart → `kfc_articles`; alış fiyatı null kalır, inkoop ile dolar).
- [ ] Authentication → URL Configuration: Site URL = CRM adresi, Redirect URL'e `<adres>/admin/auth/callback` ekle. Yoksa login dönmez.
- [ ] Yeni `kfc_*` tablolarında `anon`/`authenticated` için grant olmadığını bir kez kontrol et (`kfc-preview.sql` bunu yapıyor, 0090+ için `\dp` ile bak).

### 1.2 Vercel (proje `keyforcars-crm`, `prj_jxZy8TGIv9Ch3e4Zxrjuu9PeO1qC`)

- [ ] Git bağlantısı: doğru repo + production branch `main`. Function region `fra1`.
- [ ] Settings → Deployment Protection: **kapalı** veya müşteri için Protection Bypass. Açık kalırsa müşteri Vercel login sayfası görür (HANDOFF §7 ile aynı tuzak).
- [ ] Env değişkenleri: bölüm 2.
- [ ] Cron: `vercel.json` iki cron kaydeder. `openai-paid-jobs` bu install'da 404 döner (zararsız). `kfc-reconcile` (her gece 03:00) **`CRON_SECRET` olmadan 503** döner.
- [ ] Build: `prebuild` A-Key kataloğunu üretir (`npm run catalog`); Vercel'de çalışır, süre ekler ama gerekir (`src/lib/catalog.json` gitignore'da).

### 1.3 Alan adı

- [ ] `crm.<müşteri alan adı>` → CNAME `cname.vercel-dns.com` (DNS'i kim yönetiyorsa).
- [ ] `NEXT_PUBLIC_SITE_URL` bu adres.

---

## 2. Env değişkenleri

**Zorunlu (bunlar yoksa açılmaz / Vercel'de bozuk çalışır)**

| Değişken | Değer / not |
|---|---|
| `CRM_INSTALL` | `keyforcars` |
| `KFC_STOCK_STORE` | `supabase` — yoksa stok diske yazmaya çalışır, Vercel'de patlar |
| `NEXT_PUBLIC_SUPABASE_URL` | yeni proje |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yeni proje |
| `SUPABASE_SERVICE_ROLE_KEY` | yeni proje, sadece server |
| `NEXT_PUBLIC_SITE_URL` | `https://crm.…` |
| `CRON_SECRET` | rastgele; Vercel cron'u `Authorization: Bearer` ile kendisi gönderir |

**Modül başına (bölüm 3'e göre)**

| Modül | Değişkenler |
|---|---|
| Siparişler (3 mağaza) | `WOO_KEYFORCARS_KEY/SECRET/WEBHOOK_SECRET`, `WOO_KLAPSLEUTELS_…`, `WOO_REMKEYS_…` |
| Kargo etiketi | `SENDCLOUD_PUBLIC_KEY`, `SENDCLOUD_SECRET_KEY`, `SENDCLOUD_SHIPPING_METHOD_ID` (opsiyonel) |
| Werkplaats ajanı | `KFC_WORKSHOP_AGENT_TOKEN` (≥ 32 karakter) |
| Konuşmalar (ElevenLabs) | `ELEVENLABS_API_KEY`, `KFC_REVIEW_AGENT_IDS` |

**Canlıda boş kalacaklar:** `KFC_DEMO_MODE`, `KFC_LOCAL_MODEL`, `CRM_PREVIEW`, `NEXT_PUBLIC_HIDE_CONSENT`, `PREVIEW_DEMO_*`. Autosleutel24'e ait hiçbir anahtar (Telegram, Mollie, Resend, Google Ads, Maps) bu projeye girmez; bu install'da onları okuyan rota ya 404 ya da kullanılmıyor.

`.env.example` bugün bu listeyle güncellendi.

---

## 3. Modül → bağlantı → eksikse ne olur

### 3.1 Siparişler (WooCommerce, 3 mağaza) — ana paket
- Her mağazada WooCommerce → Settings → Advanced → REST API → **Read/Write** anahtar (CRM tek şey yazar: kargolanınca `completed`).
- Her mağazada 2 webhook: `order.created` ve `order.updated` → `https://<crm>/api/woo/keyforcars.nl` (ve `klapsleutels.nl`, `remkeys.com`). Secret = `WOO_<SHOP>_WEBHOOK_SECRET`.
- İlk yükleme (backfill): `Bestellingen` ekranından, owner, mağaza + tarih seçerek (`/api/admin/kfc-orders` → `importPage`). Webhook'tan önce yapılmazsa eski siparişler gelmez.
- Gece 03:00 `kfc-reconcile`: son 72 saat + kaçan `completed` yazımları. `kfc_import_runs` tablosu izlenmeli.
- **Tuzak:** WooCommerce 5 başarısız teslimattan sonra webhook'u kapatır. CRM 5xx verirse siparişler sessizce durur; reconcile yakalar ama 1 gün gecikir.

### 3.2 Picklijst → etiket → kargo
- Sendcloud anahtarları varsa parsel orada açılır, kargo + takip geri gelir. Yoksa `bestellingen/<id>/label` kendi QR etiketi.
- `Verzendinstellingen` ekranı (gönderici adresi) canlıda bir kez doldurulmalı.
- Sipariş `processing` değilse etiket verilmez (tasarım gereği).

### 3.3 Stok (Artikelen, productzoeker, sayım, raf, etiket)
- 1.1'deki migration + `kfc-preview.sql` + `kfc-seed-articles.mjs` + `KFC_STOCK_STORE=supabase`. Bu install'da (`CRM_PREVIEW` yokken) defter tabloları (`kfc_stock_moves`) kullanılır, JSON değil.
- El terminali etiketleri okumalı (kabul testi 6.7).
- **Barkodlar:** mağaza verisinde ve profillerde sıfır EAN var. Sayımda barkod bağlama özelliği (`Koppel barcode … aan …` düğmesi, `kfc_articles.ean`, çakışma koruması 0134) **güncel KeyForCars dalında** var: `autoslutel/sync/kfc-2026-11-22` / `uroborosoftware/autosleutel-crm-erp`. Bu yerel `main` (20 Kas) o kodu ve 0106–0142 migration'larını içermiyor. Sayımın patlaması bundan: müşteri eski kodla, 0105'te duran veritabanıyla saydı. Çözüm: o daldaki `docs/keyforcars-installatie.md` runbook'u (yedek → `kfc_apply_0104z_0106-0134.sql` → `kfc_apply_0135-0140.sql` → install marker) + o dalın deploy'u.

### 3.4 Müşteri hesapları, faturalar, banka
- Dış bağlantı yok. Banka = CAMT.053 veya CSV dosyası yükleme (`/admin/bank`). Fatura = PDF; **e-posta gönderimi yok** (Resend kodu sadece lead/sipariş maili için, bu install'da pasif). Müşteriye fatura e-postası isteniyorsa yeni iş.

### 3.5 Leads
- `/api/leads`, WhatsApp ve ElevenLabs webhook'ları bu install'da 404. **Site formları için kapı var (11 Aralık):** her mağazanın iletişim/offerte formu `https://<crm>/api/woo/<shop>/form` adresine `X-Form-Secret` başlığıyla post eder; secret = `WOO_<SHOP>_FORM_SECRET`. Secret yoksa 503 döner ve form Gesprekken'e düşmez. Gelen form Gesprekken'de "Websiteformulier" kanalında görünür.

### 3.6 Gesprekken (ElevenLabs konuşmaları)
- Elle senkron: `ELEVENLABS_API_KEY` + `KFC_REVIEW_AGENT_IDS`.
- Otomatik (30 dk): Supabase edge function `kfc-conversation-sync` deploy + secret'ları (`KFC_ELEVENLABS_HISTORY_KEY`, `KFC_HISTORY_TRIGGER_KEY`, `KFC_REVIEW_AGENT_IDS`) + Vault'ta `kfc_history_sync_enabled=true`, `kfc_history_sync_url`, `kfc_history_trigger_key` (0101 bunları okur). Bunlar yoksa cron sessizce hiçbir şey yapmaz.

### 3.7 Werkplaatsagenda + ajan
- `/admin/agenda` çalışır, `kfc_workshop_hours` ve `kfc_workshop_service` 0104 ile varsayılan dolu; müşteri saatlerini `/api/admin/workshop/settings` üzerinden düzeltir.
- ElevenLabs tarafında Workshop Service ajanının iki tool'u `…/api/agent/workshop/availability` ve `…/appointments`, header `Bearer <KFC_WORKSHOP_AGENT_TOKEN>`. Konsol kurulumu bu repoda belgelenmedi; `docs/elevenlabs-console-setup.md` Autosleutel ajanlarını anlatır, KeyForCars için ayrı yazılmalı.

### 3.8 Staff Assistant (sohbet)
- Vercel'de model yok: deterministik intent'lerle çalışır (sipariş no, SKU, rapor). Doğal dil için `deploy/keyforcars-ollama` (VPS, loopback Ollama) + `KFC_LOCAL_MODEL=1`. Opsiyonel.

### 3.9 Boş kalacak ekranlar (veri kaynağı yok)
`Advertentieklikken`, `Klikfraude`, `WhatsApp en advertenties`, Google/Bing reklam maliyeti: hepsi autosleutel24.nl'nin kendi `proxy.ts` toplayıcısından beslenir; KeyForCars'ın WordPress mağazalarında toplayıcı yok (plan §1.4). Google/Bing API istemcisi bilerek yazılmadı. **Öneri:** go-live için menüden gizle (`KEYFORCARS_NAV`, `AdminNav.tsx`) ya da "binnenkort" etiketi; aksi halde müşteri "bozuk" sanır.
`Boekhoudtest` menü maddesi de müşteriye gösterilecek bir şey değil.

---

## 4. Kullanıcılar ve roller
- Roller: `owner`, `kantoor`, `magazijn`, `inpak` (`monteur` bu install'da anlamsız).
- Oluşturma: yeni projenin URL + service-role key ile `node scripts/crm-user.mjs <e-posta> <rol>`. **`--invite` kullanma**: davet maili yönlendirmesi Autosleutel'e bakar. Şifreyi owner Supabase → Authentication → Users'tan koyar.
- Uygulama içi kullanıcı yönetimi yok (`/api/admin/crm-users` sadece GET). Her yeni çalışan = script. Kabul edilebilir; değilse yeni iş.

---

## 5. Güvenlik kapısı (teslimden önce, atlanmaz)
- [ ] Bu projede Autosleutel24'ün hiçbir Supabase anahtarı yok (`.env.local` kontrol: yeni proje ref'i `lzdwxkhlscsitstxdgar`).
- [ ] `KFC_DEMO_MODE` ve `CRM_PREVIEW` prod'da tanımsız.
- [ ] Deployment Protection kararı verildi (1.2).
- [ ] `KFC_WORKSHOP_AGENT_TOKEN`, `CRON_SECRET`, Woo webhook secret'ları rastgele ≥ 32 karakter; chat'e/dokümana yapıştırılmadı.
- [ ] Woo anahtarları ancak sözleşme imzalandıktan sonra (0. bölüm, 2).
- [ ] Vercel'deki env'ler "Sensitive" işaretli.

---

## 6. Go-live günü kabul testi
1. Her rolden bir kullanıcı giriş yapar; `owner` fiyat görür, `magazijn` görmez.
2. `/` → `/admin/overzicht`'e döner; `/admin/monteurs`, `/blog`, `/api/leads` → 404.
3. Bir mağazada test siparişi: 1 dakika içinde `Bestellingen`'de; pick → etiket → verzonden → mağazada `completed` olur.
4. `curl -H "Authorization: Bearer $CRON_SECRET" https://<crm>/api/cron/kfc-reconcile` → `ran` 3 mağaza, `skipped` boş.
5. İki telefondan aynı artikelde sayım; ikinci "opnieuw proberen" alır, ilki kaybolmaz.
6. CAMT.053 dosyası yüklenir, açık fatura eşleşir.
7. El terminali basılı etiketi okur, doğru ürün açılır.
8. NL/EN geçişi her ekranda (sağ alt).
9. Telefonda (gerçek cihaz) picklijst ve sayım kullanılabilir.
10. `curl -s https://<crm>/api/health` → 200. 503 ise gövde hangi kontrolün düştüğünü söyler (veritabanı, install işareti, mağaza başına son webhook / son reconcile, bekleyen olaylar). Aynı adres uptime monitöre verilir.
11. Facturen: concept oluştur (numarasız), "Verzonden" yap → sıradaki I-numarası; "Creditfactuur maken" → aynı seride credit, müşteri bakiyesi 0.
12. Veritabanında bugün çalıştırılması gereken SQL, sırayla, deploy yeşil olduktan sonra: `0154_invoice_number_on_issue.sql`, `0155_sales_credit_invoice.sql`, `0157_kfc_integrity.sql` (NOTICE çıktısındaki tekrar eden SKU'lar elle temizlenir), `0158_kfc_blind_receiving.sql` (kör teslim alma açık başlar; Instellingen'den kapatılabilir), `0159_kfc_pending_counts.sql`.
12b. İkinci deploy sonrası, tek dosya: `supabase/kfc_apply_0160-0164.sql` (betalingsherinnering 0160, siparişten fatura 0161, Teamassistent 0162 + bilgi/öğrenme 0163, rapor düzeltmeleri 0164). Ardından `node scripts/kfc-seed-assistant-docs.mjs > /tmp/docs.sql` çıktısını da çalıştırın (asistanın el kitabı bilgisi). Vercel env: `ANTHROPIC_API_KEY`; isteğe bağlı `KFC_ASSISTANT_DAILY_BUDGET_CENTS` (varsayılan 1500).
13. Inkoop zinciri: siparişsiz fatura satırı kaydet → Inkoop'ta "Van inkoopfactuur …" order görünür → magazijn olarak teslim al (beklenen adet gizli) → fazla/eksik sayımda kantoor'da "Afwijkingen bij ontvangst" → Voorraad'da "Te tellen na ontvangst" kartından raf sayımı → fatura "Boeken".

---

## 7. WooCommerce'ten sadece siparişleri aldık; başka ne var, neden almadık

**Neden sadece sipariş:** 18 Kasım kararı (plan §P): sözleşme imzalanmadan müşteri kişisel verisi bize gelmesin. Bu yüzden `kfcWoo.ts` siparişte e-postayı SHA-256 hash'ler, sadece etiket için gereken teslimat adresini tutar; `customers` uç noktasına hiç gitmez. İkincisi, "lead" WooCommerce'te bir kavram değil; aşağıda.

| Kaynak | Woo REST'te var mı | Ne verir | Öneri |
|---|---|---|---|
| `/wc/v3/products` + `variations` | Evet | SKU, fiyat, **stok adedi**, resim, kategori, EAN (meta) | **Faz 2'nin ilki.** Plan §1.10'daki "ana artikel listesi hazır değil" sorununu çözer, stok senkronunun (Picqer al/yap kararı) ön şartı. PII yok, hemen alınabilir. |
| `/wc/v3/customers` | Evet (sadece kayıtlı; misafir siparişler burada yok) | ad, e-posta, adresler, sipariş sayısı, toplam harcama | Sözleşmeden sonra. `Klanten` ekranı bugün B2B cari hesap (`kfc_customers`); webshop müşterisi ayrı bir liste olur. |
| `/wc/v3/coupons`, `/orders/{id}/notes`, `/orders/{id}/refunds`, `/products/reviews` | Evet | kupon kullanımı, sipariş notları, iadeler, yorumlar | İade zaten siparişle geliyor. Diğerleri rapor isteniyorsa. |
| `/wc-analytics/*` (Woo Admin) | Evet | hazır satış raporları | Gerek yok, CRM kendi hesaplıyor. |
| **Lead'ler** (iletişim formu, WhatsApp tıklaması, telefon, terk edilmiş sepet, canlı sohbet) | **Hayır.** Bunlar WordPress eklentilerinde (Contact Form 7 / WPForms / Gravity / Fluent, sepet eklentileri) kendi tablolarında durur. | | Her eklentinin webhook'u (çoğunda var) → CRM'de yeni bir giriş noktası. Bugün `/api/leads` bu install'da 404 ve Autosleutel'in form şemasını bekler; KeyForCars için `/api/woo/<shop>` gibi imza kontrollü küçük bir `/api/kfc/lead` rotası + 3 mağazada form webhook'u gerekir (plan §1.4'teki "mağazalara küçük toplayıcı" bu). PII olduğu için yine sözleşme sonrası. |

Kısa cevap: alınmaması bir unutma değil, iki sebep: kişisel veri kararı ve lead'lerin Woo'da olmaması. Sırası: önce `products` (riski yok, stok için gerekli), sözleşme imzalanınca `customers` ve form webhook'ları.
