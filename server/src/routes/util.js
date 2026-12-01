// Rotalarda ortak yardimcilar. HttpError firlatildiginda index.js'deki hata
// yakalayici durum kodunu ve metni dondurur (Express 5 async hatalari yakalar).
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function fail(status, message) {
  throw new HttpError(status, 'HATA: ' + message);
}

function parseId(v) {
  const n = parseInt(v, 10);
  return Number.isSafeInteger(n) && n > 0 && String(n) === String(v).trim() ? n : null;
}

// Istege bagli id alani: bos/null -> null, gecersiz -> hata.
function optionalId(v, label) {
  if (v === undefined || v === null || v === '') return null;
  const n = parseId(v);
  if (!n) fail(400, `${label} gecersiz.`);
  return n;
}

function cleanName(v, label, max = 60) {
  const s = String(v == null ? '' : v).trim().slice(0, max);
  if (!s) fail(400, `${label} bos olamaz.`);
  return s;
}

// Idempotency: istemci "Idempotency-Key" basligi gonderirse ayni anahtarla
// gelen ikinci istek yeniden islenmez, ilk cevap aynen doner (ag kopmasi,
// tekrar gonderim). Sadece JSON cevaplar icin.
function idempotent(handler) {
  return async (req, res, next) => {
    const key = String(req.headers['idempotency-key'] || '').trim().slice(0, 120);
    if (!key) return handler(req, res, next);
    const db = require('../db');
    const owner = req.user.apiKeyId ? 'k' + req.user.apiKeyId : 'u' + req.user.id;
    const prev = await db.one('SELECT status, response FROM idempotency_keys WHERE owner = $1 AND key = $2', [owner, key]);
    if (prev && prev.status) { res.setHeader('Idempotent-Replay', 'true'); return res.status(prev.status).json(prev.response); }
    if (prev) return res.status(409).type('text').send('HATA: Ayni anahtarli istek hala isleniyor.');
    try {
      await db.query('INSERT INTO idempotency_keys (owner, key, method, path) VALUES ($1, $2, $3, $4)', [owner, key, req.method, req.originalUrl.slice(0, 200)]);
    } catch {
      return res.status(409).type('text').send('HATA: Ayni anahtarli istek hala isleniyor.');
    }
    const origJson = res.json.bind(res);
    res.json = (body) => {
      db.query('UPDATE idempotency_keys SET status = $3, response = $4 WHERE owner = $1 AND key = $2', [owner, key, res.statusCode, JSON.stringify(body)]).catch(() => {});
      return origJson(body);
    };
    try {
      await handler(req, res, next);
    } catch (err) {
      await db.query('DELETE FROM idempotency_keys WHERE owner = $1 AND key = $2', [owner, key]).catch(() => {});
      throw err;
    }
  };
}

module.exports = { HttpError, fail, parseId, optionalId, cleanName, idempotent };
