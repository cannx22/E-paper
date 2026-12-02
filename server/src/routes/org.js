// Organizasyon: Bayi > Firma (musteri) > Bolge > Sube > Reyon/Koridor/Gondol/Raf.
//   - Bayi: merkez acar (bayi acilis sihirbazi: bayi + ilk bayi yoneticisi).
//   - Firma: bayi (veya merkez) musterisini acar; kurum bilgileri, para birimi,
//     dil, saat dilimi, KDV oranlari, sektor, logo, 2FA zorunlulugu, destek
//     erisimi onayi (impersonation) ve firma geneli ayarlar.
//   - Bolge: sube gruplari (fiyat ve kampanya bu seviyeden de gonderilebilir).
//   - Sube: kod, adres, harita konumu, calisma saatleri, mudur, ERP sube/depo
//     kodu, fiyat listesi eslemesi ve sube ayarlari (gece guncelleme penceresi,
//     yenileme sikligi, varsayilan sablon, LED, sessiz saatler).
//   - Reyon/raf: etiketin fiziksel adresi (agac).
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const notify = require('../notify');
const settings = require('../settings');
const P = require('../permissions');
const { fail, parseId, optionalId, cleanName } = require('./util');

const api = express.Router();
const { isCentral, inScope, can } = P;

function uniqueViolation(err) {
  return err && err.code === '23505';
}

// Metin alanlari: istek govdesindeki anahtar = kolon adi, en fazla uzunluk.
const DEALER_TEXT = { code: 20, legal_name: 200, tax_office: 80, tax_number: 20, contact_name: 120, phone: 40, email: 120, address: 400, city: 60, district: 60, postal_code: 10, notes: 2000 };
const TENANT_TEXT = { code: 20, legal_name: 200, tax_office: 80, tax_number: 20, contact_name: 120, phone: 40, email: 120, address: 400, city: 60, district: 60, postal_code: 10, notes: 2000 };
const BRANCH_TEXT = {
  code: 20, contact_name: 120, phone: 40, email: 120, address: 400, city: 60, district: 60, postal_code: 10, notes: 2000,
  opening_hours: 200, manager_name: 120, erp_code: 40, price_list_code: 40,
};
const SECTORS = ['market', 'eczane', 'otel', 'restoran', 'depo', 'giyim', 'elektronik', 'diger'];
const CURRENCIES = ['TRY', 'USD', 'EUR', 'GBP'];
const ZONE_TYPES = ['reyon', 'koridor', 'gondol', 'raf', 'sira'];

function pickText(body, spec, current = {}) {
  const out = {};
  for (const [k, max] of Object.entries(spec)) {
    if (body[k] === undefined) out[k] = current[k] ?? null;
    else out[k] = String(body[k] == null ? '' : body[k]).trim().slice(0, max) || null;
  }
  if (out.email && !auth.EMAIL_RE.test(out.email)) fail(400, 'E-posta adresi gecersiz.');
  if (out.tax_number && !/^\d{10,11}$/.test(out.tax_number)) fail(400, 'Vergi / TC kimlik no 10 veya 11 haneli olmali.');
  return out;
}

function optionalLimit(v, current, label) {
  if (v === undefined) return current ?? null;
  if (v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) fail(400, `${label} 0 veya pozitif tam sayi olmali (bos = limitsiz).`);
  return n;
}

function optionalDate(v, current) {
  if (v === undefined) return current ?? null;
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) fail(400, 'Sozlesme bitis tarihi gecersiz.');
  return String(v);
}

function optionalCoord(v, current, min, max) {
  if (v === undefined) return current ?? null;
  if (v === null || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max) fail(400, 'Harita konumu gecersiz.');
  return n;
}

function hhmm(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) fail(400, `Saat gecersiz: ${s} (SS:DD)`);
  return s;
}

// Sube ayarlari: { updateWindow:{start,end}, refreshMinutes, defaultDesignId, led:{color,pattern,seconds}, quietHours:{start,end} }
function branchSettings(raw, current = {}) {
  if (!raw || typeof raw !== 'object') return current || {};
  const out = { ...(current || {}) };
  if (raw.updateWindow !== undefined) {
    const w = raw.updateWindow || {};
    out.updateWindow = w.start || w.end ? { start: hhmm(w.start), end: hhmm(w.end) } : null;
  }
  if (raw.quietHours !== undefined) {
    const w = raw.quietHours || {};
    out.quietHours = w.start || w.end ? { start: hhmm(w.start), end: hhmm(w.end) } : null;
  }
  if (raw.refreshMinutes !== undefined) {
    const n = raw.refreshMinutes === '' || raw.refreshMinutes === null ? null : Number(raw.refreshMinutes);
    if (n !== null && !(Number.isInteger(n) && n >= 1 && n <= 1440)) fail(400, 'Yenileme sikligi 1-1440 dakika olmali.');
    out.refreshMinutes = n;
  }
  if (raw.defaultDesignId !== undefined) out.defaultDesignId = optionalId(raw.defaultDesignId, 'Varsayilan sablon');
  if (raw.led !== undefined) {
    const l = raw.led || {};
    out.led = {
      color: ['red', 'green', 'blue', 'white', 'yellow'].includes(l.color) ? l.color : 'green',
      pattern: ['solid', 'blink', 'fast'].includes(l.pattern) ? l.pattern : 'blink',
      seconds: Math.max(1, Math.min(600, Number(l.seconds) || 10)),
      onUpdate: !!l.onUpdate,
    };
  }
  return out;
}

// ======================= Bayiler =======================
const DEALER_SELECT = `
  SELECT d.*,
         (SELECT count(*)::int FROM tenants t WHERE t.dealer_id = d.id) AS tenant_count,
         (SELECT count(*)::int FROM branches b WHERE b.dealer_id = d.id) AS branch_count,
         (SELECT count(*)::int FROM gateways g WHERE g.dealer_id = d.id) AS gateway_count,
         (SELECT count(*)::int FROM devices dv WHERE dv.dealer_id = d.id) AS device_count,
         (SELECT count(*)::int FROM users u WHERE u.dealer_id = d.id) AS user_count
    FROM dealers d`;

// Merkez tum bayileri, diger roller sadece kendi bayisini gorur.
api.get('/dealers', auth.requireApi(), async (req, res) => {
  const params = [];
  let where = 'TRUE';
  if (!isCentral(req.user)) {
    params.push(req.user.dealer_id);
    where = 'd.id = $1';
  }
  res.json(await db.many(`${DEALER_SELECT} WHERE ${where} ORDER BY lower(d.name)`, params));
});

api.get('/dealers/:id', auth.requireApi(), async (req, res) => {
  const id = parseId(req.params.id);
  if (!id || (!isCentral(req.user) && id !== req.user.dealer_id)) fail(404, 'Bayi bulunamadi.');
  const dealer = await db.one(`${DEALER_SELECT} WHERE d.id = $1`, [id]);
  if (!dealer) fail(404, 'Bayi bulunamadi.');
  res.json(dealer);
});

async function insertDealer(c, body) {
  const name = cleanName(body.name, 'Bayi adi', 120);
  const t = pickText(body, DEALER_TEXT);
  const r = await c.query(
    `INSERT INTO dealers (name, code, legal_name, tax_office, tax_number, contact_name, phone, email, address,
                          city, district, postal_code, notes, max_gateways, max_devices, contract_end)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING *`,
    [name, t.code, t.legal_name, t.tax_office, t.tax_number, t.contact_name, t.phone, t.email, t.address,
      t.city, t.district, t.postal_code, t.notes,
      optionalLimit(body.max_gateways, null, 'Gateway limiti'), optionalLimit(body.max_devices, null, 'Cihaz limiti'),
      optionalDate(body.contract_end, null)],
  );
  return r.rows[0];
}

// Ilk yonetici: sifreyle ya da davetle (invite: true -> e-posta ile baglanti).
async function validateAdmin(admin, label) {
  const email = auth.normalizeEmail(admin.email);
  if (!auth.EMAIL_RE.test(email)) fail(400, `${label} icin gecerli bir e-posta girin.`);
  if (!admin.invite) {
    const policy = await auth.checkPasswordPolicy(String(admin.password || ''));
    if (policy) fail(400, `${label} sifresi: ` + policy);
  }
}

async function sendInvite(req, userId, email, fullName, tenantId) {
  const token = await auth.createUserToken(userId, 'invite', 72);
  const link = `${auth.publicBase(req)}/invite?token=${token}`;
  const company = await settings.get('company_name');
  await notify.email(email, `${company}: hesabınız açıldı`,
    `Merhaba ${fullName || ''},\n\n${company} paneline davet edildiniz. Şifrenizi belirlemek için bağlantıyı açın (72 saat geçerli):\n${link}\n`,
    { kind: 'invite', userId }, tenantId);
  return link;
}

// Bayi olusturma. body.admin verilirse ({email, password|invite, fullName, phone,
// title, mustChangePassword}) ilk bayi yoneticisi ayni transaction'da acilir.
api.post('/dealers', auth.requireApi('dealer.manage'), async (req, res) => {
  const admin = req.body.admin;
  if (admin) await validateAdmin(admin, 'Bayi yoneticisi');
  try {
    const result = await db.tx(async (c) => {
      const dealer = await insertDealer(c, req.body);
      let adminId = null;
      if (admin) {
        adminId = await auth.createUser(c, {
          email: admin.email, password: admin.invite ? null : String(admin.password), fullName: String(admin.fullName || '').trim().slice(0, 120),
          phone: String(admin.phone || '').trim().slice(0, 40), title: String(admin.title || '').trim().slice(0, 80),
          role: 'dealer_admin', dealerId: dealer.id, mustChangePassword: !!admin.mustChangePassword, createdBy: req.user.id, invited: !!admin.invite,
        });
      }
      return { dealer, adminId };
    });
    await audit.log(req.user, 'dealer.created', { entityType: 'dealer', entityId: result.dealer.id, dealerId: result.dealer.id, tenantId: null, branchId: null, message: result.dealer.name });
    let inviteLink;
    if (result.adminId) {
      await audit.log(req.user, 'user.created', { entityType: 'user', entityId: result.adminId, dealerId: result.dealer.id, tenantId: null, branchId: null, message: `${auth.normalizeEmail(admin.email)} (Bayi Yöneticisi)` });
      if (admin.invite) inviteLink = await sendInvite(req, result.adminId, auth.normalizeEmail(admin.email), admin.fullName, null);
    }
    res.json({ ...result.dealer, inviteLink });
  } catch (err) {
    if (uniqueViolation(err)) {
      if (String(err.constraint).includes('email')) fail(400, 'Bu e-posta adresi baska bir hesapta kullaniliyor.');
      if (String(err.constraint).includes('code')) fail(400, 'Bu bayi kodu baska bir bayide kullaniliyor.');
      fail(400, 'Bu isimde bir bayi zaten var.');
    }
    throw err;
  }
});

// Bilgi guncelleme ve aktif/pasif. Pasif bayinin kullanicilari giris
// yapamaz, acik oturumlari gecersiz olur, etiket gonderimi durur.
api.post('/dealers/:id', auth.requireApi('dealer.manage'), async (req, res) => {
  const id = parseId(req.params.id);
  const dealer = id && await db.one('SELECT * FROM dealers WHERE id = $1', [id]);
  if (!dealer) fail(404, 'Bayi bulunamadi.');
  const name = req.body.name !== undefined ? cleanName(req.body.name, 'Bayi adi', 120) : dealer.name;
  const active = req.body.active !== undefined ? !!req.body.active : dealer.active;
  const t = pickText(req.body, DEALER_TEXT, dealer);
  const maxGw = optionalLimit(req.body.max_gateways, dealer.max_gateways, 'Gateway limiti');
  const maxDev = optionalLimit(req.body.max_devices, dealer.max_devices, 'Cihaz limiti');
  const contractEnd = optionalDate(req.body.contract_end, dealer.contract_end);
  try {
    const row = await db.one(
      `UPDATE dealers SET name = $2, active = $3, code = $4, legal_name = $5, tax_office = $6, tax_number = $7,
                          contact_name = $8, phone = $9, email = $10, address = $11, city = $12, district = $13,
                          postal_code = $14, notes = $15, max_gateways = $16, max_devices = $17, contract_end = $18
        WHERE id = $1 RETURNING *`,
      [id, name, active, t.code, t.legal_name, t.tax_office, t.tax_number, t.contact_name, t.phone, t.email,
        t.address, t.city, t.district, t.postal_code, t.notes, maxGw, maxDev, contractEnd],
    );
    if (dealer.active && !active) {
      await db.query('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE dealer_id = $1)', [id]);
    }
    await audit.log(req.user, active === dealer.active ? 'dealer.updated' : (active ? 'dealer.activated' : 'dealer.deactivated'), {
      entityType: 'dealer', entityId: id, dealerId: id, tenantId: null, branchId: null,
      details: { before: { name: dealer.name, active: dealer.active, max_gateways: dealer.max_gateways, max_devices: dealer.max_devices }, after: { name, active, max_gateways: maxGw, max_devices: maxDev } },
    });
    res.json(row);
  } catch (err) {
    if (uniqueViolation(err)) fail(400, String(err.constraint).includes('code') ? 'Bu bayi kodu baska bir bayide kullaniliyor.' : 'Bu isimde bir bayi zaten var.');
    throw err;
  }
});

// ======================= Firmalar (musteri) =======================
const TENANT_SELECT = `
  SELECT t.*, d.name AS dealer_name,
         (SELECT count(*)::int FROM branches b WHERE b.tenant_id = t.id) AS branch_count,
         (SELECT count(*)::int FROM regions r WHERE r.tenant_id = t.id) AS region_count,
         (SELECT count(*)::int FROM gateways g WHERE g.tenant_id = t.id) AS gateway_count,
         (SELECT count(*)::int FROM devices dv WHERE dv.tenant_id = t.id) AS device_count,
         (SELECT count(*)::int FROM products p WHERE p.tenant_id = t.id) AS product_count,
         (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id) AS user_count
    FROM tenants t JOIN dealers d ON d.id = t.dealer_id`;

function tenantVisible(user, t) {
  if (isCentral(user)) return true;
  if (Number(t.dealer_id) !== Number(user.dealer_id)) return false;
  return !user.tenant_id || Number(user.tenant_id) === Number(t.id);
}

function tenantView(t, user) {
  const out = { ...t };
  out.impersonationActive = !!t.allow_impersonation && (!t.impersonation_until || new Date(t.impersonation_until) > new Date());
  if (!can(user, 'tenant.edit') && !can(user, 'tenant.view')) delete out.settings;
  return out;
}

async function loadTenant(req, idRaw) {
  const id = parseId(idRaw !== undefined ? idRaw : req.params.id);
  const t = id && await db.one(`${TENANT_SELECT} WHERE t.id = $1`, [id]);
  if (!t || !tenantVisible(req.user, t)) fail(404, 'Firma bulunamadi.');
  return t;
}

api.get('/tenants', auth.requireApi(), async (req, res) => {
  const u = req.user;
  const params = [];
  const conds = [];
  if (!isCentral(u)) {
    params.push(u.dealer_id); conds.push(`t.dealer_id = $${params.length}`);
    if (u.tenant_id) { params.push(u.tenant_id); conds.push(`t.id = $${params.length}`); }
  }
  const dealerId = optionalId(req.query.dealerId, 'Bayi');
  if (dealerId) { params.push(dealerId); conds.push(`t.dealer_id = $${params.length}`); }
  const rows = await db.many(`${TENANT_SELECT} WHERE ${conds.length ? conds.join(' AND ') : 'TRUE'} ORDER BY lower(d.name), lower(t.name)`, params);
  res.json(rows.map((t) => tenantView(t, u)));
});

api.get('/tenants/:id', auth.requireApi(), async (req, res) => {
  res.json(tenantView(await loadTenant(req), req.user));
});

function tenantFields(body, current = {}) {
  const t = pickText(body, TENANT_TEXT, current);
  const sector = body.sector !== undefined ? (SECTORS.includes(body.sector) ? body.sector : fail(400, 'Sektor gecersiz.')) : (current.sector || 'market');
  const currency = body.currency !== undefined ? (CURRENCIES.includes(body.currency) ? body.currency : fail(400, 'Para birimi gecersiz.')) : (current.currency || 'TRY');
  const language = body.language !== undefined ? (['tr', 'en', 'ar', 'de', 'ru'].includes(body.language) ? body.language : 'tr') : (current.language || 'tr');
  const timezone = body.timezone !== undefined ? String(body.timezone || 'Europe/Istanbul').slice(0, 60) : (current.timezone || 'Europe/Istanbul');
  let vat = current.vat_rates || [1, 10, 20];
  if (body.vat_rates !== undefined) {
    const list = (Array.isArray(body.vat_rates) ? body.vat_rates : String(body.vat_rates).split(/[,;\s]+/)).filter((x) => x !== '').map(Number);
    if (!list.length || list.some((n) => !Number.isFinite(n) || n < 0 || n > 100)) fail(400, 'KDV oranlari gecersiz (ornek: 1, 10, 20).');
    vat = list;
  }
  let logo = current.logo || null;
  if (body.logo !== undefined) {
    logo = body.logo ? String(body.logo) : null;
    if (logo && (!/^data:image\/(png|jpeg|svg\+xml);base64,/.test(logo) || logo.length > 400000)) fail(400, 'Logo PNG/JPEG/SVG ve 300 KB altinda olmali.');
  }
  return { ...t, sector, currency, language, timezone, vat_rates: vat, logo };
}

// Firma olusturma (bayi musterisini acar). body.admin ile ilk firma yoneticisi.
api.post('/tenants', auth.requireApi('tenant.create'), async (req, res) => {
  const u = req.user;
  if (u.tenant_id) fail(403, 'Firma kullanicisi yeni firma acamaz.');
  let dealerId = isCentral(u) ? optionalId(req.body.dealerId, 'Bayi') : u.dealer_id;
  // Bayi modu kapaliyken firma varsayilan (merkez) bayiye acilir.
  if (!dealerId && isCentral(u) && !(await require('../dealers').dealerMode())) dealerId = await require('../dealers').defaultDealerId();
  if (!dealerId) fail(400, 'Bayi secilmeli.');
  const dealer = await db.one('SELECT id, name FROM dealers WHERE id = $1', [dealerId]);
  if (!dealer) fail(404, 'Bayi bulunamadi.');
  const name = cleanName(req.body.name, 'Firma adi', 120);
  const f = tenantFields(req.body);
  const admin = req.body.admin;
  if (admin) await validateAdmin(admin, 'Firma yoneticisi');
  try {
    const result = await db.tx(async (c) => {
      const t = (await c.query(
        `INSERT INTO tenants (dealer_id, name, code, legal_name, tax_office, tax_number, contact_name, phone, email, address, city, district,
                              postal_code, notes, sector, currency, language, timezone, vat_rates, logo, max_branches, max_devices, max_gateways)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) RETURNING *`,
        [dealerId, name, f.code, f.legal_name, f.tax_office, f.tax_number, f.contact_name, f.phone, f.email, f.address, f.city, f.district,
          f.postal_code, f.notes, f.sector, f.currency, f.language, f.timezone, JSON.stringify(f.vat_rates), f.logo,
          optionalLimit(req.body.max_branches, null, 'Sube limiti'), optionalLimit(req.body.max_devices, null, 'Cihaz limiti'),
          optionalLimit(req.body.max_gateways, null, 'Gateway limiti')],
      )).rows[0];
      // Ilk sube (istege bagli): kucuk musteri tek subeyle baslar.
      if (req.body.firstBranch) {
        await c.query('INSERT INTO branches (dealer_id, tenant_id, name) VALUES ($1, $2, $3)', [dealerId, t.id, cleanName(req.body.firstBranch, 'Sube adi', 120)]);
      }
      let adminId = null;
      if (admin) {
        adminId = await auth.createUser(c, {
          email: admin.email, password: admin.invite ? null : String(admin.password), fullName: String(admin.fullName || '').trim().slice(0, 120),
          phone: String(admin.phone || '').trim().slice(0, 40), role: 'tenant_admin', dealerId, tenantId: t.id,
          mustChangePassword: !!admin.mustChangePassword, createdBy: u.id, invited: !!admin.invite,
        });
      }
      return { t, adminId };
    });
    await audit.log(u, 'tenant.created', { entityType: 'tenant', entityId: result.t.id, dealerId, tenantId: result.t.id, branchId: null, message: name });
    let inviteLink;
    if (result.adminId) {
      await audit.log(u, 'user.created', { entityType: 'user', entityId: result.adminId, dealerId, tenantId: result.t.id, branchId: null, message: `${auth.normalizeEmail(admin.email)} (Firma Yöneticisi)` });
      if (admin.invite) inviteLink = await sendInvite(req, result.adminId, auth.normalizeEmail(admin.email), admin.fullName, result.t.id);
    }
    res.json({ ...result.t, inviteLink });
  } catch (err) {
    if (uniqueViolation(err)) {
      if (String(err.constraint).includes('email')) fail(400, 'Bu e-posta adresi baska bir hesapta kullaniliyor.');
      if (String(err.constraint).includes('code')) fail(400, 'Bu firma kodu bu bayide kullaniliyor.');
      fail(400, 'Bu bayide bu isimde bir firma zaten var.');
    }
    throw err;
  }
});

api.post('/tenants/:id', auth.requireApi('tenant.edit'), async (req, res) => {
  const u = req.user;
  const cur = await loadTenant(req);
  const b = req.body || {};
  const name = b.name !== undefined ? cleanName(b.name, 'Firma adi', 120) : cur.name;
  const f = tenantFields(b, cur);
  // Lisans limitleri ve aktif/pasif sadece bayi / merkez (firma kendi limitini degistiremez).
  const upper = !u.tenant_id;
  const active = upper && b.active !== undefined ? !!b.active : cur.active;
  if (!upper && b.active !== undefined && !!b.active !== cur.active) fail(403, 'Firma kendini pasif yapamaz.');
  const maxB = upper ? optionalLimit(b.max_branches, cur.max_branches, 'Sube limiti') : cur.max_branches;
  const maxD = upper ? optionalLimit(b.max_devices, cur.max_devices, 'Cihaz limiti') : cur.max_devices;
  const maxG = upper ? optionalLimit(b.max_gateways, cur.max_gateways, 'Gateway limiti') : cur.max_gateways;
  // 2FA zorunlulugu ve destek erisimi onayi firmanin kendi kararidir (firma yoneticisi).
  const require2fa = b.require_2fa !== undefined ? !!b.require_2fa : cur.require_2fa;
  let allowImp = cur.allow_impersonation;
  let impUntil = cur.impersonation_until;
  if (b.allow_impersonation !== undefined) {
    if (!u.tenant_id && !isCentral(u) && !!b.allow_impersonation !== cur.allow_impersonation) fail(403, 'Destek erişimi onayını sadece müşteri firma verebilir.');
    allowImp = !!b.allow_impersonation;
    const days = Number(b.impersonation_days);
    impUntil = allowImp ? (days > 0 ? new Date(Date.now() + Math.min(days, 365) * 86400000) : null) : null;
  }
  let tsettings = cur.settings || {};
  if (b.settings && typeof b.settings === 'object') {
    tsettings = { ...tsettings, ...branchSettings(b.settings, tsettings) };
    for (const k of ['priceRounding', 'maxPriceChangePct', 'approvalPct', 'minPriceRule', 'showVatIncluded', 'currencyThresholdPct']) {
      if (b.settings[k] !== undefined) tsettings[k] = b.settings[k];
    }
  }
  try {
    const row = await db.one(
      `UPDATE tenants SET name=$2, code=$3, legal_name=$4, tax_office=$5, tax_number=$6, contact_name=$7, phone=$8, email=$9, address=$10,
              city=$11, district=$12, postal_code=$13, notes=$14, sector=$15, currency=$16, language=$17, timezone=$18, vat_rates=$19, logo=$20,
              active=$21, max_branches=$22, max_devices=$23, max_gateways=$24, require_2fa=$25, allow_impersonation=$26, impersonation_until=$27, settings=$28
        WHERE id = $1 RETURNING *`,
      [cur.id, name, f.code, f.legal_name, f.tax_office, f.tax_number, f.contact_name, f.phone, f.email, f.address, f.city, f.district,
        f.postal_code, f.notes, f.sector, f.currency, f.language, f.timezone, JSON.stringify(f.vat_rates), f.logo,
        active, maxB, maxD, maxG, require2fa, allowImp, impUntil, JSON.stringify(tsettings)],
    );
    if (cur.active && !active) await db.query('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE tenant_id = $1)', [cur.id]);
    if (cur.allow_impersonation !== allowImp) {
      await audit.log(u, allowImp ? 'tenant.support_access_granted' : 'tenant.support_access_revoked', {
        entityType: 'tenant', entityId: cur.id, dealerId: cur.dealer_id, tenantId: cur.id, branchId: null,
        message: allowImp ? (impUntil ? `${new Date(impUntil).toISOString().slice(0, 10)} tarihine kadar` : 'süresiz') : null,
      });
    }
    await audit.log(u, active === cur.active ? 'tenant.updated' : (active ? 'tenant.activated' : 'tenant.deactivated'), {
      entityType: 'tenant', entityId: cur.id, dealerId: cur.dealer_id, tenantId: cur.id, branchId: null,
      details: {
        before: { name: cur.name, sector: cur.sector, currency: cur.currency, require_2fa: cur.require_2fa, max_devices: cur.max_devices },
        after: { name, sector: f.sector, currency: f.currency, require_2fa: require2fa, max_devices: maxD },
      },
    });
    res.json(tenantView(row, u));
  } catch (err) {
    if (uniqueViolation(err)) fail(400, String(err.constraint).includes('code') ? 'Bu firma kodu bu bayide kullaniliyor.' : 'Bu bayide bu isimde bir firma zaten var.');
    throw err;
  }
});

// Bos firma silinebilir; icinde cihaz/gateway/sube varsa once pasife alinmalidir.
api.delete('/tenants/:id', auth.requireApi('tenant.delete'), async (req, res) => {
  const t = await loadTenant(req);
  if (req.user.tenant_id) fail(403, 'Firma kendini silemez.');
  if (t.device_count || t.gateway_count || t.branch_count || t.user_count) {
    fail(400, `Firmada ${t.branch_count} şube, ${t.gateway_count} gateway, ${t.device_count} etiket, ${t.user_count} kullanıcı var. Silmek yerine pasife alın veya önce kayıtları taşıyın.`);
  }
  await db.tx(async (c) => {
    await c.query('DELETE FROM products WHERE tenant_id = $1', [t.id]);
    await c.query('DELETE FROM tenants WHERE id = $1', [t.id]);
  });
  await audit.log(req.user, 'tenant.deleted', { entityType: 'tenant', entityId: t.id, dealerId: t.dealer_id, tenantId: null, branchId: null, message: t.name });
  res.json({ ok: true });
});

// ======================= Bolgeler =======================
api.get('/regions', auth.requireApi(), async (req, res) => {
  const u = req.user;
  const params = [];
  const conds = [];
  if (!isCentral(u)) {
    params.push(u.dealer_id); conds.push(`t.dealer_id = $${params.length}`);
    if (u.tenant_id) { params.push(u.tenant_id); conds.push(`t.id = $${params.length}`); }
  }
  const tenantId = optionalId(req.query.tenantId, 'Firma');
  if (tenantId) { params.push(tenantId); conds.push(`r.tenant_id = $${params.length}`); }
  res.json(await db.many(
    `SELECT r.*, t.name AS tenant_name, (SELECT count(*)::int FROM branches b WHERE b.region_id = r.id) AS branch_count
       FROM regions r JOIN tenants t ON t.id = r.tenant_id
      WHERE ${conds.length ? conds.join(' AND ') : 'TRUE'} ORDER BY lower(t.name), lower(r.name)`, params));
});

async function targetTenant(req, raw) {
  const u = req.user;
  const id = u.tenant_id || optionalId(raw, 'Firma');
  if (!id) fail(400, 'Firma secilmeli.');
  return loadTenant(req, id);
}

api.post('/regions', auth.requireApi('branch.edit'), async (req, res) => {
  const t = await targetTenant(req, req.body.tenantId);
  const name = cleanName(req.body.name, 'Bolge adi', 80);
  try {
    const row = await db.one('INSERT INTO regions (tenant_id, name, code) VALUES ($1, $2, $3) RETURNING *', [t.id, name, String(req.body.code || '').trim().slice(0, 20) || null]);
    await audit.log(req.user, 'region.created', { entityType: 'region', entityId: row.id, dealerId: t.dealer_id, tenantId: t.id, branchId: null, message: name });
    res.json(row);
  } catch (err) {
    if (uniqueViolation(err)) fail(400, 'Bu isimde bir bolge zaten var.');
    throw err;
  }
});

async function loadRegion(req) {
  const id = parseId(req.params.id);
  const r = id && await db.one('SELECT r.*, t.dealer_id FROM regions r JOIN tenants t ON t.id = r.tenant_id WHERE r.id = $1', [id]);
  if (!r || !tenantVisible(req.user, { id: r.tenant_id, dealer_id: r.dealer_id })) fail(404, 'Bolge bulunamadi.');
  return r;
}

api.post('/regions/:id', auth.requireApi('branch.edit'), async (req, res) => {
  const r = await loadRegion(req);
  const name = req.body.name !== undefined ? cleanName(req.body.name, 'Bolge adi', 80) : r.name;
  const code = req.body.code !== undefined ? String(req.body.code || '').trim().slice(0, 20) || null : r.code;
  try {
    const row = await db.one('UPDATE regions SET name = $2, code = $3 WHERE id = $1 RETURNING *', [r.id, name, code]);
    await audit.log(req.user, 'region.updated', { entityType: 'region', entityId: r.id, dealerId: r.dealer_id, tenantId: r.tenant_id, branchId: null, details: { before: { name: r.name }, after: { name } } });
    res.json(row);
  } catch (err) {
    if (uniqueViolation(err)) fail(400, 'Bu isimde bir bolge zaten var.');
    throw err;
  }
});

api.delete('/regions/:id', auth.requireApi('branch.edit'), async (req, res) => {
  const r = await loadRegion(req);
  await db.query('DELETE FROM regions WHERE id = $1', [r.id]);
  await audit.log(req.user, 'region.deleted', { entityType: 'region', entityId: r.id, dealerId: r.dealer_id, tenantId: r.tenant_id, branchId: null, message: r.name });
  res.json({ ok: true });
});

// ======================= Subeler =======================
const BRANCH_SELECT = `
  SELECT b.*, d.name AS dealer_name, t.name AS tenant_name, r.name AS region_name,
         (SELECT count(*)::int FROM gateways g WHERE g.branch_id = b.id) AS gateway_count,
         (SELECT count(*)::int FROM devices dv WHERE dv.branch_id = b.id) AS device_count,
         (SELECT count(*)::int FROM users u WHERE u.branch_id = b.id) AS user_count,
         (SELECT count(*)::int FROM zones z WHERE z.branch_id = b.id) AS zone_count
    FROM branches b JOIN dealers d ON d.id = b.dealer_id JOIN tenants t ON t.id = b.tenant_id
    LEFT JOIN regions r ON r.id = b.region_id`;

function branchRes(b) { return { dealer_id: b.dealer_id, tenant_id: b.tenant_id, branch_id: b.id }; }

api.get('/branches', auth.requireApi(), async (req, res) => {
  const u = req.user;
  const params = [];
  const conds = [];
  if (!isCentral(u)) {
    params.push(u.dealer_id); conds.push(`b.dealer_id = $${params.length}`);
    if (u.tenant_id) { params.push(u.tenant_id); conds.push(`b.tenant_id = $${params.length}`); }
    const allowed = P.allowedBranches(u);
    if (allowed) { params.push(allowed); conds.push(`b.id = ANY($${params.length}::bigint[])`); }
  }
  const dealerFilter = optionalId(req.query.dealerId, 'Bayi');
  if (dealerFilter) { params.push(dealerFilter); conds.push(`b.dealer_id = $${params.length}`); }
  const tenantFilter = optionalId(req.query.tenantId, 'Firma');
  if (tenantFilter) { params.push(tenantFilter); conds.push(`b.tenant_id = $${params.length}`); }
  const regionFilter = optionalId(req.query.regionId, 'Bolge');
  if (regionFilter) { params.push(regionFilter); conds.push(`b.region_id = $${params.length}`); }
  res.json(await db.many(`${BRANCH_SELECT} WHERE ${conds.length ? conds.join(' AND ') : 'TRUE'} ORDER BY lower(d.name), lower(t.name), lower(b.name)`, params));
});

async function loadBranch(req, action) {
  const id = parseId(req.params.id);
  const branch = id && await db.one(`${BRANCH_SELECT} WHERE b.id = $1`, [id]);
  if (!branch || !inScope(req.user, branchRes(branch))) fail(404, 'Sube bulunamadi.');
  if (action && !P.canAt(req.user, action, branch.id)) fail(403, 'Bu sube icin yetkiniz yok.');
  return branch;
}

// Sube sagligi (yesil/sari/kirmizi): gateway cevrimdisi, basarisiz guncelleme.
api.get('/branches/:id', auth.requireApi(), async (req, res) => {
  const b = await loadBranch(req);
  res.json(b);
});

async function validateRegion(regionId, tenantId) {
  if (!regionId) return null;
  const r = await db.one('SELECT id FROM regions WHERE id = $1 AND tenant_id = $2', [regionId, tenantId]);
  if (!r) fail(400, 'Secilen bolge bu firmaya ait degil.');
  return regionId;
}

api.post('/branches', auth.requireApi('branch.create'), async (req, res) => {
  const u = req.user;
  if (u.branch_id) fail(403, 'Sube kullanicisi yeni sube acamaz.');
  const t = await targetTenant(req, req.body.tenantId ?? req.body.tenant_id);
  if (t.max_branches != null && t.branch_count >= t.max_branches) fail(400, `Firmanın şube limiti dolu (${t.max_branches}).`);
  const name = cleanName(req.body.name, 'Sube adi', 120);
  const tx = pickText(req.body, BRANCH_TEXT);
  const regionId = await validateRegion(optionalId(req.body.region_id ?? req.body.regionId, 'Bolge'), t.id);
  const lat = optionalCoord(req.body.lat, null, -90, 90);
  const lng = optionalCoord(req.body.lng, null, -180, 180);
  const st = branchSettings(req.body.settings, {});
  try {
    const row = await db.one(
      `INSERT INTO branches (dealer_id, tenant_id, region_id, name, code, contact_name, phone, email, address, city, district, postal_code, notes,
                             opening_hours, manager_name, erp_code, price_list_code, lat, lng, settings)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING *`,
      [t.dealer_id, t.id, regionId, name, tx.code, tx.contact_name, tx.phone, tx.email, tx.address, tx.city, tx.district, tx.postal_code, tx.notes,
        tx.opening_hours, tx.manager_name, tx.erp_code, tx.price_list_code, lat, lng, JSON.stringify(st)],
    );
    await audit.log(u, 'branch.created', { entityType: 'branch', entityId: row.id, dealerId: t.dealer_id, tenantId: t.id, branchId: row.id, message: name });
    res.json(row);
  } catch (err) {
    if (uniqueViolation(err)) fail(400, String(err.constraint).includes('code') ? 'Bu sube kodu bu firmada kullaniliyor.' : 'Bu firmada bu isimde bir sube zaten var.');
    throw err;
  }
});

api.post('/branches/:id', auth.requireApi('branch.edit'), async (req, res) => {
  const branch = await loadBranch(req, 'branch.edit');
  const b = req.body || {};
  const name = b.name !== undefined ? cleanName(b.name, 'Sube adi', 120) : branch.name;
  const active = b.active !== undefined ? !!b.active : branch.active;
  const tx = pickText(b, BRANCH_TEXT, branch);
  const regionId = b.region_id !== undefined || b.regionId !== undefined
    ? await validateRegion(optionalId(b.region_id ?? b.regionId, 'Bolge'), branch.tenant_id) : branch.region_id;
  const lat = optionalCoord(b.lat, branch.lat, -90, 90);
  const lng = optionalCoord(b.lng, branch.lng, -180, 180);
  const st = branchSettings(b.settings, branch.settings);
  try {
    const row = await db.one(
      `UPDATE branches SET name=$2, active=$3, code=$4, contact_name=$5, phone=$6, email=$7, address=$8, city=$9, district=$10, postal_code=$11,
              notes=$12, opening_hours=$13, manager_name=$14, erp_code=$15, price_list_code=$16, region_id=$17, lat=$18, lng=$19, settings=$20
        WHERE id = $1 RETURNING *`,
      [branch.id, name, active, tx.code, tx.contact_name, tx.phone, tx.email, tx.address, tx.city, tx.district, tx.postal_code, tx.notes,
        tx.opening_hours, tx.manager_name, tx.erp_code, tx.price_list_code, regionId, lat, lng, JSON.stringify(st)],
    );
    if (branch.active && !active) {
      await db.query('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE branch_id = $1)', [branch.id]);
    }
    await audit.log(req.user, 'branch.updated', {
      entityType: 'branch', entityId: branch.id, dealerId: branch.dealer_id, tenantId: branch.tenant_id, branchId: branch.id,
      details: { before: { name: branch.name, active: branch.active, region: branch.region_id, settings: branch.settings }, after: { name, active, region: regionId, settings: st } },
    });
    res.json(row);
  } catch (err) {
    if (uniqueViolation(err)) fail(400, String(err.constraint).includes('code') ? 'Bu sube kodu bu firmada kullaniliyor.' : 'Bu firmada bu isimde bir sube zaten var.');
    throw err;
  }
});

// Silinen subenin gateway ve cihazlari firma seviyesine duser (branch_id =
// NULL); subeye bagli kullanici varsa silme reddedilir.
api.delete('/branches/:id', auth.requireApi('branch.delete'), async (req, res) => {
  const branch = await loadBranch(req, 'branch.delete');
  if (branch.user_count > 0) fail(400, `Bu subeye bagli ${branch.user_count} kullanici var; once onlari silin veya baska subeye tasiyin.`);
  await db.tx(async (c) => {
    await c.query('UPDATE devices SET branch_id = NULL, zone_id = NULL WHERE branch_id = $1', [branch.id]);
    await c.query('DELETE FROM branches WHERE id = $1', [branch.id]);
  });
  await audit.log(req.user, 'branch.deleted', { entityType: 'branch', entityId: branch.id, dealerId: branch.dealer_id, tenantId: branch.tenant_id, branchId: null, message: branch.name });
  res.json({ ok: true });
});

// ======================= Reyon / koridor / gondol / raf / sira =======================
// Agac: her dugumun yolu ("Manav > Koridor 3 > Gondol B > Raf 2") hesaplanir.
async function zoneTree(branchId) {
  const rows = await db.many(
    `SELECT z.*, (SELECT count(*)::int FROM devices dv WHERE dv.zone_id = z.id) AS device_count
       FROM zones z WHERE z.branch_id = $1 ORDER BY z.sort, lower(z.name)`, [branchId]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const r of rows) {
    const names = [];
    let cur = r;
    let guard = 0;
    while (cur && guard++ < 10) { names.unshift(cur.name); cur = cur.parent_id ? byId.get(cur.parent_id) : null; }
    r.path = names.join(' › ');
  }
  return rows;
}

api.get('/branches/:id/zones', auth.requireApi(), async (req, res) => {
  const b = await loadBranch(req);
  res.json(await zoneTree(b.id));
});

// Tum gorunur reyon/raf dugumleri (etiket formlarindaki secim listesi icin).
api.get('/zones', auth.requireApi(), async (req, res) => {
  const branchId = optionalId(req.query.branchId, 'Sube');
  if (!branchId) fail(400, 'Sube secilmeli.');
  req.params.id = String(branchId);
  const b = await loadBranch(req);
  res.json(await zoneTree(b.id));
});

async function loadZone(req) {
  const id = parseId(req.params.id);
  const z = id && await db.one('SELECT z.*, b.dealer_id, b.tenant_id FROM zones z JOIN branches b ON b.id = z.branch_id WHERE z.id = $1', [id]);
  if (!z || !inScope(req.user, { dealer_id: z.dealer_id, tenant_id: z.tenant_id, branch_id: z.branch_id })) fail(404, 'Konum bulunamadi.');
  if (!P.canAt(req.user, 'branch.edit', z.branch_id)) fail(403, 'Bu sube icin yetkiniz yok.');
  return z;
}

async function validateParent(parentId, branchId) {
  if (!parentId) return null;
  const p = await db.one('SELECT id FROM zones WHERE id = $1 AND branch_id = $2', [parentId, branchId]);
  if (!p) fail(400, 'Ust konum bu subeye ait degil.');
  return parentId;
}

// { branchId, parentId?, type, name, code? }  veya toplu: { ..., prefix, from, to } ("Raf 1".."Raf 10")
api.post('/zones', auth.requireApi('branch.edit'), async (req, res) => {
  const b = req.body || {};
  req.params.id = String(parseId(b.branchId) || '');
  const branch = await loadBranch(req, 'branch.edit');
  const type = ZONE_TYPES.includes(b.type) ? b.type : fail(400, 'Konum tipi gecersiz (reyon, koridor, gondol, raf, sira).');
  const parentId = await validateParent(optionalId(b.parentId, 'Ust konum'), branch.id);
  const names = [];
  if (b.prefix !== undefined && b.from !== undefined) {
    const from = parseInt(b.from, 10);
    const to = parseInt(b.to, 10);
    if (!(from >= 0 && to >= from && to - from < 200)) fail(400, 'Aralik gecersiz (en fazla 200).');
    for (let i = from; i <= to; i++) names.push(`${String(b.prefix).trim()} ${i}`.trim());
  } else {
    names.push(cleanName(b.name, 'Konum adi', 80));
  }
  const rows = [];
  await db.tx(async (c) => {
    let sort = 0;
    for (const n of names) {
      rows.push((await c.query('INSERT INTO zones (branch_id, parent_id, type, name, code, sort) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [branch.id, parentId, type, n.slice(0, 80), names.length === 1 ? (String(b.code || '').trim().slice(0, 30) || null) : null, sort++])).rows[0]);
    }
  });
  await audit.log(req.user, 'zone.created', { entityType: 'branch', entityId: branch.id, dealerId: branch.dealer_id, tenantId: branch.tenant_id, branchId: branch.id, message: `${names.length} konum (${type}): ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}` });
  res.json(rows.length === 1 ? rows[0] : rows);
});

api.post('/zones/:id', auth.requireApi('branch.edit'), async (req, res) => {
  const z = await loadZone(req);
  const b = req.body || {};
  const name = b.name !== undefined ? cleanName(b.name, 'Konum adi', 80) : z.name;
  const type = b.type !== undefined ? (ZONE_TYPES.includes(b.type) ? b.type : fail(400, 'Konum tipi gecersiz.')) : z.type;
  const code = b.code !== undefined ? String(b.code || '').trim().slice(0, 30) || null : z.code;
  let parentId = z.parent_id;
  if (b.parentId !== undefined) {
    parentId = await validateParent(optionalId(b.parentId, 'Ust konum'), z.branch_id);
    // Dongu kontrolu: kendi altina tasinamaz.
    let cur = parentId;
    let guard = 0;
    while (cur && guard++ < 20) {
      if (cur === z.id) fail(400, 'Konum kendi altina tasinamaz.');
      cur = (await db.one('SELECT parent_id FROM zones WHERE id = $1', [cur])).parent_id;
    }
  }
  const sort = b.sort !== undefined ? parseInt(b.sort, 10) || 0 : z.sort;
  const row = await db.one('UPDATE zones SET name=$2, type=$3, code=$4, parent_id=$5, sort=$6 WHERE id = $1 RETURNING *', [z.id, name, type, code, parentId, sort]);
  res.json(row);
});

api.delete('/zones/:id', auth.requireApi('branch.edit'), async (req, res) => {
  const z = await loadZone(req);
  await db.query('DELETE FROM zones WHERE id = $1', [z.id]);
  await audit.log(req.user, 'zone.deleted', { entityType: 'branch', entityId: z.branch_id, dealerId: z.dealer_id, tenantId: z.tenant_id, branchId: z.branch_id, message: z.name });
  res.json({ ok: true });
});

module.exports = { api, tenantVisible, loadTenant, sendInvite };
