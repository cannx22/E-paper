# Etiket komutları, telemetri ve OTA (gateway firmware 2.5)

Bu belge STM32 alıcı (etiket) yazılımını geliştiren ekip içindir. Gateway (ESP32)
tarafı bu repoda hazırdır: [`src/esl_cmd.cpp`](../src/esl_cmd.cpp), [`src/ota.cpp`](../src/ota.cpp).
Resim modu (A1–A4 paketleri) değişmedi: [resim-modu.md](resim-modu.md).

Ortak radyo ayarları: 250 kbps, CRC 16 bit, 3 bayt adres, Enhanced ShockBurst (otomatik
ACK), dinamik paket boyu, ACK payload açık. Kanal varsayılanı **40**'tır. Panelden kanal
değiştirilebilir; alıcı kanal taramıyorsa gateway kanalı 40'ta kalmalıdır (bkz. "Kanal").

## 1. Komut paketi (0xA5)

Gateway → etiket:

| Bayt | Anlam |
|---|---|
| 0 | `0xA5` |
| 1 | komut kodu |
| 2.. | veri (komuta göre, en fazla 30 bayt) |

| Kod | Komut | Veri |
|---|---|---|
| `0x00` | Durum oku (cevap almak için, aşağıya bakın) | – |
| `0x01` | LED | `[renk][desen][süre sn lo][süre sn hi]` renk: 0 kapalı, 1 kırmızı, 2 yeşil, 3 mavi, 4 sarı, 5 beyaz, 6 turkuaz, 7 mor; desen: 0 sabit, 1 yanıp sönen, 2 hızlı, 3 nabız |
| `0x02` | Sayfa değiştir | `[sayfa 1-8][geri dönüş sn, 3 bayt LE]` (0 = kalıcı) |
| `0x03` | Ekranı yenile | – (son görüntüyü yeniden çiz) |
| `0x04` | Uyut | – |
| `0x05` | Uyandır | – |
| `0x06` | Haberleşme aralığı | `[saniye, 3 bayt LE]` |
| `0x07` | Ekranı temizle | – (beyaz) |
| `0x08` | Fabrika ayarı | – |
| `0x09` | Etiketi bul | `[süre sn lo][hi]` (LED yanıp söner) |
| `0x0A` | Sistemden çıkar | – (ekranı temizle, uykuya geç) |
| `0x0B` | Ping (durum sorgula) | – |

### Cevap (ACK payload)

nRF24'te ACK payload, paket gelmeden **önce** yüklenmiş olmalıdır. Bu yüzden:

1. Etiket komutu alır, uygular ve bir sonraki ACK payload'u hazırlar:

   | Bayt | Anlam |
   |---|---|
   | 0 | `0xA5` |
   | 1 | alınan komut kodu |
   | 2 | durum: 0 tamam, 1 desteklenmiyor, 2 geçersiz parametre, 3 meşgul |
   | 3–4 | pil gerilimi, mV (LE) |
   | 5 | sıcaklık, °C (int8) |
   | 6–7 | yazılım sürümü: major, minor |
   | 8 | ekrandaki sayfa |

2. Gateway ~15 ms sonra `[0xA5][0x00]` (durum oku) gönderir ve bu ACK payload'u okur
   (en fazla 4 deneme).

Sadece 3 bayt (`A5 kod durum`) dönmek de geçerlidir; o zaman pil/sıcaklık/sürüm
gösterilmez. Etiket hiç ACK payload dönmezse gateway komutu "iletildi" sayar
(eski alıcı yazılımı).

### Pil yüzdesi

Sunucu yüzdeyi ekran modelindeki dolu/boş gerilim değerlerinden hesaplar
(varsayılan CR2450: 3000 mV = %100, 2300 mV = %0). Etiketin yüzde hesaplamasına gerek yok.

## 2. Bağlantı kalitesi

nRF24L01+ gerçek RSSI ölçmez. Gateway her paketten sonra `OBSERVE_TX.ARC_CNT`
(otomatik yeniden deneme sayısı, 0–10) okur:

`kalite = 100 − ortalama ARC × 10 − (başarısız paket oranı × 100)`

Değer her gönderim, komut ve ping sonrası sunucuya `device_telemetry` ile gider; panelde
"Bağlantı kalitesi %" olarak görünür, dolaşım (roaming) ve kapsama için kullanılır.
Etiket tarafında bir şey yapılması gerekmez.

## 3. Butonlu etiket (sayfa)

Butonlu etiket sayfayı kendisi değiştirebilir. Gateway'e bildirmek için bir sonraki
haberleşmede ACK payload ile `[0xA5][0x0C][buton no][olay]` dönebilir (olay: 1 basma,
2 uzun basma). Gateway bunu `button` olayı olarak sunucuya iletir. Bu kısım isteğe
bağlıdır; gateway şimdilik yalnızca sunucunun istediği sayfaları gönderir
(`send_image` mesajındaki `page` alanı, 1–8). Çok sayfalı etikette her sayfa ayrı bir
resim modu aktarımıdır; sayfa numarası resim başlığındaki `flags` baytında taşınır
(bkz. resim-modu.md, bayt 3: bit 0–2 = sayfa − 1; `0` = sayfa 1, eski davranış). Alıcı
her sayfanın görüntüsünü ayrı saklamalı ve ekranda yalnızca seçili sayfayı göstermelidir.

## 4. Etiket yazılım güncellemesi (OTA, 0xB1–0xB6)

Gateway dosyayı sunucudan akışla indirirken etikete parça parça aktarır. Etiket veriyi
**yedek flash bölgesine** yazmalı ve `COMMIT` gelmeden yeni yazılımı etkinleştirmemelidir.

| Paket | Biçim | Açıklama |
|---|---|---|
| START | `[B1][boyut u32 LE][major][minor][patch][SHA-256 ilk 8 bayt]` (16 bayt) | yedek bölgeyi sil, sayaçları sıfırla |
| DATA | `[B2][sıra lo][sıra hi][en fazla 29 bayt]` | sırayla yaz; aynı sıra tekrar gelirse yok say |
| END | `[B3][paket sayısı lo][hi][CRC32 LE]` | sayıyı ve CRC32'yi (resim modundakiyle aynı, IEEE) kontrol et |
| ABORT | `[B5]` | gateway imzayı doğrulayamadı veya indirme yarım kaldı: yedek bölgeyi at |
| COMMIT | `[B6][CRC32 LE]` | CRC tutuyorsa yeni yazılımı etkinleştir (önyükleyici bayrağı) ve yeniden başla |
| STATUS | `[B4]` → ACK payload `[B4][durum][CRC32 LE]` | durum: 0 tamam, 1 CRC, 2 sıra, 3 boyut, 4 biçim, 5 meşgul, 6 sürüyor |

Gateway imzayı (ECDSA P-256, SHA-256) doğrular; etiketin imza doğrulaması zorunlu
değildir ama CRC kontrolü zorunludur. Başarılı güncellemeden sonra etiket yeni sürümü
ping cevabının 6–7. baytlarında bildirmelidir.

## 5. Kanal

Gateway kanalı panelden değiştirilebilir (Gateway → Ağ ve Radyo, ya da Kanal Planı).
Etiket kanal taraması yapmıyorsa gateway ile aynı sabit kanalda kalmalıdır. Kanal
taraması eklenecekse önerilen yöntem: etiket 3 haberleşme döngüsü boyunca cevap
alamazsa 40, 76, 80, 25, 50, 83 kanallarını sırayla dener.

## 6. Adres

Gateway'deki `nrfAddressForSerial()` (src/main.cpp) seri numarasını alıcı adresine
çevirir; şu an geçici olarak sabit `ESA` döner. Seri no → BCD adres fonksiyonu
paylaşıldığında bu fonksiyona eklenecek. Adres bayt sırası ters çevrilerek yazılır
(açıklaması `src/nrf_gateway.cpp`).
