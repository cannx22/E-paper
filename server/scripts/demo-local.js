// Yerel deneme ortami: kalici gomulu PostgreSQL + sunucu + demo verisi.
// Kullanim: npm run demo          (http://localhost:3000)
//           npm run demo -- --reset   (veriyi silip bastan kurar)
// Veri server/demo-data/ altinda kalir; kapatip acinca kaldigi yerden devam eder.
// Demo ERP 10 dakikada bir satis / fiyat degisimi uretir, sanal gateway'ler
// etiketleri gonderir. Ctrl+C ile kapanir.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { client } = require('../test/harness');

const ROOT = path.join(__dirname, '..', 'demo-data');
const PG_DIR = path.join(ROOT, 'pg');
const DATA_DIR = path.join(ROOT, 'app');
const INFO = path.join(ROOT, 'giris-bilgileri.txt');
const PG_PORT = Number(process.env.DEMO_PG_PORT || 55433);
const PORT = Number(process.env.PORT || 3000);
const ADMIN_EMAIL = 'admin@demo.local';
const ADMIN_PASSWORD = 'Admin12345';

async function main() {
  if (process.argv.includes('--reset')) fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const EmbeddedPostgres = require('embedded-postgres').default || require('embedded-postgres');
  const fresh = !fs.existsSync(path.join(PG_DIR, 'PG_VERSION'));
  const pg = new EmbeddedPostgres({
    databaseDir: PG_DIR, user: 'postgres', password: 'postgres', port: PG_PORT, persistent: true,
    initdbFlags: ['--locale=C', '--encoding=UTF8'], onLog: () => {}, onError: () => {},
  });
  if (fresh) await pg.initialise();
  await pg.start();
  if (fresh) await pg.createDatabase('etiket');

  const base = `http://127.0.0.1:${PORT}`;
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR,
      DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${PG_PORT}/etiket`,
      ADMIN_EMAIL, ADMIN_PASSWORD, MAIL_TRANSPORT: 'memory',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\nKapatiliyor...');
    proc.kill();
    await new Promise((r) => setTimeout(r, 500));
    await pg.stop();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  proc.on('exit', () => { if (!stopping) stop(); });

  // Sunucunun acilmasini bekle
  for (let i = 0; ; i++) {
    try { if ((await fetch(base + '/healthz')).ok) break; } catch { /* henuz acilmadi */ }
    if (i > 200) throw new Error('Sunucu açılmadı.');
    await new Promise((r) => setTimeout(r, 300));
  }

  const admin = client(base);
  await admin.login(ADMIN_EMAIL, ADMIN_PASSWORD);
  const state = (await admin.get('/api/demo')).data;
  if (!state.installed) {
    console.log('Demo verisi kuruluyor...');
    const r = await admin.post('/api/demo', {});
    if (r.status >= 300) throw new Error(JSON.stringify(r.data));
    const lines = [
      `Süper admin            ${ADMIN_EMAIL}  /  ${ADMIN_PASSWORD}`,
      ...r.data.users.map((u) => `${u.label.padEnd(22)} ${u.email}  /  ${u.password}`),
    ];
    fs.writeFileSync(INFO, lines.join('\n') + '\n');
  }
  console.log('\n==============================================================');
  console.log(` Panel: http://localhost:${PORT}`);
  console.log(fs.existsSync(INFO) ? fs.readFileSync(INFO, 'utf8').replace(/^/gm, ' ') : '');
  console.log(' Giriş bilgileri: ' + INFO);
  console.log(' Kapatmak için Ctrl+C. Baştan kurmak için: npm run demo -- --reset');
  console.log('==============================================================\n');
}

main().catch((e) => { console.error(e); process.exit(1); });
