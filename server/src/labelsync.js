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

function trDate(d) {
  if (!d) return '';
  const s = d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : s;
}
const CURRENCY_SIGN = { TRY: '₺', USD: '$', EUR: '€', GBP: '£' };

// Urun -> tasarim dinamik alanlari ({{urun_adi}} vb.). p: urun satiri (fiyat
// alanlari etiketin subesine gore gecerli fiyatla degistirilmis olabilir).
// ctx: { branchName, zonePath, lowest30 }
function productData(p, businessName, ctx = {}) {
  const pricing = require('./pricing');
  const price = p.price != null ? Number(p.price) : null;
  const disc = hasDiscount(p);
  const whole = price != null ? Math.floor(price) : null;
  const custom = {};
  for (const [k, v] of Object.entries(p.custom_fields || {})) {
    custom['ozel_' + k] = typeof v === 'boolean' ? (v ? 'Evet' : 'Hayır') : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? trDate(v) : String(v);
  }
  const names = p.names || {};
  return {
    isletme: businessName || '',
    urun_adi: p.name || '',
    alt_baslik: p.subtitle || '',
    fiyat: formatPrice(p.price),
    eski_fiyat: disc ? formatPrice(p.old_price) : '',
    birim: p.unit || '',
    birim_fiyat: pricing.unitPriceText(p.price, p.unit_qty, p.unit_base, p.currency) || (p.extra && p.extra.birim_fiyat) || '',
    barkod: p.barcode || '',
    alt_kod: p.code || '',
    kampanya: p.campaign_text || '',
    icerik: (p.extra && p.extra.icerik) || '',
    kisa_ad: p.short_name || '',
    urun_adi_en: names.en || '',
    urun_adi_ar: names.ar || '',
    urun_adi_ru: names.ru || '',
    marka: p.brand || '',
    uretici: p.manufacturer || '',
    kategori: p.category || '',
    reyon: p.department || '',
    plu: p.plu || '',
    fiyat_tam: whole != null ? whole.toLocaleString('tr-TR') : '',
    fiyat_kurus: price != null ? String(Math.round((price - whole) * 100)).padStart(2, '0') : '',
    para_birimi: CURRENCY_SIGN[p.currency || 'TRY'] || p.currency || '',
    uye_fiyat: formatPrice(p.member_price),
    kampanya_fiyat: formatPrice(p.campaign_price),
    coklu_alim: p.multi_buy || '',
    indirim_yuzde: disc ? '%' + Math.round((1 - Number(p.price) / Number(p.old_price)) * 100) : '',
    son30_en_dusuk: disc && ctx.lowest30 != null ? formatPrice(ctx.lowest30) : '',
    kdv: p.vat_rate != null ? '%' + Number(p.vat_rate).toLocaleString('tr-TR') : '',
    mensei: p.origin || '',
    uretim_tarihi: trDate(p.production_date),
    skt: trDate(p.expiry_date),
    parti_no: p.lot_no || '',
    hks_kunye: p.hks_tag || '',
    uretici_sicil: p.producer_reg || '',
    hal_bilgisi: p.hal_info || '',
    stok: p.stock_qty != null ? Number(p.stock_qty).toLocaleString('tr-TR') : '',
    qr: p.qr_content || '',
    alerjen: p.allergens || '',
    besin: p.nutrition || '',
    taksit: p.installment || '',
    garanti: p.warranty || '',
    teknik: p.specs || '',
    sube: ctx.branchName || '',
    raf: ctx.zonePath || '',
    ...custom,
  };
}

// Coklu urun (slot) etiketi: slot N urununun alanlari "_N" sonekiyle
// ({{urun_adi_2}}, {{fiyat_2}} ...) tasarima eklenir. Fiyat her slot icin
// etiketin subesine gore cozulur.
function slotData(dv, levels, lows) {
  const pricing = require('./pricing');
  const out = {};
  for (const s of dv.slot_rows || []) {
    const row = s.row;
    const eff = pricing.resolvePrice(row, levels.get(row.id) || [], { branchId: dv.branch_id, regionId: dv.region_id, listCode: dv.price_list_code });
    const d = productData({ ...row, price: eff.price, old_price: eff.oldPrice }, '', { lowest30: lows.get(row.id) });
    for (const [k, v] of Object.entries(d)) if (k !== 'isletme' && k !== 'sube' && k !== 'raf') out[k + '_' + s.slot] = v;
  }
  return out;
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
         dv.needs_sync, dv.last_update_ok, dv.last_content, dv.last_image_hash, dv.page_hashes,
         coalesce(tn.name, d.name) AS dealer_name,
         m.id AS m_id, m.name AS m_name, m.width_px, m.height_px, m.colors, m.rotation,
         p.id AS p_id, p.active AS p_active, to_jsonb(p) - 'image' AS product_row,
         b.name AS branch_name, b.region_id, b.price_list_code, z.name AS zone_name,
         (SELECT j.image_hash FROM update_jobs j WHERE j.serial = dv.id AND j.page = 1 AND j.status IN ('queued', 'sending', 'received')
           ORDER BY j.id DESC LIMIT 1) AS pending_hash,
         (SELECT jsonb_object_agg(j.page::text, j.image_hash) FROM update_jobs j WHERE j.serial = dv.id AND j.page > 1
             AND j.status IN ('queued', 'sending', 'received')) AS pending_page_hashes,
         (SELECT jsonb_agg(jsonb_build_object('slot', x.slot, 'row', to_jsonb(xp) - 'image') ORDER BY x.slot)
            FROM device_products x JOIN products xp ON xp.id = x.product_id WHERE x.device_id = dv.id) AS slot_rows,
         (SELECT jsonb_agg(jsonb_build_object('page', pg.page, 'templateId', pg.template_id) ORDER BY pg.page)
            FROM device_pages pg WHERE pg.device_id = dv.id AND pg.page > 1 AND pg.template_id IS NOT NULL) AS extra_pages,
         (SELECT j.fields FROM update_jobs j WHERE j.serial = dv.id AND j.status IN ('queued', 'sending', 'received')
           ORDER BY j.id DESC LIMIT 1) AS pending_fields
    FROM devices dv
    JOIN dealers d ON d.id = dv.dealer_id
    LEFT JOIN tenants tn ON tn.id = dv.tenant_id
    LEFT JOIN screen_models m ON m.id = dv.model_id
    LEFT JOIN products p ON p.id = dv.product_id
    LEFT JOIN branches b ON b.id = dv.branch_id
    LEFT JOIN zones z ON z.id = dv.zone_id`;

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
    conds.push(`(dv.product_id = ANY($${params.length}::bigint[])
                 OR EXISTS (SELECT 1 FROM device_products x WHERE x.device_id = dv.id AND x.product_id = ANY($${params.length}::bigint[])))`);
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
  const resolve = async (dv, explicitOnly) => {
    if (dv.template_id) {
      const d = await loadDesign(dv.template_id);
      if (d && (d.dealer_id === null || (d.dealer_id === dv.dealer_id && (d.tenant_id === null || d.tenant_id === dv.tenant_id)))) return d;
    }
    const id = await defaultFor(dv.dealer_id, dv.tenant_id, dv.model_id, explicitOnly);
    return id ? loadDesign(id) : null;
  };
  // Ek sayfa sablonu (device_pages): ayni sahiplik kurali.
  resolve.page = async (dv, templateId) => {
    const d = await loadDesign(templateId);
    return d && (d.dealer_id === null || (d.dealer_id === dv.dealer_id && (d.tenant_id === null || d.tenant_id === dv.tenant_id))) ? d : null;
  };
  return resolve;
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
  // Seviyeli fiyatlar ve "son 30 gun en dusuk" tek seferde yuklenir.
  const pricing = require('./pricing');
  const pids = [...new Set(devices.flatMap((d) => [d.p_id, ...(d.slot_rows || []).map((x) => x.row.id)]).filter(Boolean))];
  const levels = await pricing.pricesFor(pids);
  const lows = await pricing.lowest30(pids);

  for (const dv of devices) {
    const skip = (message) => skipped.push({ serial: dv.id, message });
    try {
      if (!inScope(user, dv)) { skip('Kapsam dışında'); continue; }
      if (dv.state === 'disabled') { skip('Etiket devre dışı'); continue; }
      if (!dv.p_id) { skip('Etikete ürün bağlı değil'); continue; }
      if (dv.p_active === false) { skip('Ürün pasif'); continue; }
      if (dv.product_row && dv.product_row.status === 'removed') { skip('Ürün raftan kaldırıldı'); continue; }
      if (!dv.m_id) { skip('Etiketin ekran modeli tanımlı değil'); continue; }
      // Etiketin subesinde gecerli fiyat: sube > bolge > firma listesi > urun.
      const eff = pricing.resolvePrice(dv.product_row, levels.get(dv.p_id) || [], { branchId: dv.branch_id, regionId: dv.region_id, listCode: dv.price_list_code });
      const product = { ...dv.product_row, price: eff.price, old_price: eff.oldPrice, stock_qty: eff.stock != null ? eff.stock : dv.product_row.stock_qty };
      const dataCtx = { branchName: dv.branch_name, zonePath: dv.zone_name, lowest30: lows.get(dv.p_id) };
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
        const data = productData(product, dv.dealer_name, dataCtx);
        Object.assign(data, slotData(dv, levels, lows));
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
          if (!(dv.extra_pages || []).length) { unchanged.push(dv.id); continue; }
        } else item = {
          fields: { design: design.name, product: product.code, ...data },
          image: r.blob, imageHash: r.hash, designId: design.id, designVersion: design.version,
        };
      }
      const target = await resolveTarget(user, dv.id, null, cache);
      const before = items.length;
      if (item) items.push({ ...target, ...item });
      // Cok sayfali etiket: her ek sayfa ayri bir is (page) olarak gider.
      if (!legacy || design) {
        const data = { ...productData(product, dv.dealer_name, dataCtx), ...slotData(dv, levels, lows) };
        for (const pg of dv.extra_pages || []) {
          const pd = await resolveTemplate.page(dv, pg.templateId);
          if (!pd) { skip(`Sayfa ${pg.page} şablonu bulunamadı`); continue; }
          const pkey = `${pd.id}:${pd.version}:${model.id}:${stable(data)}`;
          let pr = renders.get(pkey);
          if (!pr) {
            try { pr = await R.renderPanel(R.docForModel(pd.doc, pd.screen_model_id, model), data, model); } catch (err) { pr = { error: err.message }; }
            renders.set(pkey, pr);
          }
          if (pr.error) { skip(`Sayfa ${pg.page}: ${pr.error}`); continue; }
          const sent = (dv.page_hashes || {})[String(pg.page)];
          const pend = (dv.pending_page_hashes || {})[String(pg.page)];
          if (!opts.force && (sent === pr.hash || pend === pr.hash)) continue;
          // Sayfa numarasi resim basligindaki flags baytinda (bit 0-2 = sayfa - 1).
          const blob = Buffer.from(pr.blob);
          blob[3] = (blob[3] & 0xf8) | ((pg.page - 1) & 0x07);
          items.push({ ...target, page: pg.page, fields: { design: pd.name, product: product.code, page: pg.page }, image: blob, imageHash: pr.hash, designId: pd.id, designVersion: pd.version });
        }
      }
      if (items.length === before) unchanged.push(dv.id);
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      skip(err.message.replace(/^HATA:\s*/, ''));
    }
  }

  const out = { batchId: null, queued: items.length, unchanged: unchanged.length, skipped, devices: devices.length, renders: renders.size };
  if (opts.dryRun) return out;

  // Islenen (kuyruga eklenen veya zaten guncel) etiketlerde bekleyen degisiklik kalmaz.
  const done = [...new Set(items.map((i) => i.serial).concat(unchanged))];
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
  await client.query(`UPDATE devices SET needs_sync = TRUE WHERE product_id = ANY($1::bigint[])
                         OR id IN (SELECT device_id FROM device_products WHERE product_id = ANY($1::bigint[]))`, [productIds]);
}

module.exports = { sync, syncDevices, selectDevices, markProducts, productData, productFields, formatPrice, isLegacyModel, stable, hash: (b) => crypto.createHash('sha256').update(b).digest('hex') };
