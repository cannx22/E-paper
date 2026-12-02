# E-Paper Etiket Sistemi

E-paper raf etiketleri (STM32 + nRF24L01 alıcı) bir ESP32 gateway üzerinden merkezi bir web
sunucusundan yönetilir. Gateway'ler farklı mağazalarda NAT arkasındadır. Her ESP32 sunucuya
dışarı doğru bir WebSocket bağlantısı açar. Cihazda yerel yönetim paneli yoktur; ESP32'de
sadece WiFi kurulum hotspot'u kalır. Yeni özellikler sunucu arayüzüne ve API'ye eklenir.

- Canlı: https://etiket.193.33.29.193.sslip.io (Coolify + PostgreSQL). Deploy, Coolify'da elle
  **Deploy** butonuyla yapılır.
- Repo: https://github.com/cannx22/E-paper.git, `master` dalı.
- Faz durumu ve kullanıcı kılavuzu: [server/README.md](server/README.md) (Yol haritası bölümü).

## Klasörler

| Yol | İçerik |
|---|---|
| `src/`, `include/`, `platformio.ini` | ESP32 gateway firmware'i (PlatformIO, Arduino, `esp32dev`) |
| `server/src/` | Node 22 + Express 5 + `ws` + PostgreSQL sunucu |
| `server/src/db/migrations/` | Sıralı SQL migration'ları (`00N_ad.sql`). Açılışta otomatik uygulanır. |
| `server/public/` | Sayfalar (düz HTML + JS, Tabler arayüz kütüphanesi, derleme adımı yok) |
| `server/public/static/design-render.js` | Tasarım çizim motoru. Tarayıcıda ve sunucuda (`src/render.js`, @napi-rs/canvas) aynı kod çalışır. |
| `docs/` | Gömülü yazılım belgeleri: resim modu protokolü, STM32 referans alıcı kodu ve testi |

STM32 alıcı firmware'i bu repoda **değil**; ayrı bir ekip geliştiriyor.

## Gateway protokolü (WebSocket `/ws/gateway`)

- Gateway → sunucu:
  - `hello {id, secret, fw, nrf}` (sunucu `hello_ack {status, name}` ile cevap verir)
  - `telemetry {uptime, rssi, ssid, heap, nrf, error, mem, temp, channel}`
  - `ack {reqId}`
  - `result {reqId, ok, message, info?}` (info: etiket komutunda `{quality, batteryMv, temp, fw, page}`)
  - 2.5+: `device_telemetry {serial, quality, batteryMv, temp, fw, page}`, `button {serial, button, event}`,
    `log {reqId, lines}`, `diag_result {reqId, result}`, `ota_status {reqId, status, progress, message}`,
    `late_result {serial, ok, message, crc}`
- Sunucu → gateway:
  - `send {reqId, serial, fields}`: eski alan modu (399 byte'lık metin paketi)
  - `send_image {reqId, serial, size, chunk, page}` + ikili parçalar (≤ 8 KB): resim modu,
    firmware 2.3.0 ve üstü. Ayrıntı: [docs/resim-modu.md](docs/resim-modu.md). Sayfa, blob
    başlığının `flags` baytında (bit 0–2 = sayfa − 1).
  - 2.5+: `device_cmd {reqId, serial, cmd, args:{code, data[]}}`, `config {channel, net}`,
    `log_request {reqId, lines}`, `diag {reqId, serials}`, `ota {reqId, target, serial?, url, size, sha256, signature, version}`
  - `command restart | wifi_reset`
  - `error bad_secret`
- Etiket komutları (0xA5), bağlantı kalitesi (ARC), etiket OTA (0xB1–0xB6):
  [docs/esl-komutlari.md](docs/esl-komutlari.md). Komut kuyruğu `device_commands`, dağıtıcı
  `src/queue.js` (komutlar güncellemelerden önce), dolaşım ve yük dengeleme de orada.
- Firmware OTA: `src/firmware.js` (ECDSA P-256 imza, anahtar `DATA_DIR/fw-sign.pem` veya
  `FW_SIGN_KEY`), indirme `/fw/:id/:token`. Açık anahtar gateway'de `include/ota_pubkey.h`.
- Kimlik doğrulama: gateway'in ilk bağlantıda gönderdiği secret kabul edilir ve SHA-256 özeti
  saklanır. Sonraki bağlantılar bu özetle doğrulanır.
- Cihaz kimliği 8 haneli seri numarasıdır (`/^\d{8}$/`). Seri numarasını nRF24 adresine (BCD)
  çevirme işi gateway ve alıcıda yapılır.
- nRF24 ayarları: 250 kbps, kanal 40, 3 byte adres (bayt sırası ters çevrilir, açıklaması
  `src/nrf_gateway.cpp` içinde).
- Etiket paketi 399 byte'tır. Parçalar 1 byte sıra numarası + 30 byte veriden oluşur.
- Resim modu nRF paketleri: `A1` START, `A2` DATA (16 bit sıra no + 29 byte), `A3` END,
  `A4` STATUS (alıcı ACK payload ile durum döner).
- Panel verisini sunucu üretir: `server/src/epd-image.js` (döndürme, panel RAM biçimi, RLE,
  CRC32). STM32 referans alıcısı: `docs/stm32/epd_image_rx.c`.

## Kurallar

- **Yetkiler:**
  - Rol ve kapsam kuralları tek yerde toplanır: `server/src/permissions.js` (`can`,
    `inScope`, `scopeSql`).
  - Hiyerarşi: Platform > Bayi > Firma (tenant) > Bölge > Şube > Reyon/Raf. Kapsam
    `dealer_id`, `tenant_id`, `branch_id` ile; yardımcılar `inScope`, `scopeSql`, `canAt`.
  - Sistem rolleri (`roles` tablosu, açılışta eşitlenir): super_admin, support, dealer_admin,
    dealer_technician, tenant_admin, price_manager, branch_admin, operator, auditor, api_user;
    özel roller `c_<id>`. İzin anahtarları `modul.eylem`.
  - Yeni bir eylem eklenince buraya da eklenir.
- **Veritabanı:** Şema değişikliği her zaman **yeni** bir migration dosyasıyla yapılır; eski
  dosya düzenlenmez.
- **İşlem kaydı:** Önemli işlemler `audit.log(...)` ile kaydedilir. Her yeni işlem kodu için
  `public/static/app.js` içindeki `AUDIT_LABELS`'a Türkçe karşılık eklenir.
- **Metinler:**
  - Arayüz metinleri Türkçedir.
  - Kod yorumları Türkçedir ve Türkçe karakter kullanılmaz (ASCII).
  - API hata metinleri `HATA: ...` biçimindedir (`fail(status, mesaj)`).
- **Arayüz:** Tabler üzerine shadcn görünümü (`public/static/app.css`; renkler
  `[data-bs-theme]` token'larından, koyu tema varsayılan). Grafikler
  `App.chart(canvas, function (renkler) {...})` ile çizilir (Chart.js ilk kullanımda
  `/vendor/chartjs`'ten yüklenir, tema değişince yeniden çizilir). Menü: `menuItems()`.
- **Bayi modu:** `settings.dealer_mode` kapalıyken bayi katmanı arayüzde gizlenir, yeni firmalar
  "Merkez" bayisine bağlanır (`src/dealers.js`). Veritabanı hiyerarşisi değişmez.
- **Tasarım çizimi:** Çizim davranışını değiştirirken `design-render.js` hem tarayıcıda hem
  sunucuda çalışır. ES5 uyumlu UMD yapısı korunur.
- **Kullanıcıyla çalışma:**
  - Kullanıcı Türkçe yazar; cevaplar Türkçe verilir.
  - Kullanıcı eksik özellikleri sormadan ekleme yetkisi verdi. Donanımla ilgili bilinmeyen
    konular (MCU modeli, panel tipi) yine de sorulur.
- **Faz bitince:**
  1. Testler çalıştırılır.
  2. Ekran görüntüleri alınır ve **gerçekten incelenir**.
  3. Değişiklikler commit'lenip `master`'a push edilir.
  4. Kullanıcıya Coolify'da yapması gereken bir şey olup olmadığı söylenir.

## Komutlar

```
cd server
npm install
set DATABASE_URL=postgres://postgres:sifre@localhost:5432/etiket
set ADMIN_EMAIL=admin@ornek.com
set ADMIN_PASSWORD=Admin12345
npm start            # http://localhost:3000
npm run demo         # PostgreSQL kurmadan: gomulu veritabani + demo verisi, http://localhost:3000
```

`npm run demo` veriyi `server/demo-data/` altında saklar (git'e girmez), giriş bilgilerini
ekrana ve `demo-data/giris-bilgileri.txt`'ye yazar. `-- --reset` baştan kurar.

Bu Windows makinede PlatformIO, Docker ve PostgreSQL PATH'te değil (git PATH'te):

- **Git:**
  - Commit için: `-c user.name="caneralemdar" -c user.email="caneralemdar@fnfteknoloji.com"`
  - Commit mesajı BOM'suz UTF-8 bir dosyaya yazılıp `-F` ile verilir.
- **Firmware derleme:** PlatformIO `C:\pio\venv` içinde. Windows yol uzunluğu sınırı
  nedeniyle kısa yol kullanılır: `subst Q: C:\pio`, `subst W: C:\Users\dell\E-paper`,
  `PLATFORMIO_CORE_DIR=Q:\pio-core`, `W:` içinde `Q:\venv\Scripts\python -m platformio run -e esp32dev`
- **Testler:**
  - `embedded-postgres` npm paketiyle geçici bir veritabanı açılır (port 55432).
    `initdbFlags ['--locale=C','--encoding=UTF8']` şarttır, çünkü Türkçe locale initdb'yi
    bozar.
  - E2E testleri `src/index.js`'i başlatır (`test/harness.js`). `npm test` hepsini çalıştırır.
  - Sahte gateway: `test/fakegw.js` (WebSocket protokolünü konuşur).
  - Ekran görüntüleri: `node test/screens.js <klasör> [önek]`, puppeteer-core + headless Edge.

## Açık işler

- **Faz 6 (resim modu):** Sunucu ve gateway tarafı bitti, testleri geçti.
  - Sahadaki yeni panel: 5.83" GDEY0583F41 (648×480, 4 renk BWRY, JD79665).
  - STM32 alıcı entegrasyonu gömülü yazılım ekibinde: `docs/resim-modu.md` gönderildi.
  - Doğrulanacaklar:
    - JD79665 renk kodları (00 siyah, 01 beyaz, 10 sarı, 11 kırmızı)
    - Dikey panel yönü (90° mi, 270° mi)
  - Gateway'deki `nrfAddressForSerial()` geçici olarak sabit `ESA` döndürüyor; kullanıcının
    BCD çevirme fonksiyonuyla değiştirilecek.
  - STM32 modeli bilinmiyor. Kullanıcı sadece "192 KB flash" dedi; alıcı kodu RAM tamponu
    gerektirmiyor.
- **Firmware:** Bu repodaki gateway firmware'i hâlâ `send` mesajındaki `board` alanını
  okuyor. Kullanıcının `serial` + BCD destekli güncel firmware'i başka yerde; paylaşınca
  buraya birleştirilecek.
- **Gereksinim dokümanı uygulaması (fazlar A–K):** A (firma, rol, 2FA), B (ürün, fiyat),
  C (etiket, gateway, OTA, kroki) bitti. Sırada D tasarımcı, E kampanya/zamanlama, F kuyruk/alarm/
  bildirim/dashboard, G API v1/webhook/entegrasyon/HKS, H raporlar, I mobil PWA, J lisans/ödeme/
  e-Fatura, K süper admin/kurulum/i18n/yedek. Kullanım kılavuzu: [docs/kullanim-kilavuzu.md](docs/kullanim-kilavuzu.md).
  ERP bağlayıcıları: `src/integrations/` (adaptörler, motor, demo ERP, sanal demo gateway'leri);
  stok: `src/stock.js` ve `src/routes/stock.js`. Demo ortamı Sistem Ayarları'ndan kurulur.
  ERP/API entegrasyon kılavuzu: [docs/entegrasyon-kilavuzu.md](docs/entegrasyon-kilavuzu.md); içindeki istekler
  `server/test/integration.test.js` ile doğrulanır, API değişince ikisi birlikte güncellenir.
