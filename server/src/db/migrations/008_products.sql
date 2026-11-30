-- Faz 4: urunler, etiket <-> urun eslestirme, ekran basina varsayilan sablon.
--
-- Fiyatin tek kaynagi urundur. Etiket (cihaz) bir urune baglanir; urun
-- degisince "gonderim motoru" (src/labelsync.js) bagli etiketleri bulur, her
-- birini kendi ekranina uygun sablonla cizer, etiketteki goruntuyle aynıysa
-- atlar, degilse toplu is olarak kuyruga ekler. Panel, Excel ve (ileride)
-- dis API / ERP baglayicilari ayni yolu kullanir.

CREATE TABLE products (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dealer_id     BIGINT NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,            -- stok kodu: ERP ile eslesme anahtari (bayi icinde benzersiz)
  barcode       TEXT,
  name          TEXT NOT NULL,
  subtitle      TEXT,
  category      TEXT,
  unit          TEXT,
  price         NUMERIC(12, 2),
  old_price     NUMERIC(12, 2),           -- fiyattan buyukse etikette indirim olarak gosterilir
  campaign_text TEXT,
  extra         JSONB NOT NULL DEFAULT '{}'::jsonb,   -- ek alanlar (ornek: icerik)
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  source        TEXT NOT NULL DEFAULT 'panel' CHECK (source IN ('panel', 'excel', 'api', 'erp')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by    BIGINT REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX products_code_uq ON products (dealer_id, lower(code));
CREATE INDEX products_barcode_idx ON products (dealer_id, barcode);
CREATE INDEX products_name_idx ON products (dealer_id, lower(name));

-- Etiket -> urun ve (istege bagli) etikete ozel sablon.
-- needs_sync: urun / eslestirme / sablon degisti, etiket henuz guncellenmedi.
-- last_image_hash: etikete en son basariyla giden goruntunun ozeti (ayni
-- goruntu tekrar gonderilmez).
ALTER TABLE devices
  ADD COLUMN product_id      BIGINT REFERENCES products(id) ON DELETE SET NULL,
  ADD COLUMN template_id     BIGINT REFERENCES designs(id) ON DELETE SET NULL,
  ADD COLUMN needs_sync      BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN last_image_hash TEXT;
CREATE INDEX devices_product_idx ON devices (product_id);

-- Ekran modeli basina varsayilan sablon. dealer_id NULL = merkezin tum bayiler
-- icin varsayilani; bayi kendi varsayilanini secerse o gecerlidir. Sablon baska
-- bir ekran boyutu icin yapilmis olabilir: gonderirken otomatik olceklenir.
CREATE TABLE screen_model_templates (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dealer_id   BIGINT REFERENCES dealers(id) ON DELETE CASCADE,
  model_id    BIGINT NOT NULL REFERENCES screen_models(id) ON DELETE CASCADE,
  design_id   BIGINT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX smt_dealer_model_uq ON screen_model_templates (dealer_id, model_id) WHERE dealer_id IS NOT NULL;
CREATE UNIQUE INDEX smt_global_model_uq ON screen_model_templates (model_id) WHERE dealer_id IS NULL;

-- Toplu is kaynagi: urun guncellemesinden olusan isler.
ALTER TABLE update_batches DROP CONSTRAINT IF EXISTS update_batches_source_check;
ALTER TABLE update_batches ADD CONSTRAINT update_batches_source_check
  CHECK (source IN ('manual', 'bulk', 'excel', 'api', 'schedule', 'product'));
