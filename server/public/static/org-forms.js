// Bayi, firma (musteri), sube ve kullanici formlari (ekleme/duzenleme
// pencereleri). Bayiler, Firmalar, Subeler, Kullanicilar ve detay sayfalari
// ortak kullanir.
(function () {
  'use strict';
  var e = App.escapeHtml;

  function field(name, label, opts) {
    opts = opts || {};
    var col = opts.col || 'col-md-6';
    var input = opts.textarea
      ? '<textarea class="form-control" name="' + name + '" rows="' + (opts.rows || 2) + '" maxlength="' + (opts.max || 2000) + '"></textarea>'
      : opts.select
        ? '<select class="form-select" name="' + name + '"' + (opts.required ? ' required' : '') + '>' + opts.select.map(function (o) { return '<option value="' + e(o[0]) + '">' + e(o[1]) + '</option>'; }).join('') + '</select>'
        : '<input class="form-control' + (opts.mono ? ' mono' : '') + '" name="' + name + '" type="' + (opts.type || 'text') + '"' +
          (opts.max ? ' maxlength="' + opts.max + '"' : '') + (opts.placeholder ? ' placeholder="' + e(opts.placeholder) + '"' : '') +
          (opts.required ? ' required' : '') + (opts.min !== undefined ? ' min="' + opts.min + '"' : '') + (opts.step ? ' step="' + opts.step + '"' : '') +
          (opts.inputmode ? ' inputmode="' + opts.inputmode + '"' : '') + '>';
    return '<div class="' + col + '"' + (opts.cls ? ' data-f="' + opts.cls + '"' : '') + '><label class="form-label' + (opts.required ? ' required' : '') + '">' + label + '</label>' + input +
      (opts.hint ? '<div class="form-hint">' + opts.hint + '</div>' : '') + '</div>';
  }
  function section(title, icon) {
    return '<div class="col-12"><div class="hr-text hr-text-left my-2"><i class="ti ' + icon + ' me-1"></i>' + title + '</div></div>';
  }

  // Iletisim + adres alanlari (bayi, firma ve sube ortak).
  function contactFields() {
    return section('İletişim', 'ti-address-book') +
      field('contact_name', 'Yetkili Kişi', { max: 120 }) + field('phone', 'Telefon', { max: 40, type: 'tel', placeholder: '0 5xx xxx xx xx' }) +
      field('email', 'E-posta', { max: 120, type: 'email', col: 'col-md-12' }) +
      section('Adres', 'ti-map-pin') +
      field('address', 'Adres', { textarea: true, max: 400, col: 'col-12' }) +
      field('city', 'İl', { max: 60, col: 'col-md-4' }) + field('district', 'İlçe', { max: 60, col: 'col-md-4' }) + field('postal_code', 'Posta Kodu', { max: 10, col: 'col-md-4', inputmode: 'numeric' });
  }

  function taxFields() {
    return section('Fatura / Vergi', 'ti-receipt') +
      field('legal_name', 'Ticari Ünvan', { max: 200, col: 'col-12', placeholder: 'ABC Gıda San. ve Tic. Ltd. Şti.' }) +
      field('tax_office', 'Vergi Dairesi', { max: 80 }) + field('tax_number', 'Vergi / TC Kimlik No', { max: 11, mono: true, inputmode: 'numeric' });
  }

  function dealerFieldsHtml(withLimits) {
    return '<div class="row g-3">' +
      section('Genel', 'ti-building-store') +
      field('name', 'Bayi Adı', { required: true, max: 120, col: 'col-md-8', placeholder: 'Ege Etiket Sistemleri' }) +
      field('code', 'Bayi Kodu', { max: 20, col: 'col-md-4', mono: true, placeholder: 'EGE01' }) +
      taxFields() + contactFields() +
      (withLimits ? section('Lisans', 'ti-license') +
        field('max_gateways', 'Gateway Limiti', { type: 'number', min: 0, col: 'col-md-4', hint: 'Boş = limitsiz' }) +
        field('max_devices', 'Etiket Limiti', { type: 'number', min: 0, col: 'col-md-4', hint: 'Boş = limitsiz' }) +
        field('contract_end', 'Sözleşme Bitişi', { type: 'date', col: 'col-md-4' }) : '') +
      section('Not', 'ti-note') + field('notes', 'Dahili not', { textarea: true, col: 'col-12', max: 2000 }) +
      '</div>';
  }

  // Dinamik pencere: form alanlari + kaydet. onSubmit(data) Promise doner.
  function formModal(id, title, bodyHtml, size) {
    var el = document.getElementById(id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'modal modal-blur fade';
      el.id = id;
      el.tabIndex = -1;
      el.innerHTML = '<div class="modal-dialog modal-dialog-centered modal-dialog-scrollable"><div class="modal-content">' +
        '<div class="modal-header"><h5 class="modal-title"></h5><button type="button" class="btn-close" data-bs-dismiss="modal"></button></div>' +
        '<form><div class="modal-body"></div><div class="modal-footer"><button type="button" class="btn btn-link link-secondary me-auto" data-bs-dismiss="modal">Vazgeç</button>' +
        '<button type="submit" class="btn btn-primary">Kaydet</button></div></form></div></div>';
      document.body.appendChild(el);
    }
    el.querySelector('.modal-dialog').className = 'modal-dialog modal-dialog-centered modal-dialog-scrollable ' + (size || 'modal-lg');
    el.querySelector('.modal-title').innerHTML = title;
    el.querySelector('.modal-body').innerHTML = bodyHtml;
    return el;
  }
  function runModal(el, onSubmit) {
    var form = el.querySelector('form');
    var btn = form.querySelector('[type=submit]');
    return new Promise(function (resolve) {
      var saved = null;
      form.onsubmit = function (ev) {
        ev.preventDefault();
        App.setBusy(btn, true);
        // onSubmit senkron hata firlatirsa da (eksik alan) yakalansin.
        new Promise(function (res) { res(onSubmit(App.formData(form), form)); }).then(function (r) {
          saved = r || true;
          App.setBusy(btn, false);
          App.hideModal(el.id);
        }).catch(function (err) {
          App.setBusy(btn, false);
          App.toast(err.message, 'danger');
        });
      };
      // Kaydedilen sonucta _after varsa (ornegin sifreyi gosteren pencere)
      // bu pencere tamamen kapandiktan sonra calistirilir.
      el.addEventListener('hidden.bs.modal', function onHide() {
        el.removeEventListener('hidden.bs.modal', onHide);
        if (saved && typeof saved._after === 'function') saved._after();
        resolve(saved);
      });
      App.showModal(el.id);
    });
  }

  function nullIfEmpty(data, keys) {
    keys.forEach(function (k) { if (data[k] === '') data[k] = null; });
    return data;
  }

  // Ilk yonetici bolumu (bayi ve firma sihirbazi ortak): sifre ya da davet.
  function adminSection(label) {
    return '<div class="row g-3 mt-1">' + section('İlk ' + label, 'ti-user-shield') +
      '<div class="col-12"><label class="form-check form-switch"><input class="form-check-input" type="checkbox" name="withAdmin" checked><span class="form-check-label">' + label + ' hesabını şimdi oluştur</span></label></div>' +
      '<div class="col-md-6 admin-f"><label class="form-label required">Ad Soyad</label><input class="form-control" name="adminFullName" maxlength="120"></div>' +
      '<div class="col-md-6 admin-f"><label class="form-label required">E-posta (giriş)</label><input class="form-control" name="adminEmail" type="email" maxlength="120"></div>' +
      '<div class="col-md-6 admin-f"><label class="form-label">Telefon</label><input class="form-control" name="adminPhone" type="tel" maxlength="40"></div>' +
      '<div class="col-md-6 admin-f"><label class="form-label">Hesap açma</label><select class="form-select" name="adminMode"><option value="invite">E-postayla davet gönder (şifresini kendisi belirler)</option><option value="password">Şifreyi ben belirleyeyim</option></select></div>' +
      '<div class="col-md-6 admin-f admin-pw"><label class="form-label required">Şifre</label><div class="input-group"><input class="form-control mono" name="adminPassword" type="text" autocomplete="new-password">' +
      '<button class="btn" type="button" data-gen><i class="ti ti-refresh me-1"></i>Üret</button></div><div class="form-hint">En az 8 karakter, harf ve rakam.</div></div>' +
      '<div class="col-md-6 admin-f admin-pw d-flex align-items-end"><label class="form-check"><input class="form-check-input" type="checkbox" name="adminMustChange" checked><span class="form-check-label">İlk girişte şifresini değiştirsin</span></label></div></div>';
  }
  function wireAdmin(form) {
    var toggle = form.querySelector('[name=withAdmin]'), mode = form.querySelector('[name=adminMode]');
    var sync = function () {
      form.querySelectorAll('.admin-f').forEach(function (x) { x.hidden = !toggle.checked; });
      form.querySelectorAll('.admin-pw').forEach(function (x) { x.hidden = !toggle.checked || mode.value !== 'password'; });
    };
    toggle.onchange = sync; mode.onchange = sync; sync();
    form.querySelector('[data-gen]').onclick = function () { form.querySelector('[name=adminPassword]').value = generatePassword(); };
  }
  function readAdmin(data, label) {
    if (!data.withAdmin) return null;
    var admin = { fullName: data.adminFullName, email: data.adminEmail, phone: data.adminPhone, invite: data.adminMode === 'invite' };
    if (!admin.invite) { admin.password = data.adminPassword; admin.mustChangePassword = data.adminMustChange; }
    if (!admin.fullName || !admin.email || (!admin.invite && !admin.password)) throw new Error(label + ' için ad soyad, e-posta' + (admin.invite ? '' : ' ve şifre') + ' girin.');
    return admin;
  }
  function stripAdmin(body) {
    ['withAdmin', 'adminFullName', 'adminEmail', 'adminPhone', 'adminTitle', 'adminPassword', 'adminMustChange', 'adminMode'].forEach(function (k) { delete body[k]; });
    return body;
  }
  function adminAfter(r, admin, label) {
    if (!admin) return;
    r._after = admin.invite
      ? function () { App.secret(label + ' davet edildi', [{ label: 'E-posta', value: admin.email }, { label: 'Davet bağlantısı (e-posta gitmezse iletin)', value: r.inviteLink || '' }]); }
      : function () { App.secret(label + ' giriş bilgileri', [{ label: 'E-posta', value: admin.email }, { label: 'Şifre', value: admin.password }]); };
  }

  // ---- Bayi ----
  // dealer verilirse duzenleme, verilmezse bayi acilis sihirbazi (ilk yonetici dahil).
  function openDealer(dealer) {
    var isNew = !dealer;
    var el = formModal('dealerModal', isNew ? '<i class="ti ti-building-store me-2"></i>Yeni Bayi' : '<i class="ti ti-pencil me-2"></i>Bayi Bilgileri',
      dealerFieldsHtml(true) + (isNew ? adminSection('Bayi Yöneticisi') : ''), 'modal-xl');
    var form = el.querySelector('form');
    if (dealer) App.fillForm(form, dealer);
    if (isNew) wireAdmin(form);
    return runModal(el, function (data) {
      var admin = isNew ? readAdmin(data, 'Bayi yöneticisi') : null;
      var body = stripAdmin(nullIfEmpty(data, ['max_gateways', 'max_devices', 'contract_end']));
      if (admin) body.admin = admin;
      return App.apiRequest('POST', isNew ? '/api/dealers' : '/api/dealers/' + dealer.id, body).then(function (r) {
        App.toast(isNew ? r.name + ' bayisi oluşturuldu' : 'Bayi bilgileri kaydedildi.');
        adminAfter(r, admin, 'Bayi yöneticisi');
        return r;
      });
    });
  }

  // ---- Firma (musteri) ----
  var SECTORS = [['market', 'Market / Süpermarket'], ['eczane', 'Eczane'], ['otel', 'Otel'], ['restoran', 'Restoran / Kafe'], ['depo', 'Depo / Lojistik'], ['giyim', 'Giyim / Mağaza'], ['elektronik', 'Elektronik / Beyaz eşya'], ['diger', 'Diğer']];
  // ctx: { dealers } (merkez icin bayi secimi)
  function openTenant(tenant, ctx) {
    ctx = ctx || {};
    var me = window.currentUser;
    var isNew = !tenant;
    var upper = !me.tenantId; // bayi/merkez: limitler
    var html = '<div class="row g-3">' +
      (isNew && ctx.dealers ? '<div class="col-12"><label class="form-label required">Bayi</label><select class="form-select" name="dealerId" required></select></div>' : '') +
      section('Genel', 'ti-building-skyscraper') +
      field('name', 'Firma Adı', { required: true, max: 120, col: 'col-md-6', placeholder: 'ABC Market' }) +
      field('code', 'Firma Kodu', { max: 20, col: 'col-md-3', mono: true }) +
      field('sector', 'Sektör', { col: 'col-md-3', select: SECTORS }) +
      field('currency', 'Para Birimi', { col: 'col-md-3', select: [['TRY', '₺ TRY'], ['USD', '$ USD'], ['EUR', '€ EUR'], ['GBP', '£ GBP']] }) +
      field('language', 'Dil', { col: 'col-md-3', select: [['tr', 'Türkçe'], ['en', 'English'], ['ar', 'العربية'], ['de', 'Deutsch'], ['ru', 'Русский']] }) +
      field('timezone', 'Saat Dilimi', { col: 'col-md-3', select: [['Europe/Istanbul', 'İstanbul'], ['Europe/Berlin', 'Berlin'], ['Europe/London', 'Londra'], ['Asia/Dubai', 'Dubai'], ['Asia/Baku', 'Bakü'], ['Europe/Moscow', 'Moskova'], ['UTC', 'UTC']] }) +
      field('vat_rates', 'KDV Oranları (%)', { col: 'col-md-3', placeholder: '1, 10, 20', hint: 'Virgülle ayırın' }) +
      '<div class="col-md-6"><label class="form-label">Logo</label><input class="form-control" type="file" accept="image/png,image/jpeg,image/svg+xml" data-logo><input type="hidden" name="logo"><div class="form-hint">PNG / JPEG / SVG, 300 KB altı. Etiket şablonlarında kullanılabilir.</div></div>' +
      '<div class="col-md-6 d-flex align-items-end" data-logo-prev></div>' +
      taxFields() + contactFields() +
      (upper ? section('Lisans limitleri', 'ti-license') +
        field('max_branches', 'Şube Limiti', { type: 'number', min: 0, col: 'col-md-4', hint: 'Boş = limitsiz' }) +
        field('max_gateways', 'Gateway Limiti', { type: 'number', min: 0, col: 'col-md-4', hint: 'Boş = limitsiz' }) +
        field('max_devices', 'Etiket Limiti', { type: 'number', min: 0, col: 'col-md-4', hint: 'Boş = limitsiz' }) : '') +
      (isNew ? section('İlk şube', 'ti-building') + field('firstBranch', 'İlk şube adı', { col: 'col-md-6', placeholder: 'Merkez Mağaza', hint: 'Boş bırakılabilir; şubeleri sonra da ekleyebilirsiniz.' }) : '') +
      section('Not', 'ti-note') + field('notes', 'Dahili not', { textarea: true, col: 'col-12', max: 2000 }) +
      '</div>' + (isNew ? adminSection('Firma Yöneticisi') : '');
    var el = formModal('tenantModal', isNew ? '<i class="ti ti-building-skyscraper me-2"></i>Yeni Müşteri Firma' : '<i class="ti ti-pencil me-2"></i>Firma Bilgileri', html, 'modal-xl');
    var form = el.querySelector('form');
    if (isNew && ctx.dealers) App.fillSelect(form.querySelector('[name=dealerId]'), ctx.dealers, 'Bayi seçin');
    if (tenant) App.fillForm(form, Object.assign({}, tenant, { vat_rates: (tenant.vat_rates || []).join(', ') }));
    var prev = form.querySelector('[data-logo-prev]');
    var showLogo = function (src) { prev.innerHTML = src ? '<img src="' + e(src) + '" style="max-height:48px;max-width:160px;background:#fff;padding:4px;border-radius:6px">' : ''; };
    showLogo(tenant && tenant.logo);
    form.querySelector('[data-logo]').onchange = function () {
      var f = this.files[0];
      if (!f) return;
      if (f.size > 300 * 1024) { App.toast('Logo 300 KB altında olmalı.', 'danger'); this.value = ''; return; }
      var r = new FileReader();
      r.onload = function () { form.querySelector('[name=logo]').value = r.result; showLogo(r.result); };
      r.readAsDataURL(f);
    };
    if (isNew) wireAdmin(form);
    return runModal(el, function (data) {
      var admin = isNew ? readAdmin(data, 'Firma yöneticisi') : null;
      var body = stripAdmin(nullIfEmpty(data, ['max_branches', 'max_gateways', 'max_devices']));
      if (!body.logo) delete body.logo;
      if (!body.firstBranch) delete body.firstBranch;
      if (admin) body.admin = admin;
      return App.apiRequest('POST', isNew ? '/api/tenants' : '/api/tenants/' + tenant.id, body).then(function (r) {
        App.toast(isNew ? r.name + ' firması oluşturuldu' : 'Firma bilgileri kaydedildi.');
        adminAfter(r, admin, 'Firma yöneticisi');
        return r;
      });
    });
  }

  // ---- Sube ----
  // ctx: { tenants: [...] (firma secimi), tenantId: sabit firma, regions: [...] }
  function openBranch(branch, ctx) {
    ctx = ctx || {};
    var isNew = !branch;
    var chooseTenant = isNew && !ctx.tenantId && ctx.tenants;
    var s = (branch && branch.settings) || {};
    var html = '<div class="row g-3">' +
      (chooseTenant ? '<div class="col-md-6"><label class="form-label required">Firma</label><select class="form-select" name="tenantId" required></select></div>' : '') +
      '<div class="col-md-6"><label class="form-label">Bölge / grup</label><select class="form-select" name="region_id"></select></div>' +
      field('name', 'Şube Adı', { required: true, max: 120, col: 'col-md-8', placeholder: 'Alsancak Şube' }) +
      field('code', 'Şube Kodu', { max: 20, col: 'col-md-4', mono: true }) +
      field('manager_name', 'Şube Müdürü', { max: 120, col: 'col-md-6' }) +
      field('opening_hours', 'Çalışma Saatleri', { max: 200, col: 'col-md-6', placeholder: 'Hft içi 08:00-22:00, Paz 10:00-20:00' }) +
      section('ERP eşlemesi', 'ti-plug-connected') +
      field('erp_code', 'ERP Şube / Depo Kodu', { max: 40, col: 'col-md-6', mono: true, hint: 'Entegrasyonda şube eşleştirmesi için' }) +
      field('price_list_code', 'Fiyat Listesi Kodu', { max: 40, col: 'col-md-6', mono: true }) +
      contactFields() +
      field('lat', 'Enlem', { col: 'col-md-3', inputmode: 'decimal', placeholder: '38.4237' }) +
      field('lng', 'Boylam', { col: 'col-md-3', inputmode: 'decimal', placeholder: '27.1428' }) +
      '<div class="col-md-6 d-flex align-items-end"><a class="small" href="#" data-map target="_blank"><i class="ti ti-map me-1"></i>Haritada aç</a></div>' +
      section('Şube ayarları', 'ti-adjustments') +
      field('uw_start', 'Gece güncelleme penceresi başlangıcı', { type: 'time', col: 'col-md-3', hint: 'Toplu işler bu aralıkta gider' }) +
      field('uw_end', 'Bitiş', { type: 'time', col: 'col-md-3' }) +
      field('qh_start', 'Sessiz saatler başlangıcı', { type: 'time', col: 'col-md-3', hint: 'Bildirim ve LED kapalı' }) +
      field('qh_end', 'Bitiş', { type: 'time', col: 'col-md-3' }) +
      field('refreshMinutes', 'Etiket yenileme sıklığı (dk)', { type: 'number', min: 1, col: 'col-md-4', hint: 'Etiketlerin uyanma aralığı' }) +
      field('led_color', 'LED rengi', { col: 'col-md-3', select: [['green', 'Yeşil'], ['red', 'Kırmızı'], ['blue', 'Mavi'], ['yellow', 'Sarı'], ['white', 'Beyaz']] }) +
      field('led_pattern', 'LED deseni', { col: 'col-md-3', select: [['blink', 'Yanıp sönen'], ['solid', 'Sabit'], ['fast', 'Hızlı']] }) +
      field('led_seconds', 'LED süresi (sn)', { type: 'number', min: 1, col: 'col-md-2' }) +
      section('Not', 'ti-note') + field('notes', 'Dahili not', { textarea: true, col: 'col-12', max: 2000 }) +
      '</div>';
    var el = formModal('branchModal', isNew ? '<i class="ti ti-building me-2"></i>Yeni Şube' : '<i class="ti ti-pencil me-2"></i>Şube Bilgileri', html, 'modal-xl');
    var form = el.querySelector('form');
    var tenantSel = form.querySelector('[name=tenantId]'), regionSel = form.querySelector('[name=region_id]');
    var loadRegions = function () {
      var tid = ctx.tenantId || (tenantSel && tenantSel.value) || (branch && branch.tenant_id);
      if (!tid) { App.fillSelect(regionSel, [], '(bölge yok)'); return; }
      App.apiRequest('GET', '/api/regions?tenantId=' + tid).then(function (rs) {
        App.fillSelect(regionSel, rs, '(bölge yok)', branch ? branch.region_id : null);
      });
    };
    if (chooseTenant) { App.fillSelect(tenantSel, ctx.tenants, 'Firma seçin'); tenantSel.onchange = loadRegions; }
    loadRegions();
    if (branch) App.fillForm(form, branch);
    App.fillForm(form, {
      uw_start: s.updateWindow && s.updateWindow.start, uw_end: s.updateWindow && s.updateWindow.end,
      qh_start: s.quietHours && s.quietHours.start, qh_end: s.quietHours && s.quietHours.end, refreshMinutes: s.refreshMinutes,
      led_color: (s.led && s.led.color) || 'green', led_pattern: (s.led && s.led.pattern) || 'blink', led_seconds: (s.led && s.led.seconds) || 10
    });
    form.querySelector('[data-map]').onclick = function (ev) {
      var lat = form.querySelector('[name=lat]').value, lng = form.querySelector('[name=lng]').value;
      if (!lat || !lng) { ev.preventDefault(); App.toast('Önce enlem ve boylam girin.', 'warning'); return; }
      this.href = 'https://www.openstreetmap.org/?mlat=' + encodeURIComponent(lat) + '&mlon=' + encodeURIComponent(lng) + '#map=17/' + lat + '/' + lng;
    };
    return runModal(el, function (data) {
      var body = {
        name: data.name, code: data.code, manager_name: data.manager_name, opening_hours: data.opening_hours, erp_code: data.erp_code,
        price_list_code: data.price_list_code, contact_name: data.contact_name, phone: data.phone, email: data.email, address: data.address,
        city: data.city, district: data.district, postal_code: data.postal_code, lat: data.lat, lng: data.lng, notes: data.notes,
        region_id: data.region_id || null,
        settings: {
          updateWindow: { start: data.uw_start, end: data.uw_end }, quietHours: { start: data.qh_start, end: data.qh_end },
          refreshMinutes: data.refreshMinutes || null, led: { color: data.led_color, pattern: data.led_pattern, seconds: data.led_seconds }
        }
      };
      if (isNew) body.tenantId = ctx.tenantId || data.tenantId;
      return App.apiRequest('POST', isNew ? '/api/branches' : '/api/branches/' + branch.id, body).then(function (r) {
        App.toast(isNew ? r.name + ' şubesi oluşturuldu.' : 'Şube bilgileri kaydedildi.');
        return r;
      });
    });
  }

  // ---- Kullanici ----
  function generatePassword() {
    var letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ', digits = '23456789', all = letters + digits;
    var rnd = function (n) { var a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
    var out = [letters[rnd(letters.length)], digits[rnd(digits.length)]];
    while (out.length < 10) out.push(all[rnd(all.length)]);
    for (var i = out.length - 1; i > 0; i--) { var j = rnd(i + 1); var t = out[i]; out[i] = out[j]; out[j] = t; }
    return out.join('');
  }

  // Verilebilir roller: kendi seviyesinden dusuk (veya ayni rol); merkez rolleri sadece super admin.
  function grantableRoles(cat, me) {
    var myRank = (cat.roles.filter(function (r) { return r.code === me.role; })[0] || { rank: 0 }).rank;
    return cat.roles.filter(function (r) {
      if (!r.panelLogin) return false;
      if (me.role === 'super_admin') return true;
      if (r.level === 'central') return false;
      if (me.tenantId && r.level === 'dealer') return false;
      return r.rank < myRank || r.code === me.role;
    });
  }

  // ctx: { dealers, tenants, branches, dealerId (sabit), tenantId (sabit), branchId (sabit) }
  function openUser(user, ctx) {
    ctx = ctx || {};
    var me = window.currentUser;
    return App.roles().then(function (cat) {
      var isNew = !user;
      var roles = grantableRoles(cat, me);
      var byCode = {};
      cat.roles.forEach(function (r) { byCode[r.code] = r; });
      var html = '<div class="row g-3">' +
        '<div class="col-md-6"><label class="form-label required">Ad Soyad</label><input class="form-control" name="fullName" maxlength="120" required></div>' +
        '<div class="col-md-6"><label class="form-label required">E-posta (giriş)</label><input class="form-control" name="email" type="email" maxlength="120" required></div>' +
        '<div class="col-md-6"><label class="form-label">Telefon</label><input class="form-control" name="phone" type="tel" maxlength="40"></div>' +
        '<div class="col-md-6"><label class="form-label">Ünvan / Görev</label><input class="form-control" name="title" maxlength="80" placeholder="Reyon Sorumlusu"></div>' +
        section('Rol ve Kapsam', 'ti-shield') +
        '<div class="col-md-4"><label class="form-label required">Rol</label><select class="form-select" name="role"></select></div>' +
        '<div class="col-md-4 u-dealer"><label class="form-label required">Bayi</label><select class="form-select" name="dealerId"></select></div>' +
        '<div class="col-md-4 u-tenant"><label class="form-label required">Firma</label><select class="form-select" name="tenantId"></select></div>' +
        '<div class="col-md-4 u-branch"><label class="form-label">Şube</label><select class="form-select" name="branchId"></select></div>' +
        '<div class="col-12"><div class="form-hint" data-role-hint></div></div>' +
        '<div class="col-12 u-multi"><label class="form-check form-switch"><input class="form-check-input" type="checkbox" name="multi"><span class="form-check-label">Şube bazlı farklı roller (ör. A şubesinde müdür, B şubesinde denetçi)</span></label>' +
        '<div class="table-responsive mt-2" data-multi-wrap hidden><table class="table table-sm table-vcenter mb-0"><thead><tr><th>Şube</th><th>Bu şubedeki rolü</th></tr></thead><tbody data-multi></tbody></table></div></div>' +
        (isNew ? section('Hesap açma', 'ti-key') +
          '<div class="col-md-5"><label class="form-label">Yöntem</label><select class="form-select" name="mode"><option value="invite">E-postayla davet gönder</option><option value="password">Şifreyi ben belirleyeyim</option></select>' +
          '<div class="form-hint">Davette kullanıcı şifresini kendisi belirler (bağlantı 72 saat geçerli).</div></div>' +
          '<div class="col-md-7 u-pw"><label class="form-label required">Şifre</label><div class="input-group"><input class="form-control mono" name="password" type="text" autocomplete="new-password">' +
          '<button class="btn" type="button" data-gen><i class="ti ti-refresh me-1"></i>Üret</button></div><div class="form-hint">En az 8 karakter, harf ve rakam.</div>' +
          '<label class="form-check mt-2"><input class="form-check-input" type="checkbox" name="mustChangePassword" checked><span class="form-check-label">İlk girişte şifresini değiştirsin</span></label></div>' : '') +
        section('Güvenlik', 'ti-lock') +
        '<div class="col-12"><label class="form-label">İzin verilen IP adresleri</label><input class="form-control mono" name="allowedIps" placeholder="85.105.1.2, 10.0.0.0/8">' +
        '<div class="form-hint">Boş = her yerden giriş. Doluysa kullanıcı sadece bu adreslerden giriş yapabilir.</div></div>' +
        '<div class="col-12"><label class="form-label">Not</label><textarea class="form-control" name="notes" rows="2" maxlength="2000"></textarea></div>' +
        '</div>';
      var el = formModal('userModal', isNew ? '<i class="ti ti-user-plus me-2"></i>Yeni Kullanıcı' : '<i class="ti ti-user-edit me-2"></i>' + e(user.full_name || user.login), html);
      var form = el.querySelector('form');
      var roleSel = form.querySelector('[name=role]'), dealerSel = form.querySelector('[name=dealerId]'), tenantSel = form.querySelector('[name=tenantId]'), branchSel = form.querySelector('[name=branchId]');
      var multi = form.querySelector('[name=multi]');
      App.fillSelect(roleSel, roles.map(function (r) { return { id: r.code, name: r.name + (r.system ? '' : ' (özel)') }; }), null, user ? user.role : (ctx.role || 'operator'));
      if (!roleSel.value && roles.length) roleSel.value = roles[roles.length - 1].code;
      if (App.isCentral(me)) App.fillSelect(dealerSel, ctx.dealers || [], 'Bayi seçin', user ? user.dealer_id : ctx.dealerId);
      var existingRoles = {};
      (user && user.branch_roles || []).forEach(function (r) { existingRoles[r.branchId] = r.role; });
      multi.checked = !!(user && user.branch_roles && user.branch_roles.length);

      var dealerId = function () { return App.isCentral(me) ? (ctx.dealerId || dealerSel.value) : me.dealerId; };
      var tenantId = function () { return me.tenantId || ctx.tenantId || tenantSel.value; };
      var sync = function () {
        var r = byCode[roleSel.value] || {};
        var level = r.level;
        form.querySelector('.u-dealer').hidden = !App.isCentral(me) || level === 'central' || !!ctx.dealerId;
        var needTenant = level === 'tenant' || level === 'branch';
        form.querySelector('.u-tenant').hidden = !needTenant || !!me.tenantId || !!ctx.tenantId;
        if (needTenant && !me.tenantId && !ctx.tenantId) {
          var prevT = tenantSel.value || (user ? user.tenant_id : '');
          App.fillSelect(tenantSel, (ctx.tenants || []).filter(function (t) { return String(t.dealer_id) === String(dealerId()); }), 'Firma seçin', prevT);
        }
        var canBranch = needTenant && !me.branchId && !ctx.branchId;
        form.querySelector('.u-multi').hidden = !canBranch;
        var multiOn = canBranch && multi.checked;
        form.querySelector('.u-branch').hidden = !canBranch || multiOn;
        branchSel.required = level === 'branch' && !multiOn && canBranch;
        form.querySelector('.u-branch .form-label').classList.toggle('required', branchSel.required);
        var tenantBranches = (ctx.branches || []).filter(function (b) { return String(b.tenant_id) === String(tenantId()); });
        if (canBranch && !multiOn) {
          var prev = branchSel.value || (user ? user.branch_id : '');
          App.fillSelect(branchSel, tenantBranches.map(function (b) { return { id: b.id, name: b.name }; }), level === 'branch' ? 'Şube seçin' : '(tüm şubeler)', prev);
        }
        form.querySelector('[data-multi-wrap]').hidden = !multiOn;
        if (multiOn) {
          var subRoles = roles.filter(function (x) { return x.level === 'tenant' || x.level === 'branch'; });
          form.querySelector('[data-multi]').innerHTML = tenantBranches.map(function (b) {
            return '<tr><td>' + e(b.name) + '</td><td><select class="form-select form-select-sm" data-br="' + b.id + '"><option value="">(erişim yok)</option>' +
              subRoles.map(function (x) { return '<option value="' + e(x.code) + '"' + (existingRoles[b.id] === x.code ? ' selected' : '') + '>' + e(x.name) + '</option>'; }).join('') + '</select></td></tr>';
          }).join('') || '<tr><td colspan="2" class="text-secondary">Firmada şube yok.</td></tr>';
          form.querySelectorAll('[data-br]').forEach(function (s) { s.onchange = function () { existingRoles[s.dataset.br] = s.value; }; });
        }
        form.querySelector('[data-role-hint]').textContent = (r.description || '') + (r.levelLabel ? ' · Seviye: ' + r.levelLabel : '');
      };
      roleSel.onchange = sync; multi.onchange = sync;
      dealerSel.onchange = function () { tenantSel.value = ''; branchSel.value = ''; sync(); };
      tenantSel.onchange = function () { branchSel.value = ''; existingRoles = {}; sync(); };
      if (user) App.fillForm(form, { fullName: user.full_name, email: user.email, phone: user.phone, title: user.title, notes: user.notes, allowedIps: user.allowed_ips });
      if (user) tenantSel.value = user.tenant_id || '';
      sync();
      if (isNew) {
        var mode = form.querySelector('[name=mode]');
        var syncMode = function () { form.querySelector('.u-pw').hidden = mode.value !== 'password'; };
        mode.onchange = syncMode; syncMode();
        form.querySelector('[data-gen]').onclick = function () { form.querySelector('[name=password]').value = generatePassword(); };
      }
      var self = user && user.id === me.id;
      if (self) form.querySelectorAll('[name=role],[name=dealerId],[name=tenantId],[name=branchId],[name=multi]').forEach(function (x) { x.disabled = true; });

      return runModal(el, function (data) {
        var body = { fullName: data.fullName, email: data.email, phone: data.phone, title: data.title, notes: data.notes, allowedIps: data.allowedIps };
        if (!self) {
          body.role = data.role;
          if (App.isCentral(me)) body.dealerId = ctx.dealerId || data.dealerId || null;
          var lvl = (byCode[data.role] || {}).level;
          if ((lvl === 'tenant' || lvl === 'branch') && !me.tenantId) body.tenantId = ctx.tenantId || data.tenantId || null;
          var multiOn = !form.querySelector('.u-multi').hidden && multi.checked;
          if (multiOn) {
            body.branchId = null;
            body.branchRoles = Object.keys(existingRoles).filter(function (k) { return existingRoles[k]; }).map(function (k) { return { branchId: Number(k), role: existingRoles[k] }; });
            if (!body.branchRoles.length) throw new Error('En az bir şube için rol seçin.');
          } else {
            body.branchRoles = [];
            body.branchId = ctx.branchId || (form.querySelector('.u-branch').hidden ? null : (data.branchId || null));
          }
        }
        if (isNew) {
          if (data.mode === 'invite') body.invite = true;
          else { body.password = data.password; body.mustChangePassword = !!data.mustChangePassword; if (!body.password) throw new Error('Şifre girin veya davet seçin.'); }
        }
        return App.apiRequest('POST', isNew ? '/api/users' : '/api/users/' + user.id, body).then(function (r) {
          if (isNew && body.invite) r._after = function () { App.secret('Davet gönderildi', [{ label: 'E-posta', value: body.email }, { label: 'Davet bağlantısı (e-posta gitmezse iletin)', value: r.inviteLink || '' }]); };
          else if (isNew) r._after = function () { App.secret('Kullanıcı oluşturuldu', [{ label: 'E-posta', value: body.email }, { label: 'Şifre', value: body.password }]); };
          else App.toast('Kullanıcı güncellendi.');
          return r;
        });
      });
    });
  }

  // Sifre sifirlama: yonetici yeni sifre belirler, uretir veya sifirlama baglantisi gonderir.
  function resetPassword(user) {
    var pw = generatePassword();
    var html = '<p class="text-secondary">' + e(user.full_name || user.login) + ' için şifre sıfırlama. Açık oturumları kapatılır.</p>' +
      '<div class="mb-2"><label class="form-check"><input class="form-check-input" type="radio" name="rmode" value="link" checked><span class="form-check-label">Kullanıcıya e-postayla sıfırlama bağlantısı gönder</span></label>' +
      '<label class="form-check"><input class="form-check-input" type="radio" name="rmode" value="pw"><span class="form-check-label">Yeni şifreyi ben belirleyeyim</span></label></div>' +
      '<div data-pw hidden><div class="input-group mb-2"><input class="form-control mono" type="text" value="' + pw + '">' +
      '<button class="btn" type="button" data-gen><i class="ti ti-refresh"></i></button></div>' +
      '<label class="form-check"><input class="form-check-input" type="checkbox" data-must checked><span class="form-check-label">İlk girişte şifresini değiştirsin</span></label></div>';
    var p = App.dialog({
      title: 'Şifre Sıfırla', okText: 'Uygula', html: html,
      onOk: function (body) {
        var mode = body.querySelector('[name=rmode]:checked').value;
        if (mode === 'link') {
          return App.apiRequest('POST', '/api/users/' + user.id + '/password', { sendLink: true })
            .then(function (r) { return { link: r.resetLink }; })
            .catch(function (err) { App.toast(err.message, 'danger'); return false; });
        }
        var val = body.querySelector('[data-pw] input[type=text]').value, must = body.querySelector('[data-must]').checked;
        return App.apiRequest('POST', '/api/users/' + user.id + '/password', { password: val, mustChangePassword: must })
          .then(function () { return { pw: val }; })
          .catch(function (err) { App.toast(err.message, 'danger'); return false; });
      }
    });
    // Pencere govdesi dialog() icinde senkron olusturuldu; dugmeler hemen baglanabilir.
    var modalBody = document.querySelector('.modal .modal-body [data-pw]');
    if (modalBody) {
      var root = modalBody.closest('.modal-body');
      root.querySelectorAll('[name=rmode]').forEach(function (r) { r.onchange = function () { root.querySelector('[data-pw]').hidden = root.querySelector('[name=rmode]:checked').value !== 'pw'; }; });
      root.querySelector('[data-gen]').onclick = function () { root.querySelector('[data-pw] input[type=text]').value = generatePassword(); };
    }
    return p.then(function (r) {
      if (r && r.pw) App.secret('Yeni şifre', [{ label: 'E-posta', value: user.email || user.login }, { label: 'Şifre', value: r.pw }]);
      if (r && r.link) App.secret('Sıfırlama bağlantısı gönderildi', [{ label: 'E-posta', value: user.email }, { label: 'Bağlantı (e-posta gitmezse iletin)', value: r.link }]);
      return r;
    });
  }

  window.OrgForms = {
    openDealer: openDealer, openTenant: openTenant, openBranch: openBranch, openUser: openUser, resetPassword: resetPassword,
    generatePassword: generatePassword, formModal: formModal, runModal: runModal, field: field, section: section
  };
})();
