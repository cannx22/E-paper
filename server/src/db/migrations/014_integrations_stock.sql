-- ERP entegrasyonu ve stok takibi.
--
-- Bir firma bir veya birden fazla ERP baglayicisi tanimlar (demo, Logo, Mikro,
-- Netsis, genel REST, push/API). Baglayici zamanlanmis ya da elle calisir; her
-- calisma (integration_runs) ne geldigini, neyin degistigini ve hatalari saklar.
-- Sube stoklari product_prices (scope = 'branch') satirindaki stock_qty'de,
-- urunun toplam stogu products.stock_qty'de tutulur. Her stok degisimi
-- stock_history'ye yazilir (stok trend grafikleri ve hareket listesi).

CREATE TABLE integrations (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dealer_id         BIGINT NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  tenant_id         BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  type              TEXT NOT NULL CHECK (type IN ('demo', 'logo', 'mikro', 'netsis', 'rest', 'push')),
  config            JSONB NOT NULL DEFAULT '{}'::jsonb,   -- {url, headers, itemsPath, mapping, ...} (sifreler sifreli)
  schedule_minutes  INTEGER CHECK (schedule_minutes IS NULL OR schedule_minutes BETWEEN 1 AND 10080),
  sync_products     BOOLEAN NOT NULL DEFAULT TRUE,        -- urun bilgisi (ad, barkod, kategori...)
  sync_prices       BOOLEAN NOT NULL DEFAULT TRUE,
  sync_stock        BOOLEAN NOT NULL DEFAULT TRUE,
  create_products   BOOLEAN NOT NULL DEFAULT TRUE,        -- ERP'de olup panelde olmayan urunu ekle
  auto_send         BOOLEAN NOT NULL DEFAULT TRUE,        -- degisen etiketleri hemen gonder
  active            BOOLEAN NOT NULL DEFAULT TRUE,
  running           BOOLEAN NOT NULL DEFAULT FALSE,
  next_run_at       TIMESTAMPTZ,
  last_run_at       TIMESTAMPTZ,
  last_status       TEXT,
  last_message      TEXT,
  created_by        BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX integrations_tenant_idx ON integrations (tenant_id);
CREATE INDEX integrations_due_idx ON integrations (next_run_at) WHERE active AND schedule_minutes IS NOT NULL;

CREATE TABLE integration_runs (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  integration_id  BIGINT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  tenant_id       BIGINT NOT NULL,
  trigger         TEXT NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual', 'schedule', 'api')),
  status          TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'partial', 'failed')),
  stats           JSONB NOT NULL DEFAULT '{}'::jsonb,   -- {fetched, created, updated, unchanged, pricesChanged, stockChanged, errors, devices}
  changes         JSONB NOT NULL DEFAULT '[]'::jsonb,   -- ilk 500 degisiklik [{code, name, field, branch, old, new}]
  errors          JSONB NOT NULL DEFAULT '[]'::jsonb,
  message         TEXT,
  batch_id        BIGINT REFERENCES update_batches(id) ON DELETE SET NULL,
  username        TEXT,
  started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at     TIMESTAMPTZ
);
CREATE INDEX integration_runs_int_idx ON integration_runs (integration_id, id DESC);
CREATE INDEX integration_runs_tenant_idx ON integration_runs (tenant_id, id DESC);

CREATE TABLE stock_history (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   BIGINT NOT NULL,
  product_id  BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  branch_id   BIGINT REFERENCES branches(id) ON DELETE CASCADE,   -- NULL = urun toplami (subesiz firma)
  qty         NUMERIC(14, 3),
  delta       NUMERIC(14, 3),
  source      TEXT NOT NULL DEFAULT 'panel',
  run_id      BIGINT REFERENCES integration_runs(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX stock_history_tenant_idx ON stock_history (tenant_id, created_at DESC);
CREATE INDEX stock_history_product_idx ON stock_history (product_id, created_at DESC);

-- Sube bazli minimum stok (bos = urunun min_stock degeri)
ALTER TABLE product_prices ADD COLUMN min_stock NUMERIC(14, 3);

-- Fiyat gecmisi kaynagina 'integration'
ALTER TABLE price_history DROP CONSTRAINT IF EXISTS price_history_source_check;
ALTER TABLE price_history ADD CONSTRAINT price_history_source_check
  CHECK (source IN ('panel', 'excel', 'api', 'erp', 'campaign', 'schedule', 'bulk', 'dynamic', 'approval', 'fx', 'integration'));

-- Sadelesmis hiyerarsi: bayi katmani varsayilan olarak arayuzde gizli
-- (Merkez > Firma > Sube). "Bayi modu" Sistem Ayarlari'ndan acilir. Birden
-- fazla bayisi olan kurulumlarda bayi modu acik kalir.
INSERT INTO settings (key, value)
SELECT 'dealer_mode', to_jsonb((SELECT count(*) FROM dealers) > 1)
ON CONFLICT (key) DO NOTHING;

-- Denetim kaydi degistirilemez; tek istisna kullanici silinince user_id'nin
-- NULL yapilmasi (yabanci anahtar ON DELETE SET NULL). Kaydin geri kalani aynen kalir.
CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
BEGIN
  IF OLD.user_id IS NOT NULL AND NEW.user_id IS NULL AND (to_jsonb(NEW) - 'user_id') = (to_jsonb(OLD) - 'user_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_log kayitlari degistirilemez';
END;
$$ LANGUAGE plpgsql;
