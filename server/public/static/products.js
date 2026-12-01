// Urunler sayfasi: liste (filtre, sutun secimi, kaydedilmis gorunum, toplu
// islem), urun penceresi (genel, fiyat + seviyeli fiyat + gecmis, mevzuat,
// stok/teknik/gida, cok dilli, ozel alanlar, etiketler), toplu fiyat, ice
// aktarma sihirbazi, ZIP gorsel, disa aktarma, fiyat onaylari, ayarlar
// (kategori, ozel alan, fiyat listesi, kur) ve ekran sablonlari.
(function () {
  'use strict';
  var e = App.escapeHtml, $ = function (id) { return document.getElementById(id); };
  var me = null, products = [], total = 0, offset = 0, PAGE = 200, dealers = [], designs = null, editing = null;
  var cats = [], fields = [], branches = [], regions = [], priceLists = [], facets = { departments: [], brands: [] };
  var selected = new Set();
  var COLORS = { bw: 'Siyah-Beyaz', bwr: 'Siyah-Beyaz-Kırmızı', bwy: 'Siyah-Beyaz-Sarı', bwry: '4 Renk', color: 'Renkli' };
  var LS_LABEL = { ok: 'Güncel', pending: 'Güncellenmeyi bekliyor', error: 'Son gönderim başarısız', unbound: 'Etikete bağlı değil' };
  var SRC = { panel: 'Panel', excel: 'Excel', api: 'API', erp: 'ERP', campaign: 'Kampanya', schedule: 'Zamanlanmış', bulk: 'Toplu', dynamic: 'Dinamik', approval: 'Onay', fx: 'Kur' };
  var SCOPE = { tenant: 'Firma', region: 'Bölge', branch: 'Şube', product: 'Firma' };

  function toast(msg, type) { App.toast(msg, type); }
  function fmt(n) { return n == null ? '' : Number(n).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function fmtIn(n) { return n == null ? '' : String(Number(n).toFixed(2)).replace('.', ','); }
  function trDate(s) { if (!s) return ''; var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); return m ? m[3] + '.' + m[2] + '.' + m[1] : s; }
  function multiDealer() { return me && !me.tenantId && dealers.length > 1; }
  function tenantParam() { var t = !me.tenantId && $('fTenant').value; return t ? 'tenantId=' + t : ''; }
  function dealerOptions(sel, emptyLabel) {
    sel.innerHTML = (emptyLabel ? '<option value="">' + e(emptyLabel) + '</option>' : '') +
      dealers.map(function (d) { return '<option value="' + d.id + '">' + e(d.name) + '</option>'; }).join('');
  }

  // ---------------- Sutunlar ve gorunumler ----------------
  var COLUMNS = [
    { key: 'product', label: 'Ürün', fixed: true },
    { key: 'price', label: 'Fiyat', on: true },
    { key: 'unitPrice', label: 'Birim fiyat', on: true },
    { key: 'category', label: 'Kategori', on: true },
    { key: 'department', label: 'Reyon', on: false },
    { key: 'brand', label: 'Marka', on: false },
    { key: 'stock', label: 'Stok', on: false },
    { key: 'expiry', label: 'SKT', on: false },
    { key: 'labels', label: 'Etiket', on: true },
    { key: 'updated', label: 'Güncellendi', on: false },
  ];
  var visible = {};
  COLUMNS.forEach(function (c) { visible[c.key] = c.fixed || c.on; });
  function renderColMenu() {
    $('colMenu').innerHTML = COLUMNS.filter(function (c) { return !c.fixed; }).map(function (c) {
      return '<label class="dropdown-item"><input type="checkbox" class="form-check-input me-2" data-col="' + c.key + '"' + (visible[c.key] ? ' checked' : '') + '>' + e(c.label) + '</label>';
    }).join('');
  }
  $('colMenu').addEventListener('change', function (ev) { var k = ev.target.dataset.col; if (k) { visible[k] = ev.target.checked; render(); } });
  function currentConfig() {
    return { q: $('fQ').value, categoryId: $('fCategory').value, department: $('fDepartment').value, branchId: $('fBranch').value, filter: $('fFilter').value, brand: $('fBrand').value, columns: visible };
  }
  function applyConfig(c) {
    $('fQ').value = c.q || ''; $('fCategory').value = c.categoryId || ''; $('fDepartment').value = c.department || ''; $('fBranch').value = c.branchId || '';
    $('fFilter').value = c.filter || ''; $('fBrand').value = c.brand || '';
    if (c.columns) Object.keys(c.columns).forEach(function (k) { visible[k] = c.columns[k]; });
    renderColMenu(); load(true);
  }
  var views = [];
  function loadViews() {
    return App.apiRequest('GET', '/api/views?page=products').then(function (v) {
      views = v;
      $('viewSel').innerHTML = '<option value="">Görünüm: varsayılan</option>' + v.map(function (x) { return '<option value="' + x.id + '">' + e(x.name) + '</option>'; }).join('') +
        (v.length ? '<option value="__del">— seçili görünümü sil —</option>' : '');
    });
  }
  var lastView = '';
  $('viewSel').addEventListener('change', function () {
    var v = this.value;
    if (v === '__del') {
      this.value = lastView;
      if (lastView) App.apiRequest('DELETE', '/api/views/' + lastView).then(function () { lastView = ''; loadViews(); toast('Görünüm silindi.'); });
      return;
    }
    lastView = v;
    var view = views.filter(function (x) { return String(x.id) === v; })[0];
    applyConfig(view ? view.config : {});
  });
  $('saveView').addEventListener('click', function () {
    App.prompt('Görünümü kaydet', 'Görünüm adı', '', { hint: 'Filtreler ve sütun seçimi kaydedilir.' }).then(function (name) {
      if (name) App.apiRequest('POST', '/api/views', { page: 'products', name: name, config: currentConfig() }).then(function () { toast('Görünüm kaydedildi.'); loadViews(); });
    });
  });

  // ---------------- Bekleyen etiketler / gonderim ----------------
  function loadPending() {
    return App.apiRequest('GET', '/api/label-sync/pending').then(function (r) {
      $('syncCard').classList.toggle('border-primary', r.pending > 0);
      $('syncTitle').textContent = r.pending > 0
        ? r.pending + ' etiket güncellenmeyi bekliyor (' + r.products + ' ürün)'
        : (r.bound ? 'Tüm etiketler güncel · ' + r.bound + ' etiket bir ürüne bağlı' : 'Henüz ürüne bağlı etiket yok');
      $('syncBtn').disabled = !r.pending;
    }).catch(function () {});
  }
  function showSyncResult(r) {
    var parts = [];
    if (r.queued) parts.push('<b>' + r.queued + ' etiket</b> sıraya alındı.' + (r.batchId ? ' <a href="/updates/' + r.batchId + '">İlerlemeyi izle</a>' : ''));
    if (r.unchanged) parts.push(r.unchanged + ' etikette görüntü zaten aynı (gönderilmedi).');
    if (!r.queued && !r.unchanged && !(r.skipped && r.skipped.length)) parts.push('Gönderilecek etiket yok.');
    var sk = r.skipped && r.skipped.length ? '<div class="text-warning mt-1"><i class="ti ti-alert-triangle me-1"></i>' + r.skipped.length + ' etiket atlandı: ' +
      r.skipped.slice(0, 8).map(function (s) { return '<span class="mono">' + e(s.serial) + '</span> (' + e(s.message) + ')'; }).join(', ') + '</div>' : '';
    $('syncResult').innerHTML = '<i class="ti ti-circle-check text-success me-1"></i>' + parts.join(' ') + sk;
    $('syncResult').hidden = false;
  }
  function runSync(sel, btn) {
    App.setBusy(btn, true);
    return App.apiRequest('POST', '/api/label-sync', sel).then(function (r) { showSyncResult(r); loadPending(); load(true); return r; })
      .catch(function (err) { toast(err.message, 'danger'); }).then(function (r) { App.setBusy(btn, false); return r; });
  }
  $('syncBtn').addEventListener('click', function () { runSync({ pending: true }, $('syncBtn')); });

  // ---------------- Liste ----------------
  function priceCell(p) {
    if (p.price == null) return '<span class="text-secondary">-</span>';
    var disc = p.oldPrice != null && p.oldPrice > p.price;
    return (disc ? '<div class="small text-secondary text-decoration-line-through">' + e(p.oldPriceText) + '</div>' : '') +
      '<div class="fw-bold' + (disc ? ' text-danger' : '') + '">' + e(p.priceText) + (p.currency && p.currency !== 'TRY' ? ' <span class="small">(' + e(p.currency) + ')</span>' : '') + '</div>' +
      (p.memberPrice != null ? '<div class="small text-azure">üye ' + fmt(p.memberPrice) + '</div>' : '');
  }
  function labelsCell(p) {
    return '<span title="' + e(LS_LABEL[p.labelStatus] || '') + '"><span class="ls-dot ls-' + p.labelStatus + '"></span>' +
      (p.deviceCount ? p.deviceCount + ' etiket' + (p.pendingCount ? ' · <span class="text-warning">' + p.pendingCount + ' bekliyor</span>' : '') + (p.failedCount ? ' · <span class="text-danger">' + p.failedCount + ' hata</span>' : '')
        : '<span class="text-secondary small">bağlı değil</span>') + '</span>';
  }
  function statusBadges(p) {
    var s = '';
    if (!p.active) s += ' <span class="badge bg-secondary-lt">pasif</span>';
    if (p.status === 'sale_closed') s += ' <span class="badge bg-orange-lt">satışa kapalı</span>';
    if (p.status === 'removed') s += ' <span class="badge bg-dark-lt">raftan kalktı</span>';
    if (p.expiryDate) {
      var days = Math.round((new Date(p.expiryDate) - new Date(new Date().toDateString())) / 86400000);
      if (days <= 7) s += ' <span class="badge ' + (days < 0 ? 'bg-red-lt' : 'bg-yellow-lt') + '">SKT ' + (days < 0 ? 'geçti' : days + ' gün') + '</span>';
    }
    if (p.stockQty != null && p.stockQty <= 0) s += ' <span class="badge bg-red-lt">stok yok</span>';
    return s;
  }
  var CELLS = {
    product: function (p) {
      return '<div class="d-flex align-items-center gap-2">' + (p.hasImage ? '<span class="avatar avatar-sm bg-white"><i class="ti ti-photo text-secondary"></i></span>' : '') +
        '<div class="min-w-0"><div class="fw-bold">' + e(p.name) + statusBadges(p) + '</div>' +
        '<div class="small text-secondary"><span class="mono">' + e(p.code) + '</span>' + (p.barcode ? ' · <span class="mono">' + e(p.barcode) + '</span>' : '') +
        (p.campaignText ? ' · <span class="text-warning"><i class="ti ti-speakerphone"></i> ' + e(p.campaignText) + '</span>' : '') +
        (multiDealer() ? ' · ' + e(p.tenantName) : '') + '</div></div></div>';
    },
    price: priceCell,
    unitPrice: function (p) { return '<span class="small">' + e(p.unitPriceText || '') + '</span>'; },
    category: function (p) { return p.categoryName || p.category ? '<span class="badge bg-secondary-lt">' + e(p.categoryName || p.category) + '</span>' : ''; },
    department: function (p) { return e(p.department || ''); },
    brand: function (p) { return e(p.brand || ''); },
    stock: function (p) { return p.stockQty == null ? '' : '<span class="' + (p.minStock != null && p.stockQty <= p.minStock ? 'text-danger fw-bold' : '') + '">' + Number(p.stockQty).toLocaleString('tr-TR') + '</span>'; },
    expiry: function (p) { return e(trDate(p.expiryDate)); },
    labels: labelsCell,
    updated: function (p) { return '<span class="small text-secondary">' + App.formatRelative(p.updatedAt) + '</span>'; },
  };
  function render() {
    var cols = COLUMNS.filter(function (c) { return visible[c.key]; });
    $('thead').innerHTML = '<tr><th class="w-1"><input class="form-check-input" type="checkbox" id="selAll"></th>' + cols.map(function (c) { return '<th' + (c.key === 'price' ? ' class="text-end"' : '') + '>' + e(c.label) + '</th>'; }).join('') + '</tr>';
    $('rows').innerHTML = products.length ? products.map(function (p) {
      return '<tr data-id="' + p.id + '" class="cursor-pointer"><td><input class="form-check-input" type="checkbox" data-sel="' + p.id + '"' + (selected.has(p.id) ? ' checked' : '') + '></td>' +
        cols.map(function (c) { return '<td' + (c.key === 'price' ? ' class="text-end"' : '') + '>' + CELLS[c.key](p) + '</td>'; }).join('') + '</tr>';
    }).join('') : App.emptyRow(cols.length + 1, $('fQ').value || $('fFilter').value ? 'Aramaya uyan ürün yok' : 'Henüz ürün yok. "Yeni Ürün" veya "İçe Aktar" ile ekleyin.', 'ti-shopping-cart');
    $('countInfo').textContent = total ? products.length + ' / ' + total + ' ürün' : '';
    $('moreBtn').hidden = products.length >= total;
    $('selAll').onchange = function () { products.forEach(function (p) { if ($('selAll').checked) selected.add(p.id); else selected.delete(p.id); }); render(); };
    updateBulk();
  }
  function updateBulk() {
    $('bulkBar').hidden = !selected.size;
    $('bulkCount').textContent = selected.size + ' ürün seçili';
  }
  function query() {
    var q = [];
    var add = function (k, v) { if (v) q.push(k + '=' + encodeURIComponent(v)); };
    add('q', $('fQ').value.trim()); add('categoryId', $('fCategory').value); add('department', $('fDepartment').value); add('branchId', $('fBranch').value);
    add('filter', $('fFilter').value); add('brand', $('fBrand').value);
    if ($('fFilter').value === 'expiring') q.push('expiringDays=7');
    if (tenantParam()) q.push(tenantParam());
    return q;
  }
  function load(reset) {
    if (reset) { offset = 0; products = []; }
    var q = query().concat(['limit=' + PAGE, 'offset=' + offset]);
    return App.apiRequest('GET', '/api/products?' + q.join('&')).then(function (r) {
      products = reset ? r.products : products.concat(r.products);
      total = r.total;
      facets = r;
      fillFacet('fDepartment', r.departments, 'Tüm reyonlar');
      fillFacet('fBrand', r.brands, 'Tüm markalar');
      $('deptList').innerHTML = r.departments.map(function (x) { return '<option value="' + e(x) + '">'; }).join('');
      $('brandList').innerHTML = r.brands.map(function (x) { return '<option value="' + e(x) + '">'; }).join('');
      render();
      // Barkod okuyucu: tek sonuc varsa dogrudan ac
      if (reset && $('fQ').dataset.enter === '1' && products.length === 1) openProduct(products[0].id);
      $('fQ').dataset.enter = '';
    }).catch(function (err) { $('rows').innerHTML = App.emptyRow(9, err.message, 'ti-alert-triangle'); });
  }
  function fillFacet(id, list, empty) {
    var cur = $(id).value;
    $(id).innerHTML = '<option value="">' + empty + '</option>' + list.map(function (x) { return '<option>' + e(x) + '</option>'; }).join('');
    $(id).value = cur;
  }
  $('moreBtn').addEventListener('click', function () { offset += PAGE; load(false); });
  $('rows').addEventListener('click', function (ev) {
    var cb = ev.target.closest('[data-sel]');
    if (cb) { var id = Number(cb.dataset.sel); if (cb.checked) selected.add(id); else selected.delete(id); updateBulk(); return; }
    var tr = ev.target.closest('tr[data-id]');
    if (tr) openProduct(tr.dataset.id);
  });
  var qTimer;
  $('fQ').addEventListener('input', function () { clearTimeout(qTimer); qTimer = setTimeout(function () { load(true); }, 300); });
  $('fQ').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); clearTimeout(qTimer); this.dataset.enter = '1'; load(true); } });
  ['fCategory', 'fDepartment', 'fBranch', 'fFilter', 'fBrand', 'fTenant'].forEach(function (id) { $(id).addEventListener('change', function () { selected.clear(); load(true); }); });
  $('bulkClear').addEventListener('click', function () { selected.clear(); render(); });

  // ---------------- Urun penceresi ----------------
  var SIMPLE = ['name', 'shortName', 'code', 'barcode', 'plu', 'department', 'brand', 'manufacturer', 'supplier', 'subtitle', 'unit', 'status', 'campaignText',
    'multiBuy', 'currency', 'origin', 'lotNo', 'hksTag', 'producerReg', 'halInfo', 'qrContent', 'icerik', 'allergens', 'nutrition', 'installment', 'warranty', 'specs',
    'externalId', 'sourceSystem', 'unitBase', 'productionDate', 'expiryDate'];
  var MONEY = ['price', 'oldPrice', 'memberPrice', 'campaignPrice', 'cost', 'fxPrice'];
  var NUMS = ['vatRate', 'unitQty', 'stockQty', 'minStock'];
  function catOptions(sel, selectedId, empty) {
    sel.innerHTML = '<option value="">' + (empty || '(kategori yok)') + '</option>' + cats.map(function (c) {
      return '<option value="' + c.id + '">' + e(new Array(c.depth).join('— ') + c.name) + '</option>';
    }).join('');
    sel.value = selectedId ? String(selectedId) : '';
  }
  function renderCustom(p) {
    $('ptCustomTab').hidden = !fields.length;
    $('pCustom').innerHTML = fields.map(function (f) {
      var v = p && p.customFields ? p.customFields[f.key] : '';
      var name = 'cf_' + f.key, input;
      if (f.type === 'bool') input = '<label class="form-check form-switch mt-2"><input class="form-check-input" type="checkbox" name="' + name + '"' + (v ? ' checked' : '') + '><span class="form-check-label">Evet</span></label>';
      else if (f.type === 'list') input = '<select class="form-select" name="' + name + '"><option value=""></option>' + (f.options || []).map(function (o) { return '<option' + (o === v ? ' selected' : '') + '>' + e(o) + '</option>'; }).join('') + '</select>';
      else if (f.type === 'image') input = '<input type="file" class="form-control" accept="image/*" data-cfimg="' + f.key + '"><input type="hidden" name="' + name + '" value="' + e(v || '') + '">' + (v ? '<img src="' + e(v) + '" class="prod-thumb mt-1">' : '');
      else input = '<input class="form-control" name="' + name + '" type="' + (f.type === 'date' ? 'date' : 'text') + '" value="' + e(v == null ? '' : v) + '"' + (f.type === 'number' ? ' inputmode="decimal"' : '') + '>';
      return '<div class="col-md-6"><label class="form-label">' + e(f.label) + ' <span class="text-secondary small mono">{{ozel_' + e(f.key) + '}}</span></label>' + input + '</div>';
    }).join('') || '<div class="col-12 text-secondary">Özel alan tanımlı değil. Ayarlar → Özel alanlar.</div>';
    $('pCustom').querySelectorAll('[data-cfimg]').forEach(function (inp) {
      inp.onchange = function () { resizeImage(inp.files[0], 300).then(function (d) { inp.nextElementSibling.value = d; }); };
    });
  }
  function resizeImage(file, max) {
    return new Promise(function (resolve, reject) {
      if (!file) return reject(new Error('Dosya yok'));
      var img = new Image();
      img.onload = function () {
        var s = Math.min(1, max / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = function () { reject(new Error('Görsel okunamadı: ' + file.name)); };
      img.src = URL.createObjectURL(file);
    });
  }
  $('pImgFile').addEventListener('change', function () {
    resizeImage(this.files[0], 400).then(function (d) { $('pForm').elements.image.value = d; $('pImg').src = d; $('pImg').hidden = false; }).catch(function (err) { toast(err.message, 'danger'); });
  });
  $('pImgDel').addEventListener('click', function () { $('pForm').elements.image.value = '__del'; $('pImg').hidden = true; $('pImgFile').value = ''; });
  function updateUnitPreview() {
    var f = $('pForm'), price = parseFloat(String(f.price.value).replace(/\./g, '').replace(',', '.')), q = parseFloat(String(f.unitQty.value).replace(',', '.'));
    $('unitPricePreview').textContent = price && q && f.unitBase.value ? 'Birim fiyat: ' + fmt(price / q) + ' TL/' + f.unitBase.value.toUpperCase() : '';
  }
  ['price', 'unitQty', 'unitBase'].forEach(function (k) { $('pForm').elements[k].addEventListener('input', updateUnitPreview); $('pForm').elements[k].addEventListener('change', updateUnitPreview); });

  function renderDevices(list) {
    var canAssign = me.can['device.assign'];
    $('pDeviceList').innerHTML = list.length ? list.map(function (d) {
      var st = d.pending ? '<span class="badge bg-yellow-lt">bekliyor</span>' : d.lastUpdateOk ? '<span class="badge bg-green-lt" title="' + e(App.formatDate(d.lastUpdateAt)) + '">güncel</span>' : '<span class="badge bg-secondary-lt">gönderilmedi</span>';
      return '<div class="list-group-item py-2"><div class="d-flex align-items-center gap-2"><a class="mono fw-bold" href="/devices/' + e(d.serial) + '">' + e(d.serial) + '</a>' +
        '<span class="small text-secondary text-truncate flex-fill">' + e([d.name, d.modelName, d.branchName, d.zoneName, d.gatewayName].filter(Boolean).join(' · ')) + '</span>' + st +
        (canAssign ? '<button type="button" class="btn btn-sm btn-ghost-danger btn-icon" data-unbind="' + e(d.serial) + '" title="Bağlantıyı kaldır"><i class="ti ti-unlink"></i></button>' : '') + '</div></div>';
    }).join('') : '<div class="list-group-item small text-secondary">Bu ürün henüz hiçbir etikette gösterilmiyor.</div>';
  }
  function sparkline(hist) {
    var pts = hist.filter(function (h) { return h.scope === 'tenant' && h.newPrice != null; }).slice().reverse();
    if (pts.length < 2) return '';
    var vals = pts.map(function (h) { return h.newPrice; }), mn = Math.min.apply(null, vals), mx = Math.max.apply(null, vals), rng = mx - mn || 1;
    var W = 600, H = 70, pad = 6;
    var d = pts.map(function (h, i) { return (i ? 'L' : 'M') + (pad + i * (W - 2 * pad) / (pts.length - 1)).toFixed(1) + ' ' + (H - pad - (h.newPrice - mn) * (H - 2 * pad) / rng).toFixed(1); }).join(' ');
    return '<svg class="spark" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none"><path d="' + d + '" fill="none" stroke="var(--tblr-primary)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>' +
      '<div class="d-flex justify-content-between small text-secondary"><span>' + App.formatDate(pts[0].changedAt) + '</span><span>en düşük ' + fmt(mn) + ' · en yüksek ' + fmt(mx) + '</span><span>' + App.formatDate(pts[pts.length - 1].changedAt) + '</span></div>';
  }
  function renderPriceExtras(p) {
    if (!p) { $('pPriceInfo').innerHTML = $('pLevels').innerHTML = $('pHistory').innerHTML = ''; return; }
    var canPrice = me.can['price.edit'];
    $('pPriceInfo').innerHTML = (p.lowest30 != null ? '<span class="badge bg-azure-lt me-2">Son 30 günün en düşük fiyatı: ' + fmt(p.lowest30) + '</span>' : '') +
      (p.pendingRequests && p.pendingRequests.length ? p.pendingRequests.map(function (r) {
        return '<div class="alert alert-warning py-2 my-2"><i class="ti ti-clock me-1"></i>Onay bekleyen fiyat: ' + fmt(r.old_price) + ' → <b>' + fmt(r.new_price) + '</b> (%' + r.change_pct + ', ' + e(r.requested_name || '') + ')</div>';
      }).join('') : '');
    $('pLevels').innerHTML = '<div class="hr-text hr-text-left my-2">Seviyeli fiyatlar (alt seviye üstü ezer)</div>' +
      '<div class="table-responsive"><table class="table table-sm"><thead><tr><th>Seviye</th><th>Liste</th><th class="text-end">Fiyat</th><th class="text-end">Eski</th><th>Kaynak</th><th></th></tr></thead><tbody>' +
      (p.priceLevels.length ? p.priceLevels.map(function (l) {
        return '<tr><td>' + e(SCOPE[l.scope]) + ': ' + e(l.scopeName || '') + '</td><td>' + e(l.listCode || 'perakende') + '</td><td class="text-end fw-bold">' + fmt(l.price) + '</td><td class="text-end">' + fmt(l.oldPrice) + '</td>' +
          '<td class="small">' + e(SRC[l.source] || l.source) + '</td><td class="text-end">' + (canPrice ? '<button type="button" class="btn btn-sm btn-ghost-danger btn-icon" data-dellevel="' + l.scope + ':' + l.scopeId + ':' + (l.listCode || '') + '" title="Kaldır"><i class="ti ti-x"></i></button>' : '') + '</td></tr>';
      }).join('') : '<tr><td colspan="6" class="text-secondary small">Bölge / şube / liste fiyatı yok; tüm şubelerde firma fiyatı geçerli.</td></tr>') +
      '</tbody></table></div>' + (canPrice ? '<button type="button" class="btn btn-sm" id="addLevel"><i class="ti ti-plus me-1"></i>Bölge / şube / liste fiyatı ekle</button>' : '') +
      '<div class="hr-text hr-text-left my-2">Şubelerde geçerli fiyat</div><div class="d-flex flex-wrap gap-2">' + p.effective.map(function (x) {
        return '<span class="badge bg-' + (x.source === 'product' ? 'secondary' : 'blue') + '-lt" title="Kaynak: ' + e(SCOPE[x.source]) + (x.listCode ? ' / ' + e(x.listCode) : '') + '">' + e(x.branchName) + ': <b>' + fmt(x.price) + '</b></span>';
      }).join('') + '</div>';
    $('pHistory').innerHTML = '<div class="hr-text hr-text-left my-2">Fiyat geçmişi</div><div id="histBody" class="small text-secondary">Yükleniyor...</div>';
    if (me.can['price.view']) App.apiRequest('GET', '/api/products/' + p.id + '/price-history').then(function (h) {
      $('histBody').innerHTML = sparkline(h) + '<div class="table-responsive" style="max-height:220px"><table class="table table-sm mb-0"><thead><tr><th>Tarih</th><th>Seviye</th><th class="text-end">Eski → Yeni</th><th>Kaynak</th><th>Kim</th><th>Not</th></tr></thead><tbody>' +
        h.map(function (x) {
          return '<tr><td>' + App.formatDate(x.changedAt) + '</td><td>' + e(SCOPE[x.scope] || x.scope) + (x.scopeName ? ': ' + e(x.scopeName) : '') + (x.listCode ? ' / ' + e(x.listCode) : '') + '</td>' +
            '<td class="text-end">' + (x.oldPrice != null ? fmt(x.oldPrice) + ' → ' : '') + '<b>' + fmt(x.newPrice) + '</b></td><td>' + e(SRC[x.source] || x.source) + '</td><td>' + e(x.username || '') + '</td><td>' + e(x.note || '') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    });
    var add = $('addLevel');
    if (add) add.onclick = function () { addLevel(p); };
  }
  $('pLevels').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-dellevel]');
    if (!b) return;
    var parts = b.dataset.dellevel.split(':');
    App.apiRequest('POST', '/api/products/' + editing.id + '/prices', { scope: parts[0], scopeId: parts[1], listCode: parts[2] || null, price: null, oldPrice: null })
      .then(function () { toast('Seviye fiyatı kaldırıldı.'); openProduct(editing.id, '#ptPrice'); }).catch(function (err) { toast(err.message, 'danger'); });
  });
  function addLevel(p) {
    var myBranches = branches.filter(function (b) { return String(b.tenant_id) === String(p.tenantId); });
    var myRegions = regions.filter(function (r) { return String(r.tenant_id) === String(p.tenantId); });
    var html = '<div class="row g-2"><div class="col-6"><label class="form-label">Seviye</label><select class="form-select" data-k="scope">' +
      (me.branchId || (me.branchRoles && me.branchRoles.length) ? '' : '<option value="tenant">Firma (fiyat listesi)</option><option value="region">Bölge</option>') + '<option value="branch">Şube</option></select></div>' +
      '<div class="col-6"><label class="form-label">Bölge / şube</label><select class="form-select" data-k="scopeId"></select></div>' +
      '<div class="col-6"><label class="form-label">Fiyat listesi</label><select class="form-select" data-k="listCode"><option value="">Perakende (varsayılan)</option>' + priceLists.map(function (l) { return '<option value="' + e(l.code) + '">' + e(l.name) + '</option>'; }).join('') + '</select></div>' +
      '<div class="col-3"><label class="form-label">Fiyat</label><input class="form-control" data-k="price" required></div><div class="col-3"><label class="form-label">Eski</label><input class="form-control" data-k="oldPrice"></div>' +
      '<div class="col-12"><label class="form-label">Not</label><input class="form-control" data-k="note"></div></div>';
    var pr = App.dialog({ title: 'Seviye fiyatı', html: html, okText: 'Kaydet', onOk: function (body) {
      var v = {}; body.querySelectorAll('[data-k]').forEach(function (x) { v[x.dataset.k] = x.value; });
      if (v.scope === 'tenant') v.scopeId = p.tenantId;
      return App.apiRequest('POST', '/api/products/' + p.id + '/prices', { scope: v.scope, scopeId: v.scopeId, listCode: v.listCode || null, price: v.price, oldPrice: v.oldPrice || null, note: v.note })
        .then(function (r) { toast(r.status === 'pending' ? 'Değişim büyük; onaya gönderildi.' : 'Fiyat kaydedildi.', r.status === 'pending' ? 'warning' : 'success'); return true; })
        .catch(function (err) { toast(err.message, 'danger'); return false; });
    } });
    setTimeout(function () {
      var root = Array.prototype.filter.call(document.querySelectorAll('.modal .modal-body'), function (x) { return x.querySelector('[data-k=scope]'); })[0];
      if (!root) return;
      var scopeSel = root.querySelector('[data-k=scope]'), idSel = root.querySelector('[data-k=scopeId]');
      var sync = function () {
        var list = scopeSel.value === 'region' ? myRegions : scopeSel.value === 'branch' ? myBranches : [];
        App.fillSelect(idSel, list, null); idSel.disabled = scopeSel.value === 'tenant';
      };
      scopeSel.onchange = sync; sync();
    }, 0);
    pr.then(function (ok) { if (ok) openProduct(p.id, '#ptPrice'); });
  }

  function showTab(href) { var a = document.querySelector('#pTabs a[href="' + (href || '#ptGeneral') + '"]'); if (a) tabler.Tab.getOrCreateInstance(a).show(); }
  function openProduct(id, tab) {
    $('pMsg').hidden = true;
    $('pForm').reset();
    $('pBindSerial').value = '';
    $('pImg').hidden = true; $('pImgFile').value = '';
    $('pDealerWrap').hidden = !(multiDealer() && !id);
    var done = function (p) {
      editing = p;
      var f = $('pForm');
      $('pTitle').textContent = p ? p.name : 'Yeni Ürün';
      catOptions(f.categoryId, p && p.categoryId);
      if (p) {
        SIMPLE.forEach(function (k) { if (f.elements[k]) f.elements[k].value = p[k] == null ? '' : p[k]; });
        MONEY.forEach(function (k) { f.elements[k].value = fmtIn(p[k]); });
        NUMS.forEach(function (k) { f.elements[k].value = p[k] == null ? '' : String(p[k]).replace('.', ','); });
        f.active.checked = !!p.active; f.vatIncluded.checked = p.vatIncluded !== false;
        f.barcodes.value = (p.barcodes || []).map(function (b) { return b.code; }).filter(function (c) { return c !== p.barcode; }).join(', ');
        ['en', 'ar', 'ru', 'de'].forEach(function (l) { f.elements['name_' + l].value = (p.names || {})[l] || ''; });
        if (p.image) { $('pImg').src = p.image; $('pImg').hidden = false; }
        renderDevices(p.devices || []);
      } else {
        f.currency.value = 'TRY';
        renderDevices([]);
      }
      f.image.value = '';
      renderCustom(p);
      renderPriceExtras(p);
      updateUnitPreview();
      var canInfo = p ? me.can['product.edit'] : me.can['product.create'];
      var canPrice = me.can['price.edit'];
      Array.prototype.forEach.call(f.elements, function (el) {
        if (!el.name || el.type === 'hidden') return;
        var isPrice = MONEY.indexOf(el.name) !== -1 || el.name === 'priceNote';
        el.disabled = isPrice ? !canPrice : !canInfo;
      });
      $('pBindWrap').hidden = !p || !me.can['device.assign'];
      $('pDelete').hidden = !p || !me.can['product.delete'];
      $('pSave').hidden = !(canInfo || canPrice);
      $('pSaveSend').hidden = $('pSave').hidden || !me.can['label.send'];
      App.showModal('productModal');
      showTab(tab);
    };
    if (!id) return done(null);
    App.apiRequest('GET', '/api/products/' + id).then(done).catch(function (err) { toast(err.message, 'danger'); });
  }
  function collect() {
    var f = $('pForm'), b = {};
    SIMPLE.forEach(function (k) { if (f.elements[k] && !f.elements[k].disabled) b[k] = f.elements[k].value; });
    MONEY.forEach(function (k) { if (!f.elements[k].disabled) b[k] = f.elements[k].value; });
    NUMS.forEach(function (k) { if (!f.elements[k].disabled) b[k] = f.elements[k].value; });
    if (!f.categoryId.disabled) b.categoryId = f.categoryId.value || null;
    if (!f.active.disabled) { b.active = f.active.checked; b.vatIncluded = f.vatIncluded.checked; }
    if (!f.barcodes.disabled) b.barcodes = f.barcodes.value.split(/[,;\s]+/).filter(Boolean);
    if (!f.name_en.disabled) { b.names = {}; ['en', 'ar', 'ru', 'de'].forEach(function (l) { b.names[l] = f.elements['name_' + l].value; }); }
    if (f.image.value === '__del') b.image = null; else if (f.image.value) b.image = f.image.value;
    if (!f.priceNote.disabled) b.priceNote = f.priceNote.value;
    if (fields.length && !f.name.disabled) {
      b.customFields = {};
      fields.forEach(function (d) {
        var el = f.elements['cf_' + d.key];
        if (!el) return;
        b.customFields[d.key] = d.type === 'bool' ? el.checked : el.value;
      });
    }
    if (!editing && multiDealer()) b.tenantId = $('pDealer').value;
    return b;
  }
  function save(sendAfter, confirmLarge) {
    $('pMsg').hidden = true;
    var b = collect();
    if (confirmLarge) b.confirmLargeChange = true;
    var url = editing ? '/api/products/' + editing.id : '/api/products';
    var btn = sendAfter ? $('pSaveSend') : $('pSave');
    App.setBusy(btn, true);
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(function (r) {
      return (r.headers.get('content-type') || '').indexOf('json') !== -1 ? r.json().then(function (d) { return { s: r.status, d: d }; }) : r.text().then(function (t) { return { s: r.status, t: t }; });
    }).then(function (x) {
      App.setBusy(btn, false);
      if (x.s >= 400) throw new Error(String(x.t || 'Hata').replace(/^HATA:\s*/, ''));
      var r = x.d;
      if (x.s === 202) {
        if (me.can['price.approve'] && !confirmLarge) {
          return App.confirm((r.message || 'Fiyat değişimi büyük.') + '\nOnay yetkiniz var; değişikliği şimdi uygulamak ister misiniz? (Hayır derseniz talep onay listesinde bekler.)', { okText: 'Şimdi uygula' })
            .then(function (ok) { if (ok) return save(sendAfter, true); App.hideModal('productModal'); loadApprovals(); load(true); });
        }
        toast(r.message || 'Fiyat onaya gönderildi.', 'warning');
      } else {
        if (r.warnings && r.warnings.length) toast('Kaydedildi. Uyarı: ' + r.warnings.join(' '), 'warning');
        else toast(editing ? 'Ürün kaydedildi.' : 'Ürün eklendi.');
      }
      App.hideModal('productModal');
      var id = editing ? editing.id : r.id;
      loadPending(); load(true); loadApprovals();
      if (sendAfter && id) runSync({ productIds: [Number(id)] }, $('syncBtn'));
    }).catch(function (err) { App.setBusy(btn, false); $('pMsg').textContent = err.message; $('pMsg').hidden = false; });
  }
  $('pForm').addEventListener('submit', function (ev) { ev.preventDefault(); save(false); });
  $('pSaveSend').addEventListener('click', function () { if ($('pForm').reportValidity()) save(true); });
  $('pDelete').addEventListener('click', function () {
    var p = editing;
    App.confirm('"' + p.name + '" silinsin mi? Bağlı ' + (p.devices || []).length + ' etiketin ürün bağlantısı kaldırılır.', { danger: true, okText: 'Sil' }).then(function (ok) {
      if (ok) App.apiRequest('DELETE', '/api/products/' + p.id).then(function () { App.hideModal('productModal'); toast('Ürün silindi.'); load(true); loadPending(); }).catch(function (err) { toast(err.message, 'danger'); });
    });
  });
  function bind(serial) {
    return App.apiRequest('POST', '/api/devices/' + encodeURIComponent(serial) + '/product', { productId: editing.id }).then(function (r) {
      toast(serial + ' etiketi bağlandı.'); $('pBindSerial').value = '';
      return App.apiRequest('GET', '/api/products/' + r.productId).then(function (p) { editing = p; renderDevices(p.devices || []); loadPending(); load(true); });
    }).catch(function (err) { toast(err.message, 'danger'); });
  }
  $('pBindBtn').addEventListener('click', function () { var s = $('pBindSerial').value.replace(/\s/g, ''); if (/^\d{8}$/.test(s)) bind(s); else toast('Seri numarası 8 haneli olmalı.', 'warning'); });
  $('pBindSerial').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); $('pBindBtn').click(); } });
  $('pDeviceList').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-unbind]');
    if (!b) return;
    App.apiRequest('POST', '/api/devices/' + b.dataset.unbind + '/product', { productId: null }).then(function () {
      return App.apiRequest('GET', '/api/products/' + editing.id).then(function (p) { editing = p; renderDevices(p.devices || []); load(true); });
    }).catch(function (err) { toast(err.message, 'danger'); });
  });
  $('newBtn').addEventListener('click', function () { openProduct(null); });

  // ---------------- Toplu islemler ----------------
  function bulkPrice(ids) {
    var myBranches = branches, myRegions = regions;
    var html = '<div class="row g-2">' +
      '<div class="col-md-4"><label class="form-label">Değişim</label><select class="form-select" data-k="mode"><option value="percent">Yüzde (%)</option><option value="amount">Tutar (± TL)</option><option value="set">Sabit fiyat</option></select></div>' +
      '<div class="col-md-4"><label class="form-label">Değer</label><input class="form-control" data-k="value" placeholder="10 veya -15" required></div>' +
      '<div class="col-md-4"><label class="form-label">Yuvarlama</label><select class="form-select" data-k="rounding"><option value="">Yok (kuruş)</option><option value="90">x,90</option><option value="95">x,95</option><option value="99">x,99</option><option value="0">Tam lira</option></select></div>' +
      '<div class="col-md-4"><label class="form-label">Seviye</label><select class="form-select" data-k="scope">' + (me.branchId || (me.branchRoles && me.branchRoles.length) ? '' : '<option value="tenant">Firma geneli</option><option value="region">Bölge</option>') + '<option value="branch">Şube</option></select></div>' +
      '<div class="col-md-4"><label class="form-label">Bölge / şube</label><select class="form-select" data-k="scopeId"></select></div>' +
      '<div class="col-md-4 d-flex align-items-end"><label class="form-check"><input class="form-check-input" type="checkbox" data-k="keepOldPrice"><span class="form-check-label">İndirimde eski fiyatı üstü çizili göster</span></label></div>' +
      '<div class="col-12"><label class="form-label">Not / sebep</label><input class="form-control" data-k="note"></div>' +
      '<div class="col-12"><button type="button" class="btn btn-sm" data-prev><i class="ti ti-eye me-1"></i>Önizle</button><div class="mt-2 small" data-out></div></div></div>';
    var read = function (body) {
      var v = {}; body.querySelectorAll('[data-k]').forEach(function (x) { v[x.dataset.k] = x.type === 'checkbox' ? x.checked : x.value; });
      v.productIds = ids;
      if (tenantParam()) v.tenantId = $('fTenant').value;
      return v;
    };
    var p = App.dialog({ title: ids.length + ' ürün için toplu fiyat', size: 'modal-lg', html: html, okText: 'Uygula', onOk: function (body) {
      return App.apiRequest('POST', '/api/prices/bulk-change', read(body)).then(function (r) {
        toast(r.applied + ' fiyat güncellendi' + (r.pending ? ', ' + r.pending + ' onaya gönderildi' : '') + '.' + (r.warnings.length ? '\n' + r.warnings.slice(0, 3).join('\n') : ''), r.pending ? 'warning' : 'success');
        return true;
      }).catch(function (err) { toast(err.message, 'danger'); return false; });
    } });
    setTimeout(function () {
      var root = Array.prototype.filter.call(document.querySelectorAll('.modal .modal-body'), function (x) { return x.querySelector('[data-prev]'); })[0];
      var scopeSel = root.querySelector('[data-k=scope]'), idSel = root.querySelector('[data-k=scopeId]');
      var sync = function () { App.fillSelect(idSel, scopeSel.value === 'region' ? myRegions : scopeSel.value === 'branch' ? myBranches : [], null); idSel.disabled = scopeSel.value === 'tenant'; };
      scopeSel.onchange = sync; sync();
      root.querySelector('[data-prev]').onclick = function () {
        var v = read(root); v.dryRun = true;
        App.apiRequest('POST', '/api/prices/bulk-change', v).then(function (r) {
          root.querySelector('[data-out]').innerHTML = '<b>' + r.count + '</b> ürün etkilenecek' + (r.invalid ? ', <span class="text-danger">' + r.invalid + ' üründe sonuç sıfır/negatif</span>' : '') +
            '<div class="table-responsive mt-1" style="max-height:200px"><table class="table table-sm mb-0">' + r.sample.map(function (s) {
              return '<tr><td>' + e(s.name) + '</td><td class="text-end">' + fmt(s.from) + ' → <b>' + fmt(s.to) + '</b>' + (s.oldPrice ? ' <s class="text-secondary">' + fmt(s.oldPrice) + '</s>' : '') + '</td></tr>';
            }).join('') + '</table></div>';
        }).catch(function (err) { root.querySelector('[data-out]').innerHTML = '<span class="text-danger">' + e(err.message) + '</span>'; });
      };
    }, 0);
    return p;
  }
  function pickDialog(title, label, options) {
    return App.dialog({ title: title, okText: 'Uygula', html: '<label class="form-label">' + e(label) + '</label><select class="form-select" data-pick>' + options + '</select>',
      onOk: function (body) { return body.querySelector('[data-pick]').value || '__none'; } });
  }
  function exportRows(list) {
    var rows = list.map(function (p) {
      return { 'Stok Kodu': p.code, 'Barkod': p.barcode || '', 'Ürün Adı': p.name, 'Kısa Ad': p.shortName || '', 'Marka': p.brand || '', 'Kategori': p.categoryName || p.category || '',
        'Reyon': p.department || '', 'Birim': p.unit || '', 'Fiyat': p.price, 'Eski Fiyat': p.oldPrice, 'Üye Fiyatı': p.memberPrice, 'KDV': p.vatRate,
        'Birim Fiyat': p.unitPriceText || '', 'Menşei': p.origin || '', 'SKT': trDate(p.expiryDate), 'HKS Künye': p.hksTag || '', 'Stok': p.stockQty, 'Kampanya': p.campaignText || '', 'Durum': p.status };
    });
    var ws = XLSX.utils.json_to_sheet(rows);
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Ürünler');
    XLSX.writeFile(wb, 'urunler-' + new Date().toISOString().slice(0, 10) + '.xlsx');
  }
  document.querySelectorAll('[data-bulk]').forEach(function (b) {
    b.addEventListener('click', function (ev) {
      ev.preventDefault();
      var ids = Array.from(selected), act = b.dataset.bulk;
      var done = function (r) { if (r !== false) { toast('İşlem tamamlandı.' + (r && r.queued != null ? ' ' + r.queued + ' etiket sıraya alındı.' : '')); selected.clear(); load(true); loadPending(); } };
      var run = function (value) { return App.apiRequest('POST', '/api/products-bulk', { ids: ids, action: act, value: value }).then(done).catch(function (err) { toast(err.message, 'danger'); }); };
      if (act === 'price') return bulkPrice(ids).then(function (ok) { if (ok) { selected.clear(); load(true); loadPending(); loadApprovals(); } });
      if (act === 'export') return exportRows(products.filter(function (p) { return selected.has(p.id); }));
      if (act === 'set_category') return pickDialog('Kategoriye taşı', 'Kategori', '<option value="">(kategori yok)</option>' + cats.map(function (c) { return '<option value="' + c.id + '">' + e(c.path) + '</option>'; }).join(''))
        .then(function (v) { if (v) run(v === '__none' ? null : v); });
      if (act === 'set_department') return App.prompt('Reyon ata', 'Reyon adı', '', { hint: 'Manav, Şarküteri, Kasap...' }).then(function (v) { if (v != null && v !== false) run(v); });
      if (act === 'set_template') {
        var ds = designs ? Promise.resolve(designs) : App.apiRequest('GET', '/api/designs').then(function (d) { designs = d; return d; });
        return ds.then(function (list) {
          return pickDialog('Etiket şablonu değiştir', 'Bu ürünlerin etiketleri için şablon', '<option value="">Ekran varsayılanı</option>' + list.map(function (d) { return '<option value="' + d.id + '">' + e(d.name + ' · ' + d.modelName) + '</option>'; }).join(''));
        }).then(function (v) { if (v) run(v === '__none' ? null : v); });
      }
      var msg = { delete: ids.length + ' ürün silinsin mi? Etiket bağlantıları kaldırılır.', unbind: ids.length + ' ürünün tüm etiket eşleşmeleri kaldırılsın mı?' }[act];
      if (msg) return App.confirm(msg, { danger: true }).then(function (ok) { if (ok) run(); });
      run();
    });
  });

  // ---------------- Ice aktarma sihirbazi ----------------
  var TARGETS = [
    ['', '(kullanma)'], ['code', 'Stok kodu'], ['barcode', 'Barkod'], ['externalId', 'ERP kimliği'], ['name', 'Ürün adı'], ['shortName', 'Kısa ad'],
    ['subtitle', 'Alt başlık'], ['brand', 'Marka'], ['manufacturer', 'Üretici'], ['supplier', 'Tedarikçi'], ['category', 'Kategori (metin)'], ['department', 'Reyon'],
    ['unit', 'Birim'], ['plu', 'PLU'], ['price', 'Fiyat'], ['oldPrice', 'Eski fiyat'], ['memberPrice', 'Üye fiyatı'], ['campaignPrice', 'Kampanya fiyatı'],
    ['multiBuy', 'Çoklu alım'], ['vatRate', 'KDV oranı'], ['cost', 'Maliyet'], ['unitQty', 'Ambalaj miktarı'], ['unitBase', 'Birim fiyat tabanı'], ['birimFiyat', 'Birim fiyat (metin)'],
    ['origin', 'Menşei'], ['productionDate', 'Üretim tarihi'], ['expiryDate', 'SKT'], ['lotNo', 'Parti no'], ['hksTag', 'HKS künye'], ['producerReg', 'Üretici sicil'],
    ['stockQty', 'Stok'], ['minStock', 'Minimum stok'], ['campaignText', 'Kampanya metni'], ['icerik', 'İçindekiler'], ['allergens', 'Alerjen'], ['qrContent', 'QR içeriği'],
    ['active', 'Aktif mi (1/0, E/H)'], ['branchCode', 'Şube kodu (şube fiyatı)'], ['name_en', 'Ad (EN)'], ['name_ar', 'Ad (AR)'], ['name_ru', 'Ad (RU)'],
  ];
  var ALIASES = {
    'stok kodu': 'code', 'stokkodu': 'code', 'stok': 'code', 'kod': 'code', 'itemcode': 'code', 'sku': 'code', 'barkod': 'barcode', 'ean': 'barcode', 'barcode': 'barcode',
    'erp kimliği': 'externalId', 'erp id': 'externalId', 'ürün adı': 'name', 'urun adi': 'name', 'stokadi': 'name', 'stok adı': 'name', 'itemname': 'name', 'ad': 'name', 'ürün': 'name',
    'kısa ad': 'shortName', 'alt başlık': 'subtitle', 'marka': 'brand', 'üretici': 'manufacturer', 'tedarikçi': 'supplier', 'kategori': 'category', 'reyon': 'department',
    'birim': 'unit', 'plu': 'plu', 'fiyat': 'price', 'satisfiyati1': 'price', 'satış fiyatı': 'price', 'salesprice': 'price', 'eski fiyat': 'oldPrice', 'üye fiyatı': 'memberPrice',
    'kampanya fiyatı': 'campaignPrice', 'kdv': 'vatRate', 'kdv oranı': 'vatRate', 'maliyet': 'cost', 'ambalaj miktarı': 'unitQty', 'birim fiyat tabanı': 'unitBase',
    'birim fiyat': 'birimFiyat', 'menşei': 'origin', 'mensei': 'origin', 'origin': 'origin', 'üretim tarihi': 'productionDate', 'skt': 'expiryDate', 'son kullanma tarihi': 'expiryDate',
    'expirydate': 'expiryDate', 'parti no': 'lotNo', 'hks künye': 'hksTag', 'hks künye no': 'hksTag', 'stok miktarı': 'stockQty', 'stok adet': 'stockQty', 'kampanya': 'campaignText',
    'kampanya metni': 'campaignText', 'içindekiler': 'icerik', 'alerjen': 'allergens', 'aktifmi': 'active', 'aktif': 'active', 'isactive': 'active', 'şube kodu': 'branchCode',
    'subekodu': 'branchCode', 'branchcode': 'branchCode',
    // ERP disa aktarim sutun adlari (Logo Tiger/Go, Mikro, Netsis)
    'malzeme kodu': 'code', 'malzeme kodu (kod)': 'code', 'kodu': 'code', 'sto_kod': 'code', 'stok_kodu': 'code',
    'malzeme açıklaması': 'name', 'malzeme adı': 'name', 'açıklaması': 'name', 'açıklama': 'name', 'sto_isim': 'name', 'stok_adi': 'name', 'stok adi': 'name',
    'barkodu': 'barcode', 'bar_kodu': 'barcode', 'sto_barkod': 'barcode', 'birimi': 'unit', 'ana birim': 'unit', 'sto_birim1_ad': 'unit', 'olcu_br1': 'unit',
    'satış fiyatı 1': 'price', 'satis fiyati 1': 'price', 'satış fiyatı (1)': 'price', 'satis_fiat1': 'price', 'sfiyat1': 'price', 'fiyat 1': 'price',
    'kdv oranı (%)': 'vatRate', 'kdv_orani': 'vatRate', 'fiili stok': 'stockQty', 'gerçek stok': 'stockQty', 'stok_miktari': 'stockQty',
    'logicalref': 'externalId', 'grup kodu': 'category', 'grup_kodu': 'category',
  };
  var raw = [], headers = [], mapping = {};
  function setStep(n) {
    [1, 2, 3].forEach(function (i) { $('iStep' + i).hidden = i !== n; $('st' + i).classList.toggle('active', i === n); });
    $('iBack').hidden = n !== 2;
    $('iGo').innerHTML = n === 1 ? '<i class="ti ti-arrow-right me-1"></i>Devam' : n === 2 ? '<i class="ti ti-upload me-1"></i>Aktar' : '<i class="ti ti-check me-1"></i>Bitti';
    $('iGo').disabled = n === 1 && !raw.length;
    $('iGo').dataset.step = n;
  }
  function mapped() {
    var vatEx = $('iVatEx').checked;
    return raw.map(function (r) {
      var o = {};
      headers.forEach(function (h) {
        var k = mapping[h];
        if (!k) return;
        var v = r[h];
        if (v === undefined || v === null) return;
        o[k] = String(v).trim();
      });
      if (vatEx && o.price && o.vatRate) {
        var pr = parseFloat(o.price.replace(/\./g, '').replace(',', '.')), vr = parseFloat(o.vatRate.replace(',', '.'));
        if (pr && !isNaN(vr)) o.price = (Math.round(pr * (1 + vr / 100) * 100) / 100).toFixed(2).replace('.', ',');
      }
      return o;
    }).filter(function (o) { return Object.keys(o).length; });
  }
  function renderPreview() {
    var keys = TARGETS.filter(function (t) { return t[0] && headers.some(function (h) { return mapping[h] === t[0]; }); });
    var rows = mapped().slice(0, 10);
    $('iPrev').innerHTML = '<thead><tr>' + keys.map(function (k) { return '<th>' + e(k[1]) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r) { return '<tr>' + keys.map(function (k) { return '<td>' + e(r[k[0]] || '') + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody>';
    var miss = !keys.some(function (k) { return ['code', 'barcode', 'externalId'].indexOf(k[0]) !== -1; });
    $('iInfo').innerHTML = raw.length + ' satır okundu.' + (miss ? ' <span class="text-danger">Stok kodu, barkod veya ERP kimliği sütunu eşlenmeli.</span>' : '');
    $('iGo').disabled = miss;
  }
  $('iFile').addEventListener('change', function () {
    var file = this.files[0];
    raw = []; headers = []; mapping = {};
    if (!file) return setStep(1);
    file.arrayBuffer().then(function (buf) {
      var wb = XLSX.read(buf, { type: 'array' });
      raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: false });
      headers = raw.length ? Object.keys(raw[0]) : [];
      headers.forEach(function (h) { mapping[h] = ALIASES[String(h).trim().toLocaleLowerCase('tr')] || ''; });
      $('iMap').innerHTML = headers.map(function (h) {
        return '<tr><td>' + e(h) + '<div class="small text-secondary text-truncate" style="max-width:12rem">' + e(raw[0][h]) + '</div></td><td><select class="form-select form-select-sm" data-h="' + e(h) + '">' +
          TARGETS.map(function (t) { return '<option value="' + t[0] + '"' + (mapping[h] === t[0] ? ' selected' : '') + '>' + e(t[1]) + '</option>'; }).join('') + '</select></td></tr>';
      }).join('');
      $('iGo').disabled = !raw.length;
    }).catch(function (err) { toast(err.message, 'danger'); });
  });
  $('iMap').addEventListener('change', function (ev) { var s = ev.target.closest('[data-h]'); if (s) { mapping[s.dataset.h] = s.value; renderPreview(); } });
  $('iVatEx').addEventListener('change', renderPreview);
  $('iBack').addEventListener('click', function () { setStep(1); });
  var lastErrors = [];
  $('iGo').addEventListener('click', function () {
    var step = $('iGo').dataset.step;
    if (step === '1') { setStep(2); renderPreview(); return; }
    if (step === '3') { App.hideModal('importModal'); return; }
    var body = { rows: mapped(), mode: $('iMode').value };
    if (multiDealer()) body.tenantId = $('iDealer').value;
    App.setBusy($('iGo'), true);
    App.apiRequest('POST', '/api/products/import', body).then(function (r) {
      lastErrors = r.errors;
      setStep(3);
      $('iStep3').innerHTML = '<div class="alert alert-success"><b>' + r.created + '</b> yeni ürün, <b>' + r.updated + '</b> güncellendi (' + r.pricesChanged + ' fiyat), ' + r.unchanged + ' aynı.' +
        (r.pendingApproval ? '<div class="text-warning">' + r.pendingApproval + ' büyük fiyat değişimi onaya gönderildi.</div>' : '') +
        (r.affectedDevices ? '<div class="mt-2">' + r.affectedDevices + ' etiketin görüntüsü değişecek. <button class="btn btn-sm btn-primary ms-2" id="iSync"><i class="ti ti-send me-1"></i>Etiketlere Gönder</button></div>' : '') + '</div>' +
        (r.warnings.length ? '<div class="alert alert-warning">' + r.warnings.map(e).join('<br>') + '</div>' : '') +
        (r.errors.length ? '<div class="d-flex align-items-center mb-2"><b class="text-danger">' + r.errors.length + ' hatalı satır</b><button class="btn btn-sm ms-auto" id="iErrX"><i class="ti ti-download me-1"></i>Hatalı satırları Excel indir</button></div>' +
          '<div class="table-responsive" style="max-height:260px"><table class="table table-sm"><thead><tr><th>Satır</th><th>Hata</th><th>Veri</th></tr></thead><tbody>' +
          r.errors.slice(0, 200).map(function (x) { return '<tr><td>' + x.row + '</td><td class="text-danger">' + e(x.message) + '</td><td class="small mono">' + e(JSON.stringify(x.data).slice(0, 160)) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '');
      var s = $('iSync'); if (s) s.onclick = function () { runSync({ pending: true }, s).then(function () { App.hideModal('importModal'); }); };
      var x = $('iErrX'); if (x) x.onclick = function () {
        var ws = XLSX.utils.json_to_sheet(lastErrors.map(function (er) { return Object.assign({ 'Satır': er.row, 'Hata': er.message }, er.data); }));
        var wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Hatalar'); XLSX.writeFile(wb, 'aktarim-hatalari.xlsx');
      };
      load(true); loadPending(); loadApprovals();
    }).catch(function (err) { toast(err.message, 'danger'); }).then(function () { App.setBusy($('iGo'), false); });
  });
  $('importBtn').addEventListener('click', function (ev) {
    ev.preventDefault();
    $('iFile').value = ''; raw = []; headers = []; $('iMap').innerHTML = ''; $('iPrev').innerHTML = ''; $('iStep3').innerHTML = '';
    setStep(1);
    App.showModal('importModal');
  });
  $('tmplXlsx').addEventListener('click', function (ev) {
    ev.preventDefault();
    var H = ['Stok Kodu', 'Barkod', 'Ürün Adı', 'Kısa Ad', 'Marka', 'Kategori', 'Reyon', 'Birim', 'Fiyat', 'Eski Fiyat', 'Üye Fiyatı', 'KDV', 'Ambalaj Miktarı', 'Birim Fiyat Tabanı',
      'Menşei', 'SKT', 'HKS Künye', 'Stok Miktarı', 'Kampanya Metni', 'Şube Kodu'];
    var ws = XLSX.utils.aoa_to_sheet([H,
      ['CAY-001', '8690000000012', 'Çaykur Rize Turist Çay 1 kg', 'Rize Çay 1kg', 'Çaykur', 'Sıcak İçecek', 'Kahvaltılık', 'adet', '189,90', '219,90', '179,90', '1', '1', 'kg', 'Rize', '', '', '24', '', ''],
      ['DOM-001', '', 'Domates', '', '', 'Meyve Sebze', 'Manav', 'kg', '24,90', '', '', '1', '1', 'kg', 'Antalya', '05.12.2026', '2611000123456', '', '', ''],
      ['DOM-001', '', 'Domates', '', '', '', '', '', '22,90', '', '', '', '', '', '', '', '', '', '', 'ALS']]);
    var wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Ürünler'); XLSX.writeFile(wb, 'urun-sablonu.xlsx');
  });

  // ---------------- ZIP ile gorsel ----------------
  $('imgZipBtn').addEventListener('click', function (ev) { ev.preventDefault(); $('zipFile').value = ''; $('zipFile').click(); });
  $('zipFile').addEventListener('change', function () {
    var f = this.files[0];
    if (!f) return;
    toast('ZIP okunuyor...', 'info');
    JSZip.loadAsync(f).then(function (zip) {
      var files = Object.keys(zip.files).filter(function (n) { return !zip.files[n].dir && /\.(jpe?g|png|webp)$/i.test(n); });
      if (!files.length) throw new Error('ZIP içinde görsel yok (jpg, png, webp).');
      var items = [];
      return files.reduce(function (pr, n) {
        return pr.then(function () {
          return zip.files[n].async('blob').then(function (b) { return resizeImage(new File([b], n), 400); })
            .then(function (d) { items.push({ code: n.split('/').pop().replace(/\.[^.]+$/, ''), image: d }); }).catch(function () {});
        });
      }, Promise.resolve()).then(function () {
        var chunks = [];
        for (var i = 0; i < items.length; i += 40) chunks.push(items.slice(i, i + 40));
        var res = { updated: 0, notFound: [] };
        return chunks.reduce(function (pr, ch) {
          return pr.then(function () {
            var body = { items: ch }; if (tenantParam()) body.tenantId = $('fTenant').value;
            return App.apiRequest('POST', '/api/products/images', body).then(function (r) { res.updated += r.updated; res.notFound = res.notFound.concat(r.notFound); });
          });
        }, Promise.resolve()).then(function () { return res; });
      });
    }).then(function (r) {
      App.dialog({ title: 'Görsel yükleme', okText: 'Tamam', onOk: function () { return true; },
        html: '<p><b>' + r.updated + '</b> ürünün görseli güncellendi.</p>' + (r.notFound.length ? '<p class="text-warning">Eşleşmeyen dosyalar (dosya adı = stok kodu veya barkod olmalı):</p><div class="small mono">' + r.notFound.slice(0, 100).map(e).join(', ') + '</div>' : '') });
      load(true);
    }).catch(function (err) { toast(err.message, 'danger'); });
  });

  // ---------------- Disa aktarma ----------------
  $('expXlsx').addEventListener('click', function (ev) {
    ev.preventDefault();
    var q = query().concat(['limit=5000']);
    App.apiRequest('GET', '/api/products?' + q.join('&')).then(function (r) { exportRows(r.products); });
  });
  $('expCsv').addEventListener('click', function (ev) { ev.preventDefault(); location.href = '/api/products-export?format=csv' + (tenantParam() ? '&' + tenantParam() : ''); });
  $('expPdf').addEventListener('click', function (ev) { ev.preventDefault(); window.open('/products/print?' + query().join('&'), '_blank'); });

  // ---------------- Fiyat onaylari ----------------
  function loadApprovals() {
    if (!me.can['price.view']) return;
    App.apiRequest('GET', '/api/price-requests').then(function (list) {
      $('approvalsBtn').hidden = !list.length;
      $('approvalsCount').textContent = list.length;
      $('approvalsBtn').onclick = function () {
        var html = '<div class="table-responsive"><table class="table table-sm"><thead><tr><th>Ürün</th><th>Seviye</th><th class="text-end">Eski → Yeni</th><th>%</th><th>İsteyen</th><th></th></tr></thead><tbody>' +
          list.map(function (r) {
            return '<tr><td>' + e(r.product_name) + '<div class="small text-secondary mono">' + e(r.product_code) + '</div></td><td>' + e(SCOPE[r.scope]) + (r.scope_name ? ': ' + e(r.scope_name) : '') + '</td>' +
              '<td class="text-end">' + fmt(r.old_price) + ' → <b>' + fmt(r.new_price) + '</b></td><td>' + r.change_pct + '</td><td class="small">' + e(r.requested_name || '') + '<div>' + App.formatRelative(r.created_at) + '</div></td>' +
              '<td class="text-nowrap">' + (me.can['price.approve'] ? '<button type="button" class="btn btn-sm btn-success" data-appr="' + r.id + '">Onayla</button> <button type="button" class="btn btn-sm btn-ghost-danger" data-rej="' + r.id + '">Reddet</button>' : '') + '</td></tr>';
          }).join('') + '</tbody></table></div><div class="small text-secondary">Talep eden kişi kendi talebini onaylayamaz (ikinci onay).</div>';
        App.dialog({ title: 'Onay bekleyen fiyat değişiklikleri', size: 'modal-xl', html: html, okText: 'Kapat', onOk: function () { return true; } });
        setTimeout(function () {
          document.querySelectorAll('[data-appr],[data-rej]').forEach(function (b) {
            b.onclick = function () {
              var id = b.dataset.appr || b.dataset.rej;
              App.apiRequest('POST', '/api/price-requests/' + id + (b.dataset.appr ? '/approve' : '/reject'), {}).then(function () {
                b.closest('tr').remove(); toast(b.dataset.appr ? 'Onaylandı.' : 'Reddedildi.'); load(true); loadPending(); loadApprovals();
              }).catch(function (err) { toast(err.message, 'danger'); });
            };
          });
        }, 50);
      };
    }).catch(function () {});
  }

  // ---------------- Ayarlar: kategori, ozel alan, fiyat listesi, kur ----------------
  function tq() { return tenantParam() ? '?' + tenantParam() : ''; }
  function loadMeta() {
    return Promise.all([
      App.apiRequest('GET', '/api/categories' + tq()).catch(function () { return []; }),
      App.apiRequest('GET', '/api/product-fields' + tq()).catch(function () { return []; }),
      App.apiRequest('GET', '/api/price-lists' + tq()).catch(function () { return []; }),
    ]).then(function (r) {
      cats = r[0]; fields = r[1]; priceLists = r[2];
      var cur = $('fCategory').value;
      $('fCategory').innerHTML = '<option value="">Tüm kategoriler</option>' + cats.map(function (c) { return '<option value="' + c.id + '">' + e(new Array(c.depth).join('— ') + c.name) + '</option>'; }).join('');
      $('fCategory').value = cur;
    });
  }
  var SETTINGS = {
    categories: function () {
      var html = function () {
        return '<div class="list-group list-group-flush mb-2" style="max-height:340px;overflow:auto">' + (cats.length ? cats.map(function (c) {
          return '<div class="list-group-item d-flex align-items-center gap-2 py-1" style="padding-left:' + (c.depth * 1.2) + 'rem"><span class="flex-fill">' + e(c.name) + ' <span class="small text-secondary">(' + c.product_count + ')</span></span>' +
            (c.depth < 4 ? '<button type="button" class="btn btn-sm btn-ghost-primary btn-icon" data-cadd="' + c.id + '" title="Alt kategori"><i class="ti ti-plus"></i></button>' : '') +
            '<button type="button" class="btn btn-sm btn-ghost-secondary btn-icon" data-cren="' + c.id + '"><i class="ti ti-pencil"></i></button><button type="button" class="btn btn-sm btn-ghost-danger btn-icon" data-cdel="' + c.id + '"><i class="ti ti-trash"></i></button></div>';
        }).join('') : '<div class="text-secondary small">Kategori yok.</div>') + '</div><div class="input-group"><input class="form-control" data-newcat placeholder="Yeni ana kategori (ör. Gıda)"><button type="button" class="btn" data-cadd="">Ekle</button></div>' +
          '<div class="form-hint">En fazla 4 seviye (ör. Gıda › Meyve Sebze › Domates).</div>';
      };
      App.dialog({ title: 'Kategori ağacı', size: 'modal-lg', html: html(), okText: 'Kapat', onOk: function () { return true; } });
      var wire = function () {
        var root = Array.prototype.filter.call(document.querySelectorAll('.modal .modal-body'), function (x) { return x.querySelector('[data-newcat]'); })[0];
        if (!root) return;
        var refresh = function () { loadMeta().then(function () { root.innerHTML = html(); wire(); }); };
        root.onclick = function (ev) {
          var b = ev.target.closest('button'); if (!b) return;
          if (b.dataset.cadd !== undefined) {
            if (b.dataset.cadd === '') { var n = root.querySelector('[data-newcat]').value.trim(); if (n) App.apiRequest('POST', '/api/categories', { name: n, tenantId: $('fTenant').value || undefined }).then(refresh).catch(function (x) { toast(x.message, 'danger'); }); return; }
            var nm = window.prompt('Alt kategori adı'); if (nm) App.apiRequest('POST', '/api/categories', { name: nm, parentId: b.dataset.cadd, tenantId: $('fTenant').value || undefined }).then(refresh).catch(function (x) { toast(x.message, 'danger'); });
          }
          if (b.dataset.cren) { var c = cats.filter(function (x) { return String(x.id) === b.dataset.cren; })[0]; var v = window.prompt('Kategori adı', c.name); if (v) App.apiRequest('POST', '/api/categories/' + c.id, { name: v }).then(refresh); }
          if (b.dataset.cdel && window.confirm('Kategori ve alt kategorileri silinsin mi? Ürünler kategorisiz kalır.')) App.apiRequest('DELETE', '/api/categories/' + b.dataset.cdel).then(refresh);
        };
      };
      setTimeout(wire, 0);
    },
    fields: function () {
      var TYPES = { text: 'Metin', number: 'Sayı', date: 'Tarih', list: 'Liste', bool: 'Evet/Hayır', image: 'Görsel' };
      var html = function () {
        return '<table class="table table-sm"><thead><tr><th>Anahtar</th><th>Ad</th><th>Tip</th><th></th></tr></thead><tbody>' + fields.map(function (f) {
          return '<tr><td class="mono">' + e(f.key) + '</td><td>' + e(f.label) + '</td><td>' + e(TYPES[f.type]) + (f.options ? ': ' + e(f.options.join(', ')) : '') + '</td><td><button type="button" class="btn btn-sm btn-ghost-danger btn-icon" data-fdel="' + f.id + '"><i class="ti ti-trash"></i></button></td></tr>';
        }).join('') + '</tbody></table><div class="row g-2"><div class="col-md-3"><input class="form-control mono" data-f="key" placeholder="raf_omru"></div><div class="col-md-4"><input class="form-control" data-f="label" placeholder="Raf ömrü"></div>' +
          '<div class="col-md-3"><select class="form-select" data-f="type">' + Object.keys(TYPES).map(function (k) { return '<option value="' + k + '">' + TYPES[k] + '</option>'; }).join('') + '</select></div>' +
          '<div class="col-md-2"><button type="button" class="btn w-100" data-fadd>Ekle</button></div><div class="col-12"><input class="form-control" data-f="options" placeholder="Liste seçenekleri (virgülle): I. Sınıf, II. Sınıf"></div></div>' +
          '<div class="form-hint">Özel alanlar şablon editöründe <code>{{ozel_anahtar}}</code> olarak kullanılır.</div>';
      };
      App.dialog({ title: 'Özel ürün alanları', size: 'modal-lg', html: html(), okText: 'Kapat', onOk: function () { return true; } });
      var wire = function () {
        var root = Array.prototype.filter.call(document.querySelectorAll('.modal .modal-body'), function (x) { return x.querySelector('[data-fadd]'); })[0];
        if (!root) return;
        var refresh = function () { loadMeta().then(function () { root.innerHTML = html(); wire(); }); };
        root.onclick = function (ev) {
          var b = ev.target.closest('button'); if (!b) return;
          if (b.dataset.fadd !== undefined) {
            var v = {}; root.querySelectorAll('[data-f]').forEach(function (x) { v[x.dataset.f] = x.value; });
            if (tenantParam()) v.tenantId = $('fTenant').value;
            App.apiRequest('POST', '/api/product-fields', v).then(refresh).catch(function (x) { toast(x.message, 'danger'); });
          }
          if (b.dataset.fdel && window.confirm('Alan tanımı silinsin mi? Ürünlerdeki değerler kalır ama düzenlenemez.')) App.apiRequest('DELETE', '/api/product-fields/' + b.dataset.fdel).then(refresh);
        };
      };
      setTimeout(wire, 0);
    },
    pricelists: function () {
      var TYPES = { retail: 'Perakende', wholesale: 'Toptan', member: 'Üye', branch: 'Şube bazlı', other: 'Diğer' };
      var html = function () {
        return '<p class="small text-secondary">Şubenin "Fiyat listesi kodu" hangi listeyi göstereceğini belirler. Listede fiyatı olmayan ürün perakende fiyattan gösterilir.</p>' +
          '<table class="table table-sm"><thead><tr><th>Kod</th><th>Ad</th><th>Tip</th><th>Şube</th><th>Fiyat</th><th></th></tr></thead><tbody>' + priceLists.map(function (l) {
            return '<tr><td class="mono">' + e(l.code) + '</td><td>' + e(l.name) + '</td><td>' + e(TYPES[l.type]) + '</td><td>' + l.branch_count + '</td><td>' + l.price_count + '</td><td><button type="button" class="btn btn-sm btn-ghost-danger btn-icon" data-ldel="' + l.id + '"><i class="ti ti-trash"></i></button></td></tr>';
          }).join('') + '</tbody></table><div class="row g-2"><div class="col-md-3"><input class="form-control mono" data-l="code" placeholder="TOPTAN"></div><div class="col-md-4"><input class="form-control" data-l="name" placeholder="Toptan fiyat listesi"></div>' +
          '<div class="col-md-3"><select class="form-select" data-l="type">' + Object.keys(TYPES).map(function (k) { return '<option value="' + k + '">' + TYPES[k] + '</option>'; }).join('') + '</select></div><div class="col-md-2"><button type="button" class="btn w-100" data-ladd>Ekle</button></div></div>';
      };
      App.dialog({ title: 'Fiyat listeleri', size: 'modal-lg', html: html(), okText: 'Kapat', onOk: function () { return true; } });
      var wire = function () {
        var root = Array.prototype.filter.call(document.querySelectorAll('.modal .modal-body'), function (x) { return x.querySelector('[data-ladd]'); })[0];
        if (!root) return;
        var refresh = function () { loadMeta().then(function () { root.innerHTML = html(); wire(); }); };
        root.onclick = function (ev) {
          var b = ev.target.closest('button'); if (!b) return;
          if (b.dataset.ladd !== undefined) { var v = {}; root.querySelectorAll('[data-l]').forEach(function (x) { v[x.dataset.l] = x.value; }); if (tenantParam()) v.tenantId = $('fTenant').value; App.apiRequest('POST', '/api/price-lists', v).then(refresh).catch(function (x) { toast(x.message, 'danger'); }); }
          if (b.dataset.ldel && window.confirm('Liste ve listedeki fiyatlar silinsin mi?')) App.apiRequest('DELETE', '/api/price-lists/' + b.dataset.ldel).then(refresh);
        };
      };
      setTimeout(wire, 0);
    },
    fx: function () {
      App.apiRequest('GET', '/api/fx-rates').then(function (rates) {
        var html = '<p class="small text-secondary">Döviz fiyatlı ürünlerin TL fiyatı kur değişince yeniden hesaplanır. Firmanın kur eşiğinin (Firma Ayarları) altındaki değişimlerde etiket yenilenmez.</p>' +
          '<table class="table table-sm"><thead><tr><th>Döviz</th><th class="text-end">Kur (TL)</th><th>Kaynak</th><th>Güncellendi</th></tr></thead><tbody>' +
          (rates.length ? rates.map(function (r) { return '<tr><td>' + e(r.currency) + '</td><td class="text-end">' + Number(r.rate).toLocaleString('tr-TR', { maximumFractionDigits: 4 }) + '</td><td>' + (r.source === 'tcmb' ? 'TCMB' : 'Elle') + '</td><td>' + App.formatDate(r.updated_at) + '</td></tr>'; }).join('') : '<tr><td colspan="4" class="text-secondary">Kur yok.</td></tr>') +
          '</tbody></table>' + (me.can['price.edit'] ? '<div class="row g-2"><div class="col-4"><select class="form-select" data-x="currency"><option>USD</option><option>EUR</option><option>GBP</option></select></div><div class="col-4"><input class="form-control" data-x="rate" placeholder="32,50"></div><div class="col-4"><button type="button" class="btn w-100" data-xset>Elle kaydet</button></div>' +
          '<div class="col-12"><button type="button" class="btn btn-outline-primary w-100" data-tcmb><i class="ti ti-refresh me-1"></i>TCMB\'den güncel kurları çek</button></div></div>' : '');
        App.dialog({ title: 'Döviz kurları', html: html, okText: 'Kapat', onOk: function () { return true; } });
        setTimeout(function () {
          var root = Array.prototype.filter.call(document.querySelectorAll('.modal .modal-body'), function (x) { return x.querySelector('[data-x]') || x.innerHTML.indexOf('Döviz fiyatlı') !== -1; })[0];
          if (!root) return;
          root.onclick = function (ev) {
            var b = ev.target.closest('button'); if (!b) return;
            var report = function (r) { var list = r.results || [r]; toast(list.map(function (x) { return x.currency + ': ' + x.rate + ' (' + x.changed + ' ürün güncellendi)'; }).join('\n')); load(true); loadPending(); };
            if (b.dataset.xset !== undefined) App.apiRequest('POST', '/api/fx-rates', { currency: root.querySelector('[data-x=currency]').value, rate: root.querySelector('[data-x=rate]').value }).then(report).catch(function (x) { toast(x.message, 'danger'); });
            if (b.dataset.tcmb !== undefined) App.apiRequest('POST', '/api/fx-rates/refresh', {}).then(report).catch(function (x) { toast('TCMB: ' + x.message, 'danger'); });
          };
        }, 0);
      });
    },
  };
  document.querySelectorAll('[data-open]').forEach(function (a) { a.addEventListener('click', function (ev) { ev.preventDefault(); SETTINGS[a.dataset.open](); }); });

  // ---------------- Ekran sablonlari ----------------
  function canEditTemplates() { return !!me.can['design.approve'] && (!me.tenantId || me.can['tenant.edit']); }
  function tplDealerId() { return !me.tenantId ? $('tplDealer').value : ''; }
  function loadTemplates() {
    var dq = tplDealerId() ? '?tenantId=' + tplDealerId() : '';
    var ds = designs ? Promise.resolve(designs) : App.apiRequest('GET', '/api/designs').then(function (d) { designs = d; return d; });
    return Promise.all([App.apiRequest('GET', '/api/screen-model-templates' + dq), ds]).then(function (res) {
      var t = res[0], all = $('tplAll').checked;
      var models = t.models.filter(function (m) { return all || m.deviceCount; });
      $('tplRows').innerHTML = models.length ? models.map(function (m) {
        var screen = '<div class="fw-bold">' + e(m.name) + '</div><div class="small text-secondary">' + m.width + '×' + m.height + ' · ' + e(COLORS[m.colors] || m.colors) + '</div>';
        var selectedId = t.level === 'tenant' ? m.tenantDesignId : t.level === 'dealer' ? m.dealerDesignId : m.globalDesignId;
        var inherited = t.level === 'tenant' ? (m.dealerDesignName ? 'Bayi varsayılanı: ' + m.dealerDesignName : m.globalDesignName ? 'Merkez varsayılanı: ' + m.globalDesignName : '')
          : t.level === 'dealer' ? (m.globalDesignName ? 'Merkez varsayılanı: ' + m.globalDesignName : '') : '';
        var auto = inherited || (m.legacy ? 'Klasik şablon (etiket kendisi çizer)' : 'Otomatik (bu ekranın ilk hazır şablonu)');
        if (m.legacy) screen += '<div class="small text-warning">Tasarım seçilirse resim gider: etiketlerde yeni alıcı yazılımı olmalı.</div>';
        var same = designs.filter(function (d) { return String(d.screenModelId) === String(m.id); });
        var other = designs.filter(function (d) { return String(d.screenModelId) !== String(m.id) && (!t.tenantId || d.scope !== 'tenant' || String(d.tenantId) === String(t.tenantId)); });
        var opt = function (d, scaled) { return '<option value="' + d.id + '"' + (String(d.id) === String(selectedId) ? ' selected' : '') + '>' + e(d.name) + (scaled ? ' · ' + e(d.modelName) + ' → ölçeklenir' : '') + '</option>'; };
        return '<tr><td>' + screen + '</td><td class="text-center">' + m.deviceCount + '</td><td><select class="form-select form-select-sm" data-model="' + m.id + '"' + (canEditTemplates() ? '' : ' disabled') + '>' +
          '<option value="">' + e(auto) + '</option>' + (same.length ? '<optgroup label="Bu ekran için">' + same.map(function (d) { return opt(d, false); }).join('') + '</optgroup>' : '') +
          (other.length ? '<optgroup label="Başka boyut (otomatik ölçeklenir)">' + other.map(function (d) { return opt(d, true); }).join('') + '</optgroup>' : '') + '</select></td></tr>';
      }).join('') : '<tr><td colspan="3" class="text-secondary small">Etiketi olan ekran yok. Tümünü görmek için aşağıdaki anahtarı açın.</td></tr>';
    }).catch(function (err) { $('tplRows').innerHTML = '<tr><td colspan="3" class="text-danger">' + e(err.message) + '</td></tr>'; });
  }
  $('tplRows').addEventListener('change', function (ev) {
    var s = ev.target.closest('[data-model]');
    if (!s) return;
    var body = { modelId: s.dataset.model, designId: s.value || null };
    if (tplDealerId()) body.tenantId = tplDealerId();
    App.apiRequest('POST', '/api/screen-model-templates', body).then(function () { toast('Şablon kaydedildi. Bu ekrandaki bağlı etiketler güncellenmeyi bekliyor.'); loadPending(); load(true); })
      .catch(function (err) { toast(err.message, 'danger'); loadTemplates(); });
  });
  $('tplAll').addEventListener('change', loadTemplates);
  $('tplDealer').addEventListener('change', loadTemplates);
  $('tplBtn').addEventListener('click', function (ev) { ev.preventDefault(); loadTemplates(); App.showModal('tplModal'); });

  // ---------------- Baslangic ----------------
  App.meReady.then(function (u) {
    me = u;
    renderColMenu();
    var reqs = [
      App.apiRequest('GET', '/api/branches').then(function (b) { branches = b; }).catch(function () {}),
      App.apiRequest('GET', '/api/regions').then(function (r) { regions = r; }).catch(function () {}),
      App.apiRequest('GET', '/api/devices?limit=2000').then(function (r) {
        $('deviceOptions').innerHTML = r.devices.map(function (d) { return '<option value="' + e(d.serial) + '">' + e([d.name, d.modelName, d.productName ? '→ ' + d.productName : ''].filter(Boolean).join(' · ')) + '</option>'; }).join('');
      }).catch(function () {}),
    ];
    if (!me.tenantId) reqs.push(App.apiRequest('GET', '/api/tenants').then(function (d) { dealers = d; }).catch(function () {}));
    return Promise.all(reqs);
  }).then(function () {
    App.fillSelect('fBranch', branches.map(function (b) { return { id: b.id, name: (me.tenantId ? '' : b.tenant_name + ' / ') + b.name }; }), 'Tüm şubeler');
    if (!me.tenantId && dealers.length) {
      $('fTenantWrap').hidden = dealers.length < 2;
      App.fillSelect('fTenant', dealers, 'Tüm firmalar', dealers.length === 1 ? dealers[0].id : null);
      dealerOptions($('pDealer'));
      dealerOptions($('iDealer'));
      $('iDealerWrap').hidden = !multiDealer();
      dealerOptions($('tplDealer'), App.isCentral(me) ? 'Merkez varsayılanı (tüm bayiler)' : 'Bayi varsayılanı (tüm müşterilerim)');
      $('tplDealerWrap').hidden = false;
    }
    var vat = (dealers[0] && dealers[0].vat_rates) || [1, 10, 20];
    $('vatList').innerHTML = vat.map(function (v) { return '<option value="' + v + '">'; }).join('');
    loadMeta().then(function () {
      var f = App.qs('filter'); if (f) $('fFilter').value = f;
      load(true);
    });
    loadPending();
    loadViews();
    loadApprovals();
    if (App.qs('id')) openProduct(App.qs('id'));
  });
  setInterval(loadPending, 15000);
})();
