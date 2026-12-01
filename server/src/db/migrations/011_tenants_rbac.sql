-- Faz A: hiyerarsi (Platform > Bayi > Firma > Bolge > Sube > Reyon/Raf),
-- veritabaninda tutulan roller ve izin matrisi, sube bazli rol atamasi,
-- iki adimli dogrulama, davet / sifre sifirlama, API anahtarlari, bayinin
-- musteri olarak girisi (impersonation) ve e-posta kuyrugu.
--
-- Mevcut her bayi icin ayni adli bir firma (musteri) acilir ve bayinin tum
-- kayitlari o firmaya tasinir. Bayi yoneticileri bayi seviyesinde kalir
-- (tum firmalarini gorur); sube kullanicilari firmaya baglanir.

-- ---- Firma (musteri, kiraci) ----
CREATE TABLE tenants (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dealer_id     BIGINT NOT NULL REFERENCES dealers(id),
  name          TEXT NOT NULL,
  code          TEXT,
  legal_name    TEXT,
  tax_office    TEXT,
  tax_number    TEXT,
  contact_name  TEXT,
  phone         TEXT,
  email         TEXT,
  address       TEXT,
  city          TEXT,
  district      TEXT,
  postal_code   TEXT,
  logo          TEXT,                                   -- kucuk PNG/JPEG (data URL)
  currency      TEXT NOT NULL DEFAULT 'TRY',
  language      TEXT NOT NULL DEFAULT 'tr',
  timezone      TEXT NOT NULL DEFAULT 'Europe/Istanbul',
  vat_rates     JSONB NOT NULL DEFAULT '[1, 10, 20]'::jsonb,
  sector        TEXT NOT NULL DEFAULT 'market' CHECK (sector IN ('market', 'eczane', 'otel', 'restoran', 'depo', 'giyim', 'elektronik', 'diger')),
  require_2fa   BOOLEAN NOT NULL DEFAULT FALSE,         -- yonetici rollerinde 2FA zorunlu
  allow_impersonation BOOLEAN NOT NULL DEFAULT FALSE,   -- bayinin musteri olarak girisine onay
  impersonation_until TIMESTAMPTZ,                      -- onay suresi (bos = suresiz onay)
  settings      JSONB NOT NULL DEFAULT '{}'::jsonb,     -- firma geneli ayarlar
  max_branches  INTEGER CHECK (max_branches IS NULL OR max_branches >= 0),
  max_devices   INTEGER CHECK (max_devices IS NULL OR max_devices >= 0),
  max_gateways  INTEGER CHECK (max_gateways IS NULL OR max_gateways >= 0),
  notes         TEXT,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tenants_dealer_name_uq ON tenants (dealer_id, lower(name));
CREATE UNIQUE INDEX tenants_code_uq ON tenants (dealer_id, lower(code)) WHERE code IS NOT NULL;
CREATE INDEX tenants_dealer_idx ON tenants (dealer_id);

INSERT INTO tenants (dealer_id, name, legal_name, tax_office, tax_number, contact_name, phone, email, address, city, district, postal_code, active)
SELECT id, name, legal_name, tax_office, tax_number, contact_name, phone, email, address, city, district, postal_code, active FROM dealers;

-- ---- Bolge / sube grubu ----
CREATE TABLE regions (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  code        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX regions_tenant_name_uq ON regions (tenant_id, lower(name));

-- ---- Sube: firma, bolge, konum, calisma saatleri, ERP eslemesi, sube ayarlari ----
ALTER TABLE branches
  ADD COLUMN tenant_id        BIGINT REFERENCES tenants(id),
  ADD COLUMN region_id        BIGINT REFERENCES regions(id) ON DELETE SET NULL,
  ADD COLUMN lat              NUMERIC(9, 6),
  ADD COLUMN lng              NUMERIC(9, 6),
  ADD COLUMN opening_hours    TEXT,
  ADD COLUMN manager_name     TEXT,
  ADD COLUMN erp_code         TEXT,                     -- ERP'deki sube / depo kodu
  ADD COLUMN price_list_code  TEXT,                     -- ERP fiyat listesi eslemesi
  ADD COLUMN settings         JSONB NOT NULL DEFAULT '{}'::jsonb;
-- settings: { updateWindow: {start:'06:00', end:'08:00'}, refreshMinutes, defaultDesignId,
--             led: {...}, quietHours: {start, end} }
UPDATE branches b SET tenant_id = t.id FROM tenants t WHERE t.dealer_id = b.dealer_id;
ALTER TABLE branches ALTER COLUMN tenant_id SET NOT NULL;
DROP INDEX IF EXISTS branches_dealer_name_uq;
DROP INDEX IF EXISTS branches_code_uq;
CREATE UNIQUE INDEX branches_tenant_name_uq ON branches (tenant_id, lower(name));
CREATE UNIQUE INDEX branches_tenant_code_uq ON branches (tenant_id, lower(code)) WHERE code IS NOT NULL;
CREATE INDEX branches_tenant_idx ON branches (tenant_id);

-- ---- Reyon / koridor / gondol / raf / sira ----
CREATE TABLE zones (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id   BIGINT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  parent_id   BIGINT REFERENCES zones(id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN ('reyon', 'koridor', 'gondol', 'raf', 'sira')),
  name        TEXT NOT NULL,
  code        TEXT,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX zones_branch_idx ON zones (branch_id, parent_id);

-- ---- Kaynaklarda firma kimligi ----
ALTER TABLE gateways ADD COLUMN tenant_id BIGINT REFERENCES tenants(id) ON DELETE SET NULL;
ALTER TABLE devices ADD COLUMN tenant_id BIGINT REFERENCES tenants(id) ON DELETE SET NULL;
ALTER TABLE devices ADD COLUMN zone_id BIGINT REFERENCES zones(id) ON DELETE SET NULL;
ALTER TABLE products ADD COLUMN tenant_id BIGINT REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE designs ADD COLUMN tenant_id BIGINT REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE update_jobs ADD COLUMN tenant_id BIGINT REFERENCES tenants(id) ON DELETE SET NULL;
ALTER TABLE update_batches ADD COLUMN tenant_id BIGINT REFERENCES tenants(id) ON DELETE SET NULL;
ALTER TABLE audit_log ADD COLUMN tenant_id BIGINT;
ALTER TABLE audit_log ADD COLUMN ip TEXT;
ALTER TABLE screen_model_templates ADD COLUMN tenant_id BIGINT REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE device_inventory ADD COLUMN tenant_id BIGINT REFERENCES tenants(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN tenant_id BIGINT REFERENCES tenants(id);

UPDATE gateways x SET tenant_id = t.id FROM tenants t WHERE x.dealer_id IS NOT NULL AND t.dealer_id = x.dealer_id;
UPDATE devices x SET tenant_id = t.id FROM tenants t WHERE t.dealer_id = x.dealer_id;
UPDATE products x SET tenant_id = t.id FROM tenants t WHERE t.dealer_id = x.dealer_id;
-- Bayi tasarimlari firmaya ait olur (bayi seviyesi paylasilan tasarim: tenant_id NULL).
UPDATE designs x SET tenant_id = t.id FROM tenants t WHERE x.dealer_id IS NOT NULL AND t.dealer_id = x.dealer_id;
UPDATE update_jobs x SET tenant_id = t.id FROM tenants t WHERE t.dealer_id = x.dealer_id;
UPDATE update_batches x SET tenant_id = t.id FROM tenants t WHERE t.dealer_id = x.dealer_id;
UPDATE audit_log x SET tenant_id = t.id FROM tenants t WHERE t.dealer_id = x.dealer_id;
UPDATE screen_model_templates x SET tenant_id = t.id FROM tenants t WHERE x.dealer_id IS NOT NULL AND t.dealer_id = x.dealer_id;
UPDATE device_inventory x SET tenant_id = t.id FROM devices d JOIN tenants t ON t.dealer_id = d.dealer_id WHERE d.id = x.serial;
-- Sube ve operator kullanicilari firmaya baglanir; bayi yoneticisi bayi seviyesinde kalir.
UPDATE users x SET tenant_id = t.id FROM tenants t
 WHERE t.dealer_id = x.dealer_id AND x.role IN ('branch_admin', 'operator');

ALTER TABLE products ALTER COLUMN tenant_id SET NOT NULL;
DROP INDEX IF EXISTS products_code_uq;
CREATE UNIQUE INDEX products_code_uq ON products (tenant_id, lower(code));
CREATE INDEX products_tenant_idx ON products (tenant_id);
DROP INDEX IF EXISTS smt_dealer_model_uq;
CREATE UNIQUE INDEX smt_owner_model_uq ON screen_model_templates (COALESCE(dealer_id, 0), COALESCE(tenant_id, 0), model_id);
DROP INDEX IF EXISTS smt_global_model_uq;
CREATE INDEX gateways_tenant_idx ON gateways (tenant_id);
CREATE INDEX devices_tenant_idx ON devices (tenant_id);
CREATE INDEX devices_zone_idx ON devices (zone_id);
CREATE INDEX audit_log_tenant_idx ON audit_log (tenant_id, created_at DESC);
CREATE INDEX update_jobs_tenant_idx ON update_jobs (tenant_id, id DESC);

-- ---- Roller ve izin matrisi ----
-- level: central (merkez) | dealer (bayi) | tenant (firma) | branch (sube)
-- Sistem rolleri kod tarafindan (src/permissions.js) her acilista guncellenir.
-- Ozel roller firma veya bayi tarafindan olusturulur (code 'c_<id>').
CREATE TABLE roles (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  description  TEXT,
  level        TEXT NOT NULL CHECK (level IN ('central', 'dealer', 'tenant', 'branch')),
  system       BOOLEAN NOT NULL DEFAULT FALSE,
  dealer_id    BIGINT REFERENCES dealers(id) ON DELETE CASCADE,
  tenant_id    BIGINT REFERENCES tenants(id) ON DELETE CASCADE,
  permissions  TEXT[] NOT NULL DEFAULT '{}',
  panel_login  BOOLEAN NOT NULL DEFAULT TRUE,
  rank         INTEGER NOT NULL DEFAULT 1,              -- yetki seviyesi (yuksek = guclu)
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_central_no_dealer;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_check;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_check1;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_check2;

-- Kullanicinin sube bazli rolleri: kayit varsa kullanici sadece bu subeleri
-- gorur ve her subede o subenin rolunun izinleri gecerlidir.
CREATE TABLE user_branch_roles (
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch_id   BIGINT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  role        TEXT NOT NULL,
  PRIMARY KEY (user_id, branch_id)
);

-- ---- Kullanici profili, bildirim tercihleri, 2FA ----
ALTER TABLE users
  ADD COLUMN language        TEXT NOT NULL DEFAULT 'tr',
  ADD COLUMN timezone        TEXT NOT NULL DEFAULT 'Europe/Istanbul',
  ADD COLUMN theme           TEXT NOT NULL DEFAULT 'dark',
  ADD COLUMN notify_prefs    JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN totp_secret     TEXT,
  ADD COLUMN totp_enabled    BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN recovery_codes  TEXT[],
  ADD COLUMN allowed_ips     TEXT,                      -- virgulle ayrilmis IP/CIDR listesi (bos = sinirsiz)
  ADD COLUMN invited_at      TIMESTAMPTZ;

-- Davet ve sifre sifirlama baglantilari (token'in SHA-256 ozeti saklanir).
CREATE TABLE user_tokens (
  token_hash  TEXT PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose     TEXT NOT NULL CHECK (purpose IN ('invite', 'reset')),
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX user_tokens_user_idx ON user_tokens (user_id);

-- Oturum: 2FA bekleyen yarim oturum ve impersonation bilgisi.
ALTER TABLE sessions
  ADD COLUMN pending_2fa       BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN impersonator_id   BIGINT REFERENCES users(id) ON DELETE CASCADE,
  ADD COLUMN expires_at        TIMESTAMPTZ;

-- ---- API anahtarlari (panele giremeyen entegrasyon kullanicilari) ----
CREATE TABLE api_keys (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dealer_id    BIGINT REFERENCES dealers(id) ON DELETE CASCADE,
  tenant_id    BIGINT REFERENCES tenants(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL UNIQUE,                    -- gorunen kisim (esl_xxxxxxxx)
  key_hash     TEXT NOT NULL,
  permissions  TEXT[] NOT NULL DEFAULT '{}',
  branch_ids   BIGINT[],                                -- bos = tum subeler
  rate_limit   INTEGER NOT NULL DEFAULT 600,            -- dakikada istek
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  expires_at   TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  last_ip      TEXT,
  created_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Idempotency: ayni anahtarla gelen istek ikinci kez islenmez.
CREATE TABLE idempotency_keys (
  key          TEXT NOT NULL,
  owner        TEXT NOT NULL,                           -- 'k<apiKeyId>' veya 'u<userId>'
  method       TEXT NOT NULL,
  path         TEXT NOT NULL,
  status       INTEGER,
  response     JSONB,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, key)
);

-- ---- E-posta kuyrugu (SMTP) ----
CREATE TABLE outbox_messages (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  channel     TEXT NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp', 'telegram', 'webhook', 'push', 'slack', 'teams')),
  recipient   TEXT NOT NULL,
  subject     TEXT,
  body        TEXT NOT NULL,
  meta        JSONB,
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  tenant_id   BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ
);
CREATE INDEX outbox_status_idx ON outbox_messages (status, id);

-- Panel ici bildirimler (zil ikonu, mobil push yerine).
CREATE TABLE user_notifications (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  body        TEXT,
  link        TEXT,
  read_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX user_notifications_user_idx ON user_notifications (user_id, id DESC);

-- Denetim kaydi degistirilemez: UPDATE reddedilir (silme sadece saklama
-- suresi dolunca, audit.purge ile).
CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log kayitlari degistirilemez';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();

-- Denetim kaydinin saklama suresi (gun).
INSERT INTO settings (key, value) VALUES ('audit_retention_days', '730') ON CONFLICT (key) DO NOTHING;
