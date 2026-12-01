// Canlidaki veritabanini taklit eder: 001-010 migration'lari + eski yapida
// veri (bayi, sube, roller, gateway, cihaz, urun, tasarim, is, log). Sunucu
// acilinca yeni migration'lar uygulanir; veri kaybi olmamali, herkes eskisi
// gibi kendi kapsamini gormeli.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startServer, applyMigrations } = require('./harness');
const crypto = require('crypto');
// src/auth.js ile ayni (o modul veritabani baglantisi ister).
const auth = {
  hashPassword(p) {
    const salt = crypto.randomBytes(16).toString('hex');
    return { salt, hash: crypto.scryptSync(p, salt, 64).toString('hex') };
  },
};

let h;
const OLD = fs.readdirSync(path.join(__dirname, '..', 'src', 'db', 'migrations')).filter((f) => f.endsWith('.sql') && f < '011').sort();

async function seed(url) {
  const c = await applyMigrations(url, OLD);
  const pw = (p) => auth.hashPassword(p);
  const a = pw('Admin12345');
  await c.query(`INSERT INTO users (email, password_salt, password_hash, role) VALUES ('admin@test.local', $1, $2, 'super_admin')`, [a.salt, a.hash]);
  const d = (await c.query(`INSERT INTO dealers (name, max_devices) VALUES ('Eski Bayi', 100) RETURNING id`)).rows[0].id;
  const b = (await c.query(`INSERT INTO branches (dealer_id, name, code) VALUES ($1, 'Merkez', 'M1') RETURNING id`, [d])).rows[0].id;
  const da = pw('Dealer12345');
  await c.query(`INSERT INTO users (email, password_salt, password_hash, role, dealer_id) VALUES ('eskibayi@test.local', $1, $2, 'dealer_admin', $3)`, [da.salt, da.hash, d]);
  const ba = pw('Branch12345');
  await c.query(`INSERT INTO users (email, password_salt, password_hash, role, dealer_id, branch_id) VALUES ('eskisube@test.local', $1, $2, 'branch_admin', $3, $4)`, [ba.salt, ba.hash, d, b]);
  const op = pw('Oper12345');
  await c.query(`INSERT INTO users (email, password_salt, password_hash, role, dealer_id) VALUES ('eskiop@test.local', $1, $2, 'operator', $3)`, [op.salt, op.hash, d]);
  await c.query(`INSERT INTO gateways (id, name, state, dealer_id, branch_id) VALUES ('AABBCCDDEEFF', 'GW1', 'active', $1, $2)`, [d, b]);
  await c.query(`INSERT INTO gateways (id, name, state) VALUES ('112233445566', 'Bekleyen', 'pending')`);
  const m = (await c.query(`SELECT id FROM screen_models WHERE code = 'EPD29-BWR'`)).rows[0].id;
  await c.query(`INSERT INTO devices (id, dealer_id, branch_id, gateway_id, model_id) VALUES ('80150001', $1, $2, 'AABBCCDDEEFF', $3)`, [d, b, m]);
  const p = (await c.query(`INSERT INTO products (dealer_id, code, name, price) VALUES ($1, 'A1', 'Elma', 12.5) RETURNING id`, [d])).rows[0].id;
  await c.query(`UPDATE devices SET product_id = $1 WHERE id = '80150001'`, [p]);
  const ds = (await c.query(`INSERT INTO designs (dealer_id, name, screen_model_id, doc) VALUES ($1, 'Bayi Tasarimi', $2, '{"version":1,"width":296,"height":128,"colors":"bwr","elements":[]}') RETURNING id`, [d, m])).rows[0].id;
  await c.query(`INSERT INTO screen_model_templates (dealer_id, model_id, design_id) VALUES ($1, $2, $3)`, [d, m, ds]);
  await c.query(`INSERT INTO update_jobs (dealer_id, branch_id, serial, gateway_id, fields, status) VALUES ($1, $2, '80150001', 'AABBCCDDEEFF', '{}', 'success')`, [d, b]);
  await c.query(`INSERT INTO audit_log (dealer_id, branch_id, action, username) VALUES ($1, $2, 'label.send', 'eski')`, [d, b]);
  await c.end();
}

test.before(async () => { h = await startServer({}, { seed }); });
test.after(async () => { await h.stop(); });

test('eski veri yeni hiyerarsiye tasindi', async () => {
  const t = (await h.admin.get('/api/tenants')).data;
  assert.equal(t.length, 1);
  assert.equal(t[0].name, 'Eski Bayi');
  assert.equal(t[0].device_count, 1);
  assert.equal(t[0].product_count, 1);
  assert.equal(t[0].branch_count, 1);
});

test('eski kullanicilar kendi kapsamini goruyor', async () => {
  const bayi = h.client();
  assert.equal(await bayi.login('eskibayi@test.local', 'Dealer12345'), 302);
  const me = (await bayi.get('/api/me')).data;
  assert.equal(me.role, 'dealer_admin');
  assert.equal(me.tenantId, null);
  assert.equal((await bayi.get('/api/devices')).data.total, 1);

  const sube = h.client();
  await sube.login('eskisube@test.local', 'Branch12345');
  const ms = (await sube.get('/api/me')).data;
  assert.ok(ms.tenantId, 'sube kullanicisi firmaya baglandi');
  assert.equal((await sube.get('/api/devices')).data.total, 1);
  assert.equal((await sube.get('/api/products')).data.products.length, 1);

  const op = h.client();
  await op.login('eskiop@test.local', 'Oper12345');
  const mo = (await op.get('/api/me')).data;
  assert.ok(mo.tenantId);
  assert.equal(mo.can['price.edit'], false);
  assert.equal((await op.get('/api/gateways')).data.length, 1);
});

test('bekleyen gateway merkezde, sablon varsayilani korunuyor', async () => {
  const gws = (await h.admin.get('/api/gateways')).data;
  assert.equal(gws.length, 2);
  const smt = (await h.admin.get('/api/screen-model-templates?tenantId=' + (await h.admin.get('/api/tenants')).data[0].id)).data;
  const m = smt.models.find((x) => x.code === 'EPD29-BWR');
  assert.ok(m.tenantDesignId || m.dealerDesignId);
});
