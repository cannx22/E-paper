// Test icin sahte gateway (ESP32 yerine). /ws/gateway protokolunu konusur.
//   const gw = await fakeGateway(base, 'A1B2C3D4E5F6', { fw: '2.5.0' });
//   gw.onCmd = (msg) => ({ ok: true, info: {...} })   // device_cmd cevabi
//   gw.onImage = (msg, buf) => ({ ok: true })          // send_image cevabi
//   gw.received: gelen tum JSON mesajlari
const crypto = require('crypto');
const WebSocket = require('ws');

function fakeGateway(base, id, opts = {}) {
  const url = base.replace(/^http/, 'ws') + '/ws/gateway';
  const secret = opts.secret || crypto.createHash('sha256').update('gw-' + id).digest('hex');
  const gw = {
    id, secret, received: [], images: [], ws: null,
    onCmd: () => ({ ok: true, message: 'OK' }),
    onImage: () => ({ ok: true, message: 'OK' }),
    onLogRequest: () => ['satir 1', 'satir 2'],
    onDiag: (m) => ({ uptime: 100, nrf: true, pings: (m.serials || []).map((s) => ({ serial: s, ok: true, quality: 90 })) }),
    onOta: null,
    send(o) { this.ws.send(JSON.stringify(o)); },
    waitFor(pred, ms = 8000) {
      const until = Date.now() + ms;
      return new Promise((resolve, reject) => {
        const tick = () => {
          const m = this.received.find(pred);
          if (m) return resolve(m);
          if (Date.now() > until) return reject(new Error('mesaj gelmedi'));
          setTimeout(tick, 50);
        };
        tick();
      });
    },
    close() { return new Promise((r) => { if (!this.ws || this.ws.readyState !== 1) return r(); this.ws.once('close', r); this.ws.close(); }); },
  };
  let pendingImage = null;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    gw.ws = ws;
    ws.on('open', () => gw.send({ type: 'hello', id, secret, fw: opts.fw || '2.5.0', nrf: true }));
    ws.on('error', reject);
    ws.on('message', async (data, isBinary) => {
      if (isBinary) {
        if (!pendingImage) return;
        pendingImage.chunks.push(Buffer.from(data));
        pendingImage.got += data.length;
        if (pendingImage.got >= pendingImage.msg.size) {
          const p = pendingImage;
          pendingImage = null;
          const buf = Buffer.concat(p.chunks);
          gw.images.push({ msg: p.msg, buf });
          gw.send({ type: 'ack', reqId: p.msg.reqId });
          const r = await gw.onImage(p.msg, buf);
          gw.send({ type: 'result', reqId: p.msg.reqId, ok: !!r.ok, message: r.message || (r.ok ? 'OK' : 'MAX_RT') });
        }
        return;
      }
      const msg = JSON.parse(String(data));
      gw.received.push(msg);
      if (msg.type === 'hello_ack') resolve(gw);
      else if (msg.type === 'error') reject(new Error('gateway hatasi: ' + msg.error));
      else if (msg.type === 'send_image') pendingImage = { msg, chunks: [], got: 0 };
      else if (msg.type === 'send') {
        gw.send({ type: 'ack', reqId: msg.reqId });
        gw.send({ type: 'result', reqId: msg.reqId, ok: true, message: 'OK' });
      } else if (msg.type === 'device_cmd') {
        gw.send({ type: 'ack', reqId: msg.reqId });
        const r = await gw.onCmd(msg);
        gw.send({ type: 'result', reqId: msg.reqId, ok: !!r.ok, message: r.message || (r.ok ? 'OK' : 'MAX_RT'), info: r.info });
      } else if (msg.type === 'log_request') {
        gw.send({ type: 'log', reqId: msg.reqId, lines: gw.onLogRequest(msg) });
      } else if (msg.type === 'diag') {
        gw.send({ type: 'diag_result', reqId: msg.reqId, result: gw.onDiag(msg) });
      } else if (msg.type === 'ota' && gw.onOta) {
        gw.onOta(msg);
      }
    });
  });
}

module.exports = { fakeGateway };
