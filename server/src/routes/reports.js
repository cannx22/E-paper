// Islem gecmisi (audit log) ve ozet paneli.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const hub = require('../gateways');
const { scopeSql, isCentral, allowedBranches } = require('../permissions');
const { optionalId } = require('./util');

const api = express.Router();

// ?type=labels -> sadece etiket gonderimleri; ?type=failed -> sadece hatalar
// ?before=<id> -> sayfalama (bu id'den eskiler)
api.get('/audit', auth.requireApi('audit.view'), async (req, res) => {
  const params = [];
  const conds = [scopeSql(req.user, 'a', params)];
  if (req.query.type === 'labels') conds.push(`a.action = 'label.send'`);
  else if (req.query.type === 'failed') conds.push('NOT a.success');
  else if (req.query.type === 'admin') conds.push(`a.action <> 'label.send'`);
  if (req.query.entityType && req.query.entityId) {
    params.push(String(req.query.entityType), String(req.query.entityId));
    conds.push(`a.entity_type = $${params.length - 1} AND a.entity_id = $${params.length}`);
  }
  if (req.query.action) {
    params.push(String(req.query.action));
    conds.push(`a.action = $${params.length}`);
  }
  if (req.query.q) {
    params.push('%' + String(req.query.q).toLowerCase() + '%');
    conds.push(`(lower(coalesce(a.username, '')) LIKE $${params.length} OR lower(coalesce(a.entity_id, '')) LIKE $${params.length} OR lower(coalesce(a.message, '')) LIKE $${params.length})`);
  }
  const before = optionalId(req.query.before, 'before');
  if (before) {
    params.push(before);
    conds.push(`a.id < $${params.length}`);
  }
  const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
  params.push(limit);
  const rows = await db.many(
    `SELECT a.id, a.created_at, a.username, a.action, a.entity_type, a.entity_id, a.success, a.message, a.details,
            d.name AS dealer_name, b.name AS branch_name,
            CASE WHEN a.entity_type = 'gateway' THEN g.name END AS gateway_name,
            CASE WHEN a.entity_type = 'device' THEN dv.name END AS device_name
       FROM audit_log a
       LEFT JOIN dealers d ON d.id = a.dealer_id
       LEFT JOIN branches b ON b.id = a.branch_id
       LEFT JOIN gateways g ON a.entity_type = 'gateway' AND g.id = a.entity_id
       LEFT JOIN devices dv ON a.entity_type = 'device' AND dv.id = a.entity_id
      WHERE ${conds.join(' AND ')}
      ORDER BY a.id DESC
      LIMIT $${params.length}`,
    params,
  );
  res.json(rows);
});

api.get('/dashboard', auth.requireApi(), async (req, res) => {
  const user = req.user;
  const gwParams = [];
  const gateways = await db.many(
    `SELECT g.id, g.name, g.state, g.nrf_ok, g.last_error, g.last_seen_at, d.name AS dealer_name, b.name AS branch_name
       FROM gateways g
       LEFT JOIN dealers d ON d.id = g.dealer_id
       LEFT JOIN branches b ON b.id = g.branch_id
      WHERE ${scopeSql(user, 'g', gwParams)}`,
    gwParams,
  );
  const byStatus = { pending: 0, registered: 0, awaiting: 0, active: 0, offline: 0, error: 0, disabled: 0 };
  const problems = [];
  for (const g of gateways) {
    const status = hub.displayStatus(g, hub.isOnline(g.id));
    byStatus[status]++;
    if (status === 'offline' || status === 'error') {
      problems.push({ id: g.id, name: g.name, status, statusLabel: hub.STATUS_LABELS[status], dealerName: g.dealer_name, branchName: g.branch_name, lastSeen: g.last_seen_at, lastError: g.last_error });
    }
  }
  problems.sort((a, b) => new Date(b.lastSeen || 0) - new Date(a.lastSeen || 0));

  const counts = {};
  if (isCentral(user)) {
    counts.dealers = (await db.one('SELECT count(*)::int AS n FROM dealers')).n;
    counts.dealersActive = (await db.one('SELECT count(*)::int AS n FROM dealers WHERE active')).n;
  }
  // Subelerin kendisi icin kapsam: sube kullanicisi sadece kendi subelerini sayar.
  let branchScope = 'TRUE';
  const bParams = [];
  if (!isCentral(user)) {
    bParams.push(user.dealer_id);
    branchScope = `dealer_id = $${bParams.length}`;
    if (user.tenant_id) { bParams.push(user.tenant_id); branchScope += ` AND tenant_id = $${bParams.length}`; }
    const allowed = allowedBranches(user);
    if (allowed) { bParams.push(allowed); branchScope += ` AND id = ANY($${bParams.length}::bigint[])`; }
  }
  counts.branches = (await db.one(`SELECT count(*)::int AS n FROM branches WHERE ${branchScope}`, bParams)).n;
  if (!user.tenant_id) {
    const tParams = [];
    counts.tenants = (await db.one(`SELECT count(*)::int AS n FROM tenants t WHERE ${isCentral(user) ? 'TRUE' : `t.dealer_id = $${tParams.push(user.dealer_id)}`}`, tParams)).n;
  }
  const uParams = [];
  counts.users = (await db.one(`SELECT count(*)::int AS n FROM users u WHERE ${scopeSql(user, 'u', uParams)}`, uParams)).n;
  counts.gateways = gateways.length;
  const dParams = [];
  const dev = await db.one(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE dv.gateway_id IS NULL)::int AS unassigned,
            count(*) FILTER (WHERE dv.last_update_ok = false)::int AS last_failed,
            count(*) FILTER (WHERE dv.state = 'disabled')::int AS disabled
       FROM devices dv WHERE ${scopeSql(user, 'dv', dParams)}`,
    dParams,
  );
  counts.devices = dev.total;
  counts.devicesUnassigned = dev.unassigned;
  counts.devicesLastFailed = dev.last_failed;
  const qParams = [];
  const q = await db.one(
    `SELECT count(*) FILTER (WHERE j.status IN ('queued', 'sending', 'received'))::int AS pending,
            count(*) FILTER (WHERE j.status IN ('failed', 'unreachable') AND j.finished_at > now() - interval '24 hours')::int AS failed24h
       FROM update_jobs j WHERE ${scopeSql(user, 'j', qParams)}`,
    qParams,
  );
  counts.pendingUpdates = q.pending;
  counts.failedUpdates24h = q.failed24h;

  const aParams = [];
  const sends = await db.one(
    `SELECT count(*) FILTER (WHERE success)::int AS ok, count(*) FILTER (WHERE NOT success)::int AS failed
       FROM audit_log a
      WHERE a.action = 'label.send' AND a.created_at > now() - interval '24 hours' AND ${scopeSql(user, 'a', aParams)}`,
    aParams,
  );

  // Son 14 gun etiket guncellemeleri (grafik)
  const jParams = [];
  const daily = await db.many(
    `SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
            count(j.id) FILTER (WHERE j.status = 'success')::int AS success,
            count(j.id) FILTER (WHERE j.status = 'unreachable')::int AS unreachable,
            count(j.id) FILTER (WHERE j.status = 'failed')::int AS failed
       FROM generate_series(date_trunc('day', now()) - interval '13 days', date_trunc('day', now()), interval '1 day') AS d(day)
       LEFT JOIN update_jobs j ON date_trunc('day', j.finished_at) = d.day AND ${scopeSql(user, 'j', jParams)}
      GROUP BY d.day ORDER BY d.day`,
    jParams,
  );
  // Etiket sagligi: pil, baglanti, son guncelleme
  const hParams = [];
  const health = await db.one(
    `SELECT count(*) FILTER (WHERE dv.battery_pct IS NOT NULL AND dv.battery_pct < 20)::int AS low_battery,
            count(*) FILTER (WHERE dv.link_quality IS NOT NULL AND dv.link_quality < 40)::int AS weak_link,
            count(*) FILTER (WHERE dv.last_update_ok = true)::int AS last_ok,
            count(*) FILTER (WHERE dv.last_update_ok = false)::int AS last_failed,
            count(*) FILTER (WHERE dv.last_update_ok IS NULL)::int AS never,
            round(avg(dv.battery_pct))::int AS avg_battery, round(avg(dv.link_quality))::int AS avg_link
       FROM devices dv WHERE ${scopeSql(user, 'dv', hParams)}`,
    hParams,
  );
  // Stok uyarilari (sube stogu; sube stogu olmayan urunlerde urun toplami)
  const sParams = [];
  let sBranch = '';
  const allowed = allowedBranches(user);
  if (allowed) { sParams.push(allowed); sBranch = ` AND pp.scope_id = ANY($${sParams.length}::bigint[])`; }
  const sScope = scopeSql(user, 'p', sParams, { noBranch: true });
  const stock = await db.one(
    `WITH s AS (
       SELECT pp.stock_qty AS q, COALESCE(pp.min_stock, p.min_stock) AS m FROM product_prices pp JOIN products p ON p.id = pp.product_id
        WHERE pp.scope = 'branch' AND pp.list_code IS NULL AND pp.stock_qty IS NOT NULL AND p.status = 'active' AND ${sScope}${sBranch}
       UNION ALL
       SELECT p.stock_qty, p.min_stock FROM products p
        WHERE p.stock_qty IS NOT NULL AND p.status = 'active' AND ${sScope}
          AND NOT EXISTS (SELECT 1 FROM product_prices x WHERE x.product_id = p.id AND x.scope = 'branch' AND x.stock_qty IS NOT NULL))
     SELECT count(*)::int AS tracked, count(*) FILTER (WHERE q <= 0)::int AS out,
            count(*) FILTER (WHERE q > 0 AND m IS NOT NULL AND q <= m)::int AS low FROM s`,
    sParams,
  );
  // Son ERP calismalari
  const rParams = [];
  let rScope = 'TRUE';
  if (user.tenant_id) { rParams.push(user.tenant_id); rScope = `r.tenant_id = $1`; } else if (!isCentral(user)) { rParams.push(user.dealer_id); rScope = `t.dealer_id = $1`; }
  const runs = await db.many(
    `SELECT r.id, r.integration_id, r.status, r.trigger, r.started_at, r.finished_at, r.message, r.stats, i.name, i.type, t.name AS tenant_name
       FROM integration_runs r JOIN integrations i ON i.id = r.integration_id JOIN tenants t ON t.id = r.tenant_id
      WHERE ${rScope} ORDER BY r.id DESC LIMIT 5`,
    rParams,
  );

  res.json({
    counts, gatewaysByStatus: byStatus, statusLabels: hub.STATUS_LABELS, sends24h: sends, problemGateways: problems.slice(0, 20),
    daily, health, stock, runs,
  });
});

module.exports = { api };
