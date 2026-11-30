-- 10.2" 4 renkli panel (GDEM102F91, SSD2677, 960x640, siyah-beyaz-sari-kirmizi).
--
-- Veri bicimi 5.83" BWRY ile ayni (2 bit/piksel, 00 siyah, 01 beyaz, 10 sari,
-- 11 kirmizi), bu yuzden resim modu kodunda degisiklik gerekmez. Panel yatay
-- (960x640) tarar; dikey kullanimda tuval 640x960 ve 90 derece dondurulur.
-- Etikette goruntu ters cikarsa dikey modelin yonu 270 yapilir.
--
-- Not: 960x640 BWRY ham veri 153.600 byte. Sikistirilmis veri MAX_BLOB_LEN
-- (96 KB, src/epd-image.js) ve gateway'deki IMG_MAX_BLOB sinirini asarsa
-- gonderim reddedilir; sade (genis duz renkli) tasarimlar rahat sigar.
INSERT INTO screen_models (code, name, diagonal_in, width_px, height_px, colors, rotation) VALUES
  ('EPD102-BWRY-H', '10.2" 4 Renk Yatay (GDEM102F91)', 10.20, 960, 640, 'bwry', 0),
  ('EPD102-BWRY-V', '10.2" 4 Renk Dikey (GDEM102F91)', 10.20, 640, 960, 'bwry', 90)
ON CONFLICT (code) DO NOTHING;
