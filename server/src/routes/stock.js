// Stok ekranlari: ozet (KPI + grafikler), urun x sube stok listesi, urun
// stok detayi ve elle stok duzeltme. Veri ERP baglayicilarindan, Excel/API
// aktarimindan veya elle duzeltmeden gelir.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const P = require('../permissions');
const stock = require('../stock');
const { fail, optionalId } = require('./util');

const api = express.Router();
const requireView = auth.requireApi('product.view');

// Kullanici + istek -> firma ve gorulebilen subeler
async function context(req) {
  const { targetTenant } = require('./products');
  const t = await targetTenant(req.user, req.query.tenantId || (req.body || {}).tenantId);
  const params = [t.tenantId];
  let cond = 'b.tenant_id = $1 AND b.active';
  const allowed = P.allowedBranches(req.user);
  if (allowed) { params.push(allowed); cond += ` AND b.id = ANY($${params.length}::bigint[])`; }
  const branches = await db.many(`SELECT b.id, b.name, b.code, b.erp_code FROM branches b WHERE ${cond} ORDER BY b.name`, params);
  const branchId = optionalId(req.query.branchId || (req.body || {}).branchId, 'Şube');
  if (branchId && !branches.some((b) => b.id === branchId)) fail(404, 'Şube bulunamadı.');
  // Firmada sube bazli stok var mi? Yoksa urun toplami kullanilir.
  const hasBranchStock = !!(await db.one(
    `SELECT 1 AS x FROM product_prices WHERE tenant_id = $1 AND scope = 'branch' AND stock_qty IS NOT NULL LIMIT 1`, [t.tenantId]));
  const scoped = branchId ? branches.filter((b) => b.id === branchId) : branches;
  return { tenantId: t.tenantId, branches, scoped, branchId, mode: hasBranchStock && branches.length ? 'branch' : 'product' };
}

const STATUS_SQL = (q, m) => `CASE WHEN ${q} IS NULL THEN 'none' WHEN ${q} <= 0 THEN 'out' WHEN ${m} IS NOT NULL AND ${q} <= ${m} THEN 'low' ELSE 'ok' END`;

// Urun x sube satirlari (CTE). params[0] = tenantId
function rowsCte(ctx, params) {
  if (ctx.mode === 'product') {
    return `s AS (SELECT p.id AS product_id, NULL::bigint AS branch_id, NULL::text AS branch_name, p.stock_qty AS qty, p.min_stock AS min,
                         ${STATUS_SQL('p.stock_qty', 'p.min_stock')} AS st
                    FROM products p WHERE p.tenant_id = $1 AND p.status = 'active')`;
  }
  params.push(ctx.scoped.map((b) => b.id));
  return `b AS (SELECT id, name FROM branches WHERE id = ANY($${params.length}::bigint[])),
          s AS (SELECT p.id AS product_id, b.id AS branch_id, b.name AS branch_name, pp.stock_qty AS qty,
                       COALESCE(pp.min_stock, p.min_stock) AS min,
                       ${STATUS_SQL('pp.stock_qty', 'COALESCE(pp.min_stock, p.min_stock)')} AS st
                  FROM products p CROSS JOIN b
                  LEFT JOIN product_prices pp ON pp.product_id = p.id AND pp.scope = 'branch' AND pp.scope_id = b.id AND pp.list_code IS NULL
                 WHERE p.tenant_id = $1 AND p.status = 'active')`;
}

api.get('/stock/summary', requireView, async (req, res) => {
  const ctx = await context(req);
  const params = [ctx.tenantId];
  const cte = rowsCte(ctx, params);
  const kpi = await db.one(
    `WITH ${cte}
     SELECT count(DISTINCT s.product_id)::int AS products,
            count(*) FILTER (WHERE st <> 'none')::int AS tracked,
            count(*) FILTER (WHERE st = 'out')::int AS out, count(*) FILTER (WHERE st = 'low')::int AS low, count(*) FILTER (WHERE st = 'ok')::int AS ok,
            count(*) FILTER (WHERE st = 'none')::int AS none,
            COALESCE(sum(GREATEST(s.qty, 0) * p.cost), 0)::float AS value_cost,
            COALESCE(sum(GREATEST(s.qty, 0) * p.price), 0)::float AS value_retail,
            COALESCE(sum(GREATEST(s.qty, 0)), 0)::float AS units
       FROM s JOIN products p ON p.id = s.product_id`, params);
  const byBranch = ctx.mode === 'branch' ? await db.many(
    `WITH ${cte}
     SELECT s.branch_id AS id, s.branch_name AS name, count(*) FILTER (WHERE st = 'out')::int AS out, count(*) FILTER (WHERE st = 'low')::int AS low,
            count(*) FILTER (WHERE st = 'ok')::int AS ok, COALESCE(sum(GREATEST(s.qty, 0) * p.price), 0)::float AS value
       FROM s JOIN products p ON p.id = s.product_id GROUP BY 1, 2 ORDER BY 2`, params) : [];
  const byCategory = await db.many(
    `WITH ${cte}
     SELECT COALESCE(NULLIF(p.category, ''), 'Kategorisiz') AS name, count(*) FILTER (WHERE st = 'out')::int AS out,
            count(*) FILTER (WHERE st = 'low')::int AS low, count(*) FILTER (WHERE st = 'ok')::int AS ok
       FROM s JOIN products p ON p.id = s.product_id GROUP BY 1 ORDER BY (count(*) FILTER (WHERE st IN ('out', 'low'))) DESC, 1 LIMIT 12`, params);
  const critical = await db.many(
    `WITH ${cte}
     SELECT p.id, p.code, p.name, p.unit, s.branch_id, s.branch_name, s.qty::float AS qty, s.min::float AS min, s.st
       FROM s JOIN products p ON p.id = s.product_id WHERE s.st IN ('out', 'low')
      ORDER BY (s.st = 'out') DESC, (s.qty / NULLIF(s.min, 0)) NULLS FIRST, p.name LIMIT 12`, params);
  const hp = [ctx.tenantId];
  let hcond = 'h.tenant_id = $1';
  if (ctx.mode === 'branch') { hp.push(ctx.scoped.map((b) => b.id)); hcond += ` AND h.branch_id = ANY($${hp.length}::bigint[])`; }
  const movement = await db.many(
    `SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
            COALESCE(sum(-h.delta) FILTER (WHERE h.delta < 0), 0)::float AS outflow,
            COALESCE(sum(h.delta) FILTER (WHERE h.delta > 0), 0)::float AS inflow
       FROM generate_series(date_trunc('day', now()) - interval '29 days', date_trunc('day', now()), interval '1 day') AS d(day)
       LEFT JOIN stock_history h ON ${hcond} AND date_trunc('day', h.created_at) = d.day
      GROUP BY d.day ORDER BY d.day`, hp);
  const sync = await db.one(
    `SELECT id, name, type, last_run_at, last_status, last_message, next_run_at, running FROM integrations
      WHERE tenant_id = $1 AND active ORDER BY last_run_at DESC NULLS LAST LIMIT 1`, [ctx.tenantId]);
  res.json({ tenantId: ctx.tenantId, mode: ctx.mode, branches: ctx.branches, branchId: ctx.branchId, kpi, byBranch, byCategory, critical, movement, sync });
});

api.get('/stock', requireView, async (req, res) => {
  const ctx = await context(req);
  const params = [ctx.tenantId];
  const cte = rowsCte(ctx, params);
  const conds = ['TRUE'];
  const q = String(req.query.q || '').trim().toLocaleLowerCase('tr');
  if (q) {
    params.push('%' + q + '%');
    conds.push(`(lower(p.name) LIKE $${params.length} OR lower(p.code) LIKE $${params.length} OR p.barcode LIKE $${params.length})`);
  }
  if (req.query.category) { params.push(String(req.query.category)); conds.push(`COALESCE(NULLIF(p.category, ''), 'Kategorisiz') = $${params.length}`); }
  const st = String(req.query.status || '');
  if (st === 'out') conds.push('a.any_out');
  else if (st === 'low') conds.push('a.any_low AND NOT a.any_out');
  else if (st === 'problem') conds.push('(a.any_out OR a.any_low)');
  else if (st === 'ok') conds.push('NOT a.any_out AND NOT a.any_low AND a.tracked > 0');
  else if (st === 'none') conds.push('a.tracked = 0');
  const sorts = {
    name: 'p.name', code: 'p.code', qty: 'a.total NULLS FIRST', qty_desc: 'a.total DESC NULLS LAST', status: '(a.any_out)::int DESC, (a.any_low)::int DESC, p.name',
    updated: 'a.last_move DESC NULLS LAST', value: '(COALESCE(a.total, 0) * COALESCE(p.price, 0)) DESC',
  };
  const order = sorts[req.query.sort] || sorts.status;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 500);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  params.push(limit, offset);
  const rows = await db.many(
    `WITH ${cte},
     a AS (SELECT s.product_id, sum(s.qty)::float AS total, bool_or(s.st = 'out') AS any_out, bool_or(s.st = 'low') AS any_low,
                  count(s.qty)::int AS tracked, max(s.min)::float AS min,
                  jsonb_agg(jsonb_build_object('branchId', s.branch_id, 'name', s.branch_name, 'qty', s.qty, 'min', s.min, 'status', s.st) ORDER BY s.branch_name) AS branches,
                  (SELECT max(h.created_at) FROM stock_history h WHERE h.product_id = s.product_id) AS last_move
             FROM s GROUP BY s.product_id)
     SELECT p.id, p.code, p.name, p.barcode, p.category, p.unit, p.brand, p.price::float AS price, p.cost::float AS cost, p.source, p.source_system,
            a.total, a.min, a.tracked, a.branches, a.last_move,
            CASE WHEN a.any_out THEN 'out' WHEN a.any_low THEN 'low' WHEN a.tracked > 0 THEN 'ok' ELSE 'none' END AS status,
            count(*) OVER ()::int AS total_count
       FROM a JOIN products p ON p.id = a.product_id
      WHERE ${conds.join(' AND ')}
      ORDER BY ${order}, p.id
      LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  const categories = await db.many(
    `SELECT DISTINCT COALESCE(NULLIF(category, ''), 'Kategorisiz') AS name FROM products WHERE tenant_id = $1 AND status = 'active' ORDER BY 1`, [ctx.tenantId]);
  res.json({
    mode: ctx.mode, branches: ctx.scoped, total: rows.length ? rows[0].total_count : 0, categories: categories.map((c) => c.name),
    items: rows.map((r) => { const o = { ...r }; delete o.total_count; return o; }),
  });
});

api.get('/stock/products/:id', requireView, async (req, res) => {
  const ctx = await context(req);
  const id = optionalId(req.params.id, 'Ürün');
  const p = id && await db.one('SELECT id, code, name, barcode, category, unit, price::float, cost::float, min_stock::float, stock_qty::float, source_system, tenant_id FROM products WHERE id = $1 AND tenant_id = $2', [id, ctx.tenantId]);
  if (!p) fail(404, 'Ürün bulunamadı.');
  const branchIds = ctx.branches.map((b) => b.id);
  const levels = ctx.mode === 'branch' ? await db.many(
    `SELECT b.id AS branch_id, b.name, pp.stock_qty::float AS qty, COALESCE(pp.min_stock, $3)::float AS min, pp.updated_at,
            ${STATUS_SQL('pp.stock_qty', 'COALESCE(pp.min_stock, $3)')} AS status
       FROM branches b LEFT JOIN product_prices pp ON pp.product_id = $1 AND pp.scope = 'branch' AND pp.scope_id = b.id AND pp.list_code IS NULL
      WHERE b.id = ANY($2::bigint[]) ORDER BY b.name`, [p.id, branchIds, p.min_stock]) : [];
  const series = await db.many(
    `SELECT DISTINCT ON (h.branch_id, date_trunc('day', h.created_at)) h.branch_id, to_char(date_trunc('day', h.created_at), 'YYYY-MM-DD') AS day, h.qty::float AS qty
       FROM stock_history h WHERE h.product_id = $1 AND h.created_at > now() - interval '30 days'
            AND (h.branch_id IS NULL OR h.branch_id = ANY($2::bigint[]))
      ORDER BY h.branch_id, date_trunc('day', h.created_at), h.created_at DESC`, [p.id, branchIds]);
  const moves = await db.many(
    `SELECT h.created_at, h.qty::float AS qty, h.delta::float AS delta, h.source, b.name AS branch_name, r.integration_id
       FROM stock_history h LEFT JOIN branches b ON b.id = h.branch_id LEFT JOIN integration_runs r ON r.id = h.run_id
      WHERE h.product_id = $1 AND (h.branch_id IS NULL OR h.branch_id = ANY($2::bigint[]))
      ORDER BY h.id DESC LIMIT 60`, [p.id, branchIds]);
  res.json({ product: { ...p, status: stock.status(p.stock_qty, p.min_stock) }, mode: ctx.mode, levels, series, moves });
});

// Elle stok duzeltme (sayim farki vb.)
api.post('/stock/products/:id', auth.requireApi('product.edit'), async (req, res) => {
  const ctx = await context(req);
  const id = optionalId(req.params.id, 'Ürün');
  const p = id && await db.one('SELECT id, name, tenant_id, dealer_id FROM products WHERE id = $1 AND tenant_id = $2', [id, ctx.tenantId]);
  if (!p) fail(404, 'Ürün bulunamadı.');
  const b = req.body || {};
  const qty = b.qty === '' || b.qty === null || b.qty === undefined ? null : Number(String(b.qty).replace(',', '.'));
  if (qty !== null && !Number.isFinite(qty)) fail(400, 'Stok miktarı sayı olmalı.');
  const minStock = b.minStock === undefined ? undefined : b.minStock === '' || b.minStock === null ? null : Number(String(b.minStock).replace(',', '.'));
  if (minStock !== undefined && minStock !== null && !(Number.isFinite(minStock) && minStock >= 0)) fail(400, 'Kritik stok sıfır veya pozitif olmalı.');
  let r;
  await db.tx(async (c) => {
    if (ctx.mode === 'branch' || ctx.branchId) {
      if (!ctx.branchId) fail(400, 'Şube seçilmeli.');
      if (!P.canAt(req.user, 'product.edit', ctx.branchId)) fail(403, 'Bu şubede yetkiniz yok.');
      r = await stock.setBranchStock(c, p, ctx.branchId, qty, { minStock, source: 'panel' });
      await stock.recalcTotals(c, [p.id]);
    } else {
      r = await stock.setProductStock(c, p, qty, { source: 'panel' });
      if (minStock !== undefined) await c.query('UPDATE products SET min_stock = $2 WHERE id = $1', [p.id, minStock]);
    }
  });
  const bn = ctx.branchId ? (ctx.branches.find((x) => x.id === ctx.branchId) || {}).name : null;
  await audit.log(req.user, 'stock.adjusted', {
    entityType: 'product', entityId: p.id, dealerId: p.dealer_id, tenantId: p.tenant_id, branchId: ctx.branchId || null,
    message: `${p.name}${bn ? ' (' + bn + ')' : ''}: ${r.old == null ? '-' : r.old} → ${r.qty == null ? '-' : r.qty}`,
  });
  res.json({ ok: true, ...r });
});

module.exports = { api };
