// Urunler (fiyatin tek kaynagi), etiket <-> urun eslestirme, ekran basina
// varsayilan sablon ve "degisenleri etiketlere gonder".
//
// Urun bayiye aittir (subeler ayni urun listesini kullanir). Urun guncellenince
// bagli etiketler "bekleyen" (needs_sync) olur; gonderim src/labelsync.js ile
// yapilir: her etiket kendi ekranina uygun sablonla cizilir, etikette ayni
// goruntu varsa atlanir.
const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const sync = require('../labelsync');
const P = require('../permissions');
const { isCentral, inScope, scopeSql } = P;
const { fail, parseId, optionalId } = require('./util');
const { normalizeSerial, IMPORT_MAX_ROWS } = require('./devices');

const api = express.Router();
const requireView = auth.requireApi('product.view');
const requireCreate = auth.requireApi('product.create');
const requireEdit = auth.requireApi('product.edit');
const requireDelete = auth.requireApi('product.delete');
const requireAssign = auth.requireApi('device.assign');

// Etikette gorunen alanlar: bunlar degisince bagli etiketler guncellenmeli.
const DISPLAY_KEYS = ['code', 'barcode', 'name', 'subtitle', 'unit', 'price', 'old_price', 'campaign_text', 'extra', 'active'];

function text(v, max) {
  const s = String(v == null ? '' : v).trim().slice(0, max);
  return s || null;
}

// '189,90' / '1.234,56' / '189.90' / 189.9 -> 189.9 ; bos -> null
function parsePrice(v, label) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0) fail(400, `${label} geçersiz.`);
    return Math.round(v * 100) / 100;
  }
  let s = String(v).replace(/\s|TL|₺/gi, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 9999999999) fail(400, `${label} geçersiz: "${v}"`);
  return Math.round(n * 100) / 100;
}

function view(p) {
  return {
    id: p.id, dealerId: p.dealer_id, dealerName: p.dealer_name || null, tenantId: p.tenant_id, tenantName: p.tenant_name || null,
    code: p.code, barcode: p.barcode, name: p.name, subtitle: p.subtitle, category: p.category, unit: p.unit,
    price: p.price != null ? Number(p.price) : null, oldPrice: p.old_price != null ? Number(p.old_price) : null,
    priceText: sync.formatPrice(p.price), oldPriceText: sync.formatPrice(p.old_price),
    campaignText: p.campaign_text, icerik: (p.extra && p.extra.icerik) || '', birimFiyat: (p.extra && p.extra.birim_fiyat) || '',
    active: p.active, source: p.source, updatedAt: p.updated_at,
    deviceCount: p.device_count != null ? p.device_count : undefined,
    pendingCount: p.pending_count != null ? p.pending_count : undefined,
  };
}

// Urun firma seviyesindedir: merkez hepsini, bayi kendi firmalarini, firma
// kullanicilari (subeler dahil) firmanin urun listesini gorur.
function productScope(user, params, alias = 'p') {
  return P.tenantScopeSql(user, alias, params);
}

function productVisible(user, p) {
  if (isCentral(user)) return true;
  if (Number(p.dealer_id) !== Number(user.dealer_id)) return false;
  return !user.tenant_id || Number(p.tenant_id) === Number(user.tenant_id);
}

// Yazma islemleri icin firma: firma kullanicisinda kendi firmasi, bayi/merkezde
// istekten (tek firma varsa o). Doner: { tenantId, dealerId }
async function targetTenant(user, raw) {
  let id = user.tenant_id || optionalId(raw, 'Firma');
  if (!id) {
    const params = [];
    const rows = await db.many(`SELECT id FROM tenants t WHERE ${isCentral(user) ? 'TRUE' : `t.dealer_id = $${params.push(user.dealer_id)}`} ORDER BY id LIMIT 2`, params);
    if (rows.length === 1) id = rows[0].id;
  }
  if (!id) fail(400, 'Firma seçilmeli.');
  const t = await db.one('SELECT id, dealer_id FROM tenants WHERE id = $1', [id]);
  if (!t || !productVisible(user, { dealer_id: t.dealer_id, tenant_id: t.id })) fail(400, 'Firma bulunamadı.');
  return { tenantId: t.id, dealerId: t.dealer_id };
}

function canWriteProduct(user, p) {
  if (isCentral(user)) return user.role === 'super_admin';
  return productVisible(user, p);
}

async function loadProduct(req, forWrite) {
  const id = parseId(req.params.id);
  const p = id && await db.one('SELECT p.*, d.name AS dealer_name, t.name AS tenant_name FROM products p JOIN dealers d ON d.id = p.dealer_id JOIN tenants t ON t.id = p.tenant_id WHERE p.id = $1', [id]);
  if (!p || !productVisible(req.user, p)) fail(404, 'Ürün bulunamadı.');
  if (forWrite && !canWriteProduct(req.user, p)) fail(403, 'Bu ürünü değiştirme yetkiniz yok.');
  return p;
}

// Fiyat alani degisiyorsa price.edit izni gerekir (urun bilgisi duzenleyebilen
// ama fiyat degistiremeyen roller icin: reyon personeli, bayi teknisyeni).
function assertPriceChange(user, cur, next) {
  const changed = ['price', 'old_price'].some((k) => (cur[k] == null ? null : Number(cur[k])) !== (next[k] == null ? null : Number(next[k])));
  if (changed && !P.can(user, 'price.edit')) fail(403, 'Fiyat değiştirme yetkiniz yok.');
  return changed;
}

// Istek govdesinden urun alanlari (sadece verilenler).
function productInput(b, current = {}) {
  const has = (k) => b[k] !== undefined;
  const out = {
    code: has('code') ? text(b.code, 60) : current.code,
    barcode: has('barcode') ? text(String(b.barcode == null ? '' : b.barcode).replace(/\s/g, ''), 32) : current.barcode,
    name: has('name') ? text(b.name, 200) : current.name,
    subtitle: has('subtitle') ? text(b.subtitle, 200) : current.subtitle,
    category: has('category') ? text(b.category, 60) : current.category,
    unit: has('unit') ? text(b.unit, 20) : current.unit,
    price: has('price') ? parsePrice(b.price, 'Fiyat') : (current.price != null ? Number(current.price) : null),
    old_price: has('oldPrice') ? parsePrice(b.oldPrice, 'Eski fiyat') : (current.old_price != null ? Number(current.old_price) : null),
    campaign_text: has('campaignText') ? text(b.campaignText, 120) : current.campaign_text,
    extra: { ...(current.extra || {}) },
    active: has('active') ? !!b.active : (current.active !== undefined ? current.active : true),
  };
  if (!out.name) fail(400, 'Ürün adı boş olamaz.');
  // Ek alanlar (extra): icerik, birim_fiyat ("1.800,00 TL/KG" - etikette
  // zorunlu birim fiyat). Bos olanlar saklanmaz.
  if (has('icerik')) out.extra.icerik = String(b.icerik || '').slice(0, 2000);
  if (has('birimFiyat')) out.extra.birim_fiyat = String(b.birimFiyat || '').trim().slice(0, 40);
  for (const k of ['icerik', 'birim_fiyat']) if (!out.extra[k]) delete out.extra[k];
  return out;
}

function displayChanged(a, b) {
  return DISPLAY_KEYS.some((k) => {
    const x = a[k], y = b[k];
    if (k === 'price' || k === 'old_price') return (x == null ? null : Number(x)) !== (y == null ? null : Number(y));
    if (k === 'extra') return sync.stable(x || {}) !== sync.stable(y || {});
    return (x == null ? null : x) !== (y == null ? null : y);
  });
}

function newCode() {
  return 'U' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

// ---------------- Urunler ----------------
api.get('/products', requireView, async (req, res) => {
  const params = [];
  const conds = [productScope(req.user, params)];
  const q = String(req.query.q || '').trim().toLocaleLowerCase('tr');
  if (q) {
    params.push('%' + q + '%');
    conds.push(`(lower(p.name) LIKE $${params.length} OR lower(p.code) LIKE $${params.length} OR p.barcode LIKE $${params.length})`);
  }
  if (req.query.category) { params.push(String(req.query.category)); conds.push(`p.category = $${params.length}`); }
  if (req.query.filter === 'pending') conds.push('EXISTS (SELECT 1 FROM devices x WHERE x.product_id = p.id AND (x.needs_sync OR x.last_update_ok IS FALSE))');
  if (req.query.filter === 'unbound') conds.push('NOT EXISTS (SELECT 1 FROM devices x WHERE x.product_id = p.id)');
  const tenantFilter = optionalId(req.query.tenantId, 'Firma');
  if (tenantFilter) { params.push(tenantFilter); conds.push(`p.tenant_id = $${params.length}`); }
  const dparams = [];
  const devScope = scopeSql(req.user, 'x', dparams).replace(/\$(\d+)/g, (_, n) => '$' + (Number(n) + params.length));
  const rows = await db.many(
    `SELECT p.*, d.name AS dealer_name, t.name AS tenant_name,
            (SELECT count(*)::int FROM devices x WHERE x.product_id = p.id AND ${devScope}) AS device_count,
            (SELECT count(*)::int FROM devices x WHERE x.product_id = p.id AND ${devScope} AND (x.needs_sync OR x.last_update_ok IS FALSE)) AS pending_count
       FROM products p JOIN dealers d ON d.id = p.dealer_id JOIN tenants t ON t.id = p.tenant_id
      WHERE ${conds.join(' AND ')}
      ORDER BY lower(p.name) LIMIT 2000`,
    params.concat(dparams),
  );
  const cparams = [];
  const cats = await db.many(`SELECT DISTINCT p.category FROM products p WHERE ${productScope(req.user, cparams)} AND p.category IS NOT NULL ORDER BY 1`, cparams);
  res.json({ products: rows.map(view), categories: cats.map((c) => c.category) });
});

api.get('/products/:id', requireView, async (req, res) => {
  const p = await loadProduct(req, false);
  const params = [p.id];
  const devices = await db.many(
    `SELECT dv.id, dv.name, dv.state, dv.needs_sync, dv.last_update_ok, dv.last_update_at, dv.last_update_message,
            m.name AS model_name, g.name AS gateway_name, b.name AS branch_name
       FROM devices dv LEFT JOIN screen_models m ON m.id = dv.model_id LEFT JOIN gateways g ON g.id = dv.gateway_id
       LEFT JOIN branches b ON b.id = dv.branch_id
      WHERE dv.product_id = $1 AND ${scopeSql(req.user, 'dv', params)} ORDER BY dv.id`,
    params,
  );
  res.json({
    ...view(p),
    devices: devices.map((d) => ({
      serial: d.id, name: d.name, state: d.state, modelName: d.model_name, gatewayName: d.gateway_name, branchName: d.branch_name,
      pending: d.needs_sync || d.last_update_ok === false, lastUpdateOk: d.last_update_ok, lastUpdateAt: d.last_update_at,
      lastUpdateMessage: d.last_update_message,
    })),
  });
});

api.post('/products', requireCreate, async (req, res) => {
  const b = req.body || {};
  const { dealerId, tenantId } = await targetTenant(req.user, b.tenantId);
  const p = productInput(b);
  assertPriceChange(req.user, {}, p);
  p.code = p.code || p.barcode || newCode();
  let row;
  try {
    row = await db.one(
      `INSERT INTO products (dealer_id, tenant_id, code, barcode, name, subtitle, category, unit, price, old_price, campaign_text, extra, active, source, updated_by)
       VALUES ($1, $14, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'panel', $13) RETURNING id`,
      [dealerId, p.code, p.barcode, p.name, p.subtitle, p.category, p.unit, p.price, p.old_price, p.campaign_text, JSON.stringify(p.extra), p.active, req.user.id, tenantId],
    );
  } catch (err) {
    if (err.code === '23505') fail(409, `"${p.code}" stok kodlu ürün zaten var.`);
    throw err;
  }
  await audit.log(req.user, 'product.created', { entityType: 'product', entityId: row.id, dealerId, tenantId, branchId: null, message: `${p.name} (${p.code})` });
  res.json({ id: row.id });
});

// Toplu ekle / guncelle (Excel; ileride dis API ayni bicimi kullanir).
//   { dealerId?, rows: [{ code, barcode, name, subtitle, category, unit, price, oldPrice, campaignText, icerik }] }
// Eslesme stok koduna gore; stok kodu bossa barkoda gore. Etikette gorunen
// alani degisen urunlerin etiketleri bekleyen olur.
api.post('/products/import', requireCreate, async (req, res) => {
  const b = req.body || {};
  const { dealerId, tenantId } = await targetTenant(req.user, b.tenantId);
  const canPrice = P.can(req.user, 'price.edit');
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!rows.length) fail(400, 'İçe aktarılacak satır yok.');
  if (rows.length > IMPORT_MAX_ROWS) fail(400, `Tek seferde en fazla ${IMPORT_MAX_ROWS} satır aktarılabilir.`);
  const source = b.source === 'api' ? 'api' : 'excel';
  const result = { created: 0, updated: 0, unchanged: 0, errors: [], changedProducts: 0 };
  const changedIds = [];
  await db.tx(async (c) => {
    const seen = new Set();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || {};
      try {
        const code = text(r.code, 60);
        const barcode = text(String(r.barcode == null ? '' : r.barcode).replace(/\s/g, ''), 32);
        if (!code && !barcode) fail(400, 'Stok kodu veya barkod gerekli.');
        const key = (code || '#' + barcode).toLocaleLowerCase('tr');
        if (seen.has(key)) fail(400, 'Listede tekrar ediyor (ilk satır kullanıldı).');
        seen.add(key);
        const cur = code
          ? (await c.query('SELECT * FROM products WHERE tenant_id = $1 AND lower(code) = lower($2)', [tenantId, code])).rows[0]
          : (await c.query('SELECT * FROM products WHERE tenant_id = $1 AND barcode = $2 ORDER BY id LIMIT 1', [tenantId, barcode])).rows[0];
        const input = { ...r };
        if (!code) delete input.code;
        // Fiyat yetkisi yoksa fiyat sutunlari yok sayilir (urun bilgisi yine guncellenir).
        if (!canPrice) { delete input.price; delete input.oldPrice; }
        const p = productInput(input, cur || {});
        p.code = p.code || (cur && cur.code) || barcode || newCode();
        if (!cur) {
          await c.query(
            `INSERT INTO products (dealer_id, tenant_id, code, barcode, name, subtitle, category, unit, price, old_price, campaign_text, extra, active, source, updated_by)
             VALUES ($1, $15, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
            [dealerId, p.code, p.barcode, p.name, p.subtitle, p.category, p.unit, p.price, p.old_price, p.campaign_text, JSON.stringify(p.extra), p.active, source, req.user.id, tenantId],
          );
          result.created++;
        } else if (displayChanged(cur, p) || (cur.category || null) !== (p.category || null)) {
          await c.query(
            `UPDATE products SET code = $2, barcode = $3, name = $4, subtitle = $5, category = $6, unit = $7, price = $8, old_price = $9,
                                 campaign_text = $10, extra = $11, active = $12, source = $13, updated_by = $14, updated_at = now()
              WHERE id = $1`,
            [cur.id, p.code, p.barcode, p.name, p.subtitle, p.category, p.unit, p.price, p.old_price, p.campaign_text, JSON.stringify(p.extra), p.active, source, req.user.id],
          );
          result.updated++;
          if (displayChanged(cur, p)) changedIds.push(cur.id);
        } else {
          result.unchanged++;
        }
      } catch (err) {
        if (!err.status) throw err;
        result.errors.push({ row: i + 1, message: err.message.replace(/^HATA:\s*/, '') });
      }
    }
    await sync.markProducts(c, changedIds);
  });
  result.changedProducts = changedIds.length;
  const n = changedIds.length ? await db.one('SELECT count(*)::int AS n FROM devices WHERE product_id = ANY($1::bigint[])', [changedIds]) : { n: 0 };
  result.affectedDevices = n.n;
  await audit.log(req.user, 'product.imported', {
    entityType: 'product', dealerId, tenantId, branchId: null,
    message: `${result.created} yeni, ${result.updated} güncellendi, ${result.unchanged} aynı, ${result.errors.length} hatalı (${source})`,
  });
  res.json(result);
});

api.post('/products/:id', auth.requireApi('product.view'), async (req, res) => {
  const cur = await loadProduct(req, true);
  const p = productInput(req.body || {}, cur);
  p.code = p.code || cur.code;
  const priceChanged = assertPriceChange(req.user, cur, p);
  const otherChanged = ['code', 'barcode', 'name', 'subtitle', 'category', 'unit', 'campaign_text', 'active'].some((k) => (cur[k] ?? null) !== (p[k] ?? null))
    || sync.stable(cur.extra || {}) !== sync.stable(p.extra || {});
  if (otherChanged && !P.can(req.user, 'product.edit')) fail(403, 'Ürün bilgisini değiştirme yetkiniz yok.');
  if (!priceChanged && !otherChanged && !P.can(req.user, 'product.edit') && !P.can(req.user, 'price.edit')) fail(403, 'Bu işlem için yetkiniz yok.');
  const changed = displayChanged(cur, p);
  try {
    await db.tx(async (c) => {
      await c.query(
        `UPDATE products SET code = $2, barcode = $3, name = $4, subtitle = $5, category = $6, unit = $7, price = $8, old_price = $9,
                             campaign_text = $10, extra = $11, active = $12, source = 'panel', updated_by = $13, updated_at = now()
          WHERE id = $1`,
        [cur.id, p.code, p.barcode, p.name, p.subtitle, p.category, p.unit, p.price, p.old_price, p.campaign_text, JSON.stringify(p.extra), p.active, req.user.id],
      );
      if (changed) await sync.markProducts(c, [cur.id]);
    });
  } catch (err) {
    if (err.code === '23505') fail(409, `"${p.code}" stok kodlu başka bir ürün var.`);
    throw err;
  }
  const n = await db.one('SELECT count(*)::int AS n FROM devices WHERE product_id = $1', [cur.id]);
  await audit.log(req.user, 'product.updated', {
    entityType: 'product', entityId: cur.id, dealerId: cur.dealer_id, tenantId: cur.tenant_id, branchId: null,
    message: `${p.name}${changed ? '' : ' (etikette görünen değişiklik yok)'}`,
    details: { before: { price: cur.price, oldPrice: cur.old_price }, after: { price: p.price, oldPrice: p.old_price } },
  });
  res.json({ ok: true, changed, deviceCount: n.n });
});

api.delete('/products/:id', requireDelete, async (req, res) => {
  const p = await loadProduct(req, true);
  await db.tx(async (c) => {
    await c.query('UPDATE devices SET product_id = NULL, needs_sync = FALSE WHERE product_id = $1', [p.id]);
    await c.query('DELETE FROM products WHERE id = $1', [p.id]);
  });
  await audit.log(req.user, 'product.deleted', { entityType: 'product', entityId: p.id, dealerId: p.dealer_id, tenantId: p.tenant_id, branchId: null, message: `${p.name} (${p.code})` });
  res.json({ ok: true });
});

// ---------------- Etiket <-> urun eslestirme ----------------
// { productId } | { code } | { barcode } | { productId: null } (eslestirmeyi kaldir)
api.post('/devices/:serial/product', requireAssign, async (req, res) => {
  const serial = normalizeSerial(req.params.serial);
  const dv = await db.one('SELECT id, dealer_id, tenant_id, branch_id, product_id FROM devices WHERE id = $1', [serial]);
  if (!dv || !inScope(req.user, dv)) fail(404, 'Etiket bulunamadı. Önce Cihazlar sayfasından ekleyin.');
  if (!P.canAt(req.user, 'device.assign', dv.branch_id)) fail(403, 'Bu şubede eşleştirme yetkiniz yok.');
  if (!dv.tenant_id) fail(400, 'Etiket henüz bir firmaya atanmamış.');
  const b = req.body || {};
  let product = null;
  if (b.productId) {
    product = await db.one('SELECT id, name, dealer_id, tenant_id FROM products WHERE id = $1', [optionalId(b.productId, 'Ürün')]);
  } else if (b.code) {
    product = await db.one('SELECT id, name, dealer_id, tenant_id FROM products WHERE tenant_id = $1 AND lower(code) = lower($2)', [dv.tenant_id, String(b.code).trim()]);
  } else if (b.barcode) {
    product = await db.one('SELECT id, name, dealer_id, tenant_id FROM products WHERE tenant_id = $1 AND barcode = $2 ORDER BY id LIMIT 1', [dv.tenant_id, String(b.barcode).replace(/\s/g, '')]);
  }
  const unbind = !b.productId && !b.code && !b.barcode;
  if (!unbind && !product) fail(404, 'Ürün bulunamadı.');
  if (product && Number(product.tenant_id) !== Number(dv.tenant_id)) fail(400, 'Ürün ile etiket aynı firmaya ait değil.');
  const pid = product ? product.id : null;
  await db.query('UPDATE devices SET product_id = $2, needs_sync = $3 WHERE id = $1', [serial, pid, !!pid]);
  await audit.log(req.user, 'device.product', {
    entityType: 'device', entityId: serial, dealerId: dv.dealer_id, tenantId: dv.tenant_id, branchId: dv.branch_id,
    message: product ? `${product.name} ürününe bağlandı` : 'Ürün bağlantısı kaldırıldı',
    details: { before: { productId: dv.product_id }, after: { productId: pid } },
  });
  res.json({ ok: true, serial, productId: pid, productName: product ? product.name : null });
});

// Etikete ozel sablon (bos = ekran varsayilani).
api.post('/devices/:serial/template', auth.requireApi('device.edit'), async (req, res) => {
  const serial = normalizeSerial(req.params.serial);
  const dv = await db.one('SELECT id, dealer_id, tenant_id, branch_id FROM devices WHERE id = $1', [serial]);
  if (!dv || !inScope(req.user, dv)) fail(404, 'Etiket bulunamadı.');
  if (!P.canAt(req.user, 'device.edit', dv.branch_id)) fail(403, 'Bu şubede yetkiniz yok.');
  const designId = optionalId((req.body || {}).designId, 'Şablon');
  if (designId) {
    const d = await db.one(
      `SELECT id FROM designs WHERE id = $1 AND NOT archived
          AND (dealer_id IS NULL OR (dealer_id = $2 AND (tenant_id IS NULL OR tenant_id = $3)))`, [designId, dv.dealer_id, dv.tenant_id]);
    if (!d) fail(404, 'Şablon bulunamadı.');
  }
  await db.query('UPDATE devices SET template_id = $2, needs_sync = (product_id IS NOT NULL) WHERE id = $1', [serial, designId]);
  await audit.log(req.user, 'device.template', {
    entityType: 'device', entityId: serial, dealerId: dv.dealer_id, tenantId: dv.tenant_id, branchId: dv.branch_id,
    message: designId ? `Etikete özel şablon #${designId}` : 'Ekran varsayılan şablonuna döndü',
  });
  res.json({ ok: true });
});

// ---------------- Ekran basina varsayilan sablon ----------------
// Uc seviye: merkez (tum bayiler), bayi (tum firmalari), firma. Etiketin
// sablonu: etikete ozel > firma > bayi > merkez > o ekranin ilk hazir sablonu.
// Sorgu: ?dealerId= ?tenantId= (merkez/bayi baska bir kapsami yonetirken)
function templateOwner(user, q) {
  if (user.tenant_id) return { dealerId: user.dealer_id, tenantId: user.tenant_id };
  if (isCentral(user)) return { dealerId: optionalId(q.dealerId, 'Bayi'), tenantId: optionalId(q.tenantId, 'Firma') };
  return { dealerId: user.dealer_id, tenantId: optionalId(q.tenantId, 'Firma') };
}

api.get('/screen-model-templates', requireView, async (req, res) => {
  const o = templateOwner(req.user, req.query);
  if (o.tenantId) {
    const t = await db.one('SELECT dealer_id FROM tenants WHERE id = $1', [o.tenantId]);
    if (!t || !productVisible(req.user, { dealer_id: t.dealer_id, tenant_id: o.tenantId })) fail(404, 'Firma bulunamadı.');
    o.dealerId = t.dealer_id;
  }
  const rows = await db.many(
    `SELECT m.id, m.code, m.name, m.width_px, m.height_px, m.colors, m.diagonal_in,
            g.design_id AS global_design_id, gd.name AS global_design_name,
            dl.design_id AS dealer_design_id, dd.name AS dealer_design_name,
            tl.design_id AS tenant_design_id, tdd.name AS tenant_design_name,
            (SELECT count(*)::int FROM devices dv WHERE dv.model_id = m.id AND ($1::bigint IS NULL OR dv.dealer_id = $1)
                                                  AND ($2::bigint IS NULL OR dv.tenant_id = $2)) AS device_count,
            (SELECT count(*)::int FROM designs ds WHERE ds.screen_model_id = m.id AND NOT ds.archived
                AND (ds.dealer_id IS NULL OR (ds.dealer_id = $1 AND (ds.tenant_id IS NULL OR ds.tenant_id = $2)))) AS design_count
       FROM screen_models m
       LEFT JOIN screen_model_templates g ON g.model_id = m.id AND g.dealer_id IS NULL AND g.tenant_id IS NULL
       LEFT JOIN designs gd ON gd.id = g.design_id
       LEFT JOIN screen_model_templates dl ON dl.model_id = m.id AND dl.dealer_id = $1 AND dl.tenant_id IS NULL
       LEFT JOIN designs dd ON dd.id = dl.design_id
       LEFT JOIN screen_model_templates tl ON tl.model_id = m.id AND tl.tenant_id = $2
       LEFT JOIN designs tdd ON tdd.id = tl.design_id
      WHERE m.active
      ORDER BY m.diagonal_in, m.colors, m.name`,
    [o.dealerId, o.tenantId],
  );
  res.json({
    dealerId: o.dealerId, tenantId: o.tenantId,
    level: o.tenantId ? 'tenant' : o.dealerId ? 'dealer' : 'global',
    models: rows.map((r) => ({
      id: r.id, code: r.code, name: r.name, width: r.width_px, height: r.height_px, colors: r.colors,
      diagonal: r.diagonal_in != null ? Number(r.diagonal_in) : null, legacy: sync.isLegacyModel(r),
      globalDesignId: r.global_design_id, globalDesignName: r.global_design_name,
      dealerDesignId: r.dealer_design_id, dealerDesignName: r.dealer_design_name,
      tenantDesignId: r.tenant_design_id, tenantDesignName: r.tenant_design_name,
      deviceCount: r.device_count, designCount: r.design_count,
    })),
  });
});

//   { dealerId?, tenantId?, modelId, designId | null }
api.post('/screen-model-templates', auth.requireApi('design.approve'), async (req, res) => {
  const b = req.body || {};
  const o = templateOwner(req.user, b);
  if (isCentral(req.user) && req.user.role !== 'super_admin') fail(403, 'Değiştirme yetkiniz yok.');
  if (req.user.branch_id || req.user.branchRoles) {
    // Sube kullanicisi firma geneli varsayilani degistiremez.
    if (!P.can(req.user, 'tenant.edit')) fail(403, 'Ekran şablonlarını firma yöneticisi değiştirebilir.');
  }
  if (o.tenantId) {
    const t = await db.one('SELECT dealer_id FROM tenants WHERE id = $1', [o.tenantId]);
    if (!t || !productVisible(req.user, { dealer_id: t.dealer_id, tenant_id: o.tenantId })) fail(404, 'Firma bulunamadı.');
    o.dealerId = t.dealer_id;
  }
  const modelId = optionalId(b.modelId, 'Ekran modeli');
  if (!modelId || !(await db.one('SELECT id FROM screen_models WHERE id = $1', [modelId]))) fail(400, 'Ekran modeli bulunamadı.');
  const designId = optionalId(b.designId, 'Şablon');
  if (designId) {
    const d = await db.one('SELECT id, dealer_id, tenant_id FROM designs WHERE id = $1 AND NOT archived', [designId]);
    const ok = d && (d.dealer_id === null || (Number(d.dealer_id) === Number(o.dealerId) && (d.tenant_id === null || Number(d.tenant_id) === Number(o.tenantId))));
    if (!ok) fail(404, 'Şablon bulunamadı (merkez şablonu, bayinin paylaştığı şablon veya bu firmanın tasarımı olmalı).');
  }
  await db.tx(async (c) => {
    await c.query('DELETE FROM screen_model_templates WHERE dealer_id IS NOT DISTINCT FROM $1 AND tenant_id IS NOT DISTINCT FROM $2 AND model_id = $3', [o.dealerId, o.tenantId, modelId]);
    if (designId) await c.query('INSERT INTO screen_model_templates (dealer_id, tenant_id, model_id, design_id) VALUES ($1, $2, $3, $4)', [o.dealerId, o.tenantId, modelId, designId]);
    // Bu ekrandaki, kendine ozel sablonu olmayan bagli etiketler guncellenmeli.
    await c.query(
      `UPDATE devices SET needs_sync = TRUE
        WHERE model_id = $1 AND template_id IS NULL AND product_id IS NOT NULL
          AND ($2::bigint IS NULL OR dealer_id = $2) AND ($3::bigint IS NULL OR tenant_id = $3)`,
      [modelId, o.dealerId, o.tenantId],
    );
  });
  await audit.log(req.user, 'design.default_set', {
    entityType: 'screen_model', entityId: modelId, dealerId: o.dealerId, tenantId: o.tenantId, branchId: null,
    message: designId ? `Varsayılan şablon #${designId}` : 'Varsayılan kaldırıldı',
  });
  res.json({ ok: true });
});

// ---------------- Degisenleri etiketlere gonder ----------------
api.get('/label-sync/pending', requireView, async (req, res) => {
  const params = [];
  const r = await db.one(
    `SELECT count(*)::int AS pending,
            count(DISTINCT dv.product_id)::int AS products
       FROM devices dv WHERE ${scopeSql(req.user, 'dv', params)} AND dv.product_id IS NOT NULL AND dv.state = 'active'
        AND (dv.needs_sync OR dv.last_update_ok IS FALSE)`,
    params,
  );
  const params2 = [];
  const t = await db.one(`SELECT count(*)::int AS bound FROM devices dv WHERE ${scopeSql(req.user, 'dv', params2)} AND dv.product_id IS NOT NULL`, params2);
  res.json({ ...r, bound: t.bound });
});

//   { pending: true } bekleyenler | { productIds: [...] } | { serials: [...] } | { all: true }
//   force: ayni goruntuyu de gonder ; dryRun: sadece say
api.post('/label-sync', auth.requireApi('label.send'), async (req, res) => {
  const b = req.body || {};
  const sel = {
    pending: !!b.pending,
    productIds: Array.isArray(b.productIds) ? b.productIds : null,
    serials: Array.isArray(b.serials) ? b.serials.map(normalizeSerial) : null,
  };
  if (!sel.pending && !sel.productIds && !sel.serials && !b.all) fail(400, 'Gönderilecek etiket seçilmedi.');
  const out = await sync.sync(req.user, sel, { force: !!b.force, dryRun: !!b.dryRun, name: b.name ? String(b.name).slice(0, 120) : undefined });
  res.json(out);
});

module.exports = { api, parsePrice };
