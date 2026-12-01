// Kalici guncelleme kuyrugu ve dagitici.
//
// - Isler update_jobs tablosunda durur; sunucu yeniden baslasa da kaybolmaz.
// - Dagitici her cevrimici gateway icin ayni anda tek is gonderir (nRF tek
//   radyo). Siradaki is: en yuksek oncelik, sonra en eski.
// - Gateway cevrimdisiyken is bekler; gateway baglaninca hemen devam eder.
// - Basarisiz is artan aralikla yeniden denenir; denemeler bitince cihaza
//   ulasilamadiysa "unreachable", diger durumlarda "failed" olur.
// - Ayni cihaza yeni is gelince henuz gonderilmemis eski is iptal edilir.
// - Kayitli cihazin gateway'i degisirse bekleyen isler yeni gateway'e gecer.
//
// Tek sunucu orneginde calisir; is secimi FOR UPDATE SKIP LOCKED ile yapildigi
// icin birden fazla ornege gecildiginde de ayni is iki kez gonderilmez.
const db = require('./db');
const hub = require('./gateways');
const audit = require('./audit');
const settings = require('./settings');
const commands = require('./commands');

// Yeniden deneme bekleme sureleri (sn). QUEUE_RETRY_DELAYS="1,2" ile (test icin) degistirilebilir.
const RETRY_DELAYS_S = (process.env.QUEUE_RETRY_DELAYS || '30,120,600,1800').split(',').map(Number).filter((n) => n > 0);
const INTER_JOB_DELAY_MS = 150;
const TICK_MS = 2000;
const ACTIVE = ['queued', 'sending', 'received'];
const FINAL = ['success', 'unreachable', 'failed', 'cancelled', 'expired'];

const STATUS_LABELS = {
  queued: 'Bekliyor', sending: 'Gönderiliyor', received: 'Gateway aldı', success: 'Başarılı',
  unreachable: 'Cihaz ulaşılamıyor', failed: 'Hata', cancelled: 'İptal', expired: 'Süresi doldu',
};

const busy = new Set();       // su an is gonderen gateway'ler
const waiters = new Map();    // jobId -> [fn(update)]
let timer = null;
let stopping = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isUnreachable(message) {
  return /MAX_RT|karsilik yok|karşılık yok|ulasilamiyor|ulaşılamıyor/i.test(message || '');
}

function notify(jobId, update) {
  const list = waiters.get(jobId);
  if (!list) return;
  waiters.delete(jobId);
  for (const fn of list) fn(update);
}

// Tekli gonderimde ilk denemenin sonucunu bekler (veya zaman asimi).
function waitForAttempt(jobId, timeoutMs) {
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      const list = waiters.get(jobId) || [];
      waiters.set(jobId, list.filter((f) => f !== done));
      resolve({ status: 'queued', timeout: true });
    }, timeoutMs);
    const done = (u) => { clearTimeout(t); resolve(u); };
    const list = waiters.get(jobId) || [];
    list.push(done);
    waiters.set(jobId, list);
  });
}

// ---- Kuyruga ekleme ----
// items: [{ serial, dealerId, branchId, gatewayId, fixedGateway, fields,
//           image?, imageHash?, designId?, designVersion? }]
//   image (Buffer) verilirse is resim modundadir (kind = 'image'); fields o
//   durumda tasarima doldurulan veriyi tutar (gecmiste gosterilir).
// opts: { batchId, priority, user }
async function enqueue(client, items, opts = {}) {
  if (!items.length) return [];
  const s = await settings.all();
  const maxAttempts = Math.max(1, Math.min(10, Number(s.queue_max_attempts) || 3));
  const ttlHours = Math.max(1, Number(s.queue_ttl_hours) || 72);
  const serials = items.map((i) => i.serial);
  // Ayni cihaza giden, henuz gonderilmemis eski isler gecersiz.
  const sup = await client.query(
    `UPDATE update_jobs SET status = 'cancelled', finished_at = now(), updated_at = now(),
                            last_message = 'Daha yeni bir güncelleme ile değiştirildi'
      WHERE status = 'queued' AND (serial, page) IN (SELECT * FROM unnest($1::text[], $2::int[])) RETURNING batch_id`,
    [serials, items.map((i) => i.page || 1)],
  );
  const r = await client.query(
    `INSERT INTO update_jobs (batch_id, dealer_id, branch_id, serial, gateway_id, fixed_gateway, fields,
                              priority, max_attempts, expires_at, created_by, username,
                              kind, image, image_hash, design_id, design_version, tenant_id, page)
     SELECT $1, t.d, t.b, t.s, t.g, t.f, t.j::jsonb, $2, $3, now() + ($4 || ' hours')::interval, $5, $6,
            CASE WHEN t.img IS NULL THEN 'fields' ELSE 'image' END, t.img, t.ih, t.di, t.dv, t.tn, t.pg
       FROM unnest($7::text[], $8::bigint[], $9::bigint[], $10::text[], $11::boolean[], $12::text[],
                   $13::bytea[], $14::text[], $15::bigint[], $16::int[], $17::bigint[], $18::int[]) AS t(s, d, b, g, f, j, img, ih, di, dv, tn, pg)
     RETURNING id, serial`,
    [
      opts.batchId || null, opts.priority || 0, maxAttempts, String(ttlHours),
      opts.user && opts.user.id ? opts.user.id : null, opts.user ? opts.user.username : null,
      serials, items.map((i) => i.dealerId || null), items.map((i) => i.branchId || null),
      items.map((i) => i.gatewayId || null), items.map((i) => !!i.fixedGateway), items.map((i) => JSON.stringify(i.fields)),
      items.map((i) => i.image || null), items.map((i) => i.imageHash || null),
      items.map((i) => i.designId || null), items.map((i) => i.designVersion || null),
      items.map((i) => i.tenantId || null), items.map((i) => i.page || 1),
    ],
  );
  const batchIds = [...new Set(sup.rows.map((x) => x.batch_id).filter(Boolean))];
  if (batchIds.length) setImmediate(() => closeBatches(batchIds).catch(() => {}));
  return r.rows;
}

// Resim isleri goruntuyu (30-80 KB) saklar. Biten (basarili/iptal) islerin
// goruntusu 7 gun sonra silinir; cihazin ekrandaki son goruntusu korunur.
// Basarisiz isler tekrar denenebilsin diye dokunulmaz.
const IMAGE_CLEANUP_MS = 60 * 60 * 1000;
let lastImageCleanup = 0;
async function cleanupImages() {
  if (Date.now() - lastImageCleanup < IMAGE_CLEANUP_MS) return;
  lastImageCleanup = Date.now();
  await db.query(
    `UPDATE update_jobs j SET image = NULL
      WHERE j.kind = 'image' AND j.image IS NOT NULL AND j.status IN ('success', 'cancelled')
        AND j.finished_at < now() - interval '7 days'
        AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.last_image_job_id = j.id)`,
  );
}

// ---- Dolasim (roaming) ve yuk dengeleme ----
// Etiketin gateway'i 2 dakikadan uzun suredir cevrimdisiysa ve etiketi ayni
// subedeki cevrimici baska bir gateway son 24 saatte gormusse (telemetri),
// etiket en iyi baglanti kalitesine sahip gateway'e gecer (auto_roam acik ise).
// Yuk dengeleme: bir gateway'in kuyrugu esigi asarsa bekleyen isler, etiketi
// iyi kaliteyle goren ve kuyrugu yarisindan az olan komsu gateway'e aktarilir.
const ROAM_EVERY_MS = Number(process.env.ROAM_EVERY_MS) || 30 * 1000;
let lastRoam = 0;
async function roam() {
  if (Date.now() - lastRoam < ROAM_EVERY_MS) return;
  lastRoam = Date.now();
  const online = hub.onlineIds();
  if (!online.length) return;
  const offlineSec = Math.max(5, Number(process.env.ROAM_OFFLINE_S) || 120);
  const moved = await db.query(
    `WITH cand AS (
       SELECT DISTINCT ON (d.id) d.id, d.gateway_id AS old_gw, s.gateway_id AS new_gw, s.quality
         FROM devices d
         JOIN gateways og ON og.id = d.gateway_id
         JOIN device_sightings s ON s.device_id = d.id AND s.gateway_id <> d.gateway_id AND s.seen_at > now() - interval '24 hours'
         JOIN gateways ng ON ng.id = s.gateway_id AND ng.state = 'active'
                         AND ng.tenant_id IS NOT DISTINCT FROM d.tenant_id AND ng.branch_id IS NOT DISTINCT FROM d.branch_id
        WHERE d.auto_roam AND d.state = 'active' AND NOT (d.gateway_id = ANY($1)) AND s.gateway_id = ANY($1)
          AND COALESCE(og.last_seen_at, og.created_at) < now() - ($2 || ' seconds')::interval
        ORDER BY d.id, s.quality DESC NULLS LAST, s.seen_at DESC)
     UPDATE devices d SET gateway_id = c.new_gw FROM cand c WHERE d.id = c.id
     RETURNING d.id, c.old_gw, c.new_gw, d.dealer_id, d.tenant_id, d.branch_id`, [online, String(offlineSec)]);
  for (const m of moved.rows) {
    await db.query('INSERT INTO device_events (device_id, gateway_id, type, payload) VALUES ($1, $2, $3, $4)',
      [m.id, m.new_gw, 'roam', JSON.stringify({ from: m.old_gw, to: m.new_gw })]);
  }
  if (moved.rowCount) {
    await audit.log(null, 'device.roamed', {
      username: 'sistem', entityType: 'device', dealerId: moved.rows[0].dealer_id, tenantId: moved.rows[0].tenant_id,
      message: `${moved.rowCount} etiket çevrimdışı gateway'den komşu gateway'e geçti`,
      details: { moves: moved.rows.slice(0, 200).map((m) => ({ serial: m.id, from: m.old_gw, to: m.new_gw })) },
    });
  }
  const threshold = Math.max(1, Number(await settings.get('lb_queue_threshold')) || 200);
  await db.query(
    `WITH load AS (SELECT gateway_id, count(*)::int AS n FROM update_jobs WHERE status = 'queued' AND gateway_id = ANY($1) GROUP BY gateway_id),
          cand AS (
       SELECT DISTINCT ON (j.id) j.id, s.gateway_id AS new_gw
         FROM update_jobs j
         JOIN load l ON l.gateway_id = j.gateway_id AND l.n > $2
         JOIN devices d ON d.id = j.serial
         JOIN device_sightings s ON s.device_id = j.serial AND s.gateway_id <> j.gateway_id AND s.quality >= 60 AND s.seen_at > now() - interval '24 hours'
         JOIN gateways ng ON ng.id = s.gateway_id AND ng.state = 'active' AND ng.tenant_id IS NOT DISTINCT FROM d.tenant_id
         LEFT JOIN load nl ON nl.gateway_id = s.gateway_id
        WHERE j.status = 'queued' AND NOT j.fixed_gateway AND d.auto_roam AND s.gateway_id = ANY($1)
          AND COALESCE(nl.n, 0) < l.n / 2
        ORDER BY j.id, s.quality DESC
        LIMIT 500)
     UPDATE update_jobs j SET gateway_id = c.new_gw, fixed_gateway = TRUE, updated_at = now(),
            last_message = 'Yük dengeleme: komşu gateway üzerinden gönderilecek'
       FROM cand c WHERE j.id = c.id`, [online, threshold]);
}

// Uzun suredir haber alinamayan etiket "kayip" sayilir (varsayilan 7 gun).
let lastLost = 0;
async function markLost() {
  if (Date.now() - lastLost < 10 * 60 * 1000) return;
  lastLost = Date.now();
  const days = Math.max(1, Number(await settings.get('device_lost_days')) || 7);
  const r = await db.query(
    `UPDATE devices SET lost = TRUE WHERE NOT lost AND state = 'active'
        AND COALESCE(last_seen_at, last_ok_at) < now() - ($1 || ' days')::interval RETURNING id`, [String(days)]);
  if (r.rowCount) {
    await db.query(`INSERT INTO device_events (device_id, type, payload) SELECT unnest($1::text[]), 'lost', $2`, [r.rows.map((x) => x.id), JSON.stringify({ days })]);
  }
}

// ---- Bakim: suresi dolan, devre disi cihaz, gateway degisimi ----
async function maintenance() {
  await cleanupImages();
  await roam();
  await markLost();
  await db.query(
    `UPDATE device_commands c SET gateway_id = d.gateway_id
       FROM devices d WHERE c.status = 'queued' AND d.id = c.device_id AND c.gateway_id IS DISTINCT FROM d.gateway_id`);
  await db.query(`UPDATE device_commands SET status = 'expired', message = 'Süresi doldu (gönderilemedi)' WHERE status = 'queued' AND expires_at < now()`);
  await db.query(
    `UPDATE update_jobs j SET gateway_id = d.gateway_id, branch_id = COALESCE(d.branch_id, j.branch_id), updated_at = now()
       FROM devices d
      WHERE j.status = 'queued' AND NOT j.fixed_gateway AND d.id = j.serial AND j.gateway_id IS DISTINCT FROM d.gateway_id`,
  );
  const ended = await db.query(
    `UPDATE update_jobs j SET status = CASE WHEN j.expires_at < now() THEN 'expired' ELSE 'cancelled' END,
                              last_message = CASE WHEN j.expires_at < now() THEN 'Süresi doldu (gönderilemedi)' ELSE 'Cihaz devre dışı' END,
                              finished_at = now(), updated_at = now()
      WHERE j.status = 'queued'
        AND (j.expires_at < now() OR EXISTS (SELECT 1 FROM devices d WHERE d.id = j.serial AND d.state = 'disabled'))
      RETURNING id, batch_id, status`,
  );
  // Ayni cihaza daha yeni bir is varsa eskisi gecersiz. (Yeni is geldiginde
  // eskisi gonderilmekteyse iptal edilemez; baglanti kopup ya da hata alip
  // siraya geri donerse burada iptal edilir, iki is birbirini tekrar denemez.)
  const superseded = await db.query(
    `UPDATE update_jobs j SET status = 'cancelled', last_message = 'Daha yeni bir güncelleme ile değiştirildi',
                              finished_at = now(), updated_at = now()
      WHERE j.status = 'queued'
        AND EXISTS (SELECT 1 FROM update_jobs n WHERE n.serial = j.serial AND n.page = j.page AND n.id > j.id AND n.status IN ('queued', 'sending', 'received'))
      RETURNING id, batch_id, status`,
  );
  ended.rows.push(...superseded.rows);
  for (const row of ended.rows) notify(row.id, { status: row.status, final: true });
  const batchIds = [...new Set(ended.rows.map((x) => x.batch_id).filter(Boolean))];
  if (batchIds.length) await closeBatches(batchIds);
}

async function closeBatches(batchIds) {
  await db.query(
    `UPDATE update_batches b SET finished_at = now()
      WHERE b.id = ANY($1) AND b.finished_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM update_jobs j WHERE j.batch_id = b.id AND j.status IN ('queued', 'sending', 'received'))`,
    [batchIds],
  );
}

// ---- Dagitim ----
async function claimNext(gatewayId) {
  return db.one(
    `UPDATE update_jobs SET status = 'sending', attempts = attempts + 1, started_at = COALESCE(started_at, now()), updated_at = now()
      WHERE id = (
        SELECT j.id FROM update_jobs j
          JOIN gateways g ON g.id = j.gateway_id
          LEFT JOIN dealers dl ON dl.id = j.dealer_id
         WHERE j.status = 'queued' AND j.gateway_id = $1 AND j.next_attempt_at <= now()
           AND g.state = 'active' AND dl.active IS NOT FALSE
         ORDER BY j.priority DESC, j.id
         LIMIT 1
         FOR UPDATE OF j SKIP LOCKED)
      RETURNING *`,
    [gatewayId],
  );
}

async function finishJob(job, status, message, gatewayId) {
  const row = await db.one(
    `UPDATE update_jobs SET status = $2, last_message = $3, finished_at = now(), updated_at = now()
      WHERE id = $1 RETURNING *`,
    [job.id, status, message],
  );
  const ok = status === 'success';
  const device = await db.one('SELECT name, last_content AS before FROM devices WHERE id = $1', [job.serial]);
  const isImage = job.kind === 'image';
  if (device && (job.page || 1) > 1) {
    // Ek sayfa (butonlu / cok sayfali etiket): ozeti page_hashes'te tutulur.
    if (ok) await db.query(`UPDATE devices SET page_hashes = page_hashes || jsonb_build_object($2::text, $3::text), last_seen_at = now() WHERE id = $1`, [job.serial, String(job.page), job.image_hash || '']);
  } else if (device) {
    await db.query(
      `UPDATE devices SET last_update_at = now(), last_update_ok = $2, last_update_message = $3,
                          last_ok_at = CASE WHEN $2 THEN now() ELSE last_ok_at END,
                          last_content = CASE WHEN $2 THEN $4::jsonb ELSE last_content END,
                          design_id = CASE WHEN $2 THEN $5 ELSE design_id END,
                          last_image_job_id = CASE WHEN $2 AND $6 THEN $7 WHEN $2 THEN NULL ELSE last_image_job_id END,
                          last_image_hash = CASE WHEN $2 AND $6 THEN $8 WHEN $2 THEN NULL ELSE last_image_hash END,
                          last_seen_at = CASE WHEN $2 THEN now() ELSE last_seen_at END, lost = CASE WHEN $2 THEN FALSE ELSE lost END
        WHERE id = $1`,
      [job.serial, ok, message, JSON.stringify(job.fields), isImage ? job.design_id : null, isImage, job.id, job.image_hash || null],
    );
  }
  const gw = await db.one('SELECT name FROM gateways WHERE id = $1', [gatewayId]);
  await audit.log(job.created_by ? { id: job.created_by, username: job.username } : null, 'label.send', {
    username: job.username || 'sistem',
    entityType: 'device', entityId: job.serial, dealerId: job.dealer_id, tenantId: job.tenant_id || null, branchId: job.branch_id,
    success: ok, message,
    details: {
      serial: job.serial, gatewayId, gatewayName: gw ? gw.name : null, deviceName: device ? device.name : null,
      fields: job.fields, before: device ? device.before : null, jobId: job.id, batchId: job.batch_id, attempts: job.attempts,
      mode: isImage ? 'image' : 'fields', designId: job.design_id || null, designVersion: job.design_version || null, page: job.page || 1,
    },
  });
  if (job.batch_id) await closeBatches([job.batch_id]);
  delete row.image;
  notify(job.id, { status, message, final: true, job: row });
}

async function processJob(job, gatewayId) {
  const onAck = () => {
    db.query(`UPDATE update_jobs SET status = 'received', updated_at = now() WHERE id = $1 AND status = 'sending'`, [job.id]).catch(() => {});
  };
  if (job.kind === 'image' && !job.image) {
    await finishJob(job, 'failed', 'HATA: Görüntü verisi artık yok; tasarımı yeniden gönderin.', gatewayId);
    return;
  }
  const result = job.kind === 'image'
    ? await hub.dispatchImage(gatewayId, job.serial, job.image, onAck, job.page || 1)
    : await hub.dispatch(gatewayId, job.serial, job.fields, onAck);
  if (result.ok) {
    await finishJob(job, 'success', result.message, gatewayId);
    return;
  }
  if (result.fatal) {
    await finishJob(job, 'failed', result.message, gatewayId);
    return;
  }
  if (result.offline || result.disconnected) {
    // Gateway'in hatasi degil baglanti: deneme sayilmadan siraya geri don.
    await db.query(
      `UPDATE update_jobs SET status = 'queued', attempts = GREATEST(attempts - 1, 0), last_message = $2, updated_at = now() WHERE id = $1`,
      [job.id, 'Gateway bağlantısı koptu, tekrar sıraya alındı'],
    );
    notify(job.id, { status: 'queued', message: 'Gateway bağlantısı koptu; bağlanınca gönderilecek.', willRetry: true });
    return;
  }
  if (job.attempts >= job.max_attempts) {
    await finishJob(job, isUnreachable(result.message) ? 'unreachable' : 'failed', result.message, gatewayId);
    return;
  }
  const delay = RETRY_DELAYS_S[Math.min(job.attempts - 1, RETRY_DELAYS_S.length - 1)];
  await db.query(
    `UPDATE update_jobs SET status = 'queued', last_message = $2, next_attempt_at = now() + ($3 || ' seconds')::interval, updated_at = now() WHERE id = $1`,
    [job.id, result.message, String(delay)],
  );
  notify(job.id, { status: 'queued', message: result.message, willRetry: true, retryIn: delay, attempt: job.attempts, maxAttempts: job.max_attempts });
}

// Baglanti koptugu icin siraya geri alinmis isin sonucu sonradan geldi.
// Eslesme: ayni gateway + seri no, son 15 dk'da "baglanti koptu" ile siraya
// donmus is; resim isinde blob basligindaki CRC32 de ayni olmali. Basariliysa
// is kapatilir (etikete ikinci kez gonderilmez); basarisizsa normal tekrar
// denemesine birakilir.
async function onLateResult(gatewayId, r) {
  if (!r.ok || !/^\d{8}$/.test(r.serial)) return;
  const job = await db.one(
    `SELECT * FROM update_jobs
      WHERE gateway_id = $1 AND serial = $2 AND status = 'queued'
        AND last_message LIKE 'Gateway bağlantısı koptu%' AND updated_at > now() - interval '15 minutes'
      ORDER BY id DESC LIMIT 1`,
    [gatewayId, r.serial],
  );
  if (!job) return;
  if (job.kind === 'image') {
    if (!job.image || job.image.length < 20 || job.image.readUInt32LE(16) !== r.crc) return;
  } else if (r.crc) {
    return;
  }
  const claimed = await db.one(
    `UPDATE update_jobs SET status = 'sending', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING *`,
    [job.id],
  );
  if (!claimed) return;
  console.log(`[kuyruk] is ${job.id} (${r.serial}): baglanti koptuktan sonra gelen sonuc ile tamamlandi`);
  await finishJob(claimed, 'success', r.message + ' (sonuç bağlantı yeniden kurulunca bildirildi)', gatewayId);
}

// ---- Etiket komutlari ----
// Komutlar kisa oldugu icin bekleyen guncellemelerden once gonderilir.
async function claimCommand(gatewayId) {
  return db.one(
    `UPDATE device_commands SET status = 'sent', attempts = attempts + 1, sent_at = now()
      WHERE id = (SELECT c.id FROM device_commands c
                   WHERE c.status = 'queued' AND c.gateway_id = $1 AND c.expires_at > now()
                   ORDER BY c.id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING *`, [gatewayId]);
}

const CMD_MAX_ATTEMPTS = 3;
async function processCommand(cmd, gatewayId) {
  const w = commands.wire(cmd.type, cmd.payload || {});
  const r = await hub.dispatchCommand(gatewayId, cmd.device_id, cmd.type, { ...cmd.payload, code: w.code, data: w.data });
  if (r.ok) {
    await db.query(`UPDATE device_commands SET status = 'acked', ack_at = now(), message = $2 WHERE id = $1`, [cmd.id, r.message || 'OK']);
    await commands.applyEffect(cmd);
    if (r.info) await hub.deviceTelemetry(gatewayId, { serial: cmd.device_id, ...r.info }).catch(() => {});
    else await db.query('UPDATE devices SET last_seen_at = now(), lost = FALSE WHERE id = $1', [cmd.device_id]);
  } else if (r.offline || r.disconnected) {
    await db.query(`UPDATE device_commands SET status = 'queued', attempts = GREATEST(attempts - 1, 0), message = $2 WHERE id = $1`, [cmd.id, 'Gateway bağlantısı koptu']);
  } else if (!r.fatal && cmd.attempts < CMD_MAX_ATTEMPTS) {
    await db.query(`UPDATE device_commands SET status = 'queued', message = $2 WHERE id = $1`, [cmd.id, r.message]);
  } else {
    await db.query(`UPDATE device_commands SET status = 'failed', message = $2 WHERE id = $1`, [cmd.id, r.message]);
  }
  await db.query('INSERT INTO device_events (device_id, gateway_id, type, payload) VALUES ($1, $2, $3, $4)',
    [cmd.device_id, gatewayId, 'command', JSON.stringify({ commandId: Number(cmd.id), type: cmd.type, ok: !!r.ok, message: r.message || null })]);
}

async function runGateway(gatewayId) {
  if (busy.has(gatewayId) || stopping) return;
  busy.add(gatewayId);
  try {
    while (!stopping && hub.isOnline(gatewayId)) {
      const cmd = await claimCommand(gatewayId);
      if (cmd) {
        try {
          await processCommand(cmd, gatewayId);
        } catch (err) {
          console.error(`[kuyruk] komut ${cmd.id} islenemedi:`, err.message);
          await db.query(`UPDATE device_commands SET status = 'queued' WHERE id = $1 AND status = 'sent'`, [cmd.id]).catch(() => {});
        }
        await sleep(INTER_JOB_DELAY_MS);
        continue;
      }
      const job = await claimNext(gatewayId);
      if (!job) break;
      try {
        await processJob(job, gatewayId);
      } catch (err) {
        console.error(`[kuyruk] is ${job.id} islenemedi:`, err.message);
        await db.query(`UPDATE update_jobs SET status = 'queued', next_attempt_at = now() + interval '30 seconds', updated_at = now() WHERE id = $1 AND status IN ('sending', 'received')`, [job.id]).catch(() => {});
      }
      await sleep(INTER_JOB_DELAY_MS);
    }
  } finally {
    busy.delete(gatewayId);
  }
}

let ticking = false;
async function tick() {
  if (ticking || stopping) return;
  ticking = true;
  try {
    await maintenance();
    for (const id of hub.onlineIds()) runGateway(id).catch((err) => console.error('[kuyruk]', err.message));
  } catch (err) {
    console.error('[kuyruk] tick hatasi:', err.message);
  } finally {
    ticking = false;
  }
}

function kick() { setImmediate(() => tick()); }

async function start() {
  // Onceki calismada yarim kalan isler (sunucu kapanirken gonderilmekte olan)
  // deneme sayilmadan siraya geri alinir.
  const r = await db.query(
    `UPDATE update_jobs SET status = 'queued', attempts = GREATEST(attempts - 1, 0), updated_at = now()
      WHERE status IN ('sending', 'received')`,
  );
  if (r.rowCount) console.log(`[kuyruk] yarim kalan ${r.rowCount} is tekrar siraya alindi`);
  await db.query(`UPDATE device_commands SET status = 'queued' WHERE status = 'sent'`);
  // Yeniden baglanan gateway once (varsa) saklanan sonucunu bildirir; dagitim
  // biraz beklenir ki ayni is ikinci kez gonderilmesin.
  hub.events.on('online', (id) => setTimeout(() => runGateway(id).catch(() => {}), 1500));
  hub.events.on('late_result', (id, r) => onLateResult(id, r).catch((err) => console.error('[kuyruk] gec sonuc islenemedi:', err.message)));
  timer = setInterval(tick, TICK_MS);
  timer.unref();
  kick();
}

function stop() {
  stopping = true;
  if (timer) clearInterval(timer);
}

module.exports = { STATUS_LABELS, ACTIVE, FINAL, enqueue, kick, waitForAttempt, start, stop, closeBatches };
