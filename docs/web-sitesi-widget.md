# Web sitesine kenteken widget'ı ve chatbot (KeyForCars WooCommerce siteleri)

Müşterinin kendi WordPress/WooCommerce sitesine iki şey eklenir:

1. **Kenteken widget'ı.** Ziyaretçi plakayı yazar, araç RDW'den bulunur. Sonra ziyaretçi iki yoldan birini seçer:
   - **Bekijk passende sleutels:** sitenin kendi WooCommerce aramasına gider (`/?s=merk model&post_type=product`).
   - **Bel mij terug:** telefon numarasını bırakır, CRM'de **Leads** ekranına lead düşer ve ofise mail/Telegram bildirimi gider.
2. **Chatbot.** ElevenLabs'in hazır widget'ı. Kod yazmaya gerek yok.

`<CRM>` = KeyForCars CRM'in canlı adresi (ör. `https://crm.keyforcars.nl`).
Her env değişikliğinden sonra Vercel'de **Redeploy** gerekir.

---

## 1. CRM (Vercel, `keyforcars-crm` projesi)

| Env | Değer | Not |
|---|---|---|
| `EMBED_ORIGINS` | `https://www.keyforcars.nl,https://keyforcars.nl,https://www.klapsleutels.nl,https://klapsleutels.nl,https://www.autosleutel-specialist.nl,https://autosleutel-specialist.nl` | Widget'ın çalışacağı siteler. Tam `https://` + alan adı, sonda `/` yok. Listede olmayan bir site API'yi tarayıcıdan çağıramaz. |
| `LEAD_ALERT_EMAIL` | ör. `info@keyforcars.nl` | İsteğe bağlı. Boşsa bildirim `MAIL_FROM` adresine gider. KeyForCars'ta **asla** Autosleutel24 adresine gitmez. |

Kod tarafı hazır:
- `/api/kenteken` ve `/api/leads` KeyForCars kurulumunda açık. Lead tarafında honeypot ve IP başına saatte 8 gönderim sınırı var; kenteken tarafında IP başına saatte 30 sorgu sınırı var.
- CORS ayarı: `src/lib/embedCors.ts`.
- Widget dosyası: `public/embed/kenteken.js`. `<CRM>/embed/kenteken.js` adresinden yayınlanır.
- Lead'in kaynağı (`source`) `kenteken:keyforcars.nl` gibi kaydedilir. Böylece hangi siteden geldiği Leads ekranında görünür.

**Kontrol** (Redeploy'dan sonra):
```bash
curl -s -o /dev/null -D - -H "Origin: https://www.keyforcars.nl" "<CRM>/api/kenteken?q=GZ803J" | grep -i access-control
```
Çıktıda `access-control-allow-origin: https://www.keyforcars.nl` görünmeli.

## 2. WordPress: kenteken widget'ı

Widget'ın görüneceği sayfaya (ör. ana sayfa) bir **WPBakery → Raw HTML** elementi ekle. Shortcode destekleyen bir alan da olur. İçine şunu yapıştır:

```html
<div data-kenteken-widget></div>
<script src="https://crm.keyforcars.nl/embed/kenteken.js" defer></script>
```

İsteğe bağlı ayarlar `div` üzerine yazılır:

| Ayar | Varsayılan | Örnek |
|---|---|---|
| `data-title` | `Zoek uw autosleutel op kenteken` | `data-title="Vind uw sleutel"` |
| `data-color` | `#e30613` | `data-color="#0a58ca"` |
| `data-search-url` | `/?s={q}&post_type=product` | `data-search-url="/shop/?s={q}"` (`{q}` = "merk model") |

Widget Shadow DOM içinde çalışır, bu yüzden sitenin teması widget'ın görünümünü bozmaz.

> Not: WP Rocket, Autoptimize gibi bir önbellek/optimizasyon eklentisi script'i birleştiriyorsa
> `crm.keyforcars.nl/embed/kenteken.js` adresini hariç tut. Widget, API adresini script'in
> kendi adresinden okur.

## 3. WordPress: chatbot (ElevenLabs)

1. **ElevenLabs → Agents** bölümünde KeyForCars'ın **kendi** agent'ını aç. Autosleutel24 agent'ını kullanma; iki şirketin verisi karışmamalı.
2. **Agent → Widget → Allowlist** listesine 1. adımdaki alan adlarını ekle. Böylece başka siteler bu agent'ı kullanamaz.
3. WordPress'te **WPCode** (Insert Headers and Footers) eklentisi → **Footer** alanına ekle:
   ```html
   <elevenlabs-convai agent-id="AGENT_ID"></elevenlabs-convai>
   <script src="https://unpkg.com/@elevenlabs/convai-widget-embed" async type="text/javascript"></script>
   ```
4. Konuşmaların CRM'e düşmesi için agent'ın id'sinin Supabase'de (KeyForCars projesi →
   Edge Functions → Secrets) `KFC_REVIEW_AGENT_IDS` listesinde olması gerekir.
   `kfc-conversation-sync` fonksiyonu bu listedeki agent'ların konuşmalarını çeker.
   Widget'tan gelen konuşmalar `webchat` olarak görünür.

Mevcut **WP WhatsApp Chat** eklentisi kalabilir. Numarası, ElevenLabs agent'ına bağlı WhatsApp numarası
olursa autosleutel24.nl'deki WhatsApp akışının aynısı olur.

## 4. Test

1. Sitede plaka yaz → marka/model/yıl görünmeli → **Bekijk passende sleutels** butonu
   WooCommerce arama sayfasını açmalı.
2. **Bel mij terug** → telefon numarası gir → "Bedankt!" → CRM **Leads** ekranında lead görünmeli,
   kaynağı `kenteken:<site>` olmalı. Ofise mail/Telegram bildirimi gelmeli.
3. Chat balonunu açıp birkaç mesaj yaz → bir süre sonra CRM'de konuşma görünmeli.
