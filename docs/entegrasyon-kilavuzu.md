# Entegrasyon Kılavuzu: Logo, Mikro, Netsis ve diğer ERP / POS sistemleri

Bu kılavuz, ürün ve fiyat bilgisinin ERP'den (Logo Tiger/Go, Mikro, Netsis, Nebim, kendi
yazılımınız) etiket paneline nasıl aktarılacağını anlatır. İki okuyucusu vardır:

- **Firma yöneticisi:** 1. ve 2. bölümler (hangi yol, API anahtarı nasıl alınır).
- **Entegrasyonu yazan kişi** (Logo iş ortağı, firmanın yazılımcısı): 3. bölümden itibaren.

Buradaki her istek `server/test/integration.test.js` testinde çalıştırılarak doğrulanmıştır.

## 1. Hangi yolu seçmeliyim?

| Yol | Ne gerekir | Ne zaman uygun |
|---|---|---|
| **A. Excel ile içe aktarma** | Hiçbir şey. ERP'den Excel'e aktarıp panele yüklenir. | Az ürün, seyrek fiyat değişikliği, deneme dönemi |
| **B. API ile otomatik gönderim** | ERP tarafında küçük bir betik veya program (örnek 6. bölümde) | Her gün veya gün içinde birkaç kez fiyat değişen marketler |
| **C. Hazır ERP bağlayıcısı** | Panelden bağlantı ayarı | **Henüz yok** (Faz G). Gelene kadar B kullanılır. |

Excel yolu [test-rehberi.md](test-rehberi.md) 4A bölümünde anlatılır. Panel Logo, Mikro ve Netsis
sütun adlarını (Malzeme Kodu, Satış Fiyatı 1, LOGICALREF, sto_kod...) kendisi tanır.

> **Önemli:** Bu otomatik sütun tanıma **yalnızca panelden Excel yüklerken** çalışır. API'de
> alanlar 4. bölümdeki adlarla (`code`, `name`, `price`...) gönderilmelidir.

## 2. API anahtarı alma (firma yöneticisi)

1. Panelde **Yönetim → API Anahtarları → Yeni Anahtar**.
2. **Ad:** ör. `Logo Tiger entegrasyonu`.
3. **İzinler:** aşağıdaki tablodan işinize yarayanları seçin. Gerekenden fazlasını vermeyin.

   | İzin | Ne için |
   |---|---|
   | Ürünleri görüntüleme | Zorunlu (toplu gönderim bunu ister) |
   | Ürün ekleme ve içe aktarma | ERP'de açılan yeni ürünler panele eklensin |
   | Ürün bilgisi düzenleme | Ad, barkod, birim gibi bilgiler güncellensin |
   | Fiyat ve fiyat geçmişi görüntüleme, Fiyat değiştirme | Fiyat gönderimi |
   | Etiketleri görüntüleme, Etikete içerik gönderme | Değişen fiyatları etiketlere de kendisi göndersin |
   | Ürün listesini dışa aktarma | Paneldeki listeyi geri okuyup karşılaştırmak (isteğe bağlı) |

4. **Şube kısıtı** (isteğe bağlı): anahtar yalnızca seçilen şubelerde iş yapabilir.
5. **Dakikalık istek sınırı:** varsayılan 600. Toplu gönderim tek istek olduğu için yeterlidir.
6. **Kaydet.** Anahtar (`esl_xxxxxxxx_...`) **yalnızca bir kez** gösterilir. Kopyalayıp
   entegrasyonu yazan kişiye güvenli bir yoldan (e-posta değil, şifre yöneticisi vb.) iletin.

Anahtar ele geçirilirse aynı sayfada **Yenile** ile yeni anahtar üretin; eski anahtar anında
geçersiz olur. Anahtarla yapılan her işlem **İşlem Kayıtları**'nda `api:<anahtar adı>` olarak görünür.

## 3. API'nin temelleri

| Konu | Değer |
|---|---|
| Adres | `https://etiket.193.33.29.193.sslip.io/api/...` (kendi sunucunuzda kendi adresiniz) |
| Kimlik | `Authorization: Bearer esl_...` başlığı (veya `X-API-Key: esl_...`) |
| Biçim | JSON, UTF-8: `Content-Type: application/json; charset=utf-8` |
| Tekrar koruması | `Idempotency-Key: <benzersiz metin>` başlığı. Aynı anahtarla gelen ikinci istek yeniden işlenmez, ilk cevap aynen döner (cevapta `Idempotent-Replay: true`). 2 gün saklanır. |
| İstek boyutu | En fazla 6 MB ve 10.000 satır. 2.000 satırlık parçalar önerilir. |

**Bağlantı testi:**

```powershell
$h = @{ Authorization = "Bearer esl_XXXX_YYYY" }
Invoke-RestMethod -Uri "https://etiket.193.33.29.193.sslip.io/api/me" -Headers $h
```

Cevapta `apiKey: True`, firma kimliği ve izin listesi görünür.

**Hata kodları:** Hata metinleri `HATA: ...` ile başlar ve Türkçedir.

| Kod | Anlamı | Ne yapılmalı |
|---|---|---|
| 400 | İstek hatalı (ör. satır yok, 10.000'den fazla satır) | Metni okuyup isteği düzeltin |
| 401 | Anahtar yanlış, iptal edilmiş veya süresi dolmuş | Firma yöneticisinden yeni anahtar isteyin |
| 403 | Anahtarın bu işe izni yok | 2. bölümdeki izni ekletin |
| 409 | Aynı `Idempotency-Key` ile istek hâlâ işleniyor | Birkaç saniye bekleyip tekrar deneyin |
| 429 | Dakikalık sınır aşıldı | `Retry-After` başlığındaki saniye kadar bekleyin |
| 5xx | Sunucu hatası | Aynı `Idempotency-Key` ile tekrar deneyin (çift işlem olmaz) |

## 4. Ürün ve fiyat gönderme: `PUT /api/products/bulk`

Tek istekte çok sayıda ürün eklenir veya güncellenir. Her satır ayrı işlenir; hatalı bir satır
diğerlerini bozmaz.

```json
{
  "mode": "upsert",
  "rows": [
    { "externalId": "1001", "sourceSystem": "logo", "code": "DOM-001", "name": "Domates",
      "barcode": "8690000000012", "unit": "kg", "price": "24,90", "vatRate": 1, "category": "Manav" },
    { "externalId": "1002", "sourceSystem": "logo", "code": "SAL-001", "price": 19.90, "branchCode": "D02" }
  ]
}
```

### 4.1 Mod (`mode`)

| Mod | Ne yapar | Kullanım |
|---|---|---|
| `upsert` | Yoksa ekler, varsa bilgisini ve fiyatını günceller | İlk yükleme, gece tam eşitleme |
| `prices_only` | Yalnızca fiyat yazar. Panelde olmayan ürün hata olarak döner. | Gün içi fiyat güncellemesi |
| `create_only` | Yalnızca yeni ürünleri ekler, var olanlara dokunmaz | Yeni ürün aktarımı |

`mode` verilmezse: anahtarın ürün ekleme izni varsa `upsert`, yoksa `prices_only`.

### 4.2 Ürün eşleştirme

Panel, gelen satırın hangi ürün olduğunu şu sırayla bulur:

1. `externalId` + `sourceSystem` (ör. Logo'daki `LOGICALREF` ve `"logo"`)
2. `code` (stok kodu, büyük/küçük harf fark etmez)
3. `barcode` (ana barkod veya ek barkodlardan biri)

Her satırda bu üçünden en az biri olmalıdır. **`externalId` göndermeniz önerilir:** ERP'de stok
kodu değişse bile ürün doğru eşleşir. `sourceSystem` değerini her istekte aynı yazın (`logo`,
`mikro`, `netsis`...). Farklı yazılırsa ERP kimliğiyle eşleşmez ve eşleşme stok koduna kalır.

### 4.3 Alanlar

| Alan | Açıklama | Örnek |
|---|---|---|
| `externalId` | ERP'deki kayıt kimliği (80 karakter) | `"1001"` |
| `sourceSystem` | Kaynak sistem adı (40 karakter) | `"logo"` |
| `code` | Stok kodu (60 karakter) | `"DOM-001"` |
| `name` | Ürün adı (200). Yeni üründe zorunlu. | `"Domates"` |
| `shortName` | Etiket için kısa ad (60) | `"Domates Salkım"` |
| `barcode` | EAN-8/13, UPC veya serbest. EAN kontrol hanesi denetlenir. | `"8690000000012"` |
| `price` | Satış fiyatı, KDV dahil. `"24,90"`, `"24.90"` veya `24.9` | `"24,90"` |
| `oldPrice` | Üstü çizili eski fiyat | `"29,90"` |
| `memberPrice`, `campaignPrice` | Üye / kampanya fiyatı | `"21,90"` |
| `vatRate` | KDV oranı (%) | `1`, `10`, `20` |
| `unit` | Birim | `"kg"`, `"adet"` |
| `unitQty`, `unitBase` | Ambalaj miktarı ve birim fiyat tabanı (birim fiyat hesabı) | `0.5`, `"kg"` |
| `category`, `department`, `brand` | Kategori, reyon, marka | `"Manav"` |
| `origin`, `lotNo`, `hksTag` | Menşei, parti no, HKS künye no | `"Antalya"` |
| `productionDate`, `expiryDate` | Tarih: `GG.AA.YYYY` veya `YYYY-AA-GG` | `"31.12.2026"` |
| `stockQty`, `minStock` | Stok miktarı ve en az stok | `120` |
| `campaignText` | Etikette kampanya metni (120) | `"2 al 1 öde"` |
| `active` | Satışta mı | `true` / `false` |
| `status` | `active`, `sale_closed` (satışa kapalı), `removed` (raftan kalktı) | `"sale_closed"` |
| `currency` | `TRY`, `USD`, `EUR`, `GBP` (yoksa firmanın para birimi) | `"TRY"` |
| `branchCode` | Şube satırı: fiyat ve stok o şubeye yazılır. Şubenin kodu, ERP kodu veya adı. | `"D02"` |
| `customFields` | Firmanın tanımladığı özel alanlar | `{ "raf_omru": 7 }` |

Gönderilmeyen alan **değiştirilmez**. Örneğin yalnızca `code` ve `price` gönderilirse ürün adı
olduğu gibi kalır.

**Şube stoğu:** `branchCode` verilen satırdaki `stockQty` ve `minStock` o şubenin stoğuna
yazılır; ürünün toplam stoğu şubelerin toplamı olur ve **Stok** ekranında şube bazında görünür.
Şubesiz satırdaki `stockQty` ürün toplamıdır (şube stoğu olmayan firmalar için).

**Şube fiyatı:** `branchCode` verilen satırda fiyat yalnızca o şubeye yazılır. Aynı ürün için
genel fiyat ayrı bir satırda (`branchCode` olmadan) gönderilir. Şubenin ERP kodu panelde
**Şubeler → Düzenle → ERP şube/depo kodu** alanına girilir.

**Fiyat onayı:** API'den gelen fiyatlar onaya düşmez; ERP fiyatın asıl kaynağı kabul edilir.
Fiyatla ilgili uyarılar (ör. büyük fiyat farkı) `warnings` içinde döner.

### 4.4 Cevap

```json
{
  "created": 2, "updated": 5, "unchanged": 1990, "pricesChanged": 4, "pendingApproval": 0,
  "changedProducts": 6, "affectedDevices": 9,
  "errors": [ { "row": 3, "message": "Barkod kontrol hanesi hatalı: 8690000000013", "data": { ... } } ],
  "warnings": []
}
```

- `row` gönderdiğiniz listede 1'den başlayan sıradır.
- Değişmeyen satırlar (`unchanged`) hiçbir şeye dokunmaz. Bu yüzden her seferinde tüm listeyi
  göndermek güvenlidir; yalnızca farklar işlenir.
- `affectedDevices`: fiyatı veya görünen bilgisi değişen ürünlere bağlı etiket sayısı. Bu
  etiketler **"Bekliyor"** durumuna geçer ama kendiliğinden gönderilmez (5. bölüm).

## 5. Değişenleri etiketlere gönderme

Fiyat güncellendikten sonra etiketleri yenilemek için iki yol vardır:

- Mağazada biri panelde **Değişenleri gönder** düğmesine basar, veya
- Entegrasyon bunu kendisi yapar (anahtarda "Etikete içerik gönderme" izni gerekir):

```http
GET  /api/label-sync/pending           → { "pending": 9, "products": 6, "bound": 240 }
POST /api/label-sync  { "pending": true }
```

Diğer seçimler: `{ "productIds": [12, 15] }`, `{ "serials": ["30000001"] }`. `"dryRun": true`
yalnızca sayar, göndermez. Gönderim sırası ve sonucu panelde **Güncellemeler** sayfasında izlenir.

## 6. Logo Tiger / Go için örnek: SQL'den okuyup gönderen PowerShell betiği

Logo'nun veritabanından ürün ve satış fiyatlarını okuyup panele gönderir, sonra değişen
etiketleri günceller. Logo SQL sunucusuna erişen herhangi bir Windows bilgisayarda çalışır;
ek program gerekmez.

> **Doğrulayın:** Tablo adlarındaki `001` firma numarasıdır. Fiyat kartlarında `PTYPE = 2` satış
> fiyatıdır. Kurulumunuzda farklı fiyat tipi, şube bazlı fiyat kartı veya KDV hariç fiyat
> kullanılıyorsa sorguyu Logo iş ortağınızla birlikte uyarlayın.

`C:\EtiketEntegrasyon\logo-gonder.ps1`:

```powershell
# Logo -> Etiket paneli fiyat esitleme
$Api     = "https://etiket.193.33.29.193.sslip.io/api"
$Key     = "esl_XXXX_YYYY"                          # API anahtari
$SqlConn = "Server=LOGOSQL;Database=TIGER;User Id=etiket_okur;Password=...;"
$Firma   = "001"
$Log     = "C:\EtiketEntegrasyon\log.txt"

$sql = @"
SELECT I.LOGICALREF, I.CODE, I.NAME, I.VAT, I.STGRPCODE,
  (SELECT TOP 1 B.BARCODE FROM LG_${Firma}_UNITBARCODE B WHERE B.ITEMREF = I.LOGICALREF ORDER BY B.LINENR) AS BARCODE,
  (SELECT TOP 1 P.PRICE FROM LG_${Firma}_PRCLIST P
    WHERE P.CARDREF = I.LOGICALREF AND P.PTYPE = 2 AND P.ACTIVE = 0
    ORDER BY P.BEGDATE DESC) AS PRICE
FROM LG_${Firma}_ITEMS I
WHERE I.ACTIVE = 0
"@

function Write-Log($m) { "$(Get-Date -Format s) $m" | Out-File -Append -Encoding utf8 $Log }

try {
  $cn = New-Object System.Data.SqlClient.SqlConnection $SqlConn
  $cn.Open()
  $cmd = $cn.CreateCommand(); $cmd.CommandText = $sql
  $t = New-Object System.Data.DataTable
  $t.Load($cmd.ExecuteReader()); $cn.Close()

  $rows = @(foreach ($r in $t.Rows) {
    $o = @{ externalId = "$($r.LOGICALREF)"; sourceSystem = "logo"; code = $r.CODE; name = $r.NAME }
    if ($r.BARCODE -isnot [DBNull]) { $o.barcode = $r.BARCODE }
    if ($r.PRICE   -isnot [DBNull] -and $r.PRICE -gt 0) { $o.price = [double]$r.PRICE }
    if ($r.VAT     -isnot [DBNull]) { $o.vatRate = [double]$r.VAT }
    if ($r.STGRPCODE -isnot [DBNull] -and $r.STGRPCODE) { $o.category = $r.STGRPCODE }
    $o
  })

  $h = @{ Authorization = "Bearer $Key" }
  $gun = Get-Date -Format "yyyyMMddHHmm"
  for ($i = 0; $i -lt $rows.Count; $i += 2000) {
    $parca = $rows[$i..([Math]::Min($i + 1999, $rows.Count - 1))]
    $h["Idempotency-Key"] = "logo-$gun-$i"
    $body = @{ mode = "upsert"; rows = @($parca) } | ConvertTo-Json -Depth 5
    $res = Invoke-RestMethod -Method Put -Uri "$Api/products/bulk" -Headers $h `
      -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))
    Write-Log "Parca $i : yeni $($res.created), guncel $($res.updated), fiyat $($res.pricesChanged), hata $($res.errors.Count)"
    foreach ($e in $res.errors) { Write-Log "  satir $($i + $e.row): $($e.message)" }
  }

  $h.Remove("Idempotency-Key")
  $s = Invoke-RestMethod -Method Post -Uri "$Api/label-sync" -Headers $h `
    -ContentType "application/json" -Body '{"pending":true}'
  Write-Log "Etiketlere gonderildi: $($s | ConvertTo-Json -Compress)"
}
catch { Write-Log "HATA: $($_.Exception.Message)"; exit 1 }
```

**Zamanlama** (yönetici olarak açılan komut isteminde; örnek her 30 dakikada bir):

```
schtasks /Create /TN "Etiket Logo Esitleme" /SC MINUTE /MO 30 /RU SYSTEM ^
  /TR "powershell -NoProfile -ExecutionPolicy Bypass -File C:\EtiketEntegrasyon\logo-gonder.ps1"
```

**Güvenlik önerileri:**
- SQL kullanıcısı yalnızca okuma yetkili olsun (`db_datareader`, yalnızca ilgili tablolar).
- Betik dosyası anahtar ve şifre içerir; klasör izinlerini yalnızca yöneticilere açın.
- Çok büyük katalogda yalnızca değişenleri göndermek isterseniz Logo'daki
  `CAPIBLOCK_MODIFIEDDATE` alanıyla son çalışmadan sonra değişen kayıtları seçebilirsiniz. Tam
  liste göndermek de doğru çalışır (değişmeyenler atlanır).

## 7. Mikro ve Netsis için alan karşılıkları

Betiğin yapısı aynıdır; yalnızca SQL sorgusu değişir. Sık kullanılan alanlar (sürüme göre
farklılık gösterebilir, iş ortağınızla doğrulayın):

| Panel alanı | Logo Tiger/Go | Mikro | Netsis |
|---|---|---|---|
| `externalId` | `LG_001_ITEMS.LOGICALREF` | `STOKLAR.sto_Guid` | `TBLSTSABIT.STOK_KODU` |
| `code` | `ITEMS.CODE` | `STOKLAR.sto_kod` | `TBLSTSABIT.STOK_KODU` |
| `name` | `ITEMS.NAME` | `STOKLAR.sto_isim` | `TBLSTSABIT.STOK_ADI` |
| `barcode` | `UNITBARCODE.BARCODE` | `BARKOD_TANIMLARI.bar_kodu` | `TBLSTSABIT.BARKOD1` |
| `price` | `PRCLIST.PRICE` (`PTYPE=2`) | `STOK_SATIS_FIYAT_LISTELERI.sfiyat_fiyati` | `TBLSTSABIT.SATIS_FIAT1` |
| `vatRate` | `ITEMS.VAT` | `sto_toptan_vergi` (vergi kodu → oran çevrilir) | `TBLSTSABIT.KDV_ORANI` |

## 8. Sık sorulanlar

**Etiketler fiyat gönderince hemen değişmiyor.** Toplu gönderim etiketleri yalnızca
"Bekliyor" yapar. 5. bölümdeki `label-sync` çağrısını ekleyin veya panelden gönderin.

**Aynı ürün iki kez oluştu.** İlk yükleme Excel'den, sonraki API'den yapıldıysa Excel'deki
ürünlerin `sourceSystem` alanı boştur; API'den `externalId` ile gelen satır onlarla eşleşmez ve
stok koduna, sonra barkoda bakılır. Stok kodu ve barkod da farklıysa yeni ürün açılır. Stok
koduyla eşleşen ürüne ERP kimliği ilk API gönderiminde yazılır, sonrasında kimlikle eşleşir.
En temizi ilk yüklemeyi de API ile yapmaktır.

**`Şube bulunamadı: D02`.** Paneldeki şubenin kodu veya ERP kodu `D02` değil. Şube kartına ERP
kodunu girin.

**`Fiyat sıfır veya negatif olamaz`.** Fiyatı olmayan ürünlerde `price` alanını hiç göndermeyin.

**Paneldeki ürün listesini nasıl okurum?** `GET /api/products?q=DOM-001` (arama) veya
"Ürün listesini dışa aktarma" izniyle `GET /api/products-export?format=csv|json`.

## 9. Panelden ERP bağlayıcısı (betik gerekmeden)

**Entegrasyon → ERP Bağlantıları → Yeni bağlantı** ile sunucu veriyi ERP'den kendisi çeker:

| Tür | Kaynak | Hazır sütun eşlemesi (kod · fiyat · şube · stok · kritik) |
|---|---|---|
| Logo Tiger / Go | Logo Objects REST veya `LG_xxx_ITEMS` + `STINVTOT` okuyan yerel köprü | `CODE` · `PRICE` · `INVENNO` · `ONHAND` · `MINLEVEL` |
| Mikro | Mikro API veya `STOKLAR` + depo miktarları | `sto_kod` · `sfiyat_fiyati` · `dep_no` · `miktar` · `sto_min_stok` |
| Netsis | NetOpenX REST veya `TBLSTSABIT` + depo bakiyeleri | `STOK_KODU` · `SATIS_FIAT1` · `DEPO_KODU` · `BAKIYE` · `ASGARI_STOK` |
| Genel REST / JSON | JSON dizi dönen herhangi bir adres | `code` · `price` · `branch` · `stock` · `minStock` |
| API ile gönderim (push) | ERP betiği `PUT /api/products/bulk` çağırır (4. bölüm) | — |

- Adres JSON dizi veya içinde dizi olan bir nesne döndürmelidir; dizinin yolu *Kayıt yolu*
  alanına yazılır (`data.items`). Kimlik başlığı (`Authorization: Bearer ...`) şifreli saklanır.
- Aynı ürün için şube başına bir satır gelebilir (ambar/depo sütunu dolu). Şubesiz satır firma
  fiyatıdır; yoksa şubelerde en sık görülen fiyat firma fiyatı kabul edilir, farklı olan şubelere
  şube fiyatı yazılır.
- Sayılar `1.234,56`, `1234.56` veya sayı olarak gelebilir.
- **Test** düğmesi veriyi çeker, hiçbir şey yazmaz; eşleşmeyen ambarları gösterir.
- Zamanlama 1 dakika ile 7 gün arasıdır. Her çalışma değişiklik listesiyle saklanır; fiyatı
  değişen etiketler (*Değişen etiketleri gönder* açıksa) otomatik kuyruğa alınır.
- *push* türü bağlantı oluşturulursa API anahtarıyla yapılan her `PUT /api/products/bulk`
  çağrısı o bağlantının çalışma geçmişine yazılır.

## 10. Yakında

- Webhook: etiket güncellendi / hata verdi olaylarının ERP'ye bildirilmesi
- Sürümlü API (`/api/v1`) ve OpenAPI belgesi
- Mutabakat raporu (ERP ↔ panel fiyat farkları)
