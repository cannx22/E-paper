// Demo: ornek firma, subeler, urunler, etiketler, gateway'ler ve gercek bir
// ERP gibi davranan "Demo ERP" baglayicisi.
//
// Demo ERP her calismada firmanin mevcut verisinden yola cikip satis (stok
// azalir), mal kabul (kritik stok yenilenir), fiyat degisimi ve indirim
// uretir. Boylece stok sayfasi, ERP calisma gecmisi ve toplu etiket
// guncellemesi gercek veriyle denenebilir. Sanal gateway'ler (demogw.js)
// etiket gonderimlerini cevaplar.
const crypto = require('crypto');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const settings = require('../settings');
const dealers = require('../dealers');
const { HttpError } = require('../routes/util');

const DEMO_NAME = 'Demo Market A.Ş.';

// [kod, ad, kategori, birim, marka, fiyat, kdv, ambalaj, taban]
const CATALOG = [
  ['MNV-001', 'Domates', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 34.95, 1],
  ['MNV-002', 'Salatalık', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 29.95, 1],
  ['MNV-003', 'Muz İthal', 'Meyve & Sebze', 'kg', 'Dole', 64.9, 1],
  ['MNV-004', 'Elma Starking', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 27.5, 1],
  ['MNV-005', 'Portakal Washington', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 24.95, 1],
  ['MNV-006', 'Patates', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 17.95, 1],
  ['MNV-007', 'Kuru Soğan', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 14.95, 1],
  ['MNV-008', 'Limon', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 39.9, 1],
  ['SUT-001', 'Tam Yağlı Süt 1 L', 'Süt Ürünleri', 'adet', 'Sütaş', 42.5, 1, 1, 'lt'],
  ['SUT-002', 'Yarım Yağlı Süt 1 L', 'Süt Ürünleri', 'adet', 'Pınar', 41.9, 1, 1, 'lt'],
  ['SUT-003', 'Süzme Yoğurt 1 kg', 'Süt Ürünleri', 'adet', 'Eker', 89.9, 1, 1, 'kg'],
  ['SUT-004', 'Beyaz Peynir 500 g', 'Süt Ürünleri', 'adet', 'Tahsildaroğlu', 149.9, 1, 0.5, 'kg'],
  ['SUT-005', 'Kaşar Peyniri 400 g', 'Süt Ürünleri', 'adet', 'Sütaş', 179.5, 1, 0.4, 'kg'],
  ['SUT-006', 'Tereyağı 250 g', 'Süt Ürünleri', 'adet', 'Pınar', 129.9, 1, 0.25, 'kg'],
  ['SUT-007', 'Ayran 1 L', 'Süt Ürünleri', 'adet', 'Sütaş', 34.9, 1, 1, 'lt'],
  ['SUT-008', 'Kefir 1 L', 'Süt Ürünleri', 'adet', 'Altınkılıç', 54.9, 1, 1, 'lt'],
  ['SRK-001', 'Dana Sucuk 250 g', 'Şarküteri', 'adet', 'Namet', 164.9, 1, 0.25, 'kg'],
  ['SRK-002', 'Hindi Füme 100 g', 'Şarküteri', 'adet', 'Banvit', 54.9, 1, 0.1, 'kg'],
  ['SRK-003', 'Siyah Zeytin 500 g', 'Şarküteri', 'adet', 'Marmarabirlik', 119.9, 1, 0.5, 'kg'],
  ['SRK-004', 'Yeşil Zeytin 400 g', 'Şarküteri', 'adet', 'Tariş', 84.9, 1, 0.4, 'kg'],
  ['SRK-005', 'Yumurta 30\'lu', 'Şarküteri', 'adet', 'Keskinoğlu', 159.9, 1],
  ['KRG-001', 'Pirinç Baldo 1 kg', 'Kuru Gıda', 'adet', 'Reis', 79.9, 1, 1, 'kg'],
  ['KRG-002', 'Kırmızı Mercimek 1 kg', 'Kuru Gıda', 'adet', 'Duru', 64.5, 1, 1, 'kg'],
  ['KRG-003', 'Spagetti Makarna 500 g', 'Kuru Gıda', 'adet', 'Filiz', 22.9, 1, 0.5, 'kg'],
  ['KRG-004', 'Ayçiçek Yağı 5 L', 'Kuru Gıda', 'adet', 'Yudum', 389.9, 1, 5, 'lt'],
  ['KRG-005', 'Zeytinyağı Sızma 1 L', 'Kuru Gıda', 'adet', 'Komili', 349.9, 1, 1, 'lt'],
  ['KRG-006', 'Toz Şeker 1 kg', 'Kuru Gıda', 'adet', 'Torku', 44.9, 1, 1, 'kg'],
  ['KRG-007', 'Un 5 kg', 'Kuru Gıda', 'adet', 'Söke', 129.9, 1, 5, 'kg'],
  ['KRG-008', 'Domates Salçası 830 g', 'Kuru Gıda', 'adet', 'Tat', 74.9, 1, 0.83, 'kg'],
  ['KRG-009', 'Bulgur Pilavlık 1 kg', 'Kuru Gıda', 'adet', 'Duru', 39.9, 1, 1, 'kg'],
  ['KRG-010', 'Nohut 1 kg', 'Kuru Gıda', 'adet', 'Reis', 69.9, 1, 1, 'kg'],
  ['KHV-001', 'Türk Kahvesi 100 g', 'Kahvaltılık', 'adet', 'Kurukahveci Mehmet Efendi', 64.9, 1, 0.1, 'kg'],
  ['KHV-002', 'Siyah Çay 1 kg', 'Kahvaltılık', 'adet', 'Çaykur', 219.9, 1, 1, 'kg'],
  ['KHV-003', 'Bal Süzme 850 g', 'Kahvaltılık', 'adet', 'Balparmak', 289.9, 1, 0.85, 'kg'],
  ['KHV-004', 'Fındık Kreması 400 g', 'Kahvaltılık', 'adet', 'Nutella', 154.9, 1, 0.4, 'kg'],
  ['KHV-005', 'Reçel Vişne 380 g', 'Kahvaltılık', 'adet', 'Tamek', 59.9, 1, 0.38, 'kg'],
  ['ICK-001', 'Su 5 L', 'İçecek', 'adet', 'Erikli', 24.9, 1, 5, 'lt'],
  ['ICK-002', 'Maden Suyu 6\'lı', 'İçecek', 'paket', 'Beypazarı', 49.9, 1],
  ['ICK-003', 'Kola 2,5 L', 'İçecek', 'adet', 'Coca-Cola', 64.9, 20, 2.5, 'lt'],
  ['ICK-004', 'Portakal Suyu 1 L', 'İçecek', 'adet', 'Cappy', 54.9, 20, 1, 'lt'],
  ['ICK-005', 'Soğuk Çay Şeftali 1,5 L', 'İçecek', 'adet', 'Lipton', 44.9, 20, 1.5, 'lt'],
  ['ICK-006', 'Gazoz 1 L', 'İçecek', 'adet', 'Uludağ', 29.9, 20, 1, 'lt'],
  ['ATS-001', 'Patates Cipsi 150 g', 'Atıştırmalık', 'adet', 'Ruffles', 44.9, 10, 0.15, 'kg'],
  ['ATS-002', 'Sütlü Çikolata 80 g', 'Atıştırmalık', 'adet', 'Ülker', 34.9, 10, 0.08, 'kg'],
  ['ATS-003', 'Bisküvi 3\'lü', 'Atıştırmalık', 'paket', 'Eti', 39.9, 10],
  ['ATS-004', 'Kavrulmuş Fındık 200 g', 'Atıştırmalık', 'adet', 'Peyman', 119.9, 1, 0.2, 'kg'],
  ['ATS-005', 'Gofret 6\'lı', 'Atıştırmalık', 'paket', 'Ülker', 49.9, 10],
  ['TMZ-001', 'Bulaşık Deterjanı 1 L', 'Temizlik', 'adet', 'Fairy', 89.9, 20, 1, 'lt'],
  ['TMZ-002', 'Çamaşır Deterjanı 6 kg', 'Temizlik', 'adet', 'Omo', 449.9, 20, 6, 'kg'],
  ['TMZ-003', 'Yumuşatıcı 3 L', 'Temizlik', 'adet', 'Yumoş', 179.9, 20, 3, 'lt'],
  ['TMZ-004', 'Çamaşır Suyu 4 L', 'Temizlik', 'adet', 'ACE', 99.9, 20, 4, 'lt'],
  ['TMZ-005', 'Tuvalet Kağıdı 32\'li', 'Temizlik', 'paket', 'Selpak', 279.9, 20],
  ['TMZ-006', 'Kağıt Havlu 12\'li', 'Temizlik', 'paket', 'Solo', 199.9, 20],
  ['KSB-001', 'Şampuan 500 ml', 'Kişisel Bakım', 'adet', 'Elidor', 109.9, 20, 0.5, 'lt'],
  ['KSB-002', 'Diş Macunu 75 ml', 'Kişisel Bakım', 'adet', 'Colgate', 69.9, 20],
  ['KSB-003', 'Duş Jeli 500 ml', 'Kişisel Bakım', 'adet', 'Duru', 89.9, 20, 0.5, 'lt'],
  ['KSB-004', 'Islak Mendil 3\'lü', 'Kişisel Bakım', 'paket', 'Sleepy', 74.9, 20],
  ['DND-001', 'Dondurulmuş Bezelye 450 g', 'Dondurulmuş', 'adet', 'Superfresh', 59.9, 1, 0.45, 'kg'],
  ['DND-002', 'Pizza Karışık 2\'li', 'Dondurulmuş', 'paket', 'Dr. Oetker', 149.9, 1],
  ['DND-003', 'Dondurma Vanilya 1 L', 'Dondurulmuş', 'adet', 'Algida', 124.9, 10, 1, 'lt'],
];

const BRANCHES = [
  { name: 'Kadıköy', code: 'KDK', erp: '1', region: 'Marmara', city: 'İstanbul', district: 'Kadıköy', size: 1.0 },
  { name: 'Beşiktaş', code: 'BSK', erp: '2', region: 'Marmara', city: 'İstanbul', district: 'Beşiktaş', size: 0.75 },
  { name: 'Çankaya', code: 'CNK', erp: '3', region: 'İç Anadolu', city: 'Ankara', district: 'Çankaya', size: 0.6 },
];

// Tekrarlanabilir rastgelelik (ayni seed ayni katalog stogunu verir)
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function ean13(base12) {
  const d = String(base12).padStart(12, '0').slice(0, 12).split('').map(Number);
  const sum = d.reduce((a, x, i) => a + x * (i % 2 ? 3 : 1), 0);
  return d.join('') + ((10 - (sum % 10)) % 10);
}

// Fiyati market fiyatina yuvarlar (,50 / ,90 / ,95)
function marketPrice(p) {
  const whole = Math.floor(p);
  const frac = p - whole;
  const ends = [0.5, 0.9, 0.95];
  const best = ends.reduce((a, e) => (Math.abs(e - frac) < Math.abs(a - frac) ? e : a), ends[0]);
  return Math.max(1, Math.round((whole + best) * 100) / 100);
}

function minFor(code) { return code.startsWith('MNV') ? 25 : code.startsWith('SUT') || code.startsWith('SRK') ? 15 : 10; }

// Ilk calisma: tum katalog + sube stoklari
function initialItems(branches) {
  const r = rng(42);
  const items = [];
  CATALOG.forEach(([code, name, category, unit, brand, price, vat, unitQty, unitBase], i) => {
    items.push({
      code, externalId: 'D' + String(1000 + i), barcode: ean13('869' + String(1000000 + i * 137).slice(-7) + '00'.slice(0, 2)),
      name, category, unit, brand, price, cost: Math.round(price * 0.72 * 100) / 100, vatRate: vat, unitQty, unitBase,
    });
    for (const b of branches) {
      const min = minFor(code);
      items.push({ code, externalId: 'D' + String(1000 + i), branch: b.erp_code, stock: Math.round(min * (0.4 + r() * 5) * (b.size || 1)), minStock: min });
    }
  });
  // Birkac urun stokta yok / kritik (ekranlarda gorunsun)
  for (const it of items) if (it.branch && /^(KRG-004|SUT-005|TMZ-002)$/.test(it.code)) it.stock = it.branch === branches[0].erp_code ? 0 : 3;
  return items;
}

// Sonraki calismalar: satis, mal kabul, fiyat degisimi, indirim
async function fetchDemo(integration) {
  const branches = await db.many('SELECT id, name, code, erp_code FROM branches WHERE tenant_id = $1 ORDER BY id', [integration.tenant_id]);
  const products = await db.many(
    `SELECT id, code, external_id, name, price, old_price, min_stock FROM products
      WHERE tenant_id = $1 AND status = 'active' ORDER BY id`, [integration.tenant_id]);
  const sized = branches.map((b, i) => ({ ...b, erp_code: b.erp_code || b.code || b.name, size: [1, 0.75, 0.6, 0.5][i] || 0.5 }));
  if (!products.length) return { items: initialItems(sized) };
  const stocks = await db.many(
    `SELECT product_id, scope_id, stock_qty, min_stock FROM product_prices WHERE tenant_id = $1 AND scope = 'branch' AND list_code IS NULL`,
    [integration.tenant_id]);
  const sm = new Map(stocks.map((s) => [s.product_id + ':' + s.scope_id, s]));
  const rnd = Math.random;
  const items = [];
  for (const p of products) {
    const key = { code: p.code, externalId: p.external_id || undefined };
    let price = Number(p.price) || null;
    let oldPrice = p.old_price != null ? Number(p.old_price) : null;
    const x = rnd();
    if (price && oldPrice && oldPrice > price && x < 0.12) { price = oldPrice; oldPrice = 0; }            // indirim bitti
    else if (price && x < 0.02) { oldPrice = price; price = marketPrice(price * (0.78 + rnd() * 0.1)); }  // yeni indirim
    else if (price && x < 0.06) price = marketPrice(price * (0.95 + rnd() * 0.17));                       // fiyat degisimi
    items.push({ ...key, price: price || undefined, oldPrice: oldPrice === null ? undefined : oldPrice });
    for (const b of sized) {
      const s = sm.get(p.id + ':' + b.id);
      const min = s && s.min_stock != null ? Number(s.min_stock) : (p.min_stock != null ? Number(p.min_stock) : minFor(p.code));
      let qty = s && s.stock_qty != null ? Number(s.stock_qty) : Math.round(min * 3);
      if (rnd() < 0.65) qty -= Math.round(rnd() * 6 * b.size);                 // satis
      if (qty <= min && rnd() < 0.3) qty += Math.round(min * (3 + rnd() * 3));  // mal kabul
      items.push({ ...key, branch: b.erp_code, stock: Math.max(0, qty), minStock: min });
    }
  }
  return { items };
}

// ---------------- Demo kurulumu ----------------
async function demoState() {
  const s = await settings.get('demo');
  if (!s || !s.tenantId) return null;
  const t = await db.one('SELECT id, name FROM tenants WHERE id = $1', [s.tenantId]);
  return t ? { ...s, tenantName: t.name } : null;
}

function demoSecret(salt, id) { return crypto.createHash('sha256').update('demo-gw:' + salt + ':' + id).digest('hex'); }

async function seedDemo(actor) {
  if (await demoState()) throw new HttpError(409, 'HATA: Demo firma zaten kurulu.');
  if (await db.one('SELECT id FROM tenants WHERE lower(name) = lower($1)', [DEMO_NAME])) throw new HttpError(409, 'HATA: "' + DEMO_NAME + '" adında bir firma zaten var.');
  const dealerId = await dealers.defaultDealerId();
  const salt = crypto.randomBytes(16).toString('hex');
  const password = auth.generatePassword();
  const models = Object.fromEntries((await db.many('SELECT id, code FROM screen_models')).map((m) => [m.code, m.id]));

  const created = await db.tx(async (c) => {
    const t = (await c.query(
      `INSERT INTO tenants (dealer_id, name, code, legal_name, contact_name, phone, email, city, district, sector, notes)
       VALUES ($1, $2, 'DEMO', 'Demo Market Gıda Ticaret A.Ş.', 'Demo Yönetici', '0212 000 00 00', 'demo@demo.local', 'İstanbul', 'Kadıköy', 'market',
               'Demo verisi: Sistem Ayarları → Demo bölümünden silinebilir.') RETURNING id`, [dealerId, DEMO_NAME])).rows[0];
    const regions = {};
    for (const rn of ['Marmara', 'İç Anadolu']) regions[rn] = (await c.query('INSERT INTO regions (tenant_id, name) VALUES ($1, $2) RETURNING id', [t.id, rn])).rows[0].id;
    const branches = [];
    for (const b of BRANCHES) {
      const row = (await c.query(
        `INSERT INTO branches (dealer_id, tenant_id, region_id, name, code, erp_code, city, district, opening_hours, manager_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '08:00-22:00', $9) RETURNING id`,
        [dealerId, t.id, regions[b.region], b.name, b.code, b.erp, b.city, b.district, b.name + ' Şube Müdürü'])).rows[0];
      branches.push({ ...b, id: row.id });
      for (const [i, zn] of ['Manav', 'Süt & Şarküteri', 'Kuru Gıda', 'İçecek', 'Temizlik'].entries()) {
        await c.query(`INSERT INTO zones (branch_id, type, name, sort) VALUES ($1, 'reyon', $2, $3)`, [row.id, zn, i]);
      }
    }
    const adminId = await auth.createUser(c, {
      email: 'demo.yonetici@demo.local', fullName: 'Demo Firma Yöneticisi', role: 'tenant_admin', dealerId, tenantId: t.id, password, createdBy: actor.id,
    });
    await auth.createUser(c, {
      email: 'demo.kadikoy@demo.local', fullName: 'Kadıköy Şube Müdürü', role: 'branch_admin', dealerId, tenantId: t.id, branchId: branches[0].id, password, createdBy: actor.id,
    });
    const gateways = [];
    for (const [i, b] of branches.entries()) {
      const id = 'DE00000000A' + (i + 1);
      await c.query(
        `INSERT INTO gateways (id, name, state, dealer_id, tenant_id, branch_id, secret_hash, fw_version, nrf_ok, activated_at, first_seen_at, location, capacity)
         VALUES ($1, $2, 'active', $3, $4, $5, $6, '2.5.0', TRUE, now(), now(), $7, 3000)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, state = 'active', dealer_id = EXCLUDED.dealer_id, tenant_id = EXCLUDED.tenant_id,
           branch_id = EXCLUDED.branch_id, secret_hash = EXCLUDED.secret_hash`,
        [id, b.name + ' Gateway', dealerId, t.id, b.id,
          crypto.createHash('sha256').update(demoSecret(salt, id)).digest('hex'), b.name + ' kasa arkası']);
      gateways.push(id);
    }
    const integ = (await c.query(
      `INSERT INTO integrations (dealer_id, tenant_id, name, type, schedule_minutes, created_by, next_run_at)
       VALUES ($1, $2, 'Demo ERP', 'demo', 10, $3, now() + interval '10 minutes') RETURNING id`, [dealerId, t.id, actor.id])).rows[0];
    return { tenantId: t.id, adminId, branches, gateways, integrationId: integ.id };
  });

  // Urunler ve stoklar: Demo ERP'nin ilk calismasi (etiket gonderimi yok)
  const integrations = require('./index');
  await db.query('UPDATE integrations SET auto_send = FALSE WHERE id = $1', [created.integrationId]);
  await integrations.run(created.integrationId, { trigger: 'manual', user: actor });
  await db.query('UPDATE integrations SET auto_send = TRUE WHERE id = $1', [created.integrationId]);

  // Etiketler: her subede 18 etiket, urunlere bagli
  const products = await db.many('SELECT id, code, name FROM products WHERE tenant_id = $1 ORDER BY id', [created.tenantId]);
  const zones = await db.many(`SELECT id, branch_id, name FROM zones WHERE branch_id = ANY($1::bigint[])`, [created.branches.map((b) => b.id)]);
  const zoneFor = (bid, code) => {
    const name = /^MNV/.test(code) ? 'Manav' : /^(SUT|SRK|KHV)/.test(code) ? 'Süt & Şarküteri' : /^ICK/.test(code) ? 'İçecek' : /^(TMZ|KSB)/.test(code) ? 'Temizlik' : 'Kuru Gıda';
    const z = zones.find((x) => x.branch_id === bid && x.name === name);
    return z ? z.id : null;
  };
  const modelCycle = [models['EPD29-BWR'], models['EPD29-BWR'], models['EPD154-BWRY'], models['EPD42-BW'], models['EPD213-BWR']].filter(Boolean);
  const devRows = [];
  created.branches.forEach((b, bi) => {
    for (let k = 0; k < 18; k++) {
      const p = products[(k * 3 + bi) % products.length];
      devRows.push({
        id: '99' + String(bi + 1) + String(10000 + k).slice(-5), branch: b.id, gw: created.gateways[bi], product: p.id, name: p.name,
        model: modelCycle[k % modelCycle.length], zone: zoneFor(b.id, p.code), pos: { x: 0.08 + (k % 6) * 0.16, y: 0.15 + Math.floor(k / 6) * 0.3 },
      });
    }
  });
  await db.query(
    `INSERT INTO devices (id, name, model_id, dealer_id, tenant_id, branch_id, gateway_id, product_id, zone_id, pos, needs_sync,
                          battery_mv, battery_pct, link_quality, temperature, fw_version, last_seen_at, warranty_start, warranty_end)
     SELECT t.id, t.name, t.model, $1, $2, t.branch, t.gw, t.product, t.zone, t.pos::jsonb, TRUE,
            2800 + (random() * 200)::int, 70 + (random() * 30)::int, 70 + (random() * 30)::int, 21 + (random() * 4)::numeric(4,1), '1.4.2', now(),
            current_date - 120, current_date + 610
       FROM unnest($3::text[], $4::text[], $5::bigint[], $6::bigint[], $7::text[], $8::bigint[], $9::bigint[], $10::text[])
            AS t(id, name, model, branch, gw, product, zone, pos)
     ON CONFLICT (id) DO NOTHING`,
    [await dealers.defaultDealerId(), created.tenantId, devRows.map((d) => d.id), devRows.map((d) => d.name), devRows.map((d) => d.model),
      devRows.map((d) => d.branch), devRows.map((d) => d.gw), devRows.map((d) => d.product), devRows.map((d) => d.zone), devRows.map((d) => JSON.stringify(d.pos))]);
  // Birkac etiket: dusuk pil / zayif sinyal (uyari ekranlari icin)
  await db.query(`UPDATE devices SET battery_pct = 12, battery_mv = 2380 WHERE id IN ($1, $2)`, [devRows[4].id, devRows[25].id]);
  await db.query(`UPDATE devices SET link_quality = 28 WHERE id = $1`, [devRows[40].id]);
  await db.query(
    `INSERT INTO device_assignments (device_id, slot, product_id, product_name, assigned_by) SELECT id, 1, product_id, name, 'demo' FROM devices WHERE id = ANY($1)`,
    [devRows.map((d) => d.id)]);

  await backfill(created, products, devRows);
  await settings.set('demo', { tenantId: created.tenantId, salt, gateways: created.gateways, integrationId: created.integrationId, createdAt: new Date().toISOString() });
  require('./demogw').start();

  // Ilk etiket yuklemesi (sanal gateway'ler baglaninca gider)
  const integrations2 = require('./index');
  const sys = integrations2.systemUser({ id: created.integrationId, name: 'Demo ERP', dealer_id: await dealers.defaultDealerId(), tenant_id: created.tenantId });
  const labelsync = require('../labelsync');
  const first = await labelsync.sync(sys, { pending: true }, { name: 'Demo: ilk etiket yüklemesi', source: 'integration' });

  await audit.log(actor, 'demo.created', { entityType: 'tenant', entityId: created.tenantId, tenantId: created.tenantId, message: DEMO_NAME });
  return {
    tenantId: created.tenantId, integrationId: created.integrationId, batchId: first.batchId,
    users: [
      { label: 'Firma yöneticisi', email: 'demo.yonetici@demo.local', password },
      { label: 'Kadıköy şube müdürü', email: 'demo.kadikoy@demo.local', password },
    ],
  };
}

// Grafikler bos kalmasin: son 30 gunun stok hareketleri ve son 14 gunun
// etiket gonderimleri geriye dogru uretilir.
async function backfill(created, products, devRows) {
  const r = rng(7);
  const levels = await db.many(
    `SELECT product_id, scope_id, stock_qty, min_stock FROM product_prices WHERE tenant_id = $1 AND scope = 'branch' AND list_code IS NULL`, [created.tenantId]);
  const hp = []; const hb = []; const hq = []; const hd = []; const ht = [];
  for (const l of levels) {
    let qty = Number(l.stock_qty) || 0;
    const min = Number(l.min_stock) || 10;
    for (let day = 1; day <= 30; day++) {
      const sold = Math.round(r() * 7);
      let prev = qty + sold;
      if (r() < 0.12) prev = Math.max(0, prev - Math.round(min * (3 + r() * 2))); // o gun mal kabul olmus
      hp.push(l.product_id); hb.push(l.scope_id); hq.push(qty); hd.push(qty - prev);
      ht.push(new Date(Date.now() - day * 86400000 + Math.round(r() * 3600000)).toISOString());
      qty = prev;
    }
  }
  await db.query(
    `INSERT INTO stock_history (tenant_id, product_id, branch_id, qty, delta, source, created_at)
     SELECT $1, t.p, t.b, t.q, t.d, 'erp', t.at FROM unnest($2::bigint[], $3::bigint[], $4::numeric[], $5::numeric[], $6::timestamptz[]) AS t(p, b, q, d, at)`,
    [created.tenantId, hp, hb, hq, hd, ht]);

  // Gecmis toplu gonderimler
  const dealerId = await dealers.defaultDealerId();
  for (let day = 13; day >= 1; day--) {
    const runs = 1 + Math.floor(r() * 3);
    for (let k = 0; k < runs; k++) {
      const at = new Date(Date.now() - day * 86400000 + (8 + k * 4) * 3600000);
      const picked = devRows.filter(() => r() < 0.35);
      if (!picked.length) continue;
      const b = (await db.one(
        `INSERT INTO update_batches (dealer_id, tenant_id, name, source, username, total, created_at, finished_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7::timestamptz + interval '4 minutes') RETURNING id`,
        [dealerId, created.tenantId, k === 0 ? 'ERP eşitleme: Demo ERP' : 'Ürün güncellemesi (' + picked.length + ' etiket)', k === 0 ? 'integration' : 'product', 'ERP: Demo ERP', picked.length, at])).id;
      const statuses = picked.map(() => { const x = r(); return x < 0.9 ? 'success' : x < 0.96 ? 'unreachable' : 'failed'; });
      await db.query(
        `INSERT INTO update_jobs (batch_id, dealer_id, tenant_id, branch_id, serial, gateway_id, fields, status, attempts, max_attempts,
                                  next_attempt_at, expires_at, last_message, username, created_at, started_at, finished_at, updated_at)
         SELECT $1, $2, $3, t.b, t.s, t.g, '{"demo":true}'::jsonb, t.st, CASE WHEN t.st = 'success' THEN 1 ELSE 3 END, 3,
                $4, $4::timestamptz + interval '72 hours',
                CASE t.st WHEN 'success' THEN 'OK' WHEN 'unreachable' THEN 'MAX_RT: etiket karşılık vermedi' ELSE 'HATA: CRC uyuşmadı' END,
                'ERP: Demo ERP', $4, $4, $4::timestamptz + (t.i * interval '2 seconds'), $4::timestamptz + (t.i * interval '2 seconds')
           FROM unnest($5::text[], $6::bigint[], $7::text[], $8::text[]) WITH ORDINALITY AS t(s, b, g, st, i)`,
        [b, dealerId, created.tenantId, at, picked.map((d) => d.id), picked.map((d) => d.branch), picked.map((d) => d.gw), statuses]);
    }
  }
  // Gecmis ERP calismalari
  for (let day = 6; day >= 1; day--) {
    const at = new Date(Date.now() - day * 86400000 + 9 * 3600000);
    const pc = Math.floor(r() * 6); const sc = 60 + Math.floor(r() * 80);
    await db.query(
      `INSERT INTO integration_runs (integration_id, tenant_id, trigger, status, stats, message, username, started_at, finished_at)
       VALUES ($1, $2, 'schedule', 'success', $3, $4, 'zamanlayıcı', $5, $5::timestamptz + interval '6 seconds')`,
      [created.integrationId, created.tenantId, JSON.stringify({ fetched: products.length * 4, created: 0, updated: pc, unchanged: products.length - pc, pricesChanged: pc, stockChanged: sc, devices: pc * 2, errors: 0 }),
        `0 yeni, ${pc} güncellenen ürün; ${pc} fiyat, ${sc} stok değişikliği`, at]);
  }
}

// Demo verisini tamamen siler.
async function removeDemo(actor) {
  const s = await demoState();
  if (!s) throw new HttpError(404, 'HATA: Kurulu demo yok.');
  await require('./demogw').stop();
  const tid = s.tenantId;
  await db.tx(async (c) => {
    const devs = (await c.query('SELECT id FROM devices WHERE tenant_id = $1', [tid])).rows.map((x) => x.id);
    await c.query('DELETE FROM update_jobs WHERE tenant_id = $1 OR serial = ANY($2)', [tid, devs]);
    await c.query('DELETE FROM update_batches WHERE tenant_id = $1', [tid]);
    for (const tbl of ['device_commands', 'device_events', 'device_sightings', 'device_assignments', 'rma_records']) {
      await c.query(`DELETE FROM ${tbl} WHERE device_id = ANY($1)`, [devs]);
    }
    await c.query('DELETE FROM devices WHERE tenant_id = $1', [tid]);
    await c.query('DELETE FROM gateways WHERE tenant_id = $1 OR id = ANY($2)', [tid, s.gateways || []]);
    await c.query('DELETE FROM integrations WHERE tenant_id = $1', [tid]);
    await c.query('DELETE FROM stock_history WHERE tenant_id = $1', [tid]);
    await c.query('DELETE FROM price_change_requests WHERE tenant_id = $1', [tid]);
    await c.query('DELETE FROM price_history WHERE tenant_id = $1', [tid]);
    await c.query('DELETE FROM products WHERE tenant_id = $1', [tid]);
    await c.query('DELETE FROM categories WHERE tenant_id = $1', [tid]);
    await c.query('DELETE FROM users WHERE tenant_id = $1', [tid]);
    await c.query('DELETE FROM designs WHERE tenant_id = $1', [tid]);
    await c.query('DELETE FROM branches WHERE tenant_id = $1', [tid]);
    await c.query('DELETE FROM tenants WHERE id = $1', [tid]);
  });
  await settings.set('demo', null);
  await audit.log(actor, 'demo.removed', { entityType: 'tenant', entityId: tid, message: s.tenantName });
  return { ok: true };
}

module.exports = { fetchDemo, seedDemo, removeDemo, demoState, demoSecret, CATALOG, ean13, marketPrice };
