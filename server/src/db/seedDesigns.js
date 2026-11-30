// Merkez kutuphanesine hazir baslangic sablonlari (bir kez). Bayiler bunlari
// kopyalayip kendi tasarimlarina donusturebilir.
const db = require('./index');
const settings = require('../settings');

let n = 0;
const id = () => 's' + (++n);
const T = (x, y, w, h, text, o = {}) => ({ id: id(), type: 'text', x, y, w, h, text, font: 'Inter', size: 14, weight: 400, align: 'left', valign: 'top', color: 'black', fit: 'shrink', maxLines: 1, lineHeight: 1.15, ...o });
const R = (x, y, w, h, o = {}) => ({ id: id(), type: 'rect', x, y, w, h, fill: 'black', stroke: null, strokeWidth: 1, radius: 0, ...o });
const L = (x, y, w, h, o = {}) => ({ id: id(), type: 'line', x, y, w, h, color: 'black', dashed: false, ...o });
const B = (x, y, w, h, o = {}) => ({ id: id(), type: 'barcode', x, y, w, h, format: 'EAN13', value: '{{barkod}}', showText: true, color: 'black', ...o });
const Q = (x, y, w, h, value, o = {}) => ({ id: id(), type: 'qr', x, y, w, h, value, color: 'black', ...o });

const TEMPLATES = [
  {
    name: 'Standart Fiyat Etiketi', category: 'market', model: 'EPD213-BW', description: 'İşletme, ürün adı, büyük fiyat kutusu ve barkod.',
    elements: () => [
      T(6, 4, 150, 16, '{{isletme}}', { size: 13, weight: 700 }),
      L(6, 22, 150, 1),
      T(6, 26, 150, 46, '{{urun_adi}}', { font: 'Roboto Condensed', size: 20, weight: 700, maxLines: 2 }),
      R(162, 0, 88, 78),
      T(165, 6, 82, 50, '{{fiyat}}', { font: 'Oswald', size: 34, weight: 700, color: 'white', align: 'center', valign: 'middle' }),
      T(165, 56, 82, 18, '{{birim}}', { size: 12, color: 'white', align: 'center' }),
      B(6, 82, 150, 38),
      T(162, 84, 84, 16, '{{alt_kod}}', { size: 10, align: 'center' }),
      T(162, 102, 84, 16, '{{tarih}}', { font: 'Roboto Condensed', size: 11, weight: 700, align: 'center' }),
    ],
  },
  {
    name: 'İndirimli Fiyat (Kırmızı)', category: 'market', model: 'EPD213-BWR', description: 'Üstü çizili eski fiyat ve kırmızı indirimli fiyat.',
    elements: () => [
      R(0, 0, 250, 20, { fill: 'accent' }),
      T(6, 2, 238, 16, 'İNDİRİM · {{isletme}}', { size: 12, weight: 700, color: 'white', align: 'center', valign: 'middle' }),
      T(6, 24, 238, 40, '{{urun_adi}}', { font: 'Roboto Condensed', size: 18, weight: 700, maxLines: 2, align: 'center' }),
      T(8, 68, 90, 22, '{{eski_fiyat}} {{birim}}', { font: 'Oswald', size: 16, align: 'center', valign: 'middle' }),
      L(14, 79, 78, 2),
      T(100, 62, 145, 40, '{{fiyat}}', { font: 'Oswald', size: 36, weight: 700, color: 'accent', align: 'center', valign: 'middle' }),
      T(100, 100, 145, 16, '{{birim}}', { size: 12, weight: 700, color: 'accent', align: 'center' }),
      B(8, 94, 88, 26, { showText: false }),
    ],
  },
  {
    name: 'Kampanya Etiketi', category: 'market', model: 'EPD29-BWR', description: 'Üstte kampanya bandı, ürün ve fiyat.',
    elements: () => [
      R(0, 0, 296, 26, { fill: 'accent' }),
      T(6, 3, 284, 20, '{{kampanya}}', { font: 'Oswald', size: 18, weight: 700, color: 'white', align: 'center', valign: 'middle' }),
      T(8, 32, 180, 50, '{{urun_adi}}', { font: 'Roboto Condensed', size: 20, weight: 700, maxLines: 2 }),
      T(8, 84, 180, 16, '{{alt_baslik}}', { size: 11 }),
      R(194, 32, 96, 70, { fill: null, stroke: 'black', strokeWidth: 2, radius: 8 }),
      T(198, 36, 88, 46, '{{fiyat}}', { font: 'Oswald', size: 30, weight: 700, align: 'center', valign: 'middle' }),
      T(198, 80, 88, 18, '{{birim}}', { size: 11, weight: 700, align: 'center' }),
      B(8, 104, 180, 22, { format: 'CODE128', showText: false }),
      T(194, 108, 96, 16, '{{isletme}}', { size: 10, align: 'center' }),
    ],
  },
  {
    name: 'Kare Fiyat Etiketi', category: 'market', model: 'EPD154-BW', description: '1.54" kare ekran için fiyat etiketi.',
    elements: () => [
      T(10, 8, 180, 18, '{{isletme}}', { size: 13, weight: 700, align: 'center' }),
      L(10, 30, 180, 1),
      T(10, 36, 180, 52, '{{urun_adi}}', { font: 'Roboto Condensed', size: 20, weight: 700, maxLines: 2, align: 'center' }),
      R(10, 92, 180, 60, { radius: 10 }),
      T(14, 94, 140, 56, '{{fiyat}}', { font: 'Oswald', size: 40, weight: 700, color: 'white', align: 'center', valign: 'middle' }),
      T(150, 118, 36, 18, '{{birim}}', { size: 12, weight: 700, color: 'white' }),
      B(20, 158, 160, 38),
    ],
  },
  {
    name: 'Günün Menüsü', category: 'restoran', model: 'EPD42-BW', description: 'Yemekhane / büfe tezgahı için günlük menü.',
    elements: () => [
      R(0, 0, 400, 56),
      T(16, 8, 280, 40, 'GÜNÜN MENÜSÜ', { font: 'Oswald', size: 30, weight: 700, color: 'white', valign: 'middle' }),
      T(280, 12, 108, 32, '{{tarih}}', { font: 'Roboto Condensed', size: 18, weight: 700, color: 'white', align: 'right', valign: 'middle' }),
      T(16, 66, 368, 24, '{{urun_adi}}', { size: 18, weight: 700 }),
      L(16, 94, 368, 2),
      T(16, 104, 368, 150, '{{icerik}}', { font: 'Roboto Condensed', size: 24, maxLines: 6, fit: 'shrink', lineHeight: 1.3 }),
      L(16, 262, 368, 1, { dashed: true }),
      T(16, 268, 260, 24, '{{isletme}}', { size: 14, weight: 700, valign: 'middle' }),
      T(276, 268, 108, 24, '{{fiyat}} {{birim}}', { font: 'Oswald', size: 20, weight: 700, align: 'right', valign: 'middle' }),
    ],
  },
  {
    name: 'Toplantı Salonu', category: 'otel', model: 'EPD75-BW', description: 'Salon kapısı için etkinlik ekranı, QR ile rezervasyon.',
    elements: () => [
      T(40, 30, 560, 40, '{{isletme}}', { size: 26, weight: 700 }),
      T(600, 30, 160, 40, '{{saat}}', { font: 'Roboto Mono', size: 30, weight: 700, align: 'right' }),
      L(40, 84, 720, 3),
      T(40, 110, 720, 90, '{{urun_adi}}', { font: 'Oswald', size: 72, weight: 700 }),
      T(40, 210, 720, 60, '{{alt_baslik}}', { size: 32, maxLines: 2 }),
      R(40, 300, 480, 130, { fill: null, stroke: 'black', strokeWidth: 3, radius: 16 }),
      T(64, 318, 440, 40, 'Bugün · {{tarih}}', { size: 26, weight: 700 }),
      T(64, 362, 440, 56, '{{icerik}}', { size: 22, maxLines: 2 }),
      Q(600, 290, 160, 160, 'https://ornek.com/rezervasyon'),
    ],
  },
  {
    name: 'Oda Bilgilendirme', category: 'otel', model: 'EPD29-BW', description: 'Otel odası kapısı: oda no, durum, tarih.',
    elements: () => [
      R(0, 0, 96, 128),
      T(4, 18, 88, 70, '101', { name: 'Oda no', font: 'Oswald', size: 54, weight: 700, color: 'white', align: 'center', valign: 'middle' }),
      T(4, 92, 88, 20, 'ODA', { size: 14, weight: 700, color: 'white', align: 'center' }),
      T(106, 10, 182, 20, '{{isletme}}', { size: 13, weight: 700 }),
      L(106, 34, 182, 1),
      T(106, 42, 182, 44, '{{alt_baslik}}', { font: 'Roboto Condensed', size: 22, weight: 700, maxLines: 2 }),
      T(106, 96, 182, 24, '{{tarih}} · {{saat}}', { font: 'Roboto Condensed', size: 13, weight: 700 }),
    ],
  },
];

// Faz 6: 4 renkli 5.83" panel (GDEY0583F41) icin kasa onu fiyat listesi.
const PRICE_LIST = [
  ['Sütlü Çikolata 13,5 gr', '50,00'], ['Enerji Shot 60 ml', '130,00'], ['Ice Tea Şeftali 250 ml', '130,00'],
  ['Ice Tea Limon 250 ml', '130,00'], ['Acı Biberli Cips 75 gr', '120,00'], ['Peynirli Cips 75 gr', '120,00'],
  ['Patates Cipsi 75 gr', '120,00'], ['Protein Bar Çikolata 50 gr', '85,00'], ['Protein Bar Muz 50 gr', '85,00'],
  ['Gofret 25 gr', '65,00'], ['Bisküvi (adet)', '20,00'],
];
const TEMPLATES_V2 = [
  {
    name: 'Kasa Önü Fiyat Listesi (4 Renk)', category: 'restoran', model: 'EPD583-BWRY-V',
    description: '5.83" dikey, kırmızı çerçeve, sarı fiyat kutuları. Ürün ve fiyatları editörde düzenleyin.',
    elements: () => {
      const rowY = 172;
      const rowH = 33;
      const rows = PRICE_LIST.flatMap(([name, price], i) => {
        const y = rowY + i * rowH;
        return [
          R(40, y + 10, 10, 10, { fill: null, stroke: 'black', strokeWidth: 2, name: 'Madde ' + (i + 1) }),
          T(58, y, 278, 30, name, { font: 'Roboto Condensed', size: 17, weight: 700, valign: 'middle', name: 'Ürün ' + (i + 1) }),
          L(58, y + 29, 278, 1, { dashed: true }),
          R(342, y + 3, 100, 26, { fill: 'yellow', name: 'Fiyat kutusu ' + (i + 1) }),
          T(342, y + 3, 100, 26, price + ' TL', { font: 'Oswald', size: 17, weight: 700, align: 'center', valign: 'middle', name: 'Fiyat ' + (i + 1) }),
        ];
      });
      return [
        R(0, 0, 480, 648, { fill: 'white', stroke: 'accent', strokeWidth: 16, name: 'Çerçeve' }),
        R(22, 22, 436, 604, { fill: null, stroke: 'black', strokeWidth: 1, name: 'İç çizgi' }),
        T(32, 34, 416, 60, '{{isletme}}', { font: 'Oswald', size: 46, weight: 700, color: 'accent', align: 'center', valign: 'middle' }),
        T(32, 94, 416, 22, '{{alt_baslik}}', { size: 14, weight: 700, align: 'center' }),
        R(36, 122, 408, 40, { fill: 'accent', name: 'Başlık bandı' }),
        T(36, 122, 408, 40, '— KASA ÖNÜ ÜRÜNLERİ —', { font: 'Oswald', size: 22, weight: 700, color: 'white', align: 'center', valign: 'middle' }),
        ...rows,
        R(36, 548, 254, 62, { fill: null, stroke: 'black', strokeWidth: 2, name: 'Bilgi kutusu' }),
        T(46, 554, 236, 24, 'Güncelleme: {{tarih}}', { font: 'Roboto Condensed', size: 16, weight: 700, valign: 'middle' }),
        T(46, 580, 236, 22, 'Fiyatlarımıza KDV dahildir.', { size: 13, valign: 'middle' }),
        R(302, 548, 142, 62, { fill: 'accent', name: 'Rozet' }),
        T(302, 548, 142, 62, 'YERLİ\nÜRETİM', { font: 'Oswald', size: 20, weight: 700, color: 'white', align: 'center', valign: 'middle', maxLines: 2 }),
      ];
    },
  },
];

// 10.2" 4 renkli yatay panel (GDEM102F91, 960x640) icin kasap urun etiketi.
// Bilgi tablosundaki raf omru ve gida sicil no sabit metindir; editorde
// isletmeye gore duzenlenir.
const E = (x, y, w, h, o = {}) => ({ id: id(), type: 'ellipse', x, y, w, h, fill: 'black', stroke: null, strokeWidth: 1, ...o });
const KASAP_INFO = [
  ['Üretici Firma', '{{isletme}}'],
  ['Raf Ömrü / Muhafaza Şartı', '4 Gün / 0-4 Derece'],
  ['Gıda Sicil No', 'TR-34-K-000000'],
  ['Fiyat Değişim Tarihi', '{{tarih}}'],
];
const TEMPLATES_V3 = [
  {
    name: 'Kasap Ürün Etiketi (4 Renk)', category: 'market', model: 'EPD102-BWRY-H',
    description: '10.2" yatay: logo, büyük ürün adı ve kırmızı fiyat, yerli üretim rozeti, üretici / raf ömrü / gıda sicil / tarih tablosu.',
    elements: () => {
      const top = 372;
      const rowH = 58;
      const rows = KASAP_INFO.flatMap(([label, value], i) => {
        const y = top + i * (rowH + 6);
        return [
          R(30, y, 400, rowH, { name: 'Bilgi etiketi ' + (i + 1) }),
          T(48, y, 372, rowH, label, { font: 'Roboto Condensed', size: 26, weight: 700, color: 'white', valign: 'middle', name: 'Bilgi başlığı ' + (i + 1) }),
          R(436, y, 494, rowH, { fill: 'accent', name: 'Bilgi değeri kutusu ' + (i + 1) }),
          T(454, y, 466, rowH, value, { font: 'Roboto Condensed', size: 26, weight: 700, color: 'white', valign: 'middle', name: 'Bilgi değeri ' + (i + 1) }),
        ];
      });
      return [
        // Logo: kirmizi daire, beyaz halka, isletme adi
        E(30, 26, 210, 210, { fill: 'accent', name: 'Logo dairesi' }),
        E(42, 38, 186, 186, { fill: null, stroke: 'white', strokeWidth: 4, name: 'Logo halkası' }),
        T(52, 86, 166, 90, '{{isletme}}', { font: 'Oswald', size: 40, weight: 700, color: 'white', align: 'center', valign: 'middle', maxLines: 2, name: 'Logo yazısı' }),
        T(52, 56, 166, 26, 'KASAP', { font: 'Oswald', size: 20, weight: 700, color: 'white', align: 'center', valign: 'middle', name: 'Logo üst yazı' }),
        // Urun adi ve fiyat
        T(270, 26, 660, 140, '{{urun_adi}}', { font: 'Oswald', size: 110, weight: 700, align: 'center', valign: 'middle', maxLines: 2 }),
        T(270, 166, 660, 120, '{{fiyat}} {{birim}}', { font: 'Oswald', size: 104, weight: 700, color: 'accent', align: 'right', valign: 'middle' }),
        T(270, 288, 660, 44, 'KDV Dahildir.', { font: 'Roboto Condensed', size: 30, weight: 700, align: 'right', valign: 'middle' }),
        // Yerli uretim rozeti
        R(30, 254, 210, 92, { fill: 'accent', radius: 12, name: 'Rozet' }),
        R(38, 262, 194, 76, { fill: null, stroke: 'white', strokeWidth: 3, radius: 8, name: 'Rozet çizgisi' }),
        T(38, 264, 194, 72, 'YERLİ\nÜRETİM', { font: 'Oswald', size: 25, weight: 700, color: 'white', align: 'center', valign: 'middle', maxLines: 2, lineHeight: 1.25 }),
        // Alt baslik (ornek: Dana / Kuzu, kemikli vb.)
        T(270, 288, 380, 44, '{{alt_baslik}}', { font: 'Roboto Condensed', size: 28, weight: 700, color: 'accent', valign: 'middle' }),
        L(30, 356, 900, 3, { name: 'Ayraç' }),
        ...rows,
      ];
    },
  },
];

// 10.2" 4 renkli dikey panel (GDEM102F91, 640x960 tuval) icin kampanya afisi
// ve 5 urunlu vitrin. Vitrindeki urun adlari / fiyatlar / gorseller sabit
// ornektir; editorde duzenlenir ("GORSEL" kutularina urun resmi eklenir).
const VITRIN = [
  { name: 'TERMOS BARDAK 1,2 LT\nÇELİK GÖVDE', price: '3.300,00 TL' },
  { name: 'KLASİK TERMOS\n1 LT', price: '3.200,00 TL' },
  { name: 'SEYAHAT KUPASI\n350 ML', price: '1.900,00 TL' },
  { name: 'SPOR MATARA\n0,47 LT', price: '1.850,00 TL' },
  { name: 'DEMLEME SETİ\n0,35 LT', price: '1.500,00 TL' },
];
function vitrinSlot(x, y, imageRight, p, i) {
  const ix = imageRight ? x + 160 : x;
  const tx = imageRight ? x : x + 145;
  return [
    R(ix, y, 130, 196, { fill: null, stroke: 'black', strokeWidth: 2, radius: 6, name: 'Görsel çerçevesi ' + (i + 1) }),
    T(ix, y, 130, 196, 'GÖRSEL', { size: 14, weight: 700, align: 'center', valign: 'middle', name: 'Görsel yeri ' + (i + 1) + ' (resim ekleyip silin)' }),
    T(tx, y + 34, 150, 66, p.name, { font: 'Roboto Condensed', size: 19, weight: 700, maxLines: 3, name: 'Ürün ' + (i + 1) }),
    R(tx, y + 104, 36, 3, { fill: 'accent', name: 'Çizgi ' + (i + 1) }),
    R(tx, y + 116, 150, 44, { fill: 'yellow', radius: 4, name: 'Fiyat kutusu ' + (i + 1) }),
    T(tx, y + 116, 150, 44, p.price, { font: 'Oswald', size: 24, weight: 700, align: 'center', valign: 'middle', name: 'Fiyat ' + (i + 1) }),
    R(x, y + 206, 290, 5, { name: 'Raf ' + (i + 1) }),
  ];
}
const TEMPLATES_V4 = [
  {
    name: 'Kampanya Afişi + Ürün Fiyatı (4 Renk)', category: 'market', model: 'EPD102-BWRY-V',
    description: '10.2" dikey: kırmızı zeminde büyük indirim duyurusu, altta ürün adı, fiyat ve üstü çizili eski fiyat kartı.',
    elements: () => [
      R(0, 0, 640, 960, { fill: 'accent', name: 'Zemin' }),
      R(22, 22, 596, 916, { fill: null, stroke: 'white', strokeWidth: 3, name: 'İç çerçeve' }),
      T(40, 58, 560, 36, '{{isletme}}', { size: 26, weight: 700, color: 'white', align: 'center', valign: 'middle' }),
      T(40, 100, 560, 64, 'SADECE 5 GÜN GEÇERLİ', { font: 'Oswald', size: 50, weight: 700, color: 'white', align: 'center', valign: 'middle', name: 'Süre' }),
      R(56, 186, 528, 86, { name: 'Bant' }),
      T(56, 186, 528, 86, 'TÜM ÜRÜNLERDE', { font: 'Oswald', size: 62, weight: 700, color: 'white', align: 'center', valign: 'middle', name: 'Kapsam' }),
      T(36, 330, 132, 84, 'NET', { font: 'Oswald', size: 64, weight: 700, color: 'white', align: 'right', valign: 'middle', name: 'NET' }),
      T(176, 296, 430, 290, '%40', { font: 'Oswald', size: 250, weight: 700, color: 'white', align: 'left', valign: 'middle', name: 'Oran' }),
      T(40, 588, 560, 96, 'İNDİRİM!', { font: 'Oswald', size: 88, weight: 700, color: 'yellow', align: 'center', valign: 'middle', name: 'İndirim' }),
      T(60, 690, 520, 46, 'Kampanyamız 1 - 5 Aralık tarihleri arasında geçerlidir.\nSeçili ürünler kampanyaya dahil değildir.', { size: 16, color: 'white', align: 'center', valign: 'middle', maxLines: 2, name: 'Dipnot' }),
      R(64, 752, 512, 166, { fill: 'white', radius: 14, name: 'Fiyat kartı' }),
      T(84, 762, 472, 42, '{{urun_adi}}', { font: 'Roboto Condensed', size: 32, weight: 700, align: 'center', valign: 'middle' }),
      T(84, 802, 472, 74, '{{fiyat}} {{birim}}', { font: 'Oswald', size: 66, weight: 700, color: 'accent', align: 'center', valign: 'middle' }),
      T(84, 874, 472, 38, '{{eski_fiyat}}', { font: 'Oswald', size: 32, align: 'center', valign: 'middle', strike: true, name: 'Eski fiyat (üstü çizili)' }),
    ],
  },
  {
    name: 'Ürün Vitrini - 5 Ürün (4 Renk)', category: 'market', model: 'EPD102-BWRY-V',
    description: '10.2" dikey: başlık, köşe sloganları, görselli 5 ürün ve sarı fiyat kutuları, alt bilgi kutusu ve Yerli Üretim rozeti.',
    elements: () => [
      // Kose suslemeleri
      R(0, 0, 120, 14, { fill: 'yellow', name: 'Süs sol üst' }), R(0, 14, 14, 110, { fill: 'yellow', name: 'Süs sol üst 2' }),
      R(520, 0, 120, 14, { fill: 'yellow', name: 'Süs sağ üst' }), R(626, 14, 14, 110, { fill: 'yellow', name: 'Süs sağ üst 2' }),
      R(0, 946, 160, 14, { name: 'Süs sol alt' }), R(480, 946, 160, 14, { fill: 'accent', name: 'Süs sağ alt' }),
      // Kose sloganlari
      T(26, 28, 130, 50, 'DAHA\nFAZLA', { font: 'Oswald', size: 20, weight: 700, maxLines: 2, lineHeight: 1.1 }),
      T(26, 76, 130, 28, 'KEŞFET', { font: 'Oswald', size: 22, weight: 700, color: 'accent' }),
      R(26, 108, 36, 3, { fill: 'accent' }),
      T(484, 28, 130, 50, 'DAHA\nİYİ', { font: 'Oswald', size: 20, weight: 700, align: 'right', maxLines: 2, lineHeight: 1.1 }),
      T(484, 76, 130, 28, 'YAŞA', { font: 'Oswald', size: 22, weight: 700, color: 'accent', align: 'right' }),
      R(578, 108, 36, 3, { fill: 'accent' }),
      // Baslik
      T(150, 30, 340, 80, '{{isletme}}', { font: 'Oswald', size: 64, weight: 700, align: 'center', valign: 'middle' }),
      T(150, 110, 340, 22, 'KALİTE HER YERDE SENİNLE', { size: 14, weight: 700, align: 'center', valign: 'middle', name: 'Slogan' }),
      R(220, 138, 200, 2, { name: 'Başlık çizgisi' }),
      // Urunler: 2 x 2 + ortada 1
      ...vitrinSlot(20, 162, false, VITRIN[0], 0),
      ...vitrinSlot(330, 162, true, VITRIN[1], 1),
      ...vitrinSlot(20, 400, false, VITRIN[2], 2),
      ...vitrinSlot(330, 400, true, VITRIN[3], 3),
      ...vitrinSlot(175, 638, false, VITRIN[4], 4),
      // Alt bilgi kutusu
      R(20, 868, 600, 72, { fill: null, stroke: 'yellow', strokeWidth: 3, radius: 6, name: 'Alt kutu' }),
      T(32, 874, 200, 60, '{{isletme}}', { font: 'Oswald', size: 28, weight: 700, color: 'accent', align: 'center', valign: 'middle' }),
      R(242, 880, 2, 48, { name: 'Ayraç' }),
      T(256, 876, 250, 28, 'İYİ ÜRÜNLER, GÜZEL KEŞİFLER', { font: 'Roboto Condensed', size: 18, weight: 700, valign: 'middle', name: 'Alt slogan' }),
      T(256, 904, 250, 30, 'Fiyatlarımıza KDV dahildir. Güncelleme: {{tarih}}', { size: 12, valign: 'middle', maxLines: 2 }),
      R(516, 882, 94, 44, { fill: 'accent', radius: 6, name: 'Rozet' }),
      T(516, 882, 94, 44, 'YERLİ\nÜRETİM', { font: 'Oswald', size: 15, weight: 700, color: 'white', align: 'center', valign: 'middle', maxLines: 2, lineHeight: 1.2 }),
    ],
  },
];

// 1.54" 4 renkli kare panel (GDEM0154F61H, 200x200) icin raf fiyat etiketi:
// sari bantta urun adi, kirmizi bantta fiyat, altta Yerli Uretim rozeti,
// fiyat degisim tarihi ve (yonetmelik geregi) birim fiyat.
// El sikisma simgesi (Tabler Icons "heart-handshake", MIT) - sunucuda PNG'ye
// cizilip gorsel eleman olarak gomulur; uretilemezse rozet simgesiz kalir.
function handshakeIcon() {
  try {
    const path = require('path');
    const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
    GlobalFonts.registerFromPath(path.join(__dirname, '..', '..', 'node_modules', '@tabler', 'icons-webfont', 'dist', 'fonts', 'tabler-icons.ttf'), 'TablerIcons');
    const c = createCanvas(48, 48);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 48, 48);
    g.fillStyle = '#000'; g.font = '44px "TablerIcons"'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String.fromCharCode(0xf0f3), 24, 26);
    return 'data:image/png;base64,' + c.toBuffer('image/png').toString('base64');
  } catch (e) {
    return null;
  }
}
// colorMode 'mono': tek renk (color) ile basilir; 4 renkli panelde de simge kirmizi kalir.
const I = (x, y, w, h, src, o = {}) => ({ id: id(), type: 'image', x, y, w, h, src, fit: 'contain', dither: false, threshold: 140, colorMode: 'mono', color: 'black', ...o });

const TEMPLATES_V5 = [
  {
    name: 'Raf Fiyat Etiketi 1.54 (4 Renk)', category: 'market', model: 'EPD154-BWRY',
    description: '1.54" kare: sarı bantta ürün adı, kırmızı bantta ₺ fiyat ve KDV notu, altta el sıkışma simgeli Yerli Üretim rozeti, fiyat değişim tarihi ve birim fiyat. Birimi "₺" yazın.',
    elements: () => {
      const icon = handshakeIcon();
      return [
        R(0, 0, 200, 75, { fill: 'yellow', name: 'Ürün bandı' }),
        T(5, 5, 190, 66, '{{urun_adi}}', { font: 'Inter', size: 24, weight: 700, align: 'center', valign: 'middle', maxLines: 2, lineHeight: 1.12 }),
        R(0, 77, 200, 74, { fill: 'accent', name: 'Fiyat bandı' }),
        T(4, 80, 192, 50, '{{fiyat}}{{birim}}', { font: 'Inter', size: 46, weight: 700, color: 'white', align: 'center', valign: 'middle', name: 'Fiyat (birim: ₺)' }),
        T(4, 130, 192, 17, 'KDV Dahildir.', { font: 'Inter', size: 13, weight: 700, color: 'white', align: 'center', valign: 'middle' }),
        R(3, 155, 66, 26, { fill: null, stroke: 'accent', strokeWidth: 2, radius: 3, name: 'Rozet' }),
        ...(icon ? [I(6, 158, 20, 20, icon, { color: 'accent', name: 'Rozet simgesi' })] : []),
        T(icon ? 27 : 6, 157, icon ? 40 : 60, 22, 'YERLİ\nÜRETİM', { font: 'Inter', size: 9, weight: 700, color: 'accent', align: 'center', valign: 'middle', maxLines: 2, lineHeight: 1.05 }),
        T(72, 155, 126, 14, 'Fiyat Değ.Tar.', { font: 'Inter', size: 12, weight: 700, align: 'center', valign: 'middle' }),
        T(72, 169, 126, 13, '{{tarih}}', { font: 'Inter', size: 12, align: 'center', valign: 'middle' }),
        T(3, 184, 78, 15, 'Birim Fiyat:', { font: 'Inter', size: 11, weight: 700, valign: 'middle' }),
        T(80, 184, 117, 15, '{{birim_fiyat}}', { font: 'Inter', size: 11, weight: 700, valign: 'middle', align: 'center' }),
      ];
    },
  },
];

// 2.13" siyah-beyaz (250x122 yatay) icin ayni raf etiketi: sari bandin yerine
// siyah bant (beyaz yazi), kirmizi fiyat yerine buyuk siyah fiyat; alt satirda
// rozet, fiyat degisim tarihi ve birim fiyat yan yana. Resim modu ile gider
// (Ekran Sablonlari'nda 2.13 icin bu tasarim secilirse).
const TEMPLATES_V6 = [
  {
    name: 'Raf Fiyat Etiketi 2.13 (Siyah-Beyaz)', category: 'market', model: 'EPD213-BW',
    description: '2.13" siyah-beyaz: siyah bantta ürün adı, büyük ₺ fiyat ve KDV notu, altta Yerli Üretim rozeti, fiyat değişim tarihi ve birim fiyat. Birimi "₺" yazın.',
    elements: () => {
      const icon = handshakeIcon();
      return [
        R(0, 0, 250, 44, { name: 'Ürün bandı' }),
        T(4, 2, 242, 40, '{{urun_adi}}', { font: 'Inter', size: 18, weight: 700, color: 'white', align: 'center', valign: 'middle', maxLines: 2, lineHeight: 1.08 }),
        T(2, 44, 246, 34, '{{fiyat}}{{birim}}', { font: 'Inter', size: 32, weight: 700, align: 'center', valign: 'middle', name: 'Fiyat (birim: ₺)' }),
        T(2, 80, 246, 12, 'KDV Dahildir.', { font: 'Inter', size: 10, weight: 700, align: 'center', valign: 'middle' }),
        R(0, 93, 250, 2, { name: 'Ayraç' }),
        R(2, 97, 62, 24, { fill: null, stroke: 'black', strokeWidth: 2, radius: 3, name: 'Rozet' }),
        ...(icon ? [I(4, 99, 20, 20, icon, { name: 'Rozet simgesi' })] : []),
        T(icon ? 24 : 5, 98, icon ? 39 : 57, 22, 'YERLİ\nÜRETİM', { font: 'Inter', size: 9, weight: 700, align: 'center', valign: 'middle', maxLines: 2, lineHeight: 1.12 }),
        T(66, 97, 86, 12, 'Fiyat Değ.Tar.', { font: 'Inter', size: 10, weight: 700, align: 'center', valign: 'middle' }),
        T(66, 109, 86, 12, '{{tarih}}', { font: 'Inter', size: 10, align: 'center', valign: 'middle' }),
        R(153, 98, 1, 22, { name: 'Ayraç 2' }),
        T(155, 97, 93, 12, 'Birim Fiyat', { font: 'Inter', size: 10, weight: 700, align: 'center', valign: 'middle' }),
        T(155, 109, 93, 12, '{{birim_fiyat}}', { font: 'Inter', size: 10, weight: 700, align: 'center', valign: 'middle' }),
      ];
    },
  },
];

async function insertTemplates(list) {
  const models = Object.fromEntries((await db.many('SELECT id, code, width_px, height_px, colors FROM screen_models')).map((m) => [m.code, m]));
  let added = 0;
  for (const t of list) {
    const m = models[t.model];
    if (!m) continue;
    const doc = { version: 1, width: m.width_px, height: m.height_px, colors: m.colors, elements: t.elements() };
    await db.query(
      'INSERT INTO designs (dealer_id, name, category, description, screen_model_id, doc) VALUES (NULL, $1, $2, $3, $4, $5)',
      [t.name, t.category, t.description, m.id, JSON.stringify(doc)],
    );
    added++;
  }
  return added;
}

// Her sablon grubu bir kez eklenir (kullanici silerse geri gelmez).
async function seedDesigns() {
  let added = 0;
  if (!(await settings.get('designs_seeded'))) {
    added += await insertTemplates(TEMPLATES);
    await settings.set('designs_seeded', true);
  }
  if (!(await settings.get('designs_seeded_v2'))) {
    added += await insertTemplates(TEMPLATES_V2);
    await settings.set('designs_seeded_v2', true);
  }
  if (!(await settings.get('designs_seeded_v3'))) {
    added += await insertTemplates(TEMPLATES_V3);
    await settings.set('designs_seeded_v3', true);
  }
  if (!(await settings.get('designs_seeded_v4'))) {
    added += await insertTemplates(TEMPLATES_V4);
    await settings.set('designs_seeded_v4', true);
  }
  if (!(await settings.get('designs_seeded_v5'))) {
    added += await insertTemplates(TEMPLATES_V5);
    await settings.set('designs_seeded_v5', true);
  }
  if (!(await settings.get('designs_seeded_v6'))) {
    added += await insertTemplates(TEMPLATES_V6);
    await settings.set('designs_seeded_v6', true);
  }
  if (added) console.log(`Tasarım kütüphanesine ${added} hazır şablon eklendi.`);
}

module.exports = { seedDesigns, TEMPLATES, TEMPLATES_V2, TEMPLATES_V3, TEMPLATES_V4, TEMPLATES_V5, TEMPLATES_V6 };
