// ESP32 gateway baglanti merkezi.
//
// Gateway'ler NAT/modem arkasinda oldugu icin sunucu onlara ulasamaz; bunun
// yerine her gateway WiFi'ye baglaninca wss://<sunucu>/ws/gateway adresine
// kendisi baglanir ve baglantiyi acik tutar. Sunucu etiket verisini bu
// kanaldan gonderir, gateway nRF24 ile ekrana iletip sonucu geri bildirir.
//
// Mesajlar (JSON, tek satir):
//   gw  -> srv  {type:"hello", id, secret, fw, nrf}
//   srv -> gw   {type:"hello_ack", status, name}
//   srv -> gw   {type:"status", status, name}          (durum/isim degisince)
//   gw  -> srv  {type:"telemetry", uptime, rssi, ssid, heap, nrf, error}
//   srv -> gw   {type:"send", reqId, serial:"12345678", fields:{...}}
//               serial: hedef e-paper cihazin 8 haneli seri numarasi; nRF24
//               adresine (BCD) cevirme gateway ve alici tarafinda yapilir.
//   srv -> gw   {type:"send_image", reqId, serial, size, chunk}   (firmware 2.3+)
//               ardindan toplam "size" byte, en fazla "chunk" byte'lik
//               ikili (binary) WebSocket mesajlari halinde gelir. Icerik:
//               24 byte baslik + panel verisi (docs/resim-modu.md). Gateway
//               hepsini alinca "ack" gonderir, nRF ile iletip "result" doner.
//   gw  -> srv  {type:"ack", reqId}                    (istege bagli: "gateway aldi")
//   gw  -> srv  {type:"result", reqId, ok, message}
//   srv -> gw   {type:"command", command:"restart"|"wifi_reset"}
//   srv -> gw   {type:"error", error}                   (ardindan baglanti kapanir)
//
// Faz C (firmware 2.5+):
//   srv -> gw   {type:"device_cmd", reqId, serial, cmd, args}   etiket komutu (LED, sayfa,
//               yenile, uyut, uyandir, aralik, temizle, fabrika ayari, ping); gateway
//               nRF ile [0xA5][kod][arg...] paketi gonderir, "result" ile doner.
//               result'ta etiketten gelen bilgi: {quality, batteryMv, temp, fw, page}
//   gw  -> srv  {type:"device_telemetry", serial, quality, batteryMv, temp, fw, page}
//               (her basarili gonderimden sonra ve ping ile)
//   gw  -> srv  {type:"button", serial, button, event}       butonlu etiket olayi
//   srv -> gw   {type:"config", channel, net:{mode, ip, mask, gateway, dns, proxy, vlan}}
//   srv -> gw   {type:"log_request", reqId, lines}  ->  gw: {type:"log", reqId, lines:[...]}
//   srv -> gw   {type:"diag", reqId, serials:[...]} ->  gw: {type:"diag_result", reqId, result}
//   srv -> gw   {type:"ota", reqId, target:"gateway"|"esl", serial?, url, size, sha256, signature, version}
//   gw  -> srv  {type:"ota_status", reqId, status:"downloading"|"verifying"|"success"|"failed", progress, message}
//   telemetry'e ek: cpu, mem, temp, channel
//
// Kimlik: id = gateway'in MAC adresi (12 hex), secret = gateway'in ilk
// acilista urettigi ve flash'ta sakladigi rastgele anahtar. Sunucu sadece
// secret'in SHA-256 ozetini saklar; ilk goruldugu anda kaydedilir (TOFU),
// sonraki baglantilarda eslesmeyen secret reddedilir.
//
// Not: acik baglantilar bu surecin belleginde tutulur (tek sunucu ornegi).
// Birden fazla sunucu ornegine gecildiginde (yatay olcekleme) baglanti
// yonlendirmesi Redis gibi ortak bir kanala tasinmali.
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { WebSocketServer } = require('ws');
const db = require('./db');
const audit = require('./audit');

const WS_PATH = '/ws/gateway';
const HELLO_TIMEOUT_MS = 10000;
const SEND_TIMEOUT_MS = 20000;
// Resim: WebSocket aktarimi + binlerce nRF paketi + alici durum sorgusu
const IMAGE_TIMEOUT_MS = 90000;
// Gateway kutuphanesi (arduinoWebSockets) 15 KB'tan buyuk mesajlari reddeder.
const IMAGE_CHUNK = 8 * 1024;
const IMAGE_MIN_FW = '2.3.0';
const PING_INTERVAL_MS = 25000;

// "2.10.1" >= "2.3.0" karsilastirmasi
function fwAtLeast(fw, min) {
  const a = String(fw || '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const b = min.split('.').map(Number);
  for (let i = 0; i < b.length; i++) {
    if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i];
  }
  return true;
}

const connections = new Map(); // id -> Connection
// 'online' (gatewayId) / 'offline' (gatewayId): kuyruk dagiticisi dinler.
const events = new EventEmitter();

// ---- Gateway durumu (panelde gosterilen) ----
// Kalici yasam dongusu (state) + calisma anindaki baglanti/telemetri.
const STATUS_LABELS = {
  pending: 'Beklemede',
  registered: 'Kayıtlı',
  awaiting: 'Bağlantı Bekleniyor',
  active: 'Aktif',
  offline: 'Offline',
  error: 'Hata',
  disabled: 'Devre Dışı',
};

function displayStatus(gw, online) {
  if (gw.state !== 'active') return gw.state;
  if (!online) return 'offline';
  if (gw.nrf_ok === false || gw.last_error) return 'error';
  return 'active';
}

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function secretMatches(storedHash, secret) {
  const a = Buffer.from(storedHash, 'hex');
  const b = Buffer.from(sha256(secret), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Baglanti gecmisi (gateway detay sayfasinda gosterilir).
function logEvent(gatewayId, event, ip, detail) {
  db.query('INSERT INTO gateway_events (gateway_id, event, ip, detail) VALUES ($1, $2, $3, $4)', [gatewayId, event, ip || null, detail || null])
    .catch(() => {});
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket.remoteAddress;
}

class Connection {
  constructor(ws, gatewayId, info) {
    this.ws = ws;
    this.id = gatewayId;
    this.info = info; // { ip, connectedAt }
    this.queue = [];  // sirada bekleyen gonderimler
    this.current = null; // { reqId, resolve, timer }
    this.nextReqId = 1;
  }

  sendJson(obj) {
    this.ws.send(JSON.stringify(obj));
  }

  // Gateway ayni anda tek etiket gonderebildigi icin (nRF tek radyo) istekler
  // sirayla, bir oncekinin sonucu gelince gonderilir.
  // onAck: gateway "aldim" dediginde cagrilir (firmware destekliyorsa).
  enqueueSend(serial, fields, onAck) {
    return new Promise((resolve) => {
      this.queue.push({ kind: 'fields', serial, fields, onAck, resolve });
      this.pump();
    });
  }

  enqueueImage(serial, image, onAck, page) {
    return new Promise((resolve) => {
      this.queue.push({ kind: 'image', serial, image, onAck, resolve, page });
      this.pump();
    });
  }

  // Etiket komutu: radyo tek oldugu icin gonderimlerle ayni siradan gecer.
  enqueueCommand(serial, cmd, args) {
    return new Promise((resolve) => {
      this.queue.push({ kind: 'cmd', serial, cmd, args, resolve });
      this.pump();
    });
  }

  ack(reqId) {
    if (this.current && this.current.reqId === reqId && this.current.onAck) {
      const cb = this.current.onAck;
      this.current.onAck = null;
      cb();
    }
  }

  pump() {
    if (this.current || this.queue.length === 0) return;
    const job = this.queue.shift();
    const reqId = String(this.nextReqId++);
    const timer = setTimeout(() => {
      this.finish(reqId, { ok: false, timeout: true, message: 'HATA: Gateway zamaninda cevap vermedi.' });
    }, job.kind === 'image' ? IMAGE_TIMEOUT_MS : SEND_TIMEOUT_MS);
    this.current = { reqId, resolve: job.resolve, onAck: job.onAck, timer };
    try {
      if (job.kind === 'image') {
        this.sendJson({ type: 'send_image', reqId, serial: job.serial, size: job.image.length, chunk: IMAGE_CHUNK, page: job.page || 1 });
        for (let o = 0; o < job.image.length; o += IMAGE_CHUNK) {
          this.ws.send(job.image.subarray(o, o + IMAGE_CHUNK), { binary: true });
        }
      } else if (job.kind === 'cmd') {
        this.sendJson({ type: 'device_cmd', reqId, serial: job.serial, cmd: job.cmd, args: job.args || {} });
      } else {
        this.sendJson({ type: 'send', reqId, serial: job.serial, fields: job.fields });
      }
    } catch (err) {
      this.finish(reqId, { ok: false, message: 'HATA: Gateway\'e gonderilemedi: ' + err.message });
    }
  }

  finish(reqId, result) {
    if (!this.current || this.current.reqId !== reqId) return;
    clearTimeout(this.current.timer);
    const { resolve } = this.current;
    this.current = null;
    resolve(result);
    this.pump();
  }

  // Baglanti koptugunda bekleyenler "disconnected" ile doner (kuyruk isi
  // deneme saymadan yeniden siraya alir).
  failAll(message) {
    if (this.current) this.finish(this.current.reqId, { ok: false, disconnected: true, message });
    for (const job of this.queue.splice(0)) job.resolve({ ok: false, disconnected: true, message });
  }
}

async function handleHello(ws, req, msg) {
  const id = String(msg.id || '').toUpperCase();
  const secret = String(msg.secret || '');
  if (!/^[0-9A-F]{12}$/.test(id) || !/^[0-9a-f]{32,64}$/.test(secret)) {
    ws.send(JSON.stringify({ type: 'error', error: 'bad_hello' }));
    ws.close(4000, 'bad hello');
    return null;
  }
  const ip = clientIp(req);

  let gw = await db.one('SELECT * FROM gateways WHERE id = $1', [id]);
  if (!gw) {
    gw = await db.one(
      `INSERT INTO gateways (id, name, state, secret_hash, first_seen_at)
       VALUES ($1, $2, 'pending', $3, now()) RETURNING *`,
      [id, 'Gateway ' + id.slice(-6), sha256(secret)],
    );
    console.log(`[gw ${id}] yeni gateway, kayit bekliyor`);
    await audit.log(null, 'gateway.first_seen', { entityType: 'gateway', entityId: id, dealerId: null, branchId: null, message: ip });
  } else if (!gw.secret_hash) {
    // Merkez elle kaydetti veya anahtari sifirladi: ilk gelen anahtari kabul et.
    await db.query('UPDATE gateways SET secret_hash = $2 WHERE id = $1', [id, sha256(secret)]);
    console.log(`[gw ${id}] anahtar kaydedildi`);
  } else if (!secretMatches(gw.secret_hash, secret)) {
    console.log(`[gw ${id}] REDDEDILDI: anahtar eslesmiyor (${ip})`);
    logEvent(id, 'rejected', ip, 'anahtar eslesmiyor');
    ws.send(JSON.stringify({ type: 'error', error: 'bad_secret' }));
    ws.close(4001, 'bad secret');
    return null;
  }

  if (ws.readyState !== ws.OPEN) return null; // hello islenirken baglanti koptu

  const old = connections.get(id);
  if (old) {
    old.failAll('HATA: Gateway yeniden baglandi.');
    old.ws.close(4002, 'replaced');
  }

  // Bayiye atanmis ve dogrulanmis baglanti kuran gateway aktif olur.
  const activating = gw.state === 'awaiting';
  gw = await db.one(
    `UPDATE gateways
        SET state = CASE WHEN state = 'awaiting' THEN 'active' ELSE state END,
            activated_at = CASE WHEN state = 'awaiting' THEN now() ELSE activated_at END,
            first_seen_at = COALESCE(first_seen_at, now()),
            connected_at = now(), last_seen_at = now(), last_message_at = now(),
            last_ip = $2, fw_version = $3, nrf_ok = $4
      WHERE id = $1 RETURNING *`,
    [id, ip, String(msg.fw || '').slice(0, 32), !!msg.nrf],
  );
  if (activating) {
    await audit.log(null, 'gateway.activated', { entityType: 'gateway', entityId: id, dealerId: gw.dealer_id, branchId: gw.branch_id });
  }

  const conn = new Connection(ws, id, { ip, connectedAt: gw.connected_at, fw: gw.fw_version });
  connections.set(id, conn);
  conn.sendJson({ type: 'hello_ack', status: gw.state, name: gw.name });
  logEvent(id, 'connected', ip, `fw ${gw.fw_version}`);
  events.emit('online', id);
  console.log(`[gw ${id}] baglandi (${ip}, fw ${gw.fw_version}, nrf ${gw.nrf_ok ? 'hazir' : 'YOK'}, ${gw.state})`);
  return conn;
}

async function handleTelemetry(conn, msg) {
  const num = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
  await db.query(
    `UPDATE gateways
        SET uptime_s = $2, wifi_rssi = $3, wifi_ssid = $4, free_heap = $5, nrf_ok = $6,
            last_error = $7, last_seen_at = now(), last_message_at = now(),
            cpu_pct = COALESCE($8, cpu_pct), mem_pct = COALESCE($9, mem_pct), temperature = COALESCE($10, temperature)
      WHERE id = $1`,
    [
      conn.id, num(msg.uptime), num(msg.rssi), msg.ssid ? String(msg.ssid).slice(0, 64) : null,
      num(msg.heap), !!msg.nrf, msg.error ? String(msg.error).slice(0, 200) : null,
      num(msg.cpu), num(msg.mem), msg.temp != null && Number.isFinite(Number(msg.temp)) ? Number(msg.temp) : null,
    ],
  );
}

// Etiket telemetrisi: baglanti kalitesi, pil, sicaklik, firmware, sayfa.
// Ayni zamanda dolasim (roaming) icin "bu gateway bu etiketi goruyor" kaydi.
async function deviceTelemetry(gatewayId, msg) {
  const serial = String(msg.serial || '');
  if (!/^\d{8}$/.test(serial)) return;
  const num = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const q = num(msg.quality);
  const mv = num(msg.batteryMv);
  const dv = await db.one(
    `UPDATE devices d SET last_seen_at = now(), link_quality = COALESCE($2, link_quality), battery_mv = COALESCE($3, battery_mv),
            battery_pct = COALESCE($4, CASE WHEN $3 IS NOT NULL AND m.battery_mv_full > m.battery_mv_empty
                                         THEN GREATEST(0, LEAST(100, round(($3 - m.battery_mv_empty) * 100.0 / (m.battery_mv_full - m.battery_mv_empty))))::int
                                         ELSE battery_pct END),
            temperature = COALESCE($5, temperature), fw_version = COALESCE($6, fw_version), current_page = COALESCE($7, current_page),
            rssi = COALESCE($8, rssi), lost = FALSE
       FROM screen_models m WHERE d.id = $1 AND m.id = d.model_id
     RETURNING d.id, d.battery_pct, d.dealer_id, d.tenant_id, d.branch_id`,
    [serial, q, mv, num(msg.batteryPct), num(msg.temp), msg.fw ? String(msg.fw).slice(0, 20) : null, num(msg.page), num(msg.rssi)]);
  if (!dv) return;
  await db.query(
    `INSERT INTO device_sightings (device_id, gateway_id, quality, seen_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (device_id, gateway_id) DO UPDATE SET quality = EXCLUDED.quality, seen_at = now()`, [serial, gatewayId, q]);
  events.emit('device_telemetry', { ...dv, gatewayId });
}

async function deviceButton(gatewayId, msg) {
  const serial = String(msg.serial || '');
  if (!/^\d{8}$/.test(serial)) return;
  const payload = { button: Number(msg.button) || 1, event: String(msg.event || 'press').slice(0, 30) };
  await db.query('INSERT INTO device_events (device_id, gateway_id, type, payload) VALUES ($1, $2, $3, $4)', [serial, gatewayId, 'button', JSON.stringify(payload)]);
  await db.query('UPDATE devices SET last_seen_at = now() WHERE id = $1', [serial]);
  events.emit('button', { serial, gatewayId, ...payload });
}

// Gateway'den cevap beklenen istekler (log, teshis).
const pendingReplies = new Map(); // reqId -> {resolve, timer}
function awaitReply(reqId, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { pendingReplies.delete(reqId); resolve(null); }, ms);
    pendingReplies.set(reqId, { resolve: (v) => { clearTimeout(timer); pendingReplies.delete(reqId); resolve(v); } });
  });
}

function attach(httpServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

  httpServer.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname !== WS_PATH) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws, req) => {
    let conn = null;
    let helloStarted = false;
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    const helloTimer = setTimeout(() => {
      if (!conn) ws.close(4003, 'hello timeout');
    }, HELLO_TIMEOUT_MS);

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!conn) {
        if (msg.type === 'hello' && !helloStarted) {
          helloStarted = true;
          clearTimeout(helloTimer);
          handleHello(ws, req, msg)
            .then((c) => { conn = c; })
            .catch((err) => {
              console.error('hello islenemedi:', err.message);
              ws.close(1011, 'server error');
            });
        }
        return;
      }
      if (msg.type === 'ack') {
        conn.ack(String(msg.reqId));
      } else if (msg.type === 'result') {
        db.query('UPDATE gateways SET last_message_at = now(), last_seen_at = now() WHERE id = $1', [conn.id]).catch(() => {});
        conn.finish(String(msg.reqId), {
          ok: !!msg.ok,
          message: String(msg.message || (msg.ok ? 'OK' : 'HATA')),
          info: msg.info && typeof msg.info === 'object' ? msg.info : null,
        });
      } else if (msg.type === 'device_telemetry') {
        deviceTelemetry(conn.id, msg).catch((err) => console.error('etiket telemetrisi yazilamadi:', err.message));
      } else if (msg.type === 'button') {
        deviceButton(conn.id, msg).catch((err) => console.error('buton olayi yazilamadi:', err.message));
      } else if (msg.type === 'log') {
        const lines = (Array.isArray(msg.lines) ? msg.lines : []).slice(-500).map((l) => String(l).slice(0, 500));
        if (lines.length) {
          db.query(`INSERT INTO gateway_logs (gateway_id, level, line) SELECT $1, 'info', unnest($2::text[])`, [conn.id, lines]).catch(() => {});
        }
        const p = pendingReplies.get(String(msg.reqId));
        if (p) p.resolve(lines);
      } else if (msg.type === 'diag_result') {
        const p = pendingReplies.get(String(msg.reqId));
        if (p) p.resolve(msg.result || {});
      } else if (msg.type === 'ota_status') {
        events.emit('ota_status', conn.id, {
          reqId: String(msg.reqId || ''), status: String(msg.status || ''), progress: Number(msg.progress) || 0,
          message: String(msg.message || '').slice(0, 300), version: msg.version ? String(msg.version).slice(0, 32) : null,
        });
      } else if (msg.type === 'telemetry') {
        handleTelemetry(conn, msg).catch((err) => console.error('telemetri yazilamadi:', err.message));
      } else if (msg.type === 'late_result') {
        // Gonderim surerken baglanti kopmus, gateway sonucu yeniden baglaninca
        // bildiriyor (fw 2.4+). Kuyruk, tekrar siraya aldigi isi kapatir.
        events.emit('late_result', conn.id, {
          serial: String(msg.serial || ''), ok: !!msg.ok,
          message: String(msg.message || '').slice(0, 1000), crc: Number(msg.crc) >>> 0,
        });
      }
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (!conn) return;
      conn.failAll('HATA: Gateway baglantisi koptu.');
      if (connections.get(conn.id) === conn) {
        connections.delete(conn.id);
        db.query('UPDATE gateways SET last_seen_at = now() WHERE id = $1', [conn.id]).catch(() => {});
        logEvent(conn.id, 'disconnected', conn.info.ip);
        events.emit('offline', conn.id);
        console.log(`[gw ${conn.id}] baglanti kapandi`);
      }
    });

    ws.on('error', () => {});
  });

  // Olu baglantilari (elektrigi kesilen, WiFi'si kopan gateway'ler) temizle.
  setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, PING_INTERVAL_MS);
}

// ---- HTTP rotalarinin kullandigi islemler ----

function isOnline(id) { return connections.has(id); }

// Kuyruk dagiticisinin kullandigi gonderim: etiketi bagli gateway'e iletir,
// sonucu doner. { ok, message, timeout?, disconnected?, offline? }
async function dispatch(gatewayId, serial, fields, onAck) {
  const conn = connections.get(gatewayId);
  if (!conn) return { ok: false, offline: true, message: 'HATA: Gateway cevrimdisi.' };
  return conn.enqueueSend(serial, fields, onAck);
}

// Resim modu gonderimi. fatal: tekrar denemenin anlami yok (eski firmware).
async function dispatchImage(gatewayId, serial, image, onAck, page) {
  const conn = connections.get(gatewayId);
  if (!conn) return { ok: false, offline: true, message: 'HATA: Gateway cevrimdisi.' };
  if (!fwAtLeast(conn.info.fw, IMAGE_MIN_FW)) {
    return {
      ok: false, fatal: true,
      message: `HATA: Gateway firmware'i resim modunu desteklemiyor (mevcut ${conn.info.fw || '?'}, en az ${IMAGE_MIN_FW} gerekli).`,
    };
  }
  return conn.enqueueImage(serial, image, onAck, page);
}

const CMD_MIN_FW = '2.5.0';
// Etiket komutu (LED, sayfa, yenile...). Doner { ok, message, info, offline?, fatal? }
async function dispatchCommand(gatewayId, serial, cmd, args) {
  const conn = connections.get(gatewayId);
  if (!conn) return { ok: false, offline: true, message: 'HATA: Gateway cevrimdisi.' };
  if (!fwAtLeast(conn.info.fw, CMD_MIN_FW)) {
    return { ok: false, fatal: true, message: `HATA: Gateway firmware'i etiket komutlarini desteklemiyor (mevcut ${conn.info.fw || '?'}, en az ${CMD_MIN_FW}).` };
  }
  return conn.enqueueCommand(serial, cmd, args);
}

// Ag / kanal ayari (gateway NVS'ye yazar, yeniden baslayinca uygular).
function sendConfig(id, config) {
  const conn = connections.get(id);
  if (!conn) return false;
  conn.sendJson({ type: 'config', ...config });
  return true;
}

let replySeq = 1;
async function requestLogs(id, lines = 200) {
  const conn = connections.get(id);
  if (!conn) return null;
  const reqId = 'L' + (replySeq++);
  conn.sendJson({ type: 'log_request', reqId, lines });
  return awaitReply(reqId, 10000);
}

async function requestDiag(id, serials = []) {
  const conn = connections.get(id);
  if (!conn) return null;
  const reqId = 'D' + (replySeq++);
  conn.sendJson({ type: 'diag', reqId, serials: serials.slice(0, 10) });
  return awaitReply(reqId, 30000);
}

// OTA: gateway dosyayi url'den indirir, SHA-256 ve imzayi dogrular.
function sendOta(id, payload) {
  const conn = connections.get(id);
  if (!conn) return false;
  conn.sendJson({ type: 'ota', ...payload });
  return true;
}

function connectionInfo(id) {
  const conn = connections.get(id);
  return conn ? { fw: conn.info.fw, ip: conn.info.ip, busy: !!conn.current, queued: conn.queue.length } : null;
}

function supportsImage(gatewayId) {
  const conn = connections.get(gatewayId);
  return conn ? fwAtLeast(conn.info.fw, IMAGE_MIN_FW) : null;
}

function onlineIds() { return Array.from(connections.keys()); }

async function notifyStatus(id) {
  const conn = connections.get(id);
  if (!conn) return;
  const gw = await db.one('SELECT state, name FROM gateways WHERE id = $1', [id]);
  if (gw) conn.sendJson({ type: 'status', status: gw.state, name: gw.name });
}

function sendCommand(id, command) {
  const conn = connections.get(id);
  if (!conn) return false;
  conn.sendJson({ type: 'command', command });
  return true;
}

function disconnect(id) {
  const conn = connections.get(id);
  if (!conn) return;
  conn.failAll('HATA: Gateway baglantisi sunucu tarafindan kapatildi.');
  conn.ws.close(4004, 'removed');
}

module.exports = {
  STATUS_LABELS, displayStatus,
  IMAGE_MIN_FW, CMD_MIN_FW, fwAtLeast,
  events, attach, isOnline, onlineIds, dispatch, dispatchImage, dispatchCommand, supportsImage, notifyStatus, sendCommand, disconnect,
  sendConfig, requestLogs, requestDiag, sendOta, connectionInfo, deviceTelemetry, deviceButton,
};
