// ERP esitleme motoru ve zamanlayici.
//
// Bir calisma (run):
//   1. Adaptor ERP'den anlik goruntu ceker (adapters.js).
//   2. Mevcut urun / sube fiyat / sube stoklariyla karsilastirilip degisiklik
//      listesi cikarilir (panelde "ne degisti" ekrani icin).
//   3. Urun ve fiyat satirlari Excel / API ile ayni yoldan (products.importRows)
//      yazilir; boylece fiyat kurallari, fiyat gecmisi ve etiket isaretleme
//      tek yerde kalir.
//   4. Sube stoklari stock.js ile yazilir (stok gecmisi dahil).
//   5. auto_send aciksa degisen etiketler tek toplu is olarak kuyruga girer.
//
// Zamanlayici: schedule_minutes dolu ve aktif baglayicilar next_run_at
// geldiginde calisir. Ayni baglayici ayni anda iki kez calismaz (running).
const db = require('../db');
const audit = require('../audit');
const P = require('../permissions');
const stock = require('../stock');
const adapters = require('./adapters');
const { HttpError } = require('../routes/util');

const TICK_MS = Number(process.env.INTEGRATION_TICK_MS) || 20000;
const MAX_CHANGES = 500;
const CHUNK = 5000;
let timer = null;

const lc = (s) => String(s == null ? '' : s).trim().toLocaleLowerCase('tr');
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const sameNum = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(Number(a) - Number(b)) < 0.0005);

// Baglayicinin yazdigi kayitlar icin sistem kullanicisi (firma yoneticisi yetkisiyle).
function systemUser(integration) {
  const u = {
    id: null, username: 'ERP: ' + integration.name, email: null, full_name: integration.name, role: 'tenant_admin',
    dealer_id: integration.dealer_id, tenant_id: integration.tenant_id, branch_id: null, integrationId: integration.id,
  };
  return P.decorate(u, []);
}

// ERP satirlarini urun basina toplar: { key, product: {...}, branches: Map(branchId -> {price, oldPrice, stock, minStock}) }
function groupItems(items, findBranch, errors) {
  const groups = new Map();
  for (const it of items) {
    const key = lc(it.externalId || it.code || it.barcode);
    if (!key) continue;
    let g = groups.get(key);
    if (!g) { g = { key, product: {}, branches: new Map(), hasTenantRow: false }; groups.set(key, g); }
    const info = ['externalId', 'code', 'barcode', 'name', 'category', 'unit', 'brand', 'cost', 'vatRate', 'unitQty', 'unitBase'];
    for (const f of info) if (it[f] !== undefined && g.product[f] === undefined) g.product[f] = it[f];
    if (it.branch === undefined || it.branch === null || it.branch === '') {
      g.hasTenantRow = true;
      if (it.price !== undefined) g.product.price = it.price;
      if (it.oldPrice !== undefined) g.product.oldPrice = it.oldPrice;
      if (it.stock !== undefined) g.product.stock = it.stock;
      if (it.minStock !== undefined) g.product.minStock = it.minStock;
    } else {
      const b = findBranch(it.branch);
      if (!b) {
        if (errors.length < 200 && !errors.some((e) => e.branch === String(it.branch))) {
          errors.push({ code: it.code || it.externalId, branch: String(it.branch), message: `Şube eşleşmedi: "${it.branch}" (şubenin ERP kodunu kontrol edin)` });
        }
        continue;
      }
      const cur = g.branches.get(b.id) || {};
      if (it.price !== undefined) cur.price = it.price;
      if (it.oldPrice !== undefined) cur.oldPrice = it.oldPrice;
      if (it.stock !== undefined) cur.stock = (cur.stock || 0) + it.stock; // ayni subede birden fazla ambar toplanir
      if (it.minStock !== undefined) cur.minStock = it.minStock;
      g.branches.set(b.id, cur);
    }
  }
  // Urun satiri yoksa firma fiyati subelerdeki en sik fiyattir; farkli olan subeler kendi fiyatini alir.
  for (const g of groups.values()) {
    if (g.product.price === undefined && g.branches.size) {
      const counts = new Map();
      for (const v of g.branches.values()) if (v.price !== undefined) counts.set(v.price, (counts.get(v.price) || 0) + 1);
      let best; let n = 0;
      for (const [p, c] of counts) if (c > n) { best = p; n = c; }
      if (best !== undefined) g.product.price = best;
    }
    if (g.product.minStock === undefined) {
      const mins = [...g.branches.values()].map((v) => v.minStock).filter((x) => x !== undefined);
      if (mins.length) g.product.minStock = Math.min(...mins);
    }
  }
  return groups;
}

async function apply(integration, user, items, runId) {
  const { importRows } = require('../routes/products');
  const tenantId = integration.tenant_id;
  const branches = await db.many('SELECT id, name, code, erp_code FROM branches WHERE tenant_id = $1', [tenantId]);
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  // importRows subeyi kod / ERP kodu / ad ile bulur
  const branchRef = new Map(branches.map((b) => [b.id, b.code || b.erp_code || b.name]));
  // Oncelik: ERP kodu > sube kodu > sube adi
  const findBranch = (v) => {
    const k = lc(v);
    if (!k) return null;
    return branches.find((x) => x.erp_code && lc(x.erp_code) === k) || branches.find((x) => x.code && lc(x.code) === k)
      || branches.find((x) => lc(x.name) === k) || null;
  };
  const errors = [];
  const groups = groupItems(items, findBranch, errors);

  // Mevcut durum (degisiklik listesi icin)
  const products = await db.many('SELECT id, code, barcode, external_id, name, price, old_price, stock_qty, min_stock, tenant_id FROM products WHERE tenant_id = $1', [tenantId]);
  const byExt = new Map(); const byCode = new Map(); const byBarcode = new Map();
  for (const p of products) {
    if (p.external_id) byExt.set(lc(p.external_id), p);
    byCode.set(lc(p.code), p);
    if (p.barcode) byBarcode.set(lc(p.barcode), p);
  }
  const findProduct = (g) => (g.product.externalId && byExt.get(lc(g.product.externalId)))
    || (g.product.code && byCode.get(lc(g.product.code))) || (g.product.barcode && byBarcode.get(lc(g.product.barcode))) || null;
  const levels = await db.many(
    `SELECT product_id, scope_id, price, old_price, stock_qty, min_stock FROM product_prices
      WHERE tenant_id = $1 AND scope = 'branch' AND list_code IS NULL`, [tenantId]);
  const lvl = new Map(levels.map((r) => [r.product_id + ':' + r.scope_id, r]));

  const changes = [];
  const addChange = (c) => { if (changes.length < MAX_CHANGES) changes.push(c); };
  const productRows = [];
  const branchPriceRows = [];
  let skippedNew = 0;
  for (const g of groups.values()) {
    const cur = findProduct(g);
    const p = g.product;
    const label = { code: p.code || (cur && cur.code) || p.externalId, name: p.name || (cur && cur.name) || '' };
    if (!cur && !integration.create_products) { skippedNew++; continue; }
    if (!cur) addChange({ ...label, field: 'new', new: p.price != null ? p.price : null });
    else {
      if (integration.sync_products && p.name && p.name !== cur.name) addChange({ ...label, field: 'name', old: cur.name, new: p.name });
      if (integration.sync_prices && p.price !== undefined && !sameNum(p.price, cur.price)) addChange({ ...label, field: 'price', old: num(cur.price), new: p.price });
    }
    const row = { code: p.code, externalId: p.externalId, sourceSystem: p.externalId ? integration.type : undefined, barcode: p.barcode };
    if (!cur || integration.sync_products) {
      Object.assign(row, { name: p.name, category: p.category, unit: p.unit, brand: p.brand, cost: p.cost, vatRate: p.vatRate, unitQty: p.unitQty, unitBase: p.unitBase });
      if (p.minStock !== undefined) row.minStock = p.minStock;
    }
    if (integration.sync_prices) {
      if (p.price !== undefined && p.price > 0) row.price = p.price;
      if (p.oldPrice !== undefined) row.oldPrice = p.oldPrice > 0 ? p.oldPrice : '';
    }
    for (const k of Object.keys(row)) if (row[k] === undefined) delete row[k];
    if (!cur && !row.name) row.name = p.code || p.barcode;
    productRows.push(row);
    if (integration.sync_prices) {
      for (const [bid, v] of g.branches) {
        const tenantPrice = p.price;
        const old = cur ? lvl.get(cur.id + ':' + bid) : null;
        if (v.price !== undefined && v.price > 0 && !sameNum(v.price, tenantPrice)) {
          if (!old || !sameNum(old.price, v.price)) {
            if (cur) addChange({ ...label, field: 'branchPrice', branch: branchName.get(bid), old: old ? num(old.price) : num(cur.price), new: v.price });
            branchPriceRows.push({ code: p.code, externalId: p.externalId, sourceSystem: p.externalId ? integration.type : undefined, branchCode: branchRef.get(bid), price: v.price });
          }
        } else if (old && old.price != null && v.price !== undefined && sameNum(v.price, tenantPrice)) {
          // Sube artik firma fiyatinda: sube fiyati kaldirilir (stok satiri kalir)
          await db.query(`UPDATE product_prices SET price = NULL, old_price = NULL, updated_at = now() WHERE product_id = $1 AND scope = 'branch' AND scope_id = $2 AND list_code IS NULL`, [cur.id, bid]);
          addChange({ ...label, field: 'branchPrice', branch: branchName.get(bid), old: num(old.price), new: v.price });
        }
      }
    }
  }

  // Urun + fiyat: Excel / API ile ayni yol
  const stats = { fetched: items.length, products: groups.size, created: 0, updated: 0, unchanged: 0, pricesChanged: 0, stockChanged: 0, pendingApproval: 0, skippedNew, devices: 0, errors: 0 };
  const runImport = async (rows, mode) => {
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK);
      const r = await importRows({ user }, { tenantId, mode, source: 'integration', rows: part });
      if (mode !== 'prices_only') { stats.created += r.created; stats.updated += r.updated; stats.unchanged += r.unchanged; }
      stats.pricesChanged += r.pricesChanged;
      stats.pendingApproval += r.pendingApproval;
      stats.devices += r.affectedDevices || 0;
      for (const e of r.errors) if (errors.length < 200) errors.push({ code: (e.data && (e.data.code || e.data.externalId)) || '', message: e.message });
    }
  };
  if (productRows.length) await runImport(productRows, 'upsert');
  if (branchPriceRows.length) await runImport(branchPriceRows, 'prices_only');

  // Stok
  if (integration.sync_stock) {
    const fresh = await db.many('SELECT id, code, barcode, external_id, name, tenant_id, stock_qty FROM products WHERE tenant_id = $1', [tenantId]);
    const fx = new Map(); const fc = new Map(); const fb = new Map();
    for (const p of fresh) { if (p.external_id) fx.set(lc(p.external_id), p); fc.set(lc(p.code), p); if (p.barcode) fb.set(lc(p.barcode), p); }
    const touched = [];
    await db.tx(async (c) => {
      for (const g of groups.values()) {
        const p = (g.product.externalId && fx.get(lc(g.product.externalId))) || (g.product.code && fc.get(lc(g.product.code))) || (g.product.barcode && fb.get(lc(g.product.barcode)));
        if (!p) continue;
        const label = { code: p.code, name: p.name };
        let any = false;
        for (const [bid, v] of g.branches) {
          if (v.stock === undefined && v.minStock === undefined) continue;
          const old = lvl.get(p.id + ':' + bid);
          const qty = v.stock !== undefined ? v.stock : (old ? num(old.stock_qty) : null);
          const r = await stock.setBranchStock(c, p, bid, qty, { minStock: v.minStock, source: 'erp', runId });
          if (r.changed) { stats.stockChanged++; addChange({ ...label, field: 'stock', branch: branchName.get(bid), old: r.old, new: r.qty }); }
          any = true;
        }
        if (any) touched.push(p.id);
        else if (g.product.stock !== undefined) {
          const r = await stock.setProductStock(c, p, g.product.stock, { source: 'erp', runId });
          if (r.changed) { stats.stockChanged++; addChange({ ...label, field: 'stock', old: r.old, new: r.qty }); }
        }
      }
      await stock.recalcTotals(c, touched);
    });
  }
  stats.errors = errors.length;
  return { stats, changes, errors };
}

function nextRun(integration) {
  return integration.schedule_minutes ? new Date(Date.now() + integration.schedule_minutes * 60000) : null;
}

// Baglayiciyi calistirir. Doner: run satiri.
async function run(id, opts = {}) {
  const it = await db.one(
    `UPDATE integrations SET running = TRUE WHERE id = $1 AND NOT running AND active RETURNING *`, [id]);
  if (!it) {
    const x = await db.one('SELECT running, active FROM integrations WHERE id = $1', [id]);
    if (!x) throw new HttpError(404, 'HATA: Bağlayıcı bulunamadı.');
    throw new HttpError(409, x.running ? 'HATA: Bu bağlayıcı şu an zaten çalışıyor.' : 'HATA: Bağlayıcı pasif.');
  }
  const trigger = opts.trigger || 'manual';
  const runRow = await db.one(
    'INSERT INTO integration_runs (integration_id, tenant_id, trigger, username) VALUES ($1, $2, $3, $4) RETURNING id',
    [it.id, it.tenant_id, trigger, opts.user ? opts.user.username : 'zamanlayıcı']);
  const user = systemUser(it);
  let status = 'success'; let message = ''; let stats = {}; let changes = []; let errors = []; let batchId = null;
  try {
    const t = await db.one('SELECT active FROM tenants WHERE id = $1', [it.tenant_id]);
    if (!t || !t.active) throw new Error('Firma pasif.');
    const fetched = opts.items ? { items: opts.items } : await adapters.fetchItems(it, { runId: runRow.id });
    const r = await apply(it, user, fetched.items || [], runRow.id);
    ({ stats, changes, errors } = r);
    if (it.auto_send) {
      const labelsync = require('../labelsync');
      const s = await labelsync.sync(user, { pending: true }, { name: `ERP eşitleme: ${it.name}`, source: 'integration' });
      batchId = s.batchId;
      stats.queued = s.queued;
    }
    if (errors.length) status = 'partial';
    message = `${stats.created} yeni, ${stats.updated} güncellenen ürün; ${stats.pricesChanged} fiyat, ${stats.stockChanged} stok değişikliği`
      + (stats.queued ? `; ${stats.queued} etiket kuyruğa alındı` : '') + (errors.length ? `; ${errors.length} hata` : '');
  } catch (err) {
    if (!(err instanceof HttpError) && !(err instanceof Error)) throw err;
    status = 'failed';
    message = String(err.message || err).replace(/^HATA:\s*/, '');
    if (!(err instanceof HttpError) && !/ERP|Bağlantı|bağlanılamadı|Firma|JSON|liste|push|URL|cevap/i.test(message)) console.error('[entegrasyon]', err);
  }
  const row = await db.one(
    `UPDATE integration_runs SET status = $2, stats = $3, changes = $4, errors = $5, message = $6, batch_id = $7, finished_at = now()
      WHERE id = $1 RETURNING *`,
    [runRow.id, status, JSON.stringify(stats), JSON.stringify(changes), JSON.stringify(errors.slice(0, 200)), message, batchId]);
  await db.query(
    `UPDATE integrations SET running = FALSE, last_run_at = now(), last_status = $2, last_message = $3, next_run_at = $4 WHERE id = $1`,
    [it.id, status, message, nextRun(it)]);
  await audit.log(opts.user || null, 'integration.run', {
    username: opts.user ? undefined : 'zamanlayıcı', entityType: 'integration', entityId: it.id, dealerId: it.dealer_id, tenantId: it.tenant_id, branchId: null,
    success: status !== 'failed', message: `${it.name}: ${message}`,
  });
  return row;
}

// API ile gonderim (push): PUT /products/bulk sonucunu bir calisma olarak kaydeder.
async function recordPush(user, tenantId, result) {
  const it = await db.one(`SELECT * FROM integrations WHERE tenant_id = $1 AND type = 'push' AND active ORDER BY id LIMIT 1`, [tenantId]);
  if (!it) return;
  const stats = { fetched: (result.created || 0) + (result.updated || 0) + (result.unchanged || 0) + (result.errors || []).length, created: result.created, updated: result.updated,
    unchanged: result.unchanged, pricesChanged: result.pricesChanged, stockChanged: 0, devices: result.affectedDevices || 0, errors: (result.errors || []).length };
  const status = (result.errors || []).length ? 'partial' : 'success';
  const message = `${result.created} yeni, ${result.updated} güncellenen ürün; ${result.pricesChanged} fiyat değişikliği`;
  await db.query(
    `INSERT INTO integration_runs (integration_id, tenant_id, trigger, status, stats, errors, message, username, finished_at)
     VALUES ($1, $2, 'api', $3, $4, $5, $6, $7, now())`,
    [it.id, tenantId, status, JSON.stringify(stats), JSON.stringify((result.errors || []).slice(0, 200).map((e) => ({ code: e.data && e.data.code, message: e.message }))), message, user.username]);
  await db.query('UPDATE integrations SET last_run_at = now(), last_status = $2, last_message = $3 WHERE id = $1', [it.id, status, message]);
}

async function tick() {
  try {
    const due = await db.many(
      `SELECT id FROM integrations WHERE active AND NOT running AND schedule_minutes IS NOT NULL AND type <> 'push'
          AND COALESCE(next_run_at, now()) <= now() ORDER BY next_run_at NULLS FIRST LIMIT 5`);
    for (const d of due) await run(d.id, { trigger: 'schedule' }).catch((err) => console.error('[entegrasyon] zamanli calisma:', err.message));
  } catch (err) {
    console.error('[entegrasyon] zamanlayici:', err.message);
  }
}

async function start() {
  // Onceki calismada yarim kalanlar
  await db.query(`UPDATE integration_runs SET status = 'failed', message = 'Sunucu yeniden başladı', finished_at = now() WHERE status = 'running'`);
  await db.query('UPDATE integrations SET running = FALSE WHERE running');
  timer = setInterval(tick, TICK_MS);
  timer.unref();
}

function stop() { if (timer) clearInterval(timer); }

module.exports = { run, recordPush, start, stop, systemUser, groupItems };
