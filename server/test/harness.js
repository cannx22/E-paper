// Test ortami: gecici PostgreSQL (embedded-postgres) + sunucu sureci.
// Kullanim: const h = await startServer(); ... h.api(...) ... await h.stop();
// Gerekli gelistirme paketleri: npm install --no-save embedded-postgres
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const PG_PORT = Number(process.env.TEST_PG_PORT || 55432);
const APP_PORT = Number(process.env.TEST_APP_PORT || 3999);
const ADMIN_EMAIL = 'admin@test.local';
const ADMIN_PASSWORD = 'Admin12345';

async function startPg() {
  const EmbeddedPostgres = require('embedded-postgres').default || require('embedded-postgres');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-pg-'));
  const pg = new EmbeddedPostgres({
    databaseDir: dir, user: 'postgres', password: 'postgres', port: PG_PORT, persistent: false,
    initdbFlags: ['--locale=C', '--encoding=UTF8'],
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('etiket');
  return { pg, dir };
}

function waitHealthy(url, ms = 60000) {
  const until = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const r = await fetch(url + '/healthz');
        if (r.ok) return resolve();
      } catch { /* henuz acilmadi */ }
      if (Date.now() > until) return reject(new Error('sunucu acilmadi'));
      setTimeout(tick, 300);
    };
    tick();
  });
}

// Basit cerezli istemci (her kullanici icin ayri cerez kavanozu).
function client(base) {
  const jar = new Map();
  const store = (r) => {
    for (const c of r.headers.getSetCookie ? r.headers.getSetCookie() : []) {
      const [pair, ...attrs] = c.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || attrs.some((a) => /max-age=0/i.test(a))) jar.delete(name); else jar.set(name, value);
    }
  };
  const cookieHeader = () => Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(method, url, body, headers = {}) {
    const cookie = cookieHeader();
    const r = await fetch(base + url, {
      method, redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    store(r);
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : ct.startsWith('image/') || ct.includes('octet') ? Buffer.from(await r.arrayBuffer()) : await r.text();
    return { status: r.status, data, headers: r.headers };
  }
  return {
    req,
    get: (u, h) => req('GET', u, undefined, h),
    post: (u, b, h) => req('POST', u, b === undefined ? {} : b, h),
    put: (u, b, h) => req('PUT', u, b, h),
    del: (u, h) => req('DELETE', u, undefined, h),
    async login(email, password) {
      const r = await fetch(base + '/login', {
        method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: email, password }).toString(),
      });
      store(r);
      return r.status;
    },
    get cookie() { return cookieHeader(); },
  };
}

// Verilen migration dosyalarini (sirayla) uygular; eski surumden yukseltme testi icin.
async function applyMigrations(url, files) {
  const { Client } = require('pg');
  const c = new Client({ connectionString: url });
  await c.connect();
  await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  for (const f of files) {
    await c.query(fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'migrations', f), 'utf8'));
    await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
  }
  return c;
}

// opts.seed(url): sunucu acilmadan once veritabanina eski surum verisi koymak icin.
async function startServer(env = {}, opts = {}) {
  const { pg, dir } = await startPg();
  if (opts.seed) await opts.seed(`postgres://postgres:postgres@127.0.0.1:${PG_PORT}/etiket`);
  const base = `http://127.0.0.1:${APP_PORT}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-data-'));
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env, PORT: String(APP_PORT), DATA_DIR: dataDir,
      DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${PG_PORT}/etiket`,
      ADMIN_EMAIL, ADMIN_PASSWORD, QUEUE_RETRY_DELAYS: '1,1,1', MAIL_TRANSPORT: 'memory', ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  try {
    await waitHealthy(base);
  } catch (err) {
    proc.kill();
    await pg.stop();
    throw new Error(err.message + '\n' + log);
  }
  const admin = client(base);
  await admin.login(ADMIN_EMAIL, ADMIN_PASSWORD);
  return {
    base, admin, client: () => client(base), log: () => log, PG_PORT,
    async stop() {
      proc.kill();
      await new Promise((r) => setTimeout(r, 300));
      await pg.stop();
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* */ }
    },
  };
}

module.exports = { startServer, client, applyMigrations, ADMIN_EMAIL, ADMIN_PASSWORD, APP_PORT, PG_PORT };
