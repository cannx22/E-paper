// Etiket tasarimlari: kutuphane (merkez + bayi), editor kaydi, surum gecmisi,
// baska ekran boyutuna kopyalama, sunucuda PNG cizimi.
//
// Gorunurluk: merkez kutuphanesi (dealer_id NULL) herkese; bayi tasarimi
// sadece o bayiye (merkez hepsini gorur). Duzenleme: merkez kutuphanesini
// sadece merkezi yonetici, bayi tasarimini o bayinin yoneticileri.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const { can, isCentral } = require('../permissions');
const { fail, parseId, optionalId, cleanName, HttpError } = require('./util');
const R = require('../render');
const { resolveTarget, newCache, sendSingle, createBatch } = require('./labels');
const { SERIAL_RE, normalizeSerial, IMPORT_MAX_ROWS } = require('./devices');

// Resim gonderimi daha uzun surer (WebSocket aktarimi + yuzlerce nRF paketi).
const SINGLE_IMAGE_WAIT_MS = 60000;

const api = express.Router();
const requireView = auth.requireApi('design.view');
const CATEGORIES = ['market', 'manav', 'eczane', 'kasap', 'otel', 'restoran', 'toplanti', 'depo', 'genel'];
const MAX_VERSIONS = 50;

// Sahiplik: dealer_id NULL = merkez kutuphanesi; dealer_id + tenant_id NULL =
// bayinin musterilerine dagittigi sablon; tenant_id = firmanin kendi tasarimi.
function canEdit(user, d, action = 'design.edit') {
  if (!can(user, action)) return false;
  if (user.role === 'super_admin') return true;
  if (d.dealer_id === null) return false;
  if (Number(d.dealer_id) !== Number(user.dealer_id)) return false;
  if (d.tenant_id === null) return !user.tenant_id;
  return !user.tenant_id || Number(d.tenant_id) === Number(user.tenant_id);
}

function listView(d, user) {
  return {
    id: d.id, name: d.name, category: d.category, description: d.description,
    scope: d.tenant_id ? 'tenant' : d.dealer_id ? 'dealer' : 'global', dealerId: d.dealer_id, dealerName: d.dealer_name || null,
    tenantId: d.tenant_id || null, tenantName: d.tenant_name || null, status: d.status || 'published',
    screenModelId: d.screen_model_id, modelName: d.model_name, modelCode: d.model_code,
    width: d.width_px, height: d.height_px, colors: d.colors,
    thumbnail: d.thumbnail, version: d.version, updatedAt: d.updated_at, updatedBy: d.updated_by_name || null,
    elementCount: d.element_count, editable: canEdit(user, d),
  };
}

const LIST_SELECT = `
  SELECT ds.id, ds.name, ds.category, ds.description, ds.dealer_id, ds.tenant_id, ds.screen_model_id, ds.thumbnail, ds.version, ds.updated_at,
         jsonb_array_length(ds.doc->'elements') AS element_count,
         m.name AS model_name, m.code AS model_code, m.width_px, m.height_px, m.colors,
         d.name AS dealer_name, tn.name AS tenant_name, coalesce(u.full_name, u.email, u.username) AS updated_by_name
    FROM designs ds
    JOIN screen_models m ON m.id = ds.screen_model_id
    LEFT JOIN dealers d ON d.id = ds.dealer_id
    LEFT JOIN tenants tn ON tn.id = ds.tenant_id
    LEFT JOIN users u ON u.id = ds.updated_by`;

function visibleSql(user, params) {
  if (isCentral(user)) return 'TRUE';
  params.push(user.dealer_id);
  const d = params.length;
  if (!user.tenant_id) return `(ds.dealer_id IS NULL OR ds.dealer_id = $${d})`;
  params.push(user.tenant_id);
  return `(ds.dealer_id IS NULL OR (ds.dealer_id = $${d} AND (ds.tenant_id IS NULL OR ds.tenant_id = $${params.length})))`;
}

async function loadDesign(req, forEdit) {
  const id = parseId(req.params.id);
  const params = [id];
  const d = id && await db.one(`${LIST_SELECT.replace('ds.thumbnail,', 'ds.thumbnail, ds.doc,')} WHERE ds.id = $1 AND NOT ds.archived AND ${visibleSql(req.user, params)}`, params);
  if (!d) fail(404, 'Tasarım bulunamadı.');
  const action = forEdit === true ? 'design.edit' : forEdit;
  if (forEdit && !canEdit(req.user, d, action)) fail(403, d.dealer_id ? 'Bu tasarımı düzenleme yetkiniz yok.' : 'Merkez kütüphanesindeki tasarımları sadece merkezi yönetici düzenleyebilir. Kopyalayıp kendi tasarımınız olarak düzenleyebilirsiniz.');
  return d;
}

async function loadModel(id) {
  const m = await db.one('SELECT * FROM screen_models WHERE id = $1', [id]);
  if (!m) fail(400, 'Ekran modeli bulunamadı.');
  return m;
}

// Belgeyi modele uydurur (boyut/renk) ve dogrular.
function normalizeDoc(doc, model) {
  const out = doc && typeof doc === 'object' ? doc : R.DesignRender.emptyDoc(model);
  out.version = 1;
  out.width = model.width_px;
  out.height = model.height_px;
  out.colors = model.colors;
  const err = R.DesignRender.validate(out);
  if (err) fail(400, err);
  return out;
}

function thumb(v) {
  if (!v) return null;
  const s = String(v);
  if (!/^data:image\/png;base64,/.test(s) || s.length > 300000) fail(400, 'Önizleme görseli geçersiz.');
  return s;
}

// Hedef sahip: merkez icin istekten (bos = merkez kutuphanesi); bayi
// kullanicisi icin kendi bayisi (tenantId verilirse o firmaya, verilmezse
// musterilerine paylasilan bayi sablonu); firma kullanicisi icin kendi firmasi.
async function targetOwner(user, body) {
  if (user.tenant_id) return { dealerId: user.dealer_id, tenantId: user.tenant_id };
  let dealerId = user.role === 'super_admin' ? optionalId(body.dealerId, 'Bayi') : user.dealer_id;
  const tenantId = optionalId(body.tenantId, 'Firma');
  if (tenantId) {
    const t = await db.one('SELECT dealer_id FROM tenants WHERE id = $1', [tenantId]);
    if (!t || (dealerId && Number(t.dealer_id) !== Number(dealerId)) || (!isCentral(user) && Number(t.dealer_id) !== Number(user.dealer_id))) fail(400, 'Firma bulunamadı.');
    dealerId = t.dealer_id;
  }
  return { dealerId, tenantId };
}

api.get('/designs', requireView, async (req, res) => {
  const params = [];
  const conds = ['NOT ds.archived', visibleSql(req.user, params)];
  const modelId = optionalId(req.query.modelId, 'Model');
  if (modelId) { params.push(modelId); conds.push(`ds.screen_model_id = $${params.length}`); }
  if (CATEGORIES.includes(req.query.category)) { params.push(req.query.category); conds.push(`ds.category = $${params.length}`); }
  if (req.query.scope === 'global') conds.push('ds.dealer_id IS NULL');
  if (req.query.scope === 'dealer') conds.push('ds.dealer_id IS NOT NULL AND ds.tenant_id IS NULL');
  if (req.query.scope === 'tenant') conds.push('ds.tenant_id IS NOT NULL');
  if (req.query.scope === 'own') conds.push('ds.dealer_id IS NOT NULL');
  const tenantFilter = optionalId(req.query.tenantId, 'Firma');
  if (tenantFilter) { params.push(tenantFilter); conds.push(`(ds.tenant_id = $${params.length} OR ds.tenant_id IS NULL)`); }
  if (req.query.q) { params.push('%' + String(req.query.q).toLowerCase() + '%'); conds.push(`lower(ds.name) LIKE $${params.length}`); }
  const rows = await db.many(`${LIST_SELECT} WHERE ${conds.join(' AND ')} ORDER BY ds.dealer_id NULLS FIRST, ds.updated_at DESC LIMIT 500`, params);
  res.json(rows.map((d) => listView(d, req.user)));
});

api.get('/designs/:id', requireView, async (req, res) => {
  const d = await loadDesign(req, false);
  res.json({ ...listView(d, req.user), doc: d.doc });
});

// Olusturma: bos, verilen belgeyle veya baska bir tasarimdan (fromDesignId) kopya.
api.post('/designs', auth.requireApi('design.create'), async (req, res) => {
  const user = req.user;
  const b = req.body || {};
  const name = cleanName(b.name, 'Tasarım adı', 120);
  const category = CATEGORIES.includes(b.category) ? b.category : 'genel';
  const model = await loadModel(optionalId(b.screenModelId, 'Ekran modeli'));
  const { dealerId, tenantId } = await targetOwner(user, b);
  let doc = b.doc;
  if (b.fromDesignId) {
    const params = [parseId(b.fromDesignId)];
    const src = await db.one(`SELECT ds.doc FROM designs ds WHERE ds.id = $1 AND NOT ds.archived AND ${visibleSql(user, params)}`, params);
    if (!src) fail(404, 'Kopyalanacak tasarım bulunamadı.');
    doc = R.DesignRender.scaleDoc(src.doc, model.width_px, model.height_px, model.colors);
  }
  doc = normalizeDoc(doc, model);
  const row = await db.one(
    `INSERT INTO designs (dealer_id, tenant_id, name, category, description, screen_model_id, doc, thumbnail, created_by, updated_by)
     VALUES ($1, $9, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id`,
    [dealerId, name, category, String(b.description || '').slice(0, 500) || null, model.id, JSON.stringify(doc), thumb(b.thumbnail), user.id, tenantId],
  );
  await audit.log(user, 'design.created', { entityType: 'design', entityId: row.id, dealerId, tenantId, branchId: null, message: `${name} (${model.name})` });
  res.json({ id: row.id });
});

// Kaydetme: onceki surum gecmise yazilir.
api.post('/designs/:id', auth.requireApi('design.edit'), async (req, res) => {
  const user = req.user;
  const d = await loadDesign(req, true);
  const b = req.body || {};
  const model = await loadModel(d.screen_model_id);
  const name = b.name !== undefined ? cleanName(b.name, 'Tasarım adı', 120) : d.name;
  const category = CATEGORIES.includes(b.category) ? b.category : d.category;
  const description = b.description !== undefined ? (String(b.description).slice(0, 500) || null) : d.description;
  const doc = b.doc !== undefined ? normalizeDoc(b.doc, model) : d.doc;
  const docChanged = b.doc !== undefined && JSON.stringify(doc) !== JSON.stringify(d.doc);
  const updated = await db.tx(async (c) => {
    if (docChanged) {
      await c.query('INSERT INTO design_versions (design_id, version, doc, created_by, username) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
        [d.id, d.version, JSON.stringify(d.doc), user.id, user.username]);
      await c.query(`DELETE FROM design_versions WHERE design_id = $1 AND version <= $2`, [d.id, d.version - MAX_VERSIONS]);
    }
    return (await c.query(
      `UPDATE designs SET name = $2, category = $3, description = $4, doc = $5, thumbnail = COALESCE($6, thumbnail),
                          version = version + $7, updated_by = $8, updated_at = now()
        WHERE id = $1 RETURNING version, updated_at`,
      [d.id, name, category, description, JSON.stringify(doc), thumb(b.thumbnail), docChanged ? 1 : 0, user.id],
    )).rows[0];
  });
  await audit.log(user, 'design.updated', { entityType: 'design', entityId: d.id, dealerId: d.dealer_id, tenantId: d.tenant_id, branchId: null, message: `${name} v${updated.version}` });
  res.json({ ok: true, version: updated.version, updatedAt: updated.updated_at });
});

// Kopyala (istege bagli baska ekran boyutuna olcekleyerek, merkezden bayiye vb.)
api.post('/designs/:id/duplicate', auth.requireApi('design.create'), async (req, res) => {
  const user = req.user;
  const d = await loadDesign(req, false);
  const b = req.body || {};
  const model = await loadModel(optionalId(b.screenModelId, 'Ekran modeli') || d.screen_model_id);
  const { dealerId, tenantId } = await targetOwner(user, b);
  const name = cleanName(b.name || `${d.name} (kopya)`, 'Tasarım adı', 120);
  const doc = normalizeDoc(model.id === d.screen_model_id ? d.doc : R.DesignRender.scaleDoc(d.doc, model.width_px, model.height_px, model.colors), model);
  const row = await db.one(
    `INSERT INTO designs (dealer_id, tenant_id, name, category, description, screen_model_id, doc, thumbnail, created_by, updated_by)
     VALUES ($1, $9, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id`,
    [dealerId, name, d.category, d.description, model.id, JSON.stringify(doc), model.id === d.screen_model_id ? d.thumbnail : null, user.id, tenantId],
  );
  await audit.log(user, 'design.created', { entityType: 'design', entityId: row.id, dealerId, tenantId, branchId: null, message: `${name} (${d.name} tasarımından kopya)` });
  res.json({ id: row.id, scaled: model.id !== d.screen_model_id });
});

api.delete('/designs/:id', auth.requireApi('design.delete'), async (req, res) => {
  const d = await loadDesign(req, 'design.delete');
  await db.query('UPDATE designs SET archived = TRUE, updated_at = now(), updated_by = $2 WHERE id = $1', [d.id, req.user.id]);
  await audit.log(req.user, 'design.deleted', { entityType: 'design', entityId: d.id, dealerId: d.dealer_id, tenantId: d.tenant_id, branchId: null, message: d.name });
  res.json({ ok: true });
});

api.get('/designs/:id/versions', requireView, async (req, res) => {
  const d = await loadDesign(req, false);
  const rows = await db.many('SELECT version, username, created_at FROM design_versions WHERE design_id = $1 ORDER BY version DESC', [d.id]);
  res.json(rows);
});

api.post('/designs/:id/versions/:version/restore', auth.requireApi('design.edit'), async (req, res) => {
  const d = await loadDesign(req, true);
  const v = await db.one('SELECT doc FROM design_versions WHERE design_id = $1 AND version = $2', [d.id, parseInt(req.params.version, 10)]);
  if (!v) fail(404, 'Sürüm bulunamadı.');
  // Geri yukleme de yeni bir kayit gibi davranir (mevcut hali gecmise yazilir).
  const model = await loadModel(d.screen_model_id);
  const doc = normalizeDoc(v.doc, model);
  await db.tx(async (c) => {
    await c.query('INSERT INTO design_versions (design_id, version, doc, created_by, username) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
      [d.id, d.version, JSON.stringify(d.doc), req.user.id, req.user.username]);
    await c.query('UPDATE designs SET doc = $2, thumbnail = NULL, version = version + 1, updated_by = $3, updated_at = now() WHERE id = $1', [d.id, JSON.stringify(doc), req.user.id]);
  });
  await audit.log(req.user, 'design.restored', { entityType: 'design', entityId: d.id, dealerId: d.dealer_id, tenantId: d.tenant_id, branchId: null, message: `v${req.params.version} geri yüklendi` });
  res.json({ ok: true });
});

// Sunucuda cizim (PNG). Kayitli tasarim: ornek veya ?data=<json> ile.
api.get('/designs/:id/render.png', requireView, async (req, res) => {
  const d = await loadDesign(req, false);
  let data = R.DesignRender.sampleData();
  if (req.query.data) { try { data = { ...data, ...JSON.parse(req.query.data) }; } catch { fail(400, 'Veri geçersiz.'); } }
  const scale = Math.min(Math.max(parseInt(req.query.scale, 10) || 1, 1), 6);
  const png = await R.renderPng(d.doc, data, { scale });
  res.type('image/png').setHeader('Content-Disposition', `inline; filename="tasarim-${d.id}.png"`);
  res.send(png);
});

// Kaydedilmemis belgeyi sunucuda ciz (editorde "PNG indir").
api.post('/designs-render', requireView, async (req, res) => {
  const doc = req.body && req.body.doc;
  const err = R.DesignRender.validate(doc);
  if (err) fail(400, err);
  const scale = Math.min(Math.max(parseInt(req.body.scale, 10) || 1, 1), 6);
  const png = await R.renderPng(doc, { ...R.DesignRender.sampleData(), ...(req.body.data || {}) }, { scale });
  res.type('image/png').send(png);
});

// ---- Resim modu: tasarimi etikete gonderme ----
// Tasarima doldurulacak veri: sadece bilinen dinamik alanlar, metin.
function cleanData(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const f of R.DesignRender.FIELDS) {
    if (!f.auto && raw[f.key] != null) out[f.key] = String(raw[f.key]).slice(0, 500);
  }
  return out;
}

// Tasarim baska bir ekran modeline gidiyorsa belge o ekrana olceklenir
// ("Kopyala / baska boyuta" ile ayni olcekleme). Kayitli tasarim degismez.
function docForModel(d, model) {
  return R.docForModel(d.doc, d.screen_model_id, model);
}

// model: hedef ekran (bos = tasarimin kendi ekrani).
async function renderForSend(d, data, model) {
  const m = model || await loadModel(d.screen_model_id);
  try {
    const scaled = String(m.id) !== String(d.screen_model_id);
    return { model: m, scaled, ...(await R.renderPanel(docForModel(d, m), data, m)) };
  } catch (err) {
    fail(400, err.message);
  }
}

// Etikete gidecek goruntunun onizlemesi + boyut/paket bilgisi. Goruntu,
// gonderilecek panel verisinden geri acilarak uretilir.
//   { data, screenModelId? }  screenModelId: hedef ekran (farkliysa olceklenir)
api.post('/designs/:id/panel-preview', requireView, async (req, res) => {
  const d = await loadDesign(req, false);
  const b = req.body || {};
  const data = { ...R.DesignRender.sampleData(), ...cleanData(b.data) };
  const targetId = optionalId(b.screenModelId, 'Ekran modeli');
  const r = await renderForSend(d, data, targetId ? await loadModel(targetId) : null);
  const png = await R.blobToPng(r.blob, r.model);
  res.json({
    png: 'data:image/png;base64,' + Buffer.from(png).toString('base64'),
    stats: r.stats, rotation: r.model.rotation || 0, colors: r.model.colors,
    scaled: r.scaled, modelName: r.model.name, designModelName: d.model_name,
  });
});

// Gomulu yazilim testi icin: gateway'e gidecek blob'u (?type=blob) veya acilmis
// panel verisini (?type=raw) dosya olarak indirir. ?data=<json> ile alan verisi.
api.get('/designs/:id/panel-blob', requireView, async (req, res) => {
  const d = await loadDesign(req, false);
  let data = R.DesignRender.sampleData();
  if (req.query.data) { try { data = { ...data, ...cleanData(JSON.parse(req.query.data)) }; } catch { fail(400, 'Veri geçersiz.'); } }
  const r = await renderForSend(d, data);
  const raw = req.query.type === 'raw';
  const body = raw ? R.EPD.decodeBlob(r.blob).raw : r.blob;
  res.type('application/octet-stream')
    .setHeader('Content-Disposition', `attachment; filename="tasarim-${d.id}.${raw ? 'raw' : 'blob'}"`);
  res.send(body);
});

// Tasarimi cihazlara gonderir.
//   { serials: ['12345678', ...], data: { fiyat: '...' }, gatewayId?, name?, screenModelId? }
// Her cihaza kendi ekran modeline gore cizilmis goruntu gider: cihazin ekrani
// tasarimdan farkliysa tasarim o ekrana otomatik olceklenir. Ekran modeli
// tanimsiz cihazlarda screenModelId (yoksa tasarimin ekrani) kullanilir.
// Tek cihaz: oncelikli gonderim, ilk denemenin sonucu metin olarak doner
// (/api/send ile ayni). Birden cok cihaz: toplu is ({ batchId, queued, skipped }).
api.post('/designs/:id/send', auth.requireApi('label.send'), async (req, res) => {
  const d = await loadDesign(req, false);
  const b = req.body || {};
  const serials = [...new Set((Array.isArray(b.serials) ? b.serials : [b.serial]).map(normalizeSerial).filter(Boolean))];
  if (!serials.length) fail(400, 'Gönderilecek cihaz seçilmedi.');
  if (serials.length > IMPORT_MAX_ROWS) fail(400, `Tek seferde en fazla ${IMPORT_MAX_ROWS} cihaza gönderilebilir.`);
  const fallbackModelId = optionalId(b.screenModelId, 'Ekran modeli') || d.screen_model_id;

  const deviceModels = new Map((await db.many(
    'SELECT dv.id, dv.model_id FROM devices dv WHERE dv.id = ANY($1)',
    [serials],
  )).map((r) => [r.id, r.model_id]));
  const cache = newCache();
  const valid = [];
  const skipped = [];
  for (const serial of serials) {
    try {
      if (!SERIAL_RE.test(serial)) fail(400, 'Seri numarası 8 haneli olmalı.');
      const target = await resolveTarget(req.user, serial, b.gatewayId, cache);
      valid.push({ target, modelId: String(deviceModels.get(serial) || fallbackModelId) });
    } catch (err) {
      if (!(err instanceof HttpError) || serials.length === 1) throw err;
      skipped.push({ serial, message: err.message.replace(/^HATA:\s*/, '') });
    }
  }
  if (!valid.length) return res.status(400).json({ batchId: null, queued: 0, skipped });

  // Ekran modeli basina bir kez cizilir.
  const data = cleanData(b.data);
  const renders = new Map();
  for (const v of valid) {
    if (!renders.has(v.modelId)) renders.set(v.modelId, await renderForSend(d, data, await loadModel(v.modelId)));
  }
  const items = valid.map(({ target, modelId }) => {
    const r = renders.get(modelId);
    return {
      ...target, fields: { design: d.name, ...data },
      image: r.blob, imageHash: r.hash, designId: d.id, designVersion: d.version,
    };
  });
  if (serials.length === 1) return sendSingle(res, items[0], req.user, SINGLE_IMAGE_WAIT_MS);
  const name = String(b.name || '').trim().slice(0, 120) || `${d.name} → ${valid.length} cihaz`;
  const out = await createBatch(req.user, items, name, 'bulk');
  res.json({ ...out, skipped, stats: renders.values().next().value.stats });
});

// Tarayicidaki onizleme icin QR matrisi (sunucuyla ayni kodlama).
api.get('/qr-matrix', requireView, (req, res) => {
  const text = String(req.query.text || '');
  if (!text) fail(400, 'Metin boş.');
  const m = R.qrMatrix(text);
  res.json({ size: m.size, modules: m.modules.map((v) => (v ? 1 : 0)).join('') });
});

module.exports = { api };
