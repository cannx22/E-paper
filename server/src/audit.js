// Islem logu: kullanici ve sistem eylemlerini audit_log tablosuna yazar.
// Log yazimi basarisiz olsa bile asil islemi bozmasin diye hatalar yutulur.
//
// IP ve "musteri olarak giris" (impersonation) bilgisi istek baglamindan
// (AsyncLocalStorage, index.js'deki ara katman) otomatik eklenir.
const { AsyncLocalStorage } = require('async_hooks');
const db = require('./db');

const context = new AsyncLocalStorage();

function middleware(req, res, next) {
  context.run({ ip: req.ip, req }, next);
}

async function log(user, action, opts = {}) {
  try {
    const ctx = context.getStore() || {};
    const reqUser = ctx.req && ctx.req.user;
    let username = user ? user.username : (opts.username || 'sistem');
    const imp = (user && user.impersonator_name) || (reqUser && reqUser.impersonator_name);
    if (imp && user) username = `${imp} → ${username}`;
    const details = opts.details ? { ...opts.details } : (imp ? {} : null);
    if (imp && details) details.impersonatedBy = imp;
    await db.query(
      `INSERT INTO audit_log (user_id, username, dealer_id, tenant_id, branch_id, action, entity_type, entity_id, success, message, details, ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        user ? user.id : null,
        username,
        opts.dealerId !== undefined ? opts.dealerId : (user ? user.dealer_id : null),
        opts.tenantId !== undefined ? opts.tenantId : (user ? user.tenant_id || null : null),
        opts.branchId !== undefined ? opts.branchId : (user ? user.branch_id : null),
        action,
        opts.entityType || null,
        opts.entityId != null ? String(opts.entityId) : null,
        opts.success !== false,
        opts.message || null,
        details ? JSON.stringify(details) : null,
        opts.ip || ctx.ip || null,
      ],
    );
  } catch (err) {
    console.error('audit log yazilamadi:', err.message);
  }
}

// Saklama suresi dolan kayitlari siler (ayar: audit_retention_days).
async function purge(days) {
  const n = Math.max(30, Number(days) || 730);
  await db.query(`DELETE FROM audit_log WHERE created_at < now() - ($1 || ' days')::interval`, [String(n)]);
}

module.exports = { log, purge, middleware, context };
