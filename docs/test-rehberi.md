# Test Rehberi — Faz A, B, C (canlı sistem)

Bu rehber şu an panelde **gerçekten çalışan** özellikleri sırayla denemeniz için hazırlandı.
Her adımın yanında "Beklenen" sonucu var; tutmayan bir şey olursa adım numarasını ve ekran
görüntüsünü iletin. Ayrıntılı ekran anlatımı: [kullanim-kilavuzu.md](kullanim-kilavuzu.md).

Adres: https://etiket.193.33.29.193.sslip.io  (önce Coolify'da **Deploy** yapılmış olmalı)

## 0. Şu an ne hazır, ne değil?

| Konu | Durum |
|---|---|
| Bayi > Firma > Bölge > Şube > Reyon/Raf, roller, 2FA, davet, API anahtarı (Faz A) | ✅ Hazır |
| Ürün kartı, seviyeli fiyat, onay akışı, toplu fiyat, Excel içe/dışa aktarma, döviz (Faz B) | ✅ Hazır |
| Etiket durumu, komutlar, çoklu ürün/sayfa, RMA, gateway ayarları, OTA, kroki (Faz C) | ✅ Hazır (komutlar için gateway firmware 2.5.0 gerekir) |
| **Logo entegrasyonu** | ⚠️ **Kısmen:** Excel ile içe aktarma ve API ile toplu gönderim hazır. Logo'ya **doğrudan bağlanıp otomatik eşitleme** (SQL/REST bağlayıcı, zamanlı çekme, hata ekranı) **Faz G**'de gelecek. |
| Tasarımcı eklemeleri (D), kampanya ve zamanlama (E), alarm/bildirim/dashboard (F), API v1 + webhook + HKS (G), raporlar (H), mobil PWA (I), lisans/ödeme/e-Fatura (J), kurulum sihirbazı/yedek (K) | ⏳ Henüz yapılmadı |

## 1. Hazırlık (10 dk)

1. Süper admin ile girin → **Bayiler → Yeni Bayi**: "Test Bayi", yönetici e-postası ve şifresi.
2. Çıkış → bayi yöneticisiyle girin → **Firmalar → Yeni Firma**: "Test Market", ilk şube "Merkez",
   firma yöneticisi e-postası/şifresi.
3. Çıkış → firma yöneticisiyle girin. Bundan sonraki adımların çoğu bu kullanıcıyla.
4. **Şubeler → Yeni Şube**: "Alsancak", kod `ALS`, ERP kodu `D02`.
5. Şube → **Reyon/Raf** sekmesi: Manav → Koridor 1 → "Raf 1–4" (toplu ekleme).

**Beklenen:** Sol üstte "Test Market" görünür; bayi kullanıcısı firmayı listede, firma kullanıcısı
yalnızca kendi şubelerini görür.

## 2. Kullanıcı ve güvenlik (Faz A, 10 dk)

1. **Kullanıcılar → Yeni**: rol "Fiyat Yöneticisi" (fiyat@...), rol "Reyon Personeli" + şube Alsancak.
2. Reyon personeliyle girin → Ürünler'de fiyat alanı **kilitli**, yalnızca Alsancak görünür.
3. **Profil → İki adımlı doğrulama**: telefonla QR okutun → kod girin → kurtarma kodlarını saklayın.
   Çıkıp girin → 6 haneli kod sorulmalı.
4. **Roller ve İzinler**: "Reyon Personeli"ni kopyalayıp özel rol yapın, "ürün düzenleme" ekleyin.
5. **Kullanıcılar → Davet**: şifresiz kullanıcı ekleyin → e-postadaki bağlantı ile şifre belirlenir
   (SMTP ayarlı değilse e-posta gitmez; bu Faz F'de panelden ayarlanacak).

## 3. Ürün ve fiyat (Faz B, 15 dk)

1. **Ürünler → Yeni Ürün**: "Domates", stok kodu `DOM-001`, barkod `8690000000012`, fiyat 20,00,
   birim kg, ambalaj 1 kg, menşei, SKT.
   **Beklenen:** birim fiyat "20,00 TL/KG"; hatalı barkod (`8690000000013`) reddedilir.
2. Domates → **Fiyat** sekmesi → Alsancak şube fiyatı 19,00 → "Şubelerde geçerli fiyat" farklı görünür.
3. **Firma Ayarları → onay sınırı %20**. Fiyat yöneticisiyle fiyatı 30,00 yapın →
   **Beklenen:** "onaya gönderildi", fiyat değişmez. Firma yöneticisi **Fiyat Onayları**'ndan onaylar.
4. 3 ürün seçin → **Fiyat güncelle** → %5, yuvarlama x,90 → Önizle → Uygula.
5. **Dışa aktar → Excel / PDF fiyat listesi** çalışmalı.

## 4. Logo'dan ürün ve fiyat alma (bugün yapılabilenler)

### 4A. Excel ile (en kolay yol)

1. Logo'da **Malzemeler** listesini açın → sağ tık → **Excel'e aktar** (Tiger/Go: "Listeyi Excel'e
   gönder"). En az şu sütunlar olsun: Malzeme Kodu, Malzeme Açıklaması, Barkodu, Birimi, Satış Fiyatı 1,
   KDV Oranı. İsterseniz şube kodu sütunu ekleyin.
2. Panel → **Ürünler → İçe aktar** → dosyayı seçin.
3. **Sütun eşleme** ekranında Logo sütunları otomatik eşleşir (Malzeme Kodu → Stok kodu, Malzeme
   Açıklaması → Ürün adı, Satış Fiyatı 1 → Fiyat, LOGICALREF → ERP kimliği...). Eşleşmeyenleri
   açılır listeden siz seçin.
4. Mod: ilk seferde **Ekle ve güncelle**; sonraki günlük fiyat güncellemelerinde
   **Sadece fiyatları güncelle**. Logo fiyatları KDV hariçse "Fiyatlar KDV hariç" kutusunu işaretleyin.
5. **Aktar** → sonuç ekranı: yeni / güncellenen / aynı / hatalı sayıları; hatalı satırlar nedenleriyle
   listelenir ve Excel olarak indirilebilir.

**Beklenen:** fiyatı değişen ürünlere bağlı etiketler "Bekliyor" durumuna geçer; **Değişenleri
gönder** ile etiketlere gider.

### 4B. API ile (yarı otomatik; Logo tarafında küçük bir betik/yazılım gerekir)

> Ayrıntılı anlatım, alan listesi ve Logo SQL'den okuyup gönderen hazır PowerShell betiği:
> [entegrasyon-kilavuzu.md](entegrasyon-kilavuzu.md).

1. Firma yöneticisiyle **API Anahtarları → Yeni**: ad "Logo", izinler: ürün görüntüleme, ürün
   düzenleme, ürün ekleme, fiyat düzenleme. Anahtar (`esl_...`) **bir kez** gösterilir, kaydedin.
2. Aşağıdaki isteği Windows PowerShell'den deneyin (anahtarı kendi anahtarınızla değiştirin):

```powershell
$h = @{ "Authorization" = "Bearer esl_XXXX_YYYY"; "Idempotency-Key" = [guid]::NewGuid().ToString() }
$body = @{
  mode = "upsert"; source = "erp"
  rows = @(
    @{ code = "DOM-001"; name = "Domates"; barcode = "8690000000012"; price = "24,90"; unit = "kg"; externalId = "1001" },
    @{ code = "SAL-001"; name = "Salatalık"; price = "19,90"; branchCode = "D02" }
  )
} | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Put -Uri "https://etiket.193.33.29.193.sslip.io/api/products/bulk" -Headers $h -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))
```

**Beklenen cevap:** `created`, `updated`, `pricesChanged`, `unchanged`, `errors` (satır no + neden).
Aynı `Idempotency-Key` ile tekrar gönderirseniz işlem ikinci kez yapılmaz. `branchCode` şubenin
kodu veya ERP kodudur; verilirse o şubenin fiyatı yazılır. Tek seferde en fazla 10.000 satır.

> **Faz G'de gelecek:** Logo veritabanına (SQL) veya Logo REST servisine doğrudan bağlanan
> bağlayıcı, belirli aralıklarla otomatik çekme, eşitleme geçmişi ve hata ekranı, mutabakat raporu.
> O zamana kadar Logo verisini 4A veya 4B ile alırsınız.

## 5. Etiket ve gateway (Faz C)

**Gateway firmware 2.3 ile (yeni yazılım yüklemeden) denenebilenler:**
1. **Etiketler**: üstteki durum çipleri (Güncel / Bekliyor / Eşleşmemiş...), süzgeçler.
2. Bir etikete ürün bağlayın (etiket detayı → Ürün / Sayfa → barkod → Bağla).
   **Beklenen:** etiket hemen kuyruğa alınır, gönderim bitince "Güncel".
3. **Sistem Ayarları → Ekran Modelleri** → modeli düzenleyin: pil tipi, sayfa 2, ürün yeri 2.
   Etiket detayında 2. ürün yeri ve 2. sayfa şablonu seçilebilir olur.
4. **RMA**: etiket detayı → RMA → Arıza kaydı aç → **Arıza / RMA** menüsü → Yönet → yeni seri no
   → eski etiket devre dışı, yeni etiket aynı ürünle gelir.
5. **Şube → Kroki**: plan görseli yükleyin, ölçek girin, etiket/gateway'leri sürükleyin, kaydedin.
6. **Gateway detayı**: göstergeler (doluluk, kuyruk, 24 saat başarı), bağlı etiketler.
7. **Firmware (OTA)** (süper admin): bir .bin yükleyin → Yayınla → Dağıt önizlemesi.

**Gateway firmware 2.5.0 yüklendikten sonra:**
1. `include/ota_pubkey.h`'ye panelden alınan açık anahtarı yapıştırın, derleyin, **USB ile** yükleyin.
2. Gateway detayı → **Teşhis** ve **Logları Al** çalışmalı; Canlı Durum'da CPU/bellek/sıcaklık görünür.
3. Etiket → **Komut → LED yak / Durum sorgula**. STM32 yazılımı komutları desteklemiyorsa sonuç
   "iletildi" olur ama pil/sıcaklık gelmez (docs/esl-komutlari.md ekibe iletilmeli).
4. Etiket listesinde **bağlantı kalitesi** her gönderimden sonra dolar.
5. Sonraki bir sürümü (ör. 2.5.1) panelden yükleyip **Dağıt %50** → gateway güncellenip yeniden
   bağlanır, dağıtımda "Başarılı".

⚠️ **Kanal değiştirmeyin:** mevcut alıcılar sabit kanal 40'ta; gateway kanalı değişirse etiketlere
ulaşılamaz.

## 6. Hata bildirirken

- Hangi kullanıcı (rol) ile, hangi bölüm ve adım numarası
- Ekran görüntüsü ve varsa kırmızı hata mesajının metni
- İşlem Geçmişi'nde ilgili satır (zaman, kullanıcı)
