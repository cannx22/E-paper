// Ekran gorunturu ve tarayici hatasi kontrolu (headless Edge).
// Kullanim: node test/screens.js <cikti-klasoru> [sayfa-grubu]
// Her sayfada JS hatasi (pageerror), konsol hatasi ve 4xx/5xx API cevabi toplanir.
const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');
const { startServer } = require('./harness');

const OUT = process.argv[2] || path.join(require('os').tmpdir(), 'epaper-shots');
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
fs.mkdirSync(OUT, { recursive: true });

async function seed(h) {
  const a = h.admin;
  const ok = async (p) => { const r = await p; if (r.status >= 300) throw new Error(JSON.stringify(r.data)); return r.data; };
  const d = await ok(a.post('/api/dealers', { name: 'Ege Etiket', code: 'EGE', admin: { email: 'bayi@test.local', password: 'Bayi12345', fullName: 'Bayi Yönetici' } }));
  const bayi = h.client();
  await bayi.login('bayi@test.local', 'Bayi12345');
  const t = await ok(bayi.post('/api/tenants', {
    name: 'ABC Market', code: 'ABC', sector: 'market', city: 'İzmir', contact_name: 'Ayşe Yılmaz', phone: '0232 000 00 00', firstBranch: 'Merkez',
    admin: { email: 'firma@test.local', password: 'Firma12345', fullName: 'Firma Yönetici' },
  }));
  await ok(bayi.post('/api/tenants', { name: 'Şifa Eczanesi', sector: 'eczane', city: 'Manisa' }));
  const firma = h.client();
  await firma.login('firma@test.local', 'Firma12345');
  const r = await ok(firma.post('/api/regions', { name: 'Ege Bölgesi' }));
  const b = await ok(firma.post('/api/branches', { name: 'Alsancak', code: 'ALS', region_id: r.id, manager_name: 'Mehmet Kaya', city: 'İzmir', lat: '38.437', lng: '27.142', opening_hours: '08:00-22:00', settings: { updateWindow: { start: '06:00', end: '08:00' }, refreshMinutes: 30 } }));
  const manav = await ok(firma.post('/api/zones', { branchId: b.id, type: 'reyon', name: 'Manav' }));
  const kor = await ok(firma.post('/api/zones', { branchId: b.id, parentId: manav.id, type: 'koridor', name: 'Koridor 1' }));
  await ok(firma.post('/api/zones', { branchId: b.id, parentId: kor.id, type: 'raf', prefix: 'Raf', from: 1, to: 4 }));
  await ok(firma.post('/api/zones', { branchId: b.id, type: 'reyon', name: 'Şarküteri' }));
  await ok(firma.post('/api/users', { email: 'fiyat@test.local', password: 'Fiyat12345', role: 'price_manager', fullName: 'Fiyat Sorumlusu' }));
  await ok(firma.post('/api/users', { email: 'reyon@test.local', password: 'Reyon12345', role: 'operator', branchId: b.id, fullName: 'Reyon Personeli' }));
  await ok(firma.post('/api/users', { email: 'davet@test.local', role: 'auditor', invite: true, fullName: 'Denetçi' }));
  await ok(firma.post('/api/roles', { name: 'Kıdemli Reyon', basedOn: 'operator', permissions: ['product.view', 'product.edit', 'device.view', 'device.assign'] }));
  await ok(firma.post('/api/api-keys', { name: 'Logo Tiger', permissions: ['product.view', 'product.edit', 'price.edit'] }));
  await ok(firma.post('/api/tenants/' + t.id, { allow_impersonation: true, impersonation_days: 7 }));
  return { dealer: d, tenant: t, branch: b };
}

(async () => {
  const h = await startServer();
  const ids = await seed(h);
  const browser = await puppeteer.launch({ executablePath: EDGE, headless: 'new', args: ['--no-sandbox'] });
  const problems = [];
  async function shoot(user, pass, pages, opts = {}) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: opts.width || 1400, height: opts.height || 900 });
    page.on('pageerror', (e) => problems.push(`[${user}] ${page.url()} JS: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`[${user}] ${page.url()} console: ${m.text()}`); });
    page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 400 && !opts.allow4xx) problems.push(`[${user}] ${r.status()} ${r.url()}`); });
    if (user) {
      await page.goto(h.base + '/login', { waitUntil: 'networkidle0' });
      await page.type('#email', user);
      await page.type('#password', pass);
      await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('button[type=submit]')]);
    }
    for (const [name, url, action] of pages) {
      await page.goto(h.base + url, { waitUntil: 'networkidle0' });
      if (action) await action(page);
      await new Promise((r) => setTimeout(r, 400));
      await page.screenshot({ path: path.join(OUT, name + '.png'), fullPage: !!opts.full });
    }
    await ctx.close();
  }
  const tab = (sel) => async (p) => { await p.click(`a[href="${sel}"]`); };
  await shoot(null, null, [['a01-login', '/login'], ['a02-forgot', '/forgot']]);
  await shoot('admin@test.local', 'Admin12345', [['a10-admin-dashboard', '/dashboard'], ['a11-admin-tenants', '/tenants'], ['a12-admin-roles', '/roles'], ['a13-admin-users', '/users'], ['a14-admin-settings', '/settings']]);
  await shoot('bayi@test.local', 'Bayi12345', [
    ['a20-bayi-tenants', '/tenants'], ['a21-bayi-tenant', '/tenants/' + ids.tenant.id], ['a22-bayi-dealer', '/dealers/' + ids.dealer.id, tab('#tab-branches')],
    ['a23-bayi-newtenant', '/tenants', async (p) => { await p.click('#newBtn'); await new Promise((r) => setTimeout(r, 600)); }],
  ]);
  await shoot('firma@test.local', 'Firma12345', [
    ['a30-firma-dashboard', '/dashboard'], ['a31-firma-tenant', '/tenants/' + ids.tenant.id], ['a32-firma-security', '/tenants/' + ids.tenant.id, tab('#tSecurity')],
    ['a33-firma-branches', '/branches'], ['a34-firma-branch', '/branches/' + ids.branch.id], ['a35-firma-users', '/users'],
    ['a36-firma-newuser', '/users', async (p) => { await p.click('#newBtn'); await new Promise((r) => setTimeout(r, 800)); await p.click('[name=multi]'); await new Promise((r) => setTimeout(r, 300)); }],
    ['a37-firma-roles', '/roles'], ['a38-firma-apikeys', '/api-keys'], ['a39-firma-profile', '/profile'],
    ['a40-firma-newbranch', '/branches', async (p) => { await p.click('#newBtn'); await new Promise((r) => setTimeout(r, 800)); }],
    ['a41-firma-products', '/products'], ['a42-firma-devices', '/devices'], ['a43-firma-gateways', '/gateways'], ['a44-firma-designs', '/designs'],
  ]);
  await shoot('reyon@test.local', 'Reyon12345', [['a50-reyon-dashboard', '/dashboard'], ['a51-reyon-products', '/products']]);
  // Musteri olarak giris
  await shoot('bayi@test.local', 'Bayi12345', [['a60-impersonate', '/tenants/' + ids.tenant.id, async (p) => {
    await p.evaluate(() => fetch('/api/impersonation/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tenantId: Number(location.pathname.split('/')[2]) }) }));
    await p.goto(p.url().replace(/\/tenants.*/, '/dashboard'), { waitUntil: 'networkidle0' });
  }]]);
  // Mobil gorunum
  await shoot('firma@test.local', 'Firma12345', [['a70-mobile-branch', '/branches/' + ids.branch.id]], { width: 390, height: 844 });
  await browser.close();
  await h.stop();
  fs.writeFileSync(path.join(OUT, 'problems.txt'), problems.join('\n'));
  console.log('PROBLEMS:', problems.length);
  for (const p of problems) console.log(p);
})().catch((e) => { console.error(e); process.exit(1); });
