// E-paper cihaz kaydi: tek tek (elle / barkod / QR), toplu (Excel / CSV /
// seri no listesi), gateway ve sube atamasi.
//
// Cihazin kimligi 8 haneli seri numarasidir. Her cihaz bir bayiye aittir,
// istege bagli olarak bir subeye ve etiketleri ileten bir gateway'e baglanir.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const hub = require('../gateways');
const settings = require('../settings');
const P = require('../permissions');
const { inScope, scopeSql } = P;
const { fail, optionalId } = require('./util');

const api = express.Router();
const requireView = auth.requireApi('device.view');
const requireCreate = auth.requireApi('device.create');
const requireEdit = auth.requireApi('device.edit');
const requireDelete = auth.requireApi('device.delete');

const SERIAL_RE = /^\d{8}$/;
const IMPORT_MAX_ROWS = 5000;

function normalizeSerial(v) {
  return String(v == null ? '' : v).replace(/\s+/g, '');
}

// Etiket durumu (liste, filtre ve rozet). Oncelik sirasi:
//   kayip > devre disi > gonderiliyor > bekliyor > hata > cevrimdisi > pil zayif > eslesmemis > guncel
// Cevrimdisi: son haberlesme (telemetri / basarili gonderim) device_offline_hours'tan eski.
const STATUS_LABELS = {
  lost: 'Kayıp', disabled: 'Devre dışı', updating: 'Güncelleniyor', pending: 'Bekliyor', failed: 'Hata',
  offline: 'Çevrimdışı', battery_low: 'Pil zayıf', unbound: 'Eşleşmemiş', ok: 'Güncel', new: 'Hiç haberleşmedi',
};
function statusSql(cfg) {
  const off = Math.max(1, Number(cfg.device_offline_hours) || 24);
  const bat = Math.max(1, Math.min(99, Number(cfg.battery_low_pct) || 20));
  return `CASE
    WHEN dv.lost THEN 'lost'
    WHEN dv.state = 'disabled' THEN 'disabled'
    WHEN EXISTS (SELECT 1 FROM update_jobs j WHERE j.serial = dv.id AND j.status IN ('sending', 'received')) THEN 'updating'
    WHEN dv.product_id IS NOT NULL AND (dv.needs_sync OR EXISTS (SELECT 1 FROM update_jobs j WHERE j.serial = dv.id AND j.status = 'queued')) THEN 'pending'
    WHEN dv.last_update_ok IS FALSE THEN 'failed'
    WHEN COALESCE(dv.last_seen_at, dv.last_ok_at) < now() - interval '${off} hours' THEN 'offline'
    WHEN dv.battery_pct IS NOT NULL AND dv.battery_pct < ${bat} THEN 'battery_low'
    WHEN dv.product_id IS NULL THEN 'unbound'
    WHEN COALESCE(dv.last_seen_at, dv.last_ok_at) IS NULL THEN 'new'
    ELSE 'ok' END`;
}

const SELECT_DEVICE_BASE = `
  SELECT dv.*, m.code AS model_code, m.name AS model_name, m.width_px, m.height_px, m.colors AS model_colors, m.diagonal_in AS model_diagonal,
         d.name AS dealer_name, d.active AS dealer_active, b.name AS branch_name, t.name AS tenant_name,
         g.name AS gateway_name, g.state AS gateway_state, g.fw_version AS gateway_fw,
         pr.name AS product_name, pr.code AS product_code, z.name AS zone_name,
         m.has_led AS model_has_led, m.has_buttons AS model_has_buttons, m.pages AS model_pages, m.slots AS model_slots,
         m.battery_type AS model_battery_type, __STATUS__ AS status,
         (SELECT count(*)::int FROM device_products x WHERE x.device_id = dv.id) AS extra_slots
    FROM devices dv
    LEFT JOIN screen_models m ON m.id = dv.model_id
    LEFT JOIN products pr ON pr.id = dv.product_id
    LEFT JOIN tenants t ON t.id = dv.tenant_id
    LEFT JOIN zones z ON z.id = dv.zone_id
    JOIN dealers d ON d.id = dv.dealer_id
    LEFT JOIN branches b ON b.id = dv.branch_id
    LEFT JOIN gateways g ON g.id = dv.gateway_id`;
let SELECT_DEVICE = SELECT_DEVICE_BASE.replace('__STATUS__', statusSql(settings.DEFAULTS));
async function selectDevice() {
  SELECT_DEVICE = SELECT_DEVICE_BASE.replace('__STATUS__', statusSql(await settings.all()));
  return SELECT_DEVICE;
}

function view(dv) {
  return {
    serial: dv.id,
    name: dv.name,
    modelId: dv.model_id,
    modelCode: dv.model_code,
    modelName: dv.model_name,
    resolution: dv.width_px ? `${dv.width_px}x${dv.height_px}` : null,
    modelWidth: dv.width_px || null,
    modelHeight: dv.height_px || null,
    modelColors: dv.model_colors || null,
    modelDiagonal: dv.model_diagonal != null ? Number(dv.model_diagonal) : null,
    dealerId: dv.dealer_id,
    dealerName: dv.dealer_name,
    tenantId: dv.tenant_id,
    tenantName: dv.tenant_name || null,
    zoneId: dv.zone_id || null,
    zoneName: dv.zone_name || null,
    branchId: dv.branch_id,
    branchName: dv.branch_name,
    gatewayId: dv.gateway_id,
    gatewayName: dv.gateway_name,
    gatewayOnline: dv.gateway_id ? hub.isOnline(dv.gateway_id) : false,
    gatewayActive: dv.gateway_state === 'active',
    gatewayFw: dv.gateway_fw || null,
    // Resim modu (tasarim gonderme) icin gateway firmware'i yeterli mi; bilinmiyorsa null
    gatewayImageReady: dv.gateway_fw ? hub.fwAtLeast(dv.gateway_fw, hub.IMAGE_MIN_FW) : null,
    state: dv.state,
    notes: dv.notes,
    lastUpdateAt: dv.last_update_at,
    lastUpdateOk: dv.last_update_ok,
    lastUpdateMessage: dv.last_update_message,
    lastOkAt: dv.last_ok_at,
    lastContent: dv.last_content,
    designId: dv.design_id,
    lastImageJobId: dv.last_image_job_id,
    productId: dv.product_id || null,
    productName: dv.product_name || null,
    productCode: dv.product_code || null,
    templateId: dv.template_id || null,
    needsSync: !!dv.needs_sync,
    createdAt: dv.created_at,
    status: dv.status || null,
    statusLabel: STATUS_LABELS[dv.status] || null,
    linkQuality: dv.link_quality,
    rssi: dv.rssi,
    batteryPct: dv.battery_pct,
    batteryMv: dv.battery_mv,
    temperature: dv.temperature != null ? Number(dv.temperature) : null,
    fwVersion: dv.fw_version,
    hwRev: dv.hw_rev,
    lastSeenAt: dv.last_seen_at,
    currentPage: dv.current_page,
    wakeIntervalS: dv.wake_interval_s,
    sleeping: !!dv.sleeping,
    warrantyStart: dv.warranty_start,
    warrantyEnd: dv.warranty_end,
    rmaStatus: dv.rma_status,
    lost: !!dv.lost,
    pos: dv.pos || null,
    autoRoam: dv.auto_roam !== false,
    hasLed: !!dv.model_has_led,
    hasButtons: !!dv.model_has_buttons,
    pages: dv.model_pages || 1,
    slots: dv.model_slots || 1,
    batteryType: dv.model_battery_type || null,
    extraSlots: dv.extra_slots || 0,
  };
}

// Seri no havuzu ve cihaz limiti kontrolu (tek ve toplu ekleme ortak).
// serials icin { serial: hata metni } ve { serial: havuzdaki model_id } doner.
//   - Havuzda baska bayiye tahsisli numara her zaman reddedilir.
//   - "Seri no havuzu zorunlu" ayari aciksa havuzda olmayan numara reddedilir.
//   - Bayinin max_devices limiti asilmaz (limit dolduktan sonraki satirlar reddedilir).
async function checkInventoryAndQuota(serials, dealerId, tenantId) {
  const errors = {};
  const models = {};
  const required = !!(await settings.get('inventory_required'));
  const inv = await db.many('SELECT serial, model_id, dealer_id FROM device_inventory WHERE serial = ANY($1)', [serials]);
  const bySerial = Object.fromEntries(inv.map((r) => [r.serial, r]));
  for (const s of serials) {
    const row = bySerial[s];
    if (!row) {
      if (required) errors[s] = 'Seri no havuzunda yok (gecerli bir cihaz degil)';
    } else if (row.dealer_id && row.dealer_id !== dealerId) {
      errors[s] = 'Bu seri no baska bir bayiye tahsisli';
    } else {
      models[s] = row.model_id;
    }
  }
  const d = await db.one('SELECT max_devices, (SELECT count(*)::int FROM devices WHERE dealer_id = $1) AS used FROM dealers WHERE id = $1', [dealerId]);
  if (d && d.max_devices != null) {
    let remaining = d.max_devices - d.used;
    for (const s of serials) {
      if (errors[s]) continue;
      if (remaining <= 0) errors[s] = `Bayinin cihaz limiti dolu (${d.max_devices})`;
      else remaining--;
    }
  }
  if (tenantId) {
    const t = await db.one('SELECT max_devices, (SELECT count(*)::int FROM devices WHERE tenant_id = $1) AS used FROM tenants WHERE id = $1', [tenantId]);
    if (t && t.max_devices != null) {
      let remaining = t.max_devices - t.used;
      for (const s of serials) {
        if (errors[s]) continue;
        if (remaining <= 0) errors[s] = `Firmanın etiket limiti dolu (${t.max_devices})`;
        else remaining--;
      }
    }
  }
  return { errors, models };
}

// Eklenen cihazlarin havuz kayitlarini bayiye tahsis et.
async function allocateInventory(client, serials, dealerId, tenantId) {
  await client.query('UPDATE device_inventory SET dealer_id = $2 WHERE serial = ANY($1) AND dealer_id IS NULL', [serials, dealerId]);
  await client.query('UPDATE device_inventory SET tenant_id = $2 WHERE serial = ANY($1)', [serials, tenantId || null]);
  // Garanti: kurulum tarihinden itibaren havuzdaki garanti suresi (varsayilan 24 ay).
  await client.query(
    `UPDATE devices d SET warranty_start = COALESCE(d.warranty_start, current_date),
            warranty_end = COALESCE(d.warranty_end, (current_date + (COALESCE(i.warranty_months, 24) || ' months')::interval)::date),
            fw_version = COALESCE(d.fw_version, i.fw_version), hw_rev = COALESCE(d.hw_rev, i.hw_rev)
       FROM (SELECT s AS serial FROM unnest($1::text[]) s) x
       LEFT JOIN device_inventory i ON i.serial = x.serial
      WHERE d.id = x.serial`, [serials]);
}

async function loadDevice(serial) {
  return db.one(`${await selectDevice()} WHERE dv.id = $1`, [normalizeSerial(serial)]);
}

async function loadScopedDevice(req, action) {
  const dv = await loadDevice(req.params.serial);
  if (!dv || !inScope(req.user, dv)) fail(404, 'Cihaz bulunamadi.');
  if (action && !P.canAt(req.user, action, dv.branch_id)) fail(403, 'Bu etiketin subesinde bu islem icin yetkiniz yok.');
  return dv;
}

// Cihazin bayi / sube / gateway yerlesimini dogrular ve tamamlar.
//   - bayi: merkez icin istekten (veya gateway'in bayisinden), digerleri icin kendi bayisi
//   - gateway: ayni bayide, kullanicinin kapsaminda ve bayiye atanmis olmali
//   - sube: sube kullanicisi icin kendi subesi; verilmezse gateway'in subesi
//   - firma: firma kullanicisinda kendi firmasi; istekte verildiyse o; yoksa
//     gateway'in veya subenin firmasi; hicbiri yoksa bayi stogu (firmasiz)
//   - raf/konum (zone): subeye ait olmali
async function resolvePlacement(user, input, current = {}) {
  let gateway = null;
  const gatewayId = input.gatewayId !== undefined ? (input.gatewayId || null) : current.gateway_id || null;
  if (gatewayId) {
    gateway = await db.one('SELECT id, dealer_id, tenant_id, branch_id, state FROM gateways WHERE id = $1', [String(gatewayId).toUpperCase()]);
    if (!gateway || !inScope(user, gateway)) fail(400, 'Secilen gateway bulunamadi.');
    if (!gateway.dealer_id) fail(400, 'Secilen gateway henuz bir bayiye atanmamis.');
  }

  let dealerId;
  if (P.isCentral(user)) {
    dealerId = input.dealerId !== undefined ? optionalId(input.dealerId, 'Bayi') : current.dealer_id;
    if (!dealerId && gateway) dealerId = gateway.dealer_id;
    if (!dealerId) fail(400, 'Bayi secilmeli.');
  } else {
    dealerId = user.dealer_id;
  }
  if (gateway && gateway.dealer_id !== dealerId) fail(400, 'Gateway ile cihaz ayni bayiye ait olmali.');

  // Sube: sube kullanicisinda her zaman kendi subesi; istekte verildiyse o;
  // gateway yeni secildiyse gateway'in subesi; yoksa mevcut sube korunur.
  const gatewayChanged = gateway && gateway.id !== current.gateway_id;
  let branchId = null;
  if (user.branch_id) branchId = user.branch_id;
  else if (input.branchId !== undefined) branchId = optionalId(input.branchId, 'Sube');
  else if (gatewayChanged) branchId = gateway.branch_id;
  else if (current.dealer_id === dealerId) branchId = current.branch_id || null;
  let branch = null;
  if (branchId) {
    branch = await db.one('SELECT id, tenant_id FROM branches WHERE id = $1 AND dealer_id = $2', [branchId, dealerId]);
    if (!branch) fail(400, 'Secilen sube bu bayiye ait degil.');
    const allowed = P.allowedBranches(user);
    if (allowed && !allowed.includes(Number(branchId))) fail(403, 'Bu subeye etiket ekleyemezsiniz.');
  }

  let tenantId;
  if (user.tenant_id) tenantId = user.tenant_id;
  else if (input.tenantId !== undefined) tenantId = optionalId(input.tenantId, 'Firma');
  else tenantId = (branch && branch.tenant_id) || (gateway && gateway.tenant_id) || (current.dealer_id === dealerId ? current.tenant_id : null) || null;
  if (tenantId && !(await db.one('SELECT id FROM tenants WHERE id = $1 AND dealer_id = $2', [tenantId, dealerId]))) fail(400, 'Secilen firma bu bayiye ait degil.');
  if (branch && Number(branch.tenant_id) !== Number(tenantId)) fail(400, 'Secilen sube bu firmaya ait degil.');
  if (gateway && gateway.tenant_id && Number(gateway.tenant_id) !== Number(tenantId)) fail(400, 'Gateway baska bir firmaya atanmis.');
  if (gateway && !gateway.tenant_id && tenantId) fail(400, 'Gateway henuz bir firmaya atanmamis (Gateway\'ler → Ata).');

  let zoneId = input.zoneId !== undefined ? optionalId(input.zoneId, 'Konum') : (branchId === current.branch_id ? current.zone_id || null : null);
  if (zoneId) {
    if (!branchId) fail(400, 'Raf konumu icin once sube secilmeli.');
    if (!(await db.one('SELECT id FROM zones WHERE id = $1 AND branch_id = $2', [zoneId, branchId]))) fail(400, 'Secilen konum bu subeye ait degil.');
  }
  return { dealerId, tenantId, branchId, zoneId, gatewayId: gateway ? gateway.id : null };
}

async function resolveModelId(v) {
  const id = optionalId(v, 'Ekran modeli');
  if (!id) return null;
  if (!(await db.one('SELECT id FROM screen_models WHERE id = $1', [id]))) fail(400, 'Ekran modeli bulunamadi.');
  return id;
}

api.get('/screen-models', requireView, async (req, res) => {
  const all = req.query.all === '1' && req.user.role === 'super_admin';
  res.json(await db.many(
    `SELECT m.id, m.code, m.name, m.diagonal_in, m.width_px, m.height_px, m.colors, m.rotation, m.active,
            m.battery_type, m.battery_mv_full, m.battery_mv_empty, m.temp_min, m.temp_max, m.has_led, m.has_nfc, m.has_buttons,
            m.pages, m.slots, m.partial_refresh, m.notes,
            (SELECT count(*)::int FROM devices dv WHERE dv.model_id = m.id) AS device_count,
            (SELECT count(*)::int FROM designs ds WHERE ds.screen_model_id = m.id AND NOT ds.archived) AS design_count
       FROM screen_models m ${all ? '' : 'WHERE m.active'} ORDER BY m.diagonal_in, m.colors, m.name`,
  ));
});

// Ekran modeli yonetimi (merkez): yeni panel boyutlari eklenebilir.
function modelBody(b, current = {}) {
  const code = String(b.code ?? current.code ?? '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 30);
  const name = String(b.name ?? current.name ?? '').trim().slice(0, 80);
  const width = parseInt(b.width_px ?? current.width_px, 10);
  const height = parseInt(b.height_px ?? current.height_px, 10);
  const diag = b.diagonal_in === '' || b.diagonal_in == null ? (current.diagonal_in ?? null) : Number(b.diagonal_in);
  const colors = b.colors ?? current.colors ?? 'bw';
  const rotation = parseInt(b.rotation ?? current.rotation ?? 0, 10);
  if (!code) fail(400, 'Model kodu gerekli (örnek EPD29-BW).');
  if (!name) fail(400, 'Model adı gerekli.');
  if (!(width >= 16 && width <= 2000 && height >= 16 && height <= 2000)) fail(400, 'Çözünürlük 16-2000 piksel arası olmalı.');
  if (!['bw', 'bwr', 'bwy', 'bwry', 'color'].includes(colors)) fail(400, 'Renk tipi geçersiz.');
  if (![0, 90, 180, 270].includes(rotation)) fail(400, 'Panel yönü 0, 90, 180 veya 270 derece olmalı.');
  if (diag !== null && !(diag > 0 && diag < 100)) fail(400, 'Ekran boyutu (inç) geçersiz.');
  const intOr = (v, cur, lo, hi, label) => {
    if (v === undefined) return cur ?? null;
    if (v === '' || v === null) return null;
    const n = parseInt(v, 10);
    if (!(n >= lo && n <= hi)) fail(400, `${label} ${lo}-${hi} arası olmalı.`);
    return n;
  };
  const flag = (v, cur) => (v !== undefined ? !!v : !!cur);
  const pages = intOr(b.pages, current.pages ?? 1, 1, 8, 'Sayfa sayısı') || 1;
  const slots = intOr(b.slots, current.slots ?? 1, 1, 12, 'Ürün yeri sayısı') || 1;
  const ext = {
    battery_type: b.battery_type !== undefined ? (String(b.battery_type || '').trim().slice(0, 40) || null) : (current.battery_type ?? null),
    battery_mv_full: intOr(b.battery_mv_full, current.battery_mv_full, 1000, 6000, 'Dolu pil gerilimi (mV)'),
    battery_mv_empty: intOr(b.battery_mv_empty, current.battery_mv_empty, 1000, 6000, 'Boş pil gerilimi (mV)'),
    temp_min: intOr(b.temp_min, current.temp_min, -40, 100, 'En düşük sıcaklık'),
    temp_max: intOr(b.temp_max, current.temp_max, -40, 100, 'En yüksek sıcaklık'),
    has_led: flag(b.has_led, current.has_led), has_nfc: flag(b.has_nfc, current.has_nfc), has_buttons: flag(b.has_buttons, current.has_buttons),
    partial_refresh: flag(b.partial_refresh, current.partial_refresh),
    pages, slots,
    notes: b.notes !== undefined ? (String(b.notes || '').slice(0, 1000) || null) : (current.notes ?? null),
  };
  if (ext.battery_mv_full && ext.battery_mv_empty && ext.battery_mv_full <= ext.battery_mv_empty) fail(400, 'Dolu pil gerilimi boş gerilimden büyük olmalı.');
  return { code, name, width, height, diag, colors, rotation, active: b.active !== undefined ? !!b.active : (current.active ?? true), ext };
}
const EXT_COLS = ['battery_type', 'battery_mv_full', 'battery_mv_empty', 'temp_min', 'temp_max', 'has_led', 'has_nfc', 'has_buttons', 'partial_refresh', 'pages', 'slots', 'notes'];
async function saveModelExt(id, ext) {
  await db.query(`UPDATE screen_models SET ${EXT_COLS.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...EXT_COLS.map((c) => ext[c])]);
}
api.post('/screen-models', auth.requireApi('settings.manage'), async (req, res) => {
  const m = modelBody(req.body || {});
  try {
    let row = await db.one('INSERT INTO screen_models (code, name, diagonal_in, width_px, height_px, colors, rotation) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *', [m.code, m.name, m.diag, m.width, m.height, m.colors, m.rotation]);
    await saveModelExt(row.id, m.ext);
    row = await db.one('SELECT * FROM screen_models WHERE id = $1', [row.id]);
    await audit.log(req.user, 'screen_model.created', { entityType: 'screen_model', entityId: row.id, dealerId: null, branchId: null, message: `${m.name} ${m.width}x${m.height}` });
    res.json(row);
  } catch (err) {
    if (err.code === '23505') fail(400, 'Bu model kodu zaten var.');
    throw err;
  }
});
api.post('/screen-models/:id', auth.requireApi('settings.manage'), async (req, res) => {
  const cur = await db.one('SELECT * FROM screen_models WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  if (!cur) fail(404, 'Ekran modeli bulunamadı.');
  const m = modelBody(req.body || {}, cur);
  const used = (await db.one('SELECT (SELECT count(*) FROM designs WHERE screen_model_id = $1 AND NOT archived) + (SELECT count(*) FROM devices WHERE model_id = $1) AS n', [cur.id])).n;
  if (used > 0 && (m.width !== cur.width_px || m.height !== cur.height_px || m.colors !== cur.colors)) {
    fail(400, 'Bu model tasarım veya cihazlarda kullanılıyor; çözünürlüğü ve renk tipi değiştirilemez. Yeni bir model ekleyin.');
  }
  try {
    await db.query('UPDATE screen_models SET code = $2, name = $3, diagonal_in = $4, width_px = $5, height_px = $6, colors = $7, active = $8, rotation = $9 WHERE id = $1',
      [cur.id, m.code, m.name, m.diag, m.width, m.height, m.colors, m.active, m.rotation]);
    await saveModelExt(cur.id, m.ext);
    const row = await db.one('SELECT * FROM screen_models WHERE id = $1', [cur.id]);
    await audit.log(req.user, 'screen_model.updated', { entityType: 'screen_model', entityId: cur.id, dealerId: null, branchId: null, message: m.name });
    res.json(row);
  } catch (err) {
    if (err.code === '23505') fail(400, 'Bu model kodu zaten var.');
    throw err;
  }
});

// ?gatewayId= ?branchId= ?q= (seri no / isim) ?limit= ?offset=
api.get('/devices', requireView, async (req, res) => {
  const params = [];
  const conds = [scopeSql(req.user, 'dv', params)];
  if (req.query.gatewayId === 'none') {
    conds.push('dv.gateway_id IS NULL');
  } else if (req.query.gatewayId) {
    params.push(String(req.query.gatewayId).toUpperCase());
    conds.push(`dv.gateway_id = $${params.length}`);
  }
  const branchId = optionalId(req.query.branchId, 'Sube');
  if (branchId) {
    params.push(branchId);
    conds.push(`dv.branch_id = $${params.length}`);
  }
  const dealerId = optionalId(req.query.dealerId, 'Bayi');
  if (dealerId) {
    params.push(dealerId);
    conds.push(`dv.dealer_id = $${params.length}`);
  }
  const tenantId = optionalId(req.query.tenantId, 'Firma');
  if (tenantId) { params.push(tenantId); conds.push(`dv.tenant_id = $${params.length}`); }
  const zoneId = optionalId(req.query.zoneId, 'Konum');
  if (zoneId) {
    // Secilen konum ve alt konumlari
    params.push(zoneId);
    conds.push(`dv.zone_id IN (WITH RECURSIVE zz AS (SELECT id FROM zones WHERE id = $${params.length} UNION ALL SELECT z.id FROM zones z JOIN zz ON z.parent_id = zz.id) SELECT id FROM zz)`);
  }
  if (req.query.state === 'active' || req.query.state === 'disabled') { params.push(req.query.state); conds.push(`dv.state = $${params.length}`); }
  if (req.query.unbound === '1') conds.push('dv.product_id IS NULL');
  const sel = await selectDevice();
  const statusExpr = sel.slice(sel.indexOf('CASE'), sel.indexOf('END AS status') + 3);
  if (req.query.status) {
    const sts = String(req.query.status).split(',').filter((x) => STATUS_LABELS[x] || x === 'bound');
    const parts = sts.map((x) => (x === 'bound' ? 'dv.product_id IS NOT NULL' : `(${statusExpr}) = '${x}'`));
    if (parts.length) conds.push('(' + parts.join(' OR ') + ')');
  }
  if (req.query.batteryBelow) { params.push(parseInt(req.query.batteryBelow, 10) || 0); conds.push(`dv.battery_pct < $${params.length}`); }
  if (req.query.qualityBelow) { params.push(parseInt(req.query.qualityBelow, 10) || 0); conds.push(`dv.link_quality < $${params.length}`); }
  if (req.query.fw) { params.push(String(req.query.fw)); conds.push(`dv.fw_version = $${params.length}`); }
  if (req.query.modelId) { params.push(optionalId(req.query.modelId, 'Model')); conds.push(`dv.model_id = $${params.length}`); }
  if (req.query.rma === '1') conds.push(`dv.rma_status IN ('open', 'in_repair')`);
  if (req.query.warrantyExpired === '1') conds.push('dv.warranty_end < current_date');
  if (req.query.q) {
    params.push('%' + String(req.query.q).trim().toLowerCase() + '%');
    conds.push(`(dv.id LIKE $${params.length} OR lower(coalesce(dv.name, '')) LIKE $${params.length})`);
  }
  const where = conds.join(' AND ');
  const total = (await db.one(`SELECT count(*)::int AS n FROM devices dv WHERE ${where}`, params)).n;
  const limit = Math.min(parseInt(req.query.limit, 10) || 500, 2000);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const rows = await db.many(`${sel} WHERE ${where} ORDER BY dv.id LIMIT ${limit} OFFSET ${offset}`, params);
  // Durum ozeti (filtre rozetleri icin; durum filtresi haric ayni kapsam)
  let counts = null;
  if (req.query.counts === '1') {
    const cp = [];
    const cc = [scopeSql(req.user, 'dv', cp)];
    if (branchId) { cp.push(branchId); cc.push(`dv.branch_id = $${cp.length}`); }
    if (tenantId) { cp.push(tenantId); cc.push(`dv.tenant_id = $${cp.length}`); }
    counts = Object.fromEntries((await db.many(
      `SELECT st, count(*)::int AS n FROM (SELECT ${statusExpr} AS st FROM devices dv WHERE ${cc.join(' AND ')}) x GROUP BY st`, cp)).map((r) => [r.st, r.n]));
  }
  res.json({ total, limit, offset, devices: rows.map(view), counts, statusLabels: STATUS_LABELS });
});

// Detay: cihaz bilgisi + guncelleme ve yonetim gecmisi.
api.get('/devices/:serial', requireView, async (req, res) => {
  const dv = await loadScopedDevice(req);
  const history = await db.many(
    `SELECT id, created_at, username, action, success, message, details
       FROM audit_log WHERE entity_type = 'device' AND entity_id = $1
      ORDER BY id DESC LIMIT 100`,
    [dv.id],
  );
  res.json({ ...view(dv), history });
});

// Tek cihaz ekleme (elle, barkod okuyucu veya kamera ile okunan seri no).
api.post('/devices', requireCreate, async (req, res) => {
  const serial = normalizeSerial(req.body.serial);
  if (!SERIAL_RE.test(serial)) fail(400, 'Seri numarasi 8 haneli olmali.');
  if (await db.one('SELECT id FROM devices WHERE id = $1', [serial])) fail(400, `${serial} seri numarali cihaz zaten kayitli.`);
  const place = await resolvePlacement(req.user, req.body);
  const check = await checkInventoryAndQuota([serial], place.dealerId, place.tenantId);
  if (check.errors[serial]) fail(400, `${serial}: ${check.errors[serial]}.`);
  const modelId = (await resolveModelId(req.body.modelId)) || check.models[serial] || null;
  const name = String(req.body.name || '').trim().slice(0, 80) || null;
  await db.tx(async (c) => {
    await c.query(
      `INSERT INTO devices (id, name, model_id, dealer_id, tenant_id, branch_id, zone_id, gateway_id, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [serial, name, modelId, place.dealerId, place.tenantId, place.branchId, place.zoneId, place.gatewayId, String(req.body.notes || '').slice(0, 500) || null],
    );
    await allocateInventory(c, [serial], place.dealerId, place.tenantId);
  });
  await audit.log(req.user, 'device.created', { entityType: 'device', entityId: serial, dealerId: place.dealerId, tenantId: place.tenantId, branchId: place.branchId, message: name });
  res.json(view(await loadDevice(serial)));
});

// Toplu ekleme. rows: [{serial, name, model, gateway, branch}] - model kodu/adi,
// gateway kimligi/adi ve sube adi metin olarak gelebilir. defaults: tum
// satirlara uygulanacak gateway/sube/model/bayi. dryRun: sadece kontrol raporu.
api.post('/devices/import', requireCreate, async (req, res) => {
  const user = req.user;
  const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
  const defaults = req.body.defaults || {};
  const dryRun = req.body.dryRun !== false;
  if (!rows.length) fail(400, 'Dosyada satir yok.');
  if (rows.length > IMPORT_MAX_ROWS) fail(400, `Tek seferde en fazla ${IMPORT_MAX_ROWS} cihaz eklenebilir.`);

  // Varsayilan yerlesim (tum satirlar icin ortak) bir kez dogrulanir.
  const base = await resolvePlacement(user, {
    dealerId: defaults.dealerId, tenantId: defaults.tenantId || undefined, branchId: defaults.branchId || undefined, gatewayId: defaults.gatewayId || null,
  });
  const defaultModelId = await resolveModelId(defaults.modelId);

  // Satirlardaki metin degerlerini cozmek icin firmanin gateway/sube/modelleri.
  const scopedGateways = (await db.many('SELECT id, name, dealer_id, tenant_id, branch_id FROM gateways WHERE dealer_id = $1 AND tenant_id IS NOT DISTINCT FROM $2', [base.dealerId, base.tenantId]))
    .filter((g) => inScope(user, g));
  const branches = (await db.many('SELECT id, name, dealer_id, tenant_id, id AS branch_id FROM branches WHERE dealer_id = $1 AND tenant_id IS NOT DISTINCT FROM $2', [base.dealerId, base.tenantId]))
    .filter((b) => inScope(user, b));
  const models = await db.many('SELECT id, code, name FROM screen_models WHERE active');
  const lower = (s) => String(s || '').trim().toLocaleLowerCase('tr');

  const serials = rows.map((r) => normalizeSerial(r.serial));
  const existing = new Set((await db.many('SELECT id FROM devices WHERE id = ANY($1)', [serials.filter((s) => SERIAL_RE.test(s))])).map((r) => r.id));
  const seen = new Set();

  const report = rows.map((r, i) => {
    const serial = serials[i];
    const out = { row: i + 1, serial, name: String(r.name || '').trim().slice(0, 80) || null, ok: false, message: '' };
    if (!SERIAL_RE.test(serial)) { out.message = 'Seri no 8 haneli rakam olmali'; return out; }
    if (seen.has(serial)) { out.message = 'Dosyada tekrar ediyor'; return out; }
    seen.add(serial);
    if (existing.has(serial)) { out.message = 'Zaten kayitli'; return out; }

    out.gatewayId = base.gatewayId;
    if (r.gateway) {
      const key = lower(r.gateway), idKey = String(r.gateway).replace(/[^0-9a-fA-F]/g, '').toUpperCase();
      const gw = scopedGateways.find((g) => g.id === idKey || lower(g.name) === key);
      if (!gw) { out.message = `Gateway bulunamadi: ${r.gateway}`; return out; }
      out.gatewayId = gw.id;
    }
    const gw = out.gatewayId ? scopedGateways.find((g) => g.id === out.gatewayId) : null;

    out.branchId = user.branch_id || base.branchId;
    if (r.branch && !user.branch_id) {
      const b = branches.find((x) => lower(x.name) === lower(r.branch));
      if (!b) { out.message = `Sube bulunamadi: ${r.branch}`; return out; }
      out.branchId = b.id;
    }
    if (!out.branchId && gw) out.branchId = gw.branch_id;

    out.modelId = defaultModelId;
    if (r.model) {
      const m = models.find((x) => lower(x.code) === lower(r.model) || lower(x.name) === lower(r.model) || lower(x.name).startsWith(lower(r.model)));
      if (!m) { out.message = `Ekran modeli bulunamadi: ${r.model}`; return out; }
      out.modelId = m.id;
    }
    out.ok = true;
    return out;
  });

  // Havuz ve limit kontrolu: sadece diger kontrollerden gecen satirlar icin,
  // dosyadaki sirayla (limit dolunca sonraki satirlar reddedilir).
  const candidates = report.filter((r) => r.ok);
  const check = await checkInventoryAndQuota(candidates.map((r) => r.serial), base.dealerId, base.tenantId);
  for (const r of candidates) {
    if (check.errors[r.serial]) { r.ok = false; r.message = check.errors[r.serial]; continue; }
    if (!r.modelId && check.models[r.serial]) r.modelId = check.models[r.serial];
    r.message = dryRun ? 'Eklenebilir' : 'Eklendi';
  }

  const valid = report.filter((r) => r.ok);
  if (!dryRun && valid.length) {
    await db.tx(async (c) => {
      for (const r of valid) {
        await c.query(
          `INSERT INTO devices (id, name, model_id, dealer_id, tenant_id, branch_id, gateway_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [r.serial, r.name, r.modelId, base.dealerId, base.tenantId, r.branchId, r.gatewayId],
        );
      }
      await allocateInventory(c, valid.map((r) => r.serial), base.dealerId, base.tenantId);
    });
    await audit.log(user, 'device.imported', {
      entityType: 'device', dealerId: base.dealerId, tenantId: base.tenantId, branchId: user.branch_id || null,
      message: `${valid.length} cihaz eklendi, ${report.length - valid.length} satir atlandi`,
      details: { added: valid.map((r) => r.serial).slice(0, 1000) },
    });
  }
  const gwName = Object.fromEntries(scopedGateways.map((g) => [g.id, g.name]));
  const brName = Object.fromEntries(branches.map((b) => [b.id, b.name]));
  res.json({
    dryRun,
    total: report.length,
    valid: valid.length,
    invalid: report.length - valid.length,
    rows: report.map((r) => ({ ...r, gatewayName: gwName[r.gatewayId] || null, branchName: brName[r.branchId] || null })),
  });
});

api.post('/devices/:serial', requireEdit, async (req, res) => {
  const dv = await loadScopedDevice(req, 'device.edit');
  const place = await resolvePlacement(req.user, req.body, dv);
  const tenantChanged = place.tenantId !== dv.tenant_id;
  if (tenantChanged && place.tenantId) {
    const t = await db.one('SELECT max_devices, (SELECT count(*)::int FROM devices WHERE tenant_id = $1) AS used FROM tenants WHERE id = $1', [place.tenantId]);
    if (t && t.max_devices != null && t.used >= t.max_devices) fail(400, `Hedef firmanın etiket limiti dolu (${t.max_devices}).`);
  }
  const modelId = req.body.modelId !== undefined ? await resolveModelId(req.body.modelId) : dv.model_id;
  const name = req.body.name !== undefined ? (String(req.body.name).trim().slice(0, 80) || null) : dv.name;
  const state = req.body.state === 'disabled' || req.body.state === 'active' ? req.body.state : dv.state;
  const notes = req.body.notes !== undefined ? (String(req.body.notes).slice(0, 500) || null) : dv.notes;
  const dealerChanged = place.dealerId !== dv.dealer_id;
  if (dealerChanged) {
    // Bayiler arasi transfer (sadece merkez): yeni bayinin limiti kontrol edilir.
    const d = await db.one('SELECT max_devices, (SELECT count(*)::int FROM devices WHERE dealer_id = $1) AS used FROM dealers WHERE id = $1', [place.dealerId]);
    if (d.max_devices != null && d.used >= d.max_devices) fail(400, `Hedef bayinin cihaz limiti dolu (${d.max_devices}).`);
  }
  await db.tx(async (c) => {
    await c.query(
      `UPDATE devices SET name = $2, model_id = $3, dealer_id = $4, branch_id = $5, gateway_id = $6, state = $7, notes = $8, tenant_id = $9, zone_id = $10,
                          product_id = CASE WHEN $11 THEN NULL ELSE product_id END
        WHERE id = $1`,
      [dv.id, name, modelId, place.dealerId, place.branchId, place.gatewayId, state, notes, place.tenantId, place.zoneId, tenantChanged],
    );
    if (dealerChanged || tenantChanged) await c.query('UPDATE device_inventory SET dealer_id = $2, tenant_id = $3 WHERE serial = $1', [dv.id, place.dealerId, place.tenantId]);
  });
  await audit.log(req.user, 'device.updated', {
    entityType: 'device', entityId: dv.id, dealerId: place.dealerId, tenantId: place.tenantId, branchId: place.branchId,
    details: {
      before: { name: dv.name, gateway: dv.gateway_id, tenant: dv.tenant_id, branch: dv.branch_id, zone: dv.zone_id, model: dv.model_id, state: dv.state },
      after: { name, gateway: place.gatewayId, tenant: place.tenantId, branch: place.branchId, zone: place.zoneId, model: modelId, state },
    },
  });
  res.json(view(await loadDevice(dv.id)));
});

// Toplu islem: secilen cihazlari gateway/subeye ata, devre disi birak,
// etkinlestir veya sil. Kapsam disindaki seri no'lar sessizce atlanir.
api.post('/devices-bulk', auth.requireApi('device.view'), async (req, res) => {
  const user = req.user;
  const serials = (Array.isArray(req.body.serials) ? req.body.serials : []).map(normalizeSerial).filter((s) => SERIAL_RE.test(s));
  const action = String(req.body.action || '');
  if (!serials.length) fail(400, 'Cihaz secilmedi.');
  if (serials.length > IMPORT_MAX_ROWS) fail(400, `Tek seferde en fazla ${IMPORT_MAX_ROWS} cihaz.`);
  if (!['assign', 'disable', 'enable', 'delete', 'unbind', 'move', 'resend', 'roam_on', 'roam_off'].includes(action)) fail(400, 'Bilinmeyen islem.');
  const perm = action === 'delete' ? 'device.delete' : action === 'unbind' ? 'device.assign' : action === 'resend' ? 'label.send' : 'device.edit';
  if (!P.can(user, perm)) fail(403, 'Bu islem icin yetkiniz yok.');

  const params = [serials];
  const targets = (await db.many(`SELECT id, dealer_id, tenant_id, branch_id, gateway_id FROM devices dv WHERE dv.id = ANY($1) AND ${scopeSql(user, 'dv', params)}`, params))
    .filter((t) => P.canAt(user, perm, t.branch_id));
  if (!targets.length) fail(404, 'Secilen cihazlar bulunamadi.');
  const ids = targets.map((t) => t.id);

  if (action === 'assign' || action === 'move') {
    // assign: gateway/sube/konum; move: baska subeye tasi (gateway subenin ilk gateway'i degilse bos kalir)
    const dealers = new Set(targets.map((t) => t.dealer_id));
    const tenants = new Set(targets.map((t) => t.tenant_id));
    if (dealers.size > 1 || tenants.size > 1) fail(400, 'Toplu atama icin cihazlar ayni firmaya ait olmali.');
    const place = await resolvePlacement(user, {
      gatewayId: action === 'move' ? (req.body.gatewayId || null) : req.body.gatewayId,
      branchId: req.body.branchId, tenantId: req.body.tenantId, zoneId: req.body.zoneId,
    }, { dealer_id: targets[0].dealer_id, tenant_id: targets[0].tenant_id });
    await db.query(
      `UPDATE devices SET gateway_id = $2, branch_id = $3, tenant_id = $4, zone_id = $5,
              product_id = CASE WHEN tenant_id IS DISTINCT FROM $4 THEN NULL ELSE product_id END WHERE id = ANY($1)`,
      [ids, place.gatewayId, place.branchId, place.tenantId, place.zoneId]);
  } else if (action === 'delete') {
    await db.query('DELETE FROM devices WHERE id = ANY($1)', [ids]);
  } else if (action === 'unbind') {
    await db.query(`UPDATE device_assignments SET unassigned_at = now(), unassigned_by = $2 WHERE device_id = ANY($1) AND unassigned_at IS NULL`, [ids, user.username]);
    await db.query('DELETE FROM device_products WHERE device_id = ANY($1)', [ids]);
    await db.query('UPDATE devices SET product_id = NULL, needs_sync = FALSE WHERE id = ANY($1)', [ids]);
  } else if (action === 'resend') {
    // Etikete ayni goruntuyu yeniden gonder (zorla).
    const labelsync = require('../labelsync');
    const r = await labelsync.sync(user, { serials: ids }, { force: true, name: `Yeniden gönderim (${ids.length} etiket)`, source: 'bulk' });
    await audit.log(user, 'device.bulk_resend', { entityType: 'device', dealerId: targets[0].dealer_id, tenantId: targets[0].tenant_id, message: `${r.queued} etiket kuyruğa alındı` });
    return res.json({ ok: true, affected: r.queued, skipped: serials.length - r.queued, batchId: r.batchId, details: r.skipped.slice(0, 50) });
  } else if (action === 'roam_on' || action === 'roam_off') {
    await db.query('UPDATE devices SET auto_roam = $2 WHERE id = ANY($1)', [ids, action === 'roam_on']);
  } else {
    await db.query('UPDATE devices SET state = $2 WHERE id = ANY($1)', [ids, action === 'disable' ? 'disabled' : 'active']);
  }
  await audit.log(user, 'device.bulk_' + action, {
    entityType: 'device', dealerId: targets[0].dealer_id, tenantId: targets[0].tenant_id, branchId: user.branch_id || null,
    message: `${ids.length} cihaz`, details: { serials: ids.slice(0, 1000), gatewayId: req.body.gatewayId || null },
  });
  res.json({ ok: true, affected: ids.length, skipped: serials.length - ids.length });
});

api.delete('/devices/:serial', requireDelete, async (req, res) => {
  const dv = await loadScopedDevice(req, 'device.delete');
  await db.query('DELETE FROM devices WHERE id = $1', [dv.id]);
  await audit.log(req.user, 'device.deleted', { entityType: 'device', entityId: dv.id, dealerId: dv.dealer_id, tenantId: dv.tenant_id, branchId: dv.branch_id, message: dv.name });
  res.json({ ok: true });
});

module.exports = { api, loadDevice, loadScopedDevice, view, SERIAL_RE, normalizeSerial, IMPORT_MAX_ROWS, STATUS_LABELS, allocateInventory, checkInventoryAndQuota, resolvePlacement };
