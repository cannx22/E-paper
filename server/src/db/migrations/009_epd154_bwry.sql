-- 1.54" 4 renkli panel (GDEM0154F61H, SSD2681, 200x200, siyah-beyaz-sari-kirmizi).
--
-- Veri bicimi diger BWRY panellerle ayni (2 bit/piksel, 00 siyah, 01 beyaz,
-- 10 sari, 11 kirmizi); panel kare oldugu icin yon 0 derece. 200x200 ham veri
-- 10.000 byte, sikistirilmis veri birkac KB: aktarim ~1-2 sn.
INSERT INTO screen_models (code, name, diagonal_in, width_px, height_px, colors, rotation) VALUES
  ('EPD154-BWRY', '1.54" 4 Renk (GDEM0154F61H)', 1.54, 200, 200, 'bwry', 0)
ON CONFLICT (code) DO NOTHING;
