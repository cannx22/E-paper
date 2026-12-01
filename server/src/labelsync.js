// Gonderim motoru: urun -> etiket.
//
// Etiket (cihaz) bir urune baglidir. Motor, verilen etiketler icin:
//   1. Etiketin ekranina gore sablonu bulur (etikete ozel > bayinin ekran
//      varsayilani > merkezin ekran varsayilani > o ekrana ait ilk hazir sablon).
//      Sablon baska boyut icin yapilmissa o ekrana olceklenir.
//   2. Urun verisini sablonun dinamik alanlarina yazip panel verisini cizer.
//      Klasik 2.13" siyah-beyaz etiketler (resim modu yok) alan modunda gider.
//   3. Etikette zaten ayni goruntu varsa (son basarili gonderimin ozeti) ya da
//      ayni goruntu zaten siradaysa atlar.
//   4. Kalanlari tek bir toplu is olarak kuyruga ekler.
// Panel ("degisenleri gonder"), Excel ve ileride dis API / ERP ayni yolu kullanir.
const crypto = require('crypto');
const db = require('./db');
const R = require('./render');
const { inScope, scopeSql } = require('./permissions');
const { HttpError } = require('./routes/util');
const { resolveTarget, newCache, createBatch } = require('./routes/labels');

const MAX_DEVICES = 5000;

// Klasik 2.13" alan modu ekrani (cihaz sablonu kendisi cizer).
function isLegacyModel(m) {
  return !!m && m.colors === 'bw' && Math.max(m.width_px, m.height_px) === 250 && Math.min(m.width_px, m.height_px) <= 128;
}

function formatPrice(v) {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function hasDiscount(p) {
  return p.old_price != null && p.price != null && Number(p.old_price) > Number(p.price);
}

// Urun -> tasarim dinamik alanlari ({{urun_adi}} vb.)
function productData(p, businessName) {
  return {
    isletme: businessName || '',
    urun_adi: p.name || '',
    alt_baslik: p.subtitle || '',
    fiyat: formatPrice(p.price),
    eski_fiyat: hasDiscount(p) ? formatPrice(p.old_price) : '',
    birim: p.unit || '',
    birim_fiyat: (p.extra && p.extra.birim_fiyat) || '',
    barkod: p.barcode || '',
    alt_kod: p.code || '',
    kampanya: p.campaign_text || '',
    icerik: (p.extra && p.extra.icerik) || '',
  };
}

// Urun -> klasik 2.13" alan modu (labels.js cleanFields ile ayni anahtarlar).
function productFields(p, businessName) {
  return {
    templateID: 1,
    discountEnabled: hasDiscount(p) ? 1 : 0,
    campaignEnabled: p.campaign_text ? 1 : 0,
    business: String(businessName || '').slice(0, 100),
    name: String(p.name || '').slice(0, 100),
    subtitle: String(p.subtitle || '').slice(0, 100),
    price: formatPrice(p.price),
    oldPrice: hasDiscount(p) ? formatPrice(p.old_price) : '',
    unit: String(p.unit || '').slice(0, 100),
    bottomCode: String(p.code || '').slice(0, 100),
    campaignText: String(p.campaign_text || '').slice(0, 100),
    barcode: String(p.barcode || '').replace(/\D/g, '').slice(0, 12),
    ingredients: '',
    allergens: '',
  };
}

// Anahtar sirasindan bagimsiz karsilastirma (jsonb anahtarlari yeniden siralar).
function stable(o) {
  if (o === null || typeof o !== 'object') return JSON.stringify(o);
  if (Array.isArray(o)) return '[' + o.map(stable).join(',') + ']';
  return '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + stable(o[k])).join(',') + '}';
}

const DEVICE_SELECT = `
  SELECT dv.id, dv.name, dv.state, dv.dealer_id, dv.tenant_id, dv.branch_id, dv.gateway_id, dv.model_id, dv.product_id, dv.template_id,
         dv.needs_sync, dv.last_update_ok, dv.last_content, dv.last_image_hash,
         coalesce(tn.name, d.name) AS dealer_name,
         m.id AS m_id, m.name AS m_name, m.width_px, m.height_px, m.colors, m.rotation,
         p.id AS p_id, p.code, p.barcode, p.name AS p_name, p.subtitle, p.unit, p.price, p.old_price,
         p.campaign_text, p.extra, p.active AS p_active,
         (SELECT j.image_hash FROM update_jobs j WHERE j.serial = dv.id AND j.status IN ('queued', 'sending', 'received')
           ORDER BY j.id DESC LIMIT 1) AS pending_hash,
         (SELECT j.fields FROM update_jobs j WHERE j.serial = dv.id AND j.status IN ('queued', 'sending', 'received')
           ORDER BY j.id DESC LIMIT 1) AS pending_fields
    FROM devices dv
    JOIN dealers d ON d.id = dv.dealer_id
    LEFT JOIN tenants tn ON tn.id = dv.tenant_id
    LEFT JOIN screen_models m ON m.id = dv.model_id
    LEFT JOIN products p ON p.id = dv.product_id`;

// Kapsamdaki etiketleri secer.
//   { serials } belirli etiketler, { productIds } bu urunlere bagli etiketler,
//   { pending: true } bekleyen degisikligi (needs_sync) veya son gonderimi
//   basarisiz olan bagli etiketler.
async function selectDevices(user, sel) {
  const params = [];
  const conds = [scopeSql(user, 'dv', params), 'dv.product_id IS NOT NULL'];
  if (Array.isArray(sel.serials) && sel.serials.length) {
    params.push(sel.serials.map(String));
    conds.push(`dv.id = ANY($${params.length})`);
  }
  if (Array.isArray(sel.productIds) && sel.productIds.length) {
    params.push(sel.productIds.map(Number).filter(Number.isSafeInteger));
    conds.push(`dv.product_id = ANY($${params.length}::bigint[])`);
  }
  if (sel.pending) conds.push('(dv.needs_sync OR dv.last_update_ok IS FALSE)');
  return db.many(`${DEVICE_SELECT} WHERE ${conds.join(' AND ')} ORDER BY dv.id LIMIT ${MAX_DEVICES + 1}`, params);
}

// Etiketin sablonu: etikete ozel > bayi varsayilani > merkez varsayilani > ilk hazir sablon.
function templateResolver() {
  const designCache = new Map();
  const defaults = new Map();
  async function loadDesign(id) {
    if (!designCache.has(id)) {
      designCache.set(id, await db.one(
        `SELECT ds.id, ds.name, ds.doc, ds.version, ds.screen_model_id, ds.dealer_id, ds.tenant_id
           FROM designs ds WHERE ds.id = $1 AND NOT ds.archived`, [id]));
    }
    return designCache.get(id);
  }
  // explicitOnly: sadece etikete ozel ya da Ekran Sablonlari'nda secilmis
  // tasarim (klasik 2.13 ekranlari "ilk hazir sablon"a kendiliginden gecmez).
  async function defaultFor(dealerId, tenantId, modelId, explicitOnly) {
    const key = dealerId + ':' + tenantId + ':' + modelId + ':' + (explicitOnly ? 1 : 0);
    if (!defaults.has(key)) {
      const row = await db.one(
        `SELECT design_id FROM (
           SELECT t.design_id, 0 AS rank FROM screen_model_templates t WHERE $2::bigint IS NOT NULL AND t.tenant_id = $2 AND t.model_id = $3
           UNION ALL SELECT t.design_id, 1 FROM screen_model_templates t WHERE t.dealer_id = $1 AND t.tenant_id IS NULL AND t.model_id = $3
           UNION ALL SELECT t.design_id, 2 FROM screen_model_templates t WHERE t.dealer_id IS NULL AND t.tenant_id IS NULL AND t.model_id = $3
           UNION ALL SELECT ds.id, 3 FROM designs ds
                      WHERE NOT $4 AND ds.screen_model_id = $3 AND NOT ds.archived
                        AND (ds.dealer_id IS NULL OR (ds.dealer_id = $1 AND (ds.tenant_id IS NULL OR ds.tenant_id = $2)))
         ) x JOIN designs dd ON dd.id = x.design_id AND NOT dd.archived
         ORDER BY x.rank, x.design_id LIMIT 1`,
        [dealerId, tenantId || null, modelId, !!explicitOnly],
      );
      defaults.set(key, row ? row.design_id : null);
    }
    return defaults.get(key);
  }
  return async (dv, explicitOnly) => {
    if (dv.template_id) {
      const d = await loadDesign(dv.template_id);
      if (d && (d.dealer_id === null || (d.dealer_id === dv.dealer_id && (d.tenant_id === null || d.tenant_id === dv.tenant_id)))) return d;
    }
    const id = await defaultFor(dv.dealer_id, dv.tenant_id, dv.model_id, explicitOnly);
    return id ? loadDesign(id) : null;
  };
}

// Etiketleri gunceller. Doner: { batchId, queued, unchanged, skipped: [{serial, message}], devices }
//   opts.force: etiketteki goruntu ayni olsa da gonder
//   opts.dryRun: kuyruga ekleme, sadece ne olacagini say
//   opts.name, opts.source: toplu is adi / kaynagi
async function syncDevices(user, devices, opts = {}) {
  if (devices.length > MAX_DEVICES) {
    throw new HttpError(400, `HATA: Tek seferde en fazla ${MAX_DEVICES} etiket güncellenebilir.`);
  }
  const resolveTemplate = templateResolver();
  const renders = new Map();
  const cache = newCache();
  const items = [];
  const unchanged = [];
  const skipped = [];

  for (const dv of devices) {
    const skip = (message) => skipped.push({ serial: dv.id, message });
    try {
      if (!inScope(user, dv)) { skip('Kapsam dışında'); continue; }
      if (dv.state === 'disabled') { skip('Etiket devre dışı'); continue; }
      if (!dv.p_id) { skip('Etikete ürün bağlı değil'); continue; }
      if (dv.p_active === false) { skip('Ürün pasif'); continue; }
      if (!dv.m_id) { skip('Etiketin ekran modeli tanımlı değil'); continue; }
      const product = { code: dv.code, barcode: dv.barcode, name: dv.p_name, subtitle: dv.subtitle, unit: dv.unit,
        price: dv.price, old_price: dv.old_price, campaign_text: dv.campaign_text, extra: dv.extra };
      const model = { id: dv.m_id, name: dv.m_name, width_px: dv.width_px, height_px: dv.height_px, colors: dv.colors, rotation: dv.rotation };

      let item;
      // Klasik 2.13" siyah-beyaz: tasarim secilmisse resim modu (yeni alici
      // yazilimi gerekir), secilmemisse eskisi gibi alan modu.
      const legacy = isLegacyModel(model);
      const design = await resolveTemplate(dv, legacy);
      if (legacy && !design) {
        const fields = productFields(product, dv.dealer_name);
        const key = stable(fields);
        if (!opts.force && ((dv.last_update_ok && dv.last_content && stable(dv.last_content) === key)
            || (dv.pending_fields && stable(dv.pending_fields) === key))) { unchanged.push(dv.id); continue; }
        item = { fields };
      } else {
        if (!design) { skip(`${model.name} ekranı için şablon yok; Ürünler → Ekran Şablonları'ndan seçin`); continue; }
        const data = productData(product, dv.dealer_name);
        const rkey = `${design.id}:${design.version}:${model.id}:${stable(data)}`;
        let r = renders.get(rkey);
        if (!r) {
          try {
            r = await R.renderPanel(R.docForModel(design.doc, design.screen_model_id, model), data, model);
          } catch (err) {
            r = { error: err.message };
          }
          renders.set(rkey, r);
        }
        if (r.error) { skip(r.error); continue; }
        if (!opts.force && ((dv.last_update_ok && dv.last_image_hash === r.hash) || dv.pending_hash === r.hash)) {
          unchanged.push(dv.id);
          continue;
        }
        item = {
          fields: { design: design.name, product: product.code, ...data },
          image: r.blob, imageHash: r.hash, designId: design.id, designVersion: design.version,
        };
      }
      const target = await resolveTarget(user, dv.id, null, cache);
      items.push({ ...target, ...item });
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      skip(err.message.replace(/^HATA:\s*/, ''));
    }
  }

  const out = { batchId: null, queued: items.length, unchanged: unchanged.length, skipped, devices: devices.length, renders: renders.size };
  if (opts.dryRun) return out;

  // Islenen (kuyruga eklenen veya zaten guncel) etiketlerde bekleyen degisiklik kalmaz.
  const done = items.map((i) => i.serial).concat(unchanged);
  if (done.length) await db.query('UPDATE devices SET needs_sync = FALSE WHERE id = ANY($1)', [done]);
  if (items.length) {
    const name = opts.name || `Ürün güncellemesi (${items.length} etiket)`;
    const r = await createBatch(user, items, name, opts.source || 'product');
    out.batchId = r.batchId;
  }
  return out;
}

async function sync(user, sel, opts) {
  return syncDevices(user, await selectDevices(user, sel), opts);
}

// Urunu degisen / eslestirmesi degisen etiketleri "bekleyen" olarak isaretle.
async function markProducts(client, productIds) {
  if (!productIds.length) return;
  await client.query('UPDATE devices SET needs_sync = TRUE WHERE product_id = ANY($1::bigint[])', [productIds]);
}

module.exports = { sync, syncDevices, selectDevices, markProducts, productData, productFields, formatPrice, isLegacyModel, stable, hash: (b) => crypto.createHash('sha256').update(b).digest('hex') };
