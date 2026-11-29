# KeyForCars webshop chat (klapsleutels.nl ve keyforcars.nl)

autosleutel24.nl/webshop'taki Claude asistanının aynısı, KeyForCars'ın kendi ürünleriyle. Kod: `src/lib/kfcChat/`,
`src/app/api/chat/`, widget `public/embed/kfc-chat.js`. Kaynak: shop repo `src/lib/chat/` (prompt kuralları, araçlar,
guard'lar, konuşma kaydı aynı).

## Nasıl çalışır

- **Ürünler KFC'nin kendisinden.** Her saat iki mağazanın herkese açık Store API'si okunur (anahtar gerekmez):
  - keyforcars.nl: ürün metnindeki "Geschikt voor volgende voertuigen" listesi → merk / model / yıl aralığı;
    Transponder, Frequentie, Sleutelbaard, knop sayısı.
  - klapsleutels.nl: aynı SKU'nun fiyatı (Store API KDV hariç verir, chat KDV dahil gösterir, sitedeki gibi) ve linki.
  - 29 Kasım 2026: 1.578 ürünün 883'ünde liste okundu, 3.256 araç satırı, 2.733'ünde yıl aralığı tam.
- **Kenteken** RDW open data'dan (m9d7-ebf2) → marka, model, yıl → listeyle eşleşme. "Past volgens de lijst" sadece
  model ve yıl listede açıkça geçiyorsa; aksi hâlde "Passing nog controleren".
- **Hangi mağaza:** isteğin Origin'ine göre.
  - klapsleutels.nl (particulier): fiyat KDV dahil, link klapsleutels'e.
  - keyforcars.nl (zakelijk): fiyat **gösterilmez** ("prijs na inloggen"), link keyforcars'a, particulier için
    klapsleutels linki.
- **Bilgiler:** sadece sitede yayınlanmış olanlar (adres, telefon, saatler, KvK, zakelijk/particulier kuralı).
  Kargo, iade, ödeme, garanti, atölye fiyatları **yok**: bunlar `agent_knowledge`'da sahibi onaylayınca
  (`status = confirmed`) chat'e gelir; o zamana kadar asistan "zeker weten" demez, geri arama önerir.
  `keyforcars-kennisbank.md` taslağı onaylanmadan kullanılmadı.
- **Konuşmalar CRM'de:** her turdan sonra `agent_conversations` (`channel = 'webchat'`) → **Gesprekken → Website chatbot**.
  Özet satırı "Webchat KeyForCars · <auto> · …", sayfa alanı "klapsleutels.nl/…" gibi. Geri arama formundaki numara
  aynı konuşmanın `phone` alanına yazılır. Kart ve IBAN numaraları kaydedilmeden silinir.

## Kurulum

### 1. Vercel (`keyforcars-crm`)

| Env | Değer |
|---|---|
| `CHAT_AGENT_ENABLED` | `1` (yoksa `/api/chat` 404) |
| `ANTHROPIC_API_KEY` | KeyForCars'ın Anthropic anahtarı |
| `RDW_APP_TOKEN` | isteğe bağlı, ücretsiz Socrata app token (RDW limitini yükseltir) |
| `CHAT_AGENT_MONTHLY_TOKENS` | isteğe bağlı, varsayılan 50.000.000 |
| `KFC_CHAT_ORIGINS` | isteğe bağlı, ek origin (ör. staging). keyforcars.nl ve klapsleutels.nl (www dahil) zaten açık |

Model: `claude-haiku-5-5`. Ayrıca Anthropic konsolunda aylık harcama limiti koyun; kod içi limit sunucu başına sayılır.
Env'den sonra **Redeploy**.

### 2. WordPress (her iki mağaza)

WPCode → Footer (ya da WPBakery → Raw HTML):

```html
<script src="https://<CRM>/embed/kfc-chat.js" defer></script>
```

`<CRM>` = KeyForCars CRM adresi. Vurgu rengi: `data-accent="#F48C19"` (varsayılan zaten bu turuncu). Önbellek eklentisi script'leri birleştiriyorsa bu adresi
hariç tutun (widget API adresini script'in kendi adresinden okur).

Chat butonu WP WhatsApp Chat butonunun (.qlwapp__button) üstüne kendiliğinden yerleşir. Telefonda tam ekran açılır.

### 3. Test

1. Plaka yaz → ürün kartları (foto, fiyat ya da "na inloggen", passing etiketi) → kart ürün sayfasını açar.
2. "Ik ben al mijn sleutels kwijt" → telefon/e-posta kutusu ve geri arama formu → numara gönder → "Bedankt!".
3. CRM → Gesprekken → Website chatbot: konuşma, özet ve telefon görünür.

## Bilinen sınırlar

- Listesi olmayan ~700 ürün (sleutelbaard, gereedschap, bazı behuizingen) kenteken aramasında ancak başlıkta model
  adı geçerse "passing nog controleren" olarak çıkar.
- Volkswagen ürünü mağazalarda yok; VW için sonuç "niet gevonden" + geri arama.
- keyforcars.nl Store API'si fiyatları misafirlere de veriyor (`/wp-json/wc/store/v1/products`), ürün sayfası
  gizlese bile. Chat bunu göstermez; ama fiyatlar teknik olarak açık. Gizlenmesi isteniyorsa WooCommerce tarafında
  ayrı iş.
