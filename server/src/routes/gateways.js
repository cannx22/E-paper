// Gateway kayit, sahiplenme (QR), atama ve uzaktan yonetim.
//
// Yasam dongusu:
//   bilinmeyen gateway baglanir         -> pending (Beklemede)
//   merkez kaydeder / elle ekler         -> registered (Kayitli, sahiplenme kodu uretilir)
//   bayi QR/kod ile sahiplenir veya
//   merkez bir bayiye atar               -> awaiting (Baglanti Bekleniyor) ya da
//                                           o an bagliysa dogrudan active
//   atanmis gateway dogrulanmis baglanti -> active (Aktif)
//   devre disi / tekrar etkinlestir      -> disabled <-> active/awaiting
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const hub = require('../gateways');
const { can, inScope, scopeSql } = require('../permissions');
const { fail, optionalId, cleanName } = require('./util');

const api = express.Router();
const claimLimiter = auth.createLimiter(10, 15 * 60 * 1000);

// Karistirilmasi kolay karakterler (0/O, 1/I/L) yok.
const CLAIM_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
function newClaimCode() {
  const bytes = crypto.randomBytes(8);
  return Array.from(bytes, (b) => CLAIM_ALPHABET[b % CLAIM_ALPHABET.length]).join('');
}
function normalizeCode(v) {
  return String(v || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
}
function formatCode(c) {
  return c ? c.slice(0, 4) + '-' + c.slice(4) : null;
}
function normalizeGatewayId(v) {
  return String(v || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
}

function claimUrl(req, gw) {
  const base = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  return `${base.replace(/\/$/, '')}/claim?gw=${gw.id}&code=${formatCode(gw.claim_code)}`;
}

function view(gw, user) {
  const online = hub.isOnline(gw.id);
  const status = hub.displayStatus(gw, online);
  const v = {
    id: gw.id,
    name: gw.name,
    location: gw.location,
    notes: gw.notes,
    state: gw.state,
    status,
    statusLabel: hub.STATUS_LABELS[status],
    online,
    dealerId: gw.dealer_id,
    dealerName: gw.dealer_name || null,
    dealerActive: gw.dealer_active !== false,
    tenantId: gw.tenant_id,
    tenantName: gw.tenant_name || null,
    branchId: gw.branch_id,
    branchName: gw.branch_name || null,
    fw: gw.fw_version,
    ip: gw.last_ip,
    nrf: gw.nrf_ok,
    wifiSsid: gw.wifi_ssid,
    wifiRssi: gw.wifi_rssi,
    uptime: gw.uptime_s,
    freeHeap: gw.free_heap,
    lastError: gw.nrf_ok === false && !gw.last_error ? 'nRF24 modulu hazir degil' : gw.last_error,
    connectedAt: online ? gw.connected_at : null,
    lastSeen: gw.last_seen_at,
    lastMessage: gw.last_message_at,
    activatedAt: gw.activated_at,
    createdAt: gw.created_at,
    hasKey: !!gw.secret_hash,
    deviceCount: gw.device_count != null ? gw.device_count : null,
    channel: gw.channel,
    netConfig: gw.net_config || { mode: 'dhcp' },
    capacity: gw.capacity,
    cpuPct: gw.cpu_pct,
    memPct: gw.mem_pct,
    temperature: gw.temperature != null ? Number(gw.temperature) : null,
    serialNo: gw.serial_no,
    pos: gw.pos || null,
    replacedBy: gw.replaced_by,
    pendingConfig: !!gw.pending_config,
    queued: gw.queued_count != null ? gw.queued_count : null,
    loadPct: gw.capacity && gw.device_count != null ? Math.round((gw.device_count * 100) / gw.capacity) : null,
    cmdReady: gw.fw_version ? hub.fwAtLeast(gw.fw_version, hub.CMD_MIN_FW) : null,
  };
  if (user.role === 'super_admin') v.claimCode = formatCode(gw.claim_code);
  return v;
}

const SELECT_GW = `SELECT g.*, d.name AS dealer_name, d.active AS dealer_active, b.name AS branch_name, t.name AS tenant_name, t.active AS tenant_active,
                          (SELECT count(*)::int FROM devices dv WHERE dv.gateway_id = g.id) AS device_count,
                          (SELECT count(*)::int FROM update_jobs j WHERE j.gateway_id = g.id AND j.status = 'queued') AS queued_count
                     FROM gateways g
                     LEFT JOIN dealers d ON d.id = g.dealer_id
                     LEFT JOIN tenants t ON t.id = g.tenant_id
                     LEFT JOIN branches b ON b.id = g.branch_id`;

async function loadGateway(id) {
  return db.one(`${SELECT_GW} WHERE g.id = $1`, [normalizeGatewayId(id)]);
}

// UPDATE ... RETURNING bayi/sube adlarini icermez; yaniti tam haliyle dondur.
async function freshView(gw, user) {
  return view(await loadGateway(gw.id), user);
}

// Kapsam disindaki gateway'ler "bulunamadi" gibi davranir (varligi sizmasin).
async function loadScoped(req, action) {
  const gw = await loadGateway(req.params.id);
  if (!gw || !inScope(req.user, gw)) fail(404, 'Gateway bulunamadi.');
  if (action && !can(req.user, action)) fail(403, 'Bu islem icin yetkiniz yok.');
  return gw;
}

async function logGw(user, action, gw, extra = {}) {
  await audit.log(user, action, { entityType: 'gateway', entityId: gw.id, dealerId: gw.dealer_id, tenantId: gw.tenant_id || null, branchId: gw.branch_id, ...extra });
}

// Bayiye atanmis bir gateway'in durumu: o an bagliysa (dogrulanmis) aktif,
// daha once hic aktif olmadiysa baglanti bekleniyor.
function assignedState(gw) {
  return hub.isOnline(gw.id) || gw.activated_at ? 'active' : 'awaiting';
}

async function validateBranch(branchId, dealerId, tenantId) {
  if (!branchId) return;
  const b = await db.one('SELECT id FROM branches WHERE id = $1 AND dealer_id = $2 AND tenant_id IS NOT DISTINCT FROM $3', [branchId, dealerId, tenantId]);
  if (!b) fail(400, 'Secilen sube bu firmaya ait degil.');
}

async function validateTenant(tenantId, dealerId) {
  if (!tenantId) return null;
  const t = await db.one('SELECT id, max_gateways FROM tenants WHERE id = $1 AND dealer_id = $2', [tenantId, dealerId]);
  if (!t) fail(400, 'Secilen firma bu bayiye ait degil.');
  return t;
}

// Sube secildiyse firma subeden gelir (bos birakilan firma tamamlanir).
async function tenantOfBranch(branchId) {
  if (!branchId) return null;
  const b = await db.one('SELECT tenant_id FROM branches WHERE id = $1', [branchId]);
  return b ? b.tenant_id : null;
}

async function ensureTenantGatewayQuota(tenantId, excludeId) {
  if (!tenantId) return;
  const t = await db.one(
    'SELECT max_gateways, (SELECT count(*)::int FROM gateways WHERE tenant_id = $1 AND id <> $2) AS used FROM tenants WHERE id = $1',
    [tenantId, excludeId || ''],
  );
  if (t && t.max_gateways != null && t.used >= t.max_gateways) fail(400, `Firmanın gateway limiti dolu (${t.used}/${t.max_gateways}).`);
}

// Bayinin lisansli gateway sayisi (max_gateways) asilmasin.
async function ensureGatewayQuota(dealerId, excludeId) {
  const d = await db.one(
    'SELECT max_gateways, (SELECT count(*)::int FROM gateways WHERE dealer_id = $1 AND id <> $2) AS used FROM dealers WHERE id = $1',
    [dealerId, excludeId || ''],
  );
  if (d && d.max_gateways != null && d.used >= d.max_gateways) {
    fail(400, `Bayinin gateway limiti dolu (${d.used}/${d.max_gateways}). Limit icin merkezle iletisime gecin.`);
  }
}

// ?dealerId= ?branchId= filtreleri (kapsam her zaman uygulanir)
api.get('/gateways', auth.requireApi('gateway.view'), async (req, res) => {
  const params = [];
  const conds = [scopeSql(req.user, 'g', params)];
  const dealerId = optionalId(req.query.dealerId, 'Bayi');
  if (dealerId) { params.push(dealerId); conds.push(`g.dealer_id = $${params.length}`); }
  const tenantId = optionalId(req.query.tenantId, 'Firma');
  if (tenantId) { params.push(tenantId); conds.push(`g.tenant_id = $${params.length}`); }
  const branchId = optionalId(req.query.branchId, 'Sube');
  if (branchId) { params.push(branchId); conds.push(`g.branch_id = $${params.length}`); }
  const rows = await db.many(`${SELECT_GW} WHERE ${conds.join(' AND ')} ORDER BY d.name NULLS FIRST, lower(g.name)`, params);
  res.json(rows.map((g) => view(g, req.user)));
});

// Detay: gateway bilgisi + son baglanti olaylari.
api.get('/gateways/:id', auth.requireApi('gateway.view'), async (req, res) => {
  const gw = await loadScoped(req);
  const events = await db.many(
    'SELECT event, ip, detail, created_at FROM gateway_events WHERE gateway_id = $1 ORDER BY id DESC LIMIT 100',
    [gw.id],
  );
  res.json({ ...view(gw, req.user), events });
});

// Isim, konum ve not.
api.post('/gateways/:id/info', auth.requireApi('gateway.manage'), async (req, res) => {
  const gw = await loadScoped(req);
  const name = req.body.name !== undefined ? cleanName(req.body.name, 'Isim') : gw.name;
  const location = req.body.location !== undefined ? (String(req.body.location).trim().slice(0, 200) || null) : gw.location;
  const notes = req.body.notes !== undefined ? (String(req.body.notes).trim().slice(0, 2000) || null) : gw.notes;
  const row = await db.one('UPDATE gateways SET name = $2, location = $3, notes = $4 WHERE id = $1 RETURNING *', [gw.id, name, location, notes]);
  await logGw(req.user, 'gateway.updated', row, { details: { before: { name: gw.name, location: gw.location }, after: { name, location } } });
  if (name !== gw.name) await hub.notifyStatus(gw.id);
  res.json(await freshView(row, req.user));
});

// Ariza/degisim: bu gateway'e bagli tum cihazlari baska bir gateway'e tasi.
api.post('/gateways/:id/move-devices', auth.requireApi('gateway.assign'), async (req, res) => {
  const gw = await loadScoped(req);
  const target = await loadGateway(req.body.targetGatewayId);
  if (!target || !inScope(req.user, target)) fail(400, 'Hedef gateway bulunamadi.');
  if (target.id === gw.id) fail(400, 'Hedef gateway ayni olamaz.');
  if (target.dealer_id !== gw.dealer_id || target.tenant_id !== gw.tenant_id) fail(400, 'Cihazlar sadece ayni firmadaki bir gateway\'e tasinabilir.');
  const r = await db.query(
    'UPDATE devices SET gateway_id = $2, branch_id = COALESCE($3, branch_id) WHERE gateway_id = $1 RETURNING id',
    [gw.id, target.id, target.branch_id],
  );
  await logGw(req.user, 'gateway.devices_moved', gw, { message: `${r.rowCount} cihaz -> ${target.name}`, details: { target: target.id, serials: r.rows.map((x) => x.id).slice(0, 1000) } });
  res.json({ ok: true, moved: r.rowCount });
});

// Merkez: MAC ile elle kayit (gateway henuz hic baglanmamis olabilir).
api.post('/gateways', auth.requireApi('gateway.register'), async (req, res) => {
  const id = normalizeGatewayId(req.body.id);
  if (id.length !== 12) fail(400, 'Gateway kimligi 12 haneli MAC adresi olmali (ornek: A1B2C3D4E5F6).');
  const name = String(req.body.name || '').trim().slice(0, 60) || 'Gateway ' + id.slice(-6);
  const existing = await db.one('SELECT id FROM gateways WHERE id = $1', [id]);
  if (existing) fail(400, 'Bu gateway zaten kayitli.');
  const gw = await db.one(
    `INSERT INTO gateways (id, name, state, claim_code) VALUES ($1, $2, 'registered', $3) RETURNING *`,
    [id, name, newClaimCode()],
  );
  await logGw(req.user, 'gateway.registered', gw);
  res.json(await freshView(gw, req.user));
});

// Merkez: kendiliginden baglanmis (Beklemede) gateway'i kaydet.
api.post('/gateways/:id/register', auth.requireApi('gateway.register'), async (req, res) => {
  const gw = await loadScoped(req);
  if (gw.state !== 'pending') fail(400, 'Sadece beklemedeki gateway kaydedilebilir.');
  const row = await db.one(`UPDATE gateways SET state = 'registered', claim_code = $2 WHERE id = $1 RETURNING *`, [gw.id, newClaimCode()]);
  await logGw(req.user, 'gateway.registered', row);
  await hub.notifyStatus(gw.id);
  res.json(await freshView(row, req.user));
});

api.post('/gateways/:id/claim-code', auth.requireApi('gateway.register'), async (req, res) => {
  const gw = await loadScoped(req);
  if (gw.state !== 'registered') fail(400, 'Sahiplenme kodu sadece kayitli (bayiye atanmamis) gateway icin uretilir.');
  const row = await db.one('UPDATE gateways SET claim_code = $2 WHERE id = $1 RETURNING *', [gw.id, newClaimCode()]);
  await logGw(req.user, 'gateway.claim_code_renewed', row);
  res.json(await freshView(row, req.user));
});

// QR etiket icerigi: telefon kamerasiyla okutulunca sahiplenme sayfasini
// (kimlik ve kod dolu olarak) acan adres.
api.get('/gateways/:id/qr.svg', auth.requireApi('gateway.register'), async (req, res) => {
  const gw = await loadScoped(req);
  if (!gw.claim_code) fail(400, 'Bu gateway icin gecerli bir sahiplenme kodu yok.');
  const svg = await QRCode.toString(claimUrl(req, gw), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.type('image/svg+xml').send(svg);
});

api.get('/gateways/:id/label-info', auth.requireApi('gateway.register'), async (req, res) => {
  const gw = await loadScoped(req);
  res.json({ id: gw.id, name: gw.name, claimCode: formatCode(gw.claim_code), claimUrl: gw.claim_code ? claimUrl(req, gw) : null });
});

// Bayi yoneticisi: gateway uzerindeki QR/kod ile kendi bayisine ekler.
api.post('/gateways/claim', auth.requireApi('gateway.claim'), async (req, res) => {
  const user = req.user;
  if (user.role === 'super_admin') fail(400, 'Merkezi yonetici gateway\'i "Bayiye Ata" ile dogrudan atar.');
  const key = 'u' + user.id;
  if (!claimLimiter.allowed(key)) fail(429, 'Cok fazla hatali deneme. 15 dakika sonra tekrar deneyin.');

  const id = normalizeGatewayId(req.body.id);
  const code = normalizeCode(req.body.code);
  const gw = id.length === 12 ? await db.one('SELECT * FROM gateways WHERE id = $1', [id]) : null;
  const valid = gw && gw.state === 'registered' && gw.claim_code && code.length === gw.claim_code.length &&
    crypto.timingSafeEqual(Buffer.from(code), Buffer.from(gw.claim_code));
  if (!valid) {
    claimLimiter.fail(key);
    await audit.log(user, 'gateway.claim_failed', { entityType: 'gateway', entityId: id || null, success: false });
    fail(400, 'Gateway kimligi veya sahiplenme kodu hatali (ya da gateway zaten sahiplenilmis).');
  }
  claimLimiter.clear(key);

  const branchId = user.branch_id || optionalId(req.body.branchId, 'Sube');
  const tenantId = user.tenant_id || optionalId(req.body.tenantId, 'Firma') || await tenantOfBranch(branchId);
  await validateTenant(tenantId, user.dealer_id);
  await validateBranch(branchId, user.dealer_id, tenantId);
  await ensureGatewayQuota(user.dealer_id, gw.id);
  await ensureTenantGatewayQuota(tenantId, gw.id);
  const name = String(req.body.name || '').trim().slice(0, 60) || gw.name;
  const row = await db.one(
    `UPDATE gateways SET dealer_id = $2, branch_id = $3, name = $4, state = $5, claim_code = NULL, tenant_id = $6,
                         activated_at = CASE WHEN $5 = 'active' THEN now() ELSE activated_at END
      WHERE id = $1 RETURNING *`,
    [gw.id, user.dealer_id, branchId, name, assignedState(gw), tenantId],
  );
  await logGw(user, 'gateway.claimed', row);
  await hub.notifyStatus(gw.id);
  res.json(await freshView(row, user));
});

// Atama. Merkez: bayi + sube (bayi bos -> gateway serbest birakilir, yeni
// sahiplenme kodu uretilir). Bayi yoneticisi: sadece sube degistirir.
api.post('/gateways/:id/assign', auth.requireApi('gateway.assign'), async (req, res) => {
  const user = req.user;
  const gw = await loadScoped(req);
  let dealerId = gw.dealer_id;
  if (user.role === 'super_admin' && req.body.dealerId !== undefined) dealerId = optionalId(req.body.dealerId, 'Bayi');
  const branchId = dealerId ? (user.branch_id || optionalId(req.body.branchId, 'Sube')) : null;
  let tenantId = dealerId ? (user.tenant_id || (req.body.tenantId !== undefined ? optionalId(req.body.tenantId, 'Firma') : (dealerId === gw.dealer_id ? gw.tenant_id : null))) : null;
  if (!tenantId && branchId) tenantId = await tenantOfBranch(branchId);
  if (dealerId) await validateTenant(tenantId, dealerId);
  const tenantChanged = tenantId !== gw.tenant_id;

  // Bayi degisirse (veya gateway serbest birakilirsa) eski bayinin cihazlari
  // bu gateway'den ayrilir; cihaz kayitlari bayide kalir.
  let detached = 0;
  const detachForeignDevices = async () => {
    const r = await db.query('UPDATE devices SET gateway_id = NULL WHERE gateway_id = $1 AND (dealer_id IS DISTINCT FROM $2 OR tenant_id IS DISTINCT FROM $3)', [gw.id, dealerId, tenantId]);
    detached = r.rowCount;
  };

  let row;
  if (!dealerId) {
    await detachForeignDevices();
    row = await db.one(
      `UPDATE gateways SET dealer_id = NULL, branch_id = NULL, tenant_id = NULL, activated_at = NULL,
                           state = CASE WHEN state = 'disabled' THEN 'disabled' ELSE 'registered' END,
                           claim_code = $2
        WHERE id = $1 RETURNING *`,
      [gw.id, newClaimCode()],
    );
  } else {
    if (!(await db.one('SELECT id FROM dealers WHERE id = $1', [dealerId]))) fail(404, 'Bayi bulunamadi.');
    await validateBranch(branchId, dealerId, tenantId);
    const dealerChanged = dealerId !== gw.dealer_id;
    if (dealerChanged) await ensureGatewayQuota(dealerId, gw.id);
    if (tenantChanged) await ensureTenantGatewayQuota(tenantId, gw.id);
    if (dealerChanged || tenantChanged) await detachForeignDevices();
    const state = gw.state === 'disabled' ? 'disabled' : (dealerChanged || gw.state === 'pending' || gw.state === 'registered') ? assignedState({ ...gw, activated_at: null }) : gw.state;
    row = await db.one(
      `UPDATE gateways SET dealer_id = $2, branch_id = $3, state = $4, claim_code = NULL, tenant_id = $6,
                           activated_at = CASE WHEN $5 THEN (CASE WHEN $4 = 'active' THEN now() ELSE NULL END) ELSE activated_at END
        WHERE id = $1 RETURNING *`,
      [gw.id, dealerId, branchId, state, dealerChanged, tenantId],
    );
  }
  await logGw(user, 'gateway.assigned', row, {
    message: detached ? `${detached} cihaz gateway'den ayrildi` : null,
    details: { before: { dealerId: gw.dealer_id, tenantId: gw.tenant_id, branchId: gw.branch_id }, after: { dealerId: row.dealer_id, tenantId: row.tenant_id, branchId: row.branch_id } },
  });
  await hub.notifyStatus(gw.id);
  res.json({ ...(await freshView(row, user)), detachedDevices: detached });
});

api.post('/gateways/:id/rename', auth.requireApi('gateway.manage'), async (req, res) => {
  const gw = await loadScoped(req);
  const name = cleanName(req.body.name, 'Isim');
  const row = await db.one('UPDATE gateways SET name = $2 WHERE id = $1 RETURNING *', [gw.id, name]);
  await logGw(req.user, 'gateway.renamed', row, { details: { before: gw.name, after: name } });
  await hub.notifyStatus(gw.id);
  res.json(await freshView(row, req.user));
});

api.post('/gateways/:id/disable', auth.requireApi('gateway.disable'), async (req, res) => {
  const gw = await loadScoped(req);
  const row = await db.one(`UPDATE gateways SET state = 'disabled' WHERE id = $1 RETURNING *`, [gw.id]);
  await logGw(req.user, 'gateway.disabled', row);
  await hub.notifyStatus(gw.id);
  res.json(await freshView(row, req.user));
});

api.post('/gateways/:id/enable', auth.requireApi('gateway.disable'), async (req, res) => {
  const gw = await loadScoped(req);
  if (gw.state !== 'disabled') fail(400, 'Gateway zaten etkin.');
  const state = gw.dealer_id ? assignedState(gw) : 'registered';
  const row = await db.one(
    `UPDATE gateways SET state = $2,
                         claim_code = CASE WHEN $2 = 'registered' THEN COALESCE(claim_code, $3) ELSE claim_code END,
                         activated_at = CASE WHEN $2 = 'active' THEN COALESCE(activated_at, now()) ELSE activated_at END
      WHERE id = $1 RETURNING *`,
    [gw.id, state, newClaimCode()],
  );
  await logGw(req.user, 'gateway.enabled', row);
  await hub.notifyStatus(gw.id);
  res.json(await freshView(row, req.user));
});

// Gateway'in flash'i silinip yeni anahtar uretildiyse eski anahtar artik
// eslesmez - sifirlayinca bir sonraki baglantidaki anahtar kabul edilir.
api.post('/gateways/:id/reset-key', auth.requireApi('gateway.register'), async (req, res) => {
  const gw = await loadScoped(req);
  await db.query('UPDATE gateways SET secret_hash = NULL WHERE id = $1', [gw.id]);
  hub.disconnect(gw.id);
  await logGw(req.user, 'gateway.key_reset', gw);
  res.json({ ok: true });
});

api.post('/gateways/:id/command', auth.requireApi('gateway.manage'), async (req, res) => {
  const gw = await loadScoped(req);
  const command = String(req.body.command || '');
  if (!['restart', 'wifi_reset'].includes(command)) fail(400, 'Bilinmeyen komut.');
  if (!hub.sendCommand(gw.id, command)) fail(503, 'Gateway cevrimdisi.');
  await logGw(req.user, 'gateway.command', gw, { message: command });
  res.json({ ok: true });
});

api.delete('/gateways/:id', auth.requireApi('gateway.register'), async (req, res) => {
  const gw = await loadScoped(req);
  await db.query('DELETE FROM gateways WHERE id = $1', [gw.id]);
  hub.disconnect(gw.id);
  await logGw(req.user, 'gateway.deleted', gw, { message: gw.name });
  res.json({ ok: true });
});

// ======================= Faz C: ag, kanal, kapasite, log, teshis =======================
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
function cleanNet(n) {
  const mode = n && n.mode === 'static' ? 'static' : 'dhcp';
  const out = { mode };
  if (mode === 'static') {
    for (const k of ['ip', 'mask', 'gateway', 'dns']) {
      const v = String((n && n[k]) || '').trim();
      if (!IPV4.test(v)) fail(400, `Statik IP için ${({ ip: 'IP adresi', mask: 'alt ağ maskesi', gateway: 'ağ geçidi', dns: 'DNS' })[k]} geçerli olmalı.`);
      out[k] = v;
    }
  }
  if (n && n.proxy) {
    const p = String(n.proxy).trim();
    if (!/^https?:\/\/[\w.-]+(:\d+)?\/?$/.test(p)) fail(400, 'Proxy http://adres:port biçiminde olmalı.');
    out.proxy = p;
  }
  if (n && n.vlan !== undefined && n.vlan !== '' && n.vlan !== null) {
    const v = parseInt(n.vlan, 10);
    if (!(v >= 1 && v <= 4094)) fail(400, 'VLAN 1-4094 arası olmalı.');
    out.vlan = v;
  }
  return out;
}

function configPayload(gw) {
  return { channel: gw.channel, net: gw.net_config || { mode: 'dhcp' } };
}

// Bekleyen ayar gateway baglaninca gonderilir.
hub.events.on('online', (id) => {
  setTimeout(async () => {
    try {
      const gw = await db.one('SELECT id, channel, net_config, pending_config, fw_version FROM gateways WHERE id = $1', [id]);
      if (gw && gw.pending_config && hub.fwAtLeast(gw.fw_version, hub.CMD_MIN_FW) && hub.sendConfig(id, configPayload(gw))) {
        await db.query('UPDATE gateways SET pending_config = FALSE WHERE id = $1', [id]);
      }
    } catch (err) {
      console.error('bekleyen gateway ayari gonderilemedi:', err.message);
    }
  }, 500);
});

// { channel, net: {mode, ip, mask, gateway, dns, proxy, vlan}, capacity, serialNo }
api.post('/gateways/:id/config', auth.requireApi('gateway.manage'), async (req, res) => {
  const gw = await loadScoped(req);
  const b = req.body || {};
  const channel = b.channel !== undefined ? parseInt(b.channel, 10) : gw.channel;
  if (!(channel >= 0 && channel <= 125)) fail(400, 'Kanal 0-125 arası olmalı.');
  const net = b.net !== undefined ? cleanNet(b.net) : gw.net_config;
  const capacity = b.capacity !== undefined ? parseInt(b.capacity, 10) : gw.capacity;
  if (!(capacity >= 1 && capacity <= 100000)) fail(400, 'Kapasite 1-100000 arası olmalı.');
  const serialNo = b.serialNo !== undefined ? (String(b.serialNo).trim().slice(0, 60) || null) : gw.serial_no;
  const radioChanged = channel !== gw.channel || JSON.stringify(net) !== JSON.stringify(gw.net_config);
  const row = await db.one('UPDATE gateways SET channel = $2, net_config = $3, capacity = $4, serial_no = $5, pending_config = pending_config OR $6 WHERE id = $1 RETURNING *',
    [gw.id, channel, JSON.stringify(net), capacity, serialNo, radioChanged]);
  let applied = false;
  if (radioChanged && hub.isOnline(gw.id) && hub.fwAtLeast(gw.fw_version, hub.CMD_MIN_FW)) {
    applied = hub.sendConfig(gw.id, configPayload(row));
    if (applied) await db.query('UPDATE gateways SET pending_config = FALSE WHERE id = $1', [gw.id]);
  }
  await logGw(req.user, 'gateway.config', gw, { message: `Kanal ${channel}, ${net.mode === 'static' ? 'statik ' + net.ip : 'DHCP'}`, details: { before: configPayload(gw), after: { channel, net, capacity } } });
  res.json({ ...(await freshView(row, req.user)), applied });
});

// Kanal plani: ayni subedeki gateway'lere birbirinden uzak kanallar dagitir.
// nRF24 kanali N = 2400 + N MHz. WiFi 1/6/11 (22 MHz) 2401-2473 MHz'i kaplar;
// aradaki bosluklar 2424-2425 ve 2449-2450 MHz, ustu 2474-2483 MHz (ETSI
// siniri 2483.5). Ilk gateway mevcut kanalini korur (etiketler sabit kanalda
// olabilir), digerleri bu listeden kullanilmayan kanallari alir.
const CHANNEL_PLAN = [76, 80, 25, 50, 83, 74, 78, 82, 24, 49];
api.post('/gateways-channel-plan', auth.requireApi('gateway.manage'), async (req, res) => {
  const branchId = optionalId((req.body || {}).branchId, 'Şube');
  if (!branchId) fail(400, 'Şube seçilmeli.');
  const params = [branchId];
  const gws = await db.many(`SELECT * FROM gateways g WHERE g.branch_id = $1 AND ${scopeSql(req.user, 'g', params)} ORDER BY g.id`, params);
  if (!gws.length) fail(404, 'Bu şubede gateway yok.');
  const plan = [];
  const used = new Set([gws[0].channel]);
  const free = CHANNEL_PLAN.filter((c) => !used.has(c));
  for (let i = 0; i < gws.length; i++) {
    const g = gws[i];
    const channel = i === 0 ? g.channel : free[(i - 1) % free.length];
    plan.push({ id: g.id, name: g.name, from: g.channel, channel });
    if (req.body.apply) {
      const changed = g.channel !== channel;
      const row = await db.one('UPDATE gateways SET channel = $2, pending_config = pending_config OR $3 WHERE id = $1 RETURNING *', [g.id, channel, changed]);
      if (changed && hub.isOnline(g.id) && hub.fwAtLeast(g.fw_version, hub.CMD_MIN_FW) && hub.sendConfig(g.id, configPayload(row))) {
        await db.query('UPDATE gateways SET pending_config = FALSE WHERE id = $1', [g.id]);
      }
    }
  }
  if (req.body.apply) await audit.log(req.user, 'gateway.channel_plan', { entityType: 'branch', entityId: branchId, dealerId: gws[0].dealer_id, tenantId: gws[0].tenant_id, branchId, message: plan.map((p) => `${p.name}: ${p.channel}`).join(', ') });
  res.json({ applied: !!req.body.apply, plan });
});

// Istatistik: kuyruk, 24 saat basari, ortalama sure, kalite dagilimi, kapasite.
api.get('/gateways/:id/stats', auth.requireApi('gateway.view'), async (req, res) => {
  const gw = await loadScoped(req);
  const [jobs, q, dur, cmds, hourly] = await Promise.all([
    db.one(`SELECT count(*) FILTER (WHERE status = 'success')::int AS success,
                   count(*) FILTER (WHERE status IN ('failed', 'unreachable'))::int AS failed,
                   count(*)::int AS total
              FROM update_jobs WHERE gateway_id = $1 AND finished_at > now() - interval '24 hours'`, [gw.id]),
    db.one(`SELECT count(*) FILTER (WHERE status = 'queued')::int AS queued, count(*) FILTER (WHERE status IN ('sending', 'received'))::int AS sending
              FROM update_jobs WHERE gateway_id = $1 AND status IN ('queued', 'sending', 'received')`, [gw.id]),
    db.one(`SELECT avg(EXTRACT(EPOCH FROM (finished_at - started_at)))::numeric(10,1) AS avg_s,
                   percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (finished_at - started_at)))::numeric(10,1) AS p95_s
              FROM update_jobs WHERE gateway_id = $1 AND status = 'success' AND finished_at > now() - interval '24 hours'`, [gw.id]),
    db.one(`SELECT count(*) FILTER (WHERE status = 'acked')::int AS acked, count(*) FILTER (WHERE status = 'failed')::int AS failed, count(*) FILTER (WHERE status = 'queued')::int AS queued
              FROM device_commands WHERE gateway_id = $1 AND created_at > now() - interval '24 hours'`, [gw.id]),
    db.many(`SELECT date_trunc('hour', finished_at) AS h, count(*) FILTER (WHERE status = 'success')::int AS ok, count(*) FILTER (WHERE status <> 'success')::int AS fail
               FROM update_jobs WHERE gateway_id = $1 AND finished_at > now() - interval '24 hours' AND status IN ('success', 'failed', 'unreachable')
              GROUP BY 1 ORDER BY 1`, [gw.id]),
  ]);
  const quality = await db.many(
    `SELECT CASE WHEN link_quality IS NULL THEN 'unknown' WHEN link_quality >= 80 THEN 'good' WHEN link_quality >= 50 THEN 'fair' ELSE 'poor' END AS k, count(*)::int AS n
       FROM devices WHERE gateway_id = $1 GROUP BY 1`, [gw.id]);
  const battery = await db.one(`SELECT count(*) FILTER (WHERE battery_pct < 20)::int AS low, avg(battery_pct)::int AS avg FROM devices WHERE gateway_id = $1`, [gw.id]);
  const seen = await db.one(`SELECT count(*)::int AS n FROM device_sightings WHERE gateway_id = $1 AND seen_at > now() - interval '24 hours'`, [gw.id]);
  res.json({
    deviceCount: gw.device_count, capacity: gw.capacity, loadPct: gw.capacity ? Math.round(gw.device_count * 100 / gw.capacity) : null,
    queue: q, last24h: { ...jobs, successRate: jobs.total ? Math.round(jobs.success * 1000 / jobs.total) / 10 : null, avgS: dur.avg_s != null ? Number(dur.avg_s) : null, p95S: dur.p95_s != null ? Number(dur.p95_s) : null },
    commands24h: cmds, hourly: hourly.map((h) => ({ hour: h.h, ok: h.ok, fail: h.fail })),
    quality: Object.fromEntries(quality.map((x) => [x.k, x.n])), battery, seenDevices24h: seen.n,
    cpuPct: gw.cpu_pct, memPct: gw.mem_pct, temperature: gw.temperature != null ? Number(gw.temperature) : null,
    connection: hub.connectionInfo(gw.id),
  });
});

api.get('/gateways/:id/logs', auth.requireApi('gateway.manage'), async (req, res) => {
  const gw = await loadScoped(req);
  const rows = await db.many('SELECT id, level, line, created_at FROM gateway_logs WHERE gateway_id = $1 ORDER BY id DESC LIMIT 1000', [gw.id]);
  res.json(rows.reverse().map((r) => ({ id: Number(r.id), level: r.level, line: r.line, at: r.created_at })));
});

// Gateway'den son log satirlarini iste (firmware 2.5+ halka tampon).
api.post('/gateways/:id/logs/fetch', auth.requireApi('gateway.manage'), async (req, res) => {
  const gw = await loadScoped(req);
  if (!hub.isOnline(gw.id)) fail(503, 'Gateway çevrimdışı.');
  if (!hub.fwAtLeast(gw.fw_version, hub.CMD_MIN_FW)) fail(400, `Uzaktan log için firmware ${hub.CMD_MIN_FW} veya üstü gerekli.`);
  const lines = await hub.requestLogs(gw.id, Math.min(parseInt(req.body.lines, 10) || 200, 500));
  if (lines === null) fail(504, 'Gateway zamanında cevap vermedi.');
  await logGw(req.user, 'gateway.logs', gw, { message: `${lines.length} satır alındı` });
  res.json({ ok: true, lines: lines.length });
});

// Teshis: sunucu baglanti suresi, nRF durumu, secilen etiketlere ping.
api.post('/gateways/:id/diag', auth.requireApi('gateway.manage'), async (req, res) => {
  const gw = await loadScoped(req);
  const result = { at: new Date().toISOString(), online: hub.isOnline(gw.id), fw: gw.fw_version, nrf: gw.nrf_ok, wifiRssi: gw.wifi_rssi, checks: [] };
  const add = (name, ok, detail) => result.checks.push({ name, ok, detail });
  add('Sunucu bağlantısı', result.online, result.online ? 'WebSocket bağlı' : 'Gateway çevrimdışı');
  add('nRF24 modülü', gw.nrf_ok === true, gw.nrf_ok ? 'Hazır' : 'Yanıt vermiyor');
  add('WiFi sinyali', gw.wifi_rssi != null && gw.wifi_rssi > -80, gw.wifi_rssi != null ? `${gw.wifi_rssi} dBm` : 'Bilinmiyor');
  add('Kapasite', gw.device_count <= gw.capacity, `${gw.device_count}/${gw.capacity} etiket`);
  if (result.online && hub.fwAtLeast(gw.fw_version, hub.CMD_MIN_FW)) {
    const serials = Array.isArray(req.body.serials) && req.body.serials.length
      ? req.body.serials.map(String).filter((s) => /^\d{8}$/.test(s)).slice(0, 10)
      : (await db.many('SELECT id FROM devices WHERE gateway_id = $1 AND state = \'active\' ORDER BY last_seen_at DESC NULLS LAST LIMIT 5', [gw.id])).map((r) => r.id);
    const t0 = Date.now();
    const r = await hub.requestDiag(gw.id, serials);
    if (r === null) add('Gateway teşhis yanıtı', false, 'Zaman aşımı');
    else {
      add('Gateway teşhis yanıtı', true, `${Date.now() - t0} ms`);
      result.gateway = r;
      for (const p of Array.isArray(r.pings) ? r.pings : []) add(`Etiket ${p.serial}`, !!p.ok, p.ok ? `Kalite %${p.quality != null ? p.quality : '?'}` : (p.message || 'Yanıt yok'));
    }
  } else if (result.online) {
    add('Etiket erişim testi', false, `Firmware ${hub.CMD_MIN_FW} veya üstü gerekli`);
  }
  await db.query('INSERT INTO gateway_diagnostics (gateway_id, result, username) VALUES ($1, $2, $3)', [gw.id, JSON.stringify(result), req.user.username]);
  await logGw(req.user, 'gateway.diag', gw, { success: result.checks.every((c) => c.ok), message: result.checks.filter((c) => !c.ok).map((c) => c.name).join(', ') || 'Tümü başarılı' });
  res.json(result);
});

api.get('/gateways/:id/diag', auth.requireApi('gateway.view'), async (req, res) => {
  const gw = await loadScoped(req);
  res.json(await db.many('SELECT id, result, username, created_at FROM gateway_diagnostics WHERE gateway_id = $1 ORDER BY id DESC LIMIT 20', [gw.id]));
});

// Degisim sihirbazi: arizali gateway'in adi, konumu, subesi, kanal/ag ayari
// ve tum etiketleri yeni gateway'e aktarilir; eski gateway devre disi kalir.
api.post('/gateways/:id/replace', auth.requireApi('gateway.assign'), async (req, res) => {
  const gw = await loadScoped(req);
  const target = await loadGateway(req.body.newGatewayId);
  if (!target || !inScope(req.user, target)) fail(400, 'Yeni gateway bulunamadı. Önce sahiplenin (QR) veya kaydedin.');
  if (target.id === gw.id) fail(400, 'Yeni gateway eskisiyle aynı olamaz.');
  if (target.dealer_id !== gw.dealer_id) fail(400, 'Yeni gateway aynı bayiye ait olmalı.');
  if (target.tenant_id && target.tenant_id !== gw.tenant_id) fail(400, 'Yeni gateway başka bir firmaya atanmış.');
  const moved = await db.tx(async (c) => {
    await c.query(
      `UPDATE gateways n SET tenant_id = o.tenant_id, branch_id = o.branch_id, location = o.location, notes = COALESCE(n.notes, o.notes),
              channel = o.channel, net_config = o.net_config, capacity = o.capacity, pos = o.pos, pending_config = TRUE,
              name = CASE WHEN $3 THEN o.name ELSE n.name END,
              state = CASE WHEN n.state IN ('registered', 'pending') THEN 'awaiting' ELSE n.state END
         FROM gateways o WHERE n.id = $1 AND o.id = $2`, [target.id, gw.id, req.body.keepName !== false]);
    if (req.body.keepName !== false) await c.query(`UPDATE gateways SET name = name || ' (eski)' WHERE id = $1`, [gw.id]);
    const r = await c.query('UPDATE devices SET gateway_id = $2 WHERE gateway_id = $1 RETURNING id', [gw.id, target.id]);
    await c.query(`UPDATE update_jobs SET gateway_id = $2 WHERE gateway_id = $1 AND status = 'queued'`, [gw.id, target.id]);
    await c.query(`UPDATE device_commands SET gateway_id = $2 WHERE gateway_id = $1 AND status = 'queued'`, [gw.id, target.id]);
    await c.query(`UPDATE gateways SET state = 'disabled', replaced_by = $2, pos = NULL WHERE id = $1`, [gw.id, target.id]);
    return r.rowCount;
  });
  hub.disconnect(gw.id);
  if (hub.isOnline(target.id)) {
    const row = await db.one('SELECT * FROM gateways WHERE id = $1', [target.id]);
    if (hub.fwAtLeast(row.fw_version, hub.CMD_MIN_FW) && hub.sendConfig(target.id, configPayload(row))) await db.query('UPDATE gateways SET pending_config = FALSE WHERE id = $1', [target.id]);
    await hub.notifyStatus(target.id);
  }
  await logGw(req.user, 'gateway.replaced', gw, { message: `${gw.name} → ${target.name} (${moved} etiket)`, details: { newGatewayId: target.id, devices: moved } });
  require('../queue').kick();
  res.json({ ok: true, moved, newGateway: await freshView(target, req.user) });
});

module.exports = { api, loadGateway };
