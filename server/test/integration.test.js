// docs/entegrasyon-kilavuzu.md'deki akisin uctan uca dogrulamasi:
// API anahtari -> PUT /products/bulk (ERP alanlari) -> bekleyen etiketler ->
// POST /label-sync -> gateway'e resim gider. Kilavuzdaki her istek burada calisir.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./harness');
const { fakeGateway } = require('./fakegw');

let h;
const S = {};
const ok = (r, msg) => { assert.ok(r.status >= 200 && r.status < 300, `${msg}: ${r.status} ${typeof r.data === 'string' ? r.data : JSON.stringify(r.data)}`); return r.data; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 200) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('zaman asimi');
    await sleep(step);
  }
}
const GW = 'AABBCC0000E1';
const SER = '40000001';

// Kilavuzdaki gibi API anahtariyla istek
async function call(method, path, body, extra) {
  const r = await fetch(h.base + path, {
    method,
    headers: { Authorization: 'Bearer ' + S.key, 'Content-Type': 'application/json; charset=utf-8', ...(extra || {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, headers: r.headers, data: ct.includes('json') ? await r.json() : await r.text() };
}

test.before(async () => {
  h = await startServer({ FX_AUTO: 'off' });
  const d = ok(await h.admin.post('/api/dealers', { name: 'E Bayi', admin: { email: 'eb@test.local', password: 'Bayi12345' } }), 'dealer');
  const bayi = h.client();
  await bayi.login('eb@test.local', 'Bayi12345');
  const t = ok(await bayi.post('/api/tenants', { name: 'Market E', firstBranch: 'Merkez', admin: { email: 'fe@test.local', password: 'Firma12345' } }), 'tenant');
  S.firma = h.client();
  await S.firma.login('fe@test.local', 'Firma12345');
  S.branchId = ok(await S.firma.get('/api/branches'), 'branches')[0].id;
  ok(await S.firma.post('/api/branches', { name: 'Alsancak', code: 'ALS', erp_code: 'D02' }), 'branch2');
  const model = ok(await h.admin.get('/api/screen-models'), 'models').find((m) => m.code === 'EPD29-BWR');
  ok(await h.admin.post('/api/gateways', { id: GW, name: 'GW E' }), 'gw');
  S.gw = await fakeGateway(h.base, GW);
  ok(await h.admin.post(`/api/gateways/${GW}/assign`, { dealerId: d.id, tenantId: t.id, branchId: S.branchId }), 'assign');
  ok(await S.firma.post('/api/devices', { serial: SER, name: 'Raf 1', modelId: model.id, gatewayId: GW }), 'device');
  // Kilavuz 2. adim: anahtar izinleri
  const k = ok(await S.firma.post('/api/api-keys', {
    name: 'Logo Tiger entegrasyonu',
    permissions: ['product.view', 'product.create', 'product.edit', 'price.view', 'price.edit', 'device.view', 'label.send'],
  }), 'key');
  S.key = k.key;
  assert.match(S.key, /^esl_[0-9a-f]{8}_[0-9a-f]{40}$/);
});
test.after(async () => {
  if (S.gw) await S.gw.close();
  await h.stop();
});

test('baglanti testi: /api/me ve yanlis anahtar', async () => {
  const me = ok(await call('GET', '/api/me'), 'me');
  assert.equal(me.apiKey, true);
  assert.ok(me.permissions.includes('label.send'));
  const bad = await fetch(h.base + '/api/me', { headers: { Authorization: 'Bearer esl_00000000_yanlis' } });
  assert.equal(bad.status, 401);
});

test('ilk yukleme: ERP alanlariyla toplu ekleme, idempotency', async () => {
  const body = {
    mode: 'upsert',
    rows: [
      { externalId: '1001', sourceSystem: 'logo', code: 'DOM-001', name: 'Domates', barcode: '8690000000012', unit: 'kg', price: '24,90', vatRate: 1, category: 'Manav' },
      { externalId: '1002', sourceSystem: 'logo', code: 'SAL-001', name: 'Salatalık', unit: 'kg', price: 19.9, vatRate: 1 },
      { externalId: '1003', sourceSystem: 'logo', code: 'BOZUK', name: 'Hatalı', barcode: '8690000000013', price: '5' },
    ],
  };
  const r = ok(await call('PUT', '/api/products/bulk', body, { 'Idempotency-Key': 'logo-ilk-yukleme' }), 'bulk');
  assert.equal(r.created, 2, JSON.stringify(r));
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].row, 3);
  assert.match(r.errors[0].message, /kontrol hanesi/);
  const again = await call('PUT', '/api/products/bulk', body, { 'Idempotency-Key': 'logo-ilk-yukleme' });
  assert.equal(again.headers.get('idempotent-replay'), 'true');
  assert.deepEqual(again.data, r);
  const list = ok(await call('GET', '/api/products?q=DOM-001'), 'list');
  assert.equal(list.products.length, 1);
  S.dom = list.products[0];
  assert.equal(Number(S.dom.price), 24.9);
});

test('etiket esleme sonrasi fiyat guncelleme -> bekleyen -> gonder', async () => {
  ok(await S.firma.post(`/api/devices/${SER}/product`, { productId: S.dom.id }), 'bind');
  await until(() => S.gw.images.length >= 1);
  // Bekleyen yok
  await until(async () => ok(await call('GET', '/api/label-sync/pending'), 'pending').pending === 0);
  // Gunluk fiyat: sadece fiyat modu, ERP kimligiyle eslesir
  const r = ok(await call('PUT', '/api/products/bulk', { mode: 'prices_only', rows: [
    { externalId: '1001', sourceSystem: 'logo', price: '22,50' },
    { externalId: '1002', sourceSystem: 'logo', price: '19,90' },
    { externalId: '9999', sourceSystem: 'logo', price: '1' },
  ] }), 'prices');
  assert.equal(r.pricesChanged, 1, JSON.stringify(r));
  assert.equal(r.unchanged, 1);
  assert.equal(r.errors.length, 1);
  assert.equal(r.affectedDevices, 1);
  const p = ok(await call('GET', '/api/label-sync/pending'), 'pending');
  assert.equal(p.pending, 1);
  const before = S.gw.images.length;
  const s = ok(await call('POST', '/api/label-sync', { pending: true }), 'sync');
  assert.ok(s.queued >= 1, JSON.stringify(s));
  await until(() => S.gw.images.length > before);
  await until(async () => ok(await call('GET', '/api/label-sync/pending'), 'pending').pending === 0);
});

test('sube fiyati ve disa aktarma yetkisi', async () => {
  const r = ok(await call('PUT', '/api/products/bulk', { mode: 'prices_only', rows: [
    { code: 'SAL-001', price: '18,75', branchCode: 'D02' },
    { code: 'SAL-001', price: '18,00', branchCode: 'YOK' },
  ] }), 'branch price');
  assert.equal(r.pricesChanged, 1, JSON.stringify(r));
  assert.match(r.errors[0].message, /Şube bulunamadı/);
  // product.export izni verilmedi
  assert.equal((await call('GET', '/api/products-export?format=csv')).status, 403);
});
