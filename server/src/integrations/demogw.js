// Demo icin sanal gateway'ler. Sunucu kendi WebSocket ucuna (ws://127.0.0.1)
// gercek bir ESP32 gibi baglanir: telemetri yollar, etiket gonderimlerini ve
// komutlari cevaplar (%95 basari). Sadece demo kuruluysa calisir; gercek
// gateway'lerle karismaz (kimlikleri DE0000000<firma>A<sube>, anahtarlari demoya ozel).
const WebSocket = require('ws');
const settings = require('../settings');

let port = null;
let sockets = new Map();
let stopped = true;
const telemetryTimers = new Map();
// Uyari ekranlari icin hep dusuk pil / zayif sinyal bildiren etiketler
let weakBattery = new Set();
let weakLink = new Set();

function rand(a, b) { return a + Math.random() * (b - a); }

function connect(id, secret) {
  if (stopped) return;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/gateway`);
  sockets.set(id, ws);
  const started = Date.now();
  let pendingImage = null;
  const send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
  const telemetry = () => send({
    type: 'telemetry', uptime: Math.round((Date.now() - started) / 1000) + 86400, rssi: Math.round(rand(-68, -48)), ssid: 'Magaza-WiFi',
    heap: Math.round(rand(150000, 190000)), nrf: true, error: null, cpu: Math.round(rand(8, 35)), mem: Math.round(rand(30, 55)), temp: Math.round(rand(38, 47) * 10) / 10, channel: 40,
  });
  const answer = (msg) => {
    send({ type: 'ack', reqId: msg.reqId });
    setTimeout(() => {
      const ok = Math.random() < 0.95;
      send({ type: 'result', reqId: msg.reqId, ok, message: ok ? 'OK' : 'MAX_RT: etiket karşılık vermedi' });
      if (ok && msg.serial) {
        send({ type: 'device_telemetry', serial: msg.serial, quality: weakLink.has(msg.serial) ? Math.round(rand(22, 32)) : Math.round(rand(65, 100)),
          batteryMv: weakBattery.has(msg.serial) ? Math.round(rand(2360, 2400)) : Math.round(rand(2750, 3000)), temp: Math.round(rand(20, 25)), fw: '1.4.2', page: msg.page || 1 });
      }
    }, Math.round(rand(250, 900)));
  };
  ws.on('open', () => send({ type: 'hello', id, secret, fw: '2.5.0', nrf: true }));
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      if (!pendingImage) return;
      pendingImage.got += data.length;
      if (pendingImage.got >= pendingImage.msg.size) { const m = pendingImage.msg; pendingImage = null; answer(m); }
      return;
    }
    let msg;
    try { msg = JSON.parse(String(data)); } catch { return; }
    if (msg.type === 'hello_ack') {
      telemetry();
      clearInterval(telemetryTimers.get(id));
      telemetryTimers.set(id, setInterval(telemetry, 30000));
    } else if (msg.type === 'send_image') pendingImage = { msg, got: 0 };
    else if (msg.type === 'send') answer(msg);
    else if (msg.type === 'device_cmd') {
      send({ type: 'ack', reqId: msg.reqId });
      setTimeout(() => send({ type: 'result', reqId: msg.reqId, ok: true, message: 'OK',
        info: { quality: weakLink.has(msg.serial) ? 28 : Math.round(rand(70, 100)), batteryMv: weakBattery.has(msg.serial) ? 2380 : Math.round(rand(2750, 3000)), temp: 22, fw: '1.4.2', page: 1 } }), 300);
    } else if (msg.type === 'log_request') {
      send({ type: 'log', reqId: msg.reqId, lines: ['[demo] sanal gateway', '[nrf] kanal 40, 250 kbps', '[ws] sunucuya bagli'] });
    } else if (msg.type === 'diag') {
      send({ type: 'diag_result', reqId: msg.reqId, result: { uptime: 86400, nrf: true, pings: (msg.serials || []).map((s) => ({ serial: s, ok: true, quality: Math.round(rand(70, 100)) })) } });
    }
  });
  const retry = () => {
    clearInterval(telemetryTimers.get(id));
    if (sockets.get(id) === ws) sockets.delete(id);
    if (!stopped) setTimeout(() => { if (!sockets.has(id)) connect(id, secret); }, 5000).unref();
  };
  ws.on('close', retry);
  ws.on('error', () => {});
}

async function start(listenPort) {
  if (listenPort) port = listenPort;
  if (!port) return;
  const s = await settings.get('demo');
  if (!s || !s.gateways || !s.salt) return;
  stopped = false;
  weakBattery = new Set((s.weak && s.weak.battery) || []);
  weakLink = new Set((s.weak && s.weak.link) || []);
  const { demoSecret } = require('./demo');
  for (const id of s.gateways) if (!sockets.has(id)) connect(id, demoSecret(s.salt, id));
}

// Baglantilari kapatir; sunucu tarafi kopma kaydini yazana kadar bekler (en fazla 2 sn).
function stop() {
  stopped = true;
  for (const t of telemetryTimers.values()) clearInterval(t);
  telemetryTimers.clear();
  const waits = [];
  for (const ws of sockets.values()) {
    if (ws.readyState === WebSocket.CLOSED) continue;
    waits.push(new Promise((r) => ws.once('close', r)));
    try { ws.close(); } catch { /* yut */ }
  }
  sockets = new Map();
  if (!waits.length) return Promise.resolve();
  const timeout = new Promise((r) => setTimeout(r, 2000).unref());
  return Promise.race([Promise.all(waits).then(() => new Promise((r) => setTimeout(r, 300))), timeout]);
}

module.exports = { start, stop };
