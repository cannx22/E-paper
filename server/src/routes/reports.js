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

  res.json({ counts, gatewaysByStatus: byStatus, statusLabels: hub.STATUS_LABELS, sends24h: sends, problemGateways: problems.slice(0, 20) });
});

module.exports = { api };
