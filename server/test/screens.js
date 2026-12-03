// Ekran gorunturu ve tarayici hatasi kontrolu (headless Edge).
// Kullanim: node test/screens.js <cikti-klasoru> [sayfa-grubu]
// Her sayfada JS hatasi (pageerror), konsol hatasi ve 4xx/5xx API cevabi toplanir.
const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');
const { startServer } = require('./harness');
const { fakeGateway } = require('./fakegw');
const ONLY = process.argv[3] || '';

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
  return { dealer: d, tenant: t, branch: b, products: prods, firma, region: r };
}

// Faz C: gateway'ler (sahte, cevrimici), etiketler, telemetri, komut, RMA, firmware, kroki
async function seedC(h, ids) {
  const a = h.admin, firma = ids.firma;
  const ok = async (p) => { const r = await p; if (r.status >= 300) throw new Error(JSON.stringify(r.data)); return r.data; };
  const models = await ok(a.get('/api/screen-models'));
  const m = models.find((x) => x.code === 'EPD29-BWR');
  await ok(a.post('/api/screen-models/' + m.id, { pages: 2, slots: 2, has_led: true, has_buttons: true, battery_type: 'CR2450 x2', battery_mv_full: 3000, battery_mv_empty: 2300 }));
  const gws = [['A1B2C3000001', 'Kasa Arkası'], ['A1B2C3000002', 'Depo Girişi'], ['A1B2C3000003', 'Yedek Gateway']];
  for (const [id, name] of gws) await ok(a.post('/api/gateways', { id, name }));
  const fakes = [];
  for (const [id] of gws.slice(0, 2)) {
    const g = await fakeGateway(h.base, id);
    g.onCmd = (msg) => ({ ok: true, info: { quality: 70 + (Number(msg.serial.slice(-1)) % 3) * 12, batteryMv: 2800, temp: 23, fw: '1.4.2', page: 1 } });
    g.onImage = (msg) => (msg.serial === '40000007' ? { ok: false, message: 'HATA: MAX_RT (etiket cevap vermedi)' } : { ok: true });
    g.onLogRequest = () => ['[0012] WiFi bağlandı (Magaza-5G, -58 dBm)', '[0013] Sunucuya bağlanıldı', '[0450] nRF: 40000001 gönderim tamam (ARC 1)', '[0466] nRF: 40000007 MAX_RT', '[0470] Telemetri gönderildi'];
    fakes.push(g);
  }
  for (const [id] of gws) await ok(a.post(`/api/gateways/${id}/assign`, { dealerId: ids.dealer.id, tenantId: ids.tenant.id, branchId: ids.branch.id }));
  await ok(firma.post('/api/gateways/' + gws[0][0] + '/config', { capacity: 1000, serialNo: 'GW-2026-0001' }));
  const zones = await ok(firma.get('/api/zones?branchId=' + ids.branch.id));
  const raf = (Array.isArray(zones) ? zones : zones.zones || []).filter((z) => z.type === 'raf');
  const serials = [];
  for (let i = 1; i <= 9; i++) {
    const serial = '4000000' + i;
    serials.push(serial);
    await ok(firma.post('/api/devices', { serial, name: 'Raf etiketi ' + i, modelId: m.id, gatewayId: gws[i % 2][0], branchId: ids.branch.id, zoneId: raf[i % raf.length] ? raf[i % raf.length].id : undefined }));
  }
  for (let i = 0; i < 7; i++) await ok(firma.post(`/api/devices/${serials[i]}/product`, { productId: ids.products[i % ids.products.length].id }));
  await ok(firma.post(`/api/devices/${serials[0]}/slots`, { slots: [{ slot: 2, productId: ids.products[1].id }] }));
  const designs = await ok(firma.get('/api/designs?modelId=' + m.id));
  const dl = Array.isArray(designs) ? designs : designs.designs;
  if (dl.length) await ok(firma.post(`/api/devices/${serials[0]}/pages`, { pages: [{ page: 2, templateId: dl[0].id }] }));
  await new Promise((r) => setTimeout(r, 2500));
  const tel = [[95, 2950], [82, 2900], [64, 2700], [45, 2450], [30, 2350], [88, 2980], [72, 2600], [null, null], [90, 2900]];
  serials.forEach((s, i) => { if (tel[i][0] != null) fakes[(i + 1) % 2].send({ type: 'device_telemetry', serial: s, quality: tel[i][0], batteryMv: tel[i][1], temp: 22 + i % 4, fw: i === 3 ? '1.3.0' : '1.4.2' }); });
  fakes[1].send({ type: 'device_telemetry', serial: serials[0], quality: 61 });
  fakes[0].send({ type: 'button', serial: serials[0], button: 1, event: 'press' });
  fakes[0].send({ type: 'telemetry', uptime: 86400 * 3, rssi: -58, ssid: 'Magaza-5G', heap: 145000, nrf: true, cpu: 23, mem: 41, temp: 38.5 });
  fakes[1].send({ type: 'telemetry', uptime: 7200, rssi: -71, ssid: 'Magaza-5G', heap: 151000, nrf: true, cpu: 12, mem: 38, temp: 35 });
  await ok(firma.post(`/api/devices/${serials[0]}/commands`, { type: 'led', args: { color: 'green', pattern: 'blink', seconds: 30 } }));
  await ok(firma.post(`/api/devices/${serials[0]}/commands`, { type: 'page', args: { page: 2, seconds: 60 } }));
  await ok(firma.post(`/api/devices/${serials[0]}/commands`, { type: 'ping' }));
  await ok(firma.post(`/api/gateways/${gws[0][0]}/logs/fetch`, {}));
  await ok(firma.post(`/api/gateways/${gws[0][0]}/diag`, {}));
  await ok(firma.post(`/api/devices/${serials[4]}/rma`, { reason: 'Ekranın sağ alt köşesi çatlak, görüntü bozuk' }));
  await ok(firma.post(`/api/devices/${serials[2]}/rma`, { reason: 'Pil çabuk bitiyor' }));
  // Koli
  // Kroki: basit bir plan gorseli
  const { createCanvas } = require('@napi-rs/canvas');
  const cv = createCanvas(1200, 750); const c = cv.getContext('2d');
  c.fillStyle = '#ffffff'; c.fillRect(0, 0, 1200, 750); c.strokeStyle = '#444'; c.lineWidth = 6; c.strokeRect(10, 10, 1180, 730);
  c.lineWidth = 2; c.fillStyle = '#e9ecef';
  for (let i = 0; i < 5; i++) { c.fillRect(150 + i * 190, 120, 60, 420); c.strokeRect(150 + i * 190, 120, 60, 420); }
  c.fillRect(950, 600, 220, 120); c.fillStyle = '#333'; c.font = '28px sans-serif'; c.fillText('Kasa', 1020, 670);
  c.fillText('Manav', 140, 100); c.fillText('Kuru Gıda', 520, 100); c.fillText('Giriş', 40, 720);
  await ok(firma.post(`/api/branches/${ids.branch.id}/floorplan`, { image: 'data:image/png;base64,' + cv.toBuffer('image/png').toString('base64'), widthM: 40, heightM: 25 }));
  await ok(firma.post(`/api/branches/${ids.branch.id}/positions`, {
    devices: serials.slice(0, 7).map((s, i) => ({ serial: s, x: 0.16 + (i % 5) * 0.16, y: 0.25 + Math.floor(i / 5) * 0.35 })),
    gateways: [{ id: gws[0][0], x: 0.85, y: 0.82 }, { id: gws[1][0], x: 0.2, y: 0.15 }],
  }));
  // Firmware
  const bin = Buffer.alloc(200 * 1024, 0x5a); bin[0] = 0xe9;
  const r1 = await ok(a.post('/api/firmware', { target: 'gateway', version: '2.5.0', notes: 'Etiket komutları, log, teşhis, OTA', file: bin.toString('base64') }));
  bin[1] = 1;
  const r2 = await ok(a.post('/api/firmware', { target: 'gateway', version: '2.5.1', notes: 'Kanal planı düzeltmesi', file: bin.toString('base64') }));
  await ok(a.post('/api/firmware', { target: 'esl', version: '1.5.0', notes: 'Pil ölçümü iyileştirildi', modelCodes: ['EPD29-BWR'], file: Buffer.alloc(64 * 1024, 3).toString('base64') }));
  await ok(a.post(`/api/firmware/${r1.id}/status`, { status: 'published' }));
  await ok(a.post(`/api/firmware/${r2.id}/status`, { status: 'published' }));
  await ok(a.post('/api/firmware/rollouts', { releaseId: r2.id, scope: { tenantId: ids.tenant.id }, stagePct: 50 }));
  await new Promise((r) => setTimeout(r, 1500));
  return { serials, gateways: gws.map((g) => g[0]), fakes, modelId: m.id };
}

(async () => {
  const h = await startServer();
  const ids = await seed(h);
  const C = await seedC(h, ids);
  const browser = await puppeteer.launch({ executablePath: EDGE, headless: 'new', args: ['--no-sandbox'] });
  const problems = [];
  async function shoot(user, pass, pages, opts = {}) {
    pages = pages.filter((x) => x[0].startsWith(ONLY));
    if (!pages.length) return;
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
    if (opts.theme) await page.evaluate((t) => localStorage.setItem('epaper-theme', t), opts.theme);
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
  // Faz C: etiket ve gateway yonetimi
  const firstDropdown = (sel) => async (p) => { await wait(700); await p.click(sel); await wait(300); };
  await shoot('firma@test.local', 'Firma12345', [
    ['c01-devices', '/devices', async () => { await wait(800); }],
    ['c02-devices-bulk-cmd', '/devices', async (p) => {
      await wait(800); await p.click('#checkAll'); await wait(200);
      await p.evaluate(() => { document.querySelector('#bulkCmdMenu [data-cmd=led]').click(); }); await wait(700);
    }],
    ['c03-device', '/devices/' + C.serials[0], async () => { await wait(1000); }],
    ['c04-device-cmd', '/devices/' + C.serials[0], async (p) => { await wait(800); await p.click('a[href="#t-cmd"]'); await wait(300); }],
    ['c05-device-assign', '/devices/' + C.serials[0], async (p) => { await wait(800); await p.click('a[href="#t-assign"]'); await wait(300); }],
    ['c06-device-events', '/devices/' + C.serials[0], async (p) => { await wait(800); await p.click('a[href="#t-events"]'); await wait(300); }],
    ['c07-device-rma', '/devices/' + C.serials[4], async (p) => { await wait(800); await p.click('a[href="#t-rma"]'); await wait(300); }],
    ['c08-device-ledmenu', '/devices/' + C.serials[1], async (p) => { await wait(800); await p.evaluate(() => document.querySelector('#cmdMenu [data-cmd=led]').click()); await wait(700); }],
    ['c09-gateways', '/gateways', async () => { await wait(800); }],
    ['c10-gateway', '/gateways/' + C.gateways[0], async () => { await wait(1500); }],
    ['c11-gateway-diag', '/gateways/' + C.gateways[0], async (p) => { await wait(800); await p.click('#diagBtn'); await wait(1500); }],
    ['c12-gateway-replace', '/gateways/' + C.gateways[1], async (p) => { await wait(800); await p.click('#replaceBtn'); await wait(900); }],
    ['c13-channel-plan', '/gateways', async (p) => { await wait(600); await p.click('#channelPlanBtn'); await wait(1200); }],
    ['c14-floorplan', '/branches/' + ids.branch.id + '/floorplan', async () => { await wait(1200); }],
    ['c15-rma', '/rma', async () => { await wait(800); }],
    ['c16-box', '/devices', async (p) => { await wait(600); await p.click('#openBoxBtn'); await wait(800); }],
  ], { allow4xx: false });
  await shoot('admin@test.local', 'Admin12345', [
    ['c20-firmware', '/firmware', async () => { await wait(1000); }],
    ['c21-firmware-upload', '/firmware', async (p) => { await wait(600); await p.click('#uploadBtn'); await wait(700); }],
    ['c22-firmware-rollout', '/firmware', async (p) => { await wait(800); await p.evaluate(() => document.querySelector('[data-ro]').click()); await wait(1200); }],
    ['c23-settings', '/settings', async () => { await wait(800); }],
    ['c24-model-edit', '/settings', async (p) => { await wait(800); await p.evaluate(() => { const b = Array.from(document.querySelectorAll('#modelBody [data-edit]')); b[b.length > 8 ? 8 : 0].click(); }); await wait(800); }],
  ], { allow4xx: false, full: false });
  await shoot('firma@test.local', 'Firma12345', [['c30-mobile-device', '/devices/' + C.serials[0], async () => { await wait(1000); }]], { width: 390, height: 844 });
  // ERP + stok: demo kurulumu (sanal gateway'ler etiketleri gonderir)
  if ('d'.startsWith(ONLY) || ONLY.startsWith('d')) {
    const demo = (await h.admin.post('/api/demo', {})).data;
    await wait(9000);
    const yon = demo.users[0], sube = demo.users[1];
    const ys = h.client();
    await ys.login(yon.email, yon.password);
    const run = (await ys.post(`/api/integrations/${demo.integrationId}/run`, {})).data;
    await wait(4000);
    const stockList = (await ys.get('/api/stock?status=low&limit=1')).data;
    const pid = stockList.items[0] && stockList.items[0].id;
    for (const theme of ['dark', 'light']) {
      const t = theme === 'dark' ? 'd' : 'dl';
      await shoot(yon.email, yon.password, [
        [t + '01-dashboard', '/dashboard', async () => { await wait(1500); }],
        [t + '02-stock', '/stock', async () => { await wait(1500); }],
        [t + '03-stock-detail', '/stock', async (p) => { await wait(1200); await p.evaluate((id) => openDetail(id), pid); await wait(1500); }],
        [t + '04-stock-critical', '/stock?status=problem', async (p) => { await wait(1200); await p.evaluate(() => document.getElementById('listCard').scrollIntoView()); await wait(300); }],
        [t + '05-integrations', '/integrations', async () => { await wait(1500); }],
        [t + '06-integration', '/integrations/' + demo.integrationId, async () => { await wait(1500); }],
        [t + '07-integration-run', '/integrations/' + demo.integrationId + '?run=' + run.id, async () => { await wait(1500); }],
        [t + '08-new-integration', '/integrations', async (p) => { await wait(800); await p.click('#newBtn'); await wait(600); await p.click('[data-type="logo"]'); await wait(400); }],
        [t + '09-updates', '/updates', async () => { await wait(1500); }],
        [t + '10-update-batch', '/updates/' + demo.batchId, async () => { await wait(1500); }],
        [t + '11-products', '/products', async () => { await wait(1200); }],
        [t + '12-branches-erp', '/integrations/' + demo.integrationId, async (p) => { await wait(1000); await p.click('a[href="#tBranches"]'); await wait(300); }],
      ], { allow4xx: false, theme });
    }
    await shoot(sube.email, sube.password, [['d20-sube-stock', '/stock', async () => { await wait(1500); }], ['d21-sube-dashboard', '/dashboard', async () => { await wait(1500); }]], { theme: 'dark' });
    await shoot('admin@test.local', 'Admin12345', [['d30-admin-settings', '/settings', async (p) => { await wait(1000); await p.evaluate(() => document.getElementById('demoCard').scrollIntoView()); await wait(300); }],
      ['d31-admin-dashboard', '/dashboard', async () => { await wait(1500); }], ['d32-admin-stock', '/stock', async () => { await wait(1500); }], ['d33-admin-tenants', '/tenants']], { theme: 'light' });
    for (const [k, key] of [['50', 'yapi'], ['60', 'elektronik']]) {
      const u = demo.users.find((x) => x.email === key + '.yonetici@demo.local');
      await shoot(u.email, u.password, [
        ['d' + k + '-' + key + '-dashboard', '/dashboard', async () => { await wait(1500); }],
        ['d' + (+k + 1) + '-' + key + '-stock', '/stock', async () => { await wait(1500); }],
        ['d' + (+k + 2) + '-' + key + '-products', '/products', async () => { await wait(1200); }],
        ['d' + (+k + 3) + '-' + key + '-branches', '/branches', async () => { await wait(1200); }],
        ['d' + (+k + 4) + '-' + key + '-devices', '/devices', async () => { await wait(1500); }],
      ], { allow4xx: false, theme: 'dark' });
    }
    await shoot(yon.email, yon.password, [['d40-mobile-stock', '/stock', async () => { await wait(1500); }], ['d41-mobile-dashboard', '/dashboard', async () => { await wait(1500); }]], { width: 390, height: 844, theme: 'dark' });
  }
  for (const g of C.fakes) await g.close();
  // Mobil gorunum
  await shoot('firma@test.local', 'Firma12345', [['a70-mobile-branch', '/branches/' + ids.branch.id]], { width: 390, height: 844 });
  await browser.close();
  await h.stop();
  fs.writeFileSync(path.join(OUT, 'problems.txt'), problems.join('\n'));
  console.log('PROBLEMS:', problems.length);
  for (const p of problems) console.log(p);
})().catch((e) => { console.error(e); process.exit(1); });
