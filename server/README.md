# E-Paper Yönetim Sunucusu

ESP32 gateway'ler WiFi'ye bağlanınca bu sunucuya WebSocket ile bağlanır (`/ws/gateway`).
Etiketler tarayıcıdan bu sunucu üzerinden gönderilir:

```
Tarayıcı ──HTTPS──> Sunucu (Coolify) ──wss──> ESP32 Gateway ──nRF24──> E-paper etiket
                         │
                     PostgreSQL
```

## Kavramlar

- **Bayi:** Sistemin kiracısıdır. Her gateway, cihaz ve kullanıcı bir bayiye aittir. Şu
  bilgileri tutar:
  - Kurum bilgileri: bayi kodu, ticari ünvan, vergi dairesi ve numarası.
  - İletişim ve adres: yetkili kişi, telefon, e-posta, adres, il/ilçe.
  - Lisans: gateway ve cihaz limiti, sözleşme bitiş tarihi.
- **Şube:** Opsiyoneldir. Şube kullanmayan bayi doğrudan bayi seviyesinde çalışır. Şube de
  kod, yetkili, iletişim ve adres bilgisi tutar.
- **Kullanıcı:** Giriş e-posta ile yapılır. E-postayı ve şifreyi hesabı açan yönetici
  belirler; isterse şifreyi sisteme ürettirir. "İlk girişte şifresini değiştirsin"
  seçilirse kullanıcı ilk girişte yeni şifre belirlemeden panele giremez.
- **Roller:**

  | Rol | Kapsam | Yetki |
  |---|---|---|
  | Merkezi Yönetici | Tüm sistem | Her şey: bayiler, gateway kaydı, seri no havuzu, ayarlar |
  | Merkez Destek | Tüm sistem | Her şeyi görür, değişiklik yapamaz |
  | Bayi Yöneticisi | Bayi + tüm şubeleri | Şube, kullanıcı, gateway ve cihaz yönetimi |
  | Şube Yöneticisi | Tek şube | Şubesinin kullanıcı, gateway ve cihazları |
  | Operatör | Bayi veya tek şube | Etiket gönderir, geçmişi görür |

  Yöneticiler sadece kendi rollerine eşit veya daha düşük rolleri atayabilir. Panelde
  **Kullanıcılar → Roller ve Yetkiler** tablosu yetkilerin tamamını gösterir.
- **Güvenlik:**
  - Şifre en az 8 karakter olmalı ve harf ile rakam içermeli; uzunluk ayarlardan değişir.
  - Art arda 5 hatalı girişte hesap 15 dakika kilitlenir; yönetici kilidi açabilir.
  - Kullanıcı ya da bayi pasif yapılınca açık oturumları anında kapanır.
  - Oturumlar Profil sayfasından görülüp kapatılabilir.

- **Gateway durumları:**

  | Durum | Anlamı |
  |---|---|
  | Beklemede | Sunucuya bağlandı ama merkezde kaydı yok |
  | Kayıtlı | Merkezde kayıtlı, sahiplenme kodu var |
  | Bağlantı Bekleniyor | Bayiye atandı, henüz doğrulanmış bağlantı kurmadı |
  | Aktif | Bayiye atanmış ve bağlantısı doğrulanmış |
  | Offline | Aktif ama şu an bağlı değil |
  | Hata | Bağlı ama nRF veya donanım hatası bildiriyor |
  | Devre Dışı | Elle kapatıldı, etiket gönderilemez |

## Coolify'a kurulum

1. **PostgreSQL:** Coolify'da **+ New → Database → PostgreSQL** ile bir veritabanı oluşturup
   başlatın. Veritabanı sayfasındaki **Postgres URL (internal)** değerini kopyalayın
   (`postgres://...@<isim>:5432/postgres` gibi).
2. **Uygulama:** **+ New → Resource → Public Repository**. Repo
   `https://github.com/cannx22/E-paper`, dal `master`.
   - **Build Pack:** `Dockerfile`
   - **Base Directory:** `/server`
   - **Ports Exposes:** `3000`
   - **Domain:** `https://etiket.<sunucu-ip>.sslip.io`
3. **Environment Variables:**

   | Değişken | Açıklama |
   |---|---|
   | `DATABASE_URL` | 1. adımda kopyalanan internal URL (zorunlu) |
   | `ADMIN_EMAIL` | İlk merkezi yöneticinin e-postası. Verilmezse `admin` kullanıcı adıyla girilir. |
   | `ADMIN_PASSWORD` | İlk merkezi yönetici şifresi. `ADMIN_EMAIL` ile birlikte sadece veritabanında hiç kullanıcı yokken kullanılır. |
   | `PUBLIC_URL` | İsteğe bağlı. QR kodlarındaki adres, örneğin `https://etiket.<sunucu-ip>.sslip.io`. Verilmezse isteğin geldiği adres kullanılır. |

4. **Persistent Storage:** `/app/data` volume'unu koruyun. Önceki sürümden kalan
   `db.json` ilk açılışta PostgreSQL'e otomatik aktarılır ve dosyanın adı
   `db.json.imported` olarak değiştirilir.
5. **Deploy**'a basın. `https://.../healthz` adresi `ok` dönmeli; bu kontrol veritabanı
   bağlantısını da doğrular.

Veritabanı şeması `src/db/migrations/` altındaki SQL dosyalarıyla yönetilir. Sunucu her
açılışta uygulanmamış migration'ları sırayla çalıştırır. Yeni fazlar yeni dosya olarak
eklenir, mevcut dosyalar değiştirilmez.

## Yeni bayi açma

1. **Bayiler → Yeni Bayi** penceresinde bayinin kurum, iletişim, adres ve lisans bilgilerini
   girin.
2. Aynı pencerede **İlk Bayi Yöneticisi**'nin ad soyad, e-posta ve şifresini belirleyin.
   Şifreyi **Üret** ile sisteme de ürettirebilirsiniz.
3. Kaydedince giriş bilgileri bir kez gösterilir. Bunları bayiye iletin.
4. Bayi yöneticisi kendi panelinden şube açar ve şubelere kullanıcı ekler. Merkez de
   **Bayiler → bayi detayı → Şubeler / Kullanıcılar** sekmelerinden aynı işlemleri yapabilir.

## Seri no havuzu

Merkez, üretilen cihazların seri numaralarını **Seri No Havuzu** sayfasından yükler. Yükleme
aralık olarak (örnek 80156700–80156799) ya da liste veya Excel olarak yapılabilir. Numaralar
bir bayiye önceden tahsis edilebilir.

- Başka bayiye tahsisli bir numara, hiçbir bayi tarafından cihaz olarak eklenemez.
- **Sistem Ayarları → Seri no havuzu zorunlu** açılırsa bayiler yalnızca havuzdaki
  numaraları ekleyebilir. Yanlış yazılmış numaralar böylece sisteme giremez.
- Eklenen cihazın havuz kaydı otomatik olarak o bayiye tahsis edilir.

## Gateway'i sisteme ekleme

1. **Merkez:** Gateway'i bir kez elektriğe ve internete bağlayın. Gateway'ler sayfasında
   **Beklemede** olarak görünür; **Kaydet**'e basın. Gateway'i henüz bağlamadan kaydetmek
   isterseniz **Merkezde Elle Kaydet** alanına MAC adresini yazın.
2. **Merkez:** **QR Etiket**'e basın, çıkan etiketi yazdırıp gateway'in üzerine yapıştırın.
3. **Bayi yöneticisi:** QR'ı telefon kamerasıyla okutun. Sahiplenme sayfası açılır;
   isim ve şube seçip onaylayın. QR yoksa Gateway'ler → **Gateway Ekle** alanına kimliği
   ve kodu yazın.
4. Gateway internete bağlıysa hemen **Aktif** olur. Bağlı değilse **Bağlantı Bekleniyor**
   durumunda kalır ve ilk bağlantıda Aktif olur.

Merkez, **Bayiye Ata** ile QR kullanmadan da doğrudan atama yapabilir.

## E-paper cihazlar

Her e-paper etiket, 8 haneli seri numarasıyla (örnek `80156767`) kayıtlı bir cihazdır.
Cihazlar **Cihazlar** sayfasından eklenir ve yönetilir:

- **Tek cihaz:** Seri numarası elle yazılabilir, USB barkod okuyucuyla okutulabilir veya
  telefon kamerasıyla okunabilir. **Hızlı tarama** açıkken her okutmadan sonra alan
  temizlenir, böylece cihazlar arka arkaya eklenebilir.
- **Toplu ekleme:** Excel/CSV dosyası (sütunlar: Seri No, İsim, Model, Gateway, Şube) ya
  da yapıştırılmış seri no listesiyle yapılır. Önce kontrol raporu çıkar: geçersiz,
  tekrar eden ve zaten kayıtlı satırlar gösterilir. Ardından sadece geçerli satırlar
  eklenir.
- **Toplu işlemler:** Seçilen cihazlara gateway/şube atanabilir, cihazlar devre dışı
  bırakılabilir, etkinleştirilebilir veya silinebilir.

Etiket gönderirken hedef seri numarasıdır. Kayıtlı cihazın gateway'i otomatik kullanılır.
Sunucu gateway'e `{type:"send", reqId, serial:"80156767", fields:{...}}` gönderir; seri
numarasını nRF24 adresine (BCD) çevirme işi gateway ile alıcıda yapılır.

## Güncelleme kuyruğu

Her etiket gönderimi veritabanında kalıcı bir **iş** olarak kaydedilir. Sunucu yeniden başlasa
da iş kaybolmaz. **Güncellemeler** sayfasında tüm işler ve toplu işler ilerlemeleriyle görünür.

| Durum | Anlamı |
|---|---|
| Bekliyor | Sırada ya da gateway çevrimdışı |
| Gönderiliyor | Gateway'e iletildi |
| Gateway aldı | Gateway alındığını onayladı (firmware 2.2+) |
| Başarılı | Cihaz tüm paketleri aldı |
| Cihaz ulaşılamıyor | nRF'e cevap yok, denemeler bitti |
| Hata | Diğer hatalar, denemeler bitti |
| İptal | Kullanıcı iptal etti, daha yeni içerik geldi ya da cihaz devre dışı |
| Süresi doldu | Belirlenen süre içinde gönderilemedi |

Kurallar:

- **Gateway çevrimdışıysa** iş bekler; gateway bağlanınca kendiliğinden gönderilir.
- **Başarısız işler** 30 sn, 2 dk, 10 dk aralıklarla tekrar denenir. Deneme sayısı ve bekleme
  süresi Sistem Ayarları'ndan değiştirilebilir.
- **Aynı cihaza yeni içerik gönderilirse** henüz gönderilmemiş eski içerik iptal edilir.
- **Tekli gönderim** öncelikli olarak toplu işlerin önüne geçer. Ekran ilk denemenin sonucunu
  bekler; gateway çevrimdışıysa "sıraya alındı" bilgisi döner.
- **Toplu gönderim** iki yolla yapılır:
  - Cihazlar sayfasında cihazları seçip **Etiket Gönder**: seçilen cihazların hepsine aynı içerik.
  - Etiket sayfasında **Excel ile Toplu**: her satıra farklı içerik.

  İkisinde de bir "toplu iş" oluşur. Toplu işin ilerlemesi takip edilebilir, bekleyen kısmı
  iptal edilebilir, başarısız olanlar tek tuşla tekrar denenebilir.
- **Kayıtlı bir cihazın gateway'i değişirse** bekleyen işleri yeni gateway'e geçer.

## Ürünler ve etiket eşleştirme

Fiyatın tek kaynağı **üründür**. Etiket (cihaz) bir ürüne bağlanır; ürün değişince bağlı
etiketler kendi ekranlarına uygun şablonla yeniden çizilip gönderilir.

- **Ürünler** sayfası: ürün listesi (ad, stok kodu, barkod, fiyat, eski fiyat, birim,
  kategori, kampanya metni). Ürün bayiye aittir; şubeler aynı listeyi kullanır.
  Stok kodu ERP / Excel ile eşleşme anahtarıdır (bayi içinde benzersiz, boşsa otomatik).
- **Etiket bağlama:** ürün penceresinde etiket seri no yazılır / okutulur. Bir etiket tek
  ürünü gösterir (başka ürüne bağlıysa taşınır). API: `POST /api/devices/:serial/product`
  `{ productId | code | barcode }`, `{ productId: null }` bağlantıyı kaldırır.
- **Ekran şablonları:** her ekran modeli için etiketin hangi tasarımla çizileceği seçilir
  (bayi varsayılanı > merkez varsayılanı > o ekranın ilk hazır şablonu; etikete özel şablon
  `POST /api/devices/:serial/template`). Başka boyuttaki tasarım seçilirse ölçeklenir.
  Klasik 2.13" siyah-beyaz etiketler resim modu desteklemediği için alan modunda gider.
- **Ürün → tasarım alanları:** `{{urun_adi}}`, `{{alt_baslik}}`, `{{fiyat}}`,
  `{{eski_fiyat}}` (eski fiyat fiyattan büyükse), `{{birim}}`, `{{barkod}}`, `{{alt_kod}}`
  (stok kodu), `{{kampanya}}`, `{{icerik}}`, `{{isletme}}` (bayi adı).
- **Değişenleri etiketlere gönder:** etikette görünen bir alanı değişen ürünün etiketleri
  "bekleyen" olur (`devices.needs_sync`). Tek tuşla (`POST /api/label-sync {pending:true}`)
  hepsi bir toplu iş olarak kuyruğa girer. Etikette zaten aynı görüntü varsa
  (`devices.last_image_hash`) ya da aynısı sıradaysa gönderilmez. Son gönderimi başarısız
  olan bağlı etiketler de bekleyenlere dahildir.
- **Excel ile aktarma:** `POST /api/products/import {rows:[...]}` stok koduna (yoksa barkoda)
  göre ekler / günceller. Dış API ve ERP bağlayıcıları aynı biçimi kullanacak.
- Motor: `src/labelsync.js` (panel, Excel ve ileride API aynı yolu kullanır).

## Etiket tasarımları

**Tasarımlar** sayfası tasarım kütüphanesidir. Merkezin hazır şablonları tüm bayilere görünür.
Bayi tasarımlarını yalnızca o bayi görür.

- **Yeni Tasarım:** Önce ekran modeli seçilir (tuval, panelin çözünürlüğündedir). Tasarım boş
  tuvalle ya da var olan bir tasarımdan başlatılabilir.
- **Editör:** Elemanlar araç çubuğundan tıklanarak eklenir ya da tuvale sürüklenir. Eleman
  türleri: metin, dinamik alan, kutu, elips, çizgi, görsel/logo, barkod (EAN-13 / Code 128)
  ve QR.
  - Elemanlar sürükleyerek taşınır, tutamaçlardan boyutlandırılır.
  - Tuval kenarlarına ve diğer elemanlara hizalama çizgileri çıkar.
  - Katmanlar sürükleyerek sıralanır; katman gizlenebilir ve kilitlenebilir.
  - Geri al / yinele, kopyala / yapıştır (tasarımlar arası da çalışır) ve klavye
    kısayolları vardır.
- **Dinamik alanlar:** `{{urun_adi}}`, `{{fiyat}}`, `{{barkod}}` vb. alanlar etiket
  gönderilirken gerçek verilerle dolar. Uzun metinler kutuya sığana kadar otomatik küçülür.
  **Örnek Veri** sekmesinden önizleme değerleri değiştirilebilir.
- **E-paper görünümü:** Tasarım, panelin gerçek renklerine (siyah/beyaz; BWR'de kırmızı;
  4 renkli panelde kırmızı ve sarı) indirgenmiş olarak gösterilir. Tarayıcı ve sunucu aynı çizim kodunu
  (`public/static/design-render.js`) ve aynı fontları kullanır. Bu yüzden editörde görülen,
  etikete gidenle birebir aynıdır.
- **Kopyala / başka boyuta:** Bir tasarım başka bir ekran modeline kopyalanınca elemanlar yeni
  boyuta ölçeklenir. Hazır şablonlar bu şekilde kopyalanarak düzenlenir.
- **Sürüm geçmişi:** Her kayıtta önceki hal saklanır (son 50 sürüm) ve geri yüklenebilir.
- **Ekran modelleri:** Merkez, **Sistem Ayarları → Ekran Modelleri** bölümünden yeni panel
  boyutu ekleyebilir. Kullanımdaki bir modelin çözünürlüğü değiştirilemez.
  - **Panel yönü:** Tasarım tuvali panele yazılırken döndürülür. Örnek: 5.83" panel 648×480
    yatay tarar ama dikey kullanılır; dikey model 90° ile kayıtlıdır. Etikette görüntü ters
    çıkarsa yön 270° yapılır. Bu ayar kullanımdaki modelde de değiştirilebilir.

### Etikete gönderme (resim modu)

Editörde **Etikete Gönder** ile tasarım cihazlara resim olarak gönderilir.

- Pencerede cihazlar seçilir ve tasarımdaki dinamik alanlar doldurulur.
- Önizleme, gönderilecek panel verisinden geri açılarak üretilir. Bu yüzden görülen, etikete
  gidenle birebir aynıdır. Veri boyutu, nRF paket sayısı ve tahmini süre de gösterilir.
- Ekranı tasarımdan farklı olan cihaz da seçilebilir: tasarım o cihazın ekranına otomatik
  ölçeklenerek gönderilir (kayıtlı tasarım değişmez; "Kopyala / başka boyuta" ile aynı
  ölçekleme). Her cihaza kendi ekran modeline göre çizilmiş görüntü gider.
- Gateway'i atanmamış veya gateway firmware'i 2.3.0'dan eski olan cihazlar seçilemez.
- Tek cihaza gönderimde sonuç beklenir. Birden çok cihaza gönderim toplu iş olur ve
  **Güncellemeler** sayfasından izlenir.
- Cihaz sayfasında **Ekrandaki Son İçerik** kartı etikete giden görüntüyü gösterir. Aynı
  sayfadaki **Tasarım Gönder** son tasarımı açar.

**Etiket Gönder** sayfasında da resim modu vardır:

- **Ekran** listesinden hedef ekran seçilir. Kayıtlı cihaz yazılınca cihazın ekranı otomatik
  seçilir. "2.13" Siyah/Beyaz · klasik şablonlar" seçiliyken sayfa eski alan modunda çalışır
  (Standart / Ticket / Basic, Excel ile toplu).
- Başka bir ekran seçilince o ekranın hazır tasarımları kart olarak listelenir. **Diğer
  boyutlar da** açılırsa başka boyut için yapılmış tasarımlar da çıkar ve seçilen ekrana
  ölçeklenir (o ekran için hiç tasarım yoksa kendiliğinden açılır).
- Formdaki alanlar tasarımın dinamik alanlarına yazılır: İşletme → `{{isletme}}`, Ürün Adı →
  `{{urun_adi}}`, Alt Başlık → `{{alt_baslik}}`, Fiyat → `{{fiyat}}`, Eski Fiyat →
  `{{eski_fiyat}}` (İndirim açıksa), Birim → `{{birim}}`, Barkod → `{{barkod}}`, Alt Kod →
  `{{alt_kod}}`, Kampanya Metni → `{{kampanya}}` (Kampanya açıksa).
- Önizleme sunucuda panel verisinden üretilir (`POST /api/designs/:id/panel-preview`,
  `screenModelId` ile hedef ekran). Gönderim `POST /api/designs/:id/send` ile yapılır.

Gönderim akışı: sunucu tasarımı panelin RAM biçimine çevirir (döndürme, 1/2 bit renk kodları),
RLE ile sıkıştırır ve CRC32 ekler. Gateway bu veriyi anlamadan nRF paketlerine böler. Alıcı
gelen veriyi açıp doğrudan panelin RAM'ine yazar; CRC tutarsa ekranı yeniler. Protokol ve
gömülü yazılım entegrasyonu: [docs/resim-modu.md](../docs/resim-modu.md).

## Yerel geliştirme

```
cd server
npm install
set DATABASE_URL=postgres://postgres:sifre@localhost:5432/etiket
set ADMIN_PASSWORD=admin123
npm start          # http://localhost:3000
```

Gateway'in yereldeki sunucuya bağlanması için kurulum sayfasındaki sunucu adresine
`ws://<bilgisayarın-yerel-ip>:3000` yazın.

## Yol haritası

| Faz | Kapsam | Durum |
|---|---|---|
| 1 | PostgreSQL, bayi/şube, roller, gateway yaşam döngüsü, QR sahiplenme, telemetri, işlem logu, özet | ✅ |
| 2 | E-paper cihaz kaydı (8 haneli seri no, barkod/QR, Excel toplu ekleme), ekran modelleri, `serial` protokolü | ✅ |
| 2.5 | E-posta ile giriş, bayi açılış sihirbazı, kurum/adres bilgileri, lisans limitleri, zorunlu şifre değişimi, hesap kilidi, merkez destek rolü, profil/oturumlar, seri no havuzu, gateway ve cihaz detay sayfaları, cihaz taşıma, yeni arayüz (Tabler, shadcn görünümü, açık / koyu tema) | ✅ |
| 3 | Kalıcı güncelleme kuyruğu (offline bekletme, tekrar deneme, toplu güncelleme, durum adımları) | ✅ |
| 4 | Ürün/içerik yönetimi ve cihaz ↔ ürün eşleştirme, ekran başına varsayılan şablon, "değişenleri gönder" motoru, Excel aktarma | ✅ (dış API v1 ve ERP bağlayıcısı sırada) |
| 5 | Tasarım editörü (tüm ekran boyutları), tasarım kütüphanesi, sürüm geçmişi, dinamik alanlar, sunucuda PNG/bitmap çizimi | ✅ |
| 6 | Tasarımı etikete resim olarak gönderme: 4 renkli 5.83" panel, panel yönü, RLE + CRC32, gateway resim modu (fw 2.3.0), STM32 referans alıcı kodu | ✅ sunucu + gateway · alıcı entegrasyonu bekliyor |
| 7 | Zamanlama | |
| 8 | Dış API, ERP bağlayıcıları (Logo, Mikro, Netsis, REST, push, demo), şube stokları, stok ekranı ve uyarıları, demo ortamı | ✅ (webhook ve `/api/v1` sırada) |
| 9 | Gelişmiş dashboard (grafikler), gateway OTA güncelleme | ✅ |
