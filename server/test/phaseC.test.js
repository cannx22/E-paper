// Faz C: etiket komutlari, telemetri, durumlar, dolasim, coklu urun/sayfa,
// esleme gecmisi, RMA, koli kaydi, gateway ag/kanal/istatistik/log/teshis,
// degisim sihirbazi, firmware imza ve asamali dagitim, kroki.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { Client } = require('pg');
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
const G1 = 'AABBCC000001';
const G2 = 'AABBCC000002';
const G3 = 'AABBCC000003';
const SER = '30000001';

test.before(async () => {
  h = await startServer({ FX_AUTO: 'off', ROAM_EVERY_MS: '500', ROAM_OFFLINE_S: '5' });
  S.db = new Client({ connectionString: `postgres://postgres:postgres@127.0.0.1:${h.PG_PORT}/etiket` });
  await S.db.connect();
  const d = ok(await h.admin.post('/api/dealers', { name: 'C Bayi', admin: { email: 'cb@test.local', password: 'Bayi12345' } }), 'dealer');
  S.dealerId = d.id;
  const bayi = h.client();
  await bayi.login('cb@test.local', 'Bayi12345');
  const t = ok(await bayi.post('/api/tenants', { name: 'Market C', firstBranch: 'Merkez', admin: { email: 'fc@test.local', password: 'Firma12345' } }), 'tenant');
  S.tenantId = t.id;
  S.firma = h.client();
  await S.firma.login('fc@test.local', 'Firma12345');
  S.branchId = ok(await S.firma.get('/api/branches'), 'branches')[0].id;
  const models = ok(await h.admin.get('/api/screen-models'), 'models');
  S.model = models.find((m) => m.code === 'EPD29-BWR');
  ok(await h.admin.post('/api/screen-models/' + S.model.id, { pages: 2, slots: 2, has_led: true, has_buttons: true, battery_mv_full: 3000, battery_mv_empty: 2300 }), 'model ext');
  for (const id of [G1, G2, G3]) {
    ok(await h.admin.post('/api/gateways', { id, name: 'GW ' + id.slice(-1) }), 'gw register');
  }
  S.g1 = await fakeGateway(h.base, G1);
  S.g2 = await fakeGateway(h.base, G2);
  for (const id of [G1, G2]) ok(await h.admin.post(`/api/gateways/${id}/assign`, { dealerId: S.dealerId, tenantId: S.tenantId, branchId: S.branchId }), 'assign');
  ok(await S.firma.post('/api/devices', { serial: SER, name: 'Raf 1', modelId: S.model.id, gatewayId: G1 }), 'device');
  ok(await S.firma.post('/api/devices', { serial: '30000002', name: 'Raf 2', modelId: S.model.id, gatewayId: G1 }), 'device2');
  S.p1 = ok(await S.firma.post('/api/products', { name: 'Elma', code: 'ELM', price: '25,00' }), 'p1');
  S.p2 = ok(await S.firma.post('/api/products', { name: 'Armut', code: 'ARM', price: '30,00', barcode: '8690000000029' }), 'p2');
});
test.after(async () => {
  for (const g of [S.g1, S.g2, S.g3]) if (g) await g.close();
  if (S.db) await S.db.end();
  await h.stop();
});

test('ekran modeli: pil, LED, sayfa, urun yeri alanlari', async () => {
  const m = ok(await h.admin.get('/api/screen-models'), 'models').find((x) => x.id === S.model.id);
  assert.equal(m.pages, 2);
  assert.equal(m.slots, 2);
  assert.equal(m.has_led, true);
  assert.equal((await h.admin.post('/api/screen-models/' + S.model.id, { battery_mv_full: 2000, battery_mv_empty: 2500 })).status, 400);
  const d = ok(await S.firma.get('/api/devices/' + SER), 'dev');
  assert.ok(d.warrantyEnd, 'garanti bitisi');
  assert.equal(d.hasLed, true);
  assert.equal(d.status, 'unbound');
});

test('etiket komutu: LED, sonuc ve telemetri', async () => {
  S.g1.onCmd = (m) => {
    assert.equal(m.cmd, 'led');
    assert.equal(m.args.code, 1);
    assert.deepEqual(m.args.data, [1, 1, 30, 0]);
    return { ok: true, info: { quality: 85, batteryMv: 2900, temp: 22.5, fw: '1.2.0', page: 1 } };
  };
  const r = ok(await S.firma.post(`/api/devices/${SER}/commands`, { type: 'led', args: { color: 'red', pattern: 'blink', seconds: 30 } }), 'led');
  assert.equal(r.result.status, 'acked', JSON.stringify(r.result));
  const d = ok(await S.firma.get('/api/devices/' + SER), 'dev');
  assert.equal(d.linkQuality, 85);
  assert.equal(d.batteryMv, 2900);
  assert.equal(d.batteryPct, 86);
  assert.equal(d.fwVersion, '1.2.0');
  assert.equal(d.temperature, 22.5);
  // Gecersiz komut ve kapsam
  assert.equal((await S.firma.post(`/api/devices/${SER}/commands`, { type: 'xx' })).status, 400);
  const tel = ok(await S.firma.get(`/api/devices/${SER}/telemetry`), 'tel');
  assert.ok(tel.events.find((e) => e.type === 'command'));
  assert.ok(tel.sightings.find((s) => s.gatewayId === G1 && s.current));
});

test('komut: ulasilamayan etiket tekrar denenir, sonra hata; sayfa ve aralik etkisi', async () => {
  let calls = 0;
  S.g1.onCmd = () => { calls++; return { ok: false, message: 'HATA: MAX_RT' }; };
  const r = ok(await S.firma.post(`/api/devices/30000002/commands`, { type: 'ping', waitMs: 15000 }), 'ping');
  const c = await until(async () => {
    const list = ok(await S.firma.get('/api/devices/30000002/commands'), 'cmds');
    return list[0].status === 'failed' ? list[0] : null;
  });
  assert.equal(c.attempts, 3);
  assert.equal(calls, 3);
  assert.ok(r);
  S.g1.onCmd = () => ({ ok: true });
  ok(await S.firma.post(`/api/devices/${SER}/commands`, { type: 'page', args: { page: 2 } }), 'page');
  ok(await S.firma.post(`/api/devices/${SER}/commands`, { type: 'interval', args: { seconds: 120 } }), 'interval');
  const d = ok(await S.firma.get('/api/devices/' + SER), 'dev');
  assert.equal(d.currentPage, 2);
  assert.equal(d.wakeIntervalS, 120);
  // Toplu komut
  const b = ok(await S.firma.post('/api/device-commands', { serials: [SER, '30000002'], type: 'find' }), 'bulk');
  assert.equal(b.queued, 2);
});

test('buton olayi ve etiket telemetrisi (ikinci gateway goruyor)', async () => {
  S.g1.send({ type: 'button', serial: SER, button: 1, event: 'press' });
  S.g2.send({ type: 'device_telemetry', serial: SER, quality: 70, batteryMv: 2850 });
  await until(async () => {
    const t = ok(await S.firma.get(`/api/devices/${SER}/telemetry`), 'tel');
    return t.events.find((e) => e.type === 'button') && t.sightings.find((s) => s.gatewayId === G2);
  });
});

test('esleme, esleme sonrasi test gonderimi, coklu urun ve sayfa', async () => {
  const designs = ok(await S.firma.get('/api/designs?modelId=' + S.model.id), 'designs');
  const list = Array.isArray(designs) ? designs : designs.designs;
  assert.ok(list.length, 'model icin sablon');
  S.designId = list[0].id;
  const r = ok(await S.firma.post(`/api/devices/${SER}/product`, { productId: S.p1.id }), 'bind');
  assert.ok(r.test && r.test.queued >= 1, JSON.stringify(r.test));
  await until(() => S.g1.images.length >= 1);
  // Slot 2 + sayfa 2
  assert.equal((await S.firma.post(`/api/devices/${SER}/slots`, { slots: [{ slot: 3, productId: S.p2.id }] })).status, 400);
  ok(await S.firma.post(`/api/devices/${SER}/slots`, { slots: [{ slot: 2, barcode: '8690000000029' }] }), 'slot');
  ok(await S.firma.post(`/api/devices/${SER}/pages`, { pages: [{ page: 2, templateId: S.designId }] }), 'page tpl');
  const lay = ok(await S.firma.get(`/api/devices/${SER}/layout`), 'layout');
  assert.equal(lay.slots.length, 2);
  assert.equal(lay.slots[1].productName, 'Armut');
  assert.equal(lay.pages[0].page, 2);
  const before = S.g1.images.length;
  const s = ok(await S.firma.post('/api/label-sync', { serials: [SER] }), 'sync');
  assert.ok(s.queued >= 1, JSON.stringify(s));
  const p2 = await until(() => S.g1.images.slice(before).find((i) => i.msg.page === 2));
  assert.equal(p2.buf[3] & 7, 1, 'sayfa 2 -> flags bit 0-2 = 1');
  assert.ok(S.g1.images.slice(before).some((i) => (i.msg.page || 1) === 1 ? (i.buf[3] & 7) === 0 : true));
  // Armut fiyati degisince slot 2 yuzunden etiket bekleyen olur
  ok(await S.firma.post('/api/products/' + S.p2.id, { price: '31,00' }), 'price');
  const d = ok(await S.firma.get('/api/devices/' + SER), 'dev');
  assert.equal(d.needsSync, true);
  // Gecmis
  ok(await S.firma.post(`/api/devices/${SER}/product`, { productId: S.p2.id, send: false }), 'rebind');
  const tel = ok(await S.firma.get(`/api/devices/${SER}/telemetry`), 'tel');
  const a1 = tel.assignments.filter((a) => a.slot === 1);
  assert.equal(a1.length, 2);
  assert.ok(a1.find((a) => a.productName === 'Elma' && a.unassignedAt));
});

test('durum filtreleri ve sayilari', async () => {
  const r = ok(await S.firma.get('/api/devices?counts=1&status=unbound'), 'list');
  assert.ok(r.devices.every((d) => d.status === 'unbound'));
  assert.ok(r.counts);
  const b = ok(await S.firma.get('/api/devices?status=bound'), 'bound');
  assert.ok(b.devices.find((d) => d.serial === SER));
  const low = ok(await S.firma.get('/api/devices?batteryBelow=99'), 'bat');
  assert.ok(low.devices.find((d) => d.serial === SER));
});

test('dolasim: gateway kapaninca etiket komsu gateway e gecer', async () => {
  ok(await S.firma.post('/api/devices/30000002/esl-settings', { autoRoam: false }), 'roam off');
  S.g2.send({ type: 'device_telemetry', serial: '30000002', quality: 60 });
  await sleep(300);
  await S.g1.close();
  S.g1 = null;
  const d = await until(async () => {
    const x = ok(await S.firma.get('/api/devices/' + SER), 'dev');
    return x.gatewayId === G2 ? x : null;
  }, 20000, 500);
  assert.equal(d.gatewayId, G2);
  const d2 = ok(await S.firma.get('/api/devices/30000002'), 'dev2');
  assert.equal(d2.gatewayId, G1, 'auto_roam kapali etiket gecmez');
});

test('RMA: ariza kaydi ve yeni etiketle degisim', async () => {
  assert.equal((await S.firma.post(`/api/devices/${SER}/rma`, {})).status, 400);
  const r = ok(await S.firma.post(`/api/devices/${SER}/rma`, { reason: 'Ekran kırık' }), 'rma');
  assert.equal(r.status, 'open');
  assert.equal(r.inWarranty, true);
  assert.equal((await S.firma.post(`/api/devices/${SER}/rma`, { reason: 'x' })).status, 409);
  const u = ok(await S.firma.post('/api/rma/' + r.id, { replacementSerial: '30000099' }), 'replace');
  assert.equal(u.status, 'replaced');
  const nd = ok(await S.firma.get('/api/devices/30000099'), 'new');
  assert.equal(nd.productName, 'Armut');
  assert.equal(nd.extraSlots, 1);
  const od = ok(await S.firma.get('/api/devices/' + SER), 'old');
  assert.equal(od.state, 'disabled');
  assert.equal(od.productId, null);
  const list = ok(await S.firma.get('/api/rma'), 'rma list');
  assert.equal(list.length, 1);
});

test('koli barkodu ile toplu kayit', async () => {
  await S.db.query(`INSERT INTO device_inventory (serial, model_id, box_code, warranty_months) VALUES ('31000001', $1, 'KOLI-7', 36), ('31000002', $1, 'KOLI-7', 36)`, [S.model.id]);
  const p = ok(await S.firma.get('/api/inventory/box/KOLI-7'), 'box');
  assert.equal(p.total, 2);
  const r = ok(await S.firma.post('/api/inventory/box/KOLI-7/register', { gatewayId: G2 }), 'register');
  assert.equal(r.added, 2);
  const d = ok(await S.firma.get('/api/devices/31000001'), 'dev');
  assert.equal(d.modelId, S.model.id);
  const months = (new Date(d.warrantyEnd) - new Date(d.warrantyStart)) / (30.4 * 86400000);
  assert.ok(months > 35 && months < 37, String(months));
  assert.equal((await S.firma.post('/api/inventory/box/KOLI-7/register', {})).status, 404);
});

test('gateway ag ayari, kanal plani, istatistik, log, teshis', async () => {
  assert.equal((await S.firma.post(`/api/gateways/${G2}/config`, { net: { mode: 'static', ip: '10.0.0.300' } })).status, 400);
  const c = ok(await S.firma.post(`/api/gateways/${G2}/config`, { channel: 76, net: { mode: 'static', ip: '10.0.0.20', mask: '255.255.255.0', gateway: '10.0.0.1', dns: '8.8.8.8' }, capacity: 500 }), 'config');
  assert.equal(c.applied, true);
  const m = await S.g2.waitFor((x) => x.type === 'config');
  assert.equal(m.channel, 76);
  assert.equal(m.net.ip, '10.0.0.20');
  const plan = ok(await S.firma.post('/api/gateways-channel-plan', { branchId: S.branchId }), 'plan');
  assert.equal(plan.plan.length, 2);
  assert.notEqual(plan.plan[0].channel, plan.plan[1].channel);
  const st = ok(await S.firma.get(`/api/gateways/${G2}/stats`), 'stats');
  assert.equal(st.capacity, 500);
  assert.ok(st.deviceCount >= 1);
  ok(await S.firma.post(`/api/gateways/${G2}/logs/fetch`, {}), 'logs fetch');
  const logs = ok(await S.firma.get(`/api/gateways/${G2}/logs`), 'logs');
  assert.ok(logs.find((l) => l.line === 'satir 2'));
  const diag = ok(await S.firma.post(`/api/gateways/${G2}/diag`, {}), 'diag');
  assert.ok(diag.checks.find((x) => x.name === 'Gateway teşhis yanıtı' && x.ok));
  // Telemetri: CPU / bellek / sicaklik
  S.g2.send({ type: 'telemetry', uptime: 50, rssi: -60, ssid: 'x', heap: 100000, nrf: true, cpu: 35, mem: 60, temp: 41.5 });
  const g = await until(async () => { const x = ok(await S.firma.get('/api/gateways/' + G2), 'gw'); return x.cpuPct === 35 ? x : null; });
  assert.equal(g.temperature, 41.5);
});

test('gateway degisim sihirbazi', async () => {
  S.g3 = await fakeGateway(h.base, G3);
  ok(await h.admin.post(`/api/gateways/${G3}/assign`, { dealerId: S.dealerId, tenantId: S.tenantId, branchId: S.branchId }), 'assign g3');
  const r = ok(await S.firma.post(`/api/gateways/${G1}/replace`, { newGatewayId: G3 }), 'replace');
  assert.ok(r.moved >= 1);
  const old = ok(await S.firma.get('/api/gateways/' + G1), 'old');
  assert.equal(old.state, 'disabled');
  assert.equal(old.replacedBy, G3);
  const d2 = ok(await S.firma.get('/api/devices/30000002'), 'dev2');
  assert.equal(d2.gatewayId, G3);
  await S.g3.waitFor((x) => x.type === 'config');
});

test('firmware: imzali surum, asamali dagitim, indirme ve basari', async () => {
  const bin = Buffer.alloc(4096, 7);
  bin[0] = 0xe9;
  assert.equal((await h.admin.post('/api/firmware', { target: 'gateway', version: '2.6.0', file: Buffer.alloc(4096, 1).toString('base64') })).status, 400);
  const rel = ok(await h.admin.post('/api/firmware', { target: 'gateway', version: '2.6.0', notes: 'test', file: bin.toString('base64') }), 'upload');
  assert.equal(rel.sha256, crypto.createHash('sha256').update(bin).digest('hex'));
  const pub = ok(await h.admin.get('/api/firmware/public-key'), 'pub');
  assert.ok(crypto.createVerify('SHA256').update(bin).verify(pub, Buffer.from(rel.signature, 'base64')), 'imza dogrulanir');
  assert.equal((await S.firma.get('/api/firmware')).status, 403);
  assert.equal((await h.admin.post('/api/firmware/rollouts', { releaseId: rel.id })).status, 400, 'taslak dagitilamaz');
  ok(await h.admin.post(`/api/firmware/${rel.id}/status`, { status: 'published' }), 'publish');
  const prev = ok(await h.admin.post('/api/firmware/preview', { releaseId: rel.id, scope: { tenantId: S.tenantId } }), 'preview');
  assert.equal(prev.total, 2);
  let otaMsg = null;
  S.g2.onOta = (m) => { otaMsg = m; };
  S.g3.onOta = (m) => { otaMsg = otaMsg || m; };
  const ro = ok(await h.admin.post('/api/firmware/rollouts', { releaseId: rel.id, scope: { tenantId: S.tenantId }, stagePct: 50 }), 'rollout');
  await until(() => otaMsg);
  const det = ok(await h.admin.get('/api/firmware/rollouts/' + ro.id), 'det');
  assert.equal(det.targets.filter((t) => t.status === 'sent').length, 1, 'asama %50: 1 hedef');
  // Indirme
  const u = new URL(otaMsg.url);
  const dl = await fetch(h.base + u.pathname);
  assert.equal(dl.status, 200);
  const buf = Buffer.from(await dl.arrayBuffer());
  assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), otaMsg.sha256);
  assert.equal((await fetch(h.base + u.pathname.replace(/\.[0-9a-f]{32}$/, '.' + '0'.repeat(32)))).status, 403);
  // Gateway yeni surumle yeniden baglanir -> basarili
  const which = otaMsg.reqId.split(':')[1];
  const g = which === G2 ? S.g2 : S.g3;
  g.send({ type: 'ota_status', reqId: otaMsg.reqId, status: 'success', progress: 100 });
  await g.close();
  const ng = await fakeGateway(h.base, which, { fw: '2.6.0' });
  if (which === G2) S.g2 = ng; else S.g3 = ng;
  await until(async () => {
    const x = ok(await h.admin.get('/api/firmware/rollouts/' + ro.id), 'det');
    return x.targets.find((t) => t.id === which && t.status === 'success');
  });
  // Ilerlet: %100
  const other = which === G2 ? S.g3 : S.g2;
  let second = null;
  other.onOta = (m) => { second = m; };
  ok(await h.admin.post(`/api/firmware/rollouts/${ro.id}/advance`, { stagePct: 100 }), 'advance');
  await until(() => second);
  other.send({ type: 'ota_status', reqId: second.reqId, status: 'failed', message: 'imza hatali' });
  await until(async () => {
    const x = ok(await h.admin.get('/api/firmware/rollouts/' + ro.id), 'det');
    return x.status === 'completed' && x.targets.find((t) => t.status === 'failed');
  });
});

test('kroki: plan, konumlar', async () => {
  const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  ok(await S.firma.post(`/api/branches/${S.branchId}/floorplan`, { image: png, widthM: 40, heightM: 25 }), 'plan');
  assert.equal((await S.firma.post(`/api/branches/${S.branchId}/positions`, { devices: [{ serial: '30000002', x: 2, y: 0 }] })).status, 400);
  ok(await S.firma.post(`/api/branches/${S.branchId}/positions`, { devices: [{ serial: '30000002', x: 0.25, y: 0.5 }], gateways: [{ id: G3, x: 0.5, y: 0.5 }] }), 'pos');
  const f = ok(await S.firma.get(`/api/branches/${S.branchId}/floorplan`), 'get');
  assert.equal(f.meta.widthM, 40);
  assert.deepEqual(f.devices.find((d) => d.serial === '30000002').pos, { x: 0.25, y: 0.5 });
  assert.deepEqual(f.gateways.find((g) => g.id === G3).pos, { x: 0.5, y: 0.5 });
});
