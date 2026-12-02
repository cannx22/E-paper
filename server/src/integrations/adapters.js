// ERP baglayicilari (adaptorler).
//
// Her adaptor ERP'den "anlik goruntu" ceker ve ortak bicime cevirir:
//   { items: [{ code, externalId?, barcode?, name?, category?, unit?, brand?, price?, oldPrice?,
//               cost?, vatRate?, unitQty?, unitBase?, minStock?, branch?, stock? }] }
// branch bos olan satir urun (firma) seviyesidir; branch dolu satir o subenin
// stogu ve (farkliysa) fiyatidir. Ayni urun icin hem urun satiri hem sube
// satirlari gelebilir.
//
// Turler:
//   demo    Demo ERP: gercek bir ERP gibi davranir (satis, mal kabul, fiyat degisimi uretir)
//   logo / mikro / netsis / rest
//           ERP'nin REST servisinden veya yerel koprusunden (on-prem ajan) JSON ceker;
//           sutun eslemesi ERP'ye gore hazir gelir, panelden degistirilebilir.
//   push    ERP tarafindaki betik/ajan PUT /api/products/bulk ile veri gonderir;
//           sunucu cekmez, sadece calisma gecmisini tutar.
const secrets = require('../secrets');

// Hazir sutun eslemeleri: bizim alan -> ERP sutunu
const PRESETS = {
  logo: {
    label: 'Logo Tiger / Go',
    mapping: {
      externalId: 'LOGICALREF', code: 'CODE', name: 'NAME', barcode: 'BARCODE', unit: 'UNIT', category: 'STGRPCODE',
      brand: 'MARKCODE', price: 'PRICE', vatRate: 'VAT', branch: 'INVENNO', stock: 'ONHAND', minStock: 'MINLEVEL',
    },
    hint: 'Logo Objects REST servisi ya da LG_xxx_ITEMS + STINVTOT tablolarını okuyan yerel köprü. Ambar (INVENNO) şubenin ERP koduyla eşleşir.',
  },
  mikro: {
    label: 'Mikro',
    mapping: {
      code: 'sto_kod', name: 'sto_isim', barcode: 'bar_kodu', unit: 'sto_birim1_ad', category: 'sto_altgrup_kod',
      brand: 'sto_marka_kodu', price: 'sfiyat_fiyati', vatRate: 'sto_vergi_orani', branch: 'dep_no', stock: 'miktar', minStock: 'sto_min_stok',
    },
    hint: 'Mikro API veya STOKLAR + depo miktarlarını okuyan yerel köprü. Depo numarası (dep_no) şubenin ERP koduyla eşleşir.',
  },
  netsis: {
    label: 'Netsis',
    mapping: {
      code: 'STOK_KODU', name: 'STOK_ADI', barcode: 'BARKOD1', unit: 'OLCU_BR1', category: 'GRUP_KODU',
      price: 'SATIS_FIAT1', vatRate: 'KDV_ORANI', branch: 'DEPO_KODU', stock: 'BAKIYE', minStock: 'ASGARI_STOK',
    },
    hint: 'Netsis REST (NetOpenX) veya TBLSTSABIT + depo bakiyelerini okuyan yerel köprü. DEPO_KODU şubenin ERP koduyla eşleşir.',
  },
  rest: {
    label: 'Genel REST / JSON',
    mapping: {
      externalId: 'id', code: 'code', name: 'name', barcode: 'barcode', unit: 'unit', category: 'category', brand: 'brand',
      price: 'price', oldPrice: 'oldPrice', cost: 'cost', vatRate: 'vatRate', branch: 'branch', stock: 'stock', minStock: 'minStock',
    },
    hint: 'JSON dizi döndüren herhangi bir adres. Alan adları aşağıdan eşlenir.',
  },
};

const TYPE_LABELS = {
  demo: 'Demo ERP', logo: 'Logo Tiger / Go', mikro: 'Mikro', netsis: 'Netsis', rest: 'Genel REST / JSON', push: 'API ile gönderim (push)',
};

const FIELDS = ['externalId', 'code', 'name', 'barcode', 'unit', 'category', 'brand', 'price', 'oldPrice', 'cost', 'vatRate', 'unitQty', 'unitBase', 'branch', 'stock', 'minStock'];
const SECRET_FIELDS = ['authValue'];

function pick(obj, path) {
  if (!path) return obj;
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

// "1.234,56" / "1234.56" / 1234.56 -> sayi
function toNum(v) {
  if (v === null || v === undefined || v === '') return undefined;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  let s = String(v).trim().replace(/\s/g, '');
  if (/,\d{1,3}$/.test(s) && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

// Ham ERP kaydini ortak bicime cevirir.
function mapRecord(rec, mapping) {
  const out = {};
  for (const f of FIELDS) {
    const col = mapping[f];
    if (!col) continue;
    const v = rec[col] !== undefined ? rec[col] : pick(rec, col);
    if (v === undefined || v === null || v === '') continue;
    out[f] = ['price', 'oldPrice', 'cost', 'vatRate', 'unitQty', 'stock', 'minStock'].includes(f) ? toNum(v) : String(v).trim();
  }
  return out;
}

// REST (Logo / Mikro / Netsis / genel): JSON ceker.
async function fetchRest(integration) {
  const cfg = integration.config || {};
  if (!cfg.url || !/^https?:\/\//i.test(cfg.url)) throw new Error('Bağlantı adresi (URL) tanımlı değil.');
  const headers = { Accept: 'application/json' };
  const auth = cfg.authValue ? secrets.decrypt(cfg.authValue) : null;
  if (auth) headers[cfg.authHeader || 'Authorization'] = auth;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), Math.max(5, Number(cfg.timeoutS) || 60) * 1000);
  let res;
  try {
    res = await fetch(cfg.url, { headers, signal: ctrl.signal });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'ERP zamanında cevap vermedi.' : 'ERP\'ye bağlanılamadı: ' + err.message);
  } finally {
    clearTimeout(t);
  }
  if (!res.ok) throw new Error(`ERP HTTP ${res.status} döndü.`);
  let body;
  try { body = await res.json(); } catch { throw new Error('ERP cevabı JSON değil.'); }
  const list = pick(body, cfg.itemsPath || '');
  const arr = Array.isArray(list) ? list : Array.isArray(body) ? body : Array.isArray(body && body.items) ? body.items : null;
  if (!arr) throw new Error('ERP cevabında ürün listesi bulunamadı (liste yolu: ' + (cfg.itemsPath || 'kök') + ').');
  const mapping = { ...(PRESETS[integration.type] || PRESETS.rest).mapping, ...(cfg.mapping || {}) };
  return { items: arr.slice(0, 200000).map((r) => mapRecord(r || {}, mapping)).filter((x) => x.code || x.externalId || x.barcode) };
}

async function fetchItems(integration, ctx) {
  if (integration.type === 'demo') return require('./demo').fetchDemo(integration, ctx);
  if (integration.type === 'push') throw new Error('Bu bağlayıcı veriyi ERP tarafından alır (push); sunucu çekmez.');
  return fetchRest(integration);
}

// Arayuze giden yapilandirma (sifreli alanlar maskeli)
function publicConfig(cfg) {
  return secrets.maskFields ? secrets.maskFields(cfg || {}, SECRET_FIELDS) : { ...(cfg || {}), authValue: cfg && cfg.authValue ? '••••••' : '' };
}

module.exports = { PRESETS, TYPE_LABELS, FIELDS, SECRET_FIELDS, fetchItems, mapRecord, toNum, publicConfig };
