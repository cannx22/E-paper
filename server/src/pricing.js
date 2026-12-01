// Fiyat motoru: seviyeli fiyat, fiyat listeleri, guvenlik kurallari, onay
// akisi, fiyat gecmisi ve "son 30 gunun en dusuk fiyati".
//
// Fiyat uc seviyede tanimlanir: firma (urunun kendisi veya firma fiyat
// listesi), bolge, sube. Alt seviye ustu ezer. Subenin price_list_code'u
// hangi fiyat listesinin gosterilecegini belirler (bos = perakende).
//   gecerli fiyat = sube[liste] > bolge[liste] > firma[liste] > urun.price
const db = require('./db');
const { HttpError } = require('./routes/util');

const SOURCES = ['panel', 'excel', 'api', 'erp', 'campaign', 'schedule', 'bulk', 'dynamic', 'approval', 'fx'];

function num(v) { return v === null || v === undefined || v === '' ? null : Number(v); }

// Yuvarlama kurali: '90' -> x,90 ; '95' ; '99' ; '0' -> tam lira ; null -> 2 hane
function roundPrice(v, rule) {
  if (v == null) return null;
  const n = Number(v);
  if (rule === null || rule === undefined || rule === '') return Math.round(n * 100) / 100;
  if (String(rule) === '0') return Math.round(n);
  const cents = Number(rule) / 100;
  // En yakin x,cc degeri (yukari ya da asagi)
  const base = Math.floor(n);
  const cands = [base - 1 + cents, base + cents, base + 1 + cents].filter((c) => c > 0);
  cands.sort((a, b) => Math.abs(a - n) - Math.abs(b - n));
  return Math.round(cands[0] * 100) / 100;
}

// Toplu degisim: { mode: 'percent'|'amount'|'set', value }
function applyChange(price, mode, value) {
  const p = num(price);
  const v = Number(value);
  if (mode === 'set') return v;
  if (p == null) return null;
  if (mode === 'percent') return p * (1 + v / 100);
  if (mode === 'amount') return p + v;
  throw new HttpError(400, 'HATA: Degisim tipi gecersiz.');
}

// Birim fiyat (Fiyat Etiketi Yonetmeligi): ambalaj miktari + taban birim.
// 0,5 kg 45 TL -> "90,00 TL/KG"
function unitPriceText(price, unitQty, unitBase, currency) {
  const p = num(price);
  const q = num(unitQty);
  if (p == null || !q || !unitBase) return '';
  const per = p / q;
  return per.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + (currency === 'TRY' || !currency ? 'TL' : currency) + '/' + String(unitBase).toUpperCase();
}

// Bir subenin (veya bolgenin) urun icin gecerli fiyati ve kaynagi.
// ctx: { branchId, regionId, listCode }  rows: product_prices satirlari
function resolvePrice(product, rows, ctx = {}) {
  const now = Date.now();
  const valid = (r) => (!r.valid_from || new Date(r.valid_from).getTime() <= now) && (!r.valid_to || new Date(r.valid_to).getTime() > now);
  const list = ctx.listCode || null;
  const find = (scope, id, lc) => rows.find((r) => r.scope === scope && Number(r.scope_id) === Number(id) && (r.list_code || null) === lc && valid(r) && r.price != null);
  const order = [];
  if (ctx.branchId) { order.push(['branch', ctx.branchId, list]); if (list) order.push(['branch', ctx.branchId, null]); }
  if (ctx.regionId) { order.push(['region', ctx.regionId, list]); if (list) order.push(['region', ctx.regionId, null]); }
  if (list) order.push(['tenant', product.tenant_id, list]);
  for (const [scope, id, lc] of order) {
    const r = find(scope, id, lc);
    if (r) return { price: num(r.price), oldPrice: num(r.old_price), source: scope, listCode: lc, stock: num(r.stock_qty) };
  }
  return { price: num(product.price), oldPrice: num(product.old_price), source: 'product', listCode: null, stock: num(product.stock_qty) };
}

async function pricesFor(productIds) {
  if (!productIds.length) return new Map();
  const rows = await db.many('SELECT * FROM product_prices WHERE product_id = ANY($1::bigint[])', [productIds]);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.product_id)) map.set(r.product_id, []);
    map.get(r.product_id).push(r);
  }
  return map;
}

// Son 30 gunun en dusuk fiyati (indirim duyurusunda gosterilir).
async function lowest30(productIds) {
  if (!productIds.length) return new Map();
  const rows = await db.many(
    `SELECT p.id, LEAST(p.price, (SELECT min(h.new_price) FROM price_history h
                                   WHERE h.product_id = p.id AND h.scope = 'tenant' AND h.changed_at > now() - interval '30 days'),
                    (SELECT h.new_price FROM price_history h WHERE h.product_id = p.id AND h.scope = 'tenant'
                       AND h.changed_at <= now() - interval '30 days' ORDER BY h.changed_at DESC LIMIT 1)) AS low
       FROM products p WHERE p.id = ANY($1::bigint[])`, [productIds]);
  return new Map(rows.map((r) => [r.id, num(r.low)]));
}

// Kural kontrolu. Doner { needsApproval, pct, warnings[] }; hata durumunda HttpError.
function checkRules(tenantSettings, product, oldPrice, newPrice) {
  const warnings = [];
  if (newPrice !== null && newPrice !== undefined) {
    if (!(Number(newPrice) > 0)) throw new HttpError(400, 'HATA: Fiyat sifir veya negatif olamaz.');
    if (product.cost != null && Number(newPrice) < Number(product.cost)) {
      warnings.push(`Fiyat maliyetin (${Number(product.cost).toFixed(2)}) altında.`);
    }
  }
  let pct = null;
  if (oldPrice != null && newPrice != null && Number(oldPrice) > 0) pct = ((Number(newPrice) - Number(oldPrice)) / Number(oldPrice)) * 100;
  const limit = Number((tenantSettings || {}).approvalPct) || 50;
  const needsApproval = pct !== null && Math.abs(pct) > limit;
  return { needsApproval, pct, warnings, limit };
}

// Etikette gorunen fiyat degisti: ilgili etiketler "bekleyen" olur.
async function markDevices(client, productId, scope, scopeId) {
  if (scope === 'branch') {
    await client.query('UPDATE devices SET needs_sync = TRUE WHERE (product_id = $1 OR id IN (SELECT device_id FROM device_products WHERE product_id = $1)) AND branch_id = $2', [productId, scopeId]);
  } else if (scope === 'region') {
    await client.query('UPDATE devices SET needs_sync = TRUE WHERE (product_id = $1 OR id IN (SELECT device_id FROM device_products WHERE product_id = $1)) AND branch_id IN (SELECT id FROM branches WHERE region_id = $2)', [productId, scopeId]);
  } else {
    await client.query('UPDATE devices SET needs_sync = TRUE WHERE product_id = $1 OR id IN (SELECT device_id FROM device_products WHERE product_id = $1)', [productId]);
  }
}

// Fiyat degisikligini uygular (onay gerekirse talep olusturur).
// opts: { product (satir), scope, scopeId, listCode, price, oldPrice, source, note, user, force (onay atla), tenantSettings }
// Doner: { status: 'applied'|'pending'|'unchanged', requestId?, warnings, pct }
async function setPrice(client, opts) {
  const p = opts.product;
  const scope = opts.scope || 'tenant';
  const scopeId = scope === 'tenant' ? p.tenant_id : opts.scopeId;
  const listCode = opts.listCode || null;
  const user = opts.user || {};
  let cur;
  if (scope === 'tenant' && !listCode) cur = { price: num(p.price), old_price: num(p.old_price) };
  else {
    cur = (await client.query(
      'SELECT price, old_price FROM product_prices WHERE product_id = $1 AND scope = $2 AND scope_id = $3 AND COALESCE(list_code, \'\') = $4',
      [p.id, scope, scopeId, listCode || ''])).rows[0] || { price: null, old_price: null };
  }
  const newPrice = opts.price === undefined ? num(cur.price) : num(opts.price);
  const newOld = opts.oldPrice === undefined ? num(cur.old_price) : num(opts.oldPrice);
  if (newPrice === num(cur.price) && newOld === num(cur.old_price)) return { status: 'unchanged', warnings: [] };
  const baseOld = num(cur.price) != null ? num(cur.price) : (scope !== 'tenant' ? num(p.price) : null);
  const rules = checkRules(opts.tenantSettings, p, baseOld, newPrice);
  if (rules.needsApproval && !opts.force) {
    const r = (await client.query(
      `INSERT INTO price_change_requests (product_id, tenant_id, scope, scope_id, list_code, old_price, new_price, new_old_price, change_pct, note, requested_by, requested_name, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [p.id, p.tenant_id, scope, scopeId, listCode, cur.price, newPrice, newOld, Math.round(rules.pct * 100) / 100, opts.note || null, user.id || null, user.username || null, opts.source || 'panel'])).rows[0];
    return { status: 'pending', requestId: r.id, warnings: rules.warnings, pct: rules.pct, limit: rules.limit };
  }
  if (scope === 'tenant' && !listCode) {
    await client.query('UPDATE products SET price = $2, old_price = $3, price_changed_at = now(), updated_at = now(), updated_by = $4 WHERE id = $1', [p.id, newPrice, newOld, user.id || null]);
  } else if (newPrice === null && newOld === null) {
    await client.query('DELETE FROM product_prices WHERE product_id = $1 AND scope = $2 AND scope_id = $3 AND COALESCE(list_code, \'\') = $4', [p.id, scope, scopeId, listCode || '']);
  } else {
    await client.query(
      `INSERT INTO product_prices (product_id, tenant_id, scope, scope_id, list_code, price, old_price, source, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now())
       ON CONFLICT (product_id, scope, scope_id, COALESCE(list_code, '')) DO UPDATE
         SET price = EXCLUDED.price, old_price = EXCLUDED.old_price, source = EXCLUDED.source, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [p.id, p.tenant_id, scope, scopeId, listCode, newPrice, newOld, SOURCES.includes(opts.source) ? opts.source : 'panel', user.id || null]);
    await client.query('UPDATE products SET price_changed_at = now() WHERE id = $1', [p.id]);
  }
  await client.query(
    `INSERT INTO price_history (product_id, tenant_id, scope, scope_id, list_code, old_price, new_price, old_old_price, new_old_price, source, note, changed_by, username)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [p.id, p.tenant_id, scope, scopeId, listCode, cur.price, newPrice, cur.old_price, newOld, SOURCES.includes(opts.source) ? opts.source : 'panel',
      opts.note || null, user.id || null, user.username || null]);
  await markDevices(client, p.id, scope, scopeId);
  return { status: 'applied', warnings: rules.warnings, pct: rules.pct };
}

module.exports = { roundPrice, applyChange, unitPriceText, resolvePrice, pricesFor, lowest30, checkRules, setPrice, markDevices, num, SOURCES };
