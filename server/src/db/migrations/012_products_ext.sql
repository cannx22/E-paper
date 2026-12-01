-- Faz B: urun modeli genisletme, ozel alanlar, coklu barkod, kategori agaci,
-- uc seviyeli fiyat (firma / bolge / sube) ve fiyat listeleri, fiyat gecmisi,
-- fiyat onay akisi, kaydedilmis liste gorunumleri.

-- ---- Kategori agaci (3-4 seviye) ----
CREATE TABLE categories (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  parent_id   BIGINT REFERENCES categories(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  code        TEXT,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX categories_tenant_idx ON categories (tenant_id, parent_id);

-- ---- Urun alanlari ----
ALTER TABLE products
  ADD COLUMN source_system   TEXT,                        -- 'logo', 'mikro', 'csv', 'api'...
  ADD COLUMN external_id     TEXT,                        -- kaynak sistemdeki kimlik (ERP kimligi)
  ADD COLUMN short_name      TEXT,                        -- kucuk etiket icin kisa ad
  ADD COLUMN names           JSONB NOT NULL DEFAULT '{}'::jsonb, -- { en, ar, ru, de } cok dilli ad
  ADD COLUMN brand           TEXT,
  ADD COLUMN manufacturer    TEXT,
  ADD COLUMN supplier        TEXT,
  ADD COLUMN category_id     BIGINT REFERENCES categories(id) ON DELETE SET NULL,
  ADD COLUMN department      TEXT,                        -- reyon / bolum (manav, sarkuteri...)
  ADD COLUMN plu             TEXT,                        -- PLU / terazi kodu
  ADD COLUMN member_price    NUMERIC(12, 2),              -- uye / kart fiyati
  ADD COLUMN campaign_price  NUMERIC(12, 2),              -- kampanya fiyati (kampanya modulu de yazar)
  ADD COLUMN multi_buy       TEXT,                        -- "3 al 2 ode"
  ADD COLUMN currency        TEXT NOT NULL DEFAULT 'TRY',
  ADD COLUMN fx_price        NUMERIC(14, 4),              -- doviz bazli fiyat (TL karsiligi kurdan hesaplanir)
  ADD COLUMN cost            NUMERIC(12, 2),              -- maliyet (maliyetin altinda fiyat uyarisi)
  ADD COLUMN vat_rate        NUMERIC(5, 2),
  ADD COLUMN vat_included    BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN unit_qty        NUMERIC(12, 4),              -- ambalaj miktari (ornek 0.5)
  ADD COLUMN unit_base       TEXT,                        -- birim fiyat tabani: kg, lt, m, adet
  ADD COLUMN origin          TEXT,                        -- mensei / uretim yeri
  ADD COLUMN production_date DATE,
  ADD COLUMN expiry_date     DATE,                        -- son kullanma tarihi
  ADD COLUMN lot_no          TEXT,
  ADD COLUMN hks_tag         TEXT,                        -- HKS kunye no
  ADD COLUMN producer_reg    TEXT,                        -- uretici sicil
  ADD COLUMN hal_info        TEXT,
  ADD COLUMN stock_qty       NUMERIC(14, 3),
  ADD COLUMN min_stock       NUMERIC(14, 3),
  ADD COLUMN image           TEXT,                        -- urun fotografi (kucultulmus data URL)
  ADD COLUMN qr_content      TEXT,                        -- QR icerigi (urun sayfasi, tarif, menu linki)
  ADD COLUMN allergens       TEXT,
  ADD COLUMN nutrition       TEXT,                        -- kalori / besin degerleri
  ADD COLUMN installment     TEXT,                        -- taksit bilgisi
  ADD COLUMN warranty        TEXT,
  ADD COLUMN specs           TEXT,                        -- teknik ozellikler
  ADD COLUMN status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'sale_closed', 'removed')),
  ADD COLUMN custom_fields   JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN source_updated_at TIMESTAMPTZ,
  ADD COLUMN price_changed_at  TIMESTAMPTZ;
CREATE UNIQUE INDEX products_external_uq ON products (tenant_id, source_system, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX products_category_idx ON products (category_id);
CREATE INDEX products_expiry_idx ON products (tenant_id, expiry_date) WHERE expiry_date IS NOT NULL;

-- ---- Ozel alan tanimlari (firma) ----
CREATE TABLE product_field_defs (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key         TEXT NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label       TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('text', 'number', 'date', 'list', 'bool', 'image')),
  options     JSONB,                                      -- liste tipi secenekleri
  per_branch  BOOLEAN NOT NULL DEFAULT FALSE,             -- subeye gore degisebilir
  sort        INTEGER NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, key)
);

-- ---- Coklu barkod ----
CREATE TABLE product_barcodes (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id  BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  tenant_id   BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code        TEXT NOT NULL,
  type        TEXT NOT NULL DEFAULT 'EAN13' CHECK (type IN ('EAN13', 'EAN8', 'UPC', 'CODE128', 'ITF', 'INTERNAL')),
  UNIQUE (tenant_id, code)
);
CREATE INDEX product_barcodes_product_idx ON product_barcodes (product_id);
INSERT INTO product_barcodes (product_id, tenant_id, code, type)
SELECT p.id, p.tenant_id, p.barcode,
       CASE WHEN p.barcode ~ '^\d{13}$' THEN 'EAN13' WHEN p.barcode ~ '^\d{8}$' THEN 'EAN8' WHEN p.barcode ~ '^\d{12}$' THEN 'UPC' ELSE 'CODE128' END
  FROM products p WHERE p.barcode IS NOT NULL AND p.barcode <> ''
ON CONFLICT (tenant_id, code) DO NOTHING;

-- ---- Fiyat listeleri ve seviyeli fiyatlar ----
-- Liste: perakende (varsayilan), toptan, uye, sube bazli liste. Subenin
-- price_list_code'u hangi listeyi gosterecegini belirler.
CREATE TABLE price_lists (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code        TEXT NOT NULL,
  name        TEXT NOT NULL,
  type        TEXT NOT NULL DEFAULT 'retail' CHECK (type IN ('retail', 'wholesale', 'member', 'branch', 'other')),
  UNIQUE (tenant_id, code)
);

-- Seviye fiyati: firma (liste), bolge, sube. Alt seviye ustu ezer.
-- list_code NULL = varsayilan perakende listesi.
CREATE TABLE product_prices (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id  BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  tenant_id   BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  scope       TEXT NOT NULL CHECK (scope IN ('tenant', 'region', 'branch')),
  scope_id    BIGINT NOT NULL,                             -- tenant / region / branch id
  list_code   TEXT,
  price       NUMERIC(12, 2),
  old_price   NUMERIC(12, 2),
  valid_from  TIMESTAMPTZ,
  valid_to    TIMESTAMPTZ,
  source      TEXT NOT NULL DEFAULT 'panel',
  stock_qty   NUMERIC(14, 3),                              -- subeye gore stok
  updated_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX product_prices_uq ON product_prices (product_id, scope, scope_id, COALESCE(list_code, ''));
CREATE INDEX product_prices_scope_idx ON product_prices (scope, scope_id);

-- ---- Fiyat gecmisi (6502, Haksiz Fiyat Artisi, "son 30 gunun en dusuk fiyati") ----
CREATE TABLE price_history (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id    BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  tenant_id     BIGINT NOT NULL,
  scope         TEXT NOT NULL DEFAULT 'tenant',
  scope_id      BIGINT,
  list_code     TEXT,
  old_price     NUMERIC(12, 2),
  new_price     NUMERIC(12, 2),
  old_old_price NUMERIC(12, 2),
  new_old_price NUMERIC(12, 2),
  source        TEXT NOT NULL DEFAULT 'panel' CHECK (source IN ('panel', 'excel', 'api', 'erp', 'campaign', 'schedule', 'bulk', 'dynamic', 'approval', 'fx')),
  note          TEXT,
  changed_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  username      TEXT,
  changed_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX price_history_product_idx ON price_history (product_id, changed_at DESC);
CREATE INDEX price_history_tenant_idx ON price_history (tenant_id, changed_at DESC);
-- Mevcut fiyatlar baslangic kaydi olarak yazilir (en dusuk fiyat hesabi icin).
INSERT INTO price_history (product_id, tenant_id, old_price, new_price, new_old_price, source, note, changed_at)
SELECT id, tenant_id, NULL, price, old_price, 'panel', 'Başlangıç kaydı', updated_at FROM products WHERE price IS NOT NULL;

-- ---- Fiyat onay akisi ----
CREATE TABLE price_change_requests (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id   BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  tenant_id    BIGINT NOT NULL,
  scope        TEXT NOT NULL DEFAULT 'tenant',
  scope_id     BIGINT,
  list_code    TEXT,
  old_price    NUMERIC(12, 2),
  new_price    NUMERIC(12, 2),
  new_old_price NUMERIC(12, 2),
  change_pct   NUMERIC(8, 2),
  note         TEXT,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  requested_name TEXT,
  decided_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  decided_name TEXT,
  decided_at   TIMESTAMPTZ,
  decision_note TEXT,
  source       TEXT NOT NULL DEFAULT 'panel',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX pcr_tenant_idx ON price_change_requests (tenant_id, status, id DESC);

-- ---- Kaydedilmis liste gorunumleri (sutun secimi + filtre) ----
CREATE TABLE user_views (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page        TEXT NOT NULL,
  name        TEXT NOT NULL,
  config      JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, page, name)
);

-- Doviz kurlari (TCMB veya elle)
CREATE TABLE fx_rates (
  currency    TEXT PRIMARY KEY,
  rate        NUMERIC(14, 6) NOT NULL,                   -- 1 birim = rate TL
  source      TEXT NOT NULL DEFAULT 'manual',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Toplu is kaynagi: yeni kaynaklar
ALTER TABLE update_batches DROP CONSTRAINT IF EXISTS update_batches_source_check;
ALTER TABLE update_batches ADD CONSTRAINT update_batches_source_check
  CHECK (source IN ('manual', 'bulk', 'excel', 'api', 'schedule', 'product', 'campaign', 'integration', 'dynamic', 'fx', 'command'));
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_source_check;
ALTER TABLE products ADD CONSTRAINT products_source_check CHECK (source IN ('panel', 'excel', 'api', 'erp', 'integration'));
