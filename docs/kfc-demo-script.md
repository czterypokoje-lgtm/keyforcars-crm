# KeyForCars CRM — patron sunumu senaryosu (25-30 dakika)

Bu doküman, KeyForCars'ın sahibine canlı bir ortamda (asla gerçek müşteri
verisiyle) CRM'i baştan sona gezdirmek için adım adım bir senaryodur. Ekran
adları ve düğme metinleri bilerek **Hollandaca** bırakıldı — sahibin ekranda
göreceği şey budur. Her adımda: ekran yolu, ne tıklanır, izleyicinin neyi fark
etmesi gerektiği, ve tek satırlık "neden önemli" notu var.

## 0. Kurulum (sunumdan önce, ekranda gösterilmez)

**Hangi veritabanı — asla canlı.** `docs/keyforcars-installatie.md` §1 ve §4.1:
KeyForCars'ın gerçek projesi `lzdwxkhlscsitstxdgar`'dır, bu asla açılmaz.
Sunum, `CRM_SUPABASE_TEST_PROJECTS` listesinde duran bir test projesinde
yapılır (örn. ERP-test `ysrebelulbmnbzyvnsic`, veya yerel Supabase). Install
guard (`src/lib/supabase/installGuard.ts`) yanlış projeyi zaten 503 ile
reddeder — ama bir göz atmak zarar vermez: adres çubuğunda `NEXT_PUBLIC_SUPABASE_URL`
`lzdwxkhlscsitstxdgar` içermemeli.

**Demo verisi.** `docs/kfc-demo-data.md`'de hangi senaryoların (siparişler,
artikeller, inkoop geçmişi) o test projesine yüklendiği yazılı olmalı — bu
senaryo yazılırken o dosya (ve `supabase/seed-kfc-erp-demo.sql`) henüz
yoktu, paralel bir paket tarafından hazırlanıyordu. Sunumdan önce ikisinin de
var olduğunu ve o test projesine uygulandığını kontrol edin.

**Örnek inkoop PDF'leri.** `node scripts/kfc-demo-supplier-invoices.mjs ./demo-pdfs`
— ağ bağlantısı kurmaz, 6 PDF üretir (bir manifest de yazdırır, okuyucunun ne
bulması gerektiğini önceden görmek için). Bunları telefona/masaüstüne kopyalayın:

| Dosya | Ne | Adım 2'de kullanılır |
|---|---|---|
| `01-wholesaler-nl.pdf` | NL toptancı, EUR, %21 btw, 8 regel | temiz okuma + Boeken |
| `02-wholesaler-de.pdf` | DE toptancı, EUR, btw verlegd (reverse charge) | isteğe bağlı, btw-mantığı için |
| `03-ebay-gb.pdf` | eBay sipariş onayı, GBP, verzendkosten regel | isteğe bağlı |
| `04-aliexpress-cn.pdf` | AliExpress commercial invoice, USD, freight regel | landed cost adımı |
| `05-dhl-import.pdf` | DHL invoerrechten/btw, (04)'e referans verir | landed cost adımı |
| `06-pakbon-foto.pdf` | gefotografeerde pakbon, alleen aantallen, 1 onbekend artikel | "Nieuw artikel" adımı |

**Diğer hazırlık.** `ANTHROPIC_API_KEY` test ortamında ayarlı olmalı (Inkoop-
okuyucu bunu kullanır — yoksa scherm "Automatisch inlezen staat uit" der).
`KFC_DEMO_MODE=1` isteğe bağlı: Gesprekken'de örnek bot-konuşması ekler,
Verzending'i test moduna alır (gerçek Sendcloud anahtarı gerekmez). 4 rolle
giriş hazır olsun (`node scripts/crm-user.mjs <e-posta> <rol>`, roller:
`owner`, `kantoor`, `magazijn`, `inpak` — `docs/kfc-go-live.md` §4).

---

## 1. Dashboard + /api/health (2 dk)

- **Ekran:** `/admin/overzicht` (giriş sonrası varsayılan sayfa).
- **Tıkla:** Hiçbir şey — sadece kartlara bakın (bugünün siparişleri, kasadaki
  nakit, bekleyen işler).
- **Fark ettirin:** `curl -s https://<demo-adres>/api/health` → `200`. 503
  dönerse gövde hangi kontrolün düştüğünü söyler (veritabanı, install
  işareti, mağaza başına son webhook).
- **Neden önemli:** Patron her sabah tek bir ekranda "bugün ne oldu"yu görür;
  `/api/health` ise aynı adresin canlı izleme (uptime monitor) için kullanılacağı,
  yani sistemin kendi kendini kontrol ettiği anlamına gelir.

---

## 2. Inkoop — tedarikçi faturası okuyucu ve kör teslim alma (8 dk)

Bu, sunumun en önemli bölümü: patronun parasının (envanter maliyeti) nereden
geldiğini ve bir hata olduğunda sistemin bunu nasıl yakaladığını gösterir.

### 2a. Temiz bir fatura: `01-wholesaler-nl.pdf`

- **Ekran:** Geld → **Inkoopfacturen** (`/admin/inkoop/facturen`) → leverancier
  seç (test verisinde Van Dijk benzeri bir toptancı varsa onu; yoksa herhangi
  bir leverancier ile ilerleyin, PDF'teki leveranciersnaam otomatik uyarı
  verecek, bu da normal — adım 2b'de zaten böyle bir uyarıyı göstereceğiz).
- **Tıkla:** Kart **"Factuur of pakbon inlezen"** → dosya seç → `01-wholesaler-nl.pdf`.
- **Fark ettirin:** Birkaç saniye içinde başlık (leveransiersnaam, factuurnummer,
  datum, valuta), **8 regel** otomatik doldu — her regelde EAN/leveransiersnr.
  ile eşleşen artikel (of **"Kies…"** birden fazla eşleşme varsa). Altta
  **"Gelezen"** satırı: regellerin toplamı ile dokümandaki toplamın eşleştiğini
  gösteriyor (uyuşmazsa kırmızı, "Controleer de bedragen op het document zelf").
- **Tıkla:** **Boeken**.
- **Neden önemli:** Daha önce fatura tutarı sadece crediteur'e toplam olarak
  giriyordu; şimdi her regel kendi kostprijsini düzeltiyor (gemiddelde
  kostprijs, `docs/inkoopfacturen.md`). El ile yazmak yerine okutmak, kantoor'un
  bir faturayı dakikalar içinde değil saniyeler içinde boeken etmesini sağlıyor.

### 2b. Bilinmeyen bir artikel: `06-pakbon-foto.pdf` → "Nieuw artikel"

- **Ekran:** Aynı Inkoopfacturen editörü (yeni bir concept açın).
- **Tıkla:** Dosya seç → `06-pakbon-foto.pdf`. Bu pakbon fiyatsız, sadece
  aantallen; 4 regelden biri (Opel/Chevrolet HU100) katalogda yok.
- **Fark ettirin:** 3 regel otomatik eşleşir; 4. regelde **"Nieuw artikel"**
  düğmesi çıkar. Tıklayın → `QuickArticle` paneli açılır, birkaç alan
  doldurup kaydedin — artikel kartı o an oluşur ve regel otomatik dolar.
- **Neden önemli:** Sistem asla "bilmiyorum" diyip durmuyor; bilinmeyen bir
  parçayı tanımadan bırakmak yerine, orada hemen katalogda bir kart açmaya
  yönlendiriyor.

### 2c. Siparişsiz inkoop satırı → kör teslim alma → afwijking (kısa anlatım, tam akış yapmaya vakit yoksa sözle özetleyin)

- **Zincir (`docs/kfc-go-live.md` §6.13):** siparişsiz fatura satırı kaydet →
  Inkoop'ta **"Van inkoopfactuur …"** bir order görünür → **magazijn** rolüyle
  Inkoop → Ontvangen'de teslim alır (beklenen adet magazijne gösterilmez, "kör"
  teslim alma, migratie 0158) → magazijn fazla/az sayarsa, **kantoor** rolüyle
  Inkoop ekranında **"Afwijkingen bij ontvangst"** kartı belirir (Artikel,
  Order, Verwacht, Geteld, Verschil) → kantoor **"Teveel op voorraad nemen"**
  / **"Retour naar leverancier"** veya **"Order afsluiten (rest komt niet)"**
  / **"Rest komt later"** seçer → Voorraad'da ilgili lade **"Te tellen na
  ontvangst"** kartında raf sayımı bekler, **Tellen**'e basınca kapanır.
- **Neden önemli:** Magazijn çalışanı beklenen sayıyı görmüyor, yani
  "görmek istediğim sayıyı yazarım" hilesi yok — gerçek bir kör sayım.
  Fark varsa kantoor karar veriyor, magazijn kendi kendine düzeltmiyor.

### 2d. Yurt dışı: `04-aliexpress-cn.pdf` + `05-dhl-import.pdf` — landed cost

- **Ekran:** Inkoopfacturen → yeni concept, Valuta **USD** seçin, `04-aliexpress-cn.pdf`'i
  okutun. **Koers ophalen** ile ECB kurunu çekin (veya kurdaki not'u elle
  girin). Vracht regeli otomatik **"Kosten"** altına düşer.
- **Tıkla:** **Boeken**. Sonra ikinci bir concept açın, aynı leverancier (veya
  DHL) ile `05-dhl-import.pdf`'i okutun — bu sefer sadece kostenregels var,
  **"Kosten verdelen over eerdere facturen"** bölümünde az önce boekte ettiğiniz
  AliExpress faturasını işaretleyin.
- **Fark ettirin:** Her iki faturadan gelen masraflar (navlun + gümrük) artikel
  başına **kostprijs incl. kosten** sütununda görünür — tek bir fiyat değil,
  parça parça nereden geldiği izlenebilir.
- **Neden önemli:** Bir anahtar kabuğunun gerçek maliyeti sadece Çin'deki fiyat
  değil; navlun ve gümrük de işin içinde. Bu olmadan kâr marjı yanlış hesaplanır.

---

## 3. Voorraad (5 dk)

- **Ekran:** Magazijn → Voorraad → **Artikellijst** (`/admin/voorraad/artikelen`).
- **Tıkla:** Chip **"Negatief"**. **Fark ettirin:** "verkocht maar nooit
  ingekocht" senaryosu — bir artikel stokta hiç yokken satılmış, sayı eksiye
  düşmüş. **Neden önemli:** Patron bunu görmeden webshop satış yapmaya devam
  eder, müşteriye söz verilen ürün hiç gelmeyebilir.
- **Tıkla:** Voorraad → **Voorraadrapporten** (`/admin/voorraad?view=reports`
  veya `/admin/voorraad/analyse`) → rapor **"Te tellen na ontvangst"** kartını
  (adım 2c'den kalan varsa) gösterin — **Tellen** ile telefon üzerinden canlı
  sayıma girin (gerçek cihazda, el terminali veya telefon kamerası).
- **Tıkla:** Kantoor → Geld → Webshop-sync → **Koppelingen**
  (`/admin/webshop-sync/koppelingen`). **Fark ettirin:** kırmızı **"Geen
  artikel"** rozeti — webshop'tan gelen bir sipariş satırı hiçbir artikele
  bağlanamamış. **Neden önemli:** Bu satır düzeltilmeden o ürün hiç
  pick-list'e girmez, müşteri siparişi "kayboldu" gibi görünür.
- **Tıkla:** Rapporten → **Voorraadwaarde** (`r=valuation`). **Fark ettirin:**
  stok değeri = aantal × gemiddelde kostprijs, adım 2'de boekte edilen
  fatura farkları buraya işlemiş.

---

## 4. Verkoop — webshop, kassa, Z-rapport (4 dk)

- **Ekran:** Kantoor → **Bestellingen** (`/admin/orders`) → ödenmiş bir sipariş
  açın → Magazijn → **Picklijst** (`/admin/bestellingen/picken`). Regeli
  **"Gepickt"** işaretleyin (scan alanı var), **Verzendlabel** oluşturun,
  **Verzenden**'e basın.
- **Fark ettirin:** Etiket yoksa **Verzenden** devre dışı kalır (tooltip "Maak
  eerst een verzendlabel") — yanlış sırayla kargo çıkmaz.
- **Ekran:** Magazijn → **Kassa** (`/admin/kassa`). Bir satış yapın (artikel
  ara, **Afrekenen €X,XX**), sonra **Retour** ile aynı bonu geri alın.
- **Tıkla:** **Kassa sluiten (Z)** → özet (Startbedrag, Contant, Kas in/uit,
  Verwacht in de la) → **Sluiten en Z-rapport maken**. Geçmiş Z-rapporları
  **Z-rapporten** (`/admin/kassa/sessies`) altında kalıcı.
- **Neden önemli:** Webshop ve fiziksel kasa aynı stoktan ve aynı defterden
  (voorraadgrootboek) besleniyor — iki ayrı sistem tutmak zorunda değiller.

---

## 5. Facturen — numaralandırma, e-posta, creditfactuur, herinnering (4 dk)

- **Ekran:** Geld → **Facturen** (`/admin/facturen`) → **Nieuw** → concept
  oluşturun (numarasız — "Concept" damgalı PDF). **Verzonden** yapın →
  sıradaki I-numarası otomatik atanır, e-posta gönderilir.
- **Tıkla:** Faturayı açın → **Creditfactuur maken** → aynı seride bir
  creditfactuur, müşteri bakiyesi sıfırlanır.
- **Tıkla:** Başka bir (vadesi geçmiş) açık faturada **Betalingsherinnering**
  düğmesi (`BellRing` ikonu) — bu gerçek bir e-posta gönderir (adım 1:
  "Betalingsherinnering", 2: "Tweede herinnering", 3: "Laatste aanmaning"),
  24 saat içinde ikinci kez göndermeyi engeller. Gönderilenler faturada
  **"Verstuurde herinneringen"** altında listelenir.
- **Ekran:** Geld → **Debiteuren & crediteuren** (`/admin/rekeningen`) →
  **Ouderdom debiteuren** sekmesi: bucket'lar **Niet vervallen / 0–30 / 31–60
  / 61–90 / 90+**.
- **Ekran:** Geld → **Bank** (`/admin/bank/transacties`) → **Afschrift
  importeren** (CAMT.053 veya CSV) → **Te koppelen** sekmesinde önerilen
  eşleşmeyi (★) **Boek**'leyin.
- **Neden önemli:** Patron artık "kim bana borçlu, ne zamandır" sorusunu bir
  ekrandan cevaplıyor; hatırlatma otomatik ama kontrolsüz değil (24 saatlik
  kilit, 3 adımlık sıra).

---

## 6. Klantenservice — Gesprekken + Klantcontext (2 dk)

- **Ekran:** Kantoor → **Gesprekken** (`/admin/gesprekken`) → bir konuşma açın.
- **Fark ettirin:** Sağ panel **"Webshopbestellingen"** (Klantcontext) —
  müşterinin adres/telefon/sipariş numarasıyla eşleşen siparişleri otomatik
  gösteriyor: sipariş durumu, kargo takip linki, varsa açık retour durumu.
  **"Antwoord met orderstatus"** düğmesi hazır bir yanıtı composer'a yazıyor.
- **Neden önemli:** Müşteri hizmetleri çalışanı "siparişiniz nerede"
  sorusuna cevap vermek için başka bir ekrana geçmiyor; bağlam konuşmanın
  yanında duruyor.

---

## 7. Teamassistent (2 dk)

- **Ekran:** Sağ alttaki sohbet balonu (`StaffChat`, her ekranda görünür).
- **Sorun (örnek 6 soru, Hollandaca yazın):**
  1. "Wat is de status van bestelling 10452?" (sipariş numarasıyla arama)
  2. "Hoeveel van artikel BR-204 ligt er op voorraad en in welke lade?" (artikel/SKU arama)
  3. "Hoeveel hebben we deze maand omgezet aan bestellingen?" (rapor)
  4. "Staat de kassa nog open en wat is de omzet tot nu toe?" (kasa durumu)
  5. "Welke facturen staan open en al vervallen?" (açık/vadesi geçmiş faturalar)
  6. "Zijn er nog laden die geteld moeten worden na ontvangst?" (adım 2c'ye bağlanır)
- **Neden önemli:** Patron Excel'de arama yapmak ya da bir çalışana sormak
  yerine doğal dilde soruyor; asistan gerçek verilere (sipariş, stok, kasa,
  fatura) bakıyor, uydurmuyor.

---

## 8. Rapporten + Eigenaarsoverzicht (2 dk)

- **Ekran:** Overzicht → **Eigenaarsoverzicht** (`/admin/rapporten/eigenaar`).
- **Fark ettirin:** Bugün/bu hafta/bu ay ciro ve brüt kâr (geçen yılın aynı
  günleriyle karşılaştırmalı), stok değeri, açık/geciken inkooporders, 2
  günden eski açık webshop siparişleri, 30 günlük ciro grafiği, kanal başına
  ciro, kasa nakit/PIN dağılımı — hepsi tek sayfada.
- **Tıkla:** Rapporten → istediğiniz bir rapor (ör. **ABC-analyse** veya
  **Bestelvoorstel**) → **Exporteren** (CSV/Excel).
- **Neden önemli:** Bu, patronun her sabah açacağı sayfa; demo'nun diğer
  bütün adımlarının (inkoop, stok, satış, fatura) sonucu burada toplanıyor.

---

## Bu demoda OLMAYANLAR

- **Sendcloud etiketleri** gerçek anahtarlarla değil — demo ortamında
  `KFC_DEMO_MODE=1` ile test modunda çalışır, gerçek bir kargo etiketi
  basılmaz.
- **remkeys.com mağazası** bu demoda bağlı değil (sadece keyforcars.nl ve
  klapsleutels.nl benzeri test siparişleri varsa onlar gösterilir).
- **Ödeme linkleri** (müşteriye "şimdi öde" linki göndermek) henüz yok —
  faturalar e-posta ile gider, ödeme banka havalesiyle takip edilir (adım 5).

## Sahibin soracağı 5 soru (FAQ)

1. **"Bu gerçek verimiz mi?"** Hayır — bu bir test veritabanı
   (`docs/kfc-demo-data.md`), gerçek müşteri adı/adresi hiçbir yerde yok.
   Canlıya geçince aynı ekranlar gerçek Woo siparişleriyle dolacak.
2. **"Fatura okuma her zaman doğru mu çalışır?"** Hayır, bu yüzden hiçbir şey
   otomatik "boekt" edilmiyor — okuma sadece formu dolduruyor, kantoor
   bedelleri kontrol edip kendisi onaylıyor (adım 2a, "Gelezen" satırındaki
   uyuşmazlık uyarısı).
3. **"Magazijn çalışanı hileli sayım yapabilir mi?"** Kör teslim alma
   (adım 2c) beklenen sayıyı göstermediği için hayır; her fark kantoor'a
   düşüyor, kimse kendi hatasını gizleyemiyor.
4. **"Stok değerimiz anlık doğru mu?"** Evet, gemiddelde kostprijs her
   doğru fiyatlı teslim alımda güncelleniyor (`docs/voorraad-rapporten.md`);
   eski satışların kâr marjı bu yüzden değişmiyor.
5. **"Bunu kaç kişi aynı anda kullanabilir?"** Roller ayrı (owner, kantoor,
   magazijn, inpak); magazijn ve inpak fiyat görmez, aynı anda birden fazla
   kişi farklı ekranlarda çalışabilir (adım 2c'deki iki telefonla aynı
   artikelde sayım örneği gibi).
