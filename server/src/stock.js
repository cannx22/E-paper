// Stok: sube stoklari (product_prices, scope = 'branch') ve urun toplami
// (products.stock_qty). Her degisiklik stock_history'ye yazilir; stok
// sayfasindaki trend grafikleri ve hareket listesi buradan beslenir.
const pricing = require('./pricing');

const num = pricing.num;

// Subenin stogunu yazar. Doner: { changed, old, qty }
//   c: transaction istemcisi, product: {id, tenant_id}, branchId: sube
//   opts: { minStock, source, runId }
async function setBranchStock(c, product, branchId, qty, opts = {}) {
  const cur = (await c.query(
    `SELECT stock_qty, min_stock FROM product_prices
      WHERE product_id = $1 AND scope = 'branch' AND scope_id = $2 AND list_code IS NULL`, [product.id, branchId])).rows[0];
  const oldQty = cur ? num(cur.stock_qty) : null;
  const newQty = num(qty);
  const minStock = opts.minStock !== undefined ? num(opts.minStock) : (cur ? num(cur.min_stock) : null);
  const minChanged = cur ? num(cur.min_stock) !== minStock : minStock != null;
  if (oldQty === newQty && !minChanged) return { changed: false, old: oldQty, qty: newQty };
  await c.query(
    `INSERT INTO product_prices (product_id, tenant_id, scope, scope_id, list_code, stock_qty, min_stock, source, updated_at)
     VALUES ($1, $2, 'branch', $3, NULL, $4, $5, $6, now())
     ON CONFLICT (product_id, scope, scope_id, COALESCE(list_code, '')) DO UPDATE
       SET stock_qty = EXCLUDED.stock_qty, min_stock = EXCLUDED.min_stock, updated_at = now()`,
    [product.id, product.tenant_id, branchId, newQty, minStock, pricing.SOURCES.includes(opts.source) ? opts.source : 'panel']);
  if (oldQty !== newQty) {
    await c.query(
      'INSERT INTO stock_history (tenant_id, product_id, branch_id, qty, delta, source, run_id) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [product.tenant_id, product.id, branchId, newQty, newQty != null && oldQty != null ? newQty - oldQty : null, opts.source || 'panel', opts.runId || null]);
  }
  return { changed: oldQty !== newQty, old: oldQty, qty: newQty };
}

// Urun toplami (subesiz firmalar veya toplam stok). Doner: { changed, old, qty }
async function setProductStock(c, product, qty, opts = {}) {
  const cur = (await c.query('SELECT stock_qty FROM products WHERE id = $1', [product.id])).rows[0];
  const oldQty = cur ? num(cur.stock_qty) : null;
  const newQty = num(qty);
  if (oldQty === newQty) return { changed: false, old: oldQty, qty: newQty };
  await c.query('UPDATE products SET stock_qty = $2 WHERE id = $1', [product.id, newQty]);
  if (!opts.noHistory) {
    await c.query(
      'INSERT INTO stock_history (tenant_id, product_id, branch_id, qty, delta, source, run_id) VALUES ($1, $2, NULL, $3, $4, $5, $6)',
      [product.tenant_id, product.id, newQty, newQty != null && oldQty != null ? newQty - oldQty : null, opts.source || 'panel', opts.runId || null]);
  }
  return { changed: true, old: oldQty, qty: newQty };
}

// Subesi stok tutan urunun toplamini sube stoklarinin toplamina esitler.
async function recalcTotals(c, productIds) {
  if (!productIds.length) return;
  await c.query(
    `UPDATE products p SET stock_qty = s.total
       FROM (SELECT product_id, sum(stock_qty) AS total FROM product_prices
              WHERE scope = 'branch' AND list_code IS NULL AND stock_qty IS NOT NULL AND product_id = ANY($1::bigint[])
              GROUP BY product_id) s
      WHERE p.id = s.product_id AND p.stock_qty IS DISTINCT FROM s.total`, [productIds]);
}

// Stok durumu: out (yok), low (kritik), ok (yeterli), none (takip edilmiyor)
function status(qty, min) {
  const q = num(qty);
  if (q == null) return 'none';
  if (q <= 0) return 'out';
  const m = num(min);
  if (m != null && q <= m) return 'low';
  return 'ok';
}

module.exports = { setBranchStock, setProductStock, recalcTotals, status };
