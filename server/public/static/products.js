// Urunler sayfasi: urun listesi, urun duzenleme + etiket baglama, ekran
// sablonlari, Excel ile aktarma ve "degisenleri etiketlere gonder".
(function () {
  'use strict';
  var e = App.escapeHtml, $ = function (id) { return document.getElementById(id); };
  var me = null, products = [], categories = [], dealers = [], designs = null, editing = null;
  var COLORS = { bw: 'Siyah-Beyaz', bwr: 'Siyah-Beyaz-Kırmızı', bwy: 'Siyah-Beyaz-Sarı', bwry: '4 Renk', color: 'Renkli' };

  function toast(msg, type) { App.toast(msg, type); }
  // "dealers" degiskeni firma (musteri) listesidir: firma kullanicisi degilse
  // urun eklerken / aktarirken hangi firmaya yazilacagi secilir.
  function multiDealer() { return me && !me.tenantId && dealers.length > 1; }
  function dealerOptions(sel, emptyLabel) {
    sel.innerHTML = (emptyLabel ? '<option value="">' + e(emptyLabel) + '</option>' : '') +
      dealers.map(function (d) { return '<option value="' + d.id + '">' + e(d.name) + '</option>'; }).join('');
  }

  // ---------------- Bekleyen etiketler / gonderim ----------------
  function loadPending() {
    return App.apiRequest('GET', '/api/label-sync/pending').then(function (r) {
      var card = $('syncCard');
      card.classList.toggle('border-primary', r.pending > 0);
      $('syncTitle').textContent = r.pending > 0
        ? r.pending + ' etiket güncellenmeyi bekliyor (' + r.products + ' ürün)'
        : (r.bound ? 'Tüm etiketler güncel · ' + r.bound + ' etiket bir ürüne bağlı' : 'Henüz ürüne bağlı etiket yok');
      $('syncHint').textContent = r.pending > 0
        ? 'Fiyatı veya bilgisi değişen ürünlerin etiketleri ve son gönderimi başarısız olanlar. Etikette zaten aynı görüntü varsa tekrar gönderilmez.'
        : 'Ürün fiyatı veya bilgisi değişince bağlı etiketler burada birikir; tek tuşla hepsi güncellenir.';
      $('syncBtn').disabled = !r.pending;
    }).catch(function () {});
  }

  function showSyncResult(r) {
    var el = $('syncResult');
    var parts = [];
    if (r.queued) parts.push('<b>' + r.queued + ' etiket</b> sıraya alındı.' + (r.batchId ? ' <a href="/updates/' + r.batchId + '">İlerlemeyi izle</a>' : ''));
    if (r.unchanged) parts.push(r.unchanged + ' etikette görüntü zaten aynı (gönderilmedi).');
    if (!r.queued && !r.unchanged && !(r.skipped && r.skipped.length)) parts.push('Gönderilecek etiket yok.');
    var sk = r.skipped && r.skipped.length
      ? '<div class="text-warning mt-1"><i class="ti ti-alert-triangle me-1"></i>' + r.skipped.length + ' etiket atlandı: ' +
        r.skipped.slice(0, 8).map(function (s) { return '<span class="mono">' + e(s.serial) + '</span> (' + e(s.message) + ')'; }).join(', ') +
        (r.skipped.length > 8 ? ' ...' : '') + '</div>' : '';
    el.innerHTML = '<i class="ti ti-circle-check text-success me-1"></i>' + parts.join(' ') + sk;
    el.hidden = false;
  }

  function runSync(sel, btn) {
    App.setBusy(btn, true);
    return App.apiRequest('POST', '/api/label-sync', sel).then(function (r) {
      showSyncResult(r);
      loadPending(); load();
      return r;
    }).catch(function (err) { toast(err.message, 'danger'); }).then(function (r) { App.setBusy(btn, false); return r; });
  }
  $('syncBtn').addEventListener('click', function () { runSync({ pending: true }, $('syncBtn')); });

  // ---------------- Liste ----------------
  function priceCell(p) {
    if (p.price == null) return '<span class="text-secondary">-</span>';
    var disc = p.oldPrice != null && p.oldPrice > p.price;
    return (disc ? '<div class="small text-secondary text-decoration-line-through">' + e(p.oldPriceText) + '</div>' : '') +
      '<div class="fw-bold' + (disc ? ' text-danger' : '') + '">' + e(p.priceText) + '</div>';
  }
  function labelsCell(p) {
    if (!p.deviceCount) return '<span class="text-secondary small">bağlı değil</span>';
    return '<span class="badge bg-blue-lt"><i class="ti ti-tags me-1"></i>' + p.deviceCount + '</span>' +
      (p.pendingCount ? ' <span class="badge bg-yellow-lt" title="Etiket henüz güncellenmedi"><i class="ti ti-clock me-1"></i>' + p.pendingCount + ' bekliyor</span>' : '');
  }
  function row(p) {
    return '<tr data-id="' + p.id + '" class="cursor-pointer">' +
      '<td><div class="fw-bold">' + e(p.name) + (p.active ? '' : ' <span class="badge bg-secondary-lt">pasif</span>') + '</div>' +
      '<div class="small text-secondary"><span class="mono">' + e(p.code) + '</span>' + (p.barcode ? ' · <span class="mono">' + e(p.barcode) + '</span>' : '') +
      (p.campaignText ? ' · <span class="text-warning"><i class="ti ti-speakerphone"></i> ' + e(p.campaignText) + '</span>' : '') +
      (multiDealer() ? ' · ' + e(p.tenantName) : '') + '</div></td>' +
      '<td class="text-end">' + priceCell(p) + '</td>' +
      '<td>' + e(p.unit || '') + '</td>' +
      '<td>' + (p.category ? '<span class="badge bg-secondary-lt">' + e(p.category) + '</span>' : '') + '</td>' +
      '<td>' + labelsCell(p) + '</td>' +
      '<td><button class="btn btn-sm btn-icon" title="Düzenle"><i class="ti ti-pencil"></i></button></td></tr>';
  }
  function load() {
    var q = [];
    if ($('fQ').value.trim()) q.push('q=' + encodeURIComponent($('fQ').value.trim()));
    if ($('fCategory').value) q.push('category=' + encodeURIComponent($('fCategory').value));
    if ($('fFilter').value) q.push('filter=' + $('fFilter').value);
    return App.apiRequest('GET', '/api/products?' + q.join('&')).then(function (r) {
      products = r.products;
      if (JSON.stringify(categories) !== JSON.stringify(r.categories)) {
        categories = r.categories;
        var cur = $('fCategory').value;
        $('fCategory').innerHTML = '<option value="">Tüm kategoriler</option>' + categories.map(function (c) { return '<option>' + e(c) + '</option>'; }).join('');
        $('fCategory').value = cur;
        $('catList').innerHTML = categories.map(function (c) { return '<option value="' + e(c) + '">'; }).join('');
      }
      $('rows').innerHTML = products.length ? products.map(row).join('')
        : App.emptyRow(6, $('fQ').value || $('fFilter').value || $('fCategory').value ? 'Aramaya uyan ürün yok' : 'Henüz ürün yok. "Yeni Ürün" veya "Excel İçe Aktar" ile ekleyin.', 'ti-shopping-cart');
      $('countInfo').textContent = products.length ? products.length + ' ürün' : '';
    }).catch(function (err) { $('rows').innerHTML = App.emptyRow(6, err.message, 'ti-alert-triangle'); });
  }
  $('rows').addEventListener('click', function (ev) {
    var tr = ev.target.closest('tr[data-id]');
    if (tr) openProduct(tr.dataset.id);
  });
  var qTimer;
  $('fQ').addEventListener('input', function () { clearTimeout(qTimer); qTimer = setTimeout(load, 250); });
  $('fCategory').addEventListener('change', load);
  $('fFilter').addEventListener('change', load);

  // ---------------- Urun penceresi ----------------
  var FIELDS = ['name', 'price', 'oldPrice', 'unit', 'birimFiyat', 'code', 'barcode', 'subtitle', 'category', 'campaignText'];
  function fmtInput(n) { return n == null ? '' : String(n.toFixed(2)).replace('.', ','); }

  function renderDevices(list) {
    $('pDeviceList').innerHTML = list.length ? list.map(function (d) {
      var st = d.pending ? '<span class="badge bg-yellow-lt">bekliyor</span>'
        : d.lastUpdateOk ? '<span class="badge bg-green-lt" title="' + e(App.formatDate(d.lastUpdateAt)) + '">güncel</span>'
          : '<span class="badge bg-secondary-lt">gönderilmedi</span>';
      return '<div class="list-group-item py-2"><div class="d-flex align-items-center gap-2">' +
        '<a class="mono fw-bold" href="/devices/' + e(d.serial) + '">' + e(d.serial) + '</a>' +
        '<span class="small text-secondary text-truncate flex-fill">' + e([d.name, d.modelName, d.gatewayName].filter(Boolean).join(' · ')) + '</span>' + st +
        (me.can['product.manage'] ? '<button type="button" class="btn btn-sm btn-ghost-danger btn-icon" data-unbind="' + e(d.serial) + '" title="Bağlantıyı kaldır"><i class="ti ti-unlink"></i></button>' : '') +
        '</div></div>';
    }).join('') : '<div class="list-group-item small text-secondary">Bu ürün henüz hiçbir etikette gösterilmiyor. Aşağıdan etiket seri numarası ile bağlayın.</div>';
  }

  function openProduct(id) {
    $('pMsg').hidden = true;
    $('pForm').reset();
    $('pBindSerial').value = '';
    $('pDealerWrap').hidden = !(multiDealer() && !id);
    var done = function (p) {
      editing = p;
      $('pTitle').textContent = p ? p.name : 'Yeni Ürün';
      if (p) {
        var f = $('pForm');
        FIELDS.forEach(function (k) { f.elements[k].value = k === 'price' ? fmtInput(p.price) : k === 'oldPrice' ? fmtInput(p.oldPrice) : (p[k] == null ? '' : p[k]); });
        renderDevices(p.devices || []);
      }
      $('pDevices').hidden = !p;
      $('pDelete').hidden = !p || !me.can['product.manage'];
      $('pSaveSend').hidden = !p || !me.can['label.send'] || !me.can['product.manage'];
      App.showModal('productModal');
    };
    if (!id) return done(null);
    App.apiRequest('GET', '/api/products/' + id).then(done).catch(function (err) { toast(err.message, 'danger'); });
  }

  function formBody() {
    var f = $('pForm'), b = {};
    FIELDS.forEach(function (k) { b[k] = f.elements[k].value; });
    if (!editing && multiDealer()) b.tenantId = $('pDealer').value;
    return b;
  }

  function save(sendAfter) {
    var btn = sendAfter ? $('pSaveSend') : $('pSave');
    $('pMsg').hidden = true;
    App.setBusy(btn, true);
    var isNew = !editing;
    var req = isNew ? App.apiRequest('POST', '/api/products', formBody()) : App.apiRequest('POST', '/api/products/' + editing.id, formBody());
    return req.then(function (r) {
      var id = isNew ? r.id : editing.id;
      load(); loadPending();
      if (isNew) {
        toast('Ürün eklendi. Şimdi bu ürünü gösterecek etiketleri bağlayabilirsiniz.');
        return App.apiRequest('GET', '/api/products/' + id).then(function (p) { editing = p; openProduct(id); });
      }
      if (sendAfter) {
        App.hideModal('productModal');
        return runSync({ productIds: [id] }, $('syncBtn'));
      }
      App.hideModal('productModal');
      toast(r.changed && r.deviceCount ? 'Kaydedildi. ' + r.deviceCount + ' etiket güncellenmeyi bekliyor.' : 'Kaydedildi.');
    }).catch(function (err) {
      $('pMsg').textContent = err.message; $('pMsg').hidden = false;
    }).then(function () { App.setBusy(btn, false); });
  }
  $('pForm').addEventListener('submit', function (ev) { ev.preventDefault(); save(false); });
  $('pSaveSend').addEventListener('click', function () {
    if (!$('pForm').reportValidity()) return;
    save(true);
  });

  function refreshEditing() {
    return App.apiRequest('GET', '/api/products/' + editing.id).then(function (p) { editing = p; renderDevices(p.devices); load(); loadPending(); });
  }
  function bind() {
    var s = $('pBindSerial').value.replace(/\D/g, '');
    if (!/^\d{8}$/.test(s)) { toast('Seri numarası 8 haneli olmalı.', 'warning'); return; }
    App.setBusy($('pBindBtn'), true);
    App.apiRequest('POST', '/api/devices/' + s + '/product', { productId: editing.id }).then(function () {
      $('pBindSerial').value = '';
      toast(s + ' bu ürüne bağlandı.');
      return refreshEditing();
    }).catch(function (err) { toast(err.message, 'danger'); }).then(function () { App.setBusy($('pBindBtn'), false); });
  }
  $('pBindBtn').addEventListener('click', bind);
  $('pBindSerial').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); bind(); } });
  $('pDeviceList').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-unbind]');
    if (!b) return;
    App.apiRequest('POST', '/api/devices/' + b.dataset.unbind + '/product', { productId: null })
      .then(refreshEditing).catch(function (err) { toast(err.message, 'danger'); });
  });
  $('pDelete').addEventListener('click', function () {
    var p = editing;
    App.confirm('"' + p.name + '" silinsin mi? Bağlı ' + (p.devices || []).length + ' etiketin ürün bağlantısı kaldırılır (etiketteki görüntü değişmez).', { danger: true, okText: 'Sil' }).then(function (ok) {
      if (!ok) return;
      App.apiRequest('DELETE', '/api/products/' + p.id).then(function () { App.hideModal('productModal'); toast('Ürün silindi.'); load(); loadPending(); })
        .catch(function (err) { toast(err.message, 'danger'); });
    });
  });
  $('newBtn').addEventListener('click', function () { openProduct(null); });

  // ---------------- Ekran sablonlari ----------------
  function canEditTemplates() { return !!me.can['design.approve'] && (!me.tenantId || me.can['tenant.edit']); }
  // Secim: bos = kendi seviyesinin varsayilani (merkez / bayi), firma = o firmanin varsayilani.
  function tplDealerId() { return !me.tenantId ? $('tplDealer').value : ''; }
  function loadTemplates() {
    var dq = tplDealerId() ? '?tenantId=' + tplDealerId() : '';
    var ds = designs ? Promise.resolve(designs) : App.apiRequest('GET', '/api/designs').then(function (d) { designs = d; return d; });
    return Promise.all([App.apiRequest('GET', '/api/screen-model-templates' + dq), ds]).then(function (res) {
      var t = res[0], all = $('tplAll').checked, globalCtx = t.level === 'global';
      var models = t.models.filter(function (m) { return all || m.deviceCount; });
      $('tplRows').innerHTML = models.length ? models.map(function (m) {
        var screen = '<div class="fw-bold">' + e(m.name) + '</div><div class="small text-secondary">' + m.width + '×' + m.height + ' · ' + e(COLORS[m.colors] || m.colors) + '</div>';
        var selected = t.level === 'tenant' ? m.tenantDesignId : t.level === 'dealer' ? m.dealerDesignId : m.globalDesignId;
        var inherited = t.level === 'tenant' ? (m.dealerDesignName ? 'Bayi varsayılanı: ' + m.dealerDesignName : m.globalDesignName ? 'Merkez varsayılanı: ' + m.globalDesignName : '')
          : t.level === 'dealer' ? (m.globalDesignName ? 'Merkez varsayılanı: ' + m.globalDesignName : '') : '';
        var auto = inherited || (m.legacy ? 'Klasik şablon (etiket kendisi çizer)' : 'Otomatik (bu ekranın ilk hazır şablonu)');
        if (m.legacy) screen += '<div class="small text-warning">Tasarım seçilirse resim gider: etiketlerde yeni alıcı yazılımı olmalı.</div>';
        var same = designs.filter(function (d) { return String(d.screenModelId) === String(m.id); });
        var other = designs.filter(function (d) { return String(d.screenModelId) !== String(m.id) && (!t.tenantId || d.scope !== 'tenant' || String(d.tenantId) === String(t.tenantId)); });
        var opt = function (d, scaled) {
          return '<option value="' + d.id + '"' + (String(d.id) === String(selected) ? ' selected' : '') + '>' + e(d.name) + (scaled ? ' · ' + e(d.modelName) + ' → ölçeklenir' : '') + '</option>';
        };
        return '<tr><td>' + screen + '</td><td class="text-center">' + m.deviceCount + '</td><td>' +
          '<select class="form-select form-select-sm" data-model="' + m.id + '"' + (canEditTemplates() ? '' : ' disabled') + '>' +
          '<option value="">' + e(auto) + '</option>' +
          (same.length ? '<optgroup label="Bu ekran için">' + same.map(function (d) { return opt(d, false); }).join('') + '</optgroup>' : '') +
          (other.length ? '<optgroup label="Başka boyut (otomatik ölçeklenir)">' + other.map(function (d) { return opt(d, true); }).join('') + '</optgroup>' : '') +
          '</select></td></tr>';
      }).join('') : '<tr><td colspan="3" class="text-secondary small">Etiketi olan ekran yok. Tümünü görmek için aşağıdaki anahtarı açın.</td></tr>';
    }).catch(function (err) { $('tplRows').innerHTML = '<tr><td colspan="3" class="text-danger">' + e(err.message) + '</td></tr>'; });
  }
  $('tplRows').addEventListener('change', function (ev) {
    var s = ev.target.closest('[data-model]');
    if (!s) return;
    var body = { modelId: s.dataset.model, designId: s.value || null };
    if (tplDealerId()) body.tenantId = tplDealerId();
    App.apiRequest('POST', '/api/screen-model-templates', body).then(function () {
      toast('Şablon kaydedildi. Bu ekrandaki bağlı etiketler güncellenmeyi bekliyor.');
      loadPending(); load();
    }).catch(function (err) { toast(err.message, 'danger'); loadTemplates(); });
  });
  $('tplAll').addEventListener('change', loadTemplates);
  $('tplDealer').addEventListener('change', loadTemplates);
  $('tplBtn').addEventListener('click', function () { loadTemplates(); App.showModal('tplModal'); });

  // ---------------- Excel ----------------
  var HEADERS = ['Stok Kodu', 'Barkod', 'Ürün Adı', 'Alt Başlık', 'Fiyat', 'Eski Fiyat', 'Birim', 'Birim Fiyat', 'Kategori', 'Kampanya'];
  var KEYS = { 'stok kodu': 'code', 'stok': 'code', 'kod': 'code', 'barkod': 'barcode', 'ürün adı': 'name', 'urun adi': 'name', 'ad': 'name', 'ürün': 'name',
    'alt başlık': 'subtitle', 'alt baslik': 'subtitle', 'fiyat': 'price', 'eski fiyat': 'oldPrice', 'birim': 'unit', 'kategori': 'category',
    'birim fiyat': 'birimFiyat', 'birim fiyatı': 'birimFiyat', 'birim fiyati': 'birimFiyat',
    'kampanya': 'campaignText', 'kampanya metni': 'campaignText' };
  var importRows = [];
  $('iTemplate').addEventListener('click', function () {
    var ws = XLSX.utils.aoa_to_sheet([HEADERS,
      ['CAY-001', '869000000012', 'Çaykur Rize Turist Çay 1 kg', 'Yerli üretim', '189,90', '219,90', 'TL', '189,90 TL/KG', 'Market', ''],
      ['SUT-001', '869000000029', 'Süt 1 L', '', '34,50', '', 'TL', '34,50 TL/LT', 'Market', '2 AL 1 ÖDE']]);
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Ürünler');
    XLSX.writeFile(wb, 'urun-sablonu.xlsx');
  });
  $('iFile').addEventListener('change', function () {
    var file = this.files[0];
    importRows = [];
    $('iGo').disabled = true;
    if (!file) { $('iPreview').innerHTML = ''; return; }
    file.arrayBuffer().then(function (buf) {
      var wb = XLSX.read(buf, { type: 'array' });
      var raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: false });
      importRows = raw.map(function (r) {
        var o = {};
        Object.keys(r).forEach(function (h) { var k = KEYS[String(h).trim().toLocaleLowerCase('tr')]; if (k) o[k] = String(r[h]).trim(); });
        return o;
      }).filter(function (o) { return Object.keys(o).some(function (k) { return o[k]; }); });
      $('iPreview').innerHTML = importRows.length
        ? '<div class="mb-2"><b>' + importRows.length + ' satır</b> okundu. İlk satırlar:</div><div class="table-responsive"><table class="table table-sm"><thead><tr><th>Stok kodu</th><th>Barkod</th><th>Ürün</th><th class="text-end">Fiyat</th><th class="text-end">Eski</th></tr></thead><tbody>' +
          importRows.slice(0, 5).map(function (r) { return '<tr><td class="mono">' + e(r.code || '') + '</td><td class="mono">' + e(r.barcode || '') + '</td><td>' + e(r.name || '') + '</td><td class="text-end">' + e(r.price || '') + '</td><td class="text-end">' + e(r.oldPrice || '') + '</td></tr>'; }).join('') +
          '</tbody></table></div>'
        : '<div class="alert alert-warning mb-0">Dosyada tanınan sütun yok. Örnek Excel\'deki başlıkları kullanın.</div>';
      $('iGo').disabled = !importRows.length;
    }).catch(function (err) { $('iPreview').innerHTML = '<div class="alert alert-danger mb-0">' + e(err.message) + '</div>'; });
  });
  $('iGo').addEventListener('click', function () {
    var body = { rows: importRows };
    if (multiDealer()) body.tenantId = $('iDealer').value;
    App.setBusy($('iGo'), true);
    App.apiRequest('POST', '/api/products/import', body).then(function (r) {
      var errs = r.errors.length ? '<div class="text-danger small mt-2">' + r.errors.length + ' satır aktarılamadı: ' +
        r.errors.slice(0, 10).map(function (x) { return x.row + '. satır (' + e(x.message) + ')'; }).join(', ') + '</div>' : '';
      $('iPreview').innerHTML = '<div class="alert alert-success mb-0"><b>' + r.created + '</b> yeni ürün, <b>' + r.updated + '</b> güncellendi, ' + r.unchanged + ' aynı.' +
        (r.affectedDevices ? '<div class="mt-2">' + r.affectedDevices + ' etiketin görüntüsü değişecek. <button class="btn btn-sm btn-primary ms-2" id="iSync"><i class="ti ti-send me-1"></i>Etiketlere Gönder</button></div>' : '') +
        errs + '</div>';
      $('iGo').disabled = true;
      var b = $('iSync');
      if (b) b.addEventListener('click', function () { runSync({ pending: true }, b).then(function () { App.hideModal('importModal'); }); });
      load(); loadPending();
    }).catch(function (err) { toast(err.message, 'danger'); }).then(function () { App.setBusy($('iGo'), false); });
  });
  $('importBtn').addEventListener('click', function () {
    $('iFile').value = ''; $('iPreview').innerHTML = ''; $('iGo').disabled = true; importRows = [];
    App.showModal('importModal');
  });

  // ---------------- Baslangic ----------------
  App.meReady.then(function (u) {
    me = u;
    var reqs = [];
    if (!me.tenantId) reqs.push(App.apiRequest('GET', '/api/tenants').then(function (d) { dealers = d; }).catch(function () {}));
    reqs.push(App.apiRequest('GET', '/api/devices?limit=2000').then(function (r) {
      $('deviceOptions').innerHTML = r.devices.map(function (d) {
        return '<option value="' + e(d.serial) + '">' + e([d.name, d.modelName, d.productName ? '→ ' + d.productName : ''].filter(Boolean).join(' · ')) + '</option>';
      }).join('');
    }).catch(function () {}));
    return Promise.all(reqs);
  }).then(function () {
    if (multiDealer()) {
      dealerOptions($('pDealer'));
      dealerOptions($('iDealer'));
      $('iDealerWrap').hidden = false;
    }
    if (!me.tenantId) {
      dealerOptions($('tplDealer'), App.isCentral(me) ? 'Merkez varsayılanı (tüm bayiler)' : 'Bayi varsayılanı (tüm müşterilerim)');
      $('tplDealerWrap').hidden = false;
    }
    load();
    loadPending();
  });
  setInterval(loadPending, 15000);
})();
