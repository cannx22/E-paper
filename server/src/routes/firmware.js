// Firmware (OTA) surumleri ve asamali dagitim. Sadece merkez (firmware.manage).
// Gateway'ler dosyayi /fw/:id/:token adresinden (oturumsuz, belirtecle) indirir.
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const FW = require('../firmware');
const { fail, parseId, optionalId } = require('./util');

const api = express.Router();
const pages = express.Router();
const requireFw = auth.requireApi('firmware.manage');
const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}([.-][0-9A-Za-z]{1,12})?$/;

function releaseView(r) {
  return {
    id: Number(r.id), target: r.target, targetLabel: r.target === 'gateway' ? 'Gateway' : 'Etiket', modelCodes: r.model_codes || [],
    version: r.version, notes: r.notes, size: r.size, sha256: r.sha256, signature: r.signature, status: r.status,
    createdBy: r.created_by, createdAt: r.created_at, rollouts: r.rollout_count != null ? r.rollout_count : undefined,
    installed: r.installed != null ? r.installed : undefined,
  };
}

function rolloutView(r) {
  return {
    id: Number(r.id), releaseId: Number(r.release_id), version: r.version, target: r.target, scope: { ...(r.scope || {}), baseUrl: undefined },
    stagePct: r.stage_pct, status: r.status, statusLabel: FW.ROLLOUT_LABELS[r.status], rollbackReleaseId: r.rollback_release_id,
    createdBy: r.created_by, createdAt: r.created_at, finishedAt: r.finished_at,
    counts: r.counts || null,
  };
}

api.get('/firmware/public-key', requireFw, (req, res) => {
  res.type('text/plain').send(FW.publicKeyPem());
});

api.get('/firmware', requireFw, async (req, res) => {
  const rows = await db.many(
    `SELECT r.id, r.target, r.model_codes, r.version, r.notes, r.size, r.sha256, r.signature, r.status, r.created_by, r.created_at,
            (SELECT count(*)::int FROM firmware_rollouts ro WHERE ro.release_id = r.id) AS rollout_count,
            CASE WHEN r.target = 'gateway' THEN (SELECT count(*)::int FROM gateways g WHERE g.fw_version = r.version)
                 ELSE (SELECT count(*)::int FROM devices d WHERE d.fw_version = r.version) END AS installed
       FROM firmware_releases r ORDER BY r.target, r.created_at DESC`);
  const versions = {
    gateway: await db.many(`SELECT COALESCE(fw_version, '?') AS v, count(*)::int AS n FROM gateways WHERE state <> 'pending' GROUP BY 1 ORDER BY 1`),
    esl: await db.many(`SELECT COALESCE(fw_version, '?') AS v, count(*)::int AS n FROM devices GROUP BY 1 ORDER BY 1`),
  };
  res.json({ releases: rows.map(releaseView), versions });
});

// { target, version, notes, modelCodes, file (base64) }
api.post('/firmware', requireFw, async (req, res) => {
  const b = req.body || {};
  const target = b.target === 'esl' ? 'esl' : b.target === 'gateway' ? 'gateway' : fail(400, 'Hedef gateway veya etiket olmalı.');
  const version = String(b.version || '').trim();
  if (!VERSION_RE.test(version)) fail(400, 'Sürüm 1.2.3 biçiminde olmalı.');
  const file = Buffer.from(String(b.file || ''), 'base64');
  if (file.length < 256) fail(400, 'Firmware dosyası boş veya çok küçük.');
  if (file.length > 4 * 1024 * 1024) fail(400, 'Firmware dosyası en fazla 4 MB olabilir.');
  // ESP32 uygulama imaji 0xE9 sihirli baytiyla baslar.
  if (target === 'gateway' && file[0] !== 0xe9) fail(400, 'Bu bir ESP32 uygulama imajı (.bin) değil.');
  const sha256 = crypto.createHash('sha256').update(file).digest('hex');
  const signature = FW.sign(file);
  const modelCodes = Array.isArray(b.modelCodes) ? b.modelCodes.map((x) => String(x).trim().toUpperCase()).filter(Boolean).slice(0, 50) : null;
  try {
    const row = await db.one(
      `INSERT INTO firmware_releases (target, model_codes, version, notes, file, size, sha256, signature, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, target, model_codes, version, notes, size, sha256, signature, status, created_by, created_at`,
      [target, modelCodes && modelCodes.length ? modelCodes : null, version, String(b.notes || '').slice(0, 4000) || null, file, file.length, sha256, signature, req.user.username]);
    await audit.log(req.user, 'firmware.uploaded', { entityType: 'firmware', entityId: row.id, dealerId: null, message: `${row.target === 'gateway' ? 'Gateway' : 'Etiket'} ${version} (${Math.round(file.length / 1024)} KB)` });
    res.json(releaseView(row));
  } catch (err) {
    if (err.code === '23505') fail(400, 'Bu sürüm zaten yüklü.');
    throw err;
  }
});

api.post('/firmware/:id/status', requireFw, async (req, res) => {
  const status = String((req.body || {}).status || '');
  if (!['draft', 'published', 'withdrawn'].includes(status)) fail(400, 'Geçersiz durum.');
  const row = await db.one('UPDATE firmware_releases SET status = $2 WHERE id = $1 RETURNING id, version, target', [parseId(req.params.id), status]);
  if (!row) fail(404, 'Sürüm bulunamadı.');
  await audit.log(req.user, 'firmware.status', { entityType: 'firmware', entityId: row.id, dealerId: null, message: `${row.version}: ${status}` });
  res.json({ ok: true });
});

api.delete('/firmware/:id', requireFw, async (req, res) => {
  const id = parseId(req.params.id);
  if (await db.one(`SELECT 1 FROM firmware_rollouts WHERE release_id = $1 AND status IN ('running', 'paused')`, [id])) fail(409, 'Süren bir dağıtımda kullanılıyor.');
  const row = await db.one('DELETE FROM firmware_releases WHERE id = $1 RETURNING version', [id]);
  if (!row) fail(404, 'Sürüm bulunamadı.');
  await audit.log(req.user, 'firmware.deleted', { entityType: 'firmware', entityId: id, dealerId: null, message: row.version });
  res.json({ ok: true });
});

// Hedef onizleme: { releaseId, scope }
api.post('/firmware/preview', requireFw, async (req, res) => {
  const rel = await db.one('SELECT * FROM firmware_releases WHERE id = $1', [optionalId(req.body.releaseId, 'Sürüm')]);
  if (!rel) fail(404, 'Sürüm bulunamadı.');
  const t = await FW.findTargets(rel, cleanScope(req.body.scope));
  res.json({ total: t.length, sample: t.slice(0, 50) });
});

function cleanScope(s = {}) {
  return {
    dealerId: optionalId(s.dealerId, 'Bayi'), tenantId: optionalId(s.tenantId, 'Firma'), branchId: optionalId(s.branchId, 'Şube'),
    gatewayIds: Array.isArray(s.gatewayIds) ? s.gatewayIds.map((x) => String(x).toUpperCase()).filter((x) => /^[0-9A-F]{12}$/.test(x)) : undefined,
    serials: Array.isArray(s.serials) ? s.serials.map(String).filter((x) => /^\d{8}$/.test(x)) : undefined,
  };
}

const SELECT_RO = `SELECT ro.*, r.version, r.target,
    (SELECT jsonb_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM firmware_rollout_targets t WHERE t.rollout_id = ro.id GROUP BY status) x) AS counts
  FROM firmware_rollouts ro JOIN firmware_releases r ON r.id = ro.release_id`;

api.get('/firmware/rollouts', requireFw, async (req, res) => {
  res.json((await db.many(`${SELECT_RO} ORDER BY ro.id DESC LIMIT 200`)).map(rolloutView));
});

api.get('/firmware/rollouts/:id', requireFw, async (req, res) => {
  const ro = await db.one(`${SELECT_RO} WHERE ro.id = $1`, [parseId(req.params.id)]);
  if (!ro) fail(404, 'Dağıtım bulunamadı.');
  const targets = await db.many(
    `SELECT t.*, COALESCE(g.name, d.name) AS name FROM firmware_rollout_targets t
       LEFT JOIN gateways g ON g.id = t.target_id LEFT JOIN devices d ON d.id = t.target_id
      WHERE t.rollout_id = $1 ORDER BY t.updated_at DESC, t.target_id LIMIT 2000`, [ro.id]);
  res.json({ ...rolloutView(ro), targets: targets.map((t) => ({ id: t.target_id, name: t.name, status: t.status, statusLabel: FW.TARGET_LABELS[t.status], fromVersion: t.from_version, message: t.message, updatedAt: t.updated_at })) });
});

// { releaseId, scope, stagePct }
api.post('/firmware/rollouts', requireFw, async (req, res) => {
  const b = req.body || {};
  const rel = await db.one('SELECT * FROM firmware_releases WHERE id = $1', [optionalId(b.releaseId, 'Sürüm')]);
  if (!rel) fail(404, 'Sürüm bulunamadı.');
  if (rel.status !== 'published') fail(400, 'Önce sürümü yayınlayın (taslak/geri çekilmiş sürüm dağıtılamaz).');
  if (!FW.verify(rel.file, rel.signature)) fail(500, 'Sürümün imzası doğrulanamadı; imza anahtarı değişmiş olabilir. Sürümü yeniden yükleyin.');
  const stagePct = Math.max(1, Math.min(100, parseInt(b.stagePct, 10) || 5));
  const scope = cleanScope(b.scope);
  const prev = await db.one(
    `SELECT id, version FROM firmware_releases WHERE target = $1 AND status = 'published' AND id <> $2 ORDER BY created_at DESC`, [rel.target, rel.id]);
  scope.rollbackReleaseId = optionalId(b.rollbackReleaseId, 'Geri alma sürümü') || (prev && FW.cmpVersion(prev.version, rel.version) < 0 ? prev.id : null);
  const ro = await FW.createRollout(rel, scope, stagePct, req.user, auth.publicBase(req));
  await audit.log(req.user, 'firmware.rollout_started', { entityType: 'firmware', entityId: ro.id, dealerId: null, message: `${rel.version}: %${stagePct} aşama`, details: { scope } });
  res.json(rolloutView(await db.one(`${SELECT_RO} WHERE ro.id = $1`, [ro.id])));
});

// { action: advance (stagePct) | pause | resume | cancel | rollback }
api.post('/firmware/rollouts/:id/:action', requireFw, async (req, res) => {
  const ro = await db.one(`${SELECT_RO} WHERE ro.id = $1`, [parseId(req.params.id)]);
  if (!ro) fail(404, 'Dağıtım bulunamadı.');
  const action = req.params.action;
  let message = '';
  if (action === 'advance') {
    const pct = Math.max(ro.stage_pct, Math.min(100, parseInt((req.body || {}).stagePct, 10) || (ro.stage_pct < 25 ? 25 : 100)));
    await db.query(`UPDATE firmware_rollouts SET stage_pct = $2, status = CASE WHEN status = 'paused' THEN 'running' ELSE status END WHERE id = $1`, [ro.id, pct]);
    message = `%${pct} aşamaya geçildi`;
  } else if (action === 'pause' || action === 'resume') {
    await db.query('UPDATE firmware_rollouts SET status = $2 WHERE id = $1 AND status IN (\'running\', \'paused\')', [ro.id, action === 'pause' ? 'paused' : 'running']);
    message = action === 'pause' ? 'Duraklatıldı' : 'Devam ettirildi';
  } else if (action === 'cancel') {
    await db.query(`UPDATE firmware_rollouts SET status = 'cancelled', finished_at = now() WHERE id = $1`, [ro.id]);
    await db.query(`UPDATE firmware_rollout_targets SET status = 'skipped', message = 'Dağıtım iptal edildi', updated_at = now() WHERE rollout_id = $1 AND status = 'pending'`, [ro.id]);
    message = 'İptal edildi';
  } else if (action === 'retry') {
    await db.query(`UPDATE firmware_rollout_targets SET status = 'pending', message = NULL, updated_at = now() WHERE rollout_id = $1 AND status = 'failed'`, [ro.id]);
    await db.query(`UPDATE firmware_rollouts SET status = 'running', finished_at = NULL WHERE id = $1`, [ro.id]);
    message = 'Hatalı hedefler yeniden denenecek';
  } else if (action === 'rollback') {
    const rid = optionalId((req.body || {}).releaseId, 'Sürüm') || ro.rollback_release_id;
    if (!rid) fail(400, 'Geri alınacak önceki sürüm yok; bir sürüm seçin.');
    const rel = await db.one('SELECT * FROM firmware_releases WHERE id = $1', [rid]);
    if (!rel || rel.target !== ro.target) fail(400, 'Geri alma sürümü bulunamadı.');
    const done = (await db.many(`SELECT target_id FROM firmware_rollout_targets WHERE rollout_id = $1 AND status IN ('success', 'sent', 'downloading', 'failed')`, [ro.id])).map((t) => t.target_id);
    await db.query(`UPDATE firmware_rollouts SET status = 'rolled_back', finished_at = now() WHERE id = $1`, [ro.id]);
    await db.query(`UPDATE firmware_rollout_targets SET status = 'skipped', message = 'Geri alındı', updated_at = now() WHERE rollout_id = $1 AND status = 'pending'`, [ro.id]);
    if (done.length) {
      const scope = ro.target === 'gateway' ? { gatewayIds: done } : { serials: done };
      const nro = await FW.createRollout(rel, scope, 100, req.user, auth.publicBase(req));
      message = `${rel.version} sürümüne geri dönülüyor (${done.length} hedef, dağıtım #${nro.id})`;
    } else {
      message = 'Henüz güncellenen hedef yoktu; dağıtım durduruldu';
    }
  } else {
    fail(400, 'Bilinmeyen işlem.');
  }
  await FW.runStage(ro.id);
  await audit.log(req.user, 'firmware.rollout_' + action, { entityType: 'firmware', entityId: ro.id, dealerId: null, message: `${ro.version}: ${message}` });
  res.json({ ok: true, message, rollout: rolloutView(await db.one(`${SELECT_RO} WHERE ro.id = $1`, [ro.id])) });
});

// Gateway indirme adresi (oturumsuz; belirtec hedefe ozel ve 1 saat gecerli).
pages.get('/fw/:id/:token', async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const target = FW.checkToken(id, req.params.token);
  if (!target) return res.status(403).type('text').send('HATA: Gecersiz veya suresi dolmus indirme belirteci.');
  const r = await db.one('SELECT file, sha256, version FROM firmware_releases WHERE id = $1', [id]);
  if (!r) return res.status(404).type('text').send('HATA: Bulunamadi.');
  res.set('Content-Type', 'application/octet-stream');
  res.set('Content-Length', String(r.file.length));
  res.set('X-Firmware-Version', r.version);
  res.set('X-Firmware-Sha256', r.sha256);
  res.set('Cache-Control', 'no-store');
  res.end(r.file);
});

module.exports = { api, pages };
