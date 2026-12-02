const http = require('http');
const path = require('path');
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const gateways = require('./gateways');
const queue = require('./queue');
const { importLegacyJson } = require('./db/importLegacy');
const { HttpError } = require('./routes/util');
const P = require('./permissions');
const { can } = P;
const audit = require('./audit');
const notify = require('./notify');
const settings = require('./settings');

const PORT = parseInt(process.env.PORT || '3000', 10);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

const app = express();
// Coolify (Traefik) ters vekil arkasinda: HTTPS bilgisi ve gercek IP
// X-Forwarded-* basliklarindan gelir.
app.set('trust proxy', true);
app.disable('x-powered-by');
// Istek baglami (IP, kullanici): islem loguna otomatik yazilir.
app.use(audit.middleware);
// Temel guvenlik basliklari (HSTS sadece HTTPS'te).
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
// CSRF: cerezle kimlik dogrulanan durum degistiren API isteklerinde Origin
// basligi sitenin kendisi olmali (SameSite=Lax cerezine ek koruma).
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (!origin || !req.headers.cookie) return next();
  try {
    if (new URL(origin).host !== req.headers.host) return res.status(403).type('text').send('HATA: Gecersiz istek kaynagi.');
  } catch {
    return res.status(403).type('text').send('HATA: Gecersiz istek kaynagi.');
  }
  next();
});
app.use(express.urlencoded({ extended: false, limit: '64kb' }));
// Tasarim belgeleri gomulu gorsel (logo) icerebildigi icin sinir 6 MB.
app.use(express.json({ limit: '6mb' }));
app.use('/static', express.static(path.join(PUBLIC_DIR, 'static')));

// Arayuz kutuphaneleri npm paketlerinden sunulur (CDN'e bagimlilik yok).
const NODE_MODULES = path.join(__dirname, '..', 'node_modules');
const vendor = (dir) => express.static(path.join(NODE_MODULES, dir), { maxAge: '7d', immutable: true });
app.use('/vendor/tabler', vendor('@tabler/core/dist'));
app.use('/vendor/tabler-icons', vendor('@tabler/icons-webfont/dist'));
app.use('/vendor/xlsx', vendor('xlsx/dist'));
app.use('/vendor/html5-qrcode', vendor('html5-qrcode'));
app.use('/vendor/inter', vendor('@fontsource-variable/inter'));
app.use('/vendor/jszip', vendor('jszip/dist'));
app.use('/vendor/chartjs', vendor('chart.js/dist'));

// Tasarim fontlari (TTF): tarayici ve sunucu cizimi ayni dosyalari kullanir.
const FONT_ROUTES = require('./render').fontRoutes();
app.get('/fonts/:file', (req, res) => {
  const f = FONT_ROUTES[req.params.file];
  if (!f) return res.status(404).end();
  res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
  res.type('font/ttf').sendFile(f);
});

app.get('/favicon.ico', (req, res) => res.type('image/svg+xml').sendFile(path.join(PUBLIC_DIR, 'static', 'favicon.svg')));

app.get('/healthz', async (req, res) => {
  await db.query('SELECT 1');
  res.type('text').send('ok');
});

// ---- Sayfalar ----
const page = (name) => (req, res) => res.sendFile(path.join(PUBLIC_DIR, name));
const session = require('./routes/session');
app.use(session.pages);
// Firmware indirme (gateway, oturumsuz belirtecle)
app.use(require('./routes/firmware').pages);
// Etiket gonderme yetkisi olmayan roller (merkez destek) ana sayfada ozete yonlenir.
app.get('/', auth.requirePage(), (req, res, next) => {
  if (!can(req.user, 'label.send')) return res.redirect('/dashboard');
  next();
}, page('index.html'));
app.get('/dashboard', auth.requirePage(), page('dashboard.html'));
app.get('/profile', auth.requirePage(), page('profile.html'));
app.get('/history', auth.requirePage('audit.view'), page('history.html'));
app.get('/updates', auth.requirePage('audit.view'), page('updates.html'));
app.get('/products', auth.requirePage('product.view'), page('products.html'));
app.get('/products/print', auth.requirePage('product.export'), page('products-print.html'));
app.get('/designs', auth.requirePage('design.view'), page('designs.html'));
app.get('/designs/:id/edit', auth.requirePage('design.view'), page('designer.html'));
app.get('/updates/:id', auth.requirePage('audit.view'), page('update-batch.html'));
app.get('/devices', auth.requirePage('device.view'), page('devices.html'));
app.get('/devices/:serial', auth.requirePage('device.view'), page('device.html'));
app.get('/gateways', auth.requirePage('gateway.view'), page('gateways.html'));
app.get('/gateways/:id/label', auth.requirePage('gateway.register'), page('gateway-label.html'));
app.get('/gateways/:id', auth.requirePage('gateway.view'), page('gateway.html'));
app.get('/claim', auth.requirePage('gateway.claim'), page('claim.html'));
app.get('/dealers', auth.requirePage('dealer.view'), page('dealers.html'));
app.get('/dealers/:id', auth.requirePage(), page('dealer.html'));
app.get('/tenants', auth.requirePage('tenant.view'), page('tenants.html'));
app.get('/tenants/:id', auth.requirePage(), page('tenant.html'));
app.get('/branches/:id', auth.requirePage('branch.view'), page('branch.html'));
app.get('/roles', auth.requirePage('user.view'), page('roles.html'));
app.get('/api-keys', auth.requirePage('integration.manage'), page('api-keys.html'));
app.get('/branches', auth.requirePage('branch.view'), page('branches.html'));
app.get('/users', auth.requirePage('user.view'), page('users.html'));
app.get('/inventory', auth.requirePage('inventory.manage'), page('inventory.html'));
app.get('/settings', auth.requirePage('settings.manage'), page('settings.html'));
app.get('/firmware', auth.requirePage('firmware.manage'), page('firmware.html'));
app.get('/rma', auth.requirePage('device.view'), page('rma.html'));
app.get('/branches/:id/floorplan', auth.requirePage('device.view'), page('floorplan.html'));
app.get('/stock', auth.requirePage('product.view'), page('stock.html'));
app.get('/integrations', auth.requirePage('integration.view'), page('integrations.html'));
app.get('/integrations/:id', auth.requirePage('integration.view'), page('integration.html'));

// ---- API ----
app.use('/api', session.api);
app.use('/api', require('./routes/org').api);
app.use('/api', require('./routes/users').api);
app.use('/api', require('./routes/access').api);
app.use('/api', require('./routes/gateways').api);
app.use('/api', require('./routes/esl').api);
app.use('/api', require('./routes/devices').api);
app.use('/api', require('./routes/labels').api);
app.use('/api', require('./routes/updates').api);
app.use('/api', require('./routes/designs').api);
app.use('/api', require('./routes/products').api);
app.use('/api', require('./routes/reports').api);
app.use('/api', require('./routes/admin').api);
app.use('/api', require('./routes/firmware').api);
app.use('/api', require('./routes/integrations').api);
app.use('/api', require('./routes/stock').api);
app.use('/api', (req, res) => res.status(404).type('text').send('HATA: Bulunamadi.'));

// HttpError -> kendi durum kodu ve metni; digerleri 500 (ayrinti loglara).
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).type('text').send(err.message);
  if (err.type === 'entity.parse.failed') return res.status(400).type('text').send('HATA: Gecersiz istek govdesi.');
  console.error(`${req.method} ${req.originalUrl} hatasi:`, err);
  res.status(500).type('text').send('HATA: Sunucu hatasi.');
});

async function start() {
  await db.migrate();
  await P.syncSystemRoles();
  await importLegacyJson(DATA_DIR);
  await auth.ensureDefaultAdmin();
  await require('./db/seedDesigns').seedDesigns();

  const server = http.createServer(app);
  gateways.attach(server);
  await queue.start();
  notify.start();
  require('./fx').start();
  require('./firmware').start();
  await require('./integrations').start();
  // Denetim kaydi saklama suresi: gunde bir kez eski kayitlari sil.
  setInterval(async () => {
    try { await audit.purge(await settings.get('audit_retention_days')); } catch (e) { console.error('[audit]', e.message); }
  }, 24 * 60 * 60 * 1000).unref();
  server.listen(PORT, () => {
    console.log(`Sunucu ${PORT} portunda calisiyor (gateway WebSocket: /ws/gateway)`);
    // Demo kuruluysa sanal gateway'ler kendi WebSocket ucumuza baglanir.
    require('./integrations/demogw').start(PORT).catch((e) => console.error('[demo]', e.message));
  });

  const shutdown = () => {
    queue.stop();
    require('./integrations').stop();
    require('./integrations/demogw').stop();
    server.close();
    db.close().finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

start().catch((err) => {
  console.error('Sunucu baslatilamadi:', err);
  process.exit(1);
});
