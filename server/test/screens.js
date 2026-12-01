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
  await ok(firma.post('/api/tenants/' + t.id, { allow_impersonation: true, impersonation_days: 7, settings: { approvalPct: 30 } }));
  // Faz B: kategori, ozel alan, urunler, seviye fiyat, onay bekleyen talep
  const gida = await ok(firma.post('/api/categories', { name: 'Gıda' }));
  const ms = await ok(firma.post('/api/categories', { name: 'Meyve Sebze', parentId: gida.id }));
  await ok(firma.post('/api/product-fields', { key: 'raf_omru', label: 'Raf ömrü (gün)', type: 'number' }));
  await ok(firma.post('/api/price-lists', { code: 'TOPTAN', name: 'Toptan', type: 'wholesale' }));
  const prods = [];
  const sample = [
    ['DOM-001', 'Domates', 'Manav', ms.id, '24,90', '', 'kg', 1, 'kg', 'Antalya', '2026-12-05', 'K-2611001'],
    ['SAL-001', 'Salatalık', 'Manav', ms.id, '19,90', '22,90', 'kg', 1, 'kg', 'Mersin', '2026-12-03', ''],
    ['CAY-001', 'Çaykur Rize Turist Çay 1 kg', 'Kahvaltılık', gida.id, '189,90', '219,90', 'adet', 1, 'kg', 'Rize', null, ''],
    ['SUT-001', 'Süt 1 L', 'Süt Ürünleri', gida.id, '34,50', '', 'adet', 1, 'lt', 'Türkiye', '2026-12-10', ''],
    ['YAG-001', 'Ayçiçek Yağı 5 L', 'Kuru Gıda', gida.id, '389,00', '', 'adet', 5, 'lt', 'Türkiye', null, ''],
  ];
  for (const s of sample) {
    prods.push(await ok(firma.post('/api/products', {
      code: s[0], name: s[1], department: s[2], categoryId: s[3], price: s[4], oldPrice: s[5] || undefined, unit: s[6], unitQty: s[7], unitBase: s[8],
      origin: s[9], expiryDate: s[10] || undefined, hksTag: s[11] || undefined, brand: s[0].startsWith('CAY') ? 'Çaykur' : undefined, vatRate: 1, customFields: { raf_omru: 7 },
    })));
  }
  await ok(firma.post(`/api/products/${prods[0].id}/prices`, { scope: 'branch', scopeId: b.id, price: '22,90' }));
  await ok(firma.post(`/api/products/${prods[0].id}/prices`, { scope: 'region', scopeId: r.id, price: '23,90' }));
  await ok(firma.post('/api/products/' + prods[0].id, { price: '21,90' }));
  const pm = h.client();
  await pm.login('fiyat@test.local', 'Fiyat12345');
  await pm.post('/api/products/' + prods[2].id, { price: '289,90' }); // %50 -> onaya duser
  return { dealer: d, tenant: t, branch: b, products: prods };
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
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await shoot('firma@test.local', 'Firma12345', [
    ['b01-products', '/products'],
    ['b02-product-general', '/products?id=' + ids.products[0].id, async () => { await wait(800); }],
    ['b03-product-price', '/products?id=' + ids.products[0].id, async (p) => { await wait(800); await p.click('a[href="#ptPrice"]'); await wait(900); }],
    ['b04-product-legal', '/products?id=' + ids.products[0].id, async (p) => { await wait(800); await p.click('a[href="#ptLegal"]'); await wait(300); }],
    ['b05-product-custom', '/products?id=' + ids.products[0].id, async (p) => { await wait(800); await p.click('a[href="#ptCustom"]'); await wait(300); }],
    ['b06-bulk-price', '/products', async (p) => {
      await wait(600); await p.click('#selAll'); await wait(200); await p.click('[data-bulk="price"]'); await wait(700);
      await p.evaluate(() => { const b = Array.from(document.querySelectorAll('.modal.show [data-k]')); b.find((x) => x.dataset.k === 'value').value = '5'; b.find((x) => x.dataset.k === 'rounding').value = '90'; });
      await p.evaluate(() => document.querySelector('.modal.show [data-prev]').click()); await wait(800);
    }],
    ['b07-approvals', '/products', async (p) => { await wait(800); await p.click('#approvalsBtn'); await wait(800); }],
    ['b08-import-step1', '/products', async (p) => { await wait(500); await p.evaluate(() => document.getElementById('importBtn').click()); await wait(700); }],
    ['b08b-import-mapping', '/products', async (p) => {
      const XLSX = require('xlsx');
      const ws = XLSX.utils.aoa_to_sheet([['StokKodu', 'StokAdi', 'SatisFiyati1', 'Mensei', 'SKT', 'SubeKodu'], ['DOM-001', 'Domates', '25,90', 'Antalya', '06.12.2026', ''], ['SAL-001', 'Salatalık', '0', '', '', ''], ['YENI-9', 'Biber', '39,90', 'Mersin', '', 'ALS']]);
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'x');
      const file = path.join(OUT, 'import-test.xlsx');
      XLSX.writeFile(wb, file);
      await wait(500); await p.evaluate(() => document.getElementById('importBtn').click()); await wait(700);
      const input = await p.$('#iFile'); await input.uploadFile(file); await wait(800);
      await p.click('#iGo'); await wait(600);
    }],
    ['b08c-import-result', '/products', async (p) => {
      const file = path.join(OUT, 'import-test.xlsx');
      await wait(500); await p.evaluate(() => document.getElementById('importBtn').click()); await wait(700);
      const input = await p.$('#iFile'); await input.uploadFile(file); await wait(800);
      await p.click('#iGo'); await wait(500); await p.click('#iGo'); await wait(1500);
    }],
    ['b09-filter-expiring', '/products?filter=expiring', async () => { await wait(600); }],
    ['b10-categories', '/products', async (p) => { await wait(500); await p.evaluate(() => document.querySelector('[data-open=categories]').click()); await wait(700); }],
  ], { allow4xx: false });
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
