// Sadelesmis hiyerarsi: bayi modu kapaliyken (varsayilan) firmalar dogrudan
// merkeze bagli gorunur. Veritabaninda her firma yine bir bayiye aittir; bu
// bayi "varsayilan bayi"dir (ilk aktif bayi, yoksa "Merkez" adiyla acilir).
const db = require('./db');
const settings = require('./settings');

async function defaultDealerId() {
  const row = await db.one('SELECT id FROM dealers WHERE active ORDER BY id LIMIT 1');
  if (row) return row.id;
  const any = await db.one('SELECT id FROM dealers ORDER BY id LIMIT 1');
  if (any) return any.id;
  const created = await db.one(
    `INSERT INTO dealers (name, code) VALUES ('Merkez', 'MERKEZ')
     ON CONFLICT DO NOTHING RETURNING id`);
  return created ? created.id : (await db.one('SELECT id FROM dealers ORDER BY id LIMIT 1')).id;
}

async function dealerMode() {
  return !!(await settings.get('dealer_mode'));
}

module.exports = { defaultDealerId, dealerMode };
