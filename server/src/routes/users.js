// Kullanici yonetimi (kapsam ve rol hiyerarsisine gore). Giris kimligi
// e-postadir. Hesap iki yolla acilir: yonetici sifre belirler (veya sistem
// uretir) ya da kullaniciya e-postayla davet gider ve sifresini kendisi
// belirler. Rol, kullanicinin yerlesimiyle birlikte atanir; bir kullaniciya
// sube bazli farkli roller de verilebilir (A subesinde mudur, B'de denetci).
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const P = require('../permissions');
const { sendInvite } = require('./org');
const { fail, parseId, optionalId } = require('./util');

const api = express.Router();
const requireView = auth.requireApi('user.view');

const USER_SELECT = `
  SELECT u.id, u.username, u.email, u.full_name, u.phone, u.title, u.notes, u.role,
         u.dealer_id, d.name AS dealer_name, u.tenant_id, t.name AS tenant_name, u.branch_id, b.name AS branch_name,
         u.active, u.must_change_password, u.locked_until, u.failed_login_count, u.totp_enabled, u.allowed_ips, u.invited_at,
         u.created_at, u.last_login_at, u.password_changed_at, u.language,
         cb.full_name AS created_by_name, cb.email AS created_by_email,
         (SELECT count(*)::int FROM sessions s WHERE s.user_id = u.id AND NOT s.pending_2fa) AS session_count,
         (SELECT coalesce(json_agg(json_build_object('branchId', ubr.branch_id, 'branchName', bb.name, 'role', ubr.role) ORDER BY bb.name), '[]')
            FROM user_branch_roles ubr JOIN branches bb ON bb.id = ubr.branch_id WHERE ubr.user_id = u.id) AS branch_roles
    FROM users u
    LEFT JOIN dealers d ON d.id = u.dealer_id
    LEFT JOIN tenants t ON t.id = u.tenant_id
    LEFT JOIN branches b ON b.id = u.branch_id
    LEFT JOIN users cb ON cb.id = u.created_by`;

function view(u) {
  const out = {
    ...u,
    login: u.email || u.username,
    role_label: P.roleLabel(u.role),
    role_level: P.roleLevel(u.role),
    locked: !!(u.locked_until && new Date(u.locked_until) > new Date()),
    invite_pending: !!u.invited_at,
    branch_roles: (u.branch_roles || []).map((r) => ({ ...r, roleLabel: P.roleLabel(r.role) })),
  };
  return out;
}

function text(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max) || null;
}

// Sifre: istekte verilmisse kurala uygun olmali; generate=true ise sistem uretir;
// invite=true ise sifre yok, davet baglantisi gider.
async function resolvePassword(body) {
  if (body.invite) return { password: null, generated: false, invite: true };
  if (body.generate) return { password: auth.generatePassword(), generated: true };
  const password = String(body.password || '');
  const policy = await auth.checkPasswordPolicy(password);
  if (policy) fail(400, policy);
  return { password, generated: false };
}

// Rol + kapsam: olusturan kullanicinin kapsamina gore bayi/firma/sube zorlanir.
function placementFor(actor, body, current = {}) {
  const role = String(body.role ?? current.role ?? '');
  const level = P.roleLevel(role);
  let dealerId = P.isCentral(actor)
    ? (body.dealerId !== undefined ? optionalId(body.dealerId, 'Bayi') : current.dealer_id ?? null)
    : actor.dealer_id;
  let tenantId = actor.tenant_id
    || (body.tenantId !== undefined ? optionalId(body.tenantId, 'Firma') : current.tenant_id ?? null);
  let branchId = actor.branch_id
    || (body.branchId !== undefined ? optionalId(body.branchId, 'Sube') : current.branch_id ?? null);
  let branchRoles = body.branchRoles !== undefined
    ? (Array.isArray(body.branchRoles) ? body.branchRoles : []).map((r) => ({ branch_id: optionalId(r.branchId, 'Sube'), role: String(r.role || '') })).filter((r) => r.branch_id && r.role)
    : (current.branch_roles || []).map((r) => ({ branch_id: r.branchId, role: r.role }));
  if (level === 'central') { dealerId = null; tenantId = null; branchId = null; branchRoles = []; }
  if (level === 'dealer') { tenantId = null; branchId = null; branchRoles = []; }
  if (branchId) branchRoles = [];
  // Kisitli kullanici sadece kendi subelerinde rol verebilir.
  const allowed = P.allowedBranches(actor);
  if (allowed && branchRoles.some((r) => !allowed.includes(Number(r.branch_id)))) fail(403, 'Sadece kendi subelerinizde rol atayabilirsiniz.');
  if (allowed && !branchId && !branchRoles.length && level !== 'dealer' && level !== 'central') {
    if (allowed.length === 1) branchId = allowed[0];
    else branchRoles = allowed.map((b) => ({ branch_id: b, role }));
  }
  return { role, dealerId, tenantId, branchId, branchRoles };
}

async function validatePlacement({ dealerId, tenantId, branchId, branchRoles }) {
  if (dealerId && !(await db.one('SELECT id FROM dealers WHERE id = $1', [dealerId]))) fail(404, 'Bayi bulunamadi.');
  if (tenantId && !(await db.one('SELECT id FROM tenants WHERE id = $1 AND dealer_id = $2', [tenantId, dealerId]))) fail(400, 'Secilen firma bu bayiye ait degil.');
  const ids = [branchId, ...branchRoles.map((r) => r.branch_id)].filter(Boolean);
  if (ids.length) {
    const n = await db.one('SELECT count(*)::int AS n FROM branches WHERE id = ANY($1::bigint[]) AND tenant_id = $2', [ids, tenantId]);
    if (n.n !== new Set(ids.map(Number)).size) fail(400, 'Secilen sube bu firmaya ait degil.');
  }
}

async function saveBranchRoles(c, userId, branchRoles) {
  await c.query('DELETE FROM user_branch_roles WHERE user_id = $1', [userId]);
  for (const r of branchRoles) {
    await c.query('INSERT INTO user_branch_roles (user_id, branch_id, role) VALUES ($1, $2, $3)', [userId, r.branch_id, r.role]);
  }
}

function allowedIps(v) {
  if (v === undefined) return undefined;
  const s = String(v || '').trim();
  if (!s) return null;
  const parts = s.split(/[,\s]+/).filter(Boolean);
  const valid = (p) => {
    const [ip, bits] = p.split('/');
    if (!require('net').isIP(ip)) return false;
    return bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (ip.includes(':') ? 128 : 32));
  };
  if (parts.some((p) => !valid(p))) fail(400, 'IP listesi gecersiz (ornek: 85.1.2.3, 10.0.0.0/8).');
  return parts.join(', ').slice(0, 500);
}

api.get('/users', requireView, async (req, res) => {
  const params = [];
  const conds = [P.scopeSql(req.user, 'u', params)];
  // Sube bazli rollere sahip kullanicilar da (branch_id NULL) kapsamdaki subelerde listelenir.
  const allowed = P.allowedBranches(req.user);
  if (allowed && !P.isCentral(req.user)) {
    conds[0] = conds[0].replace(/ AND u\.branch_id = ANY\(\$(\d+)::bigint\[\]\)/, (m, n) =>
      ` AND (u.branch_id = ANY($${n}::bigint[]) OR EXISTS (SELECT 1 FROM user_branch_roles x WHERE x.user_id = u.id AND x.branch_id = ANY($${n}::bigint[])))`);
  }
  const dealerId = optionalId(req.query.dealerId, 'Bayi');
  if (dealerId) { params.push(dealerId); conds.push(`u.dealer_id = $${params.length}`); }
  const tenantId = optionalId(req.query.tenantId, 'Firma');
  if (tenantId) { params.push(tenantId); conds.push(`u.tenant_id = $${params.length}`); }
  const branchId = optionalId(req.query.branchId, 'Sube');
  if (branchId) { params.push(branchId); conds.push(`(u.branch_id = $${params.length} OR EXISTS (SELECT 1 FROM user_branch_roles x WHERE x.user_id = u.id AND x.branch_id = $${params.length}))`); }
  if (req.query.central === '1') conds.push('u.dealer_id IS NULL');
  if (req.query.dealerLevel === '1') conds.push('u.dealer_id IS NOT NULL AND u.tenant_id IS NULL');
  const rows = await db.many(`${USER_SELECT} WHERE ${conds.join(' AND ')} ORDER BY d.name NULLS FIRST, t.name NULLS FIRST, b.name NULLS FIRST, lower(coalesce(u.full_name, u.email, u.username))`, params);
  res.json(rows.map(view));
});

async function loadTargetUser(req, action) {
  const id = parseId(req.params.id);
  const target = id && await db.one(`${USER_SELECT} WHERE u.id = $1`, [id]);
  if (!target) fail(404, 'Kullanici bulunamadi.');
  const u = req.user;
  const allowed = P.allowedBranches(u);
  const visible = P.isCentral(u) || (Number(target.dealer_id) === Number(u.dealer_id)
    && (!u.tenant_id || Number(target.tenant_id) === Number(u.tenant_id))
    && (!allowed || allowed.includes(Number(target.branch_id)) || (target.branch_roles || []).some((r) => allowed.includes(Number(r.branchId)))));
  if (!visible) fail(404, 'Kullanici bulunamadi.');
  if (action) {
    if (!P.can(u, action)) fail(403, 'Bu islem icin yetkiniz yok.');
    const denied = P.checkUserManagement(u, target.role, target.dealer_id, target.branch_id, target.tenant_id,
      (target.branch_roles || []).map((r) => ({ branch_id: r.branchId, role: r.role })));
    if (denied) fail(403, denied);
  }
  return target;
}

api.get('/users/:id', requireView, async (req, res) => {
  res.json(view(await loadTargetUser(req)));
});

api.post('/users', auth.requireApi('user.create'), async (req, res) => {
  const actor = req.user;
  const b = req.body;
  const email = auth.normalizeEmail(b.email);
  if (!auth.EMAIL_RE.test(email)) fail(400, 'Gecerli bir e-posta adresi girin (giris e-posta ile yapilir).');
  const pl = placementFor(actor, b);
  const denied = P.checkUserManagement(actor, pl.role, pl.dealerId, pl.branchId, pl.tenantId, pl.branchRoles);
  if (denied) fail(403, denied);
  await validatePlacement(pl);
  const { password, generated, invite } = await resolvePassword(b);
  const ips = allowedIps(b.allowedIps);

  try {
    const id = await db.tx(async (c) => {
      const uid = await auth.createUser(c, {
        email, password, role: pl.role, dealerId: pl.dealerId, tenantId: pl.tenantId, branchId: pl.branchId,
        fullName: text(b.fullName, 120), phone: text(b.phone, 40), title: text(b.title, 80), notes: text(b.notes, 2000),
        mustChangePassword: invite ? false : (b.mustChangePassword !== undefined ? !!b.mustChangePassword : generated),
        createdBy: actor.id, invited: !!invite,
      });
      if (ips !== undefined) await c.query('UPDATE users SET allowed_ips = $2 WHERE id = $1', [uid, ips]);
      await saveBranchRoles(c, uid, pl.branchRoles);
      return uid;
    });
    await audit.log(actor, 'user.created', { entityType: 'user', entityId: id, dealerId: pl.dealerId, tenantId: pl.tenantId, branchId: pl.branchId, message: `${email} (${P.roleLabel(pl.role)})${invite ? ' — davet' : ''}` });
    const inviteLink = invite ? await sendInvite(req, id, email, b.fullName, pl.tenantId) : undefined;
    res.json({ ok: true, id, email, password: generated ? password : undefined, inviteLink });
  } catch (err) {
    if (err.code === '23505') fail(400, 'Bu e-posta adresi baska bir hesapta kullaniliyor.');
    throw err;
  }
});

// Daveti yeniden gonder (sifre belirlenmemis hesaplar; baglanti 72 saat gecerli).
api.post('/users/:id/invite', auth.requireApi('user.edit'), async (req, res) => {
  const target = await loadTargetUser(req, 'user.edit');
  if (!target.email) fail(400, 'Kullanicinin e-postasi yok.');
  const link = await sendInvite(req, target.id, target.email, target.full_name, target.tenant_id);
  await db.query('UPDATE users SET invited_at = now() WHERE id = $1', [target.id]);
  await audit.log(req.user, 'user.invited', { entityType: 'user', entityId: target.id, dealerId: target.dealer_id, tenantId: target.tenant_id, branchId: target.branch_id, message: target.email });
  res.json({ ok: true, inviteLink: link });
});

// Duzenleme: ad, iletisim, e-posta, rol, bayi/firma/sube, sube rolleri, IP kisiti.
api.post('/users/:id', auth.requireApi('user.edit'), async (req, res) => {
  const actor = req.user;
  const target = await loadTargetUser(req, 'user.edit');
  const b = req.body;
  const pl = placementFor(actor, b, target);
  const sameRoles = JSON.stringify(pl.branchRoles.map((r) => [Number(r.branch_id), r.role]).sort())
    === JSON.stringify((target.branch_roles || []).map((r) => [Number(r.branchId), r.role]).sort());
  if (target.id === actor.id && (pl.role !== target.role || pl.dealerId !== target.dealer_id || pl.tenantId !== target.tenant_id || pl.branchId !== target.branch_id || !sameRoles)) {
    fail(400, 'Kendi rolunuzu veya kapsaminizi degistiremezsiniz.');
  }
  const denied = P.checkUserManagement(actor, pl.role, pl.dealerId, pl.branchId, pl.tenantId, pl.branchRoles);
  if (denied) fail(403, denied);
  if (target.role === 'super_admin' && pl.role !== 'super_admin') await ensureNotLastSuperAdmin(target);
  await validatePlacement(pl);

  let email = target.email;
  if (b.email !== undefined) {
    email = auth.normalizeEmail(b.email);
    if (!auth.EMAIL_RE.test(email)) fail(400, 'Gecerli bir e-posta adresi girin.');
  }
  const fields = {
    full_name: b.fullName !== undefined ? text(b.fullName, 120) : target.full_name,
    phone: b.phone !== undefined ? text(b.phone, 40) : target.phone,
    title: b.title !== undefined ? text(b.title, 80) : target.title,
    notes: b.notes !== undefined ? text(b.notes, 2000) : target.notes,
  };
  const ips = allowedIps(b.allowedIps);
  try {
    await db.tx(async (c) => {
      await c.query(
        `UPDATE users SET email = $2, full_name = $3, phone = $4, title = $5, notes = $6, role = $7, dealer_id = $8, tenant_id = $9, branch_id = $10,
                          allowed_ips = CASE WHEN $11 THEN $12 ELSE allowed_ips END
          WHERE id = $1`,
        [target.id, email, fields.full_name, fields.phone, fields.title, fields.notes, pl.role, pl.dealerId, pl.tenantId, pl.branchId, ips !== undefined, ips ?? null],
      );
      if (!sameRoles) await saveBranchRoles(c, target.id, pl.branchRoles);
    });
  } catch (err) {
    if (err.code === '23505') fail(400, 'Bu e-posta adresi baska bir hesapta kullaniliyor.');
    throw err;
  }
  const scopeChanged = pl.role !== target.role || pl.dealerId !== target.dealer_id || pl.tenantId !== target.tenant_id || pl.branchId !== target.branch_id || !sameRoles;
  if (scopeChanged && target.id !== actor.id) await db.query('DELETE FROM sessions WHERE user_id = $1', [target.id]);
  await audit.log(actor, 'user.updated', {
    entityType: 'user', entityId: target.id, dealerId: pl.dealerId, tenantId: pl.tenantId, branchId: pl.branchId,
    details: {
      before: { email: target.email, role: target.role, dealer: target.dealer_id, tenant: target.tenant_id, branch: target.branch_id, branchRoles: target.branch_roles, name: target.full_name, ips: target.allowed_ips },
      after: { email, role: pl.role, dealer: pl.dealerId, tenant: pl.tenantId, branch: pl.branchId, branchRoles: pl.branchRoles, name: fields.full_name, ips: ips === undefined ? target.allowed_ips : ips },
    },
  });
  res.json(view(await db.one(`${USER_SELECT} WHERE u.id = $1`, [target.id])));
});

async function ensureNotLastSuperAdmin(target) {
  if (target.role !== 'super_admin') return;
  const { n } = await db.one(`SELECT count(*)::int AS n FROM users WHERE role = 'super_admin' AND active AND id <> $1`, [target.id]);
  if (n === 0) fail(400, 'Son aktif merkezi yonetici silinemez, pasif yapilamaz veya rolu degistirilemez.');
}

// Sifre sifirlama: yonetici yeni sifre belirler, sistem uretir veya sifirlama baglantisi gonderir.
// mustChangePassword (varsayilan: true) kullaniciyi ilk giriste degistirmeye zorlar.
api.post('/users/:id/password', auth.requireApi('user.edit'), async (req, res) => {
  const target = await loadTargetUser(req, 'user.edit');
  if (target.id === req.user.id) fail(400, 'Kendi sifrenizi Profil sayfasindan degistirin.');
  if (req.body.sendLink) {
    const token = await auth.createUserToken(target.id, 'reset', 24);
    const link = `${auth.publicBase(req)}/reset?token=${token}`;
    await require('../notify').email(target.email, 'Şifre sıfırlama', `Şifrenizi belirlemek için bağlantıyı açın (24 saat geçerli):\n${link}`, { kind: 'reset', userId: target.id }, target.tenant_id);
    await audit.log(req.user, 'user.password_reset', { entityType: 'user', entityId: target.id, dealerId: target.dealer_id, tenantId: target.tenant_id, branchId: target.branch_id, message: `${target.email} (bağlantı gönderildi)` });
    return res.json({ ok: true, resetLink: link });
  }
  const { password, generated } = await resolvePassword({ ...req.body, invite: false });
  const mustChange = req.body.mustChangePassword !== undefined ? !!req.body.mustChangePassword : true;
  await auth.setPassword(target.id, password, { mustChange });
  await audit.log(req.user, 'user.password_reset', { entityType: 'user', entityId: target.id, dealerId: target.dealer_id, tenantId: target.tenant_id, branchId: target.branch_id, message: target.email || target.username });
  res.json({ ok: true, password: generated ? password : undefined });
});

// Telefonunu kaybeden kullanicinin 2FA'sini sifirla (bir sonraki giriste yeniden kurar).
api.post('/users/:id/reset-2fa', auth.requireApi('user.edit'), async (req, res) => {
  const target = await loadTargetUser(req, 'user.edit');
  await db.query('UPDATE users SET totp_enabled = FALSE, totp_secret = NULL, recovery_codes = NULL WHERE id = $1', [target.id]);
  await db.query('DELETE FROM sessions WHERE user_id = $1', [target.id]);
  await audit.log(req.user, 'user.2fa_reset', { entityType: 'user', entityId: target.id, dealerId: target.dealer_id, tenantId: target.tenant_id, branchId: target.branch_id, message: target.email });
  res.json({ ok: true });
});

api.post('/users/:id/active', auth.requireApi('user.edit'), async (req, res) => {
  const target = await loadTargetUser(req, 'user.edit');
  const active = !!req.body.active;
  if (target.id === req.user.id) fail(400, 'Kendi hesabinizi pasif yapamazsiniz.');
  if (!active) await ensureNotLastSuperAdmin(target);
  await db.query('UPDATE users SET active = $2 WHERE id = $1', [target.id, active]);
  if (!active) await db.query('DELETE FROM sessions WHERE user_id = $1', [target.id]);
  await audit.log(req.user, active ? 'user.activated' : 'user.deactivated', { entityType: 'user', entityId: target.id, dealerId: target.dealer_id, tenantId: target.tenant_id, branchId: target.branch_id, message: target.email || target.username });
  res.json({ ok: true });
});

api.post('/users/:id/unlock', auth.requireApi('user.edit'), async (req, res) => {
  const target = await loadTargetUser(req, 'user.edit');
  await db.query('UPDATE users SET locked_until = NULL, failed_login_count = 0 WHERE id = $1', [target.id]);
  await audit.log(req.user, 'user.unlocked', { entityType: 'user', entityId: target.id, dealerId: target.dealer_id, tenantId: target.tenant_id, branchId: target.branch_id, message: target.email || target.username });
  res.json({ ok: true });
});

api.post('/users/:id/revoke-sessions', auth.requireApi('user.edit'), async (req, res) => {
  const target = await loadTargetUser(req, 'user.edit');
  if (target.id === req.user.id) fail(400, 'Kendi oturumlarinizi Profil sayfasindan yonetin.');
  const r = await db.query('DELETE FROM sessions WHERE user_id = $1', [target.id]);
  await audit.log(req.user, 'user.sessions_revoked', { entityType: 'user', entityId: target.id, dealerId: target.dealer_id, tenantId: target.tenant_id, branchId: target.branch_id, message: `${r.rowCount} oturum` });
  res.json({ ok: true, revoked: r.rowCount });
});

api.delete('/users/:id', auth.requireApi('user.delete'), async (req, res) => {
  const target = await loadTargetUser(req, 'user.delete');
  if (target.id === req.user.id) fail(400, 'Kendi hesabinizi silemezsiniz.');
  await ensureNotLastSuperAdmin(target);
  await db.query('DELETE FROM users WHERE id = $1', [target.id]);
  await audit.log(req.user, 'user.deleted', { entityType: 'user', entityId: target.id, dealerId: target.dealer_id, tenantId: target.tenant_id, branchId: target.branch_id, message: target.email || target.username });
  res.json({ ok: true });
});

module.exports = { api };
