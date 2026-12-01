// Kullanici girisi ve oturumlar. Giris e-posta ile yapilir (Faz 1'den kalan,
// e-postasi olmayan hesaplar kullanici adiyla). Sifreler tuzlu scrypt hash,
// oturumlar veritabaninda (sessions tablosu, token'in SHA-256 ozeti).
//
// Ek guvenlik: iki adimli dogrulama (TOTP; oturum once "2FA bekliyor"
// olarak acilir), kullanici bazli IP kisitlamasi, davet ve sifre sifirlama
// baglantilari, bayinin musteri olarak girisi (impersonation: sureli,
// musteri onayli, loglu) ve API anahtariyla entegrasyon erisimi.
const crypto = require('crypto');
const net = require('net');
const db = require('./db');
const settings = require('./settings');
const P = require('./permissions');

const SESSION_COOKIE = 'gwsession';
const SESSION_TIMEOUT_MS = 8 * 60 * 60 * 1000; // 8 saat hareketsizlik
const ACTIVITY_WRITE_INTERVAL_MS = 60 * 1000;  // last_activity en fazla dakikada bir yazilir
const LOCK_AFTER_FAILURES = 5;                 // bu kadar hatali denemeden sonra hesap kilitlenir
const LOCK_MINUTES = 15;
const IMPERSONATION_MINUTES = 60;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(user, password) {
  const { hash } = hashPassword(password, user.password_salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(user.password_hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Sifre kurali: en az N karakter (ayarlardan), en az bir harf ve bir rakam.
// Uygunsa null, degilse aciklama doner.
async function checkPasswordPolicy(password) {
  const min = Number(await settings.get('password_min_length')) || 8;
  if (typeof password !== 'string' || password.length < min) return `Sifre en az ${min} karakter olmali.`;
  if (!/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(password) || !/\d/.test(password)) return 'Sifre en az bir harf ve bir rakam icermeli.';
  return null;
}

function generatePassword() {
  // Okunmasi/soylenmesi kolay: karisan karakterler yok, harf + rakam garantili.
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ';
  const digits = '23456789';
  const all = letters + digits;
  const chars = [letters[crypto.randomInt(letters.length)], digits[crypto.randomInt(digits.length)]];
  while (chars.length < 10) chars.push(all[crypto.randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function normalizeEmail(v) {
  return String(v || '').trim().toLowerCase();
}

async function createUser(client, u) {
  const { salt, hash } = hashPassword(u.password || crypto.randomBytes(24).toString('hex'));
  const r = await client.query(
    `INSERT INTO users (username, email, full_name, phone, title, notes, password_salt, password_hash,
                        role, dealer_id, tenant_id, branch_id, must_change_password, password_changed_at, created_by, invited_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now(), $14, $15) RETURNING id`,
    [
      u.username || null, u.email ? normalizeEmail(u.email) : null, u.fullName || null, u.phone || null,
      u.title || null, u.notes || null, salt, hash, u.role, u.dealerId || null, u.tenantId || null, u.branchId || null,
      !!u.mustChangePassword, u.createdBy || null, u.invited ? new Date() : null,
    ],
  );
  return r.rows[0].id;
}

// Sifreyi degistirir. keepSessionHash verilirse o oturum acik kalir (kendi
// sifresini degistiren kullanici cikis yapmak zorunda kalmasin).
async function setPassword(userId, password, { mustChange = false, keepSessionHash = null } = {}) {
  const { salt, hash } = hashPassword(password);
  await db.query(
    `UPDATE users SET password_salt = $1, password_hash = $2, password_changed_at = now(),
                      must_change_password = $4, failed_login_count = 0, locked_until = NULL, invited_at = NULL
      WHERE id = $3`,
    [salt, hash, userId, mustChange],
  );
  if (keepSessionHash) await db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, keepSessionHash]);
  else await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
}

// Hic kullanici yoksa ilk merkezi yonetici hesabini olustur. ADMIN_EMAIL
// verilirse e-posta ile, verilmezse "admin" kullanici adiyla giris yapilir.
async function ensureDefaultAdmin() {
  const row = await db.one('SELECT count(*)::int AS n FROM users');
  if (row.n > 0) return;
  const email = process.env.ADMIN_EMAIL ? normalizeEmail(process.env.ADMIN_EMAIL) : null;
  const username = email ? null : (process.env.ADMIN_USERNAME || 'admin');
  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    password = generatePassword();
    console.log('==================================================');
    console.log(' Ilk merkezi yonetici hesabi olusturuldu');
    console.log(`   giris : ${email || username}`);
    console.log(`   sifre : ${password}`);
    console.log(' (ADMIN_EMAIL / ADMIN_PASSWORD ortam degiskenleri ile belirleyebilirsiniz)');
    console.log('==================================================');
  }
  await createUser(db, { username, email, fullName: 'Merkezi Yönetici', password, role: 'super_admin' });
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    try {
      out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      // bozuk cerez degeri - yok say
    }
  }
  return out;
}

function currentTokenHash(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  return token ? sha256(token) : null;
}

// ---- IP kisitlamasi ("10.0.0.0/8, 85.1.2.3") ----
function ipMatches(ip, rule) {
  const clean = String(ip || '').replace(/^::ffff:/, '');
  const [base, bitsRaw] = rule.split('/');
  if (!bitsRaw) return clean === base.trim();
  if (!net.isIPv4(clean) || !net.isIPv4(base.trim())) return false;
  const bits = Number(bitsRaw);
  const toInt = (s) => s.split('.').reduce((a, n) => (a << 8) + Number(n), 0) >>> 0;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (toInt(clean) & mask) === (toInt(base.trim()) & mask);
}
function ipAllowed(allowed, ip) {
  const rules = String(allowed || '').split(/[,\s]+/).filter(Boolean);
  return !rules.length || rules.some((r) => ipMatches(ip, r));
}

const USER_JOIN = `
  FROM users u
  LEFT JOIN dealers d ON d.id = u.dealer_id
  LEFT JOIN tenants t ON t.id = u.tenant_id
  LEFT JOIN branches b ON b.id = u.branch_id`;

// Giris dogrulama: hesap kilidi ve hatali deneme sayaci dahil.
// { user } veya { error: 'invalid' | 'locked' | 'inactive' | 'ip' | 'nologin', until } doner.
async function authenticate(login, password, ip) {
  const key = String(login || '').trim().toLowerCase();
  if (!key) return { error: 'invalid' };
  const user = await db.one(
    `SELECT u.*, d.active AS dealer_active, t.active AS tenant_active, b.active AS branch_active ${USER_JOIN}
      WHERE lower(u.email) = $1 OR (u.email IS NULL AND lower(u.username) = $1)`,
    [key],
  );
  if (!user) return { error: 'invalid' };
  if (user.locked_until && new Date(user.locked_until) > new Date()) return { error: 'locked', until: user.locked_until, user };
  if (!verifyPassword(user, password)) {
    const r = await db.one(
      `UPDATE users SET failed_login_count = failed_login_count + 1,
                        locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE locked_until END
        WHERE id = $1 RETURNING failed_login_count, locked_until`,
      [user.id, LOCK_AFTER_FAILURES, String(LOCK_MINUTES)],
    );
    if (r.failed_login_count >= LOCK_AFTER_FAILURES) {
      await db.query('UPDATE users SET failed_login_count = 0 WHERE id = $1', [user.id]);
      return { error: 'locked', until: r.locked_until, user, justLocked: true };
    }
    return { error: 'invalid', user };
  }
  if (!user.active || user.dealer_active === false || user.tenant_active === false || user.branch_active === false) return { error: 'inactive', user };
  const role = P.getRole(user.role);
  if (role && role.panel_login === false) return { error: 'nologin', user };
  if (!ipAllowed(user.allowed_ips, ip)) return { error: 'ip', user };
  await db.query('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1', [user.id]);
  return { user };
}

function setCookie(res, req, token) {
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax${secure}`);
}

// pending2fa: sifre dogru ama TOTP kodu bekleniyor (oturum sadece /login/2fa icin gecerli).
async function createSession(res, req, user, { pending2fa = false, impersonatorId = null, minutes = null } = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, ip, user_agent, pending_2fa, impersonator_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7::int IS NULL THEN NULL ELSE now() + ($7 || ' minutes')::interval END)`,
    [sha256(token), user.id, req.ip, String(req.headers['user-agent'] || '').slice(0, 300), pending2fa, impersonatorId, minutes],
  );
  if (!pending2fa && !impersonatorId) await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
  setCookie(res, req, token);
  return sha256(token);
}

async function destroySession(req, res) {
  const tokenHash = currentTokenHash(req);
  if (tokenHash) await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

async function loadBranchRoles(userId) {
  return db.many('SELECT branch_id, role FROM user_branch_roles WHERE user_id = $1', [userId]);
}

// Oturum kullanicisi (izinleri ve kapsamiyla).
function sessionUser(row, branchRoles) {
  const u = {
    id: row.id,
    username: row.email || row.username, // loglarda ve ekranda gorunen giris kimligi
    email: row.email,
    full_name: row.full_name,
    phone: row.phone,
    title: row.title,
    role: row.role,
    dealer_id: row.dealer_id,
    tenant_id: row.tenant_id,
    branch_id: row.branch_id,
    dealer_name: row.dealer_name,
    tenant_name: row.tenant_name,
    branch_name: row.branch_name,
    language: row.language,
    timezone: row.timezone,
    theme: row.theme,
    totp_enabled: row.totp_enabled,
    must_change_password: row.must_change_password,
    tenant_require_2fa: row.tenant_require_2fa,
    token_hash: row.token_hash,
    pending_2fa: row.pending_2fa,
    impersonator_id: row.impersonator_id || null,
    impersonator_name: row.impersonator_name || null,
  };
  return P.decorate(u, branchRoles);
}

// Gecerli oturumun kullanicisini doner. Kullanici, bayisi, firmasi veya
// subesi pasif yapildiysa oturum gecersiz sayilir.
async function getSession(req, { allowPending = false } = {}) {
  if (req._session !== undefined && !allowPending) return req._session;
  const tokenHash = currentTokenHash(req);
  if (!tokenHash) return null;
  const row = await db.one(
    `SELECT s.last_activity, s.pending_2fa, s.impersonator_id, s.expires_at, s.token_hash,
            u.id, u.username, u.email, u.full_name, u.phone, u.title, u.role, u.language, u.timezone, u.theme,
            u.dealer_id, u.tenant_id, u.branch_id, u.active, u.must_change_password, u.totp_enabled, u.allowed_ips,
            d.name AS dealer_name, d.active AS dealer_active,
            t.name AS tenant_name, t.active AS tenant_active, t.require_2fa AS tenant_require_2fa,
            b.name AS branch_name, b.active AS branch_active,
            coalesce(iu.full_name, iu.email) AS impersonator_name
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN dealers d ON d.id = u.dealer_id
       LEFT JOIN tenants t ON t.id = u.tenant_id
       LEFT JOIN branches b ON b.id = u.branch_id
       LEFT JOIN users iu ON iu.id = s.impersonator_id
      WHERE s.token_hash = $1`,
    [tokenHash],
  );
  if (!row) return null;
  const idleMs = Date.now() - new Date(row.last_activity).getTime();
  const blocked = !row.active || row.dealer_active === false || row.tenant_active === false || row.branch_active === false;
  const expired = row.expires_at && new Date(row.expires_at) < new Date();
  const ipBlocked = !row.impersonator_id && !ipAllowed(row.allowed_ips, req.ip);
  if (idleMs > SESSION_TIMEOUT_MS || blocked || expired || ipBlocked) {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
    return null;
  }
  if (row.pending_2fa && !allowPending) return null;
  if (idleMs > ACTIVITY_WRITE_INTERVAL_MS) {
    await db.query('UPDATE sessions SET last_activity = now() WHERE token_hash = $1', [tokenHash]);
  }
  const user = sessionUser(row, await loadBranchRoles(row.id));
  if (!allowPending) req._session = user;
  return user;
}

// 2FA zorunlu mu (firma ayari veya sistem ayari, yonetici rolleri)?
async function twoFactorRequired(user) {
  if (user.totp_enabled || user.impersonator_id) return false;
  const rank = P.roleRank(user.role);
  if (user.tenant_require_2fa && rank >= 30) return true;
  const s = await settings.all();
  return !!s.require_2fa_admins && rank >= 50;
}

// Sifresini degistirmesi veya 2FA kurmasi gereken kullanici sadece ilgili
// sayfalara ve API'lere erisebilir.
const GATE_ALLOWED = ['/api/me', '/api/me/password', '/api/me/2fa/setup', '/api/me/2fa/enable', '/change-password', '/setup-2fa', '/logout', '/api/impersonation/stop'];
async function gateRedirect(req, user) {
  const p = req.originalUrl.split('?')[0];
  if (GATE_ALLOWED.includes(p)) return null;
  if (user.must_change_password && !user.impersonator_id) return '/change-password';
  if (await twoFactorRequired(user)) return '/setup-2fa';
  return null;
}

// Sayfa istekleri icin: giris yoksa /login'e (donus adresiyle) yonlendirir.
function requirePage(action) {
  return async (req, res, next) => {
    const user = await getSession(req);
    if (!user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
    const gate = await gateRedirect(req, user);
    if (gate) return res.redirect(gate);
    if (action && !P.can(user, action)) {
      return res.status(403).type('text').send('HATA: Bu sayfa icin yetkiniz yok.');
    }
    req.user = user;
    next();
  };
}

// ---- API anahtari ----
// Authorization: Bearer esl_<prefix>_<gizli>  veya  X-API-Key: esl_...
const keyLimiter = new Map(); // keyId -> { count, resetAt }
async function apiKeyUser(req) {
  const h = String(req.headers.authorization || '');
  const raw = h.startsWith('Bearer ') ? h.slice(7).trim() : String(req.headers['x-api-key'] || '').trim();
  if (!raw.startsWith('esl_')) return null;
  const parts = raw.split('_');
  if (parts.length !== 3) return { error: 'HATA: API anahtari gecersiz.' };
  const prefix = parts[0] + '_' + parts[1];
  const k = await db.one(
    `SELECT k.*, d.active AS dealer_active, t.active AS tenant_active, d.name AS dealer_name, t.name AS tenant_name
       FROM api_keys k LEFT JOIN dealers d ON d.id = k.dealer_id LEFT JOIN tenants t ON t.id = k.tenant_id
      WHERE k.prefix = $1`, [prefix]);
  if (!k || !k.active || sha256(raw) !== k.key_hash) return { error: 'HATA: API anahtari gecersiz veya iptal edilmis.' };
  if (k.expires_at && new Date(k.expires_at) < new Date()) return { error: 'HATA: API anahtarinin suresi dolmus.' };
  if (k.dealer_active === false || k.tenant_active === false) return { error: 'HATA: Firma pasif.' };
  const now = Date.now();
  const lim = keyLimiter.get(k.id);
  if (!lim || lim.resetAt < now) keyLimiter.set(k.id, { count: 1, resetAt: now + 60000 });
  else if (++lim.count > k.rate_limit) return { error: 'HATA: Istek siniri asildi (dakikada ' + k.rate_limit + ').', status: 429, retryAfter: Math.ceil((lim.resetAt - now) / 1000) };
  if (!k.last_used_at || now - new Date(k.last_used_at).getTime() > 60000) {
    db.query('UPDATE api_keys SET last_used_at = now(), last_ip = $2 WHERE id = $1', [k.id, req.ip]).catch(() => {});
  }
  const u = {
    id: null, apiKeyId: k.id, username: 'api:' + k.name, email: null, full_name: k.name, role: 'api_user',
    dealer_id: k.dealer_id, tenant_id: k.tenant_id, branch_id: null, dealer_name: k.dealer_name, tenant_name: k.tenant_name,
  };
  P.decorate(u, (k.branch_ids || []).map((b) => ({ branch_id: b, role: 'api_user' })));
  u.perms = new Set(k.permissions);
  return { user: u };
}

// fetch ile cagrilan /api/* istekleri icin: yonlendirme yerine 401/403 metni.
function requireApi(action) {
  return async (req, res, next) => {
    let user = await getSession(req);
    if (!user) {
      const k = await apiKeyUser(req);
      if (k && k.error) {
        if (k.retryAfter) res.setHeader('Retry-After', String(k.retryAfter));
        return res.status(k.status || 401).type('text').send(k.error);
      }
      user = k ? k.user : null;
    }
    if (!user) return res.status(401).type('text').send('HATA: Giris yapmalisiniz.');
    if (!user.apiKeyId) {
      const gate = await gateRedirect(req, user);
      if (gate === '/change-password') return res.status(403).type('text').send('HATA: Devam etmeden once sifrenizi degistirmelisiniz.');
      if (gate === '/setup-2fa') return res.status(403).type('text').send('HATA: Devam etmeden once iki adimli dogrulamayi kurmalisiniz.');
    }
    if (action && !P.can(user, action)) {
      return res.status(403).type('text').send('HATA: Bu islem icin yetkiniz yok.');
    }
    req.user = user;
    next();
  };
}

// ---- Davet / sifre sifirlama baglantilari ----
async function createUserToken(userId, purpose, hours) {
  const token = crypto.randomBytes(24).toString('hex');
  await db.query(`UPDATE user_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`, [userId, purpose]);
  await db.query(
    `INSERT INTO user_tokens (token_hash, user_id, purpose, expires_at) VALUES ($1, $2, $3, now() + ($4 || ' hours')::interval)`,
    [sha256(token), userId, purpose, String(hours)],
  );
  return token;
}

async function findUserToken(token, purpose) {
  if (!/^[0-9a-f]{48}$/.test(String(token || ''))) return null;
  return db.one(
    `SELECT ut.*, u.email, u.full_name FROM user_tokens ut JOIN users u ON u.id = ut.user_id
      WHERE ut.token_hash = $1 AND ut.purpose = $2 AND ut.used_at IS NULL AND ut.expires_at > now()`,
    [sha256(String(token)), purpose],
  );
}

function publicBase(req) {
  return (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
}

// Kaba kuvvet denemelerine karsi anahtar (IP veya kullanici) basina deneme siniri.
function createLimiter(maxAttempts, windowMs) {
  const attempts = new Map(); // key -> { count, resetAt }
  return {
    allowed(key) {
      const a = attempts.get(key);
      return !a || a.resetAt < Date.now() || a.count < maxAttempts;
    },
    fail(key) {
      const now = Date.now();
      const a = attempts.get(key);
      if (!a || a.resetAt < now) attempts.set(key, { count: 1, resetAt: now + windowMs });
      else a.count++;
    },
    clear(key) { attempts.delete(key); },
  };
}

// Eski oturumlari ve kullanilmis baglantilari periyodik olarak temizle.
setInterval(() => {
  db.query(`DELETE FROM sessions WHERE last_activity < now() - interval '1 day' OR expires_at < now()`).catch(() => {});
  db.query(`DELETE FROM user_tokens WHERE expires_at < now() - interval '7 days'`).catch(() => {});
  db.query(`DELETE FROM idempotency_keys WHERE created_at < now() - interval '2 days'`).catch(() => {});
}, 60 * 60 * 1000).unref();

module.exports = {
  EMAIL_RE, sha256, hashPassword, verifyPassword, checkPasswordPolicy, generatePassword, normalizeEmail,
  createUser, setPassword, ensureDefaultAdmin, authenticate, ipAllowed, twoFactorRequired,
  createSession, destroySession, getSession, requirePage, requireApi, createLimiter, loadBranchRoles,
  createUserToken, findUserToken, publicBase, IMPERSONATION_MINUTES, SESSION_COOKIE,
};
