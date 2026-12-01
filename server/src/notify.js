// Bildirim cikis kutusu: e-posta, SMS, WhatsApp, Telegram, Slack/Teams,
// webhook. Mesajlar once outbox_messages tablosuna yazilir, arka planda
// gonderilir (hata olursa artan aralikla 5 kez denenir). Saglayicilar
// adaptordur; ayarlar Sistem Ayarlari > Bildirim Kanallari'ndan gelir.
//
// MAIL_TRANSPORT=memory (test): gercekten gondermez, "sent" isaretler.
const crypto = require('crypto');
const db = require('./db');
const settings = require('./settings');
const secrets = require('./secrets');

const MAX_ATTEMPTS = 5;
let timer = null;
let running = false;
const memory = []; // test icin gonderilenler

async function enqueue(channel, recipient, subject, body, meta = {}, tenantId = null) {
  if (!recipient) return null;
  const r = await db.one(
    `INSERT INTO outbox_messages (channel, recipient, subject, body, meta, tenant_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [channel, String(recipient).slice(0, 300), subject ? String(subject).slice(0, 300) : null, String(body), JSON.stringify(meta), tenantId],
  );
  setImmediate(() => pump().catch(() => {}));
  return r.id;
}

function email(to, subject, text, meta, tenantId) {
  return enqueue('email', to, subject, text, meta, tenantId);
}

// ---- Saglayicilar ----
async function channelConfig(channel) {
  const all = (await settings.get('notify_channels')) || {};
  return all[channel] || {};
}

async function sendEmail(m) {
  const cfg = await channelConfig('email');
  if (process.env.MAIL_TRANSPORT === 'memory') { memory.push(m); return 'memory'; }
  if (!cfg.host) throw new Error('SMTP ayarlanmadı (Sistem Ayarları → Bildirim Kanalları).');
  const nodemailer = require('nodemailer');
  const t = nodemailer.createTransport({
    host: cfg.host, port: Number(cfg.port) || 587, secure: !!cfg.secure,
    auth: cfg.user ? { user: cfg.user, pass: secrets.decrypt(cfg.pass) || '' } : undefined,
  });
  const info = await t.sendMail({ from: cfg.from || cfg.user, to: m.recipient, subject: m.subject || '', text: m.body });
  return info.messageId;
}

async function postJson(url, body, headers = {}) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.status;
}

// SMS: Netgsm ve Ileti Merkezi HTTP API'leri (hesap bilgisi ayarlardan).
async function sendSms(m) {
  const cfg = await channelConfig('sms');
  if (process.env.MAIL_TRANSPORT === 'memory') { memory.push(m); return 'memory'; }
  const pass = secrets.decrypt(cfg.pass) || '';
  if (cfg.provider === 'netgsm') {
    const u = new URL('https://api.netgsm.com.tr/sms/send/get');
    u.search = new URLSearchParams({ usercode: cfg.user || '', password: pass, gsmno: m.recipient, message: m.body, msgheader: cfg.sender || '' }).toString();
    const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
    const t = await r.text();
    if (!/^(00|01|02)/.test(t.trim())) throw new Error('Netgsm: ' + t.slice(0, 100));
    return t.trim();
  }
  if (cfg.provider === 'iletimerkezi') {
    return postJson('https://api.iletimerkezi.com/v1/send-sms/json', {
      request: { authentication: { key: cfg.user, hash: pass }, order: { sender: cfg.sender, message: { text: m.body, receipents: { number: [m.recipient] } } } },
    });
  }
  throw new Error('SMS sağlayıcısı ayarlanmadı.');
}

async function sendWhatsApp(m) {
  const cfg = await channelConfig('whatsapp');
  if (process.env.MAIL_TRANSPORT === 'memory') { memory.push(m); return 'memory'; }
  if (!cfg.phoneNumberId) throw new Error('WhatsApp Business ayarlanmadı.');
  return postJson(`https://graph.facebook.com/v19.0/${cfg.phoneNumberId}/messages`,
    { messaging_product: 'whatsapp', to: m.recipient, type: 'text', text: { body: m.body } },
    { Authorization: 'Bearer ' + (secrets.decrypt(cfg.token) || '') });
}

async function sendTelegram(m) {
  const cfg = await channelConfig('telegram');
  if (process.env.MAIL_TRANSPORT === 'memory') { memory.push(m); return 'memory'; }
  const token = secrets.decrypt(cfg.token);
  if (!token) throw new Error('Telegram botu ayarlanmadı.');
  return postJson(`https://api.telegram.org/bot${token}/sendMessage`, { chat_id: m.recipient, text: (m.subject ? m.subject + '\n' : '') + m.body });
}

// Slack / Teams: alici bir gelen webhook adresidir.
async function sendChatWebhook(m) {
  if (process.env.MAIL_TRANSPORT === 'memory') { memory.push(m); return 'memory'; }
  const text = (m.subject ? `*${m.subject}*\n` : '') + m.body;
  return postJson(m.recipient, m.channel === 'teams' ? { text } : { text });
}

// Imzali webhook (HMAC-SHA256, X-ESL-Signature: sha256=<hex>).
async function sendWebhook(m) {
  const meta = m.meta || {};
  const body = JSON.stringify(meta.payload || { subject: m.subject, body: m.body });
  if (process.env.MAIL_TRANSPORT === 'memory') { memory.push(m); return 'memory'; }
  const secret = meta.secretRef ? secrets.decrypt(meta.secretRef) : '';
  const sig = crypto.createHmac('sha256', secret || '').update(body).digest('hex');
  const r = await fetch(m.recipient, {
    method: 'POST', body, signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', 'X-ESL-Signature': 'sha256=' + sig, 'X-ESL-Event': String(meta.event || ''), 'X-ESL-Delivery': String(m.id) },
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.status;
}

// Mobil push: PWA icin Web Push (ileride), su an panel ici bildirim.
async function sendPush(m) {
  const meta = m.meta || {};
  if (meta.userId) {
    await db.query(
      `INSERT INTO user_notifications (user_id, title, body, link) VALUES ($1, $2, $3, $4)`,
      [meta.userId, m.subject || 'Bildirim', m.body, meta.link || null],
    ).catch(() => {});
  }
  return 'inbox';
}

const SENDERS = { email: sendEmail, sms: sendSms, whatsapp: sendWhatsApp, telegram: sendTelegram, slack: sendChatWebhook, teams: sendChatWebhook, webhook: sendWebhook, push: sendPush };

async function pump() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const m = await db.one(
        `UPDATE outbox_messages SET attempts = attempts + 1
          WHERE id = (SELECT id FROM outbox_messages WHERE status = 'queued'
                        AND (attempts = 0 OR created_at + (power(2, attempts) || ' minutes')::interval < now())
                      ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING *`,
      );
      if (!m) break;
      try {
        await SENDERS[m.channel](m);
        await db.query(`UPDATE outbox_messages SET status = 'sent', sent_at = now(), last_error = NULL WHERE id = $1`, [m.id]);
      } catch (err) {
        await db.query(
          `UPDATE outbox_messages SET status = CASE WHEN attempts >= $2 THEN 'failed' ELSE 'queued' END, last_error = $3 WHERE id = $1`,
          [m.id, MAX_ATTEMPTS, String(err.message).slice(0, 500)],
        );
      }
    }
  } finally {
    running = false;
  }
}

function start() {
  timer = setInterval(() => pump().catch((e) => console.error('[bildirim]', e.message)), 30000);
  timer.unref();
  setImmediate(() => pump().catch(() => {}));
}

module.exports = { enqueue, email, pump, start, memory, SENDERS };
