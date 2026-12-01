// Faz A: hiyerarsi, roller/izin matrisi, sube bazli rol, ozel rol, 2FA,
// sifre sifirlama, davet, API anahtari, musteri olarak giris, denetim kaydi.
// Calistirma: cd server && node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { startServer } = require('./harness');
const totp = require('../src/totp');

let h;
let pg;
const S = {};

async function sql(q, p) { return (await pg.query(q, p)).rows; }

test.before(async () => {
  h = await startServer();
  pg = new Client({ connectionString: `postgres://postgres:postgres@127.0.0.1:${h.PG_PORT}/etiket` });
  await pg.connect();
});
test.after(async () => { await pg.end(); await h.stop(); });

const ok = (r, msg) => { assert.ok(r.status >= 200 && r.status < 300, `${msg}: ${r.status} ${typeof r.data === 'string' ? r.data : JSON.stringify(r.data)}`); return r.data; };

test('sistem rolleri ve izin katalogu', async () => {
  const cat = ok(await h.admin.get('/api/roles'), 'roles');
  const codes = cat.roles.map((r) => r.code);
  for (const c of ['super_admin', 'support', 'dealer_admin', 'dealer_technician', 'tenant_admin', 'price_manager', 'branch_admin', 'operator', 'auditor', 'api_user']) {
    assert.ok(codes.includes(c), c);
  }
  assert.ok(cat.permissions.length > 50);
  const me = ok(await h.admin.get('/api/me'), 'me');
  assert.equal(me.can['settings.manage'], true);
});

test('bayi > firma > bolge > sube > reyon/raf', async () => {
  const d = ok(await h.admin.post('/api/dealers', { name: 'Ege Bayi', admin: { email: 'bayi@test.local', password: 'Bayi12345', fullName: 'Bayi Y' } }), 'dealer');
  S.dealerId = d.id;
  const d2 = ok(await h.admin.post('/api/dealers', { name: 'Marmara Bayi' }), 'dealer2');
  S.dealer2 = d2.id;
  S.bayi = h.client();
  assert.equal(await S.bayi.login('bayi@test.local', 'Bayi12345'), 302);
  const t = ok(await S.bayi.post('/api/tenants', {
    name: 'ABC Market', sector: 'market', currency: 'TRY', vat_rates: '1, 10, 20', firstBranch: 'Merkez Şube',
    admin: { email: 'firma@test.local', password: 'Firma12345', fullName: 'Firma Y' },
  }), 'tenant');
  S.tenantId = t.id;
  const t2 = ok(await S.bayi.post('/api/tenants', { name: 'XYZ Eczane', sector: 'eczane' }), 'tenant2');
  S.tenant2 = t2.id;
  // Bayi kullanicisi baska bayinin firmasini acamaz.
  const bad = await S.bayi.post('/api/tenants', { name: 'Yabanci', dealerId: S.dealer2 });
  assert.equal(bad.status, 200); // dealerId yok sayilir, kendi bayisine acilir
  const tl = ok(await S.bayi.get('/api/tenants'), 'tenants');
  assert.ok(tl.every((x) => x.dealer_id === S.dealerId));

  S.firma = h.client();
  assert.equal(await S.firma.login('firma@test.local', 'Firma12345'), 302);
  const region = ok(await S.firma.post('/api/regions', { name: 'Ege Bölgesi' }), 'region');
  const br = ok(await S.firma.get('/api/branches'), 'branches');
  assert.equal(br.length, 1);
  S.branchA = br[0].id;
  const b2 = ok(await S.firma.post('/api/branches', {
    name: 'Alsancak', code: 'ALS', region_id: region.id, lat: '38.43', lng: '27.14', opening_hours: '08:00-22:00',
    manager_name: 'Ali', erp_code: 'D02', price_list_code: 'PL1',
    settings: { updateWindow: { start: '06:00', end: '08:00' }, refreshMinutes: 30, quietHours: { start: '23:00', end: '06:00' }, led: { color: 'red', pattern: 'blink', seconds: 5 } },
  }), 'branch2');
  S.branchB = b2.id;
  assert.equal(b2.settings.updateWindow.start, '06:00');
  // Firma kullanicisi baska firmanin subesini goremez.
  const other = ok(await S.bayi.post('/api/branches', { tenantId: S.tenant2, name: 'Eczane 1' }), 'branch other');
  assert.equal((await S.firma.get('/api/branches/' + other.id)).status, 404);
  // Reyon > koridor > raf (toplu)
  const reyon = ok(await S.firma.post('/api/zones', { branchId: S.branchB, type: 'reyon', name: 'Manav' }), 'zone');
  const raflar = ok(await S.firma.post('/api/zones', { branchId: S.branchB, parentId: reyon.id, type: 'raf', prefix: 'Raf', from: 1, to: 5 }), 'zones bulk');
  assert.equal(raflar.length, 5);
  const tree = ok(await S.firma.get(`/api/branches/${S.branchB}/zones`), 'tree');
  assert.ok(tree.find((z) => z.path === 'Manav › Raf 3'));
  S.zoneRaf = raflar[0].id;
  // Gecersiz saat
  assert.equal((await S.firma.post('/api/branches/' + S.branchB, { settings: { updateWindow: { start: '25:00' } } })).status, 400);
});

test('roller: fiyat yetkisi, sube kapsami, ozel rol', async () => {
  // Firma yoneticisi fiyat yoneticisi ve reyon personeli acar.
  ok(await S.firma.post('/api/users', { email: 'fiyat@test.local', password: 'Fiyat12345', role: 'price_manager' }), 'pm');
  ok(await S.firma.post('/api/users', { email: 'reyon@test.local', password: 'Reyon12345', role: 'operator', branchId: S.branchA }), 'op');
  // Coklu sube rolu: A'da sube muduru, B'de denetci
  const mu = ok(await S.firma.post('/api/users', {
    email: 'coklu@test.local', password: 'Coklu12345', role: 'branch_admin',
    branchRoles: [{ branchId: S.branchA, role: 'branch_admin' }, { branchId: S.branchB, role: 'auditor' }],
  }), 'multi');
  // Firma yoneticisi bayi rolu veremez
  assert.equal((await S.firma.post('/api/users', { email: 'x@test.local', password: 'Xxxxx12345', role: 'dealer_admin' })).status, 403);

  const p = ok(await S.firma.post('/api/products', { name: 'Domates', code: 'DOM1', price: '19,90', unit: 'kg' }), 'product');
  S.productId = p.id;
  const reyon = h.client();
  await reyon.login('reyon@test.local', 'Reyon12345');
  assert.equal((await reyon.post('/api/products/' + p.id, { price: '9,90' })).status, 403, 'reyon personeli fiyat degistiremez');
  assert.equal((await reyon.post('/api/products', { name: 'X' })).status, 403);
  const fiyat = h.client();
  await fiyat.login('fiyat@test.local', 'Fiyat12345');
  ok(await fiyat.post('/api/products/' + p.id, { price: '17,50' }), 'fiyat yoneticisi fiyat degistirir');
  // Reyon personeli sadece kendi subesini gorur
  const rb = ok(await reyon.get('/api/branches'), 'op branches');
  assert.deepEqual(rb.map((b) => b.id), [S.branchA]);
  // Coklu sube kullanicisi iki subeyi gorur; B'de denetci oldugu icin B'yi duzenleyemez
  const multi = h.client();
  await multi.login('coklu@test.local', 'Coklu12345');
  const mb = ok(await multi.get('/api/branches'), 'multi branches');
  assert.equal(mb.length, 2);
  ok(await multi.post('/api/branches/' + S.branchA, { manager_name: 'Veli' }), 'A duzenle');
  assert.equal((await multi.post('/api/branches/' + S.branchB, { manager_name: 'Veli' })).status, 403);
  const meM = ok(await multi.get('/api/me'), 'me multi');
  assert.equal(meM.branchRoles.length, 2);
  S.multiId = mu.id;

  // Ozel rol: reyon personelini kopyala, urun duzenleme ekle
  const role = ok(await S.firma.post('/api/roles', { name: 'Kıdemli Reyon', basedOn: 'operator', permissions: ['product.view', 'product.edit', 'device.view', 'device.assign'] }), 'custom role');
  assert.match(role.code, /^c_\d+$/);
  // Sahip olmadigi izni veremez
  assert.equal((await S.firma.post('/api/roles', { name: 'Kotu', permissions: ['settings.manage'] })).status, 403);
  ok(await S.firma.post('/api/users', { email: 'kidemli@test.local', password: 'Kidem12345', role: role.code, branchId: S.branchA }), 'custom user');
  const kd = h.client();
  await kd.login('kidemli@test.local', 'Kidem12345');
  ok(await kd.post('/api/products/' + p.id, { name: 'Domates (Salkım)' }), 'ozel rol urun adi');
  assert.equal((await kd.post('/api/products/' + p.id, { price: '1' })).status, 403, 'ozel rol fiyat degistiremez');
  // Kullanimdaki rol silinemez
  assert.equal((await S.firma.del('/api/roles/' + role.code)).status, 400);
  // Firma kullanicisi baska firmanin kullanicilarini goremez
  const us = ok(await S.firma.get('/api/users'), 'users');
  assert.ok(us.every((u) => u.tenant_id === S.tenantId));
});

test('2FA (TOTP) ile giris ve kurtarma kodu', async () => {
  const setup = ok(await S.firma.post('/api/me/2fa/setup'), 'setup');
  assert.ok(setup.qr.startsWith('data:image/png'));
  assert.equal((await S.firma.post('/api/me/2fa/enable', { code: '000000' })).status, 400);
  const en = ok(await S.firma.post('/api/me/2fa/enable', { code: totp.generate(setup.secret) }), 'enable');
  assert.equal(en.recoveryCodes.length, 8);
  const c = h.client();
  const st = await c.login('firma@test.local', 'Firma12345');
  assert.equal(st, 302);
  assert.equal((await c.get('/api/me')).status, 401, '2FA beklerken API kapali');
  const bad = await c.req('POST', '/login/2fa', undefined, {});
  assert.equal(bad.status, 302);
  const r = await fetch(h.base + '/login/2fa', {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: c.cookie },
    body: new URLSearchParams({ code: totp.generate(setup.secret), next: '/' }).toString(),
  });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/');
  assert.equal((await c.get('/api/me')).status, 200);
  // Kurtarma kodu ile giris
  const c2 = h.client();
  await c2.login('firma@test.local', 'Firma12345');
  const r2 = await fetch(h.base + '/login/2fa', {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: c2.cookie },
    body: new URLSearchParams({ code: en.recoveryCodes[0], next: '/' }).toString(),
  });
  assert.equal(r2.headers.get('location'), '/');
  S.totpSecret = setup.secret;
});

test('firma 2FA zorunlulugu: yonetici kurmadan devam edemez', async () => {
  ok(await S.firma.post('/api/tenants/' + S.tenantId, { require_2fa: true }), 'require 2fa');
  const pm = h.client();
  await pm.login('fiyat@test.local', 'Fiyat12345');
  const r = await pm.get('/api/products');
  assert.equal(r.status, 403);
  assert.match(r.data, /iki adimli/);
  ok(await pm.post('/api/me/2fa/setup'), 'pm setup erisilebilir');
  ok(await S.firma.post('/api/tenants/' + S.tenantId, { require_2fa: false }), 'off');
});

test('sifremi unuttum ve davet', async () => {
  const r = await fetch(h.base + '/api/auth/forgot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'reyon@test.local' }) });
  assert.equal(r.status, 200);
  await new Promise((x) => setTimeout(x, 400));
  const msg = (await sql(`SELECT body FROM outbox_messages WHERE recipient = 'reyon@test.local' ORDER BY id DESC LIMIT 1`))[0];
  const token = /token=([0-9a-f]{48})/.exec(msg.body)[1];
  const rr = await fetch(h.base + '/api/auth/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, password: 'Yeni12345' }) });
  assert.equal(rr.status, 200);
  const c = h.client();
  await c.login('reyon@test.local', 'Yeni12345');
  assert.equal((await c.get('/api/me')).status, 200);
  // Ayni baglanti ikinci kez kullanilamaz
  const again = await fetch(h.base + '/api/auth/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, password: 'Yeni12345x' }) });
  assert.equal(again.status, 400);

  const inv = ok(await S.firma.post('/api/users', { email: 'davet@test.local', role: 'auditor', invite: true }), 'invite');
  assert.match(inv.inviteLink, /\/invite\?token=/);
  const it = /token=([0-9a-f]{48})/.exec(inv.inviteLink)[1];
  const acc = await fetch(h.base + '/api/auth/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: it, password: 'Davet12345', purpose: 'invite' }) });
  assert.equal(acc.status, 200);
  const c2 = h.client();
  await c2.login('davet@test.local', 'Davet12345');
  const me = ok(await c2.get('/api/me'), 'davetli me');
  assert.equal(me.role, 'auditor');
  assert.equal(me.can['product.edit'], false);
});

test('API anahtari: yetki, sube kisiti, rate limit, rotasyon', async () => {
  const k = ok(await S.firma.post('/api/api-keys', { name: 'ERP', permissions: ['product.view', 'product.edit', 'price.edit'], rateLimit: 10 }), 'key');
  assert.match(k.key, /^esl_[0-9a-f]{8}_[0-9a-f]{40}$/);
  const H = { Authorization: 'Bearer ' + k.key };
  const r = await fetch(h.base + '/api/products', { headers: H });
  assert.equal(r.status, 200);
  const list = await r.json();
  assert.ok(list.products.every((p) => p.tenantId === S.tenantId));
  const r2 = await fetch(h.base + '/api/devices', { headers: H });
  assert.equal(r2.status, 403, 'izni olmayan uc');
  // Panel sayfasi API anahtariyla acilmaz
  const pg2 = await fetch(h.base + '/products', { headers: H, redirect: 'manual' });
  assert.equal(pg2.status, 302);
  let limited = false;
  for (let i = 0; i < 12; i++) {
    const x = await fetch(h.base + '/api/products', { headers: H });
    if (x.status === 429) { limited = true; break; }
  }
  assert.ok(limited, 'rate limit');
  const rot = ok(await S.firma.post(`/api/api-keys/${k.id}/rotate`), 'rotate');
  assert.equal((await fetch(h.base + '/api/products', { headers: H })).status, 401, 'eski anahtar gecersiz');
  assert.notEqual(rot.key, k.key);
  const stored = (await sql('SELECT key_hash FROM api_keys WHERE id = $1', [k.id]))[0];
  assert.ok(!stored.key_hash.includes(rot.key), 'anahtar duz saklanmaz');
});

test('musteri olarak giris: onay, sure, log', async () => {
  const no = await S.bayi.post('/api/impersonation/start', { tenantId: S.tenantId });
  assert.equal(no.status, 403, 'onay yokken');
  // Bayi musteri adina onay veremez
  assert.equal((await S.bayi.post('/api/tenants/' + S.tenantId, { allow_impersonation: true })).status, 403);
  ok(await S.firma.post('/api/tenants/' + S.tenantId, { allow_impersonation: true, impersonation_days: 3 }), 'grant');
  const imp = h.client();
  await imp.login('bayi@test.local', 'Bayi12345');
  ok(await imp.post('/api/impersonation/start', { tenantId: S.tenantId }), 'start');
  const me = ok(await imp.get('/api/me'), 'me imp');
  assert.equal(me.email, 'firma@test.local');
  assert.ok(me.impersonator && me.impersonator.name);
  ok(await imp.post('/api/products/' + S.productId, { subtitle: 'destek' }), 'islem');
  const log = (await sql(`SELECT username, details FROM audit_log WHERE action = 'product.updated' ORDER BY id DESC LIMIT 1`))[0];
  assert.match(log.username, /→ firma@test.local/);
  ok(await imp.post('/api/impersonation/stop'), 'stop');
  const back = ok(await imp.get('/api/me'), 'me back');
  assert.equal(back.email, 'bayi@test.local');
});

test('denetim kaydi degistirilemez, IP ve eski/yeni deger tutar', async () => {
  await assert.rejects(pg.query(`UPDATE audit_log SET message = 'x'`), /degistirilemez/);
  const row = (await sql(`SELECT ip, details FROM audit_log WHERE action = 'branch.updated' ORDER BY id DESC LIMIT 1`))[0];
  assert.ok(row.ip);
  assert.ok(row.details.before && row.details.after);
});

test('IP kisitlamasi', async () => {
  const users = ok(await S.firma.get('/api/users'), 'users');
  const target = users.find((u) => u.email === 'davet@test.local');
  ok(await S.firma.post('/api/users/' + target.id, { allowedIps: '10.99.99.99' }), 'set ips');
  const c = h.client();
  await c.login('davet@test.local', 'Davet12345');
  assert.equal((await c.get('/api/me')).status, 401);
  assert.equal((await S.firma.post('/api/users/' + target.id, { allowedIps: 'abc' })).status, 400);
});

test('eski ekranlar firma katmaniyla calisiyor', async () => {
  for (const u of ['/api/dashboard', '/api/devices', '/api/gateways', '/api/designs', '/api/updates/summary', '/api/audit', '/api/screen-model-templates', '/api/label-sync/pending']) {
    ok(await S.firma.get(u), u);
    ok(await S.bayi.get(u), 'bayi ' + u);
    ok(await h.admin.get(u), 'admin ' + u);
  }
  // Etiket ekle: firma ve sube/raf
  const dv = ok(await S.firma.post('/api/devices', { serial: '80156701', branchId: S.branchB, zoneId: S.zoneRaf }), 'device');
  assert.equal(dv.tenantId, S.tenantId);
  assert.equal(dv.zoneId, S.zoneRaf);
  ok(await S.firma.post('/api/devices/80156701/product', { productId: S.productId }), 'bind');
  // Baska firma bu etiketi goremez
  const t2admin = await S.bayi.post('/api/users', { email: 'ecz@test.local', password: 'Eczane12345', role: 'tenant_admin', tenantId: S.tenant2 });
  ok(t2admin, 'tenant2 admin');
  const ecz = h.client();
  await ecz.login('ecz@test.local', 'Eczane12345');
  assert.equal((await ecz.get('/api/devices/80156701')).status, 404);
  assert.equal((await ecz.get('/api/products/' + S.productId)).status, 404);
});
