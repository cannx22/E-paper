// Etiket (ESL) komutlari: LED, sayfa, yenile, uyut/uyandir, aralik, temizle,
// fabrika ayari, bul, kaldir, ping.
//
// Komutlar device_commands tablosunda kuyruga alinir; dagitici (queue.js)
// gateway basina radyo tek oldugu icin guncelleme isleriyle ayni sirada,
// isten once gonderir. Gateway etikete nRF ile su paketi yollar:
//   [0xA5][kod][veri...]   (en fazla 32 byte)
// Etiket ACK payload ile [0xA5][kod][durum][pil mV lo/hi][sicaklik][fw maj/min][sayfa]
// doner; gateway bunu "result.info" olarak iletir. Ayrinti: docs/esl-komutlari.md
const db = require('./db');
const { HttpError } = require('./routes/util');

// kod: nRF paketindeki komut kodu; build(args) -> veri baytlari
const LED_COLORS = { off: 0, red: 1, green: 2, blue: 3, yellow: 4, white: 5, cyan: 6, magenta: 7 };
const LED_PATTERNS = { solid: 0, blink: 1, fast: 2, pulse: 3 };
const clampInt = (v, lo, hi, def) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def;
};

const COMMANDS = {
  led: {
    code: 0x01, label: 'LED yak',
    clean(a) {
      const color = LED_COLORS[a.color] !== undefined ? a.color : 'green';
      const pattern = LED_PATTERNS[a.pattern] !== undefined ? a.pattern : 'blink';
      return { color, pattern, seconds: clampInt(a.seconds, 1, 3600, 30) };
    },
    build: (a) => [LED_COLORS[a.color], LED_PATTERNS[a.pattern], a.seconds & 0xff, (a.seconds >> 8) & 0xff],
  },
  page: {
    code: 0x02, label: 'Sayfa değiştir',
    clean: (a) => ({ page: clampInt(a.page, 1, 8, 1), seconds: clampInt(a.seconds, 0, 86400, 0) }),
    build: (a) => [a.page, a.seconds & 0xff, (a.seconds >> 8) & 0xff, (a.seconds >> 16) & 0xff],
  },
  refresh: { code: 0x03, label: 'Ekranı yenile', clean: () => ({}), build: () => [] },
  sleep: { code: 0x04, label: 'Uyut', clean: () => ({}), build: () => [] },
  wake: { code: 0x05, label: 'Uyandır', clean: () => ({}), build: () => [] },
  interval: {
    code: 0x06, label: 'Haberleşme aralığı',
    clean: (a) => ({ seconds: clampInt(a.seconds, 5, 86400, 60) }),
    build: (a) => [a.seconds & 0xff, (a.seconds >> 8) & 0xff, (a.seconds >> 16) & 0xff],
  },
  clear: { code: 0x07, label: 'Ekranı temizle', clean: () => ({}), build: () => [] },
  factory_reset: { code: 0x08, label: 'Fabrika ayarı', clean: () => ({}), build: () => [] },
  find: {
    code: 0x09, label: 'Etiketi bul (LED)',
    clean: (a) => ({ seconds: clampInt(a.seconds, 5, 600, 60) }),
    build: (a) => [a.seconds & 0xff, (a.seconds >> 8) & 0xff],
  },
  remove: { code: 0x0a, label: 'Sistemden çıkar', clean: () => ({}), build: () => [] },
  ping: { code: 0x0b, label: 'Durum sorgula', clean: () => ({}), build: () => [] },
};

const STATUS_LABELS = { queued: 'Bekliyor', sent: 'Gönderildi', acked: 'Tamamlandı', failed: 'Hata', expired: 'Süresi doldu', cancelled: 'İptal' };

// Gateway'e giden mesaj: {cmd, code, data[]}
function wire(type, payload) {
  const c = COMMANDS[type];
  return { code: c.code, data: c.build(payload) };
}

// devices: [{id, gateway_id, dealer_id, tenant_id, branch_id}]
async function enqueue(client, devices, type, args, user, opts = {}) {
  const c = COMMANDS[type];
  if (!c) throw new HttpError(400, 'HATA: Bilinmeyen komut.');
  const payload = c.clean(args || {});
  if (!devices.length) return [];
  const ttlMin = clampInt(opts.ttlMinutes, 1, 7 * 24 * 60, 60);
  // Ayni etikete bekleyen ayni tip komut yenisiyle degisir.
  await client.query(
    `UPDATE device_commands SET status = 'cancelled', message = 'Yeni komutla değiştirildi'
      WHERE device_id = ANY($1) AND type = $2 AND status = 'queued'`, [devices.map((d) => d.id), type]);
  const r = await client.query(
    `INSERT INTO device_commands (device_id, gateway_id, dealer_id, tenant_id, branch_id, type, payload, requested_by, username, expires_at)
     SELECT t.s, t.g, t.d, t.tn, t.b, $1, $2, $3, $4, now() + ($5 || ' minutes')::interval
       FROM unnest($6::text[], $7::text[], $8::bigint[], $9::bigint[], $10::bigint[]) AS t(s, g, d, tn, b)
     RETURNING id, device_id`,
    [type, JSON.stringify(payload), user && user.id ? user.id : null, user ? user.username : 'sistem', String(ttlMin),
      devices.map((d) => d.id), devices.map((d) => d.gateway_id || null), devices.map((d) => d.dealer_id),
      devices.map((d) => d.tenant_id || null), devices.map((d) => d.branch_id || null)]);
  return r.rows;
}

function view(c) {
  return {
    id: Number(c.id), serial: c.device_id, type: c.type, typeLabel: COMMANDS[c.type] ? COMMANDS[c.type].label : c.type,
    payload: c.payload, status: c.status, statusLabel: STATUS_LABELS[c.status] || c.status, attempts: c.attempts,
    message: c.message, username: c.username, gatewayId: c.gateway_id,
    createdAt: c.created_at, sentAt: c.sent_at, ackAt: c.ack_at, expiresAt: c.expires_at,
  };
}

// Komut basarili olunca etiket kaydina yansiyan etkiler.
async function applyEffect(cmd) {
  const p = cmd.payload || {};
  if (cmd.type === 'page') await db.query('UPDATE devices SET current_page = $2 WHERE id = $1', [cmd.device_id, p.page || 1]);
  else if (cmd.type === 'sleep') await db.query('UPDATE devices SET sleeping = TRUE WHERE id = $1', [cmd.device_id]);
  else if (cmd.type === 'wake') await db.query('UPDATE devices SET sleeping = FALSE WHERE id = $1', [cmd.device_id]);
  else if (cmd.type === 'interval') await db.query('UPDATE devices SET wake_interval_s = $2 WHERE id = $1', [cmd.device_id, p.seconds]);
  else if (cmd.type === 'clear' || cmd.type === 'factory_reset' || cmd.type === 'remove') {
    // Ekrandaki goruntu artik bilinmiyor: sonraki gonderim "ayni" sayilmasin.
    await db.query(
      `UPDATE devices SET last_image_hash = NULL, last_content = NULL, page_hashes = '{}'::jsonb, current_page = 1,
              sleeping = FALSE, wake_interval_s = CASE WHEN $2 THEN NULL ELSE wake_interval_s END WHERE id = $1`,
      [cmd.device_id, cmd.type === 'factory_reset']);
  }
}

module.exports = { COMMANDS, LED_COLORS, LED_PATTERNS, STATUS_LABELS, enqueue, wire, view, applyEffect };
