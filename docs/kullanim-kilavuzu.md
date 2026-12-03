# ESL Yönetim Paneli — Kullanım Kılavuzu

Bu kılavuz panele eklenen özellikleri ekran ekran anlatır ve her bölümün sonunda **test
adımlarını** verir. Bölümler, "ESL Yönetim Yazılımı — Detaylı Özellik ve Gereksinim Listesi"
dokümanındaki bölüm numaralarıyla eşleştirilmiştir.

> Test hesapları: Kılavuzdaki örnekler boş bir sistemde süper admin ile başlar. Canlıda kendi
> verinizle aynı adımları izleyebilirsiniz.

---

## 1. Organizasyon hiyerarşisi (Doküman §1)

Panel artık dokümandaki hiyerarşiyi birebir uygular:

```
Platform (Süper Admin)
 └─ Bayi / distribütör
     └─ Firma (müşteri, tenant): market zinciri, eczane, otel...
         └─ Bölge / grup (opsiyonel): "Ege Bölgesi", "AVM şubeleri"
             └─ Şube / mağaza
                 └─ Reyon › Koridor › Gondol › Raf › Sıra
```

Her kayıt (gateway, etiket, ürün, şablon, kullanıcı, güncelleme işi, işlem logu) bayi + firma
(+ şube) kimliği taşır; kullanıcılar yalnızca kendi kapsamlarını görür. **Önceki sürümdeki her
bayi, altında aynı adlı tek bir firmaya otomatik taşındı;** veri kaybı yoktur.

### 1.1 Bayi açma (Süper Admin)
**Yönetim → Bayiler → Yeni Bayi.** Kurum/fatura/iletişim bilgileri, lisans limitleri (gateway,
etiket, sözleşme bitişi) ve isteğe bağlı ilk **Bayi Yöneticisi**. Yönetici hesabı iki yolla
açılır:
- **E-postayla davet:** kullanıcıya 72 saat geçerli bağlantı gider, şifresini kendisi belirler.
  E-posta gitmezse ekranda gösterilen bağlantıyı elle iletin.
- **Şifreyi ben belirleyeyim:** şifre bir kez gösterilir; "ilk girişte değiştirsin" seçilebilir.

### 1.2 Müşteri firma açma (Bayi / Süper Admin)
**Yönetim → Firmalar (Müşteriler) → Yeni Müşteri Firma.** Alanlar:
- Ad, kod, **sektör** (market / eczane / otel / restoran / depo / giyim / elektronik / diğer)
- **Para birimi, dil, saat dilimi, KDV oranları** (ör. `1, 10, 20`), **logo** (PNG/JPEG/SVG, 300 KB)
- Ticari ünvan, vergi dairesi/no, iletişim ve adres
- **Lisans limitleri:** şube, gateway, etiket (boş = limitsiz). Firma kendi limitini değiştiremez.
- **İlk şube** (opsiyonel) ve **ilk Firma Yöneticisi** (davet veya şifre).

Firma detay sayfası sekmeleri: **Bilgiler · Şubeler · Bölgeler · Kullanıcılar · Güvenlik ve
Destek · Firma Ayarları**. Üstteki kartlar şube/gateway/etiket sayılarını limitleriyle gösterir.

**Firma Ayarları** (firma geneli varsayılanlar; şube ayarları bunları ezer): gece güncelleme
penceresi, sessiz saatler, etiket yenileme sıklığı, fiyat yuvarlama (x,90 / x,95 / x,99 / tam
lira), onay gerektiren fiyat değişimi yüzdesi, kur değişim eşiği, KDV dahil gösterim.

### 1.3 Bölgeler
Firma → **Bölgeler** sekmesi → **Yeni Bölge**. Şube düzenlerken bölge seçilir. Şubeler
listesinde bölgeye göre filtrelenebilir.

### 1.4 Şube
**Yönetim → Şubeler → Yeni Şube** (veya firma sayfasından). Alanlar:
- Firma, bölge, ad, kod, **şube müdürü, çalışma saatleri**
- **ERP şube/depo kodu, fiyat listesi kodu** (entegrasyon eşleştirmesi için)
- İletişim, adres, **harita konumu** (enlem/boylam → "Haritada aç")
- **Şube ayarları:** gece güncelleme penceresi, sessiz saatler, etiket yenileme sıklığı,
  LED davranışı (renk, desen, süre)

### 1.5 Reyon / Koridor / Gondol / Raf
Şube adına tıklayın → sağdaki **Reyon / Koridor / Gondol / Raf** kartı:
- **Reyon ekle:** "Manav", "Şarküteri"...
- Bir satırın **+** düğmesi o konumun altına ekler (reyon → koridor → gondol → raf → sıra).
- **Toplu ekleme:** "Toplu (numaralı aralık)" seçip ön ek `Raf`, 1–10 girin → Raf 1…Raf 10.
- Konumdaki etiket sayısına tıklayınca o konumdaki etiketler listelenir.
- Etiket düzenlerken / eklerken raf konumu seçilebilir (API: `zoneId`).

### Test adımları
1. Süper Admin: Bayiler → Yeni Bayi ("Ege Etiket"), yöneticiyi **davet** ile açın; çıkan
   bağlantıyı gizli pencerede açıp şifre belirleyin → panele girmeli.
2. Bayi yöneticisi: Firmalar → Yeni Müşteri Firma ("ABC Market", ilk şube "Merkez", firma
   yöneticisi şifreyle). Firma listesinde görünmeli, sayaçlar 1 şube göstermeli.
3. Firma yöneticisi: Firma Bilgilerim → Bölgeler → "Ege Bölgesi". Şubeler → Yeni Şube
   "Alsancak", bölge Ege, konum 38.437 / 27.142, gece penceresi 06:00–08:00.
4. Şube sayfası: Reyon ekle "Manav" → Manav'ın **+**'sı → Koridor 1 → Koridor 1'in **+**'sı →
   Toplu, Raf 1–4. Ağaçta "Manav › Koridor 1 › Raf 3" görünmeli.
5. İkinci firmanın kullanıcısıyla giriş yapın: ABC Market'in şubelerini/etiketlerini/ürünlerini
   **görmemeli** (adres çubuğuna id yazsanız da 404).

---

## 2. Kullanıcı, rol ve yetki (Doküman §2)

### 2.1 Hazır roller
| Rol | Seviye | Özet |
|---|---|---|
| Süper Admin | Merkez | Her şey |
| Merkez Destek | Merkez | Her şeyi görür, değiştiremez; onaylı müşteri girişi |
| Bayi Yöneticisi | Bayi | Müşteri açar, lisans atar, uzaktan destek |
| Bayi Teknisyeni | Bayi | Kurulum, gateway, etiket ekleme/eşleştirme; **fiyat değiştiremez** |
| Firma Yöneticisi | Firma | Firmanın tüm şube, kullanıcı, şablon, entegrasyon ayarları |
| Fiyat / Kategori Yöneticisi | Firma | Ürün, fiyat, kampanya, şablon; cihaz ayarlarına erişemez |
| Şube Müdürü | Şube | Sadece kendi şubesi |
| Reyon Personeli | Firma/Şube | Eşleştirme, etiket bulma, kontrol; **fiyat değiştiremez** |
| Salt Okunur / Denetçi | Firma | Raporlar ve loglar |
| API Kullanıcısı | Firma | Sadece entegrasyon; panele giremez (bkz. 2.6) |

**Yönetim → Roller ve İzinler** sayfası her rolün izinlerini **modül × eylem** matrisi olarak
gösterir (Görüntüle, Oluştur, Düzenle, Sil, Onayla, Dışa aktar, Özel). Modüller: firmalar,
şubeler, kullanıcılar, ürünler, fiyatlar, kampanyalar, şablonlar, etiketler, gateway'ler,
entegrasyonlar, raporlar, alarmlar, lisans, loglar, ayarlar.

### 2.2 Özel rol (kopyala ve değiştir)
Roller ve İzinler → bir rol kartında **Kopyala** (veya **Rol Oluştur**). Ad, seviye ve izin
kutucuklarını seçin. Kurallar:
- Sadece **sahip olduğunuz izinleri** verebilirsiniz; merkeze özel izinler sadece merkezde.
- Firma yöneticisinin oluşturduğu rol sadece o firmada, bayininki o bayinin müşterilerinde görünür.
- Kullanımdaki rol silinemez. Sistem rolleri değiştirilemez (kopyalanır).

### 2.3 Şube bazlı rol
Kullanıcı formunda **"Şube bazlı farklı roller"** anahtarını açın; her şube için ayrı rol seçin
(ör. A şubesinde Şube Müdürü, B şubesinde Denetçi). Kullanıcı yalnızca rol verilen şubeleri
görür ve her şubede o şubedeki rolün izinleriyle çalışır.

### 2.4 Kullanıcı daveti, şifre sıfırlama
- **Yeni Kullanıcı → Yöntem: E-postayla davet.** Liste "davet bekliyor" rozeti gösterir;
  menüden **Daveti yeniden gönder**.
- **Giriş sayfası → Şifremi unuttum:** e-postaya 2 saat geçerli bağlantı gider (hesabın var
  olup olmadığı belli edilmez).
- Yönetici: kullanıcı menüsü → **Şifre Sıfırla** → "sıfırlama bağlantısı gönder" veya "şifreyi
  ben belirleyeyim".

> E-posta gönderimi için Sistem Ayarları → Bildirim Kanalları'nda SMTP tanımlanmalıdır
> (Faz F). Tanımlı değilse bağlantılar ekranda gösterilir, elle iletilir.

### 2.5 İki adımlı doğrulama (2FA)
- **Profilim → İki Adımlı Doğrulama → Kurulumu başlat:** QR'ı Google/Microsoft Authenticator
  ile okutun, 6 haneli kodu girin. **8 kurtarma kodu** bir kez gösterilir.
- Girişte şifreden sonra kod istenir; telefon yoksa kurtarma kodu kullanılabilir (her kod tek
  sefer).
- **Zorunlu kılma:** Firma → Güvenlik ve Destek → "Yönetici rollerinde 2FA zorunlu" (şube
  müdürü ve üstü). Merkez için Sistem Ayarları → "Bayi ve merkez yöneticilerinde 2FA zorunlu".
  Zorunlu olup kurmamış kullanıcı girişten sonra kurulum sayfasına yönlendirilir.
- Telefonunu kaybeden kullanıcı: yönetici → kullanıcı menüsü → **2FA Sıfırla**.

### 2.6 API kullanıcısı (API anahtarları)
**Yönetim → API Anahtarları → Yeni Anahtar.** Firma, izinler, şube kısıtı, dakikalık istek
sınırı ve bitiş tarihi seçilir. Anahtar (`esl_xxxxxxxx_…`) **bir kez** gösterilir; sistemde
sadece özeti saklanır.
- Kullanım: `Authorization: Bearer esl_…` veya `X-API-Key: esl_…`
- **Yenile (rotasyon):** yeni anahtar üretilir, eskisi anında geçersiz olur.
- İptal et / etkinleştir / sil. Son kullanım zamanı ve IP listede görünür.
- Sınır aşılırsa `429` ve `Retry-After` döner. API anahtarı panel sayfalarını açamaz.
- Logo / Mikro / Netsis ile ürün ve fiyat aktarımı:
  [entegrasyon-kilavuzu.md](entegrasyon-kilavuzu.md).

### 2.7 Oturum ve güvenlik
- **Profilim → Aktif Oturumlar:** cihaz/IP/son işlem; tek tek veya "diğer tüm oturumları kapat".
- 8 saat hareketsizlikte otomatik çıkış; 5 hatalı denemede 15 dk kilit (yönetici açabilir).
- **IP kısıtlama:** kullanıcı formunda "İzin verilen IP adresleri" (`85.1.2.3, 10.0.0.0/8`).
- Kullanıcı / firma / şube / bayi pasif yapılınca açık oturumlar anında kapanır.

### 2.8 Bayinin "müşteri olarak giriş" yapması (impersonation)
1. Müşteri onay verir: **Firma → Güvenlik ve Destek → "Bayinin destek için müşteri olarak
   giriş yapmasına onay ver"**, süre seçer (1/3/7/30 gün veya süresiz). Bayi bu onayı kendisi
   veremez.
2. Bayi: Firmalar → firma → **Müşteri olarak gir**. Firma yöneticisi gibi 60 dakikalık oturum
   açılır; sayfanın üstünde sarı şerit görünür.
3. Tüm işlemler işlem geçmişinde **"Bayi → kullanıcı"** olarak kaydedilir.
4. **Kendi hesabıma dön** ile bayinin kendi oturumuna dönülür.

### 2.9 Profil ve bildirim tercihleri
**Profilim:** ad, e-posta (değiştirmek için mevcut şifre), telefon, ünvan, **dil, saat dilimi,
tema**; **Bildirim Tercihleri** tablosunda her uyarı türü için e-posta / SMS / WhatsApp /
Telegram / mobil push seçimi ve SMS/Telegram numaraları. Sol alttaki **zil** panel içi
bildirimleri gösterir.

### 2.10 Denetim kaydı
İşlem geçmişi kayıtları **değiştirilemez** (veritabanı güncellemeyi reddeder); her kayıtta
kullanıcı, zaman, **IP**, varlık ve **eski → yeni değer** tutulur. Saklama süresi Sistem
Ayarları → "İşlem geçmişi saklama süresi" (varsayılan 730 gün).

### Test adımları
1. Firma yöneticisi: Kullanıcılar → Yeni → "Reyon Personeli", şube Alsancak. Bu kullanıcıyla
   giriş: Ürünler'de bir ürünün fiyatını değiştirmeyi deneyin → **"Fiyat değiştirme yetkiniz
   yok"**. Sadece Alsancak şubesini görmeli.
2. Kullanıcı aç: Fiyat / Kategori Yöneticisi → aynı ürünün fiyatını değiştirebilmeli.
3. Roller ve İzinler → "Reyon Personeli" → Kopyala → ad "Kıdemli Reyon", "Ürün: Düzenle" ekle.
   Bu rolle açılan kullanıcı ürün adını değiştirebilmeli, fiyatı değiştirememeli.
4. Kullanıcı aç: şube bazlı roller → Alsancak: Şube Müdürü, Merkez: Denetçi. Bu kullanıcı
   Alsancak'ı düzenleyebilmeli, Merkez'i düzenleyememeli.
5. Profilim → 2FA kur, çıkış yap, tekrar gir → kod istenmeli; kurtarma koduyla da girilebilmeli.
6. Giriş → Şifremi unuttum → e-postadaki (veya Sistem Ayarları → Bildirim geçmişi) bağlantıyla
   yeni şifre belirleyin; aynı bağlantı ikinci kez çalışmamalı.
7. API Anahtarları → yeni anahtar (Ürün görüntüle). `curl -H "Authorization: Bearer <anahtar>"
   https://<sunucu>/api/products` → 200; `/api/devices` → 403. Yenile → eski anahtar 401.
8. Firma → Güvenlik → destek erişimine 3 gün onay. Bayi → Müşteri olarak gir → bir ürünü
   düzenle → İşlem Geçmişi'nde "Bayi Yönetici → firma@…" görünmeli → Kendi hesabıma dön.
9. Kullanıcıya IP kısıtı `10.99.99.99` yazın → o kullanıcı başka ağdan giriş yapamamalı.

---

## 3. Ürün yönetimi (Doküman §3) ve fiyat (§1, §7)

### 3.1 Ürün kartı
**Ürünler → Yeni Ürün** (veya satıra tıklayın). Sekmeler:
- **Genel:** ad, kısa ad, stok kodu, ana barkod, **diğer barkodlar** (EAN-13/8, UPC, Code128, iç barkod;
  kontrol hanesi doğrulanır), PLU/terazi kodu, kategori (ağaç), reyon, marka, üretici, tedarikçi,
  birim, durum (aktif / satışa kapalı / raftan kaldırıldı), kampanya metni, **görsel** (400 px'e küçülür).
- **Fiyat:** satış, eski (üstü çizili), üye/kart, kampanya fiyatı, çoklu alım ("3 al 2 öde"), KDV
  oranı ve KDV dahil/hariç, maliyet, para birimi + döviz fiyatı, **ambalaj miktarı + birim fiyat
  tabanı** (Fiyat Etiketi Yönetmeliği: "90,00 TL/KG" otomatik hesaplanır), değişiklik notu.
  Altında: **son 30 günün en düşük fiyatı**, seviyeli fiyatlar, şubelerde geçerli fiyat, fiyat
  geçmişi grafiği ve tablosu (eski → yeni, kim, ne zaman, kaynak: panel / Excel / API / ERP / onay / kur).
- **Menşei / SKT / HKS:** menşei, üretim tarihi, SKT, parti/lot no, HKS künye no, üretici sicil, hal bilgisi.
- **Stok / Teknik / Gıda:** stok, minimum stok, QR içeriği, içindekiler, alerjen, besin değerleri,
  taksit, garanti, teknik özellikler, ERP kimliği, kaynak sistem.
- **Çok dilli:** EN / AR / RU / DE ad.
- **Özel alanlar:** firmanın tanımladığı alanlar (3.2).
- **Etiketler:** bu ürünü gösteren etiketler; seri no ile bağlama / bağlantı kaldırma. Bir ürüne birden
  fazla etiket bağlanabilir.

Şablonlarda kullanılabilen alanlar: `{{urun_adi}} {{kisa_ad}} {{fiyat}} {{fiyat_tam}} {{fiyat_kurus}}
{{para_birimi}} {{eski_fiyat}} {{indirim_yuzde}} {{son30_en_dusuk}} {{uye_fiyat}} {{kampanya_fiyat}}
{{coklu_alim}} {{birim_fiyat}} {{kdv}} {{mensei}} {{skt}} {{uretim_tarihi}} {{parti_no}} {{hks_kunye}}
{{uretici_sicil}} {{marka}} {{kategori}} {{reyon}} {{stok}} {{qr}} {{alerjen}} {{besin}} {{taksit}}
{{garanti}} {{teknik}} {{urun_adi_en}} {{urun_adi_ar}} {{urun_adi_ru}} {{sube}} {{raf}} {{ozel_<anahtar>}}`.
Etiket gönderilirken fiyat, etiketin bulunduğu **şubede geçerli fiyattır** (3.3).

### 3.2 Özel alanlar, kategori ağacı, fiyat listeleri, döviz
**Ürünler → Ayarlar** menüsü:
- **Kategori ağacı:** en fazla 4 seviye (Gıda › Meyve Sebze › Domates). Kategori filtresi alt
  kategorileri de kapsar.
- **Özel alanlar:** anahtar (`raf_omru`), ad, tip (metin, sayı, tarih, liste, evet/hayır, görsel).
- **Fiyat listeleri:** perakende, toptan, üye, şube bazlı... Şubenin "Fiyat listesi kodu" (Şube →
  Düzenle) hangi listeyi göstereceğini belirler.
- **Döviz kurları:** elle kur veya **TCMB'den çek**. Döviz fiyatlı ürünlerin TL fiyatı yeniden
  hesaplanır; firma ayarındaki **kur eşiğinin** (varsayılan %1) altındaki değişimde etiket yenilenmez.
  Döviz fiyatlı ürün varsa kurlar her gün 16:00'dan sonra otomatik çekilir.

### 3.3 Fiyat seviyeleri (firma / bölge / şube)
Ürün → Fiyat → **Bölge / şube / liste fiyatı ekle**. Geçerlilik sırası: **şube > bölge > firma fiyat
listesi > ürün fiyatı**. "Şubelerde geçerli fiyat" rozetleri her şubede hangi fiyatın hangi kaynaktan
geldiğini gösterir. Satırdaki × seviye fiyatını kaldırır (üst seviyeye düşer). Şube müdürü sadece
kendi şubesinin fiyatını değiştirebilir.

### 3.4 Fiyat güvenlik kuralları ve onay akışı
- Fiyat **sıfır veya negatif olamaz**.
- **Maliyetin altında** fiyatta uyarı verilir.
- Değişim, firma ayarındaki **"Onay gereken fiyat değişimi (%)"** sınırını (varsayılan %50) aşarsa fiyat
  değişmez, **onay talebi** oluşur ve sayfa başlığında **Fiyat Onayları** rozeti çıkar.
- **Fiyat onaylama** izni olan biri onaylar veya reddeder. **Talep eden kendi talebini onaylayamaz**
  (ikinci onay). Onay yetkisi olan kişi kendi değişikliğini kaydederken "Şimdi uygula" diyebilir.

### 3.5 Ürün listesi
- Arama: ad, stok kodu, **tüm barkodlar**, PLU, marka. Barkod okuyucuyla okutup Enter → tek sonuç
  varsa ürün doğrudan açılır.
- Filtreler: kategori, reyon, şube (o şubede etiketi olan), marka, **kampanyada olanlar, etiketi
  olmayanlar, etiketi hatalı olanlar, bekleyenler, son 24 saatte fiyatı değişenler, SKT'si yaklaşanlar,
  stokta olmayanlar, minimum stok altı, HKS künyesi eksik manav ürünleri, pasif / satışa kapalı**.
- **Sütun seçimi** (ızgara ikonu) ve **kaydedilmiş görünümler** (disket ikonu).
- Etiket durumu noktası: yeşil güncel, sarı bekliyor, kırmızı hata, gri bağlı değil.
- **Toplu işlem:** satırları seçin → fiyat güncelle, kategori, reyon, şablon değiştir, etiketi yenile,
  durum (aktif / pasif / satışa kapalı / raftan kaldırıldı / eşleşme kaldır), dışa aktar, sil.

### 3.6 Toplu fiyat değişimi
Seçili ürünler → **Fiyat güncelle**: yüzde / tutar / sabit, **yuvarlama** (x,90 · x,95 · x,99 · tam
lira), seviye (firma / bölge / şube), "indirimde eski fiyatı üstü çizili göster", not. **Önizle** ile
sonucu görün, sonra **Uygula**. Sınırı aşan değişimler onaya düşer.

### 3.7 İçe / dışa aktarma
- **İçe aktar:** dosya seç → **sütun eşleme** (StokKodu, StokAdi, SatisFiyati1, SubeKodu gibi ERP sütun
  adları otomatik tanınır) → önizleme → aktar. Modlar: ekle ve güncelle / **sadece fiyatları güncelle** /
  sadece yeni ürün. "Şube kodu" sütunu o şubenin fiyatını yazar. "Fiyatlar KDV hariç" dönüşümü vardır.
  Sonuçta **hatalı satırlar** nedenleriyle listelenir ve Excel olarak indirilebilir.
- **Hazır Excel şablonu**, **Excel'e aktar**, **CSV indir**, **PDF fiyat listesi** (kategoriye göre
  gruplu; yazdır veya PDF olarak kaydet).
- **Görselleri ZIP ile yükle:** dosya adı = stok kodu veya barkod (`DOM-001.jpg`).
- API: `PUT /api/products/bulk` (en fazla 10.000 satır; `Idempotency-Key` başlığıyla aynı istek iki
  kez işlenmez; ERP kimliği + kaynak sistem ile eşleşir).

### Test adımları
1. Ayarlar → Kategori ağacı: Gıda › Meyve Sebze. Ayarlar → Özel alanlar: `raf_omru` (Sayı).
2. Yeni ürün "Domates": barkod `8690000000012`, ek barkod `12345670`, kategori Meyve Sebze, reyon Manav,
   fiyat 20,00, ambalaj 1 / kg → birim fiyat "20,00 TL/KG"; SKT 5 gün sonra; HKS künye. Liste → "SKT'si
   yaklaşanlar" filtresinde görünmeli; aramaya `12345670` yazınca bulunmalı.
3. Domates → Fiyat → bölge fiyatı 22,00, Alsancak şube fiyatı 19,00 → "Şubelerde geçerli fiyat"
   rozetleri farklı olmalı; fiyat geçmişinde kayıtlar görünmeli.
4. Firma Ayarları → onay sınırı %20. Fiyat yöneticisiyle fiyatı 30,00 yapın → "onaya gönderildi"
   mesajı; fiyat değişmemeli. Aynı kişi onaylayamamalı; firma yöneticisi Fiyat Onayları'ndan onaylasın.
5. Maliyet 29 girip fiyatı 28 yapın → maliyet uyarısı. Fiyatı 0 yapmayı deneyin → reddedilmeli.
6. Üç ürün seçin → Fiyat güncelle → %5, x,90 → Önizle → Uygula.
7. StokKodu / SatisFiyati1 / SubeKodu sütunlu bir Excel'i "sadece fiyat" modunda aktarın; sıfır fiyatlı
   satır hatalı satırlarda görünmeli.
8. Ürünü USD 10 yapın; Ayarlar → Döviz kurları → USD 34 → ürünün TL fiyatı 340 olmalı.

---

## 4. Etiket (ESL) yönetimi (Doküman §4)

### 4.1 Etiketler listesi
**Etiketler** menüsü. Üstteki **durum çipleri** sayılarla birlikte gelir; tıklayınca liste süzülür:

| Durum | Anlamı |
|---|---|
| Güncel | Ürüne bağlı, son gönderim başarılı, bekleyen değişiklik yok |
| Bekliyor | Ürün/fiyat değişti ya da kuyrukta iş var |
| Güncelleniyor | Gateway şu an gönderiyor |
| Hata | Son gönderim başarısız |
| Çevrimdışı | Ayarlardaki süreden (varsayılan 24 saat) uzun haber yok |
| Pil zayıf | Pil eşiğin altında (varsayılan %20) |
| Eşleşmemiş | Ürün bağlı değil |
| Kayıp | 7 günden uzun haber yok (ayarlanabilir) |
| Hiç haberleşmedi | Yeni eklendi, henüz gönderim / telemetri yok |

Sütunlar: seri no, isim / bağlı ürün / raf, model, gateway, firma / şube, durum, **pil ve bağlantı
kalitesi**, son güncelleme. Ek süzgeç: pili %20 altı, kalitesi %40 altı, açık RMA, garantisi bitmiş,
devre dışı.

> Bağlantı kalitesi: nRF24 gerçek RSSI ölçmez. Gateway her pakette yaptığı yeniden deneme sayısını
> okur ve %0–100 kaliteye çevirir (%80+ iyi, %50–79 orta, altı zayıf).

**Toplu işlemler** (satır seçince sarı çubuk): Etiket Gönder, **Yeniden Gönder** (aynı görüntüyü zorla
gönderir), **Komut** (LED, bul, sayfa, yenile, ping, aralık, uyut/uyandır, temizle, fabrika ayarı),
Gateway / Şube Ata, Devre Dışı / Etkinleştir, **Eşleşmeyi Kaldır**, **Dolaşım Açık/Kapalı**, Sil.

**Koliden Ekle:** koli barkodunu okutun → **Kontrol Et** kolideki seri numaralarını gösterir →
gateway / şube seçip ekleyin. Koli kodları Seri No Havuzu'nda (`box_code`) tanımlıdır; garanti süresi
havuzdaki değerden (varsayılan 24 ay) kurulum tarihinden itibaren hesaplanır.

### 4.2 Etiket detayı
Üstte **Pil** (yüzde, mV, pil tipi), **Bağlantı kalitesi**, **Son haberleşme** (ve haberleşme aralığı),
**Firmware** (ve sıcaklık) kartları. Sol: etiket bilgileri, ekrandaki son görüntü, **Gören
Gateway'ler** (kalite ve son görülme). Sağdaki sekmeler:

- **Ürün / Sayfa:** ürün yerleri (ekran modelinde birden fazla yer varsa) ve sayfa şablonları.
  Barkod veya ürün kodu yazıp **Bağla**. Ek ürünler şablonda `{{urun_adi_2}}`, `{{fiyat_2}}` gibi
  "_N" sonekli alanlarla gösterilir. Sayfa 2–8 için şablon seçilir (ör. sayfa 2 içindekiler/alerjen);
  her sayfa ayrı gönderilir.
- **Komutlar:** gönderilen komutlar, durumları (Bekliyor / Gönderildi / Tamamlandı / Hata / Süresi
  doldu), deneme sayısı; bekleyen komut iptal edilebilir.
- **Eşleşmeler:** hangi tarihte hangi ürüne bağlıydı, kim bağladı / ayırdı.
- **Olaylar:** buton basmaları, dolaşım (gateway değişimi), komut sonuçları, kayıp işaretleri.
- **Geçmiş:** işlem kaydı (gönderimler, düzenlemeler).
- **RMA:** garanti tarihleri, arıza kaydı açma (açıklama + fotoğraf) ve geçmiş kayıtlar.

Üst düğmeler: **Komut** menüsü, Tasarım Gönder, **Yeniden Gönder**, Devre Dışı, Sil.

**Eşleştirme sonrası test gönderimi:** bir etikete ürün bağlanınca etiket hemen kuyruğa alınır;
yeni ürünü göstermesi için ayrıca "gönder" demeye gerek yoktur.

**Dolaşım (roaming):** etiketin gateway'i 2 dakikadan uzun çevrimdışıysa ve etiketi aynı şubede son
24 saatte gören çevrimiçi başka bir gateway varsa, etiket en iyi kaliteyle görene geçer (Olaylar'da
"Gateway değişti"). Etiket bazında kapatılabilir. **Yük dengeleme:** bir gateway'in kuyruğu eşiği
(varsayılan 200 iş) aşarsa bekleyen işler, etiketi %60+ kaliteyle gören ve kuyruğu yarısından az olan
komşu gateway'e aktarılır.

### 4.3 Etiket komutları

| Komut | Ne yapar |
|---|---|
| LED yak | Renk, desen (sabit / yanıp sönen / hızlı / nabız), süre |
| Etiketi bul | LED'i yakıp söndürür; raf başında bulmak için |
| Sayfa değiştir | Sayfa 1–8; isteğe bağlı "x sn sonra geri dön" |
| Ekranı yenile | Son görüntüyü yeniden çizer |
| Durum sorgula (ping) | Pil, sıcaklık, firmware, sayfa ve kalite bilgisini günceller |
| Haberleşme aralığı | Etiketin kaç saniyede bir uyanacağı |
| Uyut / Uyandır | Uyku modu |
| Ekranı temizle | Beyaza boyar; sonraki gönderim içeriği yeniden çizer |
| Fabrika ayarı | Etiketi sıfırlar (etiket düzenleme yetkisi gerekir) |

Komutlar gateway radyosunu güncellemelerle paylaşır ve onlardan önce gönderilir. Ulaşılamayan etikete
3 kez denenir; varsayılan geçerlilik 1 saattir. Komutlar **gateway firmware 2.5.0** ve üstünü ister.

### 4.4 Garanti ve arıza (RMA)
**Arıza / RMA** menüsü (veya Etiketler → RMA). Kayıt, etiket detayındaki RMA sekmesinden açılır.
**Yönet** ile durum (Açık / Tamirde / Kapandı / Reddedildi) ve not girilir. **Yeni etiket seri no**
girilirse değişim yapılır: ürün eşleşmesi, ek ürünler, sayfalar, raf ve kroki konumu yeni etikete
aktarılır, yeni etiket kuyruğa alınır, eski etiket devre dışı kalır ve RMA "Değiştirildi" olur.

### 4.5 Ekran modeli donanım bilgileri
Sistem Ayarları → Ekran Modelleri → Düzenle: pil tipi, dolu / boş pil gerilimi (pil yüzdesi bunlardan
hesaplanır), çalışma sıcaklığı, **sayfa sayısı**, **ürün yeri sayısı**, LED / buton / NFC / kısmi
yenileme. Sistem Ayarları → **Etiket İzleme**: çevrimdışı / kayıp eşikleri, pil uyarı eşiği, yük
dengeleme eşiği.

### Test adımları
1. Sistem Ayarları → EPD29-BWR modelini düzenleyin: sayfa 2, ürün yeri 2, LED açık.
2. Bu modelde bir etiket ekleyip bir ürüne bağlayın → Etiketler'de durum önce **Bekliyor**, gateway
   gönderince **Güncel** olmalı (eşleştirme sonrası test gönderimi).
3. Etiket detayı → Komut → LED yak (kırmızı, 30 sn) → "etiket onayladı" mesajı; Komutlar sekmesinde
   **Tamamlandı**; üstteki pil / kalite / firmware kartları dolmalı (etiket yazılımı destekliyorsa).
4. Ürün / Sayfa → Yer 2'ye ikinci ürünün barkodunu bağlayın, Sayfa 2'ye bir şablon seçin → etiket
   "Bekliyor"a geçer; Ürünler'den "Değişenleri gönder" ile iki ayrı iş (sayfa 1 ve 2) kuyruğa girer.
5. Yer 2'deki ürünün fiyatını değiştirin → etiket yine "Bekliyor" olmalı.
6. Eşleşmeler sekmesinde eski ürün "ayrıldı" tarihiyle görünmeli.
7. İki gateway'li bir şubede birini kapatın → 2–3 dakika içinde etiketler diğerine geçmeli (Olaylar:
   "Gateway değişti"). Dolaşımı kapalı etiket geçmemeli.
8. RMA sekmesi → Arıza kaydı aç → Arıza / RMA → Yönet → yeni seri no → eski etiket devre dışı, yeni
   etiket aynı ürünle eklenmiş olmalı.
9. Seri No Havuzu'na `box_code` = KOLI-1 olan seri numaraları ekleyin → Etiketler → Koliden Ekle.

## 5. Gateway yönetimi (Doküman §5) ve firmware (§15)

### 5.1 Gateway listesi
Sütunlar: durum, firma / şube, **etiket sayısı ve kapasite doluluğu**, bekleyen iş sayısı, WiFi sinyali
ve **nRF kanalı**, firmware / IP, çalışma süresi, son görülme. Üstte **Kanal Planı** ve (merkezde)
**Firmware** düğmeleri.

### 5.2 Gateway detayı
- **Canlı Durum:** bağlantı, WiFi, nRF24, çalışma süresi, bellek, **CPU / bellek %**, **sıcaklık**,
  kanal (bekleyen ayar varsa "bekliyor"), firmware, IP.
- **Ağ ve Radyo:** nRF kanalı, kapasite, DHCP / **statik IP** (IP, maske, ağ geçidi, DNS), proxy, VLAN,
  cihaz seri no. Gateway çevrimiçiyse ayar anında gönderilir, değilse bağlanınca uygulanır. Statik IP
  değişince gateway yeniden başlar. Proxy ve VLAN kaydedilir ama ESP32 WiFi istemcisi desteklemez
  (gateway logunda uyarı çıkar).
- **Göstergeler:** doluluk (etiket / kapasite), kuyruk, 24 saat başarı oranı, ortalama ve p95 gönderim
  süresi; saatlik gönderim grafiği; etiketlerin bağlantı kalitesi dağılımı, zayıf pilli etiket sayısı.
- **Bağlı Etiketler** (durum, pil, kalite), **Log ve Teşhis**, bağlantı geçmişi, işlem kayıtları.

**Logları Al:** gateway'in son 80 log satırını ister (firmware 2.5+). **Teşhis:** sunucu bağlantısı,
nRF modülü, WiFi sinyali, kapasite ve gateway yanıt süresini kontrol eder; son haberleşen 5 etikete
ping atıp kalitelerini gösterir. Sonuçlar saklanır.

**Değiştir (değişim sihirbazı):** arızalı gateway yerine yeni gateway'i önce sahiplenin, sonra eski
gateway'in sayfasında **Değiştir** → yeni gateway'i seçin. Ad, konum, şube, kanal / ağ ayarları,
kroki konumu, tüm etiketler ve bekleyen işler yeni gateway'e geçer; eski gateway "(eski)" ekiyle
devre dışı kalır.

**Kanal Planı:** şube seçilir, öneri tablosu görünür, **Planı Uygula**. İlk gateway kanalını korur;
diğerleri WiFi 1/6/11 kanallarının arasındaki boşluklara (25, 50) ve üstüne (74–83) dağıtılır.

> **Uyarı:** Etiketler gateway ile aynı kanalı dinlemelidir. Mevcut STM32 alıcı sabit kanal 40
> kullanır; alıcıya kanal taraması eklenene kadar kanal değiştirmeyin (docs/esl-komutlari.md §5).

### 5.3 Firmware (OTA) — sadece merkez
**Firmware (OTA)** menüsü:
1. **Sürüm Yükle:** hedef (Gateway .bin / Etiket), sürüm (1.2.3), uyumlu modeller (etiket), dosya,
   notlar. Sunucu SHA-256 özetini alır ve kendi **ECDSA P-256** anahtarıyla imzalar. Sürüm taslak olur.
2. **Yayınla** → **Dağıt:** firma / şube kapsamı, **ilk aşama** (%5 pilot, %25, %50, %100), geri alma
   sürümü. Önizleme kaç hedefin güncelleneceğini gösterir.
3. Dağıtımlar tablosunda ilerleme (başarılı / sürüyor / hata / bekliyor). **İlerlet** ile %25 → %100,
   **Duraklat / Devam**, **Hatalıları dene**, **Geri al** (güncellenen hedeflere önceki sürüm),
   **İptal**. Hata oranı %20'yi geçerse (en az 3 hata) dağıtım kendiliğinden durur.
4. Gateway dosyayı indirir, SHA-256 ve imzayı doğrular; doğrulanmazsa yazmaz. Başarı, gateway yeni
   sürümle yeniden bağlanınca kesinleşir.

**İmza Açık Anahtarı:** gateway firmware'ine gömülecek anahtar. Kopyalayıp `include/ota_pubkey.h`
dosyasına yapıştırın ve firmware'i derleyin (bir kez). Sunucunun özel anahtarı
`DATA_DIR/fw-sign.pem` dosyasındadır (ya da `FW_SIGN_KEY` ortam değişkeni) — **yedekleyin**;
kaybolursa sahadaki gateway'ler yeni sürümleri kabul etmez.

Üstteki kartlar sahadaki gateway ve etiket sürümlerinin dağılımını gösterir.

### 5.4 Mağaza krokisi ve saha keşfi
Şube sayfası → **Kroki** (veya etiket detayındaki "krokide" bağlantısı).
- **Kroki Yükle:** mağaza planı görseli (PNG / JPEG / SVG, en fazla 4 MB). **Ölçek:** genişlik ve
  derinlik (m).
- Sağdaki **Yerleştirilmemiş** listesinden etiket ve gateway'leri krokiye sürükleyin; yerleşenleri
  sürükleyerek taşıyın, listeye geri sürükleyince kaldırılır. **Konumları Kaydet**.
- Noktaların rengi bağlantı kalitesidir (yeşil iyi, turuncu orta, kırmızı zayıf, gri bilinmiyor).
  **Kapsama alanı** açıkken her gateway'in çevresine menzil halkası (varsayılan 20 m) çizilir.
- **Saha Keşfi:** alan, gateway başına etkin alan (%40 örtüşme payıyla) ve etiket sayısına göre
  önerilen gateway sayısı.

### Test adımları
1. Gateway detayı → Ağ ve Radyo → statik IP'yi `10.0.0.300` yapın → hata. Geçerli IP + kapasite →
   "gateway'e gönderildi"; gateway logunda yeni ayar görünmeli.
2. **Logları Al** → log satırları; **Teşhis** → kontrol listesi ve etiket ping'leri.
3. Gateway'ler → Kanal Planı → şube seç → öneri tablosu.
4. Yeni bir gateway sahiplenin; eski gateway → Değiştir → yenisini seçin → etiketler yeni gateway'de,
   eski gateway devre dışı ve "Yerine geçen" alanı dolu olmalı.
5. Firmware: `include/ota_pubkey.h`'ye açık anahtarı koyup 2.5.0'ı derleyin ve USB ile yükleyin;
   sonra 2.5.1'i panele yükleyin → Yayınla → Dağıt %50 → bir gateway güncellenip yeniden bağlanmalı,
   dağıtımda "Başarılı" görünmeli → İlerlet %100.
6. Şube → Kroki → plan yükle, ölçek 40 × 25 m → etiketleri ve gateway'leri yerleştirin → kaydedin →
   sayfayı yenileyince konumlar korunmalı; menzili değiştirince halkalar büyümeli.

### Gateway firmware 2.5.0 notları
- Yeni: etiket komutları (0xA5), bağlantı kalitesi ve etiket telemetrisi, kanal ve statik IP ayarı,
  log halka tamponu, teşhis, imzalı OTA (gateway ve etikete aktarım), `late_result`.
- Çok sayfalı etikette sayfa numarası resim başlığının `flags` baytında gider (bit 0–2 = sayfa − 1).
- Bölüm tablosu `min_spiffs.csv` oldu (OTA için 2 × 1,9 MB uygulama alanı). 2.5.0 ilk kez **USB ile**
  yüklenmeli (bölüm tablosu ve imza anahtarı); sonraki sürümler panelden OTA ile gider.
- Etiket tarafı protokolü: [docs/esl-komutlari.md](esl-komutlari.md). STM32 yazılımı güncellenene
  kadar komutlar "iletildi" olarak döner ama pil / sıcaklık bilgisi gelmez.

---

## 6. Stok ve ERP bağlantıları (Doküman §3.3, §11)

### 6.1 Organizasyon: bayi katmanı isteğe bağlı
Ürünü doğrudan müşteri firmalara satıyorsanız bayi katmanına gerek yoktur. **Sistem Ayarları →
Organizasyon → Bayi katmanını kullan** kapalıyken yapı **Merkez → Firma → Şube** olur:

- menüde *Bayiler* görünmez, firmalar listesinde bayi sütunu gizlenir;
- yeni firmalar otomatik olarak merkeze ("Merkez" bayisi) bağlanır;
- veritabanındaki bayi kayıtları silinmez; anahtar açılınca her şey geri gelir.

Yeni kurulumlarda anahtar kapalı gelir. Birden fazla bayisi olan eski kurulumlarda açık kalır.

### 6.2 ERP bağlantısı ekleme
**Entegrasyon → ERP Bağlantıları → Yeni bağlantı.**

1. ERP türünü seçin: **Logo Tiger / Go, Mikro, Netsis, Genel REST / JSON** veya
   **API ile gönderim (push)**. (Süper admin ayrıca *Demo ERP* görür.)
2. Veri adresini (ERP'nin REST servisi veya mağazadaki yerel köprü), kayıt yolunu
   (`data.items` gibi), kimlik başlığını ve zamanlamayı girin. Kimlik değeri şifreli saklanır.
3. Neler eşitlensin: ürün bilgileri, fiyatlar, şube stokları, yeni ürünleri ekle, değişen
   etiketleri gönder.
4. *Alan eşlemesi* bölümünde ERP sütun adları hazır gelir (Logo: `CODE`, `NAME`, `PRICE`,
   `INVENNO`, `ONHAND`...). ERP'niz farklı sütun kullanıyorsa buradan değiştirin.
5. **Oluştur ve test et**: panel ERP'den veri çeker ama **hiçbir şey yazmaz**. Kaç kayıt
   geldiğini, örnek satırları ve ambar/depo kodlarının hangi şubeyle eşleştiğini gösterir.
6. **İlk eşitlemeyi çalıştır.**

**Şube eşleşmesi:** ERP'deki ambar / depo numarası şubenin **ERP kodu** alanıyla eşleşir (yoksa
şube kodu, sonra şube adı denenir). Bağlantı detayındaki *Şube eşleşmesi* sekmesinden ERP
kodları doğrudan girilebilir. Eşleşmeyen ambarın satırları çalışmanın hata listesine düşer;
diğer satırlar yine işlenir (durum: *Kısmi*).

### 6.3 Bağlantı detayı
- Üstte son çalışma, sonraki çalışma, başarı oranı ve son alınan ürün sayısı.
- **Çalışma geçmişi grafiği**: her çalışmada kaç fiyat, stok ve yeni ürün değişti. Çubuğa
  tıklayınca o çalışma açılır.
- **Çalışmalar** tablosu: tetikleyen (elle, zamanlanmış, API), durum, sayılar, kuyruğa alınan
  etiket sayısı (toplu işe bağlantı), süre.
- **Çalışma detayı**: alınan satır, ürün, yeni/güncellenen ürün, fiyat ve stok değişikliği,
  kuyruğa alınan etiket ve hata sayıları; **değişiklik listesi** (ürün, alan, şube, eski → yeni
  değer, alana göre süzme ve arama) ve hata listesi.
- **Ayarlar**: ad, zamanlama, adres, kimlik, eşitleme seçenekleri, etkin/pasif, alan eşlemesi,
  silme. Bağlantı silinince ürünler, fiyatlar ve stoklar yerinde kalır.
- *push* türünde **ERP'den gönderim** sekmesi: API anahtarı adımları ve kopyalanabilir örnek
  istek.

### 6.4 Stok ekranı
**Ürün ve Fiyat → Stok.** Merkez kullanıcıları sağ üstten firmayı, çok şubeli firmalar şubeyi
seçer. Şube kullanıcısı yalnızca kendi şubesini görür.

- **Kartlar**: izlenen ürün, tükenen (stok 0 veya altı), kritik seviyede (kritik stok sınırında
  veya altında), satış ve maliyet fiyatıyla stok değeri. Tükenen / kritik kartına tıklamak
  listeyi süzer.
- **Stok hareketi**: son 30 günün çıkış (satış) ve giriş (mal kabul) miktarları.
- **Stok durumu**: tükendi / kritik / yeterli / takipsiz dağılımı.
- **Şubeler**: şube başına tükenen, kritik, yeterli ürün sayısı ve stok değeri. Şube adına
  tıklayınca o şubeye geçilir.
- **Kritik ürünler**: önce tükenenler, sonra kritik sınıra en yakın olanlar.
- **Liste**: ürün × şube tablosu (6 şubeye kadar her şube ayrı sütun; daha fazlasında toplam).
  Durum (Sorunlu, Tükenen, Kritik, Yeterli, Takipsiz), kategori, arama ve sıralama. **CSV** ile
  dışa aktarılır.
- **Ürün stok detayı** (satıra tıklayın): şube stokları, kritik sınır, son 30 günlük şube
  grafiği ve hareket listesi (ERP, Excel, API, elle düzeltme). Ürün düzenleme yetkisi olan
  kullanıcı sayım farkını buradan düzeltir (işlem kaydına *Stok elle düzeltildi* düşer). ERP
  bağlantısı açıksa bir sonraki eşitlemede ERP'deki değer yazılır.
- Firmada ERP bağlantısı varsa üstte son eşitleme bilgisi ve **Şimdi eşitle** düğmesi görünür.

Stok Excel aktarımı ve API ile de gelir: şube satırında (`branchCode` dolu) `stockQty` ve
`minStock` o şubenin stoğuna yazılır, ürün toplamı şubelerden hesaplanır.

### 6.5 Genel bakış ve güncellemeler
- **Genel Bakış**: 24 saatlik başarı oranı, son 14 günün etiket güncellemeleri grafiği, gateway
  durumu, stok uyarıları, etiket sağlığı (son gönderim, pil, bağlantı) ve son ERP eşitlemeleri.
- **Güncellemeler**: günlük gönderim grafiği, son 7 günün başarı oranı ve ortalama tamamlanma
  süresi; toplu işler *Devam eden / Sorunlu / ERP* olarak süzülür.
- **Toplu iş detayı**: gateway dağılımı, sık görülen hatalar (mesaja göre gruplanmış) ve seri
  no / etiket / ürün araması.

### 6.6 Demo ortamı
**Sistem Ayarları → Demo ortamı → Demo kur** (süper admin). Kurulan:

| Firma | Şubeler (ERP kodu 1–5) | Ürün | Etiket |
|---|---|---|---|
| *Demo Market A.Ş.* | Kadıköy, Beşiktaş, Çankaya, Bornova, Nilüfer | 84 (manav, süt, şarküteri, et, fırın, kuru gıda, içecek, temizlik, bebek…) | 120 |
| *Demo Yapı Market Ltd.* | Ümraniye, Bağcılar, Keçiören, Karşıyaka, Muratpaşa | 49 (boya, el aletleri, elektrik, tesisat, bahçe, zemin…) | 100 |
| *Demo Elektronik A.Ş.* | Ataşehir, Bakırköy, Yenimahalle, Konak, Seyhan | 46 (telefon, bilgisayar, TV, beyaz eşya, küçük ev aletleri, oyun…) | 80 |

Her firmada:
- bölgeler (Marmara, İç Anadolu, Ege, Akdeniz) ve her şubede ürün kategorilerine göre reyonlar;
- şube bazında fiyat ve stok (büyük şubede daha çok stok), birkaç tükenen / kritik ürün, 30 günlük stok geçmişi;
- *Demo ERP* bağlantısı: 10 dakikada bir satış, mal kabul, fiyat değişimi ve indirim üretir;
- her şubede bir sanal gateway (toplam 15): sunucu kendi WebSocket ucuna gerçek bir gateway gibi
  bağlanır, etiket gönderimleri gerçekten kuyruktan geçer (%95 başarı); birkaç etikette düşük pil / zayıf sinyal;
- kullanıcılar: firma yöneticisi (`<firma>.yonetici@demo.local`), fiyat yöneticisi (`<firma>.fiyat@demo.local`)
  ve her şubeye şube müdürü (`<firma>.<şube>@demo.local`, ör. `demo.kadikoy`, `yapi.umraniye`,
  `elektronik.atasehir`). Hepsinin şifresi aynıdır. **Şifre yalnızca kurulumda bir kez gösterilir.**

**Kaldır** düğmesi üç demo firmayı tüm verisiyle siler; diğer firmalara dokunmaz.

### Test adımları
1. Süper admin: Sistem Ayarları → Demo kur. Gösterilen firma yöneticisi bilgisini not alın.
2. Firma yöneticisiyle girin: Genel Bakış'ta grafikler, stok uyarıları ve ERP eşitlemeleri dolu.
3. Stok: *Tükenen* kartına tıklayın, liste süzülür. Bir ürünü açın, Kadıköy stoğunu değiştirip ✓.
   Hareketlerde *Elle düzeltme* görünür.
4. ERP Bağlantıları → Demo ERP → **Şimdi eşitle**. Çalışma detayında fiyat ve stok değişiklikleri
   listelenir; *Etiket gönderimini aç* ile toplu işe geçin.
5. Kadıköy şube müdürüyle girin: Stok ekranında yalnızca Kadıköy görünür.
6. Sistem Ayarları → *Bayi katmanını kullan*'ı açıp kapatın; menüde Bayiler görünür / gizlenir.
7. Açık / koyu tema: sol alttaki ay / güneş düğmesi. Tüm grafikler temaya göre yeniden çizilir.
