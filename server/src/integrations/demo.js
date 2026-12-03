// Demo: 3 ornek firma (market, yapi market, elektronik), her birinde 5 sube,
// reyonlar, urunler, sube stoklari, etiketler, gateway'ler, kullanicilar ve
// gercek bir ERP gibi davranan "Demo ERP" baglayicisi.
//
// Demo ERP her calismada firmanin mevcut verisinden yola cikip satis (stok
// azalir), mal kabul (kritik stok yenilenir), fiyat degisimi ve indirim
// uretir. Boylece stok sayfasi, ERP calisma gecmisi ve toplu etiket
// guncellemesi gercek veriyle denenebilir. Sanal gateway'ler (demogw.js)
// etiket gonderimlerini cevaplar.
const crypto = require('crypto');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const settings = require('../settings');
const dealers = require('../dealers');
const { HttpError } = require('../routes/util');

const DEMO_NAME = 'Demo Market A.Ş.';

// [kod, ad, kategori, birim, marka, fiyat, kdv, ambalaj, taban]
const CATALOG = [
  ['MNV-001', 'Domates', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 34.95, 1],
  ['MNV-002', 'Salatalık', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 29.95, 1],
  ['MNV-003', 'Muz İthal', 'Meyve & Sebze', 'kg', 'Dole', 64.9, 1],
  ['MNV-004', 'Elma Starking', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 27.5, 1],
  ['MNV-005', 'Portakal Washington', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 24.95, 1],
  ['MNV-006', 'Patates', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 17.95, 1],
  ['MNV-007', 'Kuru Soğan', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 14.95, 1],
  ['MNV-008', 'Limon', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 39.9, 1],
  ['SUT-001', 'Tam Yağlı Süt 1 L', 'Süt Ürünleri', 'adet', 'Sütaş', 42.5, 1, 1, 'lt'],
  ['SUT-002', 'Yarım Yağlı Süt 1 L', 'Süt Ürünleri', 'adet', 'Pınar', 41.9, 1, 1, 'lt'],
  ['SUT-003', 'Süzme Yoğurt 1 kg', 'Süt Ürünleri', 'adet', 'Eker', 89.9, 1, 1, 'kg'],
  ['SUT-004', 'Beyaz Peynir 500 g', 'Süt Ürünleri', 'adet', 'Tahsildaroğlu', 149.9, 1, 0.5, 'kg'],
  ['SUT-005', 'Kaşar Peyniri 400 g', 'Süt Ürünleri', 'adet', 'Sütaş', 179.5, 1, 0.4, 'kg'],
  ['SUT-006', 'Tereyağı 250 g', 'Süt Ürünleri', 'adet', 'Pınar', 129.9, 1, 0.25, 'kg'],
  ['SUT-007', 'Ayran 1 L', 'Süt Ürünleri', 'adet', 'Sütaş', 34.9, 1, 1, 'lt'],
  ['SUT-008', 'Kefir 1 L', 'Süt Ürünleri', 'adet', 'Altınkılıç', 54.9, 1, 1, 'lt'],
  ['SRK-001', 'Dana Sucuk 250 g', 'Şarküteri', 'adet', 'Namet', 164.9, 1, 0.25, 'kg'],
  ['SRK-002', 'Hindi Füme 100 g', 'Şarküteri', 'adet', 'Banvit', 54.9, 1, 0.1, 'kg'],
  ['SRK-003', 'Siyah Zeytin 500 g', 'Şarküteri', 'adet', 'Marmarabirlik', 119.9, 1, 0.5, 'kg'],
  ['SRK-004', 'Yeşil Zeytin 400 g', 'Şarküteri', 'adet', 'Tariş', 84.9, 1, 0.4, 'kg'],
  ['SRK-005', 'Yumurta 30\'lu', 'Şarküteri', 'adet', 'Keskinoğlu', 159.9, 1],
  ['KRG-001', 'Pirinç Baldo 1 kg', 'Kuru Gıda', 'adet', 'Reis', 79.9, 1, 1, 'kg'],
  ['KRG-002', 'Kırmızı Mercimek 1 kg', 'Kuru Gıda', 'adet', 'Duru', 64.5, 1, 1, 'kg'],
  ['KRG-003', 'Spagetti Makarna 500 g', 'Kuru Gıda', 'adet', 'Filiz', 22.9, 1, 0.5, 'kg'],
  ['KRG-004', 'Ayçiçek Yağı 5 L', 'Kuru Gıda', 'adet', 'Yudum', 389.9, 1, 5, 'lt'],
  ['KRG-005', 'Zeytinyağı Sızma 1 L', 'Kuru Gıda', 'adet', 'Komili', 349.9, 1, 1, 'lt'],
  ['KRG-006', 'Toz Şeker 1 kg', 'Kuru Gıda', 'adet', 'Torku', 44.9, 1, 1, 'kg'],
  ['KRG-007', 'Un 5 kg', 'Kuru Gıda', 'adet', 'Söke', 129.9, 1, 5, 'kg'],
  ['KRG-008', 'Domates Salçası 830 g', 'Kuru Gıda', 'adet', 'Tat', 74.9, 1, 0.83, 'kg'],
  ['KRG-009', 'Bulgur Pilavlık 1 kg', 'Kuru Gıda', 'adet', 'Duru', 39.9, 1, 1, 'kg'],
  ['KRG-010', 'Nohut 1 kg', 'Kuru Gıda', 'adet', 'Reis', 69.9, 1, 1, 'kg'],
  ['KHV-001', 'Türk Kahvesi 100 g', 'Kahvaltılık', 'adet', 'Kurukahveci Mehmet Efendi', 64.9, 1, 0.1, 'kg'],
  ['KHV-002', 'Siyah Çay 1 kg', 'Kahvaltılık', 'adet', 'Çaykur', 219.9, 1, 1, 'kg'],
  ['KHV-003', 'Bal Süzme 850 g', 'Kahvaltılık', 'adet', 'Balparmak', 289.9, 1, 0.85, 'kg'],
  ['KHV-004', 'Fındık Kreması 400 g', 'Kahvaltılık', 'adet', 'Nutella', 154.9, 1, 0.4, 'kg'],
  ['KHV-005', 'Reçel Vişne 380 g', 'Kahvaltılık', 'adet', 'Tamek', 59.9, 1, 0.38, 'kg'],
  ['ICK-001', 'Su 5 L', 'İçecek', 'adet', 'Erikli', 24.9, 1, 5, 'lt'],
  ['ICK-002', 'Maden Suyu 6\'lı', 'İçecek', 'paket', 'Beypazarı', 49.9, 1],
  ['ICK-003', 'Kola 2,5 L', 'İçecek', 'adet', 'Coca-Cola', 64.9, 20, 2.5, 'lt'],
  ['ICK-004', 'Portakal Suyu 1 L', 'İçecek', 'adet', 'Cappy', 54.9, 20, 1, 'lt'],
  ['ICK-005', 'Soğuk Çay Şeftali 1,5 L', 'İçecek', 'adet', 'Lipton', 44.9, 20, 1.5, 'lt'],
  ['ICK-006', 'Gazoz 1 L', 'İçecek', 'adet', 'Uludağ', 29.9, 20, 1, 'lt'],
  ['ATS-001', 'Patates Cipsi 150 g', 'Atıştırmalık', 'adet', 'Ruffles', 44.9, 10, 0.15, 'kg'],
  ['ATS-002', 'Sütlü Çikolata 80 g', 'Atıştırmalık', 'adet', 'Ülker', 34.9, 10, 0.08, 'kg'],
  ['ATS-003', 'Bisküvi 3\'lü', 'Atıştırmalık', 'paket', 'Eti', 39.9, 10],
  ['ATS-004', 'Kavrulmuş Fındık 200 g', 'Atıştırmalık', 'adet', 'Peyman', 119.9, 1, 0.2, 'kg'],
  ['ATS-005', 'Gofret 6\'lı', 'Atıştırmalık', 'paket', 'Ülker', 49.9, 10],
  ['TMZ-001', 'Bulaşık Deterjanı 1 L', 'Temizlik', 'adet', 'Fairy', 89.9, 20, 1, 'lt'],
  ['TMZ-002', 'Çamaşır Deterjanı 6 kg', 'Temizlik', 'adet', 'Omo', 449.9, 20, 6, 'kg'],
  ['TMZ-003', 'Yumuşatıcı 3 L', 'Temizlik', 'adet', 'Yumoş', 179.9, 20, 3, 'lt'],
  ['TMZ-004', 'Çamaşır Suyu 4 L', 'Temizlik', 'adet', 'ACE', 99.9, 20, 4, 'lt'],
  ['TMZ-005', 'Tuvalet Kağıdı 32\'li', 'Temizlik', 'paket', 'Selpak', 279.9, 20],
  ['TMZ-006', 'Kağıt Havlu 12\'li', 'Temizlik', 'paket', 'Solo', 199.9, 20],
  ['KSB-001', 'Şampuan 500 ml', 'Kişisel Bakım', 'adet', 'Elidor', 109.9, 20, 0.5, 'lt'],
  ['KSB-002', 'Diş Macunu 75 ml', 'Kişisel Bakım', 'adet', 'Colgate', 69.9, 20],
  ['KSB-003', 'Duş Jeli 500 ml', 'Kişisel Bakım', 'adet', 'Duru', 89.9, 20, 0.5, 'lt'],
  ['KSB-004', 'Islak Mendil 3\'lü', 'Kişisel Bakım', 'paket', 'Sleepy', 74.9, 20],
  ['DND-001', 'Dondurulmuş Bezelye 450 g', 'Dondurulmuş', 'adet', 'Superfresh', 59.9, 1, 0.45, 'kg'],
  ['DND-002', 'Pizza Karışık 2\'li', 'Dondurulmuş', 'paket', 'Dr. Oetker', 149.9, 1],
  ['DND-003', 'Dondurma Vanilya 1 L', 'Dondurulmuş', 'adet', 'Algida', 124.9, 10, 1, 'lt'],
  ['MNV-009', 'Kırmızı Biber', 'Meyve & Sebze', 'kg', 'Yerli Üretim', 49.9, 1],
  ['MNV-010', 'Marul', 'Meyve & Sebze', 'adet', 'Yerli Üretim', 19.9, 1],
  ['MNV-011', 'Çilek 500 g', 'Meyve & Sebze', 'adet', 'Yerli Üretim', 79.9, 1, 0.5, 'kg'],
  ['MNV-012', 'Avokado', 'Meyve & Sebze', 'adet', 'İthal', 34.9, 1],
  ['FRN-001', 'Ekmek 350 g', 'Fırın', 'adet', 'Halk Ekmek', 12.5, 1, 0.35, 'kg'],
  ['FRN-002', 'Tam Buğday Ekmeği', 'Fırın', 'adet', 'Uno', 39.9, 1],
  ['FRN-003', 'Simit', 'Fırın', 'adet', 'Fırın', 15, 1],
  ['FRN-004', 'Kruvasan 4\'lü', 'Fırın', 'paket', 'Ülker', 59.9, 1],
  ['ETV-001', 'Dana Kıyma', 'Et & Tavuk', 'kg', 'Kasap', 649.9, 1],
  ['ETV-002', 'Dana Kuşbaşı', 'Et & Tavuk', 'kg', 'Kasap', 699.9, 1],
  ['ETV-003', 'Tavuk Göğüs', 'Et & Tavuk', 'kg', 'Banvit', 219.9, 1],
  ['ETV-004', 'Tavuk Baget', 'Et & Tavuk', 'kg', 'Şenpiliç', 129.9, 1],
  ['ETV-005', 'Köfte 500 g', 'Et & Tavuk', 'adet', 'Namet', 289.9, 1, 0.5, 'kg'],
  ['BBK-001', 'Bebek Bezi 4 Numara 40\'lı', 'Bebek', 'paket', 'Prima', 459.9, 10],
  ['BBK-002', 'Bebek Maması 400 g', 'Bebek', 'adet', 'Bebelac', 389.9, 1, 0.4, 'kg'],
  ['BBK-003', 'Bebek Şampuanı 700 ml', 'Bebek', 'adet', 'Johnson\'s', 149.9, 20, 0.7, 'lt'],
  ['ICK-007', 'Ice Coffee 250 ml', 'İçecek', 'adet', 'Starbucks', 49.9, 20, 0.25, 'lt'],
  ['ICK-008', 'Enerji İçeceği 250 ml', 'İçecek', 'adet', 'Red Bull', 54.9, 20, 0.25, 'lt'],
  ['KRG-011', 'Mısır Gevreği 400 g', 'Kuru Gıda', 'adet', 'Nestlé', 109.9, 1, 0.4, 'kg'],
  ['KRG-012', 'Ton Balığı 3\'lü', 'Kuru Gıda', 'paket', 'Dardanel', 179.9, 1],
  ['ATS-006', 'Kraker 6\'lı', 'Atıştırmalık', 'paket', 'Eti', 44.9, 10],
  ['TMZ-007', 'Yüzey Temizleyici 2,5 L', 'Temizlik', 'adet', 'Cif', 119.9, 20, 2.5, 'lt'],
  ['KSB-005', 'Deodorant 150 ml', 'Kişisel Bakım', 'adet', 'Rexona', 99.9, 20],
  ['KSB-006', 'Tıraş Bıçağı 4\'lü', 'Kişisel Bakım', 'paket', 'Gillette', 189.9, 20],
];

// Yapi market katalogu
const CATALOG_YAPI = [
  ['BYA-001', 'İç Cephe Boyası 15 L Beyaz', 'Boya', 'adet', 'Filli Boya', 1899.9, 20, 15, 'lt'],
  ['BYA-002', 'İç Cephe Boyası 7,5 L Kırık Beyaz', 'Boya', 'adet', 'Marshall', 1049.9, 20, 7.5, 'lt'],
  ['BYA-003', 'Dış Cephe Boyası 15 L', 'Boya', 'adet', 'Dyo', 2399.9, 20, 15, 'lt'],
  ['BYA-004', 'Tavan Boyası 10 kg', 'Boya', 'adet', 'Polisan', 649.9, 20, 10, 'kg'],
  ['BYA-005', 'Sentetik Yağlı Boya 2,5 L', 'Boya', 'adet', 'Çbs', 589.9, 20, 2.5, 'lt'],
  ['BYA-006', 'Astar 7,5 L', 'Boya', 'adet', 'Filli Boya', 699.9, 20, 7.5, 'lt'],
  ['BYA-007', 'Rulo Fırça 25 cm', 'Boya', 'adet', 'Gürbüz', 149.9, 20],
  ['BYA-008', 'Maskeleme Bandı 48 mm', 'Boya', 'adet', 'Tesa', 59.9, 20],
  ['HRD-001', 'Akülü Vidalama 18 V', 'El Aletleri', 'adet', 'Bosch', 3499.9, 20],
  ['HRD-002', 'Darbeli Matkap 750 W', 'El Aletleri', 'adet', 'Makita', 2799.9, 20],
  ['HRD-003', 'Avuç Taşlama 115 mm', 'El Aletleri', 'adet', 'Black+Decker', 1599.9, 20],
  ['HRD-004', 'Çekiç 500 g', 'El Aletleri', 'adet', 'İzeltaş', 249.9, 20],
  ['HRD-005', 'Tornavida Seti 6\'lı', 'El Aletleri', 'set', 'Stanley', 399.9, 20],
  ['HRD-006', 'Şerit Metre 5 m', 'El Aletleri', 'adet', 'Stanley', 189.9, 20],
  ['HRD-007', 'Lokma Takımı 94 Parça', 'El Aletleri', 'set', 'Ceta Form', 1899.9, 20],
  ['HRD-008', 'Su Terazisi 60 cm', 'El Aletleri', 'adet', 'Bosch', 349.9, 20],
  ['BGL-001', 'Vida Seti 300 Parça', 'Bağlantı', 'set', 'Rawlplug', 229.9, 20],
  ['BGL-002', 'Dübel 8 mm 100\'lü', 'Bağlantı', 'paket', 'Fischer', 89.9, 20],
  ['BGL-003', 'Silikon Şeffaf 280 ml', 'Bağlantı', 'adet', 'Akfix', 99.9, 20],
  ['BGL-004', 'Montaj Köpüğü 750 ml', 'Bağlantı', 'adet', 'Akfix', 189.9, 20],
  ['BGL-005', 'Japon Yapıştırıcı 20 g', 'Bağlantı', 'adet', 'Pattex', 54.9, 20],
  ['ELK-001', 'LED Ampul 9 W E27', 'Elektrik', 'adet', 'Philips', 69.9, 20],
  ['ELK-002', 'LED Ampul 4\'lü Paket', 'Elektrik', 'paket', 'Osram', 199.9, 20],
  ['ELK-003', 'Uzatma Kablosu 3\'lü 3 m', 'Elektrik', 'adet', 'Viko', 279.9, 20],
  ['ELK-004', 'NYM Kablo 3x2,5 mm', 'Elektrik', 'm', 'Öznur', 64.9, 20],
  ['ELK-005', 'Anahtar Priz Beyaz', 'Elektrik', 'adet', 'Viko', 89.9, 20],
  ['ELK-006', 'Sigorta 16 A', 'Elektrik', 'adet', 'Schneider', 129.9, 20],
  ['ELK-007', 'LED Projektör 50 W', 'Elektrik', 'adet', 'Cata', 449.9, 20],
  ['TSS-001', 'Lavabo Bataryası', 'Tesisat', 'adet', 'Artema', 1299.9, 20],
  ['TSS-002', 'Eviye Bataryası', 'Tesisat', 'adet', 'E.C.A.', 1149.9, 20],
  ['TSS-003', 'Duş Seti', 'Tesisat', 'set', 'Grohe', 2499.9, 20],
  ['TSS-004', 'Klozet Kapağı', 'Tesisat', 'adet', 'Vitra', 899.9, 20],
  ['TSS-005', 'PPRC Boru 20 mm 4 m', 'Tesisat', 'adet', 'Firat', 74.9, 20],
  ['TSS-006', 'Sifon Lavabo', 'Tesisat', 'adet', 'Tema', 149.9, 20],
  ['BHC-001', 'Çim Tohumu 1 kg', 'Bahçe', 'adet', 'Agrobest', 249.9, 20, 1, 'kg'],
  ['BHC-002', 'Bahçe Hortumu 20 m', 'Bahçe', 'adet', 'Gardena', 599.9, 20],
  ['BHC-003', 'Saksı Toprağı 20 L', 'Bahçe', 'adet', 'Klasmann', 129.9, 20, 20, 'lt'],
  ['BHC-004', 'Budama Makası', 'Bahçe', 'adet', 'Fiskars', 449.9, 20],
  ['BHC-005', 'Plastik Bahçe Sandalyesi', 'Bahçe', 'adet', 'Koçtaş', 299.9, 20],
  ['BHC-006', 'Mangal Kömürü 5 kg', 'Bahçe', 'adet', 'Bigbang', 179.9, 20, 5, 'kg'],
  ['ZMN-001', 'Laminat Parke 8 mm', 'Zemin & Duvar', 'm²', 'AGT', 289.9, 20],
  ['ZMN-002', 'Seramik Yer Karosu 60x60', 'Zemin & Duvar', 'm²', 'Çanakkale Seramik', 399.9, 20],
  ['ZMN-003', 'Duvar Kağıdı 10 m', 'Zemin & Duvar', 'rulo', 'Decowall', 349.9, 20],
  ['ZMN-004', 'Seramik Yapıştırıcı 25 kg', 'Zemin & Duvar', 'adet', 'Kalekim', 219.9, 20, 25, 'kg'],
  ['ZMN-005', 'Derz Dolgu 5 kg', 'Zemin & Duvar', 'adet', 'Kalekim', 159.9, 20, 5, 'kg'],
  ['DPL-001', 'Plastik Saklama Kutusu 50 L', 'Depolama', 'adet', 'Tontarelli', 349.9, 20],
  ['DPL-002', 'Çelik Raf 5 Katlı', 'Depolama', 'adet', 'Bayraktar', 1499.9, 20],
  ['DPL-003', 'Alüminyum Merdiven 5 Basamak', 'Depolama', 'adet', 'Çağsan', 1899.9, 20],
  ['DPL-004', 'Takım Çantası 19"', 'Depolama', 'adet', 'Stanley', 699.9, 20],
];

// Elektronik / beyaz esya katalogu
const CATALOG_ELEKTRONIK = [
  ['TEL-001', 'Akıllı Telefon 128 GB Siyah', 'Telefon', 'adet', 'Samsung', 21999, 20],
  ['TEL-002', 'Akıllı Telefon 256 GB Mavi', 'Telefon', 'adet', 'Apple', 64999, 20],
  ['TEL-003', 'Akıllı Telefon 128 GB Yeşil', 'Telefon', 'adet', 'Xiaomi', 14999, 20],
  ['TEL-004', 'Akıllı Saat 44 mm', 'Telefon', 'adet', 'Samsung', 8999, 20],
  ['TEL-005', 'Kablosuz Kulaklık', 'Telefon', 'adet', 'Apple', 7499, 20],
  ['TEL-006', 'Hızlı Şarj Adaptörü 25 W', 'Telefon', 'adet', 'Anker', 699.9, 20],
  ['TEL-007', 'Powerbank 20000 mAh', 'Telefon', 'adet', 'Xiaomi', 999.9, 20],
  ['BLG-001', 'Dizüstü Bilgisayar 15,6" i5', 'Bilgisayar', 'adet', 'Lenovo', 27999, 20],
  ['BLG-002', 'Dizüstü Bilgisayar 14" M3', 'Bilgisayar', 'adet', 'Apple', 54999, 20],
  ['BLG-003', 'Oyun Bilgisayarı RTX 4060', 'Bilgisayar', 'adet', 'Monster', 42999, 20],
  ['BLG-004', 'Tablet 11" 128 GB', 'Bilgisayar', 'adet', 'Samsung', 12999, 20],
  ['BLG-005', 'Monitör 27" 165 Hz', 'Bilgisayar', 'adet', 'LG', 7999, 20],
  ['BLG-006', 'Kablosuz Mouse', 'Bilgisayar', 'adet', 'Logitech', 649.9, 20],
  ['BLG-007', 'Mekanik Klavye', 'Bilgisayar', 'adet', 'Razer', 2499, 20],
  ['BLG-008', 'Taşınabilir SSD 1 TB', 'Bilgisayar', 'adet', 'Samsung', 3299, 20],
  ['TV-001', 'Televizyon 55" 4K', 'TV & Ses', 'adet', 'Samsung', 29999, 20],
  ['TV-002', 'Televizyon 65" OLED', 'TV & Ses', 'adet', 'LG', 64999, 20],
  ['TV-003', 'Televizyon 43" Full HD', 'TV & Ses', 'adet', 'Vestel', 11999, 20],
  ['TV-004', 'Soundbar 3.1', 'TV & Ses', 'adet', 'Sony', 9999, 20],
  ['TV-005', 'Bluetooth Hoparlör', 'TV & Ses', 'adet', 'JBL', 3499, 20],
  ['TV-006', 'TV Duvar Askı Aparatı', 'TV & Ses', 'adet', 'Kalite', 499.9, 20],
  ['BYZ-001', 'Buzdolabı No Frost 500 L', 'Beyaz Eşya', 'adet', 'Arçelik', 34999, 20],
  ['BYZ-002', 'Çamaşır Makinesi 9 kg', 'Beyaz Eşya', 'adet', 'Bosch', 24999, 20],
  ['BYZ-003', 'Bulaşık Makinesi 5 Programlı', 'Beyaz Eşya', 'adet', 'Beko', 17999, 20],
  ['BYZ-004', 'Kurutma Makinesi 9 kg', 'Beyaz Eşya', 'adet', 'Siemens', 27999, 20],
  ['BYZ-005', 'Ankastre Fırın', 'Beyaz Eşya', 'adet', 'Bosch', 15999, 20],
  ['BYZ-006', 'Derin Dondurucu 7 Çekmeceli', 'Beyaz Eşya', 'adet', 'Vestel', 16999, 20],
  ['KEA-001', 'Robot Süpürge', 'Küçük Ev Aletleri', 'adet', 'Xiaomi', 9999, 20],
  ['KEA-002', 'Dikey Süpürge', 'Küçük Ev Aletleri', 'adet', 'Dyson', 21999, 20],
  ['KEA-003', 'Airfryer 5,5 L', 'Küçük Ev Aletleri', 'adet', 'Philips', 4999, 20],
  ['KEA-004', 'Türk Kahvesi Makinesi', 'Küçük Ev Aletleri', 'adet', 'Arzum', 1799, 20],
  ['KEA-005', 'Espresso Makinesi', 'Küçük Ev Aletleri', 'adet', 'De\'Longhi', 13999, 20],
  ['KEA-006', 'Ütü 2600 W', 'Küçük Ev Aletleri', 'adet', 'Tefal', 2299, 20],
  ['KEA-007', 'Blender Seti', 'Küçük Ev Aletleri', 'adet', 'Braun', 2799, 20],
  ['KEA-008', 'Çay Makinesi', 'Küçük Ev Aletleri', 'adet', 'Karaca', 2499, 20],
  ['KBK-001', 'Saç Kurutma Makinesi', 'Kişisel Bakım', 'adet', 'Dyson', 15999, 20],
  ['KBK-002', 'Tıraş Makinesi', 'Kişisel Bakım', 'adet', 'Philips', 3999, 20],
  ['KBK-003', 'Elektrikli Diş Fırçası', 'Kişisel Bakım', 'adet', 'Oral-B', 1999, 20],
  ['KBK-004', 'Saç Düzleştirici', 'Kişisel Bakım', 'adet', 'Remington', 1499, 20],
  ['OYN-001', 'Oyun Konsolu', 'Oyun', 'adet', 'Sony', 24999, 20],
  ['OYN-002', 'Oyun Kolu', 'Oyun', 'adet', 'Sony', 2799, 20],
  ['OYN-003', 'Oyun Kulaklığı', 'Oyun', 'adet', 'HyperX', 1999, 20],
  ['OYN-004', 'El Konsolu', 'Oyun', 'adet', 'Nintendo', 11999, 20],
  ['FTO-001', 'Aksiyon Kamerası', 'Fotoğraf', 'adet', 'GoPro', 14999, 20],
  ['FTO-002', 'Aynasız Fotoğraf Makinesi', 'Fotoğraf', 'adet', 'Canon', 39999, 20],
  ['FTO-003', 'Hafıza Kartı 128 GB', 'Fotoğraf', 'adet', 'SanDisk', 549.9, 20],
];

// Demo firmalari. size: subenin buyuklugu (stok ve satis carpani).
// sales: subedeki gunluk ortalama satis adedi (buyuk sube icin).
const FIRMS = [
  {
    key: 'market', name: DEMO_NAME, code: 'DEMO', legal: 'Demo Market Gıda Ticaret A.Ş.', sector: 'market', mail: 'demo',
    phone: '0212 000 00 00', city: 'İstanbul', district: 'Kadıköy', catalog: CATALOG, devicesPerBranch: 24, sales: 6, hours: '08:00-22:00',
    min: (c) => (/^(MNV|FRN)/.test(c) ? 25 : /^(SUT|SRK|ETV)/.test(c) ? 15 : 10),
    outCodes: ['KRG-004', 'SUT-005', 'TMZ-002', 'ETV-002'],
    branches: [
      { name: 'Kadıköy', code: 'KDK', erp: '1', region: 'Marmara', city: 'İstanbul', district: 'Kadıköy', size: 1.0 },
      { name: 'Beşiktaş', code: 'BSK', erp: '2', region: 'Marmara', city: 'İstanbul', district: 'Beşiktaş', size: 0.8 },
      { name: 'Çankaya', code: 'CNK', erp: '3', region: 'İç Anadolu', city: 'Ankara', district: 'Çankaya', size: 0.7 },
      { name: 'Bornova', code: 'BRN', erp: '4', region: 'Ege', city: 'İzmir', district: 'Bornova', size: 0.6 },
      { name: 'Nilüfer', code: 'NLF', erp: '5', region: 'Marmara', city: 'Bursa', district: 'Nilüfer', size: 0.5 },
    ],
  },
  {
    key: 'yapi', name: 'Demo Yapı Market Ltd.', code: 'DEMOYM', legal: 'Demo Yapı Market ve İnşaat Malzemeleri Ltd. Şti.', sector: 'diger', mail: 'yapi',
    phone: '0216 000 00 00', city: 'İstanbul', district: 'Ümraniye', catalog: CATALOG_YAPI, devicesPerBranch: 20, sales: 3, hours: '09:00-21:00',
    min: (c) => (/^(BGL|ELK)/.test(c) ? 12 : /^(HRD|TSS|DPL)/.test(c) ? 4 : 6),
    outCodes: ['HRD-001', 'BYA-003', 'TSS-003'],
    branches: [
      { name: 'Ümraniye', code: 'UMR', erp: '1', region: 'Marmara', city: 'İstanbul', district: 'Ümraniye', size: 1.0 },
      { name: 'Bağcılar', code: 'BGC', erp: '2', region: 'Marmara', city: 'İstanbul', district: 'Bağcılar', size: 0.8 },
      { name: 'Keçiören', code: 'KCR', erp: '3', region: 'İç Anadolu', city: 'Ankara', district: 'Keçiören', size: 0.7 },
      { name: 'Karşıyaka', code: 'KSY', erp: '4', region: 'Ege', city: 'İzmir', district: 'Karşıyaka', size: 0.6 },
      { name: 'Muratpaşa', code: 'MRP', erp: '5', region: 'Akdeniz', city: 'Antalya', district: 'Muratpaşa', size: 0.5 },
    ],
  },
  {
    key: 'elektronik', name: 'Demo Elektronik A.Ş.', code: 'DEMOEL', legal: 'Demo Elektronik ve Beyaz Eşya Mağazaları A.Ş.', sector: 'elektronik', mail: 'elektronik',
    phone: '0312 000 00 00', city: 'Ankara', district: 'Yenimahalle', catalog: CATALOG_ELEKTRONIK, devicesPerBranch: 16, sales: 1.5, hours: '10:00-22:00',
    min: (c) => (/^(TEL-00[67]|BLG-00[678]|FTO-003|TV-006)/.test(c) ? 8 : /^(BYZ|TV)/.test(c) ? 2 : 3),
    outCodes: ['TEL-002', 'OYN-001', 'BYZ-004'],
    branches: [
      { name: 'Ataşehir', code: 'ATS', erp: '1', region: 'Marmara', city: 'İstanbul', district: 'Ataşehir', size: 1.0 },
      { name: 'Bakırköy', code: 'BKR', erp: '2', region: 'Marmara', city: 'İstanbul', district: 'Bakırköy', size: 0.85 },
      { name: 'Yenimahalle', code: 'YNM', erp: '3', region: 'İç Anadolu', city: 'Ankara', district: 'Yenimahalle', size: 0.7 },
      { name: 'Konak', code: 'KNK', erp: '4', region: 'Ege', city: 'İzmir', district: 'Konak', size: 0.6 },
      { name: 'Seyhan', code: 'SYH', erp: '5', region: 'Akdeniz', city: 'Adana', district: 'Seyhan', size: 0.5 },
    ],
  },
];
const firmByKey = (k) => FIRMS.find((f) => f.key === k) || FIRMS[0];
const BRANCH_SIZES = [1, 0.8, 0.7, 0.6, 0.5];

// Tekrarlanabilir rastgelelik (ayni seed ayni katalog stogunu verir)
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function ean13(base12) {
  const d = String(base12).padStart(12, '0').slice(0, 12).split('').map(Number);
  const sum = d.reduce((a, x, i) => a + x * (i % 2 ? 3 : 1), 0);
  return d.join('') + ((10 - (sum % 10)) % 10);
}

// Fiyati market fiyatina yuvarlar (,50 / ,90 / ,95)
function marketPrice(p) {
  const whole = Math.floor(p);
  const frac = p - whole;
  const ends = [0.5, 0.9, 0.95];
  const best = ends.reduce((a, e) => (Math.abs(e - frac) < Math.abs(a - frac) ? e : a), ends[0]);
  return Math.max(1, Math.round((whole + best) * 100) / 100);
}

// Ilk calisma: tum katalog + sube stoklari
function initialItems(firm, branches) {
  const r = rng(42 + firm.code.length);
  const items = [];
  const prefix = firm.key === 'market' ? 'D' : firm.key === 'yapi' ? 'Y' : 'E';
  firm.catalog.forEach(([code, name, category, unit, brand, price, vat, unitQty, unitBase], i) => {
    const externalId = prefix + String(1000 + i);
    items.push({
      code, externalId, barcode: ean13('869' + (FIRMS.indexOf(firm) + 1) + String(100000 + i * 137).slice(-6) + '00'),
      name, category, unit, brand, price, cost: Math.round(price * (firm.key === 'elektronik' ? 0.82 : 0.72) * 100) / 100, vatRate: vat, unitQty, unitBase,
    });
    for (const b of branches) {
      const min = firm.min(code);
      items.push({ code, externalId, branch: b.erp_code, stock: Math.round(min * (0.7 + r() * 5) * (0.6 + 0.4 * (b.size || 1))), minStock: min });
    }
  });
  // Birkac urun stokta yok / kritik (ekranlarda gorunsun)
  const out = new Set(firm.outCodes || []);
  for (const it of items) if (it.branch && out.has(it.code)) it.stock = it.branch === branches[0].erp_code ? 0 : Math.max(1, Math.round(firm.min(it.code) * 0.3));
  return items;
}

// Sonraki calismalar: satis, mal kabul, fiyat degisimi, indirim
async function fetchDemo(integration) {
  const firm = firmByKey((integration.config || {}).demo);
  const branches = await db.many('SELECT id, name, code, erp_code FROM branches WHERE tenant_id = $1 ORDER BY id', [integration.tenant_id]);
  const products = await db.many(
    `SELECT id, code, external_id, name, price, old_price, min_stock FROM products
      WHERE tenant_id = $1 AND status = 'active' ORDER BY id`, [integration.tenant_id]);
  const sized = branches.map((b, i) => ({ ...b, erp_code: b.erp_code || b.code || b.name, size: BRANCH_SIZES[i] || 0.5 }));
  if (!products.length) return { items: initialItems(firm, sized) };
  const stocks = await db.many(
    `SELECT product_id, scope_id, stock_qty, min_stock FROM product_prices WHERE tenant_id = $1 AND scope = 'branch' AND list_code IS NULL`,
    [integration.tenant_id]);
  const sm = new Map(stocks.map((s) => [s.product_id + ':' + s.scope_id, s]));
  const rnd = Math.random;
  const items = [];
  for (const p of products) {
    const key = { code: p.code, externalId: p.external_id || undefined };
    let price = Number(p.price) || null;
    let oldPrice = p.old_price != null ? Number(p.old_price) : null;
    const x = rnd();
    if (price && oldPrice && oldPrice > price && x < 0.12) { price = oldPrice; oldPrice = 0; }            // indirim bitti
    else if (price && x < 0.02) { oldPrice = price; price = marketPrice(price * (0.78 + rnd() * 0.1)); }  // yeni indirim
    else if (price && x < 0.06) price = marketPrice(price * (0.95 + rnd() * 0.17));                       // fiyat degisimi
    items.push({ ...key, price: price || undefined, oldPrice: oldPrice === null ? undefined : oldPrice });
    for (const b of sized) {
      const s = sm.get(p.id + ':' + b.id);
      const min = s && s.min_stock != null ? Number(s.min_stock) : (p.min_stock != null ? Number(p.min_stock) : firm.min(p.code));
      let qty = s && s.stock_qty != null ? Number(s.stock_qty) : Math.round(min * 3);
      if (rnd() < 0.65) qty -= Math.round(rnd() * firm.sales * b.size);         // satis
      if (qty <= min && rnd() < 0.3) qty += Math.round(min * (3 + rnd() * 3));  // mal kabul
      items.push({ ...key, branch: b.erp_code, stock: Math.max(0, qty), minStock: min });
    }
  }
  return { items };
}

// ---------------- Demo kurulumu ----------------
// settings.demo: { tenants: [{id, key, integrationId}], tenantId, integrationId (ilk firma), salt, gateways }
function demoTenants(s) {
  if (Array.isArray(s.tenants) && s.tenants.length) return s.tenants;
  return s.tenantId ? [{ id: s.tenantId, key: 'market', integrationId: s.integrationId }] : [];
}

async function demoState() {
  const s = await settings.get('demo');
  if (!s || !s.tenantId) return null;
  const list = demoTenants(s);
  const rows = await db.many('SELECT id, name FROM tenants WHERE id = ANY($1::bigint[])', [list.map((t) => t.id)]);
  if (!rows.length) return null;
  const names = new Map(rows.map((r) => [Number(r.id), r.name]));
  const tenants = list.filter((t) => names.has(Number(t.id))).map((t) => ({ ...t, name: names.get(Number(t.id)) }));
  return { ...s, tenants, tenantName: tenants.map((t) => t.name).join(', ') };
}

function demoSecret(salt, id) { return crypto.createHash('sha256').update('demo-gw:' + salt + ':' + id).digest('hex'); }

// E-posta icin Turkce karakterleri sadelestirir
function slug(s) {
  const map = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', Ç: 'c', Ğ: 'g', İ: 'i', Ö: 'o', Ş: 's', Ü: 'u' };
  return String(s).replace(/[çğıöşüÇĞİÖŞÜ]/g, (c) => map[c]).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

// Sanal gateway kimligi: DE0000000<firma>A<sube> (12 hane hex)
function gatewayId(fi, bi) { return 'DE0000000' + (fi + 1) + 'A' + (bi + 1); }

async function seedDemo(actor) {
  if (await demoState()) throw new HttpError(409, 'HATA: Demo firma zaten kurulu.');
  for (const f of FIRMS) {
    if (await db.one('SELECT id FROM tenants WHERE lower(name) = lower($1)', [f.name])) throw new HttpError(409, 'HATA: "' + f.name + '" adında bir firma zaten var.');
  }
  const dealerId = await dealers.defaultDealerId();
  const salt = crypto.randomBytes(16).toString('hex');
  const password = auth.generatePassword();
  const models = Object.fromEntries((await db.many('SELECT id, code FROM screen_models')).map((m) => [m.code, m.id]));
  const users = [];
  const created = [];

  for (const [fi, firm] of FIRMS.entries()) {
    const cr = await db.tx(async (c) => {
      const t = (await c.query(
        `INSERT INTO tenants (dealer_id, name, code, legal_name, contact_name, phone, email, city, district, sector, tax_office, tax_number, address, notes)
         VALUES ($1, $2, $3, $4, 'Demo Yönetici', $5, $6, $7, $8, $9, $10, $11, $12,
                 'Demo verisi: Sistem Ayarları → Demo bölümünden silinebilir.') RETURNING id`,
        [dealerId, firm.name, firm.code, firm.legal, firm.phone, firm.mail + '@demo.local', firm.city, firm.district, firm.sector,
          firm.district + ' V.D.', String(1000000000 + fi * 111111111), firm.district + ' Mah. Demo Cad. No: ' + (fi + 1)])).rows[0];
      const regions = {};
      for (const rn of [...new Set(firm.branches.map((b) => b.region))]) {
        regions[rn] = (await c.query('INSERT INTO regions (tenant_id, name) VALUES ($1, $2) RETURNING id', [t.id, rn])).rows[0].id;
      }
      const zoneNames = [...new Set(firm.catalog.map((x) => x[2]))];
      const branches = [];
      for (const b of firm.branches) {
        const row = (await c.query(
          `INSERT INTO branches (dealer_id, tenant_id, region_id, name, code, erp_code, city, district, opening_hours, manager_name)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [dealerId, t.id, regions[b.region], b.name, b.code, b.erp, b.city, b.district, firm.hours, b.name + ' Şube Müdürü'])).rows[0];
        branches.push({ ...b, id: row.id });
        for (const [i, zn] of zoneNames.entries()) {
          await c.query(`INSERT INTO zones (branch_id, type, name, sort) VALUES ($1, 'reyon', $2, $3)`, [row.id, zn, i]);
        }
      }
      // Kullanicilar: firma yoneticisi, her sube icin sube muduru, fiyat yoneticisi
      const label = firm.name.replace(/^Demo /, '').replace(/ (A\.Ş\.|Ltd\.)$/, '');
      const mk = async (local, fullName, role, branchId, text) => {
        const email = firm.mail + '.' + local + '@demo.local';
        const id = await auth.createUser(c, { email, fullName, role, dealerId, tenantId: t.id, branchId: branchId || null, password, createdBy: actor.id });
        users.push({ label: text, email, password });
        return id;
      };
      const adminId = await mk('yonetici', label + ' Firma Yöneticisi', 'tenant_admin', null, label + ' · firma yöneticisi');
      for (const b of branches) await mk(slug(b.name), b.name + ' Şube Müdürü', 'branch_admin', b.id, label + ' · ' + b.name + ' şube müdürü');
      await mk('fiyat', label + ' Fiyat Sorumlusu', 'price_manager', null, label + ' · fiyat yöneticisi');

      const gateways = [];
      for (const [bi, b] of branches.entries()) {
        const id = gatewayId(fi, bi);
        await c.query(
          `INSERT INTO gateways (id, name, state, dealer_id, tenant_id, branch_id, secret_hash, fw_version, nrf_ok, activated_at, first_seen_at, location, capacity)
           VALUES ($1, $2, 'active', $3, $4, $5, $6, '2.5.0', TRUE, now(), now(), $7, 3000)
           ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, state = 'active', dealer_id = EXCLUDED.dealer_id, tenant_id = EXCLUDED.tenant_id,
             branch_id = EXCLUDED.branch_id, secret_hash = EXCLUDED.secret_hash`,
          [id, b.name + ' Gateway', dealerId, t.id, b.id,
            crypto.createHash('sha256').update(demoSecret(salt, id)).digest('hex'), b.name + ' kasa arkası']);
        gateways.push(id);
      }
      const integ = (await c.query(
        `INSERT INTO integrations (dealer_id, tenant_id, name, type, config, schedule_minutes, created_by, next_run_at)
         VALUES ($1, $2, 'Demo ERP', 'demo', $3, 10, $4, now() + interval '10 minutes') RETURNING id`,
        [dealerId, t.id, JSON.stringify({ demo: firm.key }), actor.id])).rows[0];
      return { firm, fi, tenantId: t.id, adminId, branches, gateways, integrationId: integ.id };
    });
    created.push(cr);
  }

  const integrations = require('./index');
  for (const cr of created) {
    // Urunler ve stoklar: Demo ERP'nin ilk calismasi (etiket gonderimi yok)
    await db.query('UPDATE integrations SET auto_send = FALSE WHERE id = $1', [cr.integrationId]);
    await integrations.run(cr.integrationId, { trigger: 'manual', user: actor });
    await db.query('UPDATE integrations SET auto_send = TRUE WHERE id = $1', [cr.integrationId]);
    cr.devRows = await seedDevices(cr, models, dealerId);
    await backfill(cr, dealerId);
  }

  await settings.set('demo', {
    tenantId: created[0].tenantId, integrationId: created[0].integrationId, salt, gateways: created.flatMap((cr) => cr.gateways),
    tenants: created.map((cr) => ({ id: cr.tenantId, key: cr.firm.key, integrationId: cr.integrationId })),
    weak: { battery: created.flatMap((cr) => cr.lowBattery), link: created.flatMap((cr) => cr.weakLink) },
    createdAt: new Date().toISOString(),
  });
  require('./demogw').start();

  // Ilk etiket yuklemesi (sanal gateway'ler baglaninca gider)
  const labelsync = require('../labelsync');
  const batchIds = [];
  for (const cr of created) {
    const sys = integrations.systemUser({ id: cr.integrationId, name: 'Demo ERP', dealer_id: dealerId, tenant_id: cr.tenantId });
    const first = await labelsync.sync(sys, { pending: true }, { name: 'Demo: ilk etiket yüklemesi', source: 'integration' });
    batchIds.push(first.batchId);
    await audit.log(actor, 'demo.created', { entityType: 'tenant', entityId: cr.tenantId, tenantId: cr.tenantId, message: cr.firm.name });
  }

  return {
    tenantId: created[0].tenantId, integrationId: created[0].integrationId, batchId: batchIds[0], batchIds,
    tenants: created.map((cr) => ({ id: cr.tenantId, name: cr.firm.name, integrationId: cr.integrationId, branches: cr.branches.length, devices: cr.devRows.length })),
    users,
  };
}

// Etiketler: her subede firmaya gore 16-24 etiket, urunlere ve reyonlara bagli
async function seedDevices(cr, models, dealerId) {
  const { firm, fi } = cr;
  const products = await db.many('SELECT id, code, name FROM products WHERE tenant_id = $1 ORDER BY id', [cr.tenantId]);
  const zones = await db.many(`SELECT id, branch_id, name FROM zones WHERE branch_id = ANY($1::bigint[])`, [cr.branches.map((b) => b.id)]);
  const catOf = new Map(firm.catalog.map((x) => [x[0], x[2]]));
  const zoneFor = (bid, code) => { const z = zones.find((x) => Number(x.branch_id) === Number(bid) && x.name === catOf.get(code)); return z ? z.id : null; };
  const cycles = {
    market: ['EPD29-BWR', 'EPD29-BWR', 'EPD154-BWRY', 'EPD42-BW', 'EPD213-BWR'],
    yapi: ['EPD29-BWR', 'EPD42-BW', 'EPD213-BWR', 'EPD29-BWR'],
    elektronik: ['EPD42-BW', 'EPD29-BWR', 'EPD154-BWRY'],
  };
  const modelCycle = (cycles[firm.key] || cycles.market).map((m) => models[m]).filter(Boolean);
  const devRows = [];
  const per = firm.devicesPerBranch;
  cr.branches.forEach((b, bi) => {
    for (let k = 0; k < per; k++) {
      const p = products[(k * 3 + bi * 7) % products.length];
      devRows.push({
        id: '99' + (fi + 1) + (bi + 1) + String(k).padStart(4, '0'), branch: b.id, gw: cr.gateways[bi], product: p.id, name: p.name,
        model: modelCycle[k % modelCycle.length], zone: zoneFor(b.id, p.code), pos: { x: 0.06 + (k % 6) * 0.16, y: 0.1 + Math.floor(k / 6) * 0.22 },
      });
    }
  });
  await db.query(
    `INSERT INTO devices (id, name, model_id, dealer_id, tenant_id, branch_id, gateway_id, product_id, zone_id, pos, needs_sync,
                          battery_mv, battery_pct, link_quality, temperature, fw_version, last_seen_at, warranty_start, warranty_end)
     SELECT t.id, t.name, t.model, $1, $2, t.branch, t.gw, t.product, t.zone, t.pos::jsonb, TRUE,
            2800 + (random() * 200)::int, 70 + (random() * 30)::int, 70 + (random() * 30)::int, 21 + (random() * 4)::numeric(4,1), '1.4.2', now(),
            current_date - 120, current_date + 610
       FROM unnest($3::text[], $4::text[], $5::bigint[], $6::bigint[], $7::text[], $8::bigint[], $9::bigint[], $10::text[])
            AS t(id, name, model, branch, gw, product, zone, pos)
     ON CONFLICT (id) DO NOTHING`,
    [dealerId, cr.tenantId, devRows.map((d) => d.id), devRows.map((d) => d.name), devRows.map((d) => d.model),
      devRows.map((d) => d.branch), devRows.map((d) => d.gw), devRows.map((d) => d.product), devRows.map((d) => d.zone), devRows.map((d) => JSON.stringify(d.pos))]);
  // Birkac etiket: dusuk pil / zayif sinyal (uyari ekranlari icin)
  // (sanal gateway bu etiketler icin dusuk deger bildirmeye devam eder: settings.demo.weak)
  const pick = (i) => devRows[i % devRows.length].id;
  cr.lowBattery = [pick(4), pick(per + 9), pick(per * 3 + 2)];
  cr.weakLink = [pick(per * 2 - 1), pick(per * 4 + 5)];
  await db.query(`UPDATE devices SET battery_pct = 12, battery_mv = 2380 WHERE id = ANY($1)`, [cr.lowBattery]);
  await db.query(`UPDATE devices SET link_quality = 28 WHERE id = ANY($1)`, [cr.weakLink]);
  await db.query(
    `INSERT INTO device_assignments (device_id, slot, product_id, product_name, assigned_by) SELECT id, 1, product_id, name, 'demo' FROM devices WHERE id = ANY($1)`,
    [devRows.map((d) => d.id)]);
  return devRows;
}

// Grafikler bos kalmasin: son 30 gunun stok hareketleri, son 14 gunun
// etiket gonderimleri ve son 6 gunun ERP calismalari geriye dogru uretilir.
async function backfill(cr, dealerId) {
  const r = rng(7 + cr.fi);
  const devRows = cr.devRows;
  const productCount = (await db.one('SELECT count(*)::int AS n FROM products WHERE tenant_id = $1', [cr.tenantId])).n;
  const levels = await db.many(
    `SELECT product_id, scope_id, stock_qty, min_stock FROM product_prices WHERE tenant_id = $1 AND scope = 'branch' AND list_code IS NULL`, [cr.tenantId]);
  const sizeOf = new Map(cr.branches.map((b) => [Number(b.id), b.size || 1]));
  const hp = []; const hb = []; const hq = []; const hd = []; const ht = [];
  for (const l of levels) {
    let qty = Number(l.stock_qty) || 0;
    const min = Number(l.min_stock) || 10;
    const daily = cr.firm.sales * (sizeOf.get(Number(l.scope_id)) || 1);
    for (let day = 1; day <= 30; day++) {
      const sold = Math.round(r() * daily * 1.2);
      let prev = qty + sold;
      if (r() < 0.12) prev = Math.max(0, prev - Math.round(min * (3 + r() * 2))); // o gun mal kabul olmus
      hp.push(l.product_id); hb.push(l.scope_id); hq.push(qty); hd.push(qty - prev);
      ht.push(new Date(Date.now() - day * 86400000 + Math.round(r() * 3600000)).toISOString());
      qty = prev;
    }
  }
  await db.query(
    `INSERT INTO stock_history (tenant_id, product_id, branch_id, qty, delta, source, created_at)
     SELECT $1, t.p, t.b, t.q, t.d, 'erp', t.at FROM unnest($2::bigint[], $3::bigint[], $4::numeric[], $5::numeric[], $6::timestamptz[]) AS t(p, b, q, d, at)`,
    [cr.tenantId, hp, hb, hq, hd, ht]);

  // Gecmis toplu gonderimler
  for (let day = 13; day >= 1; day--) {
    const runs = 1 + Math.floor(r() * 3);
    for (let k = 0; k < runs; k++) {
      const at = new Date(Date.now() - day * 86400000 + (8 + k * 4) * 3600000);
      const picked = devRows.filter(() => r() < 0.35);
      if (!picked.length) continue;
      const b = (await db.one(
        `INSERT INTO update_batches (dealer_id, tenant_id, name, source, username, total, created_at, finished_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7::timestamptz + interval '4 minutes') RETURNING id`,
        [dealerId, cr.tenantId, k === 0 ? 'ERP eşitleme: Demo ERP' : 'Ürün güncellemesi (' + picked.length + ' etiket)', k === 0 ? 'integration' : 'product', 'ERP: Demo ERP', picked.length, at])).id;
      const statuses = picked.map(() => { const x = r(); return x < 0.9 ? 'success' : x < 0.96 ? 'unreachable' : 'failed'; });
      await db.query(
        `INSERT INTO update_jobs (batch_id, dealer_id, tenant_id, branch_id, serial, gateway_id, fields, status, attempts, max_attempts,
                                  next_attempt_at, expires_at, last_message, username, created_at, started_at, finished_at, updated_at)
         SELECT $1, $2, $3, t.b, t.s, t.g, '{"demo":true}'::jsonb, t.st, CASE WHEN t.st = 'success' THEN 1 ELSE 3 END, 3,
                $4, $4::timestamptz + interval '72 hours',
                CASE t.st WHEN 'success' THEN 'OK' WHEN 'unreachable' THEN 'MAX_RT: etiket karşılık vermedi' ELSE 'HATA: CRC uyuşmadı' END,
                'ERP: Demo ERP', $4, $4, $4::timestamptz + (t.i * interval '2 seconds'), $4::timestamptz + (t.i * interval '2 seconds')
           FROM unnest($5::text[], $6::bigint[], $7::text[], $8::text[]) WITH ORDINALITY AS t(s, b, g, st, i)`,
        [b, dealerId, cr.tenantId, at, picked.map((d) => d.id), picked.map((d) => d.branch), picked.map((d) => d.gw), statuses]);
    }
  }
  // Gecmis ERP calismalari
  const nb = cr.branches.length;
  for (let day = 6; day >= 1; day--) {
    const at = new Date(Date.now() - day * 86400000 + 9 * 3600000);
    const pc = Math.floor(r() * 6); const sc = Math.round(productCount * nb * (0.3 + r() * 0.3));
    await db.query(
      `INSERT INTO integration_runs (integration_id, tenant_id, trigger, status, stats, message, username, started_at, finished_at)
       VALUES ($1, $2, 'schedule', 'success', $3, $4, 'zamanlayıcı', $5, $5::timestamptz + interval '6 seconds')`,
      [cr.integrationId, cr.tenantId, JSON.stringify({ fetched: productCount * (nb + 1), created: 0, updated: pc, unchanged: productCount - pc, pricesChanged: pc, stockChanged: sc, devices: pc * 2, errors: 0 }),
        `0 yeni, ${pc} güncellenen ürün; ${pc} fiyat, ${sc} stok değişikliği`, at]);
  }
}

// Demo verisini tamamen siler (tum demo firmalari).
async function removeDemo(actor) {
  const s = await demoState();
  if (!s) throw new HttpError(404, 'HATA: Kurulu demo yok.');
  await require('./demogw').stop();
  const ids = s.tenants.map((t) => t.id);
  await db.tx(async (c) => {
    const devs = (await c.query('SELECT id FROM devices WHERE tenant_id = ANY($1::bigint[])', [ids])).rows.map((x) => x.id);
    await c.query('DELETE FROM update_jobs WHERE tenant_id = ANY($1::bigint[]) OR serial = ANY($2)', [ids, devs]);
    await c.query('DELETE FROM update_batches WHERE tenant_id = ANY($1::bigint[])', [ids]);
    for (const tbl of ['device_commands', 'device_events', 'device_sightings', 'device_assignments', 'rma_records']) {
      await c.query(`DELETE FROM ${tbl} WHERE device_id = ANY($1)`, [devs]);
    }
    await c.query('DELETE FROM devices WHERE tenant_id = ANY($1::bigint[])', [ids]);
    await c.query('DELETE FROM gateways WHERE tenant_id = ANY($1::bigint[]) OR id = ANY($2)', [ids, s.gateways || []]);
    await c.query('DELETE FROM integrations WHERE tenant_id = ANY($1::bigint[])', [ids]);
    await c.query('DELETE FROM stock_history WHERE tenant_id = ANY($1::bigint[])', [ids]);
    await c.query('DELETE FROM price_change_requests WHERE tenant_id = ANY($1::bigint[])', [ids]);
    await c.query('DELETE FROM price_history WHERE tenant_id = ANY($1::bigint[])', [ids]);
    await c.query('DELETE FROM products WHERE tenant_id = ANY($1::bigint[])', [ids]);
    await c.query('DELETE FROM categories WHERE tenant_id = ANY($1::bigint[])', [ids]);
    await c.query('DELETE FROM users WHERE tenant_id = ANY($1::bigint[])', [ids]);
    await c.query('DELETE FROM designs WHERE tenant_id = ANY($1::bigint[])', [ids]);
    await c.query('DELETE FROM branches WHERE tenant_id = ANY($1::bigint[])', [ids]);
    await c.query('DELETE FROM tenants WHERE id = ANY($1::bigint[])', [ids]);
  });
  await settings.set('demo', null);
  for (const t of s.tenants) await audit.log(actor, 'demo.removed', { entityType: 'tenant', entityId: t.id, message: t.name });
  return { ok: true };
}

module.exports = { fetchDemo, seedDemo, removeDemo, demoState, demoSecret, CATALOG, FIRMS, ean13, marketPrice };
