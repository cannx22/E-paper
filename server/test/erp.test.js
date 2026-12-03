// ERP entegrasyonu ve stok: demo kurulumu (sanal gateway'lerle etiket
// gonderimi), Demo ERP calismasi, stok ozeti / listesi / detayi, elle stok
// duzeltme, REST (Logo esleme) baglayicisi, push kaydi, bayi modu ve demo silme.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { startServer } = require('./harness');

let h;
let erp;
const S = {};
const ok = (r, msg) => { assert.ok(r.status >= 200 && r.status < 300, `${msg}: ${r.status} ${typeof r.data === 'string' ? r.data : JSON.stringify(r.data)}`); return r.data; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, step = 300) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('zaman asimi');
    await sleep(step);
  }
}

// Sahte Logo koprusu: Logo sutun adlariyla JSON doner
let erpRows = [];
test.before(async () => {
  erp = http.createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer gizli') { res.writeHead(401); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: { items: erpRows } }));
  });
  await new Promise((r) => erp.listen(0, '127.0.0.1', r));
  S.erpUrl = `http://127.0.0.1:${erp.address().port}/items`;
  h = await startServer({ FX_AUTO: 'off', INTEGRATION_TICK_MS: '1000' });
});
test.after(async () => {
  erp.close();
  if (h) await h.stop();
});

test('bayi modu kapali: firma bayi secmeden acilir', async () => {
  const me = ok(await h.admin.get('/api/me'), 'me');
  assert.equal(me.dealerMode, false);
  const t = ok(await h.admin.post('/api/tenants', { name: 'Logo Market', firstBranch: 'Merkez', admin: { email: 'lm@test.local', password: 'Firma12345' } }), 'tenant');
  assert.ok(t.id);
  S.tenantId = t.id;
  S.firma = h.client();
  assert.equal(await S.firma.login('lm@test.local', 'Firma12345'), 302);
  const branches = ok(await S.firma.get('/api/branches'), 'branches');
  S.merkez = branches[0].id;
  ok(await S.firma.post('/api/branches/' + S.merkez, { erp_code: '1' }), 'erp kodu');
  ok(await S.firma.post('/api/branches', { name: 'Bornova', code: 'BRN', erp_code: '2' }), 'sube 2');
});

test('demo kurulumu: 3 firma, 5 sube, urunler, stok, etiketler, sanal gateway', async () => {
  const r = ok(await h.admin.post('/api/demo', {}), 'demo');
  assert.equal(r.tenants.length, 3, '3 demo firma');
  assert.ok(r.tenants.every((t) => t.branches === 5), 'her firmada 5 sube');
  assert.equal(r.users.length, 21);
  assert.equal(r.users[0].email, 'demo.yonetici@demo.local');
  assert.equal(r.users[1].email, 'demo.kadikoy@demo.local');
  S.demo = r;
  const state = ok(await h.admin.get('/api/demo'), 'demo state');
  assert.equal(state.installed.tenantId, r.tenantId);
  assert.equal(state.installed.tenants.length, 3);
  for (const t of r.tenants.slice(1)) {
    const s2 = ok(await h.admin.get('/api/stock/summary?tenantId=' + t.id), 'summary ' + t.name);
    assert.equal(s2.branches.length, 5);
    assert.ok(s2.kpi.products >= 40, t.name + ' urunleri geldi');
    assert.ok(s2.kpi.out >= 1, t.name + ' stokta olmayan urun var');
  }
  const sum = ok(await h.admin.get('/api/stock/summary?tenantId=' + r.tenantId), 'summary');
  assert.equal(sum.mode, 'branch');
  assert.equal(sum.branches.length, 5);
  assert.ok(sum.kpi.products >= 80, 'urunler geldi');
  assert.ok(sum.kpi.out >= 1, 'stokta olmayan urun var ' + JSON.stringify(sum.kpi) + JSON.stringify(sum.critical.slice(0, 3)));
  assert.ok(sum.kpi.value_retail > 0);
  assert.equal(sum.movement.length, 30);
  assert.ok(sum.movement.some((d) => d.outflow > 0), 'gecmis stok hareketi');
  assert.ok(sum.critical.length > 0);
  // Sanal gateway'ler baglanip ilk etiket yuklemesini tamamlar
  await until(async () => {
    const gws = ok(await h.admin.get('/api/gateways'), 'gws');
    return gws.filter((g) => /^DE0000000[1-3]A[1-5]$/.test(g.id) && g.status === 'active').length === 15;
  });
  const batch = await until(async () => {
    const b = ok(await h.admin.get('/api/updates/batches/' + r.batchId), 'batch');
    const c = b.counts || b;
    return (c.queued || 0) + (c.sending || 0) === 0 && c.total > 0 ? b : null;
  }, 90000, 1000);
  assert.ok((batch.counts || batch).success >= 40, 'etiketlerin cogu gitti');
});

test('demo ERP elle calisir; degisiklikler ve stok gecmisi kaydedilir', async () => {
  const list = ok(await h.admin.get('/api/integrations?tenantId=' + S.demo.tenantId), 'list');
  assert.equal(list.items.length, 1);
  assert.ok(list.daily.length >= 6, 'gecmis calismalar grafikte');
  const run = ok(await h.admin.post(`/api/integrations/${S.demo.integrationId}/run`, {}), 'run');
  assert.ok(['success', 'partial'].includes(run.status), run.message);
  assert.ok(run.stats.stockChanged > 0, 'satis stoklari dusurdu');
  assert.ok(run.changes.some((c) => c.field === 'stock'));
  const detail = ok(await h.admin.get('/api/integrations/' + S.demo.integrationId), 'detail');
  assert.equal(detail.runs[0].id, run.id);
  const full = ok(await h.admin.get('/api/integration-runs/' + run.id), 'run detail');
  assert.ok(Array.isArray(full.changes));
});

test('stok listesi: filtre, arama, urun detayi ve elle duzeltme', async () => {
  const t = S.demo.tenantId;
  const all = ok(await h.admin.get(`/api/stock?tenantId=${t}&limit=500`), 'stock');
  assert.ok(all.total >= 80);
  assert.equal(all.items[0].branches.length, 5);
  const out = ok(await h.admin.get(`/api/stock?tenantId=${t}&status=out`), 'out');
  assert.ok(out.items.every((x) => x.status === 'out'));
  const q = ok(await h.admin.get(`/api/stock?tenantId=${t}&q=MNV-001`), 'q');
  assert.equal(q.items.length, 1);
  const pid = q.items[0].id;
  const br = q.items[0].branches[0].branchId;
  ok(await h.admin.post(`/api/stock/products/${pid}?tenantId=${t}&branchId=${br}`, { qty: 123, minStock: 20 }), 'adjust');
  const d = ok(await h.admin.get(`/api/stock/products/${pid}?tenantId=${t}`), 'detail');
  const lv = d.levels.find((x) => x.branch_id === br);
  assert.equal(lv.qty, 123);
  assert.equal(lv.min, 20);
  assert.equal(d.moves[0].source, 'panel');
  assert.ok(d.series.length > 0);
  // Sube kullanicisi sadece kendi subesini gorur
  const sube = h.client();
  assert.equal(await sube.login(S.demo.users[1].email, S.demo.users[1].password), 302);
  const ss = ok(await sube.get('/api/stock/summary'), 'sube summary');
  assert.equal(ss.branches.length, 1);
});

test('REST (Logo) baglayicisi: test, calisma, sube fiyati ve stok', async () => {
  erpRows = [
    { LOGICALREF: 11, CODE: 'L-001', NAME: 'Logo Çay 1 kg', BARCODE: '8690000000012', UNIT: 'adet', PRICE: '219,90', INVENNO: '1', ONHAND: 40, MINLEVEL: 10 },
    { LOGICALREF: 11, CODE: 'L-001', NAME: 'Logo Çay 1 kg', BARCODE: '8690000000012', UNIT: 'adet', PRICE: '209,90', INVENNO: '2', ONHAND: 3, MINLEVEL: 10 },
    { LOGICALREF: 12, CODE: 'L-002', NAME: 'Logo Kahve', PRICE: 99.5, INVENNO: '1', ONHAND: 0 },
    { LOGICALREF: 12, CODE: 'L-002', NAME: 'Logo Kahve', PRICE: 99.5, INVENNO: '9', ONHAND: 5 },
  ];
  const it = ok(await S.firma.post('/api/integrations', {
    type: 'logo', name: 'Logo Tiger', scheduleMinutes: '', config: { url: S.erpUrl, itemsPath: 'data.items', authValue: 'Bearer gizli' },
  }), 'create');
  assert.equal(it.config.authValue, '••••••');
  const tst = ok(await S.firma.post(`/api/integrations/${it.id}/test`, {}), 'test');
  assert.ok(tst.ok, tst.message);
  assert.equal(tst.count, 4);
  const run = ok(await S.firma.post(`/api/integrations/${it.id}/run`, {}), 'run');
  assert.equal(run.status, 'partial', 'eslesmeyen ambar hatasi');
  assert.equal(run.stats.created, 2, JSON.stringify(run));
  assert.ok(run.errors.some((e) => /9/.test(e.message)));
  const p = ok(await S.firma.get('/api/stock?q=L-001'), 'stock').items[0];
  assert.equal(p.total, 43);
  assert.equal(p.status, 'low');
  // Bornova (ERP 2) fiyati farkli: sube fiyati yazildi
  const prod = ok(await S.firma.get('/api/products/' + p.id), 'product');
  assert.equal(Number(prod.price), 219.9);
  // Ikinci calisma: degisiklik yok
  const run2 = ok(await S.firma.post(`/api/integrations/${it.id}/run`, {}), 'run2');
  assert.equal(run2.stats.created, 0);
  assert.equal(run2.stats.stockChanged, 0);
  // Yanlis anahtar -> calisma basarisiz
  ok(await S.firma.post(`/api/integrations/${it.id}`, { config: { authValue: 'Bearer yanlis' } }), 'update');
  const run3 = ok(await S.firma.post(`/api/integrations/${it.id}/run`, {}), 'run3');
  assert.equal(run3.status, 'failed');
  assert.match(run3.message, /401/);
});

test('push kaydi', async () => {
  const it = ok(await S.firma.post('/api/integrations', { type: 'push', name: 'ERP betiği' }), 'push');
  const k = ok(await S.firma.post('/api/api-keys', { name: 'erp', permissions: ['product.view', 'product.create', 'product.edit', 'price.edit'] }), 'key');
  const r = await fetch(h.base + '/api/products/bulk', {
    method: 'PUT', headers: { Authorization: 'Bearer ' + k.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows: [
      { code: 'P-1', name: 'Push Ürün', price: 10, stockQty: 999 },
      { code: 'P-1', branchCode: 'BRN', stockQty: '12', minStock: 15 },
    ] }),
  });
  assert.equal(r.status, 200);
  const d = ok(await S.firma.get('/api/integrations/' + it.id), 'detail');
  assert.equal(d.runs.length, 1);
  assert.equal(d.runs[0].trigger, 'api');
  // Sube satirindaki stok subeye yazilir, toplam subelerden hesaplanir
  const p = ok(await S.firma.get('/api/stock?q=P-1'), 'stock').items[0];
  const brn = p.branches.find((b) => b.name === 'Bornova');
  assert.equal(brn.qty, 12);
  assert.equal(brn.status, 'low');
  assert.equal(p.total, 12);
  // Genel bakis: grafik ve uyari alanlari
  const dash = ok(await S.firma.get('/api/dashboard'), 'dashboard');
  assert.equal(dash.daily.length, 14);
  assert.ok(dash.stock.tracked > 0 && dash.stock.low >= 1);
  assert.ok(dash.runs.length >= 1);
  const sum = ok(await S.firma.get('/api/updates/summary'), 'summary');
  assert.equal(sum.daily.length, 14);
});

test('demo silinir', async () => {
  ok(await h.admin.del('/api/demo'), 'delete');
  const state = ok(await h.admin.get('/api/demo'), 'state');
  assert.equal(state.installed, null);
  const tenants = ok(await h.admin.get('/api/tenants'), 'tenants');
  assert.ok(!(tenants.items || tenants).some((t) => /^Demo (Market|Yapı Market|Elektronik)/.test(t.name)));
});
