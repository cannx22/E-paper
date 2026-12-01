// Doviz kurlari ve doviz bazli fiyatlar.
//   - Kur elle girilir veya TCMB'den (today.xml, efektif degil doviz satis) cekilir.
//   - Kur guncellenince fx_price'i olan urunlerin TL fiyati yeniden hesaplanir:
//     fiyat = fx_price x kur (firmanin yuvarlama kurali). Degisim firmanin kur
//     esiginin (currencyThresholdPct, varsayilan %1) altindaysa etiket yenilenmez
//     (gereksiz guncelleme ve pil tuketimi onlenir).
const db = require('./db');
const audit = require('./audit');
const pricing = require('./pricing');

const TCMB_URL = process.env.TCMB_URL || 'https://www.tcmb.gov.tr/kurlar/today.xml';

async function recompute(currency, rate, user) {
  const rows = await db.many(
    `SELECT p.*, t.settings AS tenant_settings FROM products p JOIN tenants t ON t.id = p.tenant_id
      WHERE p.currency = $1 AND p.fx_price IS NOT NULL AND p.active`, [currency]);
  let changed = 0;
  let skipped = 0;
  await db.tx(async (c) => {
    for (const p of rows) {
      const s = p.tenant_settings || {};
      const next = pricing.roundPrice(Number(p.fx_price) * rate, s.priceRounding);
      const cur = pricing.num(p.price);
      const threshold = s.currencyThresholdPct != null ? Number(s.currencyThresholdPct) : 1;
      if (cur && Math.abs((next - cur) / cur) * 100 < threshold) { skipped++; continue; }
      const r = await pricing.setPrice(c, {
        product: p, scope: 'tenant', price: next, source: 'fx', note: `${currency} kuru ${rate}`, user: user || { username: 'sistem' }, tenantSettings: s, force: true,
      });
      if (r.status === 'applied') changed++;
    }
  });
  return { products: rows.length, changed, skippedBelowThreshold: skipped };
}

async function setRate(currency, rate, source, user) {
  const prev = await db.one('SELECT rate FROM fx_rates WHERE currency = $1', [currency]);
  await db.query(
    `INSERT INTO fx_rates (currency, rate, source, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (currency) DO UPDATE SET rate = EXCLUDED.rate, source = EXCLUDED.source, updated_at = now()`, [currency, rate, source]);
  const r = await recompute(currency, rate, user);
  await audit.log(user && user.id ? user : null, 'fx.updated', {
    entityType: 'fx', entityId: currency, username: 'sistem', dealerId: null, tenantId: null, branchId: null,
    message: `${currency}: ${prev ? prev.rate : '-'} → ${rate} (${source}); ${r.changed} ürün fiyatı güncellendi`,
  });
  return { currency, rate, previous: prev ? Number(prev.rate) : null, ...r };
}

// TCMB XML: <Currency CurrencyCode="USD"> ... <ForexSelling>32.1234</ForexSelling>
async function fetchTcmb() {
  const r = await fetch(TCMB_URL, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`TCMB HTTP ${r.status}`);
  const xml = await r.text();
  const out = {};
  for (const cur of ['USD', 'EUR', 'GBP']) {
    const m = new RegExp(`CurrencyCode="${cur}"[\\s\\S]*?<ForexSelling>([\\d.]+)</ForexSelling>`).exec(xml);
    if (m) out[cur] = Number(m[1]);
  }
  if (!Object.keys(out).length) throw new Error('TCMB yanıtında kur bulunamadı.');
  return out;
}

async function refreshTcmb(user) {
  const rates = await fetchTcmb();
  const results = [];
  for (const [cur, rate] of Object.entries(rates)) results.push(await setRate(cur, rate, 'tcmb', user));
  return { ok: true, results };
}

// Gunluk otomatik guncelleme (hafta ici 15:35 sonrasi TCMB kurlari aciklanir).
let timer = null;
function start() {
  if (process.env.FX_AUTO === 'off') return;
  timer = setInterval(async () => {
    const now = new Date();
    const anyFx = await db.one('SELECT 1 AS x FROM products WHERE fx_price IS NOT NULL LIMIT 1').catch(() => null);
    if (!anyFx) return;
    const last = await db.one(`SELECT max(updated_at) AS t FROM fx_rates WHERE source = 'tcmb'`).catch(() => null);
    const stale = !last || !last.t || now - new Date(last.t) > 20 * 3600 * 1000;
    if (stale && now.getHours() >= 16) refreshTcmb(null).catch((e) => console.error('[kur]', e.message));
  }, 30 * 60 * 1000);
  timer.unref();
}

module.exports = { setRate, refreshTcmb, fetchTcmb, recompute, start };
