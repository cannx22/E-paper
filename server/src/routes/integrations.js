// ERP baglayicilari (entegrasyonlar) ve demo kurulumu.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const secrets = require('../secrets');
const P = require('../permissions');
const adapters = require('../integrations/adapters');
const engine = require('../integrations');
const demo = require('../integrations/demo');
const { fail, optionalId, cleanName } = require('./util');

const api = express.Router();
const requireView = auth.requireApi('integration.view');
const requireManage = auth.requireApi('integration.manage');

function visible(user, it) {
  return it && P.inScope(user, { dealer_id: it.dealer_id, tenant_id: it.tenant_id, branch_id: null })
    && (!P.allowedBranches(user) || P.isCentral(user) || !!user.tenant_id);
}

function view(it) {
  return {
    id: it.id, tenantId: it.tenant_id, tenantName: it.tenant_name, name: it.name, type: it.type, typeLabel: adapters.TYPE_LABELS[it.type] || it.type,
    config: adapters.publicConfig(it.config), scheduleMinutes: it.schedule_minutes, syncProducts: it.sync_products, syncPrices: it.sync_prices,
    syncStock: it.sync_stock, createProducts: it.create_products, autoSend: it.auto_send, active: it.active, running: it.running,
    nextRunAt: it.next_run_at, lastRunAt: it.last_run_at, lastStatus: it.last_status, lastMessage: it.last_message, createdAt: it.created_at,
  };
}

function runView(r, full) {
  const out = {
    id: r.id, integrationId: r.integration_id, trigger: r.trigger, status: r.status, stats: r.stats, message: r.message, batchId: r.batch_id,
    username: r.username, startedAt: r.started_at, finishedAt: r.finished_at, changeCount: Array.isArray(r.changes) ? r.changes.length : 0,
    errorCount: Array.isArray(r.errors) ? r.errors.length : 0,
  };
  if (full) { out.changes = r.changes; out.errors = r.errors; }
  return out;
}

async function load(req, idRaw) {
  const id = optionalId(idRaw, 'Bağlayıcı');
  const it = id && await db.one('SELECT i.*, t.name AS tenant_name FROM integrations i JOIN tenants t ON t.id = i.tenant_id WHERE i.id = $1', [id]);
  if (!it || !visible(req.user, it)) fail(404, 'Bağlayıcı bulunamadı.');
  return it;
}

// Govdeden yapilandirma
function input(b, current) {
  const type = current ? current.type : String(b.type || '');
  if (!adapters.TYPE_LABELS[type]) fail(400, 'Geçersiz bağlayıcı türü.');
  const out = { type };
  if (b.name !== undefined || !current) out.name = cleanName(b.name || adapters.TYPE_LABELS[type], 'Ad', 80);
  if (b.scheduleMinutes !== undefined) {
    const m = b.scheduleMinutes === '' || b.scheduleMinutes === null ? null : parseInt(b.scheduleMinutes, 10);
    if (m !== null && !(m >= 1 && m <= 10080)) fail(400, 'Zamanlama 1 dakika ile 7 gün arasında olmalı.');
    out.schedule_minutes = type === 'push' ? null : m;
  }
  for (const [k, col] of [['syncProducts', 'sync_products'], ['syncPrices', 'sync_prices'], ['syncStock', 'sync_stock'], ['createProducts', 'create_products'], ['autoSend', 'auto_send'], ['active', 'active']]) {
    if (b[k] !== undefined) out[col] = !!b[k];
  }
  if (b.config !== undefined && typeof b.config === 'object' && b.config) {
    const c = b.config;
    const cfg = { ...(current ? current.config : {}) };
    if (c.url !== undefined) {
      const url = String(c.url || '').trim().slice(0, 500);
      if (url && !/^https?:\/\/[^\s]+$/i.test(url)) fail(400, 'Bağlantı adresi http:// veya https:// ile başlamalı.');
      cfg.url = url;
    }
    if (c.itemsPath !== undefined) cfg.itemsPath = String(c.itemsPath || '').trim().slice(0, 100);
    if (c.authHeader !== undefined) cfg.authHeader = String(c.authHeader || '').trim().slice(0, 60);
    if (c.timeoutS !== undefined) cfg.timeoutS = Math.max(5, Math.min(300, parseInt(c.timeoutS, 10) || 60));
    if (c.mapping !== undefined && typeof c.mapping === 'object' && c.mapping) {
      const m = {};
      for (const f of adapters.FIELDS) if (c.mapping[f]) m[f] = String(c.mapping[f]).trim().slice(0, 80);
      cfg.mapping = m;
    }
    out.config = secrets.sealFields({ authValue: c.authValue }, cfg, adapters.SECRET_FIELDS);
  }
  return out;
}

api.get('/integrations/meta', requireView, (req, res) => {
  res.json({ types: adapters.TYPE_LABELS, presets: adapters.PRESETS, fields: adapters.FIELDS });
});

api.get('/integrations', requireView, async (req, res) => {
  const params = [];
  const conds = [P.tenantScopeSql(req.user, 'i', params)];
  const tenantId = optionalId(req.query.tenantId, 'Firma');
  if (tenantId) { params.push(tenantId); conds.push(`i.tenant_id = $${params.length}`); }
  const rows = await db.many(
    `SELECT i.*, t.name AS tenant_name,
            (SELECT count(*)::int FROM integration_runs r WHERE r.integration_id = i.id AND r.started_at > now() - interval '24 hours') AS runs24h,
            (SELECT count(*)::int FROM integration_runs r WHERE r.integration_id = i.id AND r.started_at > now() - interval '24 hours' AND r.status = 'failed') AS failed24h
       FROM integrations i JOIN tenants t ON t.id = i.tenant_id
      WHERE ${conds.join(' AND ')} ORDER BY t.name, i.id`, params);
  // Son 14 gunun calisma ozeti (grafik)
  const p2 = [];
  const daily = await db.many(
    `SELECT to_char(date_trunc('day', r.started_at), 'YYYY-MM-DD') AS day,
            sum(COALESCE((r.stats->>'pricesChanged')::int, 0))::int AS prices,
            sum(COALESCE((r.stats->>'stockChanged')::int, 0))::int AS stock,
            sum(COALESCE((r.stats->>'created')::int, 0))::int AS created,
            count(*) FILTER (WHERE r.status = 'failed')::int AS failed, count(*)::int AS runs
       FROM integration_runs r JOIN integrations i ON i.id = r.integration_id
      WHERE r.started_at > now() - interval '14 days' AND ${P.tenantScopeSql(req.user, 'i', p2)}
            ${tenantId ? `AND i.tenant_id = $${p2.push(tenantId)}` : ''}
      GROUP BY 1 ORDER BY 1`, p2);
  res.json({ items: rows.map((r) => ({ ...view(r), runs24h: r.runs24h, failed24h: r.failed24h })), daily });
});

api.post('/integrations', requireManage, async (req, res) => {
  const { targetTenant } = require('./products');
  const t = await targetTenant(req.user, (req.body || {}).tenantId);
  const v = input(req.body || {}, null);
  const it = await db.one(
    `INSERT INTO integrations (dealer_id, tenant_id, name, type, config, schedule_minutes, sync_products, sync_prices, sync_stock, create_products, auto_send, created_by, next_run_at)
     VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, TRUE), COALESCE($8, TRUE), COALESCE($9, TRUE), COALESCE($10, TRUE), COALESCE($11, TRUE), $12,
             CASE WHEN $6::int IS NULL THEN NULL ELSE now() + ($6::int * interval '1 minute') END)
     RETURNING *`,
    [t.dealerId, t.tenantId, v.name, v.type, JSON.stringify(v.config || {}), v.schedule_minutes === undefined ? null : v.schedule_minutes,
      v.sync_products, v.sync_prices, v.sync_stock, v.create_products, v.auto_send, req.user.id]);
  await audit.log(req.user, 'integration.created', { entityType: 'integration', entityId: it.id, dealerId: it.dealer_id, tenantId: it.tenant_id, branchId: null, message: `${it.name} (${adapters.TYPE_LABELS[it.type]})` });
  res.json(view(it));
});

api.get('/integrations/:id', requireView, async (req, res) => {
  const it = await load(req, req.params.id);
  const runs = await db.many('SELECT * FROM integration_runs WHERE integration_id = $1 ORDER BY id DESC LIMIT 50', [it.id]);
  const branches = await db.many('SELECT id, name, code, erp_code FROM branches WHERE tenant_id = $1 ORDER BY name', [it.tenant_id]);
  res.json({ ...view(it), runs: runs.map((r) => runView(r)), branches, preset: adapters.PRESETS[it.type] || null });
});

api.post('/integrations/:id', requireManage, async (req, res) => {
  const it = await load(req, req.params.id);
  const v = input(req.body || {}, it);
  const sets = []; const params = [it.id];
  for (const [k, val] of Object.entries(v)) {
    if (k === 'type') continue;
    params.push(k === 'config' ? JSON.stringify(val) : val);
    sets.push(`${k} = $${params.length}`);
  }
  if (sets.length) await db.query(`UPDATE integrations SET ${sets.join(', ')} WHERE id = $1`, params);
  if (v.schedule_minutes !== undefined) await db.query(`UPDATE integrations SET next_run_at = CASE WHEN schedule_minutes IS NULL THEN NULL ELSE now() + (schedule_minutes * interval '1 minute') END WHERE id = $1`, [it.id]);
  await audit.log(req.user, 'integration.updated', { entityType: 'integration', entityId: it.id, dealerId: it.dealer_id, tenantId: it.tenant_id, branchId: null, message: it.name });
  res.json(view(await load(req, it.id)));
});

api.delete('/integrations/:id', requireManage, async (req, res) => {
  const it = await load(req, req.params.id);
  if (it.running) fail(409, 'Bağlayıcı çalışırken silinemez.');
  await db.query('DELETE FROM integrations WHERE id = $1', [it.id]);
  await audit.log(req.user, 'integration.deleted', { entityType: 'integration', entityId: it.id, dealerId: it.dealer_id, tenantId: it.tenant_id, branchId: null, message: it.name });
  res.json({ ok: true });
});

api.post('/integrations/:id/run', requireManage, async (req, res) => {
  const it = await load(req, req.params.id);
  const run = await engine.run(it.id, { trigger: 'manual', user: req.user });
  res.json(runView(run, true));
});

// Baglanti testi: ERP'den veri ceker, hicbir sey yazmaz.
api.post('/integrations/:id/test', requireManage, async (req, res) => {
  const it = await load(req, req.params.id);
  if (it.type === 'push') fail(400, 'Bu bağlayıcı veriyi ERP tarafından alır; test için ERP tarafındaki betiği çalıştırın.');
  const started = Date.now();
  try {
    const r = await adapters.fetchItems(it, {});
    const items = r.items || [];
    const branches = new Set(items.filter((x) => x.branch).map((x) => String(x.branch)));
    res.json({ ok: true, ms: Date.now() - started, count: items.length, branches: [...branches].slice(0, 50), sample: items.slice(0, 8) });
  } catch (err) {
    res.json({ ok: false, ms: Date.now() - started, message: String(err.message || err).replace(/^HATA:\s*/, '') });
  }
});

api.get('/integrations/:id/runs', requireView, async (req, res) => {
  const it = await load(req, req.params.id);
  const before = optionalId(req.query.before, 'before');
  const rows = await db.many(
    `SELECT * FROM integration_runs WHERE integration_id = $1 ${before ? 'AND id < $2' : ''} ORDER BY id DESC LIMIT 50`,
    before ? [it.id, before] : [it.id]);
  res.json(rows.map((r) => runView(r)));
});

api.get('/integration-runs/:id', requireView, async (req, res) => {
  const id = optionalId(req.params.id, 'Çalışma');
  const r = id && await db.one('SELECT * FROM integration_runs WHERE id = $1', [id]);
  if (!r) fail(404, 'Çalışma bulunamadı.');
  await load(req, r.integration_id);
  res.json(runView(r, true));
});

// ---- Demo ----
api.get('/demo', auth.requireApi('settings.manage'), async (req, res) => {
  const st = await demo.demoState();
  if (st) delete st.salt;
  res.json({ installed: st });
});
api.post('/demo', auth.requireApi('settings.manage'), async (req, res) => {
  res.json(await demo.seedDemo(req.user));
});
api.delete('/demo', auth.requireApi('settings.manage'), async (req, res) => {
  res.json(await demo.removeDemo(req.user));
});

module.exports = { api };
