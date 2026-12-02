// Giris/cikis, iki adimli dogrulama, sifre sifirlama, davet kabul, zorunlu
// sifre degistirme, oturum sahibinin profili, oturumlari, bildirimleri ve
// bayinin "musteri olarak giris" (impersonation) islemi.
const express = require('express');
const path = require('path');
const QRCode = require('qrcode');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const settings = require('../settings');
const notify = require('../notify');
const totp = require('../totp');
const P = require('../permissions');
const { fail, parseId } = require('./util');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const ipLimiter = auth.createLimiter(20, 15 * 60 * 1000);
const codeLimiter = auth.createLimiter(8, 15 * 60 * 1000);
const forgotLimiter = auth.createLimiter(5, 60 * 60 * 1000);
const ORIG_COOKIE = 'gworig';

// Sadece site ici, goreli bir donus adresine izin ver (acik yonlendirme olmasin).
function safeNext(v) {
  const s = String(v || '');
  return s.startsWith('/') && !s.startsWith('//') && !s.startsWith('/\\') ? s : '/';
}

const pages = express.Router();
const sendPage = (name) => (req, res) => res.sendFile(path.join(PUBLIC_DIR, name));

pages.get('/login', async (req, res) => {
  if (await auth.getSession(req)) return res.redirect(safeNext(req.query.next));
  res.sendFile(path.join(PUBLIC_DIR, 'login.html'));
});

pages.post('/login', async (req, res) => {
  req.body = req.body || {};
  const ip = req.ip;
  const next = safeNext(req.body.next);
  const back = (err) => res.redirect(`/login?err=${err}&next=${encodeURIComponent(next)}`);
  if (!ipLimiter.allowed(ip)) return back('limit');

  const login = String(req.body.email || req.body.username || '').trim();
  const result = await auth.authenticate(login, String(req.body.password || ''), ip);
  if (result.error) {
    if (result.error !== 'inactive') ipLimiter.fail(ip);
    const u = result.user;
    await audit.log(null, result.justLocked ? 'user.locked' : 'user.login_failed', {
      username: login.slice(0, 120), success: false, message: `${ip} (${result.error})`,
      entityType: u ? 'user' : null, entityId: u ? u.id : null,
      dealerId: u ? u.dealer_id : null, tenantId: u ? u.tenant_id : null, branchId: u ? u.branch_id : null,
    });
    return back(result.error === 'invalid' ? '1' : result.error);
  }
  ipLimiter.clear(ip);
  const user = result.user;
  if (user.totp_enabled) {
    await auth.createSession(res, req, user, { pending2fa: true, minutes: 10 });
    return res.redirect('/login/2fa?next=' + encodeURIComponent(next));
  }
  await auth.createSession(res, req, user);
  await audit.log({ ...user, username: user.email || user.username }, 'user.login', { entityType: 'user', entityId: user.id, message: ip });
  res.redirect(user.must_change_password ? '/change-password' : next);
});

pages.get('/login/2fa', async (req, res) => {
  const u = await auth.getSession(req, { allowPending: true });
  if (!u) return res.redirect('/login');
  if (!u.pending_2fa) return res.redirect(safeNext(req.query.next));
  res.sendFile(path.join(PUBLIC_DIR, 'login-2fa.html'));
});

// TOTP kodu veya kurtarma kodu.
pages.post('/login/2fa', async (req, res) => {
  req.body = req.body || {};
  const next = safeNext(req.body.next);
  const u = await auth.getSession(req, { allowPending: true });
  if (!u || !u.pending_2fa) return res.redirect('/login');
  const key = 'u' + u.id;
  if (!codeLimiter.allowed(key)) {
    await auth.destroySession(req, res);
    return res.redirect('/login?err=limit');
  }
  const row = await db.one('SELECT totp_secret, recovery_codes FROM users WHERE id = $1', [u.id]);
  const code = String(req.body.code || '').trim().toUpperCase();
  let ok = totp.verify(row.totp_secret, code);
  if (!ok && /^[0-9A-F]{5}-[0-9A-F]{5}$/.test(code) && (row.recovery_codes || []).includes(auth.sha256(code))) {
    ok = true;
    await db.query('UPDATE users SET recovery_codes = array_remove(recovery_codes, $2) WHERE id = $1', [u.id, auth.sha256(code)]);
    await audit.log(u, 'user.2fa_recovery_used', { entityType: 'user', entityId: u.id });
  }
  if (!ok) {
    codeLimiter.fail(key);
    await audit.log(u, 'user.2fa_failed', { entityType: 'user', entityId: u.id, success: false });
    return res.redirect('/login/2fa?err=1&next=' + encodeURIComponent(next));
  }
  codeLimiter.clear(key);
  await db.query('UPDATE sessions SET pending_2fa = FALSE, expires_at = NULL, last_activity = now() WHERE token_hash = $1', [u.token_hash]);
  await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [u.id]);
  await audit.log(u, 'user.login', { entityType: 'user', entityId: u.id, message: req.ip + ' (2FA)' });
  res.redirect(u.must_change_password ? '/change-password' : next);
});

pages.get('/logout', async (req, res) => {
  await auth.destroySession(req, res);
  res.redirect('/login');
});

pages.get('/change-password', auth.requirePage(), (req, res) => {
  if (!req.user.must_change_password) return res.redirect('/');
  res.sendFile(path.join(PUBLIC_DIR, 'change-password.html'));
});
pages.get('/setup-2fa', auth.requirePage(), sendPage('setup-2fa.html'));
pages.get('/forgot', sendPage('forgot.html'));
pages.get('/reset', sendPage('reset.html'));
pages.get('/invite', sendPage('reset.html'));

const api = express.Router();

// ---- Sifremi unuttum / sifirlama / davet ----
// Cevap her durumda ayni (e-postanin kayitli olup olmadigi sizmasin).
api.post('/auth/forgot', async (req, res) => {
  const ip = req.ip;
  if (!forgotLimiter.allowed(ip)) fail(429, 'Cok fazla istek. Daha sonra tekrar deneyin.');
  forgotLimiter.fail(ip);
  const email = auth.normalizeEmail(req.body.email);
  const u = auth.EMAIL_RE.test(email) && await db.one('SELECT id, email, full_name, tenant_id, active FROM users WHERE lower(email) = $1', [email]);
  if (u && u.active) {
    const token = await auth.createUserToken(u.id, 'reset', 2);
    const link = `${auth.publicBase(req)}/reset?token=${token}`;
    const company = await settings.get('company_name');
    await notify.email(u.email, `${company}: şifre sıfırlama`,
      `Merhaba ${u.full_name || ''},\n\nŞifrenizi sıfırlamak için aşağıdaki bağlantıyı açın (2 saat geçerli):\n${link}\n\nBu isteği siz yapmadıysanız bu e-postayı yok sayın.`,
      { kind: 'reset', userId: u.id }, u.tenant_id);
    await audit.log({ id: u.id, username: u.email }, 'user.password_reset_requested', { entityType: 'user', entityId: u.id, message: ip, dealerId: null });
  }
  res.type('text').send('Bu e-posta kayıtlıysa şifre sıfırlama bağlantısı gönderildi.');
});

api.get('/auth/token', async (req, res) => {
  const purpose = req.query.purpose === 'invite' ? 'invite' : 'reset';
  const t = await auth.findUserToken(req.query.token, purpose);
  if (!t) fail(404, 'Bağlantı geçersiz veya süresi dolmuş.');
  res.json({ email: t.email, fullName: t.full_name, purpose });
});

// Yeni sifre belirle (sifirlama veya davet). Davet kabulunde oturum da acilir.
api.post('/auth/reset', async (req, res) => {
  const purpose = req.body.purpose === 'invite' ? 'invite' : 'reset';
  const t = await auth.findUserToken(req.body.token, purpose);
  if (!t) fail(400, 'Bağlantı geçersiz veya süresi dolmuş.');
  const policy = await auth.checkPasswordPolicy(String(req.body.password || ''));
  if (policy) fail(400, policy);
  await auth.setPassword(t.user_id, String(req.body.password), { mustChange: false });
  await db.query('UPDATE user_tokens SET used_at = now() WHERE token_hash = $1', [t.token_hash]);
  const user = await db.one('SELECT * FROM users WHERE id = $1', [t.user_id]);
  await audit.log({ id: user.id, username: user.email }, purpose === 'invite' ? 'user.invite_accepted' : 'user.password_reset_done', {
    entityType: 'user', entityId: user.id, dealerId: user.dealer_id, tenantId: user.tenant_id, branchId: user.branch_id,
  });
  if (purpose === 'invite' && !user.totp_enabled) await auth.createSession(res, req, user);
  res.json({ ok: true, loggedIn: purpose === 'invite' });
});

// ---- Oturum sahibi ----
function meView(u, extra) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    fullName: u.full_name,
    displayName: u.full_name || u.email || u.username,
    phone: u.phone,
    title: u.title,
    role: u.role,
    roleLabel: P.roleLabel(u.role),
    level: u.level,
    dealerId: u.dealer_id,
    dealerName: u.dealer_name,
    tenantId: u.tenant_id,
    tenantName: u.tenant_name,
    branchId: u.branch_id,
    branchName: u.branch_name,
    branchRoles: u.branchRoles ? Array.from(u.branchRoles.entries()).map(([b, r]) => ({ branchId: b, role: r, roleLabel: P.roleLabel(r) })) : [],
    language: u.language,
    timezone: u.timezone,
    theme: u.theme,
    totpEnabled: !!u.totp_enabled,
    mustChangePassword: u.must_change_password,
    impersonator: u.impersonator_id ? { id: u.impersonator_id, name: u.impersonator_name } : null,
    can: withAliases(Object.fromEntries(P.PERMISSION_KEYS.map((a) => [a, P.can(u, a)]))),
    ...extra,
  };
}

// Eski arayuz kodunun kullandigi birlesik izin adlari.
function withAliases(c) {
  c['branch.manage'] = c['branch.create'] || c['branch.edit'];
  c['device.manage'] = c['device.create'] || c['device.edit'];
  c['product.manage'] = c['product.create'] || c['product.edit'] || c['price.edit'];
  c['design.manage'] = c['design.create'] || c['design.edit'];
  c['user.manage'] = c['user.create'] || c['user.edit'];
  return c;
}

api.get('/me', auth.requireApi(), async (req, res) => {
  const u = req.user;
  if (u.apiKeyId) return res.json({ apiKey: true, name: u.full_name, tenantId: u.tenant_id, permissions: Array.from(u.perms) });
  const s = await settings.all();
  const extra = await db.one(
    `SELECT notify_prefs, allowed_ips, last_login_at,
            (SELECT count(*)::int FROM user_notifications n WHERE n.user_id = $1 AND n.read_at IS NULL) AS unread
       FROM users WHERE id = $1`, [u.id]);
  res.json(meView(u, {
    companyName: s.company_name,
    inventoryRequired: !!s.inventory_required,
    dealerMode: !!s.dealer_mode,
    notifyPrefs: extra.notify_prefs || {},
    allowedIps: extra.allowed_ips,
    lastLoginAt: extra.last_login_at,
    unreadNotifications: extra.unread,
    features: s.feature_flags || {},
    announcement: s.announcement && s.announcement.text ? s.announcement : null,
    twoFactorRequired: await auth.twoFactorRequired(u),
  }));
});

const LANGS = ['tr', 'en', 'ar', 'de', 'ru'];
const THEMES = ['dark', 'light'];

// Profil: ad, telefon, unvan, dil, saat dilimi, tema, bildirim tercihleri.
// E-posta degisikligi mevcut sifreyi ister.
api.post('/me', auth.requireApi(), async (req, res) => {
  if (req.user.apiKeyId) fail(400, 'API anahtarinin profili yok.');
  const u = await db.one('SELECT * FROM users WHERE id = $1', [req.user.id]);
  const b = req.body || {};
  const fullName = String(b.fullName ?? u.full_name ?? '').trim().slice(0, 120) || null;
  const phone = String(b.phone ?? u.phone ?? '').trim().slice(0, 40) || null;
  const title = String(b.title ?? u.title ?? '').trim().slice(0, 80) || null;
  const language = LANGS.includes(b.language) ? b.language : u.language;
  const timezone = b.timezone !== undefined ? String(b.timezone).slice(0, 60) || 'Europe/Istanbul' : u.timezone;
  const theme = THEMES.includes(b.theme) ? b.theme : u.theme;
  let notifyPrefs = u.notify_prefs || {};
  if (b.notifyPrefs && typeof b.notifyPrefs === 'object') {
    notifyPrefs = {};
    for (const [k, v] of Object.entries(b.notifyPrefs)) {
      if (Array.isArray(v)) notifyPrefs[String(k).slice(0, 40)] = v.filter((c) => ['email', 'sms', 'push', 'whatsapp', 'telegram'].includes(c));
      else if (k === 'phone' || k === 'telegramChatId' || k === 'whatsapp') notifyPrefs[k] = String(v || '').slice(0, 60);
    }
  }
  let email = u.email;
  if (b.email !== undefined && auth.normalizeEmail(b.email) !== (u.email || '')) {
    email = auth.normalizeEmail(b.email);
    if (!auth.EMAIL_RE.test(email)) fail(400, 'Gecerli bir e-posta adresi girin.');
    if (!auth.verifyPassword(u, String(b.currentPassword || ''))) fail(400, 'E-posta degistirmek icin mevcut sifrenizi girin.');
  }
  try {
    await db.query(
      'UPDATE users SET full_name = $2, phone = $3, title = $4, email = $5, language = $6, timezone = $7, theme = $8, notify_prefs = $9 WHERE id = $1',
      [u.id, fullName, phone, title, email, language, timezone, theme, JSON.stringify(notifyPrefs)]);
  } catch (err) {
    if (err.code === '23505') fail(400, 'Bu e-posta adresi baska bir hesapta kullaniliyor.');
    throw err;
  }
  await audit.log(req.user, 'user.profile_updated', {
    entityType: 'user', entityId: u.id,
    details: { before: { fullName: u.full_name, phone: u.phone, title: u.title, email: u.email, language: u.language }, after: { fullName, phone, title, email, language } },
  });
  res.json({ ok: true });
});

api.post('/me/password', auth.requireApi(), async (req, res) => {
  if (req.user.apiKeyId || req.user.impersonator_id) fail(400, 'Bu oturumda sifre degistirilemez.');
  const user = await db.one('SELECT * FROM users WHERE id = $1', [req.user.id]);
  const current = String(req.body.currentPassword || '');
  const next = String(req.body.newPassword || '');
  if (!auth.verifyPassword(user, current)) fail(400, 'Mevcut sifre hatali.');
  const policy = await auth.checkPasswordPolicy(next);
  if (policy) fail(400, policy);
  if (next === current) fail(400, 'Yeni sifre mevcut sifreyle ayni olamaz.');
  await auth.setPassword(user.id, next, { keepSessionHash: req.user.token_hash });
  await audit.log(req.user, 'user.password_changed', { entityType: 'user', entityId: user.id });
  res.type('text').send('Sifreniz degistirildi. Diger cihazlardaki oturumlariniz kapatildi.');
});

// ---- Iki adimli dogrulama (TOTP) ----
api.post('/me/2fa/setup', auth.requireApi(), async (req, res) => {
  if (req.user.apiKeyId || req.user.impersonator_id) fail(400, 'Bu oturumda 2FA kurulamaz.');
  const secret = totp.generateSecret();
  await db.query('UPDATE users SET totp_secret = $2 WHERE id = $1 AND NOT totp_enabled', [req.user.id, secret]);
  const row = await db.one('SELECT totp_enabled FROM users WHERE id = $1', [req.user.id]);
  if (row.totp_enabled) fail(400, 'İki adımlı doğrulama zaten açık.');
  const company = await settings.get('company_name');
  const url = totp.otpauthUrl(secret, req.user.email || req.user.username, company);
  res.json({ secret, otpauthUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 220 }) });
});

api.post('/me/2fa/enable', auth.requireApi(), async (req, res) => {
  const row = await db.one('SELECT totp_secret, totp_enabled FROM users WHERE id = $1', [req.user.id]);
  if (row.totp_enabled) fail(400, 'İki adımlı doğrulama zaten açık.');
  if (!totp.verify(row.totp_secret, req.body.code)) fail(400, 'Kod hatalı. Uygulamadaki güncel 6 haneli kodu girin.');
  const codes = totp.recoveryCodes();
  await db.query('UPDATE users SET totp_enabled = TRUE, recovery_codes = $2 WHERE id = $1', [req.user.id, codes.map(auth.sha256)]);
  await audit.log(req.user, 'user.2fa_enabled', { entityType: 'user', entityId: req.user.id });
  res.json({ ok: true, recoveryCodes: codes });
});

api.post('/me/2fa/disable', auth.requireApi(), async (req, res) => {
  const row = await db.one('SELECT * FROM users WHERE id = $1', [req.user.id]);
  if (!row.totp_enabled) fail(400, 'İki adımlı doğrulama zaten kapalı.');
  if (!auth.verifyPassword(row, String(req.body.password || ''))) fail(400, 'Şifre hatalı.');
  if (!totp.verify(row.totp_secret, req.body.code)) fail(400, 'Kod hatalı.');
  if (await auth.twoFactorRequired({ ...req.user, totp_enabled: false })) fail(400, 'Rolünüz için iki adımlı doğrulama zorunlu; kapatılamaz.');
  await db.query('UPDATE users SET totp_enabled = FALSE, totp_secret = NULL, recovery_codes = NULL WHERE id = $1', [row.id]);
  await audit.log(req.user, 'user.2fa_disabled', { entityType: 'user', entityId: row.id });
  res.json({ ok: true });
});

// Oturumlar: id olarak token ozetinin ilk 16 karakteri kullanilir.
api.get('/me/sessions', auth.requireApi(), async (req, res) => {
  const rows = await db.many(
    `SELECT s.token_hash, s.created_at, s.last_activity, s.ip, s.user_agent, coalesce(iu.full_name, iu.email) AS impersonator
       FROM sessions s LEFT JOIN users iu ON iu.id = s.impersonator_id
      WHERE s.user_id = $1 AND NOT s.pending_2fa ORDER BY s.last_activity DESC`,
    [req.user.id],
  );
  res.json(rows.map((s) => ({
    id: s.token_hash.slice(0, 16), createdAt: s.created_at, lastActivity: s.last_activity,
    ip: s.ip, userAgent: s.user_agent, current: s.token_hash === req.user.token_hash, impersonator: s.impersonator,
  })));
});

api.post('/me/sessions/revoke-others', auth.requireApi(), async (req, res) => {
  const r = await db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [req.user.id, req.user.token_hash]);
  await audit.log(req.user, 'user.sessions_revoked', { entityType: 'user', entityId: req.user.id, message: `${r.rowCount} oturum` });
  res.json({ ok: true, revoked: r.rowCount });
});

api.delete('/me/sessions/:id', auth.requireApi(), async (req, res) => {
  const id = String(req.params.id || '');
  if (!/^[0-9a-f]{16}$/.test(id)) fail(400, 'Gecersiz oturum.');
  if (req.user.token_hash.startsWith(id)) fail(400, 'Mevcut oturumu buradan kapatamazsiniz; cikis yapin.');
  await db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash LIKE $2', [req.user.id, id + '%']);
  res.json({ ok: true });
});

// ---- Panel ici bildirimler ----
api.get('/me/notifications', auth.requireApi(), async (req, res) => {
  if (req.user.apiKeyId) return res.json([]);
  res.json(await db.many('SELECT id, title, body, link, read_at, created_at FROM user_notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 50', [req.user.id]));
});
api.post('/me/notifications/read', auth.requireApi(), async (req, res) => {
  const id = parseId(req.body.id);
  if (id) await db.query('UPDATE user_notifications SET read_at = now() WHERE user_id = $1 AND id = $2', [req.user.id, id]);
  else await db.query('UPDATE user_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
  res.json({ ok: true });
});

// ---- Roller ve izin katalogu ----
api.get('/roles', auth.requireApi(), (req, res) => {
  const cat = P.catalog();
  const u = req.user;
  // Kullanici sadece kendi kapsamindaki ozel rolleri gorur.
  cat.roles = cat.roles.filter((r) => r.system || P.isCentral(u)
    || (r.dealerId && Number(r.dealerId) === Number(u.dealer_id) && !u.tenant_id)
    || (r.tenantId && (Number(r.tenantId) === Number(u.tenant_id) || (!u.tenant_id && r.dealerId === null))));
  res.json(cat);
});

// ---- Musteri olarak giris (impersonation) ----
// Kosullar: impersonate izni, firma kapsamda, firma onay vermis (allow_impersonation,
// suresi gecmemis). Oturum 60 dk ile sinirli; tum islemler "bayi → kullanici"
// olarak loglanir. Bitirince bayinin kendi oturumuna donulur.
api.post('/impersonation/start', auth.requireApi('impersonate'), async (req, res) => {
  const actor = req.user;
  if (actor.impersonator_id || actor.apiKeyId) fail(400, 'Zaten başka bir hesap olarak görüntülüyorsunuz.');
  const tenantId = parseId(req.body.tenantId);
  const t = tenantId && await db.one('SELECT * FROM tenants WHERE id = $1', [tenantId]);
  if (!t || !(P.isCentral(actor) || Number(t.dealer_id) === Number(actor.dealer_id)) || actor.tenant_id) fail(404, 'Firma bulunamadı.');
  if (!t.allow_impersonation || (t.impersonation_until && new Date(t.impersonation_until) < new Date())) {
    fail(403, 'Müşteri bu firma için destek girişine onay vermedi (Firma ayarları → Destek erişimi).');
  }
  const userId = parseId(req.body.userId);
  const target = await db.one(
    `SELECT * FROM users WHERE tenant_id = $1 AND active ${userId ? 'AND id = $2' : `AND role = 'tenant_admin'`}
      ORDER BY id LIMIT 1`, userId ? [t.id, userId] : [t.id]);
  if (!target) fail(404, 'Firmada giriş yapılacak aktif bir firma yöneticisi yok.');
  if (P.roleRank(target.role) >= P.roleRank(actor.role) && actor.role !== 'super_admin') fail(403, 'Bu kullanıcı olarak giriş yapamazsınız.');
  const origToken = String(req.headers.cookie || '').match(/gwsession=([0-9a-f]+)/);
  await auth.createSession(res, req, target, { impersonatorId: actor.id, minutes: auth.IMPERSONATION_MINUTES });
  const secure = req.secure ? '; Secure' : '';
  res.append('Set-Cookie', `${ORIG_COOKIE}=${origToken ? origToken[1] : ''}; Path=/; HttpOnly; SameSite=Lax${secure}`);
  await audit.log(actor, 'impersonation.started', {
    entityType: 'user', entityId: target.id, tenantId: t.id, dealerId: t.dealer_id, branchId: null,
    message: `${target.email} olarak giriş (${t.name}, ${auth.IMPERSONATION_MINUTES} dk)`,
  });
  res.json({ ok: true, minutes: auth.IMPERSONATION_MINUTES });
});

api.post('/impersonation/stop', auth.requireApi(), async (req, res) => {
  const u = req.user;
  if (!u.impersonator_id) fail(400, 'Müşteri olarak giriş yapılmamış.');
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [u.token_hash]);
  await audit.log({ id: u.impersonator_id, username: u.impersonator_name }, 'impersonation.stopped', {
    entityType: 'user', entityId: u.id, tenantId: u.tenant_id, dealerId: u.dealer_id, branchId: null, message: u.email,
  });
  const orig = String(req.headers.cookie || '').match(/gworig=([0-9a-f]+)/);
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', [
    `${auth.SESSION_COOKIE}=${orig ? orig[1] : ''}; Path=/; HttpOnly; SameSite=Lax${secure}${orig ? '' : '; Max-Age=0'}`,
    `${ORIG_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
  ]);
  res.json({ ok: true });
});

module.exports = { pages, api };
