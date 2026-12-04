# Müşteri e-postası ve WhatsApp → Gesprekken (KeyForCars)

Müşterinin e-postası ve WhatsApp mesajı CRM'de **Gesprekken** ekranına düşer; cevap da oradan
yazılır ve müşteriye KeyForCars adına gider. Kod hazır; bu sayfa yalnızca hesap ve Vercel ayarları.

`<CRM>` = KeyForCars CRM'in canlı adresi (ör. `https://crm.keyforcars.nl`).
Her env değişikliğinden sonra Vercel'de **Redeploy** gerekir.

---

## 1. E-posta (Resend)

Mevcut posta kutusu (`info@keyforcars.nl`, **ixlhosting**'te) **aynen kalır**. Posta sunucusu gelen her
maili bir kopya olarak CRM adresine yönlendirir; Resend bunu CRM'e iletir.

**DNS nerede:** keyforcars.nl'nin nameserver'ları `ns1/2/3.mijn.host` → kayıtlar **mijn.host** panelinde
girilir. Vimexx'teki DNS şablonu bu alan adını etkilemez; nameserver'ları Vimexx'e çevirme (site ve
mail kapanır). Mevcut kayıtlara dokunma: kök MX (`mail.keyforcars.nl`, `relay.ixlhosting.nl`), kök SPF
(`include:spf.ixlhosting.nl`), A kayıtları, `_dmarc` (`p=none`, Resend ile sorun çıkarmaz).

1. **Resend → Domains → Add** `keyforcars.nl` (gönderim). Resend'in gösterdiği kayıtları mijn.host'a
   **ekle** (değerleri Resend'den kopyala):
   | Tür | Ad | Değer |
   |---|---|---|
   | TXT | `resend._domainkey` | `p=MIGf…` (DKIM anahtarı) |
   | MX | `send` | `feedback-smtp.<bölge>.amazonses.com`, öncelik 10 |
   | TXT | `send` | `v=spf1 include:amazonses.com ~all` |
   Bunlar `send.` alt alanında olduğu için ixlhosting maili etkilenmez. Resend'de *Verify* → yeşil.
2. **Resend → Receiving**: alt alan adı ekle, `in.keyforcars.nl`. Resend'in verdiği **MX kaydını**
   mijn.host'a gir, ad `in` (sadece `in.` alt alanı — kök MX'e dokunma, yoksa ixlhosting'e mail gelmez).
3. **Resend → Webhooks → Add**: URL `<CRM>/api/webhooks/resend`, olay **`email.received`**.
   Çıkan `whsec_…` değeri → `RESEND_WEBHOOK_SECRET`.
4. Vercel (`keyforcars-crm`, Production) env:

   | Değişken | Değer |
   |---|---|
   | `RESEND_API_KEY` | KeyForCars'ın Resend anahtarı (`re_…`) |
   | `RESEND_WEBHOOK_SECRET` | 3. adımdaki `whsec_…` |
   | `MAIL_FROM` | `KeyForCars <info@keyforcars.nl>` — **zorunlu**; yoksa hiç mail gitmez. Müşterinin cevabı da bu adrese gider |
   | `INBOX_EMAIL` | `crm@in.keyforcars.nl` |

   Redeploy.
5. **ixlhosting mail paneli** → `info@keyforcars.nl` → *Doorsturen / Forwarder*: hedef
   `crm@in.keyforcars.nl`, **kopie bewaren** (mail posta kutusunda da kalsın). Panel "sadece
   yönlendir" seçeneği sunuyorsa onu değil, "kopya bırak / ook afleveren" seçeneğini seç.

**Test:** başka bir adresten `info@keyforcars.nl`'ye mail at → 1 dk içinde Gesprekken'de. Oradan
cevap yaz → müşteriye `KeyForCars <info@…>` adıyla gelir; müşteri cevaplarsa yine Gesprekken'e düşer.

**Kapatmak:** ixlhosting'teki yönlendirmeyi sil. Başka hiçbir şey değişmez.

---

## 2. WhatsApp (Meta WhatsApp Cloud API)

Resmi Meta kanalı: numara KeyForCars'ın kendi Meta Business hesabında kalır, ban riski olan
"WhatsApp Web" botu yok. **Autosleutel24'ün Meta uygulaması/numarası kullanılmaz.**

Önemli kurallar:
- Bir numara normalde aynı anda hem **WhatsApp Business uygulamasında** hem Cloud API'de olamaz.
  Mevcut dükkân numarası kullanılacaksa kurulumda Meta *"mevcut WhatsApp Business uygulaması
  numarasını bağla"* (coexistence) seçeneği sunuyorsa onu seç; sunmuyorsa ya yeni bir numara al ya da
  numarayı uygulamadan silmen gerekir (eski sohbetler CRM'e gelmez).
- Müşteri son 24 saat içinde yazdıysa CRM'den serbest metin gider. 24 saatten sonra Meta yalnızca
  onaylı **şablon** kabul eder; şablon gönderimi henüz yok → telefonla ara veya müşterinin yazmasını bekle.
- Şimdilik yalnızca metin: müşteri foto/ses/belge gönderirse Gesprekken'de `[image]` gibi bir not görünür,
  dosyanın kendisi gelmez.

Adımlar:
1. **business.facebook.com** → KeyForCars işletme hesabı (yoksa oluştur, şirket doğrulamasını başlat).
2. **developers.facebook.com → My Apps → Create app** → tür **Business** → işletme hesabını seç →
   ürünlerden **WhatsApp**'ı ekle.
3. **WhatsApp → API Setup**: numarayı ekle ve SMS/arama ile doğrula. Burada görünen
   **Phone number ID** → `WHATSAPP_PHONE_NUMBER_ID`.
4. **Kalıcı token**: Business Settings → *Users → System users* → yeni sistem kullanıcısı (Admin) →
   uygulamayı ve WhatsApp hesabını ona ata → *Generate token*, süre **Never**, izinler
   `whatsapp_business_messaging` + `whatsapp_business_management` → `WHATSAPP_ACCESS_TOKEN`.
   (API Setup sayfasındaki geçici token 24 saatte ölür, onu kullanma.)
5. **App settings → Basic → App secret** → `META_APP_SECRET`.
6. Kendin rastgele bir metin üret (ör. `openssl rand -hex 24`) → `WHATSAPP_VERIFY_TOKEN`.
7. Vercel env'e bu dördünü gir ve **Redeploy** (webhook doğrulaması deploy'dan önce çalışmaz).
8. **WhatsApp → Configuration → Webhook → Edit**: Callback URL `<CRM>/api/webhooks/whatsapp`,
   Verify token = 6. adımdaki metin → *Verify and save*. Sonra **Webhook fields → `messages` → Subscribe**.
9. Uygulamayı **Live** moda al (App Mode). Development modunda sadece test numaraları mesaj atabilir.
10. Ödeme yöntemi: WhatsApp Manager → *Payment settings* (Meta kart ister).

**Test:** kendi telefonundan KeyForCars numarasına WhatsApp yaz → Gesprekken'de WhatsApp
sohbeti açılır. Oradan cevap yaz → telefona
gelir; Gesprekken'de mesajın teslim/okundu durumu görünür.

---

## 3. Yapay zekâ taslağı (isteğe bağlı)

`ANTHROPIC_API_KEY` varsa her gelen mesaja bir cevap **taslağı** hazırlanır. Fiyat, adres, saat gibi
bilgileri yalnızca onaylı bilgi tablosundan (`agent_knowledge`) alır. KeyForCars'ta bu tabloyu
dolduracak bir ekran **henüz yok**, bu yüzden taslaklar şimdilik "bir collega bilgi verecek" der ve
sohbeti personele bırakır. Otomatik göndermeyi tamamen kapatmak için `INBOX_AI_AUTO=0`.

---

## Sorun giderme (Vercel → Logs)

| Belirti | Neden |
|---|---|
| Meta *Verify* hata veriyor | `WHATSAPP_VERIFY_TOKEN` yok/farklı veya env'den sonra redeploy yapılmadı |
| WhatsApp mesajı gelmiyor, logda `401` | `META_APP_SECRET` yanlış (başka uygulamanın) |
| Mesaj geliyor ama cevap gitmiyor | `WHATSAPP_ACCESS_TOKEN` süresi dolmuş (geçici token) veya 24 saat geçmiş |
| Mail Gesprekken'e gelmiyor, logda `503` | `RESEND_WEBHOOK_SECRET` yok |
| Mail cevabı gitmiyor, logda `MAIL_FROM is not configured` | `MAIL_FROM` girilmemiş |
| Mail gelmiyor, logda hiçbir şey yok | ixlhosting yönlendirmesi kapalı veya `in` MX kaydı yanlış (`dig +short MX in.keyforcars.nl` boş dönmemeli) |
| Gönderilen mail spam'e düşüyor | Resend'de domain *Verified* değil (`resend._domainkey` / `send` kayıtları eksik) |
