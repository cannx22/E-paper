// Rol, izin ve kapsam (scope) kurallari tek yerde.
//
// Hiyerarsi: Platform (merkez) > Bayi > Firma (musteri, tenant) > Bolge >
// Sube > Reyon/Raf. Her kaynak (gateway, cihaz, urun, kullanici, is...)
// dealer_id, tenant_id ve branch_id tasir; kullanici sadece kendi
// kapsamindakileri gorur.
//
// Roller veritabanindadir (roles tablosu). Sistem rolleri bu dosyadaki
// SYSTEM_ROLES ile her acilista guncellenir; firma ve bayiler ozel rol
// olusturabilir (rolu kopyala ve degistir). Rol seviyesi (level) kullanicinin
// yerlesimini belirler:
//   central  bayisiz (merkez)            dealer  bayi (tum firmalari)
//   tenant   tek firma (istege bagli subelerle sinirli)
//   branch   tek sube veya sube bazli rol atamalari
//
// Izinler modul.eylem bicimindedir (PERMISSIONS). Yeni bir eylem eklenince
// buraya ve gerekiyorsa rollere eklenir.
const db = require('./db');

const LEVELS = ['central', 'dealer', 'tenant', 'branch'];
const LEVEL_LABELS = { central: 'Merkez', dealer: 'Bayi', tenant: 'Firma', branch: 'Şube' };
// Ozel rollerin yetki seviyesi (rank): seviyenin sistem rollerinin altinda.
const CUSTOM_RANK = { central: 85, dealer: 55, tenant: 35, branch: 15 };

const VERBS = { view: 'Görüntüle', create: 'Oluştur', edit: 'Düzenle', delete: 'Sil', approve: 'Onayla', export: 'Dışa aktar', special: 'Özel' };

// Izin katalogu: anahtar, modul, eylem, aciklama. central: sadece merkez
// rollerine verilebilir.
const PERMISSIONS = [
  // Organizasyon
  { key: 'dealer.view', module: 'Bayiler', verb: 'view', label: 'Bayileri görüntüleme', central: true },
  { key: 'dealer.manage', module: 'Bayiler', verb: 'edit', label: 'Bayi açma ve düzenleme', central: true },
  { key: 'tenant.view', module: 'Firmalar', verb: 'view', label: 'Firmaları görüntüleme' },
  { key: 'tenant.create', module: 'Firmalar', verb: 'create', label: 'Müşteri firma açma' },
  { key: 'tenant.edit', module: 'Firmalar', verb: 'edit', label: 'Firma bilgileri ve ayarları' },
  { key: 'tenant.delete', module: 'Firmalar', verb: 'delete', label: 'Firma silme / pasife alma' },
  { key: 'impersonate', module: 'Firmalar', verb: 'special', label: 'Müşteri olarak giriş (onaylı)' },
  { key: 'branch.view', module: 'Şubeler', verb: 'view', label: 'Şubeleri görüntüleme' },
  { key: 'branch.create', module: 'Şubeler', verb: 'create', label: 'Şube açma' },
  { key: 'branch.edit', module: 'Şubeler', verb: 'edit', label: 'Şube, bölge ve reyon/raf düzenleme' },
  { key: 'branch.delete', module: 'Şubeler', verb: 'delete', label: 'Şube silme' },
  { key: 'user.view', module: 'Kullanıcılar', verb: 'view', label: 'Kullanıcıları görüntüleme' },
  { key: 'user.create', module: 'Kullanıcılar', verb: 'create', label: 'Kullanıcı açma / davet' },
  { key: 'user.edit', module: 'Kullanıcılar', verb: 'edit', label: 'Kullanıcı düzenleme, şifre, kilit' },
  { key: 'user.delete', module: 'Kullanıcılar', verb: 'delete', label: 'Kullanıcı silme' },
  { key: 'role.manage', module: 'Kullanıcılar', verb: 'special', label: 'Özel rol oluşturma' },
  // Urun / fiyat / kampanya / sablon
  { key: 'product.view', module: 'Ürünler', verb: 'view', label: 'Ürünleri görüntüleme' },
  { key: 'product.create', module: 'Ürünler', verb: 'create', label: 'Ürün ekleme ve içe aktarma' },
  { key: 'product.edit', module: 'Ürünler', verb: 'edit', label: 'Ürün bilgisi düzenleme (fiyat hariç)' },
  { key: 'product.delete', module: 'Ürünler', verb: 'delete', label: 'Ürün silme' },
  { key: 'product.export', module: 'Ürünler', verb: 'export', label: 'Ürün listesini dışa aktarma' },
  { key: 'price.view', module: 'Fiyatlar', verb: 'view', label: 'Fiyat ve fiyat geçmişi görüntüleme' },
  { key: 'price.edit', module: 'Fiyatlar', verb: 'edit', label: 'Fiyat değiştirme' },
  { key: 'price.approve', module: 'Fiyatlar', verb: 'approve', label: 'Onay bekleyen fiyatı onaylama' },
  { key: 'campaign.view', module: 'Kampanyalar', verb: 'view', label: 'Kampanyaları görüntüleme' },
  { key: 'campaign.create', module: 'Kampanyalar', verb: 'create', label: 'Kampanya oluşturma' },
  { key: 'campaign.edit', module: 'Kampanyalar', verb: 'edit', label: 'Kampanya düzenleme' },
  { key: 'campaign.delete', module: 'Kampanyalar', verb: 'delete', label: 'Kampanya silme' },
  { key: 'campaign.approve', module: 'Kampanyalar', verb: 'approve', label: 'Kampanya onaylama / yayınlama' },
  { key: 'design.view', module: 'Şablonlar', verb: 'view', label: 'Şablonları görüntüleme' },
  { key: 'design.create', module: 'Şablonlar', verb: 'create', label: 'Şablon oluşturma / kopyalama' },
  { key: 'design.edit', module: 'Şablonlar', verb: 'edit', label: 'Şablon düzenleme' },
  { key: 'design.delete', module: 'Şablonlar', verb: 'delete', label: 'Şablon silme' },
  { key: 'design.approve', module: 'Şablonlar', verb: 'approve', label: 'Şablonu yayına alma, varsayılan atama' },
  { key: 'design.export', module: 'Şablonlar', verb: 'export', label: 'Şablon dışa / içe aktarma (JSON)' },
  // Cihazlar
  { key: 'device.view', module: 'Etiketler', verb: 'view', label: 'Etiketleri görüntüleme' },
  { key: 'device.create', module: 'Etiketler', verb: 'create', label: 'Etiket ekleme (tek / toplu)' },
  { key: 'device.edit', module: 'Etiketler', verb: 'edit', label: 'Etiket düzenleme, taşıma, konum' },
  { key: 'device.delete', module: 'Etiketler', verb: 'delete', label: 'Etiket silme' },
  { key: 'device.assign', module: 'Etiketler', verb: 'special', label: 'Ürün–etiket eşleştirme' },
  { key: 'device.command', module: 'Etiketler', verb: 'special', label: 'Etiket komutları (LED, sayfa, yenile)' },
  { key: 'device.export', module: 'Etiketler', verb: 'export', label: 'Etiket listesini dışa aktarma' },
  { key: 'label.send', module: 'Etiketler', verb: 'special', label: 'Etikete içerik gönderme' },
  { key: 'gateway.view', module: "Gateway'ler", verb: 'view', label: "Gateway'leri görüntüleme" },
  { key: 'gateway.manage', module: "Gateway'ler", verb: 'edit', label: 'Gateway ayarları, komut, log' },
  { key: 'gateway.claim', module: "Gateway'ler", verb: 'create', label: 'Gateway sahiplenme (QR)' },
  { key: 'gateway.assign', module: "Gateway'ler", verb: 'special', label: 'Gateway firma/şube atama, cihaz taşıma' },
  { key: 'gateway.disable', module: "Gateway'ler", verb: 'delete', label: 'Gateway devre dışı bırakma' },
  { key: 'gateway.register', module: "Gateway'ler", verb: 'special', label: 'Gateway kaydı, QR etiket, silme', central: true },
  { key: 'firmware.manage', module: "Gateway'ler", verb: 'approve', label: 'Firmware (OTA) dağıtımı' },
  { key: 'inventory.manage', module: 'Cihaz havuzu', verb: 'edit', label: 'Seri no havuzu, üretim partileri', central: true },
  // Entegrasyon / rapor / lisans / log / ayar
  { key: 'integration.view', module: 'Entegrasyonlar', verb: 'view', label: 'Entegrasyonları görüntüleme' },
  { key: 'integration.manage', module: 'Entegrasyonlar', verb: 'edit', label: 'Entegrasyon ve API anahtarı yönetimi' },
  { key: 'report.view', module: 'Raporlar', verb: 'view', label: 'Raporları görüntüleme' },
  { key: 'report.export', module: 'Raporlar', verb: 'export', label: 'Rapor indirme ve zamanlama' },
  { key: 'alarm.view', module: 'Alarmlar', verb: 'view', label: 'Alarmları görüntüleme' },
  { key: 'alarm.manage', module: 'Alarmlar', verb: 'edit', label: 'Alarm onaylama, eşik ve kanal ayarı' },
  { key: 'license.view', module: 'Lisans', verb: 'view', label: 'Lisans ve abonelik görüntüleme' },
  { key: 'license.manage', module: 'Lisans', verb: 'edit', label: 'Lisans atama, abonelik, teklif' },
  { key: 'audit.view', module: 'Loglar', verb: 'view', label: 'İşlem geçmişi ve güncellemeler' },
  { key: 'audit.export', module: 'Loglar', verb: 'export', label: 'Denetim kaydını dışa aktarma' },
  { key: 'settings.manage', module: 'Ayarlar', verb: 'edit', label: 'Sistem ayarları, ekran modelleri', central: true },
  { key: 'support.manage', module: 'Destek', verb: 'special', label: 'Destek kayıtları, duyurular, özellik bayrakları' },
];
const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);
const VIEW_KEYS = PERMISSIONS.filter((p) => p.verb === 'view' || p.verb === 'export').map((p) => p.key);
const without = (list, drop) => list.filter((k) => !drop.includes(k));
const CENTRAL_ONLY = PERMISSIONS.filter((p) => p.central).map((p) => p.key);
const ALL_NON_CENTRAL = without(PERMISSION_KEYS, CENTRAL_ONLY);

const SYSTEM_ROLES = [
  {
    code: 'super_admin', name: 'Süper Admin', level: 'central', rank: 100,
    description: 'Her şey: bayi ve firma açar, cihaz havuzunu, firmware ve sistem ayarlarını yönetir.',
    permissions: PERMISSION_KEYS,
  },
  {
    code: 'support', name: 'Merkez Destek', level: 'central', rank: 90,
    description: 'Tüm bayi ve müşterileri görüntüler, değişiklik yapamaz; onaylı müşteri girişi ve destek kayıtları.',
    permissions: [...VIEW_KEYS, 'impersonate', 'support.manage'],
  },
  {
    code: 'dealer_admin', name: 'Bayi Yöneticisi', level: 'dealer', rank: 70,
    description: 'Kendi müşterilerini açar, lisans atar, kurulum ve uzaktan destek verir.',
    permissions: without(ALL_NON_CENTRAL, ['support.manage']),
  },
  {
    code: 'dealer_technician', name: 'Bayi Teknisyeni', level: 'dealer', rank: 60,
    description: 'Kurulum, gateway ekleme, etiket ekleme ve eşleştirme; fiyat değiştiremez.',
    permissions: [
      'tenant.view', 'branch.view', 'branch.edit', 'user.view', 'product.view', 'price.view', 'design.view', 'campaign.view',
      'device.view', 'device.create', 'device.edit', 'device.assign', 'device.command', 'device.export', 'label.send',
      'gateway.view', 'gateway.manage', 'gateway.claim', 'gateway.assign', 'alarm.view', 'alarm.manage', 'report.view', 'audit.view',
      'integration.view',
    ],
  },
  {
    code: 'tenant_admin', name: 'Firma Yöneticisi', level: 'tenant', rank: 50,
    description: 'Firmasındaki tüm şube, kullanıcı, ürün, fiyat, şablon ve entegrasyon ayarları.',
    permissions: without(ALL_NON_CENTRAL, ['tenant.create', 'tenant.delete', 'impersonate', 'license.manage', 'firmware.manage', 'support.manage']),
  },
  {
    code: 'price_manager', name: 'Fiyat / Kategori Yöneticisi', level: 'tenant', rank: 40,
    description: 'Ürün, fiyat, kampanya ve şablon yönetir; cihaz ve gateway ayarlarına erişemez.',
    permissions: [
      'branch.view', 'product.view', 'product.create', 'product.edit', 'product.delete', 'product.export',
      'price.view', 'price.edit', 'price.approve', 'campaign.view', 'campaign.create', 'campaign.edit', 'campaign.delete', 'campaign.approve',
      'design.view', 'design.create', 'design.edit', 'design.delete', 'design.approve', 'design.export',
      'device.view', 'device.assign', 'label.send', 'report.view', 'report.export', 'audit.view', 'alarm.view',
    ],
  },
  {
    code: 'branch_admin', name: 'Şube Müdürü', level: 'branch', rank: 30,
    description: 'Sadece kendi şubesi: ürün, etiket, gateway, rapor; şube fiyatı (izin varsa).',
    permissions: [
      'branch.view', 'branch.edit', 'user.view', 'user.create', 'user.edit', 'user.delete',
      'product.view', 'product.create', 'product.edit', 'product.export', 'price.view', 'price.edit', 'campaign.view',
      'design.view', 'design.create', 'design.edit', 'design.approve',
      'device.view', 'device.create', 'device.edit', 'device.delete', 'device.assign', 'device.command', 'device.export', 'label.send',
      'gateway.view', 'gateway.manage', 'alarm.view', 'alarm.manage', 'report.view', 'report.export', 'audit.view',
    ],
  },
  {
    code: 'operator', name: 'Reyon Personeli', level: 'tenant', rank: 20,
    description: 'Mobilde eşleştirme, etiket bulma, stok/fiyat kontrolü; fiyat değiştiremez. Şubeye bağlanırsa sadece o şubeyi görür.',
    permissions: ['branch.view', 'product.view', 'price.view', 'campaign.view', 'design.view', 'device.view', 'device.assign', 'device.command', 'label.send', 'gateway.view', 'alarm.view', 'audit.view'],
  },
  {
    code: 'auditor', name: 'Salt Okunur / Denetçi', level: 'tenant', rank: 10,
    description: 'Raporlar ve loglar; değişiklik yapamaz.',
    permissions: VIEW_KEYS.filter((k) => !CENTRAL_ONLY.includes(k) && k !== 'tenant.view'),
  },
  {
    code: 'api_user', name: 'API Kullanıcısı', level: 'tenant', rank: 5, panelLogin: false,
    description: 'Sadece entegrasyon için; panele giriş yapamaz. API anahtarları bu rolün izinleriyle oluşturulur.',
    permissions: ['product.view', 'product.create', 'product.edit', 'price.view', 'price.edit', 'campaign.view', 'campaign.create', 'campaign.edit',
      'device.view', 'device.assign', 'device.command', 'label.send', 'gateway.view', 'design.view', 'report.view', 'audit.view', 'alarm.view'],
  },
];
const SYSTEM_CODES = SYSTEM_ROLES.map((r) => r.code);
const CENTRAL_ROLES = ['super_admin', 'support'];

// ---- Rol onbellegi (veritabani) ----
let roleCache = new Map(SYSTEM_ROLES.map((r) => [r.code, { ...r, system: true, panel_login: r.panelLogin !== false }]));

async function syncSystemRoles() {
  for (const r of SYSTEM_ROLES) {
    await db.query(
      `INSERT INTO roles (code, name, description, level, system, permissions, panel_login, rank)
       VALUES ($1, $2, $3, $4, TRUE, $5, $6, $7)
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, level = EXCLUDED.level,
         permissions = EXCLUDED.permissions, panel_login = EXCLUDED.panel_login, rank = EXCLUDED.rank, system = TRUE, updated_at = now()`,
      [r.code, r.name, r.description, r.level, r.permissions, r.panelLogin !== false, r.rank],
    );
  }
  await reloadRoles();
}

async function reloadRoles() {
  const rows = await db.many('SELECT * FROM roles');
  roleCache = new Map(rows.map((r) => [r.code, r]));
}

function getRole(code) { return roleCache.get(code) || null; }
function allRoles() { return Array.from(roleCache.values()); }
function roleLabel(code) { const r = getRole(code); return r ? r.name : code; }
function roleLevel(code) { const r = getRole(code); return r ? r.level : 'branch'; }
function roleRank(code) { const r = getRole(code); return r ? r.rank : 0; }
function rolePerms(code) { const r = getRole(code); return r ? r.permissions : []; }

// Geriye donuk: eski kod ROLE_LABELS[rol] kullaniyor.
const ROLE_LABELS = new Proxy({}, { get: (_, code) => roleLabel(String(code)) });

// Kullanici nesnesine izin kumesini ve sube rollerini yerlestirir.
// branchRoles: [{branch_id, role}] (sube bazli rol atamalari)
function decorate(user, branchRoles) {
  const perms = new Set(rolePerms(user.role));
  const map = new Map();
  for (const br of branchRoles || []) {
    map.set(Number(br.branch_id), br.role);
    for (const p of rolePerms(br.role)) perms.add(p);
  }
  user.branchRoles = map.size ? map : null;
  user.perms = perms;
  user.level = roleLevel(user.role);
  return user;
}

function isCentral(user) {
  return !user.dealer_id && roleLevel(user.role) === 'central';
}

function can(user, action) {
  if (!PERMISSION_KEYS.includes(action)) throw new Error('Bilinmeyen eylem: ' + action);
  if (user.perms) return user.perms.has(action);
  return rolePerms(user.role).includes(action);
}

// Sube bazli rol: kaynagin subesinde gecerli rolun izni.
function canAt(user, action, branchId) {
  if (user.branchRoles && branchId && user.branchRoles.has(Number(branchId))) {
    return rolePerms(user.branchRoles.get(Number(branchId))).includes(action);
  }
  if (user.branchRoles && !user.branch_id) {
    // Atama listesi var ama kaynak subesiz: ana rolun izni.
    return rolePerms(user.role).includes(action);
  }
  return can(user, action);
}

// Kullanicinin gorebildigi subeler (null = sinirsiz).
function allowedBranches(user) {
  if (user.branch_id) return [Number(user.branch_id)];
  if (user.branchRoles) return Array.from(user.branchRoles.keys());
  return null;
}

// Kaynagin (dealer_id, tenant_id, branch_id) kullanicinin kapsaminda olup olmadigi.
function inScope(user, resource) {
  if (isCentral(user)) return true;
  if (!resource || Number(resource.dealer_id) !== Number(user.dealer_id)) return false;
  if (user.tenant_id && Number(resource.tenant_id) !== Number(user.tenant_id)) return false;
  const branches = allowedBranches(user);
  if (branches && !branches.includes(Number(resource.branch_id))) return false;
  return true;
}

// Kapsam + sube bazli izin. Yoksa false.
function canOn(user, action, resource) {
  return inScope(user, resource) && canAt(user, action, resource && resource.branch_id);
}

// Liste sorgulari icin SQL kosulu. alias: tablo takma adi, params: mevcut
// parametre dizisi (yeni degerler eklenir). opts.noBranch: tabloda branch_id
// yok (urunler gibi firma seviyesi kayitlar).
function scopeSql(user, alias, params, opts = {}) {
  if (isCentral(user)) return 'TRUE';
  params.push(user.dealer_id);
  let sql = `${alias}.dealer_id = $${params.length}`;
  if (user.tenant_id) {
    params.push(user.tenant_id);
    sql += ` AND ${alias}.tenant_id = $${params.length}`;
  }
  const branches = allowedBranches(user);
  if (branches && !opts.noBranch) {
    params.push(branches);
    sql += ` AND ${alias}.branch_id = ANY($${params.length}::bigint[])`;
  }
  return sql;
}

// Firma seviyesi kayitlar (urun, sablon) icin: bayi + firma.
function tenantScopeSql(user, alias, params) {
  return scopeSql(user, alias, params, { noBranch: true });
}

// Bir rolun hangi yerlesimde kullanilabilecegi ve verilebilirligi.
// Doner: hata metni veya null.
function checkUserManagement(actor, role, dealerId, branchId, tenantId, branchRoles) {
  const r = getRole(role);
  if (!r) return 'Gecersiz rol.';
  const editing = can(actor, 'user.create') || can(actor, 'user.edit');
  if (!editing) return 'Kullanici yonetme yetkiniz yok.';
  if (actor.role !== 'super_admin' && r.rank >= roleRank(actor.role) && role !== actor.role) {
    return 'Kendi rolunuzden yuksek bir rol atayamazsiniz.';
  }
  if (r.dealer_id && Number(r.dealer_id) !== Number(dealerId)) return 'Bu ozel rol baska bir bayiye ait.';
  if (r.tenant_id && Number(r.tenant_id) !== Number(tenantId)) return 'Bu ozel rol baska bir firmaya ait.';
  if (r.level === 'central') {
    if (actor.role !== 'super_admin') return 'Merkez rolleri sadece merkezi yonetici tarafindan atanabilir.';
    if (dealerId || tenantId || branchId) return 'Merkez rolu bir bayiye baglanamaz.';
    return null;
  }
  if (!dealerId) return 'Bayi secilmeli.';
  if (r.level === 'dealer' && (tenantId || branchId)) return `${r.name} bir firmaya veya subeye baglanamaz.`;
  if ((r.level === 'tenant' || r.level === 'branch') && !tenantId) return 'Firma secilmeli.';
  if (r.level === 'branch' && !branchId && !(branchRoles && branchRoles.length)) return `${r.name} icin sube secilmeli.`;
  for (const br of branchRoles || []) {
    const x = getRole(br.role);
    if (!x || x.level === 'central' || x.level === 'dealer') return 'Sube rolu gecersiz.';
    if (actor.role !== 'super_admin' && x.rank >= roleRank(actor.role) && br.role !== actor.role) return 'Kendi rolunuzden yuksek bir sube rolu atayamazsiniz.';
  }
  if (!inScope(actor, { dealer_id: dealerId, tenant_id: tenantId || actor.tenant_id, branch_id: branchId || (allowedBranches(actor) || [null])[0] })) {
    return 'Bu bayi/firma/sube sizin kapsaminizda degil.';
  }
  return null;
}

// Rol kataloglari (arayuz icin).
function catalog() {
  return {
    levels: LEVEL_LABELS,
    verbs: VERBS,
    permissions: PERMISSIONS,
    roles: allRoles().sort((a, b) => b.rank - a.rank).map((r) => ({
      code: r.code, name: r.name, description: r.description, level: r.level, levelLabel: LEVEL_LABELS[r.level],
      system: r.system, dealerId: r.dealer_id || null, tenantId: r.tenant_id || null, permissions: r.permissions,
      panelLogin: r.panel_login, rank: r.rank,
    })),
  };
}

module.exports = {
  LEVELS, LEVEL_LABELS, VERBS, PERMISSIONS, PERMISSION_KEYS, SYSTEM_ROLES, SYSTEM_CODES, CENTRAL_ROLES, CUSTOM_RANK, ROLE_LABELS,
  syncSystemRoles, reloadRoles, getRole, allRoles, roleLabel, roleLevel, roleRank, rolePerms, decorate,
  isCentral, can, canAt, canOn, allowedBranches, inScope, scopeSql, tenantScopeSql, checkUserManagement, catalog,
  // Geriye donuk: eski ROLES/ACTIONS kullanimi
  get ROLES() { return allRoles().map((r) => r.code); },
  ACTIONS: Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true])),
};
