-- Faz C: etiket (ESL) ve gateway yonetimi.
--   - Etiket telemetrisi (RSSI, pil, sicaklik, firmware, son haberlesme), durumlar
--   - Coklu urun (slot) ve cok sayfali etiket, esleme gecmisi
--   - Cihaz komutlari (LED, sayfa, yenile, uyut/uyandir, aralik, temizle, fabrika ayari)
--   - Buton olaylari, garanti / RMA, koli barkodu ile toplu kayit
--   - Gateway ag ayarlari, kanal, kapasite, CPU/bellek/sicaklik, log, degisim sihirbazi
--   - Dolasim (roaming) icin etiketin gordugu gateway'ler, yuk dengeleme
--   - Firmware (OTA): surum, imza, asamali dagitim, geri alma
--   - Kroki (kat plani) ve konumlar

-- ---- Ekran / etiket model katalogu ----
ALTER TABLE screen_models
  ADD COLUMN battery_type   TEXT,                     -- CR2450 x2 vb.
  ADD COLUMN battery_mv_full INTEGER,                 -- dolu pil gerilimi (mV)
  ADD COLUMN battery_mv_empty INTEGER,                -- bos pil gerilimi (mV)
  ADD COLUMN temp_min       INTEGER,                  -- calisma sicakligi (C)
  ADD COLUMN temp_max       INTEGER,
  ADD COLUMN has_led        BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN has_nfc        BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN has_buttons    BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN pages          INTEGER NOT NULL DEFAULT 1 CHECK (pages BETWEEN 1 AND 8),
  ADD COLUMN slots          INTEGER NOT NULL DEFAULT 1 CHECK (slots BETWEEN 1 AND 12),  -- etiket basina urun
  ADD COLUMN partial_refresh BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN notes          TEXT;
UPDATE screen_models SET battery_type = 'CR2450', battery_mv_full = 3000, battery_mv_empty = 2300, temp_min = 0, temp_max = 40;
UPDATE screen_models SET slots = 4 WHERE width_px * height_px >= 300000;

-- ---- Etiket alanlari ----
-- Not: nRF24L01+ gercek RSSI olcmez (sadece 1 bit RPD). Sinyal, gateway'in
-- her pakette okudugu otomatik yeniden deneme sayisindan (ARC 0-15)
-- turetilen baglanti kalitesi (link_quality %0-100) olarak tutulur; rssi
-- kolonu RSSI olcebilen tedarikci gateway'leri icindir.
ALTER TABLE devices
  ADD COLUMN link_quality    INTEGER CHECK (link_quality IS NULL OR link_quality BETWEEN 0 AND 100),
  ADD COLUMN rssi            INTEGER,
  ADD COLUMN battery_pct     INTEGER,
  ADD COLUMN battery_mv      INTEGER,
  ADD COLUMN temperature     NUMERIC(5, 1),
  ADD COLUMN fw_version      TEXT,
  ADD COLUMN hw_rev          TEXT,
  ADD COLUMN last_seen_at    TIMESTAMPTZ,
  ADD COLUMN current_page    INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN wake_interval_s INTEGER,                 -- haberlesme araligi
  ADD COLUMN sleeping        BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN warranty_start  DATE,
  ADD COLUMN warranty_end    DATE,
  ADD COLUMN rma_status      TEXT NOT NULL DEFAULT 'none' CHECK (rma_status IN ('none', 'open', 'in_repair', 'replaced', 'closed')),
  ADD COLUMN lost            BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN pos             JSONB,                    -- krokide konum {x, y} (0-1)
  ADD COLUMN page_hashes     JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN auto_roam       BOOLEAN NOT NULL DEFAULT TRUE;
CREATE INDEX devices_seen_idx ON devices (last_seen_at);

-- Coklu urun: slot 1 devices.product_id (geriye donuk), 2.. burada.
-- page: cok sayfali etikette urunun gosterildigi sayfa (sayfa 1 fiyat, 2 icerik).
CREATE TABLE device_products (
  device_id   TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  slot        INTEGER NOT NULL CHECK (slot BETWEEN 2 AND 12),
  product_id  BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  PRIMARY KEY (device_id, slot)
);
-- Sayfa basina sablon (butonlu etiket: sayfa 1 fiyat, sayfa 2 icerik/alerjen)
CREATE TABLE device_pages (
  device_id   TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  page        INTEGER NOT NULL CHECK (page BETWEEN 1 AND 8),
  template_id BIGINT REFERENCES designs(id) ON DELETE SET NULL,
  PRIMARY KEY (device_id, page)
);

-- Esleme gecmisi: hangi tarihte hangi urune bagliydi.
CREATE TABLE device_assignments (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  device_id     TEXT NOT NULL,
  slot          INTEGER NOT NULL DEFAULT 1,
  product_id    BIGINT REFERENCES products(id) ON DELETE SET NULL,
  product_name  TEXT,
  assigned_by   TEXT,
  assigned_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  unassigned_at TIMESTAMPTZ,
  unassigned_by TEXT
);
CREATE INDEX device_assignments_dev_idx ON device_assignments (device_id, assigned_at DESC);
INSERT INTO device_assignments (device_id, slot, product_id, product_name, assigned_by)
SELECT d.id, 1, d.product_id, p.name, 'aktarim' FROM devices d JOIN products p ON p.id = d.product_id;

-- ---- Cihaz komutlari ----
CREATE TABLE device_commands (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  device_id    TEXT NOT NULL,
  gateway_id   TEXT REFERENCES gateways(id) ON DELETE SET NULL,
  dealer_id    BIGINT,
  tenant_id    BIGINT,
  branch_id    BIGINT,
  type         TEXT NOT NULL CHECK (type IN ('led', 'page', 'refresh', 'sleep', 'wake', 'interval', 'clear', 'factory_reset', 'find', 'remove', 'ping')),
  payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'acked', 'failed', 'expired', 'cancelled')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  message      TEXT,
  requested_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  username     TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at      TIMESTAMPTZ,
  ack_at       TIMESTAMPTZ,
  expires_at   TIMESTAMPTZ NOT NULL DEFAULT now() + interval '1 hour'
);
CREATE INDEX device_commands_queue_idx ON device_commands (gateway_id, id) WHERE status = 'queued';
CREATE INDEX device_commands_dev_idx ON device_commands (device_id, id DESC);

-- ---- Etiket olaylari: buton, telemetri, gordugu gateway'ler ----
CREATE TABLE device_events (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  device_id   TEXT NOT NULL,
  gateway_id  TEXT,
  type        TEXT NOT NULL,                          -- button, telemetry, offline, online, battery_low
  payload     JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX device_events_dev_idx ON device_events (device_id, id DESC);
CREATE INDEX device_events_type_idx ON device_events (type, id DESC);

-- Roaming / yuk dengeleme: etiketi hangi gateway hangi sinyalle goruyor.
CREATE TABLE device_sightings (
  device_id   TEXT NOT NULL,
  gateway_id  TEXT NOT NULL REFERENCES gateways(id) ON DELETE CASCADE,
  quality     INTEGER,                                -- baglanti kalitesi %0-100
  seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, gateway_id)
);

-- ---- RMA (ariza iade) ----
CREATE TABLE rma_records (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  device_id          TEXT NOT NULL,
  dealer_id          BIGINT,
  tenant_id          BIGINT,
  status             TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_repair', 'replaced', 'closed', 'rejected')),
  reason             TEXT NOT NULL,
  photo              TEXT,                            -- ariza fotografi (mobil)
  replacement_serial TEXT,
  notes              TEXT,
  opened_by          TEXT,
  opened_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at          TIMESTAMPTZ
);
CREATE INDEX rma_records_dev_idx ON rma_records (device_id, id DESC);

-- ---- Seri no havuzu: koli, uretim, firmware ----
ALTER TABLE device_inventory
  ADD COLUMN box_code         TEXT,
  ADD COLUMN production_date  DATE,
  ADD COLUMN fw_version       TEXT,
  ADD COLUMN hw_rev           TEXT,
  ADD COLUMN warranty_months  INTEGER NOT NULL DEFAULT 24;
CREATE INDEX device_inventory_box_idx ON device_inventory (box_code);

-- ---- Gateway ----
ALTER TABLE gateways
  ADD COLUMN channel          INTEGER NOT NULL DEFAULT 40 CHECK (channel BETWEEN 0 AND 125),
  ADD COLUMN net_config       JSONB NOT NULL DEFAULT '{"mode":"dhcp"}'::jsonb,  -- {mode: dhcp|static, ip, mask, gateway, dns, proxy, vlan}
  ADD COLUMN capacity         INTEGER NOT NULL DEFAULT 3000,
  ADD COLUMN cpu_pct          INTEGER,
  ADD COLUMN mem_pct          INTEGER,
  ADD COLUMN temperature      NUMERIC(5, 1),
  ADD COLUMN serial_no        TEXT,
  ADD COLUMN pos              JSONB,
  ADD COLUMN replaced_by      TEXT,
  ADD COLUMN pending_config   BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE gateway_logs (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  gateway_id  TEXT NOT NULL REFERENCES gateways(id) ON DELETE CASCADE,
  level       TEXT NOT NULL DEFAULT 'info',
  line        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX gateway_logs_gw_idx ON gateway_logs (gateway_id, id DESC);

-- Teshis testleri (ping, nRF, etiket erisimi)
CREATE TABLE gateway_diagnostics (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  gateway_id  TEXT NOT NULL REFERENCES gateways(id) ON DELETE CASCADE,
  result      JSONB NOT NULL,
  username    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---- Firmware (OTA) ----
CREATE TABLE firmware_releases (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  target      TEXT NOT NULL CHECK (target IN ('gateway', 'esl')),
  model_codes TEXT[],                                 -- uyumlu modeller (ESL); bos = hepsi
  version     TEXT NOT NULL,
  notes       TEXT,
  file        BYTEA NOT NULL,
  size        INTEGER NOT NULL,
  sha256      TEXT NOT NULL,
  signature   TEXT NOT NULL,                          -- ECDSA P-256 imzasi (base64), sha256 ozeti uzerine
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'withdrawn')),
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (target, version)
);

CREATE TABLE firmware_rollouts (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  release_id  BIGINT NOT NULL REFERENCES firmware_releases(id) ON DELETE CASCADE,
  scope       JSONB NOT NULL DEFAULT '{}'::jsonb,     -- {dealerId, tenantId, branchId, gatewayIds}
  stage_pct   INTEGER NOT NULL DEFAULT 5 CHECK (stage_pct BETWEEN 1 AND 100),
  status      TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'paused', 'completed', 'rolled_back', 'cancelled')),
  rollback_release_id BIGINT REFERENCES firmware_releases(id) ON DELETE SET NULL,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE firmware_rollout_targets (
  rollout_id  BIGINT NOT NULL REFERENCES firmware_rollouts(id) ON DELETE CASCADE,
  target_id   TEXT NOT NULL,                          -- gateway id veya etiket seri no
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'downloading', 'success', 'failed', 'skipped')),
  from_version TEXT,
  message     TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (rollout_id, target_id)
);

-- ---- Kroki (kat plani) ----
ALTER TABLE branches
  ADD COLUMN floorplan       TEXT,                    -- kat plani gorseli (data URL)
  ADD COLUMN floorplan_meta  JSONB;                   -- {widthM, heightM}

-- ---- Guncelleme isinde sayfa ----
ALTER TABLE update_jobs ADD COLUMN page INTEGER NOT NULL DEFAULT 1;
