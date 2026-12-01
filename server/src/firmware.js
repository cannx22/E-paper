// Firmware (OTA) yonetimi: gateway (ESP32) ve etiket (ESL) yazilimlari.
//
// Guvenlik:
//   - Her surum yuklenirken SHA-256 ozeti alinir ve ECDSA P-256 ile imzalanir.
//     Imza anahtari FW_SIGN_KEY (PEM) ortam degiskeninden ya da yoksa DATA_DIR
//     altinda bir kez uretilen fw-sign.pem dosyasindan gelir. Acik anahtar
//     (GET /api/firmware/public-key) gateway firmware'ine gomulur; gateway
//     indirdigi dosyanin ozetini ve imzasini dogrulamadan yazmaz.
//   - Indirme adresi kisa omurlu, hedefe ozel HMAC belirteci tasir (/fw/...).
//
// Asamali dagitim (rollout):
//   - Hedefler (gateway / etiket) olusturulurken belirlenir; stage_pct kadari
//     gonderilir (or. %5 -> %25 -> %100, "ilerlet" ile).
//   - Hata orani %20'yi gecerse (en az 3 hata) dagitim otomatik duraklar.
//   - Geri alma: basarili hedeflere onceki surum ayni yolla gonderilir.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const hub = require('./gateways');
const audit = require('./audit');

let signKey = null;
function loadSignKey() {
  if (signKey) return signKey;
  if (process.env.FW_SIGN_KEY) {
    signKey = crypto.createPrivateKey(process.env.FW_SIGN_KEY.replace(/\\n/g, '\n'));
    return signKey;
  }
  const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  const file = path.join(dir, 'fw-sign.pem');
  try {
    signKey = crypto.createPrivateKey(fs.readFileSync(file, 'utf8'));
  } catch {
    fs.mkdirSync(dir, { recursive: true });
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    signKey = privateKey;
    console.log(`Firmware imza anahtari uretildi: ${file} (yedekleyin; FW_SIGN_KEY ile de verilebilir)`);
  }
  return signKey;
}

function publicKeyPem() {
  return crypto.createPublicKey(loadSignKey()).export({ type: 'spki', format: 'pem' });
}

// Imza: SHA-256 ozeti uzerine ECDSA (DER, base64). mbedtls_pk_verify ile dogrulanir.
function sign(buf) {
  const s = crypto.createSign('SHA256');
  s.update(buf);
  return s.sign(loadSignKey()).toString('base64');
}
function verify(buf, sigB64) {
  const v = crypto.createVerify('SHA256');
  v.update(buf);
  return v.verify(crypto.createPublicKey(loadSignKey()), Buffer.from(sigB64, 'base64'));
}

function cmpVersion(a, b) {
  const pa = String(a || '0').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

// ---- Indirme belirteci ----
function tokenKey() {
  return crypto.createHash('sha256').update('fw-token:' + loadSignKey().export({ type: 'pkcs8', format: 'pem' })).digest();
}
function downloadToken(releaseId, targetId, ttlS = 3600) {
  const exp = Math.floor(Date.now() / 1000) + ttlS;
  const mac = crypto.createHmac('sha256', tokenKey()).update(`${releaseId}:${targetId}:${exp}`).digest('hex').slice(0, 32);
  return `${exp}.${targetId}.${mac}`;
}
function checkToken(releaseId, token) {
  const m = /^(\d+)\.([0-9A-Za-z]+)\.([0-9a-f]{32})$/.exec(String(token || ''));
  if (!m) return null;
  if (Number(m[1]) < Date.now() / 1000) return null;
  const mac = crypto.createHmac('sha256', tokenKey()).update(`${releaseId}:${m[2]}:${m[1]}`).digest('hex').slice(0, 32);
  if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(m[3]))) return null;
  return m[2];
}

// ---- Dagitim ----
const TARGET_LABELS = { pending: 'Bekliyor', sent: 'Gönderildi', downloading: 'İndiriliyor', success: 'Başarılı', failed: 'Hata', skipped: 'Atlandı' };
const ROLLOUT_LABELS = { running: 'Sürüyor', paused: 'Duraklatıldı', completed: 'Tamamlandı', rolled_back: 'Geri alındı', cancelled: 'İptal' };

// scope: {dealerId, tenantId, branchId, gatewayIds, serials}
async function findTargets(release, scope) {
  const params = [];
  const conds = [];
  const add = (sql, v) => { params.push(v); conds.push(sql.replace('$?', '$' + params.length)); };
  if (release.target === 'gateway') {
    conds.push("g.state = 'active'");
    if (scope.dealerId) add('g.dealer_id = $?', scope.dealerId);
    if (scope.tenantId) add('g.tenant_id = $?', scope.tenantId);
    if (scope.branchId) add('g.branch_id = $?', scope.branchId);
    if (Array.isArray(scope.gatewayIds) && scope.gatewayIds.length) add('g.id = ANY($?)', scope.gatewayIds);
    const rows = await db.many(`SELECT g.id, g.fw_version FROM gateways g WHERE ${conds.join(' AND ')} ORDER BY g.id`, params);
    return rows.filter((r) => cmpVersion(r.fw_version, release.version) !== 0).map((r) => ({ id: r.id, from: r.fw_version }));
  }
  conds.push("dv.state = 'active'", 'dv.gateway_id IS NOT NULL');
  if (scope.dealerId) add('dv.dealer_id = $?', scope.dealerId);
  if (scope.tenantId) add('dv.tenant_id = $?', scope.tenantId);
  if (scope.branchId) add('dv.branch_id = $?', scope.branchId);
  if (Array.isArray(scope.gatewayIds) && scope.gatewayIds.length) add('dv.gateway_id = ANY($?)', scope.gatewayIds);
  if (Array.isArray(scope.serials) && scope.serials.length) add('dv.id = ANY($?)', scope.serials);
  if (Array.isArray(release.model_codes) && release.model_codes.length) add('m.code = ANY($?)', release.model_codes);
  const rows = await db.many(`SELECT dv.id, dv.fw_version FROM devices dv LEFT JOIN screen_models m ON m.id = dv.model_id WHERE ${conds.join(' AND ')} ORDER BY dv.id LIMIT 50000`, params);
  return rows.filter((r) => cmpVersion(r.fw_version, release.version) !== 0).map((r) => ({ id: r.id, from: r.fw_version }));
}

async function createRollout(release, scope, stagePct, user, baseUrl) {
  const targets = await findTargets(release, scope);
  const ro = await db.tx(async (c) => {
    const r = (await c.query(
      `INSERT INTO firmware_rollouts (release_id, scope, stage_pct, rollback_release_id, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [release.id, JSON.stringify({ ...scope, baseUrl }), stagePct, scope.rollbackReleaseId || null, user ? user.username : 'sistem'])).rows[0];
    if (targets.length) {
      await c.query(
        `INSERT INTO firmware_rollout_targets (rollout_id, target_id, from_version) SELECT $1, t.id, t.f FROM unnest($2::text[], $3::text[]) AS t(id, f)`,
        [r.id, targets.map((t) => t.id), targets.map((t) => t.from || null)]);
    }
    return r;
  });
  await runStage(ro.id);
  return ro;
}

function otaPayload(release, rollout, targetId, extra = {}) {
  const base = (rollout.scope && rollout.scope.baseUrl) || process.env.PUBLIC_URL || '';
  return {
    reqId: `R${rollout.id}:${targetId}`, target: release.target, version: release.version,
    url: `${base}/fw/${release.id}/${downloadToken(release.id, targetId)}`,
    size: release.size, sha256: release.sha256, signature: release.signature, ...extra,
  };
}

// Asamanin izin verdigi kadar hedefe gonder; cevrimdisi hedefler bekler.
async function runStage(rolloutId) {
  const ro = await db.one('SELECT * FROM firmware_rollouts WHERE id = $1', [rolloutId]);
  if (!ro || ro.status !== 'running') return;
  const release = await db.one('SELECT id, target, version, size, sha256, signature, model_codes FROM firmware_releases WHERE id = $1', [ro.release_id]);
  const counts = await db.one(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE status <> 'pending')::int AS started,
            count(*) FILTER (WHERE status IN ('success', 'failed', 'skipped'))::int AS done
       FROM firmware_rollout_targets WHERE rollout_id = $1`, [ro.id]);
  if (counts.total === 0 || (ro.stage_pct >= 100 && counts.done === counts.total)) {
    await db.query(`UPDATE firmware_rollouts SET status = 'completed', finished_at = now() WHERE id = $1`, [ro.id]);
    return;
  }
  const allowed = Math.ceil((counts.total * ro.stage_pct) / 100);
  let room = allowed - counts.started;
  // Gonderilmis ama gateway'e ulasmamis (cevrimdisi kalmis) hedefler de tekrar denenir.
  const pending = await db.many(
    `SELECT target_id, status FROM firmware_rollout_targets WHERE rollout_id = $1 AND (status = 'pending' OR (status = 'sent' AND updated_at < now() - interval '15 minutes'))
      ORDER BY status DESC, target_id LIMIT 500`, [ro.id]);
  for (const t of pending) {
    if (t.status === 'pending' && room <= 0) continue;
    let gwId = t.target_id;
    const extra = {};
    if (release.target === 'esl') {
      const dv = await db.one('SELECT gateway_id FROM devices WHERE id = $1', [t.target_id]);
      if (!dv || !dv.gateway_id) {
        await setTarget(ro.id, t.target_id, 'skipped', 'Etiketin gateway\'i yok');
        continue;
      }
      gwId = dv.gateway_id;
      extra.serial = t.target_id;
    }
    if (!hub.isOnline(gwId)) continue;
    const info = hub.connectionInfo(gwId);
    if (info && !hub.fwAtLeast(info.fw, hub.CMD_MIN_FW)) {
      await setTarget(ro.id, t.target_id, 'skipped', `Gateway firmware'i OTA desteklemiyor (${info.fw})`);
      continue;
    }
    if (hub.sendOta(gwId, otaPayload(release, ro, t.target_id, extra))) {
      await setTarget(ro.id, t.target_id, 'sent', null);
      if (t.status === 'pending') room--;
    }
  }
}

async function setTarget(rolloutId, targetId, status, message) {
  await db.query('UPDATE firmware_rollout_targets SET status = $3, message = $4, updated_at = now() WHERE rollout_id = $1 AND target_id = $2',
    [rolloutId, targetId, status, message]);
}

// Hata orani esigi: en az 3 hata ve %20'den fazla ise duraklat.
async function checkHealth(rolloutId) {
  const c = await db.one(
    `SELECT count(*) FILTER (WHERE status = 'failed')::int AS failed, count(*) FILTER (WHERE status = 'success')::int AS ok,
            count(*)::int AS total, count(*) FILTER (WHERE status IN ('success', 'failed', 'skipped'))::int AS done
       FROM firmware_rollout_targets WHERE rollout_id = $1`, [rolloutId]);
  const ro = await db.one('SELECT * FROM firmware_rollouts WHERE id = $1', [rolloutId]);
  if (!ro || ro.status !== 'running') return;
  if (c.failed >= 3 && c.failed / Math.max(1, c.failed + c.ok) > 0.2) {
    await db.query(`UPDATE firmware_rollouts SET status = 'paused' WHERE id = $1`, [rolloutId]);
    await audit.log(null, 'firmware.rollout_paused', { username: 'sistem', entityType: 'firmware', entityId: rolloutId, message: `Hata oranı yüksek (${c.failed}/${c.failed + c.ok}); dağıtım otomatik durduruldu`, success: false });
    return;
  }
  if (ro.stage_pct >= 100 && c.done === c.total) {
    await db.query(`UPDATE firmware_rollouts SET status = 'completed', finished_at = now() WHERE id = $1`, [rolloutId]);
  }
}

async function onOtaStatus(gatewayId, s) {
  const m = /^R(\d+):(\w+)$/.exec(s.reqId || '');
  if (!m) return;
  const [, rid, targetId] = m;
  const map = { downloading: 'downloading', verifying: 'downloading', flashing: 'downloading', success: 'success', failed: 'failed' };
  const status = map[s.status];
  if (!status) return;
  // Gateway basarisi asil olarak yeni surumle yeniden baglaninca kesinlesir.
  const rel = await db.one('SELECT r.target, r.version FROM firmware_rollouts ro JOIN firmware_releases r ON r.id = ro.release_id WHERE ro.id = $1', [rid]);
  if (!rel) return;
  const st = rel.target === 'gateway' && status === 'success' ? 'downloading' : status;
  await setTarget(rid, targetId, st, s.message || (s.progress ? `%${s.progress}` : null));
  if (rel.target === 'esl' && status === 'success') await db.query('UPDATE devices SET fw_version = $2 WHERE id = $1', [targetId, rel.version]);
  await checkHealth(Number(rid));
}

async function onGatewayOnline(gatewayId) {
  const info = hub.connectionInfo(gatewayId);
  if (info) {
    const rows = await db.many(
      `SELECT t.rollout_id, r.version FROM firmware_rollout_targets t
         JOIN firmware_rollouts ro ON ro.id = t.rollout_id JOIN firmware_releases r ON r.id = ro.release_id
        WHERE t.target_id = $1 AND r.target = 'gateway' AND t.status IN ('sent', 'downloading')`, [gatewayId]);
    for (const r of rows) {
      const ok = cmpVersion(info.fw, r.version) === 0;
      await setTarget(r.rollout_id, gatewayId, ok ? 'success' : 'failed', ok ? `${r.version} ile bağlandı` : `Yeniden bağlandı ama sürüm ${info.fw || '?'} (beklenen ${r.version})`);
      await checkHealth(r.rollout_id);
    }
  }
  const running = await db.many(`SELECT id FROM firmware_rollouts WHERE status = 'running'`);
  for (const r of running) await runStage(r.id);
}

let timer = null;
function start() {
  hub.events.on('ota_status', (id, s) => onOtaStatus(id, s).catch((err) => console.error('[ota] durum islenemedi:', err.message)));
  hub.events.on('online', (id) => setTimeout(() => onGatewayOnline(id).catch((err) => console.error('[ota]', err.message)), 2000));
  timer = setInterval(async () => {
    try {
      for (const r of await db.many(`SELECT id FROM firmware_rollouts WHERE status = 'running'`)) await runStage(r.id);
    } catch (err) {
      console.error('[ota] tick:', err.message);
    }
  }, 60 * 1000);
  timer.unref();
}

module.exports = {
  TARGET_LABELS, ROLLOUT_LABELS, loadSignKey, publicKeyPem, sign, verify, cmpVersion, downloadToken, checkToken,
  findTargets, createRollout, runStage, setTarget, checkHealth, onOtaStatus, onGatewayOnline, start,
};
