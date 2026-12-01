// Etiket (ESL) yonetimi - Faz C:
//   - Komutlar: LED, sayfa, yenile, uyut/uyandir, aralik, temizle, fabrika ayari, bul, ping
//   - Telemetri ve olaylar (buton, dolasim, komut), goren gateway'ler
//   - Coklu urun (slot) ve sayfa sablonlari, esleme gecmisi
//   - Garanti / RMA, koli barkodu ile toplu kayit
//   - Sube krokisi (kat plani), etiket / gateway konumlari, kapsama
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const queue = require('../queue');
const commands = require('../commands');
const P = require('../permissions');
const { inScope, scopeSql } = P;
const { fail, optionalId, parseId } = require('./util');
const dev = require('./devices');

const api = express.Router();
const SERIAL_RE = dev.SERIAL_RE;
const norm = dev.normalizeSerial;

async function scopedDevice(req, action) {
  const dv = await db.one(
    `SELECT dv.*, m.pages AS model_pages, m.slots AS model_slots, m.has_led AS model_has_led
       FROM devices dv LEFT JOIN screen_models m ON m.id = dv.model_id WHERE dv.id = $1`, [norm(req.params.serial)]);
  if (!dv || !inScope(req.user, dv)) fail(404, 'Etiket bulunamadı.');
  if (action && !P.canAt(req.user, action, dv.branch_id)) fail(403, 'Bu etiketin şubesinde bu işlem için yetkiniz yok.');
  return dv;
}

// ======================= Komutlar =======================
api.get('/device-commands/catalog', auth.requireApi('device.view'), (req, res) => {
  res.json({
    commands: Object.entries(commands.COMMANDS).map(([type, c]) => ({ type, label: c.label })),
    ledColors: Object.keys(commands.LED_COLORS), ledPatterns: Object.keys(commands.LED_PATTERNS),
  });
});

async function sendCommands(req, res, serials) {
  const user = req.user;
  const type = String((req.body || {}).type || '');
  if (!commands.COMMANDS[type]) fail(400, 'Bilinmeyen komut.');
  if (['factory_reset', 'remove'].includes(type) && !P.can(user, 'device.edit')) fail(403, 'Fabrika ayarı / çıkarma için etiket düzenleme yetkisi gerekir.');
  if (!serials.length) fail(400, 'Etiket seçilmedi.');
  if (serials.length > dev.IMPORT_MAX_ROWS) fail(400, `Tek seferde en fazla ${dev.IMPORT_MAX_ROWS} etiket.`);
  const params = [serials];
  const targets = (await db.many(
    `SELECT dv.id, dv.gateway_id, dv.dealer_id, dv.tenant_id, dv.branch_id, dv.state FROM devices dv
      WHERE dv.id = ANY($1) AND ${scopeSql(user, 'dv', params)}`, params))
    .filter((t) => P.canAt(user, 'device.command', t.branch_id));
  if (!targets.length) fail(404, 'Seçilen etiketler bulunamadı.');
  const noGw = targets.filter((t) => !t.gateway_id).map((t) => t.id);
  const ok = targets.filter((t) => t.gateway_id);
  if (!ok.length) fail(400, 'Seçilen etiketler bir gateway\'e atanmamış.');
  const rows = await db.tx((c) => commands.enqueue(c, ok, type, req.body.args || {}, user, { ttlMinutes: req.body.ttlMinutes }));
  queue.kick();
  await audit.log(user, 'device.command', {
    entityType: 'device', entityId: ok.length === 1 ? ok[0].id : null, dealerId: ok[0].dealer_id, tenantId: ok[0].tenant_id, branchId: ok.length === 1 ? ok[0].branch_id : null,
    message: `${commands.COMMANDS[type].label}: ${ok.length} etiket`, details: { type, args: req.body.args || {}, serials: ok.map((t) => t.id).slice(0, 1000) },
  });
  // Tek etikette kisa bir sure sonucu bekle (panelde anlik geri bildirim).
  let result = null;
  if (rows.length === 1 && req.body.wait !== false) {
    const id = rows[0].id;
    const until = Date.now() + Math.min(Number(req.body.waitMs) || 8000, 20000);
    while (Date.now() < until) {
      const c = await db.one('SELECT * FROM device_commands WHERE id = $1', [id]);
      if (c && !['queued', 'sent'].includes(c.status)) { result = commands.view(c); break; }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!result) result = commands.view(await db.one('SELECT * FROM device_commands WHERE id = $1', [id]));
  }
  res.json({ ok: true, queued: rows.length, ids: rows.map((r) => Number(r.id)), noGateway: noGw, skipped: serials.length - targets.length, result });
}

api.post('/devices/:serial/commands', auth.requireApi('device.command'), async (req, res) => {
  const dv = await scopedDevice(req, 'device.command');
  if (req.body && req.body.type === 'led' && dv.model_has_led === false) {
    // LED'i olmayan modelde uyar ama engelleme (model katalogu eksik olabilir).
    req.body.args = { ...(req.body.args || {}) };
  }
  await sendCommands(req, res, [dv.id]);
});

api.post('/device-commands', auth.requireApi('device.command'), async (req, res) => {
  const serials = (Array.isArray(req.body.serials) ? req.body.serials : []).map(norm).filter((s) => SERIAL_RE.test(s));
  req.body.wait = false;
  await sendCommands(req, res, serials);
});

api.get('/devices/:serial/commands', auth.requireApi('device.view'), async (req, res) => {
  const dv = await scopedDevice(req);
  res.json((await db.many('SELECT * FROM device_commands WHERE device_id = $1 ORDER BY id DESC LIMIT 100', [dv.id])).map(commands.view));
});

api.get('/device-commands', auth.requireApi('device.view'), async (req, res) => {
  const params = [];
  const conds = [scopeSql(req.user, 'c', params)];
  if (req.query.status) { params.push(String(req.query.status)); conds.push(`c.status = $${params.length}`); }
  if (req.query.gatewayId) { params.push(String(req.query.gatewayId).toUpperCase()); conds.push(`c.gateway_id = $${params.length}`); }
  res.json((await db.many(`SELECT c.* FROM device_commands c WHERE ${conds.join(' AND ')} ORDER BY c.id DESC LIMIT 300`, params)).map(commands.view));
});

api.post('/device-commands/:id/cancel', auth.requireApi('device.command'), async (req, res) => {
  const c = await db.one('SELECT * FROM device_commands WHERE id = $1', [parseId(req.params.id)]);
  if (!c || !inScope(req.user, c)) fail(404, 'Komut bulunamadı.');
  if (c.status !== 'queued') fail(409, 'Sadece bekleyen komut iptal edilebilir.');
  await db.query(`UPDATE device_commands SET status = 'cancelled', message = $2 WHERE id = $1`, [c.id, 'İptal: ' + req.user.username]);
  res.json({ ok: true });
});

// ======================= Telemetri, olaylar, gecmis =======================
api.get('/devices/:serial/telemetry', auth.requireApi('device.view'), async (req, res) => {
  const dv = await scopedDevice(req);
  const [events, sightings, assignments, rma, jobs] = await Promise.all([
    db.many('SELECT id, gateway_id, type, payload, created_at FROM device_events WHERE device_id = $1 ORDER BY id DESC LIMIT 200', [dv.id]),
    db.many(`SELECT s.gateway_id, g.name AS gateway_name, s.quality, s.seen_at, (s.gateway_id = $2) AS current
               FROM device_sightings s JOIN gateways g ON g.id = s.gateway_id WHERE s.device_id = $1 ORDER BY s.quality DESC NULLS LAST`, [dv.id, dv.gateway_id]),
    db.many(`SELECT a.*, p.code AS product_code FROM device_assignments a LEFT JOIN products p ON p.id = a.product_id
              WHERE a.device_id = $1 ORDER BY a.assigned_at DESC, a.id DESC LIMIT 200`, [dv.id]),
    db.many('SELECT * FROM rma_records WHERE device_id = $1 ORDER BY id DESC', [dv.id]),
    db.many(`SELECT id, status, page, created_at, finished_at, last_message,
                    EXTRACT(EPOCH FROM (finished_at - started_at))::numeric(10,1) AS duration_s
               FROM update_jobs WHERE serial = $1 ORDER BY id DESC LIMIT 50`, [dv.id]),
  ]);
  res.json({
    serial: dv.id,
    linkQuality: dv.link_quality, rssi: dv.rssi, batteryPct: dv.battery_pct, batteryMv: dv.battery_mv,
    temperature: dv.temperature != null ? Number(dv.temperature) : null, fwVersion: dv.fw_version, hwRev: dv.hw_rev,
    lastSeenAt: dv.last_seen_at, currentPage: dv.current_page, wakeIntervalS: dv.wake_interval_s, sleeping: dv.sleeping,
    warrantyStart: dv.warranty_start, warrantyEnd: dv.warranty_end, rmaStatus: dv.rma_status, lost: dv.lost, autoRoam: dv.auto_roam,
    events: events.map((e) => ({ id: Number(e.id), gatewayId: e.gateway_id, type: e.type, payload: e.payload, at: e.created_at })),
    sightings: sightings.map((s) => ({ gatewayId: s.gateway_id, gatewayName: s.gateway_name, quality: s.quality, seenAt: s.seen_at, current: s.current })),
    assignments: assignments.map((a) => ({
      slot: a.slot, productId: a.product_id, productName: a.product_name, productCode: a.product_code,
      assignedBy: a.assigned_by, assignedAt: a.assigned_at, unassignedAt: a.unassigned_at, unassignedBy: a.unassigned_by,
    })),
    rma: rma.map(rmaView),
    jobs: jobs.map((j) => ({ id: Number(j.id), status: j.status, page: j.page, createdAt: j.created_at, finishedAt: j.finished_at, message: j.last_message, durationS: j.duration_s != null ? Number(j.duration_s) : null })),
  });
});

// Etiket ayarlari: dolasim, konum (kroki)
api.post('/devices/:serial/esl-settings', auth.requireApi('device.edit'), async (req, res) => {
  const dv = await scopedDevice(req, 'device.edit');
  const b = req.body || {};
  const autoRoam = b.autoRoam !== undefined ? !!b.autoRoam : dv.auto_roam;
  let pos = dv.pos;
  if (b.pos !== undefined) pos = cleanPos(b.pos);
  await db.query('UPDATE devices SET auto_roam = $2, pos = $3 WHERE id = $1', [dv.id, autoRoam, pos ? JSON.stringify(pos) : null]);
  await audit.log(req.user, 'device.updated', { entityType: 'device', entityId: dv.id, dealerId: dv.dealer_id, tenantId: dv.tenant_id, branchId: dv.branch_id, message: 'Etiket ayarları', details: { autoRoam, pos } });
  res.json({ ok: true, autoRoam, pos });
});

function cleanPos(p) {
  if (!p) return null;
  const x = Number(p.x), y = Number(p.y);
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) fail(400, 'Konum 0-1 arasında olmalı.');
  return { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 };
}

// ======================= Coklu urun (slot) ve sayfalar =======================
api.get('/devices/:serial/layout', auth.requireApi('device.view'), async (req, res) => {
  const dv = await scopedDevice(req);
  const slots = await db.many(
    `SELECT 1 AS slot, p.id AS product_id, p.name, p.code FROM products p WHERE p.id = $2
     UNION ALL
     SELECT x.slot, p.id, p.name, p.code FROM device_products x JOIN products p ON p.id = x.product_id WHERE x.device_id = $1
     ORDER BY slot`, [dv.id, dv.product_id || 0]);
  const pages = await db.many(
    `SELECT pg.page, pg.template_id, d.name AS template_name FROM device_pages pg LEFT JOIN designs d ON d.id = pg.template_id
      WHERE pg.device_id = $1 ORDER BY pg.page`, [dv.id]);
  res.json({
    maxSlots: dv.model_slots || 1, maxPages: dv.model_pages || 1, currentPage: dv.current_page,
    slots: slots.map((s) => ({ slot: s.slot, productId: s.product_id, productName: s.name, productCode: s.code })),
    pages: pages.map((p) => ({ page: p.page, templateId: p.template_id, templateName: p.template_name })),
  });
});

// { slots: [{slot: 2.., productId | code | barcode | null}] }  (slot 1 = ana urun, /devices/:serial/product)
api.post('/devices/:serial/slots', auth.requireApi('device.assign'), async (req, res) => {
  const dv = await scopedDevice(req, 'device.assign');
  if (!dv.tenant_id) fail(400, 'Etiket henüz bir firmaya atanmamış.');
  const list = Array.isArray((req.body || {}).slots) ? req.body.slots : [];
  const max = dv.model_slots || 1;
  const changes = [];
  await db.tx(async (c) => {
    for (const s of list) {
      const slot = parseInt(s.slot, 10);
      if (!(slot >= 2 && slot <= max)) fail(400, `Bu ekran modelinde ürün yeri 2-${max} arası olabilir (slot ${s.slot}).`);
      let product = null;
      if (s.productId) product = await c.query('SELECT id, name FROM products WHERE id = $1 AND tenant_id = $2', [optionalId(s.productId, 'Ürün'), dv.tenant_id]).then((r) => r.rows[0]);
      else if (s.code) product = await c.query('SELECT id, name FROM products WHERE tenant_id = $1 AND lower(code) = lower($2)', [dv.tenant_id, String(s.code).trim()]).then((r) => r.rows[0]);
      else if (s.barcode) {
        const bc = String(s.barcode).replace(/\s/g, '');
        product = await c.query(`SELECT p.id, p.name FROM products p WHERE p.tenant_id = $1 AND (p.barcode = $2 OR p.plu = $2
                   OR EXISTS (SELECT 1 FROM product_barcodes x WHERE x.product_id = p.id AND x.code = $2)) ORDER BY p.id LIMIT 1`, [dv.tenant_id, bc]).then((r) => r.rows[0]);
      }
      const clear = !s.productId && !s.code && !s.barcode;
      if (!clear && !product) fail(404, `Slot ${slot}: ürün bulunamadı.`);
      await c.query(`UPDATE device_assignments SET unassigned_at = now(), unassigned_by = $3 WHERE device_id = $1 AND slot = $2 AND unassigned_at IS NULL`, [dv.id, slot, req.user.username]);
      if (clear) {
        await c.query('DELETE FROM device_products WHERE device_id = $1 AND slot = $2', [dv.id, slot]);
      } else {
        await c.query(`INSERT INTO device_products (device_id, slot, product_id) VALUES ($1, $2, $3)
                       ON CONFLICT (device_id, slot) DO UPDATE SET product_id = EXCLUDED.product_id`, [dv.id, slot, product.id]);
        await c.query('INSERT INTO device_assignments (device_id, slot, product_id, product_name, assigned_by) VALUES ($1, $2, $3, $4, $5)', [dv.id, slot, product.id, product.name, req.user.username]);
      }
      changes.push({ slot, productId: product ? product.id : null });
    }
    await c.query('UPDATE devices SET needs_sync = (product_id IS NOT NULL) WHERE id = $1', [dv.id]);
  });
  await audit.log(req.user, 'device.slots', { entityType: 'device', entityId: dv.id, dealerId: dv.dealer_id, tenantId: dv.tenant_id, branchId: dv.branch_id, message: `${changes.length} ürün yeri güncellendi`, details: { changes } });
  res.json({ ok: true, changes });
});

// { pages: [{page: 2.., templateId | null}] }
api.post('/devices/:serial/pages', auth.requireApi('device.edit'), async (req, res) => {
  const dv = await scopedDevice(req, 'device.edit');
  const list = Array.isArray((req.body || {}).pages) ? req.body.pages : [];
  const max = dv.model_pages || 1;
  await db.tx(async (c) => {
    for (const p of list) {
      const page = parseInt(p.page, 10);
      if (!(page >= 2 && page <= max)) fail(400, `Bu ekran modelinde sayfa 2-${max} arası olabilir.`);
      const tid = optionalId(p.templateId, 'Şablon');
      if (!tid) { await c.query('DELETE FROM device_pages WHERE device_id = $1 AND page = $2', [dv.id, page]); continue; }
      const d = (await c.query(`SELECT id FROM designs WHERE id = $1 AND NOT archived AND (dealer_id IS NULL OR (dealer_id = $2 AND (tenant_id IS NULL OR tenant_id = $3)))`, [tid, dv.dealer_id, dv.tenant_id])).rows[0];
      if (!d) fail(404, 'Şablon bulunamadı.');
      await c.query(`INSERT INTO device_pages (device_id, page, template_id) VALUES ($1, $2, $3)
                     ON CONFLICT (device_id, page) DO UPDATE SET template_id = EXCLUDED.template_id`, [dv.id, page, tid]);
    }
    await c.query('UPDATE devices SET needs_sync = (product_id IS NOT NULL) WHERE id = $1', [dv.id]);
  });
  await audit.log(req.user, 'device.pages', { entityType: 'device', entityId: dv.id, dealerId: dv.dealer_id, tenantId: dv.tenant_id, branchId: dv.branch_id, message: 'Sayfa şablonları güncellendi', details: { pages: list } });
  res.json({ ok: true });
});

// ======================= Garanti / RMA =======================
const RMA_LABELS = { open: 'Açık', in_repair: 'Tamirde', replaced: 'Değiştirildi', closed: 'Kapandı', rejected: 'Reddedildi' };
function rmaView(r) {
  return {
    id: Number(r.id), serial: r.device_id, status: r.status, statusLabel: RMA_LABELS[r.status], reason: r.reason, photo: r.photo || null,
    replacementSerial: r.replacement_serial, notes: r.notes, openedBy: r.opened_by, openedAt: r.opened_at, closedAt: r.closed_at,
    tenantName: r.tenant_name, dealerName: r.dealer_name,
    inWarranty: r.warranty_end ? new Date(r.warranty_end) >= new Date(String(r.opened_at).slice(0, 10) || Date.now()) : null,
    warrantyEnd: r.warranty_end || null,
  };
}

api.get('/rma', auth.requireApi('device.view'), async (req, res) => {
  const params = [];
  const conds = [scopeSql(req.user, 'r', params, { noBranch: true })];
  if (req.query.status) { params.push(String(req.query.status)); conds.push(`r.status = $${params.length}`); }
  const rows = await db.many(
    `SELECT r.*, t.name AS tenant_name, d.name AS dealer_name, dv.warranty_end FROM rma_records r
       LEFT JOIN tenants t ON t.id = r.tenant_id LEFT JOIN dealers d ON d.id = r.dealer_id LEFT JOIN devices dv ON dv.id = r.device_id
      WHERE ${conds.join(' AND ')} ORDER BY r.id DESC LIMIT 500`, params);
  res.json(rows.map(rmaView));
});

api.post('/devices/:serial/rma', auth.requireApi('device.edit'), async (req, res) => {
  const dv = await scopedDevice(req, 'device.edit');
  const b = req.body || {};
  const reason = String(b.reason || '').trim().slice(0, 500);
  if (!reason) fail(400, 'Arıza açıklaması gerekli.');
  if (['open', 'in_repair'].includes(dv.rma_status)) fail(409, 'Bu etiket için açık bir RMA kaydı zaten var.');
  const photo = b.photo ? String(b.photo) : null;
  if (photo && (!/^data:image\/(png|jpeg|webp);base64,/.test(photo) || photo.length > 3 * 1024 * 1024)) fail(400, 'Fotoğraf PNG/JPEG olmalı ve 2 MB\'ı geçmemeli.');
  const row = await db.tx(async (c) => {
    const r = (await c.query(
      `INSERT INTO rma_records (device_id, dealer_id, tenant_id, reason, photo, notes, opened_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [dv.id, dv.dealer_id, dv.tenant_id, reason, photo, String(b.notes || '').slice(0, 1000) || null, req.user.username])).rows[0];
    await c.query(`UPDATE devices SET rma_status = 'open' WHERE id = $1`, [dv.id]);
    return r;
  });
  await audit.log(req.user, 'device.rma_opened', { entityType: 'device', entityId: dv.id, dealerId: dv.dealer_id, tenantId: dv.tenant_id, branchId: dv.branch_id, message: reason });
  res.json(rmaView({ ...row, warranty_end: dv.warranty_end }));
});

// { status, notes, replacementSerial }  replacementSerial: yeni etikete urun,
// slot, sayfa, raf ve kroki konumu aktarilir; eski etiket devre disi kalir.
api.post('/rma/:id', auth.requireApi('device.edit'), async (req, res) => {
  const r = await db.one('SELECT * FROM rma_records WHERE id = $1', [parseId(req.params.id)]);
  if (!r || !inScope(req.user, { dealer_id: r.dealer_id, tenant_id: r.tenant_id })) fail(404, 'RMA kaydı bulunamadı.');
  const b = req.body || {};
  const status = b.status || r.status;
  if (!RMA_LABELS[status]) fail(400, 'Geçersiz durum.');
  let replacement = r.replacement_serial;
  const old = await db.one('SELECT * FROM devices WHERE id = $1', [r.device_id]);
  if (b.replacementSerial) {
    replacement = norm(b.replacementSerial);
    if (!SERIAL_RE.test(replacement)) fail(400, 'Yeni seri no 8 haneli olmalı.');
    if (replacement === r.device_id) fail(400, 'Yeni etiket eskisiyle aynı olamaz.');
    if (!old) fail(400, 'Eski etiket artık kayıtlı değil.');
    let nd = await db.one('SELECT * FROM devices WHERE id = $1', [replacement]);
    if (nd && (!inScope(req.user, nd) || nd.tenant_id !== old.tenant_id)) fail(400, 'Yeni etiket aynı firmaya ait olmalı.');
    await db.tx(async (c) => {
      if (!nd) {
        const chk = await dev.checkInventoryAndQuota([replacement], old.dealer_id, null);
        if (chk.errors[replacement]) fail(400, `${replacement}: ${chk.errors[replacement]}.`);
        await c.query(
          `INSERT INTO devices (id, name, model_id, dealer_id, tenant_id, branch_id, zone_id, gateway_id, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [replacement, old.name, chk.models[replacement] || old.model_id, old.dealer_id, old.tenant_id, old.branch_id, old.zone_id, old.gateway_id, `RMA #${r.id} ile ${old.id} yerine`]);
        await dev.allocateInventory(c, [replacement], old.dealer_id, old.tenant_id);
      }
      await c.query(
        `UPDATE devices n SET product_id = o.product_id, template_id = o.template_id, zone_id = o.zone_id, pos = o.pos,
                branch_id = o.branch_id, gateway_id = COALESCE(n.gateway_id, o.gateway_id), needs_sync = (o.product_id IS NOT NULL)
           FROM devices o WHERE n.id = $1 AND o.id = $2`, [replacement, old.id]);
      await c.query('DELETE FROM device_products WHERE device_id = $1', [replacement]);
      await c.query('UPDATE device_products SET device_id = $1 WHERE device_id = $2', [replacement, old.id]);
      await c.query('DELETE FROM device_pages WHERE device_id = $1', [replacement]);
      await c.query('UPDATE device_pages SET device_id = $1 WHERE device_id = $2', [replacement, old.id]);
      await c.query(`UPDATE device_assignments SET unassigned_at = now(), unassigned_by = $2 WHERE device_id = $1 AND unassigned_at IS NULL`, [old.id, req.user.username]);
      await c.query(
        `INSERT INTO device_assignments (device_id, slot, product_id, product_name, assigned_by)
         SELECT $1, 1, p.id, p.name, $2 FROM devices d JOIN products p ON p.id = d.product_id WHERE d.id = $1`, [replacement, 'RMA: ' + req.user.username]);
      await c.query(`UPDATE devices SET product_id = NULL, needs_sync = FALSE, state = 'disabled', rma_status = 'replaced' WHERE id = $1`, [old.id]);
    });
    nd = null;
  }
  const finalStatus = b.replacementSerial ? 'replaced' : status;
  const closed = ['replaced', 'closed', 'rejected'].includes(finalStatus);
  const row = await db.one(
    `UPDATE rma_records SET status = $2, notes = COALESCE($3, notes), replacement_serial = $4, closed_at = CASE WHEN $5 THEN COALESCE(closed_at, now()) ELSE NULL END
      WHERE id = $1 RETURNING *`, [r.id, finalStatus, b.notes !== undefined ? String(b.notes).slice(0, 1000) : null, replacement, closed]);
  if (old && !b.replacementSerial) {
    await db.query('UPDATE devices SET rma_status = $2 WHERE id = $1', [old.id, finalStatus === 'rejected' ? 'none' : finalStatus]);
  }
  await audit.log(req.user, 'device.rma_updated', {
    entityType: 'device', entityId: r.device_id, dealerId: r.dealer_id, tenantId: r.tenant_id,
    message: `RMA #${r.id}: ${RMA_LABELS[finalStatus]}${replacement ? ' → ' + replacement : ''}`,
  });
  if (b.replacementSerial) queue.kick();
  res.json(rmaView({ ...row, warranty_end: old ? old.warranty_end : null }));
});

// ======================= Koli barkodu ile toplu kayit =======================
api.get('/inventory/box/:code', auth.requireApi('device.create'), async (req, res) => {
  const code = String(req.params.code || '').trim();
  const rows = await db.many(
    `SELECT i.serial, i.model_id, m.name AS model_name, i.dealer_id, i.fw_version, i.production_date, (dv.id IS NOT NULL) AS registered
       FROM device_inventory i LEFT JOIN screen_models m ON m.id = i.model_id LEFT JOIN devices dv ON dv.id = i.serial
      WHERE i.box_code = $1 ORDER BY i.serial`, [code]);
  const visible = rows.filter((r) => P.isCentral(req.user) || !r.dealer_id || Number(r.dealer_id) === Number(req.user.dealer_id));
  if (!visible.length) fail(404, 'Bu koli koduna ait seri numarası bulunamadı.');
  res.json({ boxCode: code, total: visible.length, registered: visible.filter((r) => r.registered).length, serials: visible.map((r) => ({ serial: r.serial, modelName: r.model_name, registered: r.registered, fw: r.fw_version })) });
});

api.post('/inventory/box/:code/register', auth.requireApi('device.create'), async (req, res) => {
  const code = String(req.params.code || '').trim();
  const inv = await db.many('SELECT serial FROM device_inventory i WHERE i.box_code = $1 AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = i.serial) ORDER BY serial', [code]);
  if (!inv.length) fail(404, 'Kaydedilecek yeni seri numarası yok (koli boş ya da hepsi kayıtlı).');
  const place = await dev.resolvePlacement(req.user, req.body || {});
  const serials = inv.map((r) => r.serial);
  const chk = await dev.checkInventoryAndQuota(serials, place.dealerId, place.tenantId);
  const ok = serials.filter((s) => !chk.errors[s]);
  if (ok.length) {
    await db.tx(async (c) => {
      for (const s of ok) {
        await c.query(`INSERT INTO devices (id, model_id, dealer_id, tenant_id, branch_id, zone_id, gateway_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [s, chk.models[s] || null, place.dealerId, place.tenantId, place.branchId, place.zoneId, place.gatewayId]);
      }
      await dev.allocateInventory(c, ok, place.dealerId, place.tenantId);
    });
    await audit.log(req.user, 'device.imported', { entityType: 'device', dealerId: place.dealerId, tenantId: place.tenantId, branchId: place.branchId, message: `Koli ${code}: ${ok.length} etiket eklendi`, details: { boxCode: code, added: ok } });
  }
  res.json({ ok: true, added: ok.length, errors: Object.entries(chk.errors).map(([serial, message]) => ({ serial, message })) });
});

// ======================= Kroki (kat plani) =======================
async function scopedBranch(req, action) {
  const b = await db.one('SELECT * FROM branches WHERE id = $1', [parseId(req.params.id)]);
  if (!b || !inScope(req.user, { dealer_id: b.dealer_id, tenant_id: b.tenant_id, branch_id: b.id })) fail(404, 'Şube bulunamadı.');
  if (action && !P.canAt(req.user, action, b.id)) fail(403, 'Bu şubede yetkiniz yok.');
  return b;
}

api.get('/branches/:id/floorplan', auth.requireApi('device.view'), async (req, res) => {
  const b = await scopedBranch(req);
  const devices = await db.many(
    `SELECT dv.id, dv.name, dv.pos, dv.link_quality, dv.battery_pct, dv.gateway_id, dv.last_update_ok, dv.lost, z.name AS zone_name, p.name AS product_name
       FROM devices dv LEFT JOIN zones z ON z.id = dv.zone_id LEFT JOIN products p ON p.id = dv.product_id
      WHERE dv.branch_id = $1 ORDER BY dv.id`, [b.id]);
  const gateways = await db.many('SELECT id, name, pos, channel, capacity FROM gateways WHERE branch_id = $1 ORDER BY name', [b.id]);
  const hub = require('../gateways');
  res.json({
    image: b.floorplan || null, meta: b.floorplan_meta || null,
    devices: devices.map((d) => ({ serial: d.id, name: d.name, pos: d.pos, linkQuality: d.link_quality, batteryPct: d.battery_pct, gatewayId: d.gateway_id, ok: d.last_update_ok, lost: d.lost, zoneName: d.zone_name, productName: d.product_name })),
    gateways: gateways.map((g) => ({ id: g.id, name: g.name, pos: g.pos, channel: g.channel, capacity: g.capacity, online: hub.isOnline(g.id) })),
  });
});

// { image (data URL | null), widthM, heightM }
api.post('/branches/:id/floorplan', auth.requireApi('branch.edit'), async (req, res) => {
  const b = await scopedBranch(req, 'branch.edit');
  const body = req.body || {};
  let image = b.floorplan;
  if (body.image !== undefined) {
    image = body.image ? String(body.image) : null;
    if (image && (!/^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(image) || image.length > 5 * 1024 * 1024)) fail(400, 'Kroki PNG/JPEG/SVG olmalı ve 4 MB\'ı geçmemeli.');
  }
  const w = Number(body.widthM), h = Number(body.heightM);
  const meta = w > 0 && h > 0 ? { widthM: w, heightM: h } : b.floorplan_meta;
  await db.query('UPDATE branches SET floorplan = $2, floorplan_meta = $3 WHERE id = $1', [b.id, image, meta ? JSON.stringify(meta) : null]);
  await audit.log(req.user, 'branch.floorplan', { entityType: 'branch', entityId: b.id, dealerId: b.dealer_id, tenantId: b.tenant_id, branchId: b.id, message: image ? 'Kroki güncellendi' : 'Kroki kaldırıldı' });
  res.json({ ok: true, meta });
});

// { devices: [{serial, x, y} | {serial, pos:null}], gateways: [{id, x, y}] }
api.post('/branches/:id/positions', auth.requireApi('device.edit'), async (req, res) => {
  const b = await scopedBranch(req, 'device.edit');
  const body = req.body || {};
  let n = 0;
  for (const d of (Array.isArray(body.devices) ? body.devices : []).slice(0, 5000)) {
    const pos = d.pos === null ? null : cleanPos(d);
    n += (await db.query('UPDATE devices SET pos = $3 WHERE id = $1 AND branch_id = $2', [norm(d.serial), b.id, pos ? JSON.stringify(pos) : null])).rowCount;
  }
  for (const g of (Array.isArray(body.gateways) ? body.gateways : []).slice(0, 100)) {
    const pos = g.pos === null ? null : cleanPos(g);
    n += (await db.query('UPDATE gateways SET pos = $3 WHERE id = $1 AND branch_id = $2', [String(g.id).toUpperCase(), b.id, pos ? JSON.stringify(pos) : null])).rowCount;
  }
  res.json({ ok: true, updated: n });
});

module.exports = { api, RMA_LABELS };
