// Faz B: urun modeli, ozel alanlar, coklu barkod, kategori, seviyeli fiyat,
// fiyat gecmisi, onay akisi, toplu fiyat, ice/disa aktarma, doviz, etiket verisi.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./harness');

let h;
const S = {};
const ok = (r, msg) => { assert.ok(r.status >= 200 && r.status < 300, `${msg}: ${r.status} ${typeof r.data === 'string' ? r.data : JSON.stringify(r.data)}`); return r.data; };

test.before(async () => {
  h = await startServer({ FX_AUTO: 'off' });
  const d = ok(await h.admin.post('/api/dealers', { name: 'B Bayi', admin: { email: 'bb@test.local', password: 'Bayi12345' } }), 'dealer');
  const bayi = h.client();
  await bayi.login('bb@test.local', 'Bayi12345');
  const t = ok(await bayi.post('/api/tenants', { name: 'Market B', firstBranch: 'Merkez', admin: { email: 'fb@test.local', password: 'Firma12345' } }), 'tenant');
  S.tenantId = t.id;
  S.firma = h.client();
  await S.firma.login('fb@test.local', 'Firma12345');
  ok(await S.firma.post('/api/tenants/' + t.id, { settings: { approvalPct: 20, currencyThresholdPct: 1, priceRounding: null } }), 'settings');
  const region = ok(await S.firma.post('/api/regions', { name: 'Ege' }), 'region');
  S.regionId = region.id;
  S.branchA = ok(await S.firma.get('/api/branches'), 'b')[0].id;
  S.branchB = ok(await S.firma.post('/api/branches', { name: 'Alsancak', code: 'ALS', erp_code: 'D02', region_id: region.id }), 'b2').id;
  ok(await S.firma.post('/api/users', { email: 'pm@test.local', password: 'Fiyat12345', role: 'price_manager' }), 'pm');
  S.pm = h.client();
  await S.pm.login('pm@test.local', 'Fiyat12345');
  S.dealer = d;
});
test.after(async () => { await h.stop(); });

test('genisletilmis urun, ozel alan, coklu barkod, kategori', async () => {
  ok(await S.firma.post('/api/product-fields', { key: 'raf_omru', label: 'Raf ömrü (gün)', type: 'number' }), 'field');
  ok(await S.firma.post('/api/product-fields', { key: 'organik', label: 'Organik', type: 'bool' }), 'field2');
  ok(await S.firma.post('/api/product-fields', { key: 'sinif', label: 'Sınıf', type: 'list', options: 'I,II' }), 'field3');
  const root = ok(await S.firma.post('/api/categories', { name: 'Gıda' }), 'cat');
  const sub = ok(await S.firma.post('/api/categories', { name: 'Meyve Sebze', parentId: root.id }), 'cat2');
  const cats = ok(await S.firma.get('/api/categories'), 'cats');
  assert.ok(cats.find((c) => c.path === 'Gıda › Meyve Sebze'));
  // Hatali kontrol hanesi
  assert.equal((await S.firma.post('/api/products', { name: 'X', barcode: '8690000000013' })).status, 400);
  const p = ok(await S.firma.post('/api/products', {
    name: 'Domates', code: 'DOM', barcode: '8690000000012', barcodes: ['12345670'], shortName: 'Domates', brand: 'Bahçe',
    categoryId: sub.id, department: 'Manav', price: '20,00', unit: 'kg', unitQty: 1, unitBase: 'kg', origin: 'Antalya', expiryDate: '05.12.2026',
    hksTag: 'K123', vatRate: 1, memberPrice: '18,50', names: { en: 'Tomato' }, customFields: { raf_omru: '7', organik: 'evet', sinif: 'I' },
  }), 'product');
  S.productId = p.id;
  const d = ok(await S.firma.get('/api/products/' + p.id), 'get');
  assert.equal(d.categoryName, 'Meyve Sebze');
  assert.equal(d.expiryDate, '2026-12-05');
  assert.equal(d.customFields.raf_omru, 7);
  assert.equal(d.customFields.organik, true);
  assert.equal(d.names.en, 'Tomato');
  assert.equal(d.barcodes.length, 2);
  assert.equal(d.unitPriceText, '20,00 TL/KG');
  assert.equal((await S.firma.post('/api/products', { name: 'Y', customFields: { sinif: 'III' } })).status, 400);
  // Ikinci barkodla arama ve ayni barkod baska urunde olamaz
  const s = ok(await S.firma.get('/api/products?q=12345670'), 'search');
  assert.equal(s.products.length, 1);
  assert.equal((await S.firma.post('/api/products', { name: 'Z', barcodes: ['12345670'] })).status, 409);
  const exp = ok(await S.firma.get('/api/products?filter=expiring&expiringDays=30'), 'expiring');
  assert.equal(exp.products.length, 1);
});

test('seviyeli fiyat: firma < bolge < sube; gecerli fiyat ve gecmis', async () => {
  ok(await S.firma.post(`/api/products/${S.productId}/prices`, { scope: 'region', scopeId: S.regionId, price: '22,00' }), 'region price');
  ok(await S.firma.post(`/api/products/${S.productId}/prices`, { scope: 'branch', scopeId: S.branchA, price: '19,00' }), 'branch price');
  const d = ok(await S.firma.get('/api/products/' + S.productId), 'get');
  const a = d.effective.find((x) => x.branchId === S.branchA);
  const b = d.effective.find((x) => x.branchId === S.branchB);
  assert.equal(a.price, 19); assert.equal(a.source, 'branch');
  assert.equal(b.price, 22); assert.equal(b.source, 'region');
  // Sube fiyatini kaldir -> firma fiyatina duser
  ok(await S.firma.post(`/api/products/${S.productId}/prices`, { scope: 'branch', scopeId: S.branchA, price: null, oldPrice: null }), 'remove');
  const d2 = ok(await S.firma.get('/api/products/' + S.productId), 'get2');
  assert.equal(d2.effective.find((x) => x.branchId === S.branchA).source, 'product');
  const hist = ok(await S.firma.get(`/api/products/${S.productId}/price-history`), 'hist');
  assert.ok(hist.length >= 3);
  assert.ok(hist.some((x) => x.scope === 'region' && x.newPrice === 22));
  // Fiyat listesi: sube TOPTAN listesini gosterir
  ok(await S.firma.post('/api/price-lists', { code: 'TOPTAN', name: 'Toptan', type: 'wholesale' }), 'list');
  ok(await S.firma.post(`/api/products/${S.productId}/prices`, { scope: 'tenant', listCode: 'TOPTAN', price: '15,00' }), 'list price');
  ok(await S.firma.post('/api/branches/' + S.branchA, { price_list_code: 'TOPTAN' }), 'branch list');
  const d3 = ok(await S.firma.get('/api/products/' + S.productId), 'get3');
  const a3 = d3.effective.find((x) => x.branchId === S.branchA);
  assert.equal(a3.price, 15); assert.equal(a3.listCode, 'TOPTAN');
  ok(await S.firma.post('/api/branches/' + S.branchA, { price_list_code: '' }), 'branch list off');
});

test('guvenlik kurallari ve onay akisi', async () => {
  assert.equal((await S.pm.post('/api/products/' + S.productId, { price: '0' })).status, 400, 'sifir fiyat');
  // %20 siniri: 20 -> 30 (%50) onaya duser
  const r = await S.pm.post('/api/products/' + S.productId, { price: '30,00' });
  assert.equal(r.status, 202);
  assert.equal(r.data.priceStatus, 'pending');
  let d = ok(await S.firma.get('/api/products/' + S.productId), 'get');
  assert.equal(d.price, 20, 'fiyat degismedi');
  const reqs = ok(await S.firma.get('/api/price-requests'), 'reqs');
  assert.equal(reqs.length, 1);
  // Talep sahibi kendi talebini onaylayamaz (pm'de price.approve var)
  assert.equal((await S.pm.post(`/api/price-requests/${reqs[0].id}/approve`)).status, 403);
  ok(await S.firma.post(`/api/price-requests/${reqs[0].id}/approve`, { note: 'ok' }), 'approve');
  d = ok(await S.firma.get('/api/products/' + S.productId), 'get2');
  assert.equal(d.price, 30);
  // Maliyetin altinda uyari
  ok(await S.firma.post('/api/products/' + S.productId, { cost: '29' }), 'cost');
  const w = ok(await S.firma.post('/api/products/' + S.productId, { price: '28,00' }), 'below cost');
  assert.ok(w.warnings.some((x) => /maliyet/.test(x)));
});

test('toplu fiyat degisimi: yuzde, yuvarlama, onizleme', async () => {
  for (let i = 1; i <= 3; i++) ok(await S.firma.post('/api/products', { name: 'Ürün ' + i, code: 'T' + i, price: String(10 * i), department: 'Kuru Gıda' }), 'p' + i);
  const pre = ok(await S.firma.post('/api/prices/bulk-change', { filter: { department: 'Kuru Gıda' }, mode: 'percent', value: 5, rounding: '90', dryRun: true }), 'dry');
  assert.equal(pre.count, 3);
  assert.deepEqual(pre.sample.map((x) => x.to).sort((a, b) => a - b), [10.9, 20.9, 31.9]);
  const r = ok(await S.firma.post('/api/prices/bulk-change', { filter: { department: 'Kuru Gıda' }, mode: 'percent', value: 5, rounding: '90', keepOldPrice: false }), 'apply');
  assert.equal(r.applied, 3);
  // Indirim: eski fiyat korunur
  const r2 = ok(await S.firma.post('/api/prices/bulk-change', { filter: { department: 'Kuru Gıda' }, mode: 'percent', value: -10, keepOldPrice: true }), 'discount');
  assert.equal(r2.applied, 3);
  const list = ok(await S.firma.get('/api/products?department=Kuru%20G%C4%B1da'), 'list');
  assert.ok(list.products.every((p) => p.oldPrice > p.price));
  assert.equal((await S.firma.post('/api/prices/bulk-change', { all: true, mode: 'amount', value: -1000 })).status, 400, 'negatif sonuc');
  const ch = ok(await S.firma.get('/api/products?filter=price24h'), 'price24h');
  assert.ok(ch.total >= 3);
});

test('ice aktarma: upsert, sadece fiyat, sube fiyati, satir hatasi, idempotency, csv', async () => {
  const rows = [
    { code: 'T1', price: '11,90' },
    { code: 'YENI1', name: 'Yeni Ürün', price: '5', barcode: '' },
    { code: 'T2', price: '0' },
    { code: 'T3', branchCode: 'ALS', price: '25,00' },
    { code: 'T3', branchCode: 'YOK', price: '1' },
  ];
  const r = ok(await S.firma.post('/api/products/import', { mode: 'prices_only', rows }, { 'Idempotency-Key': 'imp-1' }), 'import');
  assert.equal(r.pricesChanged, 2);
  assert.equal(r.errors.length, 3, JSON.stringify(r.errors));
  const again = await S.firma.post('/api/products/import', { mode: 'prices_only', rows }, { 'Idempotency-Key': 'imp-1' });
  assert.equal(again.headers.get('idempotent-replay'), 'true');
  assert.deepEqual(again.data, r);
  const up = ok(await S.firma.post('/api/products/import', { mode: 'upsert', rows: [{ code: 'YENI1', name: 'Yeni Ürün', price: '5', origin: 'Bursa', expiryDate: '31.12.2026' }] }), 'upsert');
  assert.equal(up.created, 1);
  const csv = await S.firma.get('/api/products-export?format=csv');
  assert.equal(csv.status, 200);
  assert.match(csv.data, /Stok Kodu;Barkod;Ürün Adı/);
  assert.match(csv.data, /YENI1/);
  // PUT /products/bulk (API) - API anahtariyla
  const k = ok(await S.firma.post('/api/api-keys', { name: 'ERP', permissions: ['product.view', 'product.create', 'product.edit', 'price.edit'] }), 'key');
  const put = await fetch(h.base + '/api/products/bulk', {
    method: 'PUT', headers: { Authorization: 'Bearer ' + k.key, 'Content-Type': 'application/json', 'Idempotency-Key': 'erp-1' },
    body: JSON.stringify({ sourceSystem: 'logo', rows: [{ externalId: 'L-100', name: 'ERP Ürünü', price: '9,90', sourceSystem: 'logo' }] }),
  });
  assert.equal(put.status, 200);
  const pj = await put.json();
  assert.equal(pj.created, 1);
  const put2 = await fetch(h.base + '/api/products/bulk', {
    method: 'PUT', headers: { Authorization: 'Bearer ' + k.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows: [{ externalId: 'L-100', name: 'ERP Ürünü', price: '9,90', sourceSystem: 'logo' }] }),
  });
  assert.equal((await put2.json()).created, 0, 'external_id ile eslesti, kopya olusmadi');
});

test('toplu islemler ve kaydedilmis gorunum', async () => {
  const list = ok(await S.firma.get('/api/products?department=Kuru%20G%C4%B1da'), 'list');
  const ids = list.products.map((p) => p.id);
  ok(await S.firma.post('/api/products-bulk', { ids, action: 'sale_closed' }), 'sale_closed');
  const l2 = ok(await S.firma.get('/api/products?status=sale_closed'), 'l2');
  assert.equal(l2.products.length, ids.length);
  ok(await S.firma.post('/api/products-bulk', { ids, action: 'activate' }), 'activate');
  ok(await S.firma.post('/api/views', { page: 'products', name: 'Manav', config: { filter: 'expiring', columns: ['name', 'price'] } }), 'view');
  const v = ok(await S.firma.get('/api/views?page=products'), 'views');
  assert.equal(v[0].name, 'Manav');
});

test('doviz bazli fiyat ve esik', async () => {
  const p = ok(await S.firma.post('/api/products', { name: 'İthal Kahve', code: 'KAHVE', currency: 'USD', fxPrice: '10', price: '320' }), 'fx product');
  const r1 = ok(await h.admin.post('/api/fx-rates', { currency: 'USD', rate: '32.05' }), 'rate');
  assert.equal(r1.changed, 0, '320 -> 320.5 %1 altinda');
  const r2 = ok(await h.admin.post('/api/fx-rates', { currency: 'USD', rate: '34' }), 'rate2');
  assert.equal(r2.changed, 1);
  const d = ok(await S.firma.get('/api/products/' + p.id), 'get');
  assert.equal(d.price, 340);
});

test('etiket verisi: sube fiyati, birim fiyat, son 30 gun, ozel alan', async () => {
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${h.PG_PORT}/etiket`;
  const sync = require('../src/labelsync');
  const pricing = require('../src/pricing');
  const dbm = require('../src/db');
  const row = (await dbm.one('SELECT * FROM products WHERE id = $1', [S.productId]));
  const levels = await pricing.pricesFor([S.productId]);
  const eff = pricing.resolvePrice(row, levels.get(S.productId) || [], { regionId: S.regionId });
  assert.equal(eff.price, 22);
  const low = (await pricing.lowest30([S.productId])).get(S.productId);
  const data = sync.productData({ ...row, price: 18, old_price: 28 }, 'Market B', { branchName: 'Alsancak', lowest30: low });
  assert.equal(data.fiyat, '18,00');
  assert.equal(data.fiyat_tam, '18');
  assert.equal(data.fiyat_kurus, '00');
  assert.equal(data.indirim_yuzde, '%36');
  assert.equal(data.birim_fiyat, '18,00 TL/KG');
  assert.equal(data.skt, '05.12.2026');
  assert.equal(data.ozel_organik, 'Evet');
  assert.equal(data.sube, 'Alsancak');
  assert.ok(data.son30_en_dusuk);
  await dbm.close();
});
