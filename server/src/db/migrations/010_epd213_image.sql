-- 2.13" siyah-beyaz (GDEY0213B74, SSD1680) resim modu.
--
-- Panel 122x250 dikey tarar (RAM satiri 16 byte: 122 gorunur bit + 6 dolgu),
-- tasarim tuvali 250x122 yatay. 270 derece ile sunucunun urettigi veri
-- alicinin RAM'ine birebir yazilir ve etikette duz okunur (donanimda
-- dogrulandi: 90 derece bas asagi cikiyordu). Tasarim her zaman yatay kalir.
-- Bu ekrana tasarim (resim) ancak Urunler -> Ekran Sablonlari'nda bir tasarim
-- secilince gider; secilmezse klasik alan modu devam eder (eski alici
-- yazilimlari resim modunu desteklemez).
UPDATE screen_models SET rotation = 270 WHERE code = 'EPD213-BW' AND rotation = 0;
