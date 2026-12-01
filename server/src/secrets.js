// Sir deposu: API anahtari, veritabani sifresi, SMTP sifresi, HKS hesabi gibi
// degerler duz metin saklanmaz; AES-256-GCM ile sifrelenir. Anahtar
// SECRET_KEY ortam degiskeninden (64 hex karakter) ya da yoksa DATA_DIR
// altinda bir kez uretilen secret.key dosyasindan gelir. Panelde sir bir
// daha gosterilmez; sadece "ayarli" bilgisi doner.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let key = null;

function loadKey() {
  if (key) return key;
  const env = process.env.SECRET_KEY;
  if (env && /^[0-9a-fA-F]{64}$/.test(env)) {
    key = Buffer.from(env, 'hex');
    return key;
  }
  const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  const file = path.join(dir, 'secret.key');
  try {
    key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
    if (key.length !== 32) throw new Error('bozuk');
  } catch {
    fs.mkdirSync(dir, { recursive: true });
    key = crypto.randomBytes(32);
    fs.writeFileSync(file, key.toString('hex'), { mode: 0o600 });
    console.log(`Sir deposu anahtari uretildi: ${file} (yedekleyin; SECRET_KEY ile de verilebilir)`);
  }
  return key;
}

// 'v1:' + base64(iv | tag | sifreli)
function encrypt(plain) {
  if (plain === null || plain === undefined || plain === '') return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', loadKey(), iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

function decrypt(blob) {
  if (!blob) return null;
  const s = String(blob);
  if (!s.startsWith('v1:')) return null;
  const raw = Buffer.from(s.slice(3), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', loadKey(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

// Nesnedeki belirli alanlari sifreler (bos gelen alan mevcut degeri korur).
function sealFields(input, current, fields) {
  const out = { ...(current || {}) };
  for (const f of fields) {
    if (input[f] === undefined) continue;
    if (input[f] === '' || input[f] === null) { delete out[f]; continue; }
    if (input[f] === '••••••') continue;
    out[f] = encrypt(input[f]);
  }
  return out;
}

// Panele donerken sir alanlari maskelenir.
function maskFields(obj, fields) {
  const out = { ...(obj || {}) };
  for (const f of fields) if (out[f]) out[f] = '••••••';
  return out;
}

module.exports = { encrypt, decrypt, sealFields, maskFields };
