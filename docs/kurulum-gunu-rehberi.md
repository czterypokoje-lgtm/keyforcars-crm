# KeyForCars kurulum günü rehberi

_21 Kasım 2026. Teknik ayrıntı: [keyforcars-installatie.md](keyforcars-installatie.md). Bu sayfa sahada kullanmak içindir: sırayla ne yapılır, sayım nasıl işler, müşteriye ne gösterilir, neye basılmaz._

Ekran adları uygulamada göründüğü gibi Hollandaca yazıldı.

## Bu rehberde neye dayanıyorum

| Doğrulandı | Nasıl |
|---|---|
| Kurulum paketi 0105 durumundaki, içinde ürün ve stok olan veritabanına sorunsuz uygulanıyor; veri korunuyor; ikinci kez çalıştırılınca reddediliyor | Yerel Postgres'te prova (`tests/pglite/install-and-count-day.test.mjs`) |
| 1.704 ürün, 200 raf gözü, iki telefon, 1.854 sayım: hepsi doğru kaydediliyor, toplamlar her ekranda aynı | Aynı prova |
| Sayım ekranı iPhone genişliğinde çalışıyor; tekli sayım kaydediliyor, raf ve göz kodu bir sonraki sayımda hatırlanıyor | Yerel önizlemede 375 px ekranda denendi |
| 38 yönetim ekranının hepsi açılıyor, hiçbiri çökmüyor | Yerel önizleme |

| Doğrulanmadı | Neden |
|---|---|
| Canlı veritabanındaki gerçek veri (ürün sayısı, fiyatlar, barkodlar) | Erişimim yok |
| Kamera ile barkod okuma | Yerelde kamera ve HTTPS yok; sahada ilk iş bunu deneyin |
| Gesprekken, Kassa, Categorieën, Cariler ekranlarının içi | Veritabanı olmadan açılıyor ama dolmuyor; Vercel Preview'da kontrol edin (bölüm 3) |

---

## 1. Bugün hangi sürüm kurulur

**Önerim: GitHub `main` + depodaki hazır paket** (`supabase/kfc_apply_0104z_0106-0134.sql`, 0135'e kadar). Prova edilen budur.

Bu oturumda yazılan düzeltmeler ve beş yeni özellik (kasa iadesi, ortalama maliyet, sevk kuralı, sipariş kapatma, dönem kilidi; migration 0136–0140) henüz commit edilmedi. Testleri geçiyor, 0140'a kadar genişletilmiş paket de provada sorunsuz uygulandı, ama gerçek veritabanında ve tarayıcıda hiç çalışmadı. Kurulum gününde ilk kez denenmemeli.

> **Dikkat:** Bu çalışma klasöründen `node scripts/build-kfc-migration-bundle.mjs` çalıştırmayın. Paketi yeniden üretir ve 0136–0140'ı içine alır. Eski kodla birlikte kurulursa kasa gün sonu kapanışı bozulur (kapanış fonksiyonunun imzası değişti).

## 2. Kurulum sırası

1. **Yedek.** Supabase'de doğru projede olduğunuzu adres çubuğundan kontrol edin (`lzdwxkhlscsitstxdgar`). Son yedeğin saatini not alın, mümkünse `pg_dump` ile kendi yedeğinizi alın.
2. **Paket.** SQL Editor'a `supabase/kfc_apply_0104z_0106-0134.sql` dosyasının tamamını yapıştırıp bir kez çalıştırın. Bir satır hata verirse hiçbir şey değişmez.
3. **Kontrol:**
   ```sql
   select to_regclass('public.whatsapp_quotes') is not null as m0106,
          to_regclass('public.crm_install')     is not null as m0133;
   ```
   İkisi de `true` olmalı.
4. **Kurulum işareti:**
   ```sql
   insert into public.crm_install (profile) values ('keyforcars');
   select public.crm_install_profile();   -- keyforcars
   ```
5. **Ürünler var mı?**
   ```sql
   select count(*) as urun,
          count(*) filter (where sale_price_cents is not null) as satis_fiyatli,
          count(*) filter (where cardinality(ean) > 0) as barkodlu
     from public.kfc_articles;
   ```
   Ürün sayısı 1.704 civarında değilse `node scripts/kfc-seed-articles.mjs` çalıştırın. Tekrar çalıştırmak güvenlidir; stoğa ve alış fiyatına dokunmaz.
6. **Vercel değişkenleri** (teknik kılavuz §4.1). En önemlileri: `CRM_INSTALL=keyforcars`, `CRM_WAREHOUSE=1`, üç Supabase değişkeni, `KFC_STOCK_STORE=supabase`.
7. **`WOO_<SHOP>_STOCK_PUSH` değişkenlerini ayarlamayın.** Sayım bitmeden stok webshop'a gönderilmemeli (bölüm 7).
8. **Preview dağıtımı**, bölüm 3'teki kontroller, sonra Production.
9. **Kullanıcılar.** Sayım yapacak herkesin girişi ve rolü olmalı: `owner`, `kantoor`, `magazijn` veya `inpak`. Fiyatları yalnızca `owner` ve `kantoor` görür.

## 3. İlk beş dakikalık kontrol (Preview'da, sonra canlıda)

- [ ] Giriş çalışıyor, **Dashboard** açılıyor.
- [ ] **Voorraad**: 1.704 ürün listeleniyor, arama çalışıyor.
- [ ] iPhone'da **Scan QR / barcode**: kamera izni soruyor ve bir etiketi okuyor. Okumuyorsa bölüm 4.5'e bakın.
- [ ] Bir deneme sayımı kaydedin, **Voorraadlogboek**'ta göründüğünü kontrol edin, sonra aynı gözü 0 sayarak geri alın.
- [ ] **Bestellingen**: Woo siparişleri görünüyor.
- [ ] **Gesprekken**, **Kassa**, **Klanten**, **Leveranciers**, **Artikelbeheer ▸ Categorieën** hatasız açılıyor.
- [ ] Vercel loglarında `[install-guard]` satırı yok.

---

## 4. Stok sayımı

### 4.1 Önce bilinmesi gerekenler

- **Tarama, sistemdeki ürün kodunu veya SKU'yu tanır; üreticinin EAN barkodunu tanımaz.** Ürün kartlarında barkod alanı şu an boş (1.704 üründen 0'ında barkod var). Üretici barkodu okutulursa "Niet in de catalogus" der. Çözüm: kendi etiketinizi basın (4.2) ya da SKU'yu arama kutusuna yazın.
- **240 ürün kartı SKU'sunu başka bir kartla paylaşıyor** (84 ortak SKU). Bunlar SKU ile taranamaz; ürün kodu (etiketteki QR) ile taranır.
- **Tarama fotoğrafla çalışır**: kamera açılır, fotoğraf çekilir, kod telefonda okunur. Sürekli "bip bip" okutma modu yok.
- **Her sayım bir yere yazılır**: raf (Rallocatie, örnek `A-03-02`) ve göz (Bakcode, örnek `B000145`). Yalnızca harf, rakam ve tire; en çok 24 karakter. Raf ve göz kodlarını sayımdan önce kararlaştırıp raflara yazın.
- **Sayım "bu gözde şu kadar var" demektir, ekleme değildir.** Aynı göz iki kez sayılırsa son sayı geçerli olur. İki kişi aynı gözü saymasın.
- Bağlantı koparsa aynı sayım iki kez gönderilse bile tek kayıt oluşur.

### 4.2 Hazırlık (sayımdan önce)

1. Raf ve göz planını çıkarın; her göze kodunu yazın.
2. **Voorraad** ekranında ürünleri seçip **Etiketten** ile etiket basın (QR + barkod, ürün koduyla). Etiketli ürünler hem tekli hem toplu sayımda taranır.
3. Bölgeleri kişilere paylaştırın.

### 4.3 Tekli sayım (en güvenilir yol)

1. **Voorraad** ▸ **Scan QR / barcode** ile etiketi okutun ya da SKU/ad yazıp ürünü seçin.
2. Sayfa **Voorraad boeken** formuna iner. **Beweging** = `Telling`.
3. **Geteld aantal**, **Rallocatie**, **Bakcode** girin. **Minimumvoorraad** 0 kalabilir.
4. **Beweging opslaan**. Raf ve göz kodu bir sonraki ürün için dolu kalır; aynı gözdeki ürünlerde yalnızca adet yazarsınız.

### 4.4 Toplu sayım (Bulktelling)

1. **Voorraad** ▸ **Bulktelling** ▸ **Foto's kiezen**. Bir seferde en çok 200 fotoğraf.
2. Her fotoğrafta birden çok etiket olabilir. **Her etiket 1 adet sayılır.** Aynı rafı üst üste binen iki fotoğrafla çekmeyin.
3. İnceleme tablosunda **Geteld** sütununu düzeltin: bir etiketin altında 50 adet varsa 50 yazın.
4. Daha önce sayılmamış ürünler için tek bir **Rallocatie + Bakcode** sorulur. **Bu yüzden her partiyi tek bir göz için yapın.**
5. **Telling opslaan**. Parti ya tamamen kaydedilir ya hiç. Aynı fotoğraf ikinci bir partide kullanılırsa o parti reddedilir.

### 4.5 Sık karşılaşılan durumlar

| Durum | Ne yapılır |
|---|---|
| "Niet in de catalogus" | Üretici barkodu ya da ortak SKU okundu. Ürünü adıyla/SKU'suyla arayıp seçin. |
| Ürün sistemde yok | **Werkplaatsartikel**: ad ve SKU ile yeni kart. Barkod, fiyat ve kategori sonradan **Artikelbeheer**'de girilir. |
| "Tel deze locatie eerst" | O gözde ürün hiç sayılmamış. Önce `Telling` yapın. |
| Kamera açılmıyor | Adres `https://` olmalı. Safari'de kamera iznini verin. Olmazsa **Telefooncamera / foto kiezen**. |
| Kod okunmuyor | Etiketteki ürün kodunu arama kutusuna yazın. |

### 4.6 Bugünkü sürümün bilinen sınırları

- **1.000 satır sınırı.** Stok ekranı tek seferde en çok 1.000 göz kaydı alır. Sayım bunu geçince ekranda bazı ürünler "sayılmamış" görünebilir ve aynı ürün ikinci bir göze tekrar sayılabilir (stok iki katı görünür). 1.000'i geçtikten sonra bir ürünün durumuna **Voorraad ▸ Artikellijst**'ten bakın; o liste sayfalıdır ve doğrudur. Düzeltme hazır ama henüz yayında değil.
- **iPhone'da alana dokununca sayfa yakınlaşır** (alanlar 14 px). İki parmakla geri uzaklaştırın. Düzeltme hazır ama henüz yayında değil.

## 5. Tüm stoğu tek yerden görmek

| Ne | Nerede |
|---|---|
| Bütün ürünler, toplam adet, rezerve, beklenen, durum | **Voorraad ▸ Artikellijst** (`/admin/voorraad/artikelen`) |
| Bir ürünün hangi gözde kaç adet olduğu, geçmişi | Artikellijst'te ürüne tıklayın (ürün sayfası) |
| Stok bakiyesi, hareket dökümü, yaşlandırma | **Voorraad ▸ Analyse en rapporten** |
| Sayım farkları ve kim ne zaman saydı | **Voorraadlogboek** |
| Sahibin özeti | **Eigenaarsoverzicht** |

Alış fiyatları girilene kadar **stok değeri € 0** görünür. Fiyatlar **Artikelbeheer ▸ Import en export** ile toplu yüklenir.

## 6. Müşteriye gösterim sırası (yaklaşık 20 dakika)

1. **Voorraad**: bir ürünü okutun, sayın, kaydedin; listede "Locatie: A-01 / B01 · 12 st." çıktığını gösterin.
2. **Artikellijst** ve ürün sayfası: tek yerden bütün stok.
3. **Bestellingen ▸ Picklijst**: sipariş, toplama, etiket, sevk.
4. **Inkoop**: sipariş oluşturma ve tarayıcıyla mal kabul.
5. **Kassa**: aç, ürün okut, nakit/PIN, fiş, gün sonu.
6. **Klanten** ve **Leveranciers**: cari kart, ekstre, yaşlandırma.
7. **Artikelbeheer ▸ Datakwaliteit**: barkodsuz, kategorisiz, fiyatsız ürünlerin listesi. Kurulumdan sonra yaklaşık 123 ürün kategorisiz çıkar; bu ekran yapılacak işi gösterir.
8. **Gesprekken**: gelen e-posta ve form mesajları.
9. **Eigenaarsoverzicht**: bugün, bu hafta, bu ay.

Gerçek stoğa dokunmadan göstermek için **Voorraad** ekranındaki **Voorbeeldgegevens** düğmesi ayrı bir deneme alanı açar; orada yapılan sayımlar gerçek stoğa yazılmaz.

## 7. Basılmayacak ve gösterilmeyecek yerler

| Yer | Neden |
|---|---|
| **Bestellingen** ekranındaki **Wis alles** | Yayındaki sürümde bütün siparişleri, stok hareketlerini ve stok seviyelerini siler. Sayımın tamamı gider. Koruma yazıldı ama henüz yayında değil. |
| **Bestellingen** ▸ **Laad voorbeeldgegevens** | Gerçek tablolara örnek sipariş ve 40 ürüne 12'şer adet stok yazar. |
| **Verzending ▸ Zending maken** | Deneme etiketi basar ("TESTLABEL · ONGELDIG VOOR VERZENDING"). |
| **Best verkocht** | Gerçek satışları değil, uydurma örnek siparişleri gösterir. |
| **Rapporten ▸ Rapportage** | Teknisyen raporlarıdır; mağazayla ilgisi yok. |
| `WOO_<SHOP>_STOCK_PUSH` değişkeni | Sayım bitmeden açılırsa sayılmamış ürünler webshop'ta "stokta yok" görünebilir. |

## 8. Sayım bittikten sonra

1. Sayaç ile defterin tuttuğunu kontrol edin (0 satır dönmeli):
   ```sql
   select l.article_code, l.location_id, l.quantity, coalesce(m.s, 0) as defter
     from public.kfc_stock_levels l
     left join (select article_code, location_id, sum(delta) s
                  from public.kfc_stock_moves group by 1, 2) m using (article_code, location_id)
    where l.quantity <> coalesce(m.s, 0);
   ```
2. **Datakwaliteit**'teki listeleri kapatın: barkod, kategori, fiyat.
3. Alış fiyatlarını yükleyin; stok değeri ve marjlar ancak ondan sonra anlamlıdır.
4. Webshop stok gönderimini açmadan önce karar verin: stokta kimin sözü geçerli, CRM mi Woo mu? Açtıktan sonra CRM'deki sayı webshop'un üzerine yazılır.

## 9. Sorun çıkarsa

- **Kod:** Vercel ▸ Deployments ▸ önceki dağıtım ▸ **Instant Rollback**.
- **Veritabanı:** kod geri alındığında veritabanını geri almak gerekmez; eski kod yeni tabloları okumaz.
- **Veri bozulduysa:** 1. adımdaki yedeği geri yükleyin. Yedekten sonra girilen sayımlar ve siparişler kaybolur; önce dışa aktarın.
