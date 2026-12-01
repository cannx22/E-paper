// Ozel roller (rolu kopyala ve degistir) ve API anahtarlari.
//
// Ozel rol: merkez (tum bayiler), bayi (kendi firmalari) veya firma (kendi
// subeleri) tarafindan olusturulur. Rol, olusturanin seviyesinden yuksek
// olamaz ve olusturanin sahip olmadigi bir izni iceremez.
//
// API anahtari: panele giremeyen entegrasyon kullanicisi. Anahtar firmaya
// (ve istege bagli subelere) baglidir, izinleri secilir, dakikalik istek
// siniri vardir. Anahtarin kendisi sadece olusturulurken bir kez gosterilir;
// veritabaninda SHA-256 ozeti saklanir.
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const P = require('../permissions');
const { loadTenant } = require('./org');
const { fail, parseId, optionalId, cleanName } = require('./util');

const api = express.Router();
const LEVEL_ORDER = { central: 0, dealer: 1, tenant: 2, branch: 3 };

function actorLevel(u) {
  if (P.isCentral(u)) return 'central';
  if (!u.tenant_id) return 'dealer';
  return u.branch_id || u.branchRoles ? 'branch' : 'tenant';
}

function cleanPerms(actor, list) {
  const perms = [...new Set((Array.isArray(list) ? list : []).map(String))];
  for (const p of perms) {
    if (!P.PERMISSION_KEYS.includes(p)) fail(400, `Bilinmeyen izin: ${p}`);
    if (!P.can(actor, p) && actor.role !== 'super_admin') fail(403, `Sahip olmadiginiz bir izni veremezsiniz: ${p}`);
    const def = P.PERMISSIONS.find((x) => x.key === p);
    if (def.central && !P.isCentral(actor)) fail(403, `Bu izin sadece merkez rollerine verilebilir: ${p}`);
  }
  return perms;
}

function ownRole(actor, r) {
  if (r.system) return false;
  if (actor.role === 'super_admin') return true;
  if (actor.tenant_id) return Number(r.tenant_id) === Number(actor.tenant_id);
  return Number(r.dealer_id) === Number(actor.dealer_id) && !r.tenant_id;
}

// { name, description, level, permissions[], basedOn? }
api.post('/roles', auth.requireApi('role.manage'), async (req, res) => {
  const actor = req.user;
  const b = req.body || {};
  const name = cleanName(b.name, 'Rol adi', 60);
  const base = b.basedOn ? P.getRole(String(b.basedOn)) : null;
  const level = b.level || (base && base.level) || 'tenant';
  if (!P.LEVELS.includes(level)) fail(400, 'Rol seviyesi gecersiz.');
  if (LEVEL_ORDER[level] < LEVEL_ORDER[actorLevel(actor)]) fail(403, 'Kendi seviyenizden yuksek seviyede rol olusturamazsiniz.');
  if (level === 'central' && actor.role !== 'super_admin') fail(403, 'Merkez rolunu sadece merkezi yonetici olusturabilir.');
  const perms = cleanPerms(actor, b.permissions !== undefined ? b.permissions : (base ? base.permissions.filter((p) => P.can(actor, p)) : []));
  const owner = P.isCentral(actor) ? { dealer: optionalId(b.dealerId, 'Bayi'), tenant: optionalId(b.tenantId, 'Firma') } : { dealer: actor.dealer_id, tenant: actor.tenant_id || null };
  const row = await db.tx(async (c) => {
    const r = (await c.query(
      `INSERT INTO roles (code, name, description, level, system, dealer_id, tenant_id, permissions, rank)
       VALUES ('tmp_' || md5(random()::text), $1, $2, $3, FALSE, $4, $5, $6, $7) RETURNING id`,
      [name, String(b.description || '').slice(0, 300) || null, level, owner.dealer, owner.tenant, perms, P.CUSTOM_RANK[level]])).rows[0];
    return (await c.query(`UPDATE roles SET code = 'c_' || id WHERE id = $1 RETURNING *`, [r.id])).rows[0];
  });
  await P.reloadRoles();
  await audit.log(actor, 'role.created', { entityType: 'role', entityId: row.code, dealerId: owner.dealer, tenantId: owner.tenant, branchId: null, message: `${name} (${perms.length} izin)`, details: { after: { permissions: perms } } });
  res.json(row);
});

api.post('/roles/:code', auth.requireApi('role.manage'), async (req, res) => {
  const actor = req.user;
  const r = P.getRole(String(req.params.code));
  if (!r || !ownRole(actor, r)) fail(404, 'Rol bulunamadi veya sistem rolu (sistem rolleri degistirilemez; kopyalayin).');
  const b = req.body || {};
  const name = b.name !== undefined ? cleanName(b.name, 'Rol adi', 60) : r.name;
  const perms = b.permissions !== undefined ? cleanPerms(actor, b.permissions) : r.permissions;
  const description = b.description !== undefined ? String(b.description || '').slice(0, 300) || null : r.description;
  await db.query('UPDATE roles SET name = $2, description = $3, permissions = $4, updated_at = now() WHERE code = $1', [r.code, name, description, perms]);
  await P.reloadRoles();
  await audit.log(actor, 'role.updated', {
    entityType: 'role', entityId: r.code, dealerId: r.dealer_id, tenantId: r.tenant_id, branchId: null, message: name,
    details: { before: { name: r.name, permissions: r.permissions }, after: { name, permissions: perms } },
  });
  res.json({ ok: true });
});

api.delete('/roles/:code', auth.requireApi('role.manage'), async (req, res) => {
  const r = P.getRole(String(req.params.code));
  if (!r || !ownRole(req.user, r)) fail(404, 'Rol bulunamadi.');
  const used = await db.one('SELECT (SELECT count(*) FROM users WHERE role = $1) + (SELECT count(*) FROM user_branch_roles WHERE role = $1) AS n', [r.code]);
  if (Number(used.n) > 0) fail(400, `Bu rol ${used.n} kullanıcıda kullanılıyor; önce kullanıcıların rolünü değiştirin.`);
  await db.query('DELETE FROM roles WHERE code = $1', [r.code]);
  await P.reloadRoles();
  await audit.log(req.user, 'role.deleted', { entityType: 'role', entityId: r.code, dealerId: r.dealer_id, tenantId: r.tenant_id, branchId: null, message: r.name });
  res.json({ ok: true });
});

// ======================= API anahtarlari =======================
function keyView(k) {
  return {
    id: k.id, name: k.name, prefix: k.prefix, permissions: k.permissions, branchIds: k.branch_ids || [], rateLimit: k.rate_limit,
    active: k.active, expiresAt: k.expires_at, lastUsedAt: k.last_used_at, lastIp: k.last_ip, createdAt: k.created_at,
    tenantId: k.tenant_id, tenantName: k.tenant_name, dealerId: k.dealer_id, createdBy: k.created_by_name,
  };
}

const KEY_SELECT = `SELECT k.*, t.name AS tenant_name, coalesce(u.full_name, u.email) AS created_by_name
  FROM api_keys k LEFT JOIN tenants t ON t.id = k.tenant_id LEFT JOIN users u ON u.id = k.created_by`;

api.get('/api-keys', auth.requireApi('integration.manage'), async (req, res) => {
  const u = req.user;
  const params = [];
  const conds = [];
  if (!P.isCentral(u)) {
    params.push(u.dealer_id); conds.push(`k.dealer_id = $${params.length}`);
    if (u.tenant_id) { params.push(u.tenant_id); conds.push(`k.tenant_id = $${params.length}`); }
  }
  const rows = await db.many(`${KEY_SELECT} WHERE ${conds.length ? conds.join(' AND ') : 'TRUE'} ORDER BY k.id DESC`, params);
  res.json(rows.map(keyView));
});

function newKey() {
  const prefix = 'esl_' + crypto.randomBytes(4).toString('hex');
  const full = prefix + '_' + crypto.randomBytes(20).toString('hex');
  return { prefix, full, hash: auth.sha256(full) };
}

async function loadKey(req) {
  const id = parseId(req.params.id);
  const k = id && await db.one(`${KEY_SELECT} WHERE k.id = $1`, [id]);
  const u = req.user;
  if (!k || !(P.isCentral(u) || (Number(k.dealer_id) === Number(u.dealer_id) && (!u.tenant_id || Number(k.tenant_id) === Number(u.tenant_id))))) fail(404, 'API anahtari bulunamadi.');
  return k;
}

// { name, tenantId, permissions[] | role, branchIds[], rateLimit, expiresAt }
api.post('/api-keys', auth.requireApi('integration.manage'), async (req, res) => {
  const actor = req.user;
  const b = req.body || {};
  if (actor.apiKeyId) fail(403, 'API anahtari yeni anahtar olusturamaz.');
  const name = cleanName(b.name, 'Anahtar adi', 80);
  const t = await loadTenant(req, actor.tenant_id || optionalId(b.tenantId, 'Firma') || fail(400, 'Firma secilmeli.'));
  const perms = cleanPerms(actor, b.permissions !== undefined ? b.permissions : P.rolePerms(b.role || 'api_user').filter((p) => P.can(actor, p)));
  const branchIds = (Array.isArray(b.branchIds) ? b.branchIds : []).map(Number).filter(Number.isSafeInteger);
  if (branchIds.length) {
    const n = await db.one('SELECT count(*)::int AS n FROM branches WHERE id = ANY($1::bigint[]) AND tenant_id = $2', [branchIds, t.id]);
    if (n.n !== branchIds.length) fail(400, 'Subeler bu firmaya ait degil.');
  }
  const rate = Math.max(10, Math.min(10000, parseInt(b.rateLimit, 10) || 600));
  const expires = b.expiresAt ? new Date(b.expiresAt) : null;
  if (expires && Number.isNaN(expires.getTime())) fail(400, 'Bitis tarihi gecersiz.');
  const key = newKey();
  const row = await db.one(
    `INSERT INTO api_keys (dealer_id, tenant_id, name, prefix, key_hash, permissions, branch_ids, rate_limit, expires_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [t.dealer_id, t.id, name, key.prefix, key.hash, perms, branchIds.length ? branchIds : null, rate, expires, actor.id]);
  await audit.log(actor, 'apikey.created', { entityType: 'api_key', entityId: row.id, dealerId: t.dealer_id, tenantId: t.id, branchId: null, message: `${name} (${key.prefix})`, details: { after: { permissions: perms, branchIds } } });
  res.json({ ...keyView(row), key: key.full });
});

api.post('/api-keys/:id', auth.requireApi('integration.manage'), async (req, res) => {
  const k = await loadKey(req);
  const b = req.body || {};
  const name = b.name !== undefined ? cleanName(b.name, 'Anahtar adi', 80) : k.name;
  const active = b.active !== undefined ? !!b.active : k.active;
  const perms = b.permissions !== undefined ? cleanPerms(req.user, b.permissions) : k.permissions;
  const rate = b.rateLimit !== undefined ? Math.max(10, Math.min(10000, parseInt(b.rateLimit, 10) || 600)) : k.rate_limit;
  await db.query('UPDATE api_keys SET name = $2, active = $3, permissions = $4, rate_limit = $5 WHERE id = $1', [k.id, name, active, perms, rate]);
  await audit.log(req.user, active === k.active ? 'apikey.updated' : (active ? 'apikey.enabled' : 'apikey.revoked'), {
    entityType: 'api_key', entityId: k.id, dealerId: k.dealer_id, tenantId: k.tenant_id, branchId: null, message: `${name} (${k.prefix})`,
    details: { before: { permissions: k.permissions, active: k.active }, after: { permissions: perms, active } },
  });
  res.json({ ok: true });
});

// Sir rotasyonu: yeni anahtar uretilir, eskisi aninda gecersiz olur.
api.post('/api-keys/:id/rotate', auth.requireApi('integration.manage'), async (req, res) => {
  const k = await loadKey(req);
  const key = newKey();
  await db.query('UPDATE api_keys SET prefix = $2, key_hash = $3, active = TRUE WHERE id = $1', [k.id, key.prefix, key.hash]);
  await audit.log(req.user, 'apikey.rotated', { entityType: 'api_key', entityId: k.id, dealerId: k.dealer_id, tenantId: k.tenant_id, branchId: null, message: `${k.prefix} → ${key.prefix}` });
  res.json({ ok: true, key: key.full, prefix: key.prefix });
});

api.delete('/api-keys/:id', auth.requireApi('integration.manage'), async (req, res) => {
  const k = await loadKey(req);
  await db.query('DELETE FROM api_keys WHERE id = $1', [k.id]);
  await audit.log(req.user, 'apikey.deleted', { entityType: 'api_key', entityId: k.id, dealerId: k.dealer_id, tenantId: k.tenant_id, branchId: null, message: `${k.name} (${k.prefix})` });
  res.json({ ok: true });
});

module.exports = { api };
