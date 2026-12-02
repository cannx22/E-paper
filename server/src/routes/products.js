// Urun yonetimi: urun etikete basilan her bilginin tek kaynagidir.
//   - Sabit alanlar + firmanin tanimladigi ozel alanlar, coklu barkod, kategori agaci
//   - Uc seviyeli fiyat (firma / bolge / sube) ve fiyat listeleri; fiyat gecmisi,
//     toplu fiyat degisimi (yuzde / tutar / yuvarlama), onay akisi
//   - Liste: arama, filtreler, toplu islemler, kaydedilmis gorunumler, etiket durumu
//   - Excel/CSV icin sutun eslemeli ice aktarma ("sadece fiyat" modu), disa aktarma,
//     toplu gorsel yukleme
//   - Etiket <-> urun eslestirme, ekran basina varsayilan sablon, "degisenleri gonder"
// Gonderim motoru: src/labelsync.js ; fiyat kurallari: src/pricing.js
const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const sync = require('../labelsync');
const pricing = require('../pricing');
const stockLib = require('../stock');
const P = require('../permissions');
const { isCentral, inScope, scopeSql } = P;
const { fail, parseId, optionalId, idempotent, HttpError } = require('./util');
const { normalizeSerial } = require('./devices');

const api = express.Router();
const requireView = auth.requireApi('product.view');
const requireCreate = auth.requireApi('product.create');
const requireDelete = auth.requireApi('product.delete');
const requireAssign = auth.requireApi('device.assign');
const BULK_MAX = 10000;
// /products/import, /products/images gibi sabit yollar :id rotasina dusmesin.
const numId = (req, res, next) => (/^\d+$/.test(req.params.id) ? next() : next('route'));

const TEXT_FIELDS = {
  code: 60, name: 200, short_name: 60, subtitle: 200, category: 60, unit: 20, campaign_text: 120, brand: 80, manufacturer: 120,
  supplier: 120, department: 60, plu: 20, multi_buy: 60, origin: 120, lot_no: 60, hks_tag: 60, producer_reg: 60, hal_info: 200,
  qr_content: 500, allergens: 1000, nutrition: 1000, installment: 200, warranty: 120, specs: 2000, unit_base: 10, external_id: 80,
  source_system: 40,
};
const NUM_FIELDS = ['member_price', 'campaign_price', 'fx_price', 'cost', 'vat_rate', 'unit_qty', 'stock_qty', 'min_stock'];
const DATE_FIELDS = ['production_date', 'expiry_date'];
// Etikette gorunen alanlar: bunlar degisince bagli etiketler guncellenmeli.
const DISPLAY_KEYS = [...Object.keys(TEXT_FIELDS).filter((k) => k !== 'external_id' && k !== 'source_system'), 'barcode', 'member_price', 'campaign_price', 'vat_rate',
  'unit_qty', 'stock_qty', 'production_date', 'expiry_date', 'names', 'extra', 'custom_fields', 'active', 'status', 'image', 'currency', 'vat_included'];
// API / Excel'deki camelCase adlar -> kolon adlari
const ALIAS = {
  shortName: 'short_name', campaignText: 'campaign_text', lotNo: 'lot_no', hksTag: 'hks_tag', producerReg: 'producer_reg', halInfo: 'hal_info',
  qrContent: 'qr_content', unitBase: 'unit_base', externalId: 'external_id', sourceSystem: 'source_system', multiBuy: 'multi_buy',
  memberPrice: 'member_price', campaignPrice: 'campaign_price', fxPrice: 'fx_price', vatRate: 'vat_rate', unitQty: 'unit_qty',
  stockQty: 'stock_qty', minStock: 'min_stock', productionDate: 'production_date', expiryDate: 'expiry_date', oldPrice: 'old_price',
  vatIncluded: 'vat_included', customFields: 'custom_fields', categoryId: 'category_id',
};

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
function parseNum(v, label) {
  if (v === undefined || v === null || v === '') return null;
  let s = typeof v === 'number' ? v : String(v).replace(/\s/g, '');
  if (typeof s === 'string' && s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  if (!Number.isFinite(n)) fail(400, `${label} geçersiz: "${v}"`);
  return n;
}
// '31.12.2026' / '2026-12-31' / Excel seri no -> '2026-12-31'
function parseDate(v, label) {
  if (v === undefined || v === null || v === '') return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (/^\d{5}$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000).toISOString().slice(0, 10);
  fail(400, `${label} tarihi geçersiz: "${v}" (GG.AA.YYYY)`);
}
function parseBool(v) {
  if (typeof v === 'boolean') return v;
  return /^(1|true|evet|e|yes|on|aktif)$/i.test(String(v == null ? '' : v).trim());
}

function barcodeType(code) {
  if (/^\d{13}$/.test(code)) return 'EAN13';
  if (/^\d{8}$/.test(code)) return 'EAN8';
  if (/^\d{12}$/.test(code)) return 'UPC';
  if (/^\d{14}$/.test(code)) return 'ITF';
  return 'CODE128';
}
// EAN/UPC kontrol hanesi (8, 12, 13, 14 hane)
function checkDigitOk(code) {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return true;
  const d = code.split('').map(Number);
  const check = d.pop();
  let sum = 0;
  d.reverse().forEach((n, i) => { sum += n * (i % 2 === 0 ? 3 : 1); });
  return (10 - (sum % 10)) % 10 === check;
}

function normalizeKeys(b) {
  const out = {};
  for (const [k, v] of Object.entries(b || {})) out[ALIAS[k] || k] = v;
  return out;
}

function productVisible(user, p) {
  if (isCentral(user)) return true;
  if (Number(p.dealer_id) !== Number(user.dealer_id)) return false;
  return !user.tenant_id || Number(p.tenant_id) === Number(user.tenant_id);
}

// Yazma islemleri icin firma: firma kullanicisinda kendi firmasi, bayi/merkezde
// istekten (tek firma varsa o). Doner: { tenantId, dealerId, settings, currency }
async function targetTenant(user, raw) {
  let id = user.tenant_id || optionalId(raw, 'Firma');
  if (!id) {
    const params = [];
    const rows = await db.many(`SELECT id FROM tenants t WHERE ${isCentral(user) ? 'TRUE' : `t.dealer_id = $${params.push(user.dealer_id)}`} ORDER BY id LIMIT 2`, params);
    if (rows.length === 1) id = rows[0].id;
  }
  if (!id) fail(400, 'Firma seçilmeli.');
  const t = await db.one('SELECT id, dealer_id, settings, currency FROM tenants WHERE id = $1', [id]);
  if (!t || !productVisible(user, { dealer_id: t.dealer_id, tenant_id: t.id })) fail(400, 'Firma bulunamadı.');
  return { tenantId: t.id, dealerId: t.dealer_id, settings: t.settings || {}, currency: t.currency };
}

function canWriteProduct(user, p) {
  if (isCentral(user)) return user.role === 'super_admin';
  return productVisible(user, p);
}

const PRODUCT_SELECT = `SELECT p.*, d.name AS dealer_name, t.name AS tenant_name, t.settings AS tenant_settings, c.name AS category_name
  FROM products p JOIN dealers d ON d.id = p.dealer_id JOIN tenants t ON t.id = p.tenant_id LEFT JOIN categories c ON c.id = p.category_id`;

async function loadProduct(req, forWrite, idRaw) {
  const id = parseId(idRaw !== undefined ? idRaw : req.params.id);
  const p = id && await db.one(`${PRODUCT_SELECT} WHERE p.id = $1`, [id]);
  if (!p || !productVisible(req.user, p)) fail(404, 'Ürün bulunamadı.');
  if (forWrite && !canWriteProduct(req.user, p)) fail(403, 'Bu ürünü değiştirme yetkiniz yok.');
  return p;
}

async function fieldDefs(tenantId) {
  return db.many('SELECT * FROM product_field_defs WHERE tenant_id = $1 ORDER BY sort, id', [tenantId]);
}

// Ozel alan degerleri tanima gore dogrulanir.
function cleanCustom(raw, defs, current = {}) {
  if (!raw || typeof raw !== 'object') return current || {};
  const out = { ...(current || {}) };
  for (const d of defs) {
    if (raw[d.key] === undefined) continue;
    const v = raw[d.key];
    if (v === null || v === '') { delete out[d.key]; continue; }
    if (d.type === 'number') out[d.key] = parseNum(v, d.label);
    else if (d.type === 'date') out[d.key] = parseDate(v, d.label);
    else if (d.type === 'bool') out[d.key] = parseBool(v);
    else if (d.type === 'list') {
      const opts = Array.isArray(d.options) ? d.options : [];
      if (opts.length && !opts.includes(String(v))) fail(400, `${d.label}: "${v}" listede yok (${opts.join(', ')}).`);
      out[d.key] = String(v);
    } else if (d.type === 'image') {
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(String(v)) || String(v).length > 300000) fail(400, `${d.label}: görsel PNG/JPEG/WEBP ve 200 KB altında olmalı.`);
      out[d.key] = String(v);
    } else out[d.key] = String(v).slice(0, 500);
  }
  return out;
}

// Istek govdesinden urun alanlari (verilmeyenler mevcut degerden). Fiyat burada
// sadece okunur; uygulanmasi pricing.setPrice ile (kural + gecmis + onay).
function productInput(bRaw, current, defs) {
  const b = normalizeKeys(bRaw);
  const has = (k) => b[k] !== undefined;
  const out = {};
  for (const [k, max] of Object.entries(TEXT_FIELDS)) out[k] = has(k) ? text(b[k], max) : (current[k] ?? null);
  out.barcode = has('barcode') ? text(String(b.barcode == null ? '' : b.barcode).replace(/\s/g, ''), 32) : (current.barcode ?? null);
  for (const k of NUM_FIELDS) out[k] = has(k) ? (k.endsWith('price') || k === 'cost' ? parsePrice(b[k], k) : parseNum(b[k], k)) : (current[k] != null ? Number(current[k]) : null);
  for (const k of DATE_FIELDS) out[k] = has(k) ? parseDate(b[k], k === 'expiry_date' ? 'SKT' : 'Üretim') : (current[k] ? parseDate(current[k]) : null);
  out.price = has('price') ? parsePrice(b.price, 'Fiyat') : (current.price != null ? Number(current.price) : null);
  out.old_price = has('old_price') ? parsePrice(b.old_price, 'Eski fiyat') : (current.old_price != null ? Number(current.old_price) : null);
  out.active = has('active') ? parseBool(b.active) : (current.active !== undefined ? current.active : true);
  out.status = has('status') ? (['active', 'sale_closed', 'removed'].includes(b.status) ? b.status : fail(400, 'Durum geçersiz.')) : (current.status || 'active');
  out.vat_included = has('vat_included') ? parseBool(b.vat_included) : (current.vat_included !== undefined ? current.vat_included : true);
  out.currency = has('currency') && b.currency ? (['TRY', 'USD', 'EUR', 'GBP'].includes(b.currency) ? b.currency : fail(400, 'Para birimi geçersiz.')) : (current.currency || 'TRY');
  out.category_id = has('category_id') ? optionalId(b.category_id, 'Kategori') : (current.category_id ?? null);
  out.names = { ...(current.names || {}) };
  const setName = (l, v) => { const s = text(v, 200); if (s) out.names[l] = s; else delete out.names[l]; };
  if (b.names && typeof b.names === 'object') for (const l of ['en', 'ar', 'ru', 'de']) if (b.names[l] !== undefined) setName(l, b.names[l]);
  for (const l of ['en', 'ar', 'ru', 'de']) if (has('name_' + l)) setName(l, b['name_' + l]);
  out.extra = { ...(current.extra || {}) };
  if (has('icerik')) out.extra.icerik = String(b.icerik || '').slice(0, 2000);
  if (has('birimFiyat')) out.extra.birim_fiyat = String(b.birimFiyat || '').trim().slice(0, 40);
  for (const k of ['icerik', 'birim_fiyat']) if (!out.extra[k]) delete out.extra[k];
  if (has('image')) {
    const img = b.image ? String(b.image) : null;
    if (img && (!/^data:image\/(png|jpeg|webp);base64,/.test(img) || img.length > 400000)) fail(400, 'Ürün görseli PNG/JPEG/WEBP ve 300 KB altında olmalı.');
    out.image = img;
  } else out.image = current.image ?? null;
  out.custom_fields = cleanCustom(b.custom_fields, defs || [], current.custom_fields);
  if (!out.name) fail(400, 'Ürün adı boş olamaz.');
  if (out.barcode && !checkDigitOk(out.barcode)) fail(400, `Barkod kontrol hanesi hatalı: ${out.barcode}`);
  if (out.unit_qty != null && !(out.unit_qty > 0)) fail(400, 'Ambalaj miktarı pozitif olmalı.');
  return out;
}

function same(a, b) {
  if (a instanceof Date) a = a.toISOString().slice(0, 10);
  if (b instanceof Date) b = b.toISOString().slice(0, 10);
  if ((a !== null && typeof a === 'object') || (b !== null && typeof b === 'object')) return sync.stable(a || {}) === sync.stable(b || {});
  const isNum = (x) => typeof x === 'number' || (typeof x === 'string' && /^-?\d+(\.\d+)?$/.test(x));
  if ((isNum(a) || a == null) && (isNum(b) || b == null) && (isNum(a) || isNum(b))) return (a == null ? null : Number(a)) === (b == null ? null : Number(b));
  return (a == null ? null : a) === (b == null ? null : b);
}
function displayChanged(a, b) { return DISPLAY_KEYS.some((k) => !same(a[k], b[k])); }
function anyChanged(a, b) { return displayChanged(a, b) || ['cost', 'min_stock', 'category_id', 'fx_price', 'external_id', 'source_system', 'supplier'].some((k) => !same(a[k], b[k])); }

function newCode() {
  return 'U' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

function dateOnly(d) { return d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null; }

function view(p, extra = {}) {
  return {
    id: p.id, dealerId: p.dealer_id, dealerName: p.dealer_name || null, tenantId: p.tenant_id, tenantName: p.tenant_name || null,
    code: p.code, barcode: p.barcode, name: p.name, shortName: p.short_name, subtitle: p.subtitle, names: p.names || {},
    category: p.category, categoryId: p.category_id, categoryName: p.category_name || null, department: p.department, brand: p.brand,
    manufacturer: p.manufacturer, supplier: p.supplier, unit: p.unit, plu: p.plu,
    price: pricing.num(p.price), oldPrice: pricing.num(p.old_price), priceText: sync.formatPrice(p.price), oldPriceText: sync.formatPrice(p.old_price),
    memberPrice: pricing.num(p.member_price), campaignPrice: pricing.num(p.campaign_price), multiBuy: p.multi_buy, currency: p.currency,
    fxPrice: pricing.num(p.fx_price), cost: pricing.num(p.cost), vatRate: pricing.num(p.vat_rate), vatIncluded: p.vat_included,
    unitQty: pricing.num(p.unit_qty), unitBase: p.unit_base, unitPriceText: pricing.unitPriceText(p.price, p.unit_qty, p.unit_base, p.currency) || (p.extra && p.extra.birim_fiyat) || '',
    origin: p.origin, productionDate: dateOnly(p.production_date), expiryDate: dateOnly(p.expiry_date), lotNo: p.lot_no, hksTag: p.hks_tag, producerReg: p.producer_reg,
    halInfo: p.hal_info, stockQty: pricing.num(p.stock_qty), minStock: pricing.num(p.min_stock), image: extra.withImage ? p.image : undefined, hasImage: !!p.image,
    qrContent: p.qr_content, icerik: (p.extra && p.extra.icerik) || '', allergens: p.allergens, nutrition: p.nutrition, installment: p.installment,
    warranty: p.warranty, specs: p.specs, birimFiyat: (p.extra && p.extra.birim_fiyat) || '', campaignText: p.campaign_text,
    status: p.status, active: p.active, source: p.source, sourceSystem: p.source_system, externalId: p.external_id, customFields: p.custom_fields || {},
    updatedAt: p.updated_at, priceChangedAt: p.price_changed_at,
    deviceCount: p.device_count != null ? p.device_count : undefined,
    pendingCount: p.pending_count != null ? p.pending_count : undefined,
    failedCount: p.failed_count != null ? p.failed_count : undefined,
    labelStatus: p.device_count == null ? undefined : !p.device_count ? 'unbound' : p.failed_count ? 'error' : p.pending_count ? 'pending' : 'ok',
  };
}

// ======================= Liste =======================
// ?q= ?categoryId= ?department= ?brand= ?branchId= ?tenantId= ?status=
// ?filter=pending|unbound|error|price24h|expiring|campaign|outofstock|lowstock|inactive|nohks
// ?expiringDays=3 ?limit= ?offset= ?sort=name|code|price|updated|expiry
api.get('/products', requireView, async (req, res) => {
  const params = [];
  const conds = [P.tenantScopeSql(req.user, 'p', params)];
  const q = String(req.query.q || '').trim().toLocaleLowerCase('tr');
  if (q) {
    params.push('%' + q + '%');
    const n = params.length;
    params.push(q);
    conds.push(`(lower(p.name) LIKE $${n} OR lower(p.code) LIKE $${n} OR p.barcode LIKE $${n} OR p.plu = $${n + 1} OR lower(coalesce(p.short_name, '')) LIKE $${n}
                OR lower(coalesce(p.brand, '')) LIKE $${n} OR EXISTS (SELECT 1 FROM product_barcodes x WHERE x.product_id = p.id AND x.code = $${n + 1}))`);
  }
  const tenantFilter = optionalId(req.query.tenantId, 'Firma');
  if (tenantFilter) { params.push(tenantFilter); conds.push(`p.tenant_id = $${params.length}`); }
  const catId = optionalId(req.query.categoryId, 'Kategori');
  if (catId) {
    params.push(catId);
    conds.push(`p.category_id IN (WITH RECURSIVE cc AS (SELECT id FROM categories WHERE id = $${params.length} UNION ALL SELECT c.id FROM categories c JOIN cc ON c.parent_id = cc.id) SELECT id FROM cc)`);
  }
  if (req.query.category) { params.push(String(req.query.category)); conds.push(`p.category = $${params.length}`); }
  if (req.query.department) { params.push(String(req.query.department)); conds.push(`p.department = $${params.length}`); }
  if (req.query.brand) { params.push(String(req.query.brand)); conds.push(`p.brand = $${params.length}`); }
  const branchFilter = optionalId(req.query.branchId, 'Şube');
  if (branchFilter) { params.push(branchFilter); conds.push(`EXISTS (SELECT 1 FROM devices x WHERE x.product_id = p.id AND x.branch_id = $${params.length})`); }
  const f = String(req.query.filter || '');
  if (f === 'pending') conds.push('EXISTS (SELECT 1 FROM devices x WHERE x.product_id = p.id AND x.needs_sync)');
  if (f === 'error') conds.push('EXISTS (SELECT 1 FROM devices x WHERE x.product_id = p.id AND x.last_update_ok IS FALSE)');
  if (f === 'unbound') conds.push('NOT EXISTS (SELECT 1 FROM devices x WHERE x.product_id = p.id)');
  if (f === 'price24h') conds.push(`p.price_changed_at > now() - interval '24 hours'`);
  if (f === 'expiring') { params.push(String(Math.max(0, parseInt(req.query.expiringDays, 10) || 3))); conds.push(`p.expiry_date IS NOT NULL AND p.expiry_date <= current_date + ($${params.length} || ' days')::interval`); }
  if (f === 'campaign') conds.push('(p.campaign_text IS NOT NULL OR p.campaign_price IS NOT NULL OR (p.old_price IS NOT NULL AND p.old_price > p.price))');
  if (f === 'outofstock') conds.push('(p.stock_qty IS NOT NULL AND p.stock_qty <= 0)');
  if (f === 'lowstock') conds.push('(p.stock_qty IS NOT NULL AND p.min_stock IS NOT NULL AND p.stock_qty <= p.min_stock)');
  if (f === 'inactive') conds.push(`(NOT p.active OR p.status <> 'active')`);
  if (f === 'nohks') conds.push(`(p.hks_tag IS NULL AND lower(coalesce(p.department, '')) IN ('manav', 'meyve sebze', 'meyve-sebze', 'sebze meyve'))`);
  if (['active', 'sale_closed', 'removed'].includes(req.query.status)) { params.push(req.query.status); conds.push(`p.status = $${params.length}`); }
  const where = conds.join(' AND ');
  const total = (await db.one(`SELECT count(*)::int AS n FROM products p WHERE ${where}`, params)).n;
  const dparams = [];
  const devScope = scopeSql(req.user, 'x', dparams).replace(/\$(\d+)/g, (_, n) => '$' + (Number(n) + params.length));
  const limit = Math.min(parseInt(req.query.limit, 10) || 1000, 5000);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const sort = { code: 'lower(p.code)', price: 'p.price NULLS LAST', updated: 'p.updated_at DESC', expiry: 'p.expiry_date NULLS LAST' }[req.query.sort] || 'lower(p.name)';
  const rows = await db.many(
    `SELECT p.*, d.name AS dealer_name, t.name AS tenant_name, c.name AS category_name,
            (SELECT count(*)::int FROM devices x WHERE x.product_id = p.id AND ${devScope}) AS device_count,
            (SELECT count(*)::int FROM devices x WHERE x.product_id = p.id AND ${devScope} AND x.needs_sync) AS pending_count,
            (SELECT count(*)::int FROM devices x WHERE x.product_id = p.id AND ${devScope} AND x.last_update_ok IS FALSE) AS failed_count
       FROM products p JOIN dealers d ON d.id = p.dealer_id JOIN tenants t ON t.id = p.tenant_id LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${where}
      ORDER BY ${sort}, p.id LIMIT ${limit} OFFSET ${offset}`,
    params.concat(dparams),
  );
  const cparams = [];
  const scope = P.tenantScopeSql(req.user, 'p', cparams);
  const facets = await db.one(
    `SELECT array_remove(array_agg(DISTINCT p.category), NULL) AS categories, array_remove(array_agg(DISTINCT p.department), NULL) AS departments,
            array_remove(array_agg(DISTINCT p.brand), NULL) AS brands
       FROM products p WHERE ${scope}`, cparams);
  res.json({
    total, limit, offset, products: rows.map((p) => view(p)),
    categories: (facets.categories || []).sort(), departments: (facets.departments || []).sort(), brands: (facets.brands || []).sort(),
  });
});

// ======================= Detay =======================
api.get('/products/:id', numId, requireView, async (req, res) => {
  const p = await loadProduct(req, false);
  const params = [p.id];
  const devices = await db.many(
    `SELECT dv.id, dv.name, dv.state, dv.needs_sync, dv.last_update_ok, dv.last_update_at, dv.last_update_message, dv.branch_id,
            m.name AS model_name, g.name AS gateway_name, b.name AS branch_name, z.name AS zone_name
       FROM devices dv LEFT JOIN screen_models m ON m.id = dv.model_id LEFT JOIN gateways g ON g.id = dv.gateway_id
       LEFT JOIN branches b ON b.id = dv.branch_id LEFT JOIN zones z ON z.id = dv.zone_id
      WHERE dv.product_id = $1 AND ${scopeSql(req.user, 'dv', params)} ORDER BY dv.id`,
    params,
  );
  const barcodes = await db.many('SELECT code, type FROM product_barcodes WHERE product_id = $1 ORDER BY id', [p.id]);
  const levels = await db.many(
    `SELECT pp.*, coalesce(b.name, r.name, t.name) AS scope_name
       FROM product_prices pp LEFT JOIN branches b ON pp.scope = 'branch' AND b.id = pp.scope_id
       LEFT JOIN regions r ON pp.scope = 'region' AND r.id = pp.scope_id LEFT JOIN tenants t ON pp.scope = 'tenant' AND t.id = pp.scope_id
      WHERE pp.product_id = $1 ORDER BY pp.scope, scope_name`, [p.id]);
  // Her sube icin gecerli fiyat ve kaynagi ("bu fiyat kac subede gecerli")
  const allowed = P.allowedBranches(req.user);
  const branches = await db.many(`SELECT id, name, region_id, price_list_code FROM branches WHERE tenant_id = $1 ${allowed ? 'AND id = ANY($2::bigint[])' : ''} ORDER BY name`,
    allowed ? [p.tenant_id, allowed] : [p.tenant_id]);
  const effective = branches.map((b) => {
    const r = pricing.resolvePrice(p, levels, { branchId: b.id, regionId: b.region_id, listCode: b.price_list_code });
    return { branchId: b.id, branchName: b.name, price: r.price, oldPrice: r.oldPrice, source: r.source, listCode: r.listCode };
  });
  const low = await pricing.lowest30([p.id]);
  const requests = await db.many(`SELECT * FROM price_change_requests WHERE product_id = $1 AND status = 'pending' ORDER BY id DESC`, [p.id]);
  res.json({
    ...view(p, { withImage: true }),
    barcodes, lowest30: low.get(p.id),
    priceLevels: levels.map((l) => ({
      id: l.id, scope: l.scope, scopeId: l.scope_id, scopeName: l.scope_name, listCode: l.list_code, price: pricing.num(l.price), oldPrice: pricing.num(l.old_price),
      validFrom: l.valid_from, validTo: l.valid_to, source: l.source, stockQty: pricing.num(l.stock_qty),
    })),
    effective, pendingRequests: requests,
    devices: devices.map((d) => ({
      serial: d.id, name: d.name, state: d.state, modelName: d.model_name, gatewayName: d.gateway_name, branchName: d.branch_name, zoneName: d.zone_name,
      pending: d.needs_sync || d.last_update_ok === false, lastUpdateOk: d.last_update_ok, lastUpdateAt: d.last_update_at,
      lastUpdateMessage: d.last_update_message,
    })),
  });
});

api.get('/products/:id/price-history', requireView, async (req, res) => {
  const p = await loadProduct(req, false);
  if (!P.can(req.user, 'price.view')) fail(403, 'Fiyat geçmişini görme yetkiniz yok.');
  const rows = await db.many(
    `SELECT h.*, coalesce(b.name, r.name) AS scope_name FROM price_history h
       LEFT JOIN branches b ON h.scope = 'branch' AND b.id = h.scope_id LEFT JOIN regions r ON h.scope = 'region' AND r.id = h.scope_id
      WHERE h.product_id = $1 ORDER BY h.changed_at DESC, h.id DESC LIMIT 500`, [p.id]);
  res.json(rows.map((h) => ({
    id: h.id, scope: h.scope, scopeId: h.scope_id, scopeName: h.scope_name, listCode: h.list_code,
    oldPrice: pricing.num(h.old_price), newPrice: pricing.num(h.new_price), oldOldPrice: pricing.num(h.old_old_price), newOldPrice: pricing.num(h.new_old_price),
    source: h.source, note: h.note, username: h.username, changedAt: h.changed_at,
  })));
});

// ======================= Olusturma / guncelleme =======================
async function saveBarcodes(c, productId, tenantId, list) {
  if (!Array.isArray(list)) return;
  const codes = [...new Set(list.map((x) => (typeof x === 'string' ? x : x && x.code)).map((s) => String(s || '').replace(/\s/g, '')).filter(Boolean))];
  for (const code of codes) if (!checkDigitOk(code)) fail(400, `Barkod kontrol hanesi hatalı: ${code}`);
  await c.query('DELETE FROM product_barcodes WHERE product_id = $1', [productId]);
  for (const code of codes) {
    const found = list.find((x) => x && typeof x === 'object' && x.code === code);
    const t = (found && found.type) || barcodeType(code);
    const dup = (await c.query('SELECT product_id FROM product_barcodes WHERE tenant_id = $1 AND code = $2', [tenantId, code])).rows[0];
    if (dup) fail(409, `"${code}" barkodu başka bir üründe kayıtlı.`);
    await c.query('INSERT INTO product_barcodes (product_id, tenant_id, code, type) VALUES ($1, $2, $3, $4)', [productId, tenantId, code, t]);
  }
}

async function categoryPath(c, categoryId, tenantId) {
  if (!categoryId) return null;
  const row = (await c.query('SELECT id, name FROM categories WHERE id = $1 AND tenant_id = $2', [categoryId, tenantId])).rows[0];
  if (!row) fail(400, 'Kategori bu firmaya ait değil.');
  return row.name;
}

const INSERT_COLS = ['dealer_id', 'tenant_id', 'code', 'barcode', 'name', 'short_name', 'subtitle', 'category', 'category_id', 'department', 'brand', 'manufacturer',
  'supplier', 'unit', 'plu', 'price', 'old_price', 'member_price', 'campaign_price', 'multi_buy', 'currency', 'fx_price', 'cost', 'vat_rate', 'vat_included',
  'unit_qty', 'unit_base', 'origin', 'production_date', 'expiry_date', 'lot_no', 'hks_tag', 'producer_reg', 'hal_info', 'stock_qty', 'min_stock', 'image',
  'qr_content', 'allergens', 'nutrition', 'installment', 'warranty', 'specs', 'campaign_text', 'names', 'extra', 'custom_fields', 'active', 'status',
  'source', 'source_system', 'external_id', 'updated_by', 'price_changed_at'];
const UPDATE_COLS = INSERT_COLS.filter((k) => !['dealer_id', 'tenant_id', 'price', 'old_price', 'price_changed_at'].includes(k));

function colValue(p, k) {
  if (['names', 'extra', 'custom_fields'].includes(k)) return JSON.stringify(p[k] || {});
  return p[k] === undefined ? null : p[k];
}

async function insertProduct(c, p) {
  const vals = INSERT_COLS.map((k) => colValue(p, k));
  const row = (await c.query(`INSERT INTO products (${INSERT_COLS.join(', ')}) VALUES (${INSERT_COLS.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING *`, vals)).rows[0];
  if (row.price != null) {
    await c.query(`INSERT INTO price_history (product_id, tenant_id, old_price, new_price, new_old_price, source, changed_by, username, note)
                   VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, 'Ürün oluşturuldu')`,
    [row.id, row.tenant_id, row.price, row.old_price, ['excel', 'api', 'erp'].includes(p.historySource) ? p.historySource : 'panel', p.updated_by || null, p.username || null]);
  }
  if (p.barcode) await c.query('INSERT INTO product_barcodes (product_id, tenant_id, code, type) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [row.id, row.tenant_id, p.barcode, barcodeType(p.barcode)]);
  return row;
}

async function updateProduct(c, id, p) {
  const vals = UPDATE_COLS.map((k) => colValue(p, k));
  await c.query(`UPDATE products SET ${UPDATE_COLS.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [id, ...vals]);
  if (p.barcode) await c.query('INSERT INTO product_barcodes (product_id, tenant_id, code, type) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [id, p.tenant_id, p.barcode, barcodeType(p.barcode)]);
}

api.post('/products', requireCreate, async (req, res) => {
  const b = req.body || {};
  const t = await targetTenant(req.user, b.tenantId);
  const defs = await fieldDefs(t.tenantId);
  const p = productInput(b, {}, defs);
  if ((p.price != null || p.old_price != null) && !P.can(req.user, 'price.edit')) fail(403, 'Fiyat girme yetkiniz yok (fiyatsız kaydedin).');
  if (p.price != null) pricing.checkRules(t.settings, p, null, p.price);
  Object.assign(p, { dealer_id: t.dealerId, tenant_id: t.tenantId, source: 'panel', updated_by: req.user.id, username: req.user.username, price_changed_at: p.price != null ? new Date() : null });
  p.code = p.code || p.barcode || newCode();
  if (!b.currency) p.currency = t.currency || 'TRY';
  let row;
  try {
    row = await db.tx(async (c) => {
      p.category = (await categoryPath(c, p.category_id, t.tenantId)) || p.category;
      const r = await insertProduct(c, p);
      if (Array.isArray(b.barcodes)) await saveBarcodes(c, r.id, t.tenantId, [p.barcode, ...b.barcodes].filter(Boolean));
      return r;
    });
  } catch (err) {
    if (err.code === '23505') fail(409, String(err.constraint).includes('external') ? 'Bu ERP kimliği başka bir üründe kayıtlı.' : `"${p.code}" stok kodlu ürün zaten var.`);
    throw err;
  }
  await audit.log(req.user, 'product.created', { entityType: 'product', entityId: row.id, dealerId: t.dealerId, tenantId: t.tenantId, branchId: null, message: `${p.name} (${p.code})`, details: { after: { price: p.price } } });
  res.json({ id: row.id });
});

// Duzenleme: urun bilgisi (product.edit) ve firma fiyati (price.edit) ayri yetkiler.
// Buyuk fiyat degisimi onaya duser (202); price.approve izni olan confirmLargeChange ile gecirebilir.
api.post('/products/:id', numId, auth.requireApi('product.view'), async (req, res) => {
  const cur = await loadProduct(req, true);
  const b = normalizeKeys(req.body || {});
  const defs = await fieldDefs(cur.tenant_id);
  const p = productInput(b, cur, defs);
  p.code = p.code || cur.code;
  const priceChanging = !same(cur.price, p.price) || !same(cur.old_price, p.old_price);
  const infoChanging = anyChanged(cur, { ...p, price: cur.price, old_price: cur.old_price }) || Array.isArray(b.barcodes);
  if (infoChanging && !P.can(req.user, 'product.edit')) fail(403, 'Ürün bilgisini değiştirme yetkiniz yok.');
  if (priceChanging && !P.can(req.user, 'price.edit')) fail(403, 'Fiyat değiştirme yetkiniz yok.');
  if (!infoChanging && !priceChanging) return res.json({ ok: true, changed: false, priceStatus: 'unchanged' });
  let priceResult = { status: 'unchanged', warnings: [] };
  try {
    await db.tx(async (c) => {
      if (infoChanging) {
        p.category = (await categoryPath(c, p.category_id, cur.tenant_id)) || (p.category_id ? null : p.category);
        Object.assign(p, { tenant_id: cur.tenant_id, source: 'panel', updated_by: req.user.id });
        await updateProduct(c, cur.id, p);
        if (Array.isArray(b.barcodes)) await saveBarcodes(c, cur.id, cur.tenant_id, [p.barcode, ...b.barcodes].filter(Boolean));
        if (displayChanged(cur, { ...p, price: cur.price, old_price: cur.old_price })) await sync.markProducts(c, [cur.id]);
      }
      if (priceChanging) {
        priceResult = await pricing.setPrice(c, {
          product: cur, scope: 'tenant', price: p.price, oldPrice: p.old_price, source: 'panel', note: text(b.priceNote, 300),
          user: req.user, tenantSettings: cur.tenant_settings, force: P.can(req.user, 'price.approve') && !!b.confirmLargeChange,
        });
      }
    });
  } catch (err) {
    if (err.code === '23505') fail(409, `"${p.code}" stok kodlu başka bir ürün var.`);
    throw err;
  }
  const n = await db.one('SELECT count(*)::int AS n FROM devices WHERE product_id = $1', [cur.id]);
  await audit.log(req.user, 'product.updated', {
    entityType: 'product', entityId: cur.id, dealerId: cur.dealer_id, tenantId: cur.tenant_id, branchId: null,
    message: p.name + (priceResult.status === 'pending' ? ' (fiyat onaya gönderildi)' : ''),
    details: {
      before: { price: pricing.num(cur.price), oldPrice: pricing.num(cur.old_price), name: cur.name, stock: pricing.num(cur.stock_qty) },
      after: { price: priceResult.status === 'pending' ? pricing.num(cur.price) : p.price, oldPrice: p.old_price, name: p.name, stock: p.stock_qty },
    },
  });
  res.status(priceResult.status === 'pending' ? 202 : 200).json({
    ok: true, changed: true, deviceCount: n.n, priceStatus: priceResult.status, requestId: priceResult.requestId,
    warnings: priceResult.warnings, changePct: priceResult.pct,
    message: priceResult.status === 'pending' ? `Fiyat değişimi %${Math.abs(priceResult.pct).toFixed(1)} (sınır %${priceResult.limit}); onaya gönderildi.` : undefined,
  });
});

// Seviye fiyati: { scope: tenant|region|branch, scopeId, listCode, price, oldPrice, note }
// price ve oldPrice null -> o seviyedeki fiyat kaldirilir (ust seviyeye duser).
api.post('/products/:id/prices', auth.requireApi('price.edit'), async (req, res) => {
  const p = await loadProduct(req, true);
  const b = req.body || {};
  const scope = ['tenant', 'region', 'branch'].includes(b.scope) ? b.scope : fail(400, 'Seviye geçersiz.');
  let scopeId = p.tenant_id;
  if (scope === 'branch') {
    scopeId = optionalId(b.scopeId, 'Şube');
    const br = await db.one('SELECT id, dealer_id, tenant_id FROM branches WHERE id = $1 AND tenant_id = $2', [scopeId, p.tenant_id]);
    if (!br || !inScope(req.user, { ...br, branch_id: br.id })) fail(404, 'Şube bulunamadı.');
    if (!P.canAt(req.user, 'price.edit', br.id)) fail(403, 'Bu şubede fiyat değiştirme yetkiniz yok.');
  } else if (scope === 'region') {
    if (req.user.branch_id || req.user.branchRoles) fail(403, 'Bölge fiyatını şube kullanıcısı değiştiremez.');
    scopeId = optionalId(b.scopeId, 'Bölge');
    if (!(await db.one('SELECT id FROM regions WHERE id = $1 AND tenant_id = $2', [scopeId, p.tenant_id]))) fail(404, 'Bölge bulunamadı.');
  } else if (req.user.branch_id || req.user.branchRoles) fail(403, 'Firma fiyatını şube kullanıcısı değiştiremez.');
  const listCode = text(b.listCode, 40);
  if (listCode && !(await db.one('SELECT id FROM price_lists WHERE tenant_id = $1 AND code = $2', [p.tenant_id, listCode]))) fail(400, 'Fiyat listesi bulunamadı.');
  const r = await db.tx((c) => pricing.setPrice(c, {
    product: p, scope, scopeId, listCode, price: b.price === null ? null : parsePrice(b.price, 'Fiyat'),
    oldPrice: b.oldPrice === null ? null : parsePrice(b.oldPrice, 'Eski fiyat'), source: 'panel', note: text(b.note, 300),
    user: req.user, tenantSettings: p.tenant_settings, force: P.can(req.user, 'price.approve') && !!b.confirmLargeChange,
  }));
  await audit.log(req.user, 'price.changed', {
    entityType: 'product', entityId: p.id, dealerId: p.dealer_id, tenantId: p.tenant_id, branchId: scope === 'branch' ? scopeId : null,
    message: `${p.name}: ${scope}${listCode ? '/' + listCode : ''} ${b.price ?? '-'} (${r.status})`, details: { after: { scope, scopeId, listCode, price: b.price, oldPrice: b.oldPrice } },
  });
  res.status(r.status === 'pending' ? 202 : 200).json(r);
});

// ======================= Toplu fiyat degisimi =======================
// { productIds?: [...], filter?: {categoryId, category, department, brand}, all?: true,
//   mode: percent|amount|set, value, rounding: '90'|'95'|'99'|'0'|null,
//   keepOldPrice: bool (indirimde eski fiyati ustu cizili goster), scope, scopeId, listCode, note, dryRun }
api.post('/prices/bulk-change', auth.requireApi('price.edit'), idempotent(async (req, res) => {
  const b = req.body || {};
  const t = await targetTenant(req.user, b.tenantId);
  if (!['percent', 'amount', 'set'].includes(b.mode)) fail(400, 'Değişim tipi seçin (yüzde, tutar, sabit).');
  const value = parseNum(b.value, 'Değer');
  if (value === null) fail(400, 'Değer girin.');
  const params = [t.tenantId];
  const conds = ['p.tenant_id = $1', 'p.active'];
  if (Array.isArray(b.productIds) && b.productIds.length) { params.push(b.productIds.map(Number)); conds.push(`p.id = ANY($${params.length}::bigint[])`); }
  else if (!b.all && !b.filter) fail(400, 'Ürün seçilmedi.');
  const f = b.filter || {};
  if (f.categoryId) { params.push(Number(f.categoryId)); conds.push(`p.category_id IN (WITH RECURSIVE cc AS (SELECT id FROM categories WHERE id = $${params.length} UNION ALL SELECT c.id FROM categories c JOIN cc ON c.parent_id = cc.id) SELECT id FROM cc)`); }
  if (f.category) { params.push(String(f.category)); conds.push(`p.category = $${params.length}`); }
  if (f.department) { params.push(String(f.department)); conds.push(`p.department = $${params.length}`); }
  if (f.brand) { params.push(String(f.brand)); conds.push(`p.brand = $${params.length}`); }
  const products = await db.many(`${PRODUCT_SELECT} WHERE ${conds.join(' AND ')} ORDER BY p.id LIMIT ${BULK_MAX + 1}`, params);
  if (products.length > BULK_MAX) fail(400, `Tek seferde en fazla ${BULK_MAX} ürün.`);
  const scope = ['tenant', 'region', 'branch'].includes(b.scope) ? b.scope : 'tenant';
  const scopeId = scope === 'tenant' ? t.tenantId : optionalId(b.scopeId, 'Seviye');
  if (scope === 'branch') {
    const br = await db.one('SELECT id FROM branches WHERE id = $1 AND tenant_id = $2', [scopeId, t.tenantId]);
    if (!br || !P.canAt(req.user, 'price.edit', br.id)) fail(403, 'Bu şubede fiyat değiştirme yetkiniz yok.');
  } else if (req.user.branch_id || req.user.branchRoles) fail(403, 'Şube kullanıcısı sadece kendi şubesinin fiyatını değiştirebilir.');
  const levels = await pricing.pricesFor(products.map((p) => p.id));
  const listCode = text(b.listCode, 40);
  const preview = [];
  for (const p of products) {
    const rows = levels.get(p.id) || [];
    const cur = scope === 'tenant' && !listCode ? { price: pricing.num(p.price), oldPrice: pricing.num(p.old_price) }
      : pricing.resolvePrice(p, rows, scope === 'branch' ? { branchId: scopeId, listCode } : scope === 'region' ? { regionId: scopeId, listCode } : { listCode });
    if (cur.price == null && b.mode !== 'set') continue;
    let np = pricing.roundPrice(pricing.applyChange(cur.price, b.mode, value), b.rounding);
    if (!(np > 0)) np = null;
    const oldPrice = b.keepOldPrice ? (cur.price > np ? cur.price : null) : cur.oldPrice;
    preview.push({ product: p, from: cur.price, to: np, oldPrice });
  }
  const invalid = preview.filter((x) => x.to === null);
  if (b.dryRun) {
    return res.json({
      count: preview.length, invalid: invalid.length,
      sample: preview.slice(0, 50).map((x) => ({ id: x.product.id, name: x.product.name, code: x.product.code, from: x.from, to: x.to, oldPrice: x.oldPrice })),
    });
  }
  if (invalid.length) fail(400, `${invalid.length} üründe sonuç fiyatı sıfır veya negatif olur; değeri kontrol edin.`);
  const out = { applied: 0, pending: 0, unchanged: 0, warnings: [] };
  await db.tx(async (c) => {
    for (const x of preview) {
      const r = await pricing.setPrice(c, {
        product: x.product, scope, scopeId, listCode, price: x.to, oldPrice: x.oldPrice, source: 'bulk', note: text(b.note, 300),
        user: req.user, tenantSettings: t.settings, force: P.can(req.user, 'price.approve') && !!b.confirmLargeChange,
      });
      out[r.status === 'applied' ? 'applied' : r.status === 'pending' ? 'pending' : 'unchanged']++;
      for (const w of r.warnings) if (out.warnings.length < 20) out.warnings.push(`${x.product.name}: ${w}`);
    }
  });
  await audit.log(req.user, 'price.bulk_changed', {
    entityType: 'product', dealerId: t.dealerId, tenantId: t.tenantId, branchId: scope === 'branch' ? scopeId : null,
    message: `${b.mode} ${value}${b.rounding ? ' yuvarlama x,' + b.rounding : ''}: ${out.applied} uygulandı, ${out.pending} onayda`,
    details: { mode: b.mode, value, rounding: b.rounding, scope, scopeId, note: b.note },
  });
  res.json(out);
}));

// ======================= Fiyat onay akisi =======================
api.get('/price-requests', auth.requireApi('price.view'), async (req, res) => {
  const params = [];
  const conds = [];
  if (!isCentral(req.user)) {
    params.push(req.user.dealer_id);
    conds.push(`p.dealer_id = $${params.length}`);
    if (req.user.tenant_id) { params.push(req.user.tenant_id); conds.push(`p.tenant_id = $${params.length}`); }
  }
  const status = ['pending', 'approved', 'rejected', 'cancelled'].includes(req.query.status) ? req.query.status : 'pending';
  params.push(status);
  conds.push(`r.status = $${params.length}`);
  const rows = await db.many(
    `SELECT r.*, p.name AS product_name, p.code AS product_code, coalesce(b.name, rg.name) AS scope_name
       FROM price_change_requests r JOIN products p ON p.id = r.product_id
       LEFT JOIN branches b ON r.scope = 'branch' AND b.id = r.scope_id LEFT JOIN regions rg ON r.scope = 'region' AND rg.id = r.scope_id
      WHERE ${conds.join(' AND ')} ORDER BY r.id DESC LIMIT 500`, params);
  res.json(rows);
});

async function decide(req, res, approve) {
  const id = parseId(req.params.id);
  const r = id && await db.one('SELECT * FROM price_change_requests WHERE id = $1', [id]);
  if (!r) fail(404, 'Talep bulunamadı.');
  const p = await loadProduct(req, true, r.product_id);
  if (r.status !== 'pending') fail(400, 'Talep zaten sonuçlandı.');
  if (approve && r.requested_by && r.requested_by === req.user.id && req.user.role !== 'super_admin') fail(403, 'Kendi talebinizi onaylayamazsınız (ikinci bir onaylayıcı gerekir).');
  await db.tx(async (c) => {
    if (approve) {
      await pricing.setPrice(c, {
        product: p, scope: r.scope, scopeId: r.scope_id, listCode: r.list_code, price: pricing.num(r.new_price), oldPrice: pricing.num(r.new_old_price),
        source: 'approval', note: `Onay #${r.id}${r.note ? ': ' + r.note : ''}`, user: { id: r.requested_by, username: r.requested_name }, force: true, tenantSettings: p.tenant_settings,
      });
    }
    await c.query(`UPDATE price_change_requests SET status = $2, decided_by = $3, decided_name = $4, decided_at = now(), decision_note = $5 WHERE id = $1`,
      [r.id, approve ? 'approved' : 'rejected', req.user.id, req.user.username, text((req.body || {}).note, 300)]);
  });
  await audit.log(req.user, approve ? 'price.approved' : 'price.rejected', {
    entityType: 'product', entityId: p.id, dealerId: p.dealer_id, tenantId: p.tenant_id, branchId: r.scope === 'branch' ? r.scope_id : null,
    message: `${p.name}: ${r.old_price} → ${r.new_price} (%${r.change_pct})`,
  });
  res.json({ ok: true });
}
api.post('/price-requests/:id/approve', auth.requireApi('price.approve'), (req, res) => decide(req, res, true));
api.post('/price-requests/:id/reject', auth.requireApi('price.approve'), (req, res) => decide(req, res, false));

// ======================= Ice aktarma (Excel / CSV / API) =======================
//   { tenantId?, mode: 'upsert'|'prices_only'|'create_only', rows: [{ code, barcode, name, price, oldPrice, branchCode, ... }] }
// Eslesme: externalId (sourceSystem ile) > stok kodu > barkod. branchCode verilirse
// fiyat o subenin fiyatina yazilir. Her satir ayri kaydedilir (hatali satir digerlerini bozmaz).
async function importRows(req, b) {
  const user = req.user;
  const t = await targetTenant(user, b.tenantId);
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!rows.length) fail(400, 'İçe aktarılacak satır yok.');
  if (rows.length > BULK_MAX) fail(400, `Tek seferde en fazla ${BULK_MAX} satır aktarılabilir.`);
  const mode = ['upsert', 'prices_only', 'create_only'].includes(b.mode) ? b.mode : 'upsert';
  const source = ['api', 'erp', 'integration'].includes(b.source) ? b.source : 'excel';
  const historySource = source === 'excel' ? 'excel' : source === 'api' ? 'api' : 'erp';
  const canPrice = P.can(user, 'price.edit');
  const canEdit = P.can(user, 'product.edit');
  const canCreate = P.can(user, 'product.create');
  const defs = await fieldDefs(t.tenantId);
  const branches = await db.many('SELECT id, code, erp_code, name FROM branches WHERE tenant_id = $1', [t.tenantId]);
  const findBranch = (v) => {
    const k = String(v || '').trim().toLocaleLowerCase('tr');
    const eq = (y) => y && y.toLocaleLowerCase('tr') === k;
    return branches.find((x) => eq(x.code)) || branches.find((x) => eq(x.erp_code)) || branches.find((x) => eq(x.name));
  };
  const result = { created: 0, updated: 0, unchanged: 0, pricesChanged: 0, pendingApproval: 0, errors: [], warnings: [], changedProducts: 0 };
  const changedIds = new Set();
  const stockTouched = new Set();
  await db.tx(async (c) => {
    const seen = new Set();
    for (let i = 0; i < rows.length; i++) {
      const r = normalizeKeys(rows[i] || {});
      await c.query('SAVEPOINT row_sp');
      try {
        const code = text(r.code, 60);
        const barcode = text(String(r.barcode == null ? '' : r.barcode).replace(/\s/g, ''), 32);
        const extId = text(r.external_id, 80);
        if (!code && !barcode && !extId) fail(400, 'Stok kodu, barkod veya ERP kimliği gerekli.');
        const branchRef = r.branchCode || r.branch;
        const branch = branchRef ? findBranch(branchRef) : null;
        if (branchRef && !branch) fail(400, `Şube bulunamadı: ${branchRef}`);
        // Sube satirindaki stok, urunun kendisine degil o subenin stoguna yazilir
        let branchStock = null;
        if (branch && (r.stock_qty !== undefined || r.min_stock !== undefined)) {
          branchStock = { qty: r.stock_qty, min: r.min_stock };
          delete r.stock_qty; delete r.min_stock;
        }
        let target = null;
        const key = (branch ? branch.id + ':' : '') + (extId || code || '#' + barcode).toLocaleLowerCase('tr');
        if (seen.has(key)) fail(400, 'Listede tekrar ediyor (ilk satır kullanıldı).');
        seen.add(key);
        const sysName = text(r.source_system, 40) || (source === 'excel' ? null : source);
        let cur = null;
        if (extId) cur = (await c.query('SELECT * FROM products WHERE tenant_id = $1 AND external_id = $2 AND source_system IS NOT DISTINCT FROM $3', [t.tenantId, extId, sysName])).rows[0];
        if (!cur && code) cur = (await c.query('SELECT * FROM products WHERE tenant_id = $1 AND lower(code) = lower($2)', [t.tenantId, code])).rows[0];
        if (!cur && barcode) cur = (await c.query('SELECT p.* FROM products p LEFT JOIN product_barcodes x ON x.product_id = p.id WHERE p.tenant_id = $1 AND (p.barcode = $2 OR x.code = $2) ORDER BY p.id LIMIT 1', [t.tenantId, barcode])).rows[0];
        if (mode === 'create_only' && cur) { result.unchanged++; await c.query('RELEASE SAVEPOINT row_sp'); continue; }
        if (mode === 'prices_only' && !cur) fail(400, 'Ürün bulunamadı ("sadece fiyat" modunda yeni ürün eklenmez).');
        const hasPrice = (r.price !== undefined && r.price !== '') || (r.old_price !== undefined && r.old_price !== '');
        if (hasPrice && !canPrice) {
          if (!result.warnings.includes('Fiyat yetkiniz olmadığı için fiyat sütunları atlandı.')) result.warnings.push('Fiyat yetkiniz olmadığı için fiyat sütunları atlandı.');
          delete r.price; delete r.old_price;
        }
        if (r.price === '') delete r.price;
        if (r.old_price === '' && mode !== 'prices_only') delete r.old_price;
        if (r.price !== undefined && !(parsePrice(r.price, 'Fiyat') > 0)) fail(400, 'Fiyat sıfır veya negatif olamaz.');
        if (!cur) {
          if (!canCreate) fail(403, 'Yeni ürün ekleme yetkiniz yok.');
          const input = { ...r };
          if (!code) delete input.code;
          if (branch) { delete input.price; delete input.old_price; }
          const p = productInput(input, {}, defs);
          Object.assign(p, {
            dealer_id: t.dealerId, tenant_id: t.tenantId, source: source === 'integration' ? 'integration' : source, historySource,
            updated_by: user.id, username: user.username, external_id: extId, source_system: sysName, price_changed_at: p.price != null ? new Date() : null,
          });
          p.code = p.code || barcode || newCode();
          if (!r.currency) p.currency = t.currency || 'TRY';
          p.category = (await categoryPath(c, p.category_id, t.tenantId)) || p.category;
          const row = await insertProduct(c, p);
          target = row;
          result.created++;
          if (branch && canPrice && r.price !== undefined) {
            await pricing.setPrice(c, {
              product: row, scope: 'branch', scopeId: branch.id, price: parsePrice(r.price, 'Fiyat'),
              oldPrice: r.old_price !== undefined ? parsePrice(r.old_price, 'Eski fiyat') : undefined, source: historySource, user, tenantSettings: t.settings, force: true,
            });
          }
        } else {
          let infoChanged = false;
          if (mode !== 'prices_only' && canEdit) {
            const input = { ...r };
            delete input.price; delete input.old_price;
            if (!code) delete input.code;
            const p = productInput(input, cur, defs);
            p.code = p.code || cur.code;
            if (anyChanged(cur, { ...p, price: cur.price, old_price: cur.old_price })) {
              p.category = (await categoryPath(c, p.category_id, t.tenantId)) || (p.category_id ? null : p.category);
              Object.assign(p, {
                tenant_id: t.tenantId, source: source === 'integration' ? 'integration' : source, updated_by: user.id,
                external_id: extId || cur.external_id, source_system: sysName || cur.source_system,
              });
              await updateProduct(c, cur.id, p);
              if (displayChanged(cur, { ...p, price: cur.price, old_price: cur.old_price })) changedIds.add(cur.id);
              infoChanged = true;
            }
          }
          let priceChanged = false;
          if (r.price !== undefined || r.old_price !== undefined) {
            const pr = await pricing.setPrice(c, {
              product: cur, scope: branch ? 'branch' : 'tenant', scopeId: branch ? branch.id : null,
              price: r.price !== undefined ? parsePrice(r.price, 'Fiyat') : undefined,
              oldPrice: r.old_price !== undefined ? parsePrice(r.old_price, 'Eski fiyat') : undefined,
              source: historySource, note: text(r.priceNote, 300), user, tenantSettings: t.settings, force: source !== 'excel' || P.can(user, 'price.approve'),
            });
            if (pr.status === 'applied') { priceChanged = true; result.pricesChanged++; changedIds.add(cur.id); }
            if (pr.status === 'pending') result.pendingApproval++;
            for (const w of pr.warnings) if (result.warnings.length < 20) result.warnings.push(`${i + 1}. satır: ${w}`);
          }
          if (infoChanged || priceChanged) result.updated++; else result.unchanged++;
          target = cur;
        }
        if (branchStock && target && (canEdit || canCreate)) {
          const toNum = (v, label) => {
            if (v === undefined) return undefined;
            if (v === '' || v === null) return null;
            const n = typeof v === 'number' ? v : Number(String(v).trim().replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
            if (!Number.isFinite(n)) fail(400, `${label} sayı olmalı.`);
            return n;
          };
          const qty = toNum(branchStock.qty, 'Stok');
          const min = toNum(branchStock.min, 'Kritik stok');
          if (qty !== undefined || min !== undefined) {
            const curLvl = (await c.query(`SELECT stock_qty FROM product_prices WHERE product_id = $1 AND scope = 'branch' AND scope_id = $2 AND list_code IS NULL`, [target.id, branch.id])).rows[0];
            await stockLib.setBranchStock(c, target, branch.id, qty !== undefined ? qty : (curLvl ? pricing.num(curLvl.stock_qty) : null), { minStock: min, source: historySource });
            stockTouched.add(target.id);
          }
        }
        await c.query('RELEASE SAVEPOINT row_sp');
      } catch (err) {
        await c.query('ROLLBACK TO SAVEPOINT row_sp');
        if (!(err instanceof HttpError)) {
          if (err.code === '23505') { result.errors.push({ row: i + 1, message: 'Benzersiz alan çakışması (stok kodu / barkod / ERP kimliği başka üründe).', data: rows[i] }); continue; }
          throw err;
        }
        result.errors.push({ row: i + 1, message: err.message.replace(/^HATA:\s*/, ''), data: rows[i] });
      }
    }
    if (stockTouched.size) await stockLib.recalcTotals(c, Array.from(stockTouched));
    await sync.markProducts(c, Array.from(changedIds));
  });
  result.changedProducts = changedIds.size;
  const n = changedIds.size ? await db.one('SELECT count(*)::int AS n FROM devices WHERE product_id = ANY($1::bigint[])', [Array.from(changedIds)]) : { n: 0 };
  result.affectedDevices = n.n;
  await audit.log(user, 'product.imported', {
    entityType: 'product', dealerId: t.dealerId, tenantId: t.tenantId, branchId: null,
    message: `${result.created} yeni, ${result.updated} güncellendi (${result.pricesChanged} fiyat), ${result.unchanged} aynı, ${result.errors.length} hatalı (${source}, ${mode})`,
  });
  return result;
}

api.post('/products/import', requireView, idempotent(async (req, res) => {
  if (!P.can(req.user, 'product.create') && !P.can(req.user, 'product.edit') && !P.can(req.user, 'price.edit')) fail(403, 'Bu işlem için yetkiniz yok.');
  res.json(await importRows(req, req.body || {}));
}));
// API: PUT /products/bulk (Bolum 19) - ayni bicim, en fazla 10.000 satir.
api.put('/products/bulk', requireView, idempotent(async (req, res) => {
  if (!P.can(req.user, 'product.create') && !P.can(req.user, 'product.edit') && !P.can(req.user, 'price.edit')) fail(403, 'Bu işlem için yetkiniz yok.');
  const b = req.body || {};
  const result = await importRows(req, { ...b, source: req.user.apiKeyId ? 'api' : (b.source || 'api'), mode: b.mode || (P.can(req.user, 'product.create') ? 'upsert' : 'prices_only') });
  // API ile gonderim (push) baglayicisi varsa calisma gecmisine yazilir.
  if (req.user.apiKeyId) {
    const t = await targetTenant(req.user, b.tenantId);
    await require('../integrations').recordPush(req.user, t.tenantId, result).catch((e) => console.error('[entegrasyon] push kaydi:', e.message));
  }
  res.json(result);
}));

// ======================= Disa aktarma =======================
// ?format=csv|json (Excel istemcide uretilir)
api.get('/products-export', auth.requireApi('product.export'), async (req, res) => {
  const params = [];
  const conds = [P.tenantScopeSql(req.user, 'p', params)];
  const tenantFilter = optionalId(req.query.tenantId, 'Firma');
  if (tenantFilter) { params.push(tenantFilter); conds.push(`p.tenant_id = $${params.length}`); }
  const rows = await db.many(`${PRODUCT_SELECT} WHERE ${conds.join(' AND ')} ORDER BY lower(p.name) LIMIT 50000`, params);
  const COLS = [['code', 'Stok Kodu'], ['barcode', 'Barkod'], ['name', 'Ürün Adı'], ['shortName', 'Kısa Ad'], ['brand', 'Marka'], ['categoryName', 'Kategori'],
    ['department', 'Reyon'], ['unit', 'Birim'], ['price', 'Fiyat'], ['oldPrice', 'Eski Fiyat'], ['memberPrice', 'Üye Fiyatı'], ['vatRate', 'KDV'],
    ['unitQty', 'Ambalaj Miktarı'], ['unitBase', 'Birim Fiyat Tabanı'], ['origin', 'Menşei'], ['expiryDate', 'SKT'], ['lotNo', 'Parti No'],
    ['hksTag', 'HKS Künye'], ['stockQty', 'Stok'], ['campaignText', 'Kampanya'], ['status', 'Durum']];
  const data = rows.map((p) => view(p)).map((v) => ({ ...v, categoryName: v.categoryName || v.category }));
  await audit.log(req.user, 'product.exported', { entityType: 'product', message: `${data.length} ürün (${req.query.format || 'json'})` });
  if (req.query.format === 'csv') {
    const esc = (v) => { const s = v == null ? '' : String(v); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const csv = '﻿' + [COLS.map((c) => c[1]).join(';'), ...data.map((d) => COLS.map(([k]) => esc(/rice$/.test(k) && d[k] != null ? String(d[k]).replace('.', ',') : d[k])).join(';'))].join('\r\n');
    res.type('text/csv').setHeader('Content-Disposition', 'attachment; filename="urunler.csv"');
    return res.send(csv);
  }
  res.json({ columns: COLS, products: data });
});

// ======================= Toplu islemler =======================
// { ids: [...], action: activate|deactivate|sale_closed|removed|set_category|set_department|set_template|refresh|delete|unbind, value }
api.post('/products-bulk', requireView, async (req, res) => {
  const b = req.body || {};
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isSafeInteger);
  if (!ids.length) fail(400, 'Ürün seçilmedi.');
  const params = [ids];
  const products = await db.many(`SELECT p.id, p.dealer_id, p.tenant_id, p.name FROM products p WHERE p.id = ANY($1::bigint[]) AND ${P.tenantScopeSql(req.user, 'p', params)}`, params);
  if (!products.length) fail(404, 'Ürün bulunamadı.');
  const pids = products.map((p) => p.id);
  const need = { delete: 'product.delete', refresh: 'label.send', set_template: 'device.edit', unbind: 'device.assign' }[b.action] || 'product.edit';
  if (!P.can(req.user, need)) fail(403, 'Bu işlem için yetkiniz yok.');
  if (isCentral(req.user) && req.user.role !== 'super_admin') fail(403, 'Bu işlem için yetkiniz yok.');
  let out = { affected: pids.length };
  if (b.action === 'activate' || b.action === 'deactivate') {
    await db.tx(async (c) => {
      await c.query(`UPDATE products SET active = $2, status = CASE WHEN $2 THEN 'active' ELSE status END, updated_at = now() WHERE id = ANY($1::bigint[])`, [pids, b.action === 'activate']);
      await sync.markProducts(c, pids);
    });
  } else if (b.action === 'sale_closed' || b.action === 'removed') {
    await db.tx(async (c) => { await c.query('UPDATE products SET status = $2, updated_at = now() WHERE id = ANY($1::bigint[])', [pids, b.action]); await sync.markProducts(c, pids); });
  } else if (b.action === 'set_category') {
    const catId = optionalId(b.value, 'Kategori');
    await db.tx(async (c) => {
      for (const p of products) {
        const name = await categoryPath(c, catId, p.tenant_id);
        await c.query('UPDATE products SET category_id = $2, category = $3, updated_at = now() WHERE id = $1', [p.id, catId, name]);
      }
    });
  } else if (b.action === 'set_department') {
    await db.tx(async (c) => { await c.query('UPDATE products SET department = $2, updated_at = now() WHERE id = ANY($1::bigint[])', [pids, text(b.value, 60)]); await sync.markProducts(c, pids); });
  } else if (b.action === 'set_template') {
    const designId = optionalId(b.value, 'Şablon');
    const x = [pids, designId];
    const r = await db.query(`UPDATE devices dv SET template_id = $2, needs_sync = TRUE WHERE dv.product_id = ANY($1::bigint[]) AND ${scopeSql(req.user, 'dv', x)}`, x);
    out = { affected: r.rowCount };
  } else if (b.action === 'refresh') {
    out = await sync.sync(req.user, { productIds: pids }, { force: true, name: `Etiket yenileme (${pids.length} ürün)` });
  } else if (b.action === 'unbind') {
    const x = [pids];
    const r = await db.query(`UPDATE devices dv SET product_id = NULL, needs_sync = FALSE WHERE dv.product_id = ANY($1::bigint[]) AND ${scopeSql(req.user, 'dv', x)}`, x);
    out = { affected: r.rowCount };
  } else if (b.action === 'delete') {
    await db.tx(async (c) => {
      await c.query('UPDATE devices SET product_id = NULL, needs_sync = FALSE WHERE product_id = ANY($1::bigint[])', [pids]);
      await c.query('DELETE FROM products WHERE id = ANY($1::bigint[])', [pids]);
    });
  } else fail(400, 'Bilinmeyen işlem.');
  await audit.log(req.user, 'product.bulk_' + b.action, {
    entityType: 'product', dealerId: products[0].dealer_id, tenantId: products[0].tenant_id, branchId: null,
    message: `${pids.length} ürün${b.value ? ' → ' + b.value : ''}`, details: { ids: pids.slice(0, 500) },
  });
  res.json({ ok: true, ...out });
});

// Toplu gorsel: { items: [{ code, image (data URL) }] } - istemci ZIP'i acar (dosya adi = urun kodu / barkod).
api.post('/products/images', auth.requireApi('product.edit'), async (req, res) => {
  const items = Array.isArray((req.body || {}).items) ? req.body.items : [];
  if (!items.length) fail(400, 'Görsel yok.');
  if (items.length > 500) fail(400, 'Tek seferde en fazla 500 görsel.');
  const t = await targetTenant(req.user, req.body.tenantId);
  const out = { updated: 0, notFound: [] };
  await db.tx(async (c) => {
    const ids = [];
    for (const it of items) {
      const code = String(it.code || '').trim();
      const img = String(it.image || '');
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(img) || img.length > 400000) { out.notFound.push(code + ' (geçersiz görsel)'); continue; }
      const r = await c.query(
        `UPDATE products p SET image = $3, updated_at = now() WHERE p.tenant_id = $1 AND (lower(p.code) = lower($2) OR p.barcode = $2
           OR EXISTS (SELECT 1 FROM product_barcodes x WHERE x.product_id = p.id AND x.code = $2)) RETURNING id`, [t.tenantId, code, img]);
      if (r.rowCount) { out.updated += r.rowCount; ids.push(...r.rows.map((x) => x.id)); } else out.notFound.push(code);
    }
    await sync.markProducts(c, ids);
  });
  await audit.log(req.user, 'product.images', { entityType: 'product', dealerId: t.dealerId, tenantId: t.tenantId, branchId: null, message: `${out.updated} görsel` });
  res.json(out);
});

api.delete('/products/:id', numId, requireDelete, async (req, res) => {
  const p = await loadProduct(req, true);
  await db.tx(async (c) => {
    await c.query('UPDATE devices SET product_id = NULL, needs_sync = FALSE WHERE product_id = $1', [p.id]);
    await c.query('DELETE FROM products WHERE id = $1', [p.id]);
  });
  await audit.log(req.user, 'product.deleted', { entityType: 'product', entityId: p.id, dealerId: p.dealer_id, tenantId: p.tenant_id, branchId: null, message: `${p.name} (${p.code})` });
  res.json({ ok: true });
});

// ======================= Kategoriler =======================
api.get('/categories', requireView, async (req, res) => {
  const t = await targetTenant(req.user, req.query.tenantId);
  const rows = await db.many(
    `SELECT c.*, (SELECT count(*)::int FROM products p WHERE p.category_id = c.id) AS product_count FROM categories c WHERE c.tenant_id = $1 ORDER BY c.sort, lower(c.name)`, [t.tenantId]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const r of rows) {
    const names = [];
    let cur = r; let g = 0;
    while (cur && g++ < 6) { names.unshift(cur.name); cur = cur.parent_id ? byId.get(cur.parent_id) : null; }
    r.path = names.join(' › ');
    r.depth = names.length;
  }
  rows.sort((a, b) => a.path.localeCompare(b.path, 'tr'));
  res.json(rows);
});
api.post('/categories', auth.requireApi('product.edit'), async (req, res) => {
  const b = req.body || {};
  const t = await targetTenant(req.user, b.tenantId);
  const parentId = optionalId(b.parentId, 'Üst kategori');
  if (parentId) {
    const depth = await db.one(`WITH RECURSIVE up AS (SELECT id, parent_id, 1 AS d FROM categories WHERE id = $1 AND tenant_id = $2
                                 UNION ALL SELECT c.id, c.parent_id, up.d + 1 FROM categories c JOIN up ON c.id = up.parent_id) SELECT max(d) AS d FROM up`, [parentId, t.tenantId]);
    if (!depth || !depth.d) fail(400, 'Üst kategori bulunamadı.');
    if (depth.d >= 4) fail(400, 'Kategori ağacı en fazla 4 seviye olabilir.');
  }
  const name = text(b.name, 80) || fail(400, 'Kategori adı gerekli.');
  const row = await db.one('INSERT INTO categories (tenant_id, parent_id, name, code) VALUES ($1, $2, $3, $4) RETURNING *', [t.tenantId, parentId, name, text(b.code, 30)]);
  res.json(row);
});
async function loadCategory(req) {
  const id = parseId(req.params.id);
  const c = id && await db.one('SELECT c.*, t.dealer_id FROM categories c JOIN tenants t ON t.id = c.tenant_id WHERE c.id = $1', [id]);
  if (!c || !productVisible(req.user, c)) fail(404, 'Kategori bulunamadı.');
  return c;
}
api.post('/categories/:id', auth.requireApi('product.edit'), async (req, res) => {
  const c = await loadCategory(req);
  const name = req.body.name !== undefined ? text(req.body.name, 80) || fail(400, 'Ad boş olamaz.') : c.name;
  await db.tx(async (x) => {
    await x.query('UPDATE categories SET name = $2, code = $3 WHERE id = $1', [c.id, name, req.body.code !== undefined ? text(req.body.code, 30) : c.code]);
    await x.query('UPDATE products SET category = $2 WHERE category_id = $1', [c.id, name]);
  });
  res.json({ ok: true });
});
api.delete('/categories/:id', auth.requireApi('product.edit'), async (req, res) => {
  const c = await loadCategory(req);
  await db.query('DELETE FROM categories WHERE id = $1', [c.id]);
  res.json({ ok: true });
});

// ======================= Ozel alan tanimlari =======================
api.get('/product-fields', requireView, async (req, res) => {
  const t = await targetTenant(req.user, req.query.tenantId);
  res.json(await fieldDefs(t.tenantId));
});
api.post('/product-fields', auth.requireApi('tenant.edit'), async (req, res) => {
  const b = req.body || {};
  const t = await targetTenant(req.user, b.tenantId);
  const key = String(b.key || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, '').slice(0, 40);
  if (!key) fail(400, 'Alan anahtarı gerekli (ör. raf_omru).');
  if (!['text', 'number', 'date', 'list', 'bool', 'image'].includes(b.type)) fail(400, 'Alan tipi geçersiz.');
  const options = b.type === 'list' ? (Array.isArray(b.options) ? b.options : String(b.options || '').split(',')).map((s) => String(s).trim()).filter(Boolean) : null;
  const row = await db.one(
    `INSERT INTO product_field_defs (tenant_id, key, label, type, options, per_branch, sort) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (tenant_id, key) DO UPDATE SET label = EXCLUDED.label, type = EXCLUDED.type, options = EXCLUDED.options, per_branch = EXCLUDED.per_branch, sort = EXCLUDED.sort RETURNING *`,
    [t.tenantId, key, text(b.label, 80) || key, b.type, options ? JSON.stringify(options) : null, !!b.perBranch, parseInt(b.sort, 10) || 0]);
  await audit.log(req.user, 'product.field_defined', { entityType: 'tenant', entityId: t.tenantId, dealerId: t.dealerId, tenantId: t.tenantId, branchId: null, message: `${key} (${b.type})` });
  res.json(row);
});
api.delete('/product-fields/:id', auth.requireApi('tenant.edit'), async (req, res) => {
  const id = parseId(req.params.id);
  const d = id && await db.one('SELECT f.*, t.dealer_id FROM product_field_defs f JOIN tenants t ON t.id = f.tenant_id WHERE f.id = $1', [id]);
  if (!d || !productVisible(req.user, d)) fail(404, 'Alan bulunamadı.');
  await db.query('DELETE FROM product_field_defs WHERE id = $1', [d.id]);
  res.json({ ok: true });
});

// ======================= Fiyat listeleri =======================
api.get('/price-lists', requireView, async (req, res) => {
  const t = await targetTenant(req.user, req.query.tenantId);
  res.json(await db.many(
    `SELECT pl.*, (SELECT count(*)::int FROM branches b WHERE b.tenant_id = pl.tenant_id AND b.price_list_code = pl.code) AS branch_count,
            (SELECT count(*)::int FROM product_prices pp WHERE pp.tenant_id = pl.tenant_id AND pp.list_code = pl.code) AS price_count
       FROM price_lists pl WHERE pl.tenant_id = $1 ORDER BY pl.code`, [t.tenantId]));
});
api.post('/price-lists', auth.requireApi('price.edit'), async (req, res) => {
  const b = req.body || {};
  const t = await targetTenant(req.user, b.tenantId);
  const code = String(b.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 40);
  if (!code) fail(400, 'Liste kodu gerekli.');
  const row = await db.one(
    `INSERT INTO price_lists (tenant_id, code, name, type) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name, type = EXCLUDED.type RETURNING *`,
    [t.tenantId, code, text(b.name, 80) || code, ['retail', 'wholesale', 'member', 'branch', 'other'].includes(b.type) ? b.type : 'retail']);
  res.json(row);
});
api.delete('/price-lists/:id', auth.requireApi('price.edit'), async (req, res) => {
  const id = parseId(req.params.id);
  const l = id && await db.one('SELECT pl.*, t.dealer_id FROM price_lists pl JOIN tenants t ON t.id = pl.tenant_id WHERE pl.id = $1', [id]);
  if (!l || !productVisible(req.user, l)) fail(404, 'Liste bulunamadı.');
  await db.tx(async (c) => {
    await c.query('DELETE FROM product_prices WHERE tenant_id = $1 AND list_code = $2', [l.tenant_id, l.code]);
    await c.query('DELETE FROM price_lists WHERE id = $1', [l.id]);
  });
  res.json({ ok: true });
});

// ======================= Doviz kurlari =======================
api.get('/fx-rates', requireView, async (req, res) => {
  res.json(await db.many('SELECT * FROM fx_rates ORDER BY currency'));
});
api.post('/fx-rates', auth.requireApi('price.edit'), async (req, res) => {
  const b = req.body || {};
  const cur = String(b.currency || '').toUpperCase();
  if (!['USD', 'EUR', 'GBP'].includes(cur)) fail(400, 'Para birimi USD, EUR veya GBP olmalı.');
  const rate = parseNum(b.rate, 'Kur');
  if (!(rate > 0)) fail(400, 'Kur pozitif olmalı.');
  res.json(await require('../fx').setRate(cur, rate, 'manual', req.user));
});
api.post('/fx-rates/refresh', auth.requireApi('price.edit'), async (req, res) => {
  res.json(await require('../fx').refreshTcmb(req.user));
});

// ======================= Kaydedilmis gorunumler =======================
api.get('/views', auth.requireApi(), async (req, res) => {
  if (!req.user.id) return res.json([]);
  res.json(await db.many('SELECT id, name, config FROM user_views WHERE user_id = $1 AND page = $2 ORDER BY name', [req.user.id, String(req.query.page || '')]));
});
api.post('/views', auth.requireApi(), async (req, res) => {
  const b = req.body || {};
  if (!req.user.id) fail(400, 'API anahtarı görünüm kaydedemez.');
  const name = text(b.name, 60) || fail(400, 'Görünüm adı gerekli.');
  const row = await db.one(
    `INSERT INTO user_views (user_id, page, name, config) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, page, name) DO UPDATE SET config = EXCLUDED.config RETURNING id, name, config`,
    [req.user.id, String(b.page || '').slice(0, 40), name, JSON.stringify(b.config || {})]);
  res.json(row);
});
api.delete('/views/:id', auth.requireApi(), async (req, res) => {
  await db.query('DELETE FROM user_views WHERE id = $1 AND user_id = $2', [parseId(req.params.id), req.user.id]);
  res.json({ ok: true });
});

// ======================= Etiket <-> urun eslestirme =======================
// { productId } | { code } | { barcode } | { productId: null } (eslestirmeyi kaldir)
api.post('/devices/:serial/product', requireAssign, async (req, res) => {
  const serial = normalizeSerial(req.params.serial);
  const dv = await db.one('SELECT id, dealer_id, tenant_id, branch_id, product_id FROM devices WHERE id = $1', [serial]);
  if (!dv || !inScope(req.user, dv)) fail(404, 'Etiket bulunamadı. Önce Etiketler sayfasından ekleyin.');
  if (!P.canAt(req.user, 'device.assign', dv.branch_id)) fail(403, 'Bu şubede eşleştirme yetkiniz yok.');
  if (!dv.tenant_id) fail(400, 'Etiket henüz bir firmaya atanmamış.');
  const b = req.body || {};
  let product = null;
  if (b.productId) {
    product = await db.one('SELECT id, name, dealer_id, tenant_id FROM products WHERE id = $1', [optionalId(b.productId, 'Ürün')]);
  } else if (b.code) {
    product = await db.one('SELECT id, name, dealer_id, tenant_id FROM products WHERE tenant_id = $1 AND lower(code) = lower($2)', [dv.tenant_id, String(b.code).trim()]);
  } else if (b.barcode) {
    const bc = String(b.barcode).replace(/\s/g, '');
    product = await db.one(
      `SELECT p.id, p.name, p.dealer_id, p.tenant_id FROM products p WHERE p.tenant_id = $1
         AND (p.barcode = $2 OR p.plu = $2 OR EXISTS (SELECT 1 FROM product_barcodes x WHERE x.product_id = p.id AND x.code = $2)) ORDER BY p.id LIMIT 1`, [dv.tenant_id, bc]);
  }
  const unbind = !b.productId && !b.code && !b.barcode;
  if (!unbind && !product) fail(404, 'Ürün bulunamadı.');
  if (product && Number(product.tenant_id) !== Number(dv.tenant_id)) fail(400, 'Ürün ile etiket aynı firmaya ait değil.');
  const pid = product ? product.id : null;
  await db.tx(async (c) => {
    await c.query('UPDATE devices SET product_id = $2, needs_sync = $3 WHERE id = $1', [serial, pid, !!pid]);
    // Esleme gecmisi (slot 1)
    if (String(dv.product_id || '') !== String(pid || '')) {
      await c.query(`UPDATE device_assignments SET unassigned_at = now(), unassigned_by = $2 WHERE device_id = $1 AND slot = 1 AND unassigned_at IS NULL`, [serial, req.user.username]);
      if (pid) await c.query('INSERT INTO device_assignments (device_id, slot, product_id, product_name, assigned_by) VALUES ($1, 1, $2, $3, $4)', [serial, pid, product.name, req.user.username]);
    }
  });
  await audit.log(req.user, 'device.product', {
    entityType: 'device', entityId: serial, dealerId: dv.dealer_id, tenantId: dv.tenant_id, branchId: dv.branch_id,
    message: product ? `${product.name} ürününe bağlandı` : 'Ürün bağlantısı kaldırıldı',
    details: { before: { productId: dv.product_id }, after: { productId: pid } },
  });
  // Eslestirme sonrasi test gonderimi: etiket hemen yeni urunu gostersin.
  let test = null;
  if (pid && b.send !== false && P.canAt(req.user, 'label.send', dv.branch_id)) {
    try {
      const r = await sync.sync(req.user, { serials: [serial] }, { name: `Eşleştirme sonrası gönderim (${serial})`, source: 'product' });
      test = { batchId: r.batchId, queued: r.queued, unchanged: r.unchanged, skipped: r.skipped };
    } catch (err) {
      test = { error: err.message };
    }
  }
  res.json({ ok: true, serial, productId: pid, productName: product ? product.name : null, test });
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

// ======================= Ekran basina varsayilan sablon =======================
// Uc seviye: merkez (tum bayiler), bayi (tum firmalari), firma. Etiketin
// sablonu: etikete ozel > firma > bayi > merkez > o ekranin ilk hazir sablonu.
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
  if ((req.user.branch_id || req.user.branchRoles) && !P.can(req.user, 'tenant.edit')) fail(403, 'Ekran şablonlarını firma yöneticisi değiştirebilir.');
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

// ======================= Degisenleri etiketlere gonder =======================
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

module.exports = { api, parsePrice, parseDate, importRows, targetTenant };
