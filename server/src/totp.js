// Iki adimli dogrulama: TOTP (RFC 6238, 30 sn, 6 hane, HMAC-SHA1). Google
// Authenticator, Microsoft Authenticator, Authy vb. ile uyumlu.
const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(s) {
  const clean = String(s || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of clean) {
    value = (value << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function codeAt(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}

function generate(secret, now = Date.now()) {
  return codeAt(secret, Math.floor(now / 30000));
}

// Saat kaymasina karsi +-1 adim (30 sn) tolerans.
function verify(secret, code, now = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c) || !secret) return false;
  const t = Math.floor(now / 30000);
  for (let d = -1; d <= 1; d++) {
    const exp = codeAt(secret, t + d);
    if (crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(c))) return true;
  }
  return false;
}

function otpauthUrl(secret, account, issuer) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// Kurtarma kodlari: telefon kaybolursa tek seferlik giris.
function recoveryCodes(n = 8) {
  const codes = [];
  for (let i = 0; i < n; i++) {
    const s = crypto.randomBytes(5).toString('hex').toUpperCase();
    codes.push(s.slice(0, 5) + '-' + s.slice(5));
  }
  return codes;
}

module.exports = { generateSecret, generate, verify, otpauthUrl, recoveryCodes, base32Encode, base32Decode };
