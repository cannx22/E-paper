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
