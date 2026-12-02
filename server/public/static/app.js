// Tum panel sayfalarinda ortak: yardimcilar, API istemcisi, bildirimler,
// onay/giris pencereleri, sol menu + ust bar (role gore) ve tema.
(function () {
  'use strict';

  // ---------- Yardimcilar ----------
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function formatDate(iso) {
    if (!iso) return '-';
    return new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function formatRelative(iso) {
    if (!iso) return '-';
    var sec = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (sec < 45) return 'az önce';
    if (sec < 3600) return Math.round(sec / 60) + ' dk önce';
    if (sec < 86400) return Math.round(sec / 3600) + ' sa önce';
    if (sec < 86400 * 30) return Math.round(sec / 86400) + ' gün önce';
    return formatDate(iso);
  }
  // Gelecekteki zaman: "5 dk sonra", gecmisse "simdi"
  function formatUntil(iso) {
    if (!iso) return '-';
    var sec = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
    if (sec < 45) return 'şimdi';
    if (sec < 3600) return Math.round(sec / 60) + ' dk sonra';
    if (sec < 86400) return Math.round(sec / 3600) + ' sa sonra';
    return Math.round(sec / 86400) + ' gün sonra';
  }
  function formatDuration(seconds) {
    if (seconds == null) return '-';
    var d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60);
    if (d > 0) return d + 'g ' + h + 'sa';
    if (h > 0) return h + 'sa ' + m + 'dk';
    return m + 'dk';
  }
  function qs(name) { return new URLSearchParams(location.search).get(name); }
  function $(id) { return document.getElementById(id); }

  // JSON govdeli istek; hata durumunda sunucunun dondugu metni firlatir.
  function apiRequest(method, url, body) {
    var opts = { method: method, headers: {} };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then(function (r) {
      if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search); throw new Error('Giriş yapmalısınız.'); }
      var ct = r.headers.get('content-type') || '';
      var p = ct.indexOf('application/json') !== -1 ? r.json() : r.text();
      return p.then(function (data) {
        if (!r.ok) {
          var msg = typeof data === 'string' ? data : 'HATA';
          if (r.status === 403 && msg.indexOf('sifrenizi degistirmelisiniz') !== -1) location.href = '/change-password';
          if (r.status === 403 && msg.indexOf('iki adimli dogrulamayi kurmalisiniz') !== -1) location.href = '/setup-2fa';
          throw new Error(msg.replace(/^HATA:\s*/, ''));
        }
        return data;
      });
    });
  }

  // Select kutusunu doldurur: items [{id, name}], ilk secenek (bos) istege bagli.
  function fillSelect(sel, items, emptyLabel, selected) {
    if (typeof sel === 'string') sel = $(sel);
    var html = emptyLabel !== null && emptyLabel !== undefined ? '<option value="">' + escapeHtml(emptyLabel) + '</option>' : '';
    html += items.map(function (i) { return '<option value="' + escapeHtml(i.id) + '">' + escapeHtml(i.name) + '</option>'; }).join('');
    sel.innerHTML = html;
    if (selected !== null && selected !== undefined) sel.value = String(selected);
  }

  // Form alanlarini nesneye / nesneden (name="..." ile).
  function formData(form) {
    var out = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || el.disabled) return;
      if (el.type === 'checkbox') out[el.name] = el.checked;
      else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
      else out[el.name] = el.value;
    });
    return out;
  }
  function fillForm(form, data) {
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || !(el.name in data)) return;
      var v = data[el.name];
      if (el.type === 'checkbox') el.checked = !!v;
      else el.value = v == null ? '' : v;
    });
  }

  // ---------- Etiketler ----------
  var STATUS_LABELS = { pending: 'Beklemede', registered: 'Kayıtlı', awaiting: 'Bağlantı Bekleniyor', active: 'Aktif', offline: 'Offline', error: 'Hata', disabled: 'Devre Dışı' };
  var ROLE_LABELS = {
    super_admin: 'Süper Admin', support: 'Merkez Destek', dealer_admin: 'Bayi Yöneticisi', dealer_technician: 'Bayi Teknisyeni',
    tenant_admin: 'Firma Yöneticisi', price_manager: 'Fiyat / Kategori Yöneticisi', branch_admin: 'Şube Müdürü', operator: 'Reyon Personeli',
    auditor: 'Salt Okunur / Denetçi', api_user: 'API Kullanıcısı'
  };
  var ROLE_COLORS = {
    super_admin: 'purple', support: 'indigo', dealer_admin: 'blue', dealer_technician: 'azure', tenant_admin: 'teal',
    price_manager: 'orange', branch_admin: 'cyan', operator: 'secondary', auditor: 'lime', api_user: 'gray'
  };
  var AUDIT_LABELS = {
    'label.send': 'Etiket gönderimi', 'user.login': 'Giriş', 'user.login_failed': 'Hatalı giriş', 'user.locked': 'Hesap kilitlendi',
    'user.created': 'Kullanıcı eklendi', 'user.updated': 'Kullanıcı güncellendi', 'user.deleted': 'Kullanıcı silindi',
    'user.activated': 'Kullanıcı aktif edildi', 'user.deactivated': 'Kullanıcı pasif edildi', 'user.unlocked': 'Hesap kilidi açıldı',
    'user.password_reset': 'Şifre sıfırlandı', 'user.password_changed': 'Şifre değiştirildi', 'user.profile_updated': 'Profil güncellendi',
    'user.sessions_revoked': 'Oturumlar kapatıldı',
    'dealer.created': 'Bayi oluşturuldu', 'dealer.updated': 'Bayi güncellendi', 'dealer.activated': 'Bayi aktif edildi', 'dealer.deactivated': 'Bayi pasif edildi',
    'branch.created': 'Şube oluşturuldu', 'branch.updated': 'Şube güncellendi', 'branch.deleted': 'Şube silindi',
    'gateway.first_seen': 'Yeni gateway bağlandı', 'gateway.registered': 'Gateway kaydedildi', 'gateway.claim_code_renewed': 'Sahiplenme kodu yenilendi',
    'gateway.claimed': 'Gateway sahiplenildi', 'gateway.claim_failed': 'Hatalı sahiplenme denemesi', 'gateway.assigned': 'Gateway atandı',
    'gateway.activated': 'Gateway aktif oldu', 'gateway.renamed': 'Gateway adı değişti', 'gateway.updated': 'Gateway güncellendi',
    'gateway.disabled': 'Gateway devre dışı', 'gateway.enabled': 'Gateway etkinleştirildi', 'gateway.key_reset': 'Gateway anahtarı sıfırlandı',
    'gateway.command': 'Gateway komutu', 'gateway.deleted': 'Gateway silindi', 'gateway.devices_moved': 'Cihazlar taşındı',
    'device.created': 'Cihaz eklendi', 'device.imported': 'Toplu cihaz ekleme', 'device.updated': 'Cihaz güncellendi', 'device.deleted': 'Cihaz silindi',
    'device.bulk_assign': 'Toplu cihaz atama', 'device.bulk_disable': 'Toplu devre dışı', 'device.bulk_enable': 'Toplu etkinleştirme', 'device.bulk_delete': 'Toplu cihaz silme',
    'inventory.imported': 'Havuza seri no eklendi', 'inventory.allocated': 'Seri no tahsis edildi', 'inventory.unallocated': 'Seri no tahsisi kaldırıldı', 'inventory.deleted': 'Havuzdan seri no silindi',
    'settings.updated': 'Ayarlar güncellendi',
    'product.created': 'Ürün eklendi', 'product.updated': 'Ürün güncellendi', 'product.deleted': 'Ürün silindi', 'product.imported': 'Toplu ürün aktarımı',
    'device.product': 'Etiket ürün eşleştirmesi',
    'design.created': 'Tasarım oluşturuldu', 'design.updated': 'Tasarım kaydedildi', 'design.deleted': 'Tasarım silindi', 'design.restored': 'Tasarım sürümü geri yüklendi',
    'screen_model.created': 'Ekran modeli eklendi', 'screen_model.updated': 'Ekran modeli güncellendi',
    'update.batch_cancelled': 'Toplu iş iptal edildi', 'update.batch_retried': 'Toplu iş tekrar denendi', 'update.job_cancelled': 'Güncelleme iptal edildi',
    'tenant.created': 'Firma açıldı', 'tenant.updated': 'Firma güncellendi', 'tenant.deleted': 'Firma silindi',
    'tenant.activated': 'Firma aktif edildi', 'tenant.deactivated': 'Firma pasif edildi',
    'tenant.support_access_granted': 'Destek erişimine onay verildi', 'tenant.support_access_revoked': 'Destek erişimi onayı kaldırıldı',
    'region.created': 'Bölge eklendi', 'region.updated': 'Bölge güncellendi', 'region.deleted': 'Bölge silindi',
    'zone.created': 'Reyon/raf eklendi', 'zone.deleted': 'Reyon/raf silindi',
    'role.created': 'Özel rol oluşturuldu', 'role.updated': 'Özel rol güncellendi', 'role.deleted': 'Özel rol silindi',
    'apikey.created': 'API anahtarı oluşturuldu', 'apikey.updated': 'API anahtarı güncellendi', 'apikey.revoked': 'API anahtarı iptal edildi',
    'apikey.enabled': 'API anahtarı etkinleştirildi', 'apikey.rotated': 'API anahtarı yenilendi', 'apikey.deleted': 'API anahtarı silindi',
    'impersonation.started': 'Müşteri olarak giriş başladı', 'impersonation.stopped': 'Müşteri olarak giriş bitti',
    'user.2fa_enabled': '2FA açıldı', 'user.2fa_disabled': '2FA kapatıldı', 'user.2fa_failed': 'Hatalı 2FA kodu', 'user.2fa_reset': '2FA sıfırlandı',
    'user.2fa_recovery_used': 'Kurtarma kodu kullanıldı', 'user.invited': 'Davet gönderildi', 'user.invite_accepted': 'Davet kabul edildi',
    'user.password_reset_requested': 'Şifre sıfırlama istendi', 'user.password_reset_done': 'Şifre sıfırlama tamamlandı',
    'device.template': 'Etikete özel şablon', 'device.bulk_unbind': 'Toplu eşleşme kaldırma', 'device.bulk_move': 'Toplu şubeye taşıma',
    'design.default_set': 'Ekran varsayılan şablonu',
    'price.changed': 'Fiyat değişti (seviye)', 'price.bulk_changed': 'Toplu fiyat değişimi', 'price.approved': 'Fiyat değişimi onaylandı', 'price.rejected': 'Fiyat değişimi reddedildi',
    'product.exported': 'Ürünler dışa aktarıldı', 'product.images': 'Toplu ürün görseli', 'product.field_defined': 'Özel alan tanımlandı',
    'product.bulk_activate': 'Toplu aktif', 'product.bulk_deactivate': 'Toplu pasif', 'product.bulk_sale_closed': 'Toplu satışa kapatma', 'product.bulk_removed': 'Toplu raftan kaldırma',
    'product.bulk_set_category': 'Toplu kategori', 'product.bulk_set_department': 'Toplu reyon', 'product.bulk_set_template': 'Toplu şablon', 'product.bulk_refresh': 'Toplu etiket yenileme',
    'product.bulk_unbind': 'Toplu eşleşme kaldırma', 'product.bulk_delete': 'Toplu ürün silme', 'fx.updated': 'Döviz kuru güncellendi',
    'device.command': 'Etiket komutu', 'device.roamed': 'Etiket komşu gateway\'e geçti (dolaşım)', 'device.slots': 'Etiket ürün yerleri',
    'device.pages': 'Etiket sayfa şablonları', 'device.rma_opened': 'Arıza kaydı (RMA) açıldı', 'device.rma_updated': 'RMA güncellendi',
    'device.bulk_resend': 'Toplu yeniden gönderim', 'device.bulk_roam_on': 'Toplu dolaşım açma', 'device.bulk_roam_off': 'Toplu dolaşım kapatma',
    'gateway.config': 'Gateway ağ / kanal ayarı', 'gateway.channel_plan': 'Kanal planı uygulandı', 'gateway.logs': 'Gateway logları alındı',
    'gateway.diag': 'Gateway teşhisi', 'gateway.replaced': 'Gateway değiştirildi', 'branch.floorplan': 'Kroki güncellendi',
    'firmware.uploaded': 'Firmware yüklendi', 'firmware.status': 'Firmware durumu değişti', 'firmware.deleted': 'Firmware silindi',
    'firmware.rollout_started': 'Firmware dağıtımı başladı', 'firmware.rollout_advance': 'Dağıtım ilerletildi', 'firmware.rollout_pause': 'Dağıtım duraklatıldı',
    'firmware.rollout_resume': 'Dağıtım devam etti', 'firmware.rollout_cancel': 'Dağıtım iptal edildi', 'firmware.rollout_retry': 'Dağıtım yeniden denendi',
    'firmware.rollout_rollback': 'Firmware geri alındı', 'firmware.rollout_paused': 'Dağıtım otomatik durdu (hata oranı)',
    'integration.run': 'ERP eşitlemesi çalıştı', 'integration.created': 'ERP bağlayıcısı eklendi', 'integration.updated': 'ERP bağlayıcısı güncellendi',
    'integration.deleted': 'ERP bağlayıcısı silindi', 'stock.adjusted': 'Stok elle düzeltildi', 'demo.created': 'Demo kuruldu', 'demo.removed': 'Demo kaldırıldı'
  };
  function formatNumber(n, digits) {
    if (n == null || n === '') return '-';
    return Number(n).toLocaleString('tr-TR', { maximumFractionDigits: digits == null ? 0 : digits });
  }
  function formatMoney(n) {
    if (n == null) return '-';
    var v = Number(n);
    if (Math.abs(v) >= 1e6) return '₺' + (v / 1e6).toLocaleString('tr-TR', { maximumFractionDigits: 2 }) + ' mn';
    return '₺' + v.toLocaleString('tr-TR', { maximumFractionDigits: 0 });
  }
  var JOB_STATUS = {
    queued: ['Bekliyor', 'yellow', 'ti-clock'], sending: ['Gönderiliyor', 'blue', 'ti-loader-2'], received: ['Gateway aldı', 'cyan', 'ti-router'],
    success: ['Başarılı', 'green', 'ti-circle-check'], unreachable: ['Cihaz ulaşılamıyor', 'orange', 'ti-antenna-bars-off'],
    failed: ['Hata', 'red', 'ti-circle-x'], cancelled: ['İptal', 'secondary', 'ti-ban'], expired: ['Süresi doldu', 'secondary', 'ti-hourglass-off']
  };
  function jobBadge(status) {
    var s = JOB_STATUS[status] || [status, 'secondary', 'ti-point'];
    return '<span class="badge bg-' + s[1] + '-lt"><i class="ti ' + s[2] + ' me-1"></i>' + escapeHtml(s[0]) + '</span>';
  }
  // Toplu is ilerleme cubugu: counts {total, success, unreachable, failed, cancelled, sending, queued}
  function batchProgress(c, height) {
    var t = c.total || 1;
    var seg = function (n, color, title) { return n ? '<div class="progress-bar bg-' + color + '" style="width:' + (n * 100 / t) + '%" title="' + title + ': ' + n + '"></div>' : ''; };
    return '<div class="progress progress-separated" style="height:' + (height || '.55rem') + '">' +
      seg(c.success, 'green', 'Başarılı') + seg(c.unreachable, 'orange', 'Ulaşılamıyor') + seg(c.failed, 'red', 'Hata') +
      seg(c.cancelled, 'secondary', 'İptal') + seg(c.sending, 'blue', 'Gönderiliyor') + '</div>';
  }
  function statusBadge(status, label) {
    return '<span class="badge st st-' + escapeHtml(status) + '"><span class="status-dot"></span>' + escapeHtml(label || STATUS_LABELS[status] || status) + '</span>';
  }
  // label: sunucudan gelen rol adi (ozel roller icin), yoksa sabit tablodan.
  function roleBadge(role, label) {
    var custom = /^c_\d+$/.test(role || '');
    return '<span class="badge bg-' + (ROLE_COLORS[role] || (custom ? 'pink' : 'secondary')) + '-lt">' + (custom ? '<i class="ti ti-adjustments me-1"></i>' : '') +
      escapeHtml(label || ROLE_LABELS[role] || role) + '</span>';
  }
  // Rol ve izin katalogu (/api/roles) - sayfa basina bir kez yuklenir.
  var rolesPromise = null;
  function roles() {
    if (!rolesPromise) rolesPromise = apiRequest('GET', '/api/roles');
    return rolesPromise;
  }
  function isCentral(me) { return (me || window.currentUser || {}).level === 'central'; }
  // Firma + sube birlesik secim listesi: "t:<id>" firma geneli, "b:<id>" sube.
  function placementOptions(tenants, branches, dealerId) {
    var out = [];
    (tenants || []).filter(function (t) { return !dealerId || String(t.dealer_id) === String(dealerId); }).forEach(function (t) {
      out.push({ id: 't:' + t.id, name: t.name + ' (firma geneli)' });
      (branches || []).filter(function (b) { return String(b.tenant_id) === String(t.id); }).forEach(function (b) {
        out.push({ id: 'b:' + b.id, name: t.name + ' / ' + b.name });
      });
    });
    return out;
  }
  function parsePlacement(v) {
    var m = /^([tb]):(\d+)$/.exec(String(v || ''));
    if (!m) return { tenantId: null, branchId: null };
    return m[1] === 't' ? { tenantId: Number(m[2]), branchId: null } : { tenantId: undefined, branchId: Number(m[2]) };
  }
  function placementValue(tenantId, branchId) { return branchId ? 'b:' + branchId : tenantId ? 't:' + tenantId : ''; }
  function activeBadge(active, onText, offText) {
    return active ? '<span class="badge bg-green-lt">' + (onText || 'Aktif') + '</span>' : '<span class="badge bg-secondary-lt">' + (offText || 'Pasif') + '</span>';
  }

  // ---------- Bildirim, onay, giris pencereleri ----------
  function toast(message, type) {
    var stack = $('toast-stack');
    if (!stack) { stack = document.createElement('div'); stack.id = 'toast-stack'; document.body.appendChild(stack); }
    var icons = { success: 'ti-circle-check', danger: 'ti-alert-triangle', warning: 'ti-alert-circle', info: 'ti-info-circle' };
    type = type || 'success';
    var el = document.createElement('div');
    el.className = 'alert alert-' + type + ' alert-dismissible shadow mb-0';
    el.setAttribute('role', 'alert');
    el.innerHTML = '<div class="d-flex"><i class="ti ' + (icons[type] || icons.info) + ' me-2 fs-2"></i><div class="text-pre">' + escapeHtml(message) + '</div></div>' +
      '<a class="btn-close" aria-label="Kapat"></a>';
    el.querySelector('.btn-close').addEventListener('click', function () { el.remove(); });
    stack.appendChild(el);
    setTimeout(function () { el.remove(); }, type === 'danger' ? 9000 : 4500);
  }

  var dialogEl = null;
  function dialog(opts) {
    // opts: {title, html, okText, cancelText, danger, onOk(bodyEl) -> value|false|Promise}
    return new Promise(function (resolve) {
      if (!dialogEl) {
        dialogEl = document.createElement('div');
        dialogEl.className = 'modal modal-blur fade';
        dialogEl.tabIndex = -1;
        dialogEl.innerHTML = '<div class="modal-dialog modal-dialog-centered" role="document"><div class="modal-content">' +
          '<div class="modal-status"></div><div class="modal-header"><h5 class="modal-title"></h5><button type="button" class="btn-close" data-bs-dismiss="modal"></button></div>' +
          '<form><div class="modal-body"></div><div class="modal-footer"><button type="button" class="btn btn-link link-secondary me-auto" data-bs-dismiss="modal"></button>' +
          '<button type="submit" class="btn"></button></div></form></div></div>';
        document.body.appendChild(dialogEl);
      }
      var modal = tabler.Modal.getOrCreateInstance(dialogEl);
      var done = false, result = null;
      dialogEl.querySelector('.modal-dialog').className = 'modal-dialog modal-dialog-centered modal-dialog-scrollable ' + (opts.size || '');
      dialogEl.querySelector('.modal-status').className = 'modal-status ' + (opts.danger ? 'bg-danger' : 'bg-primary');
      dialogEl.querySelector('.modal-title').textContent = opts.title || '';
      dialogEl.querySelector('.modal-body').innerHTML = opts.html || '';
      dialogEl.querySelector('.modal-footer [data-bs-dismiss]').textContent = opts.cancelText || 'Vazgeç';
      dialogEl.querySelector('.modal-footer [data-bs-dismiss]').hidden = !!opts.noCancel;
      var ok = dialogEl.querySelector('.modal-footer [type=submit]');
      ok.className = 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary');
      ok.textContent = opts.okText || 'Tamam';
      var form = dialogEl.querySelector('form');
      form.onsubmit = function (e) {
        e.preventDefault();
        var v = opts.onOk ? opts.onOk(dialogEl.querySelector('.modal-body')) : true;
        Promise.resolve(v).then(function (val) {
          if (val === false) return;
          done = true; result = val; modal.hide();
        });
      };
      // Sonuc pencere tamamen kapaninca doner - ardindan acilacak pencere cakismasin.
      dialogEl.addEventListener('hidden.bs.modal', function onHide() {
        dialogEl.removeEventListener('hidden.bs.modal', onHide);
        resolve(done ? result : null);
      });
      dialogEl.addEventListener('shown.bs.modal', function onShown() {
        dialogEl.removeEventListener('shown.bs.modal', onShown);
        var f = dialogEl.querySelector('.modal-body input, .modal-body select, .modal-body textarea');
        if (f) f.focus(); else ok.focus();
      });
      modal.show();
    });
  }
  function confirmDialog(text, opts) {
    opts = opts || {};
    return dialog({
      title: opts.title || 'Emin misiniz?', danger: !!opts.danger, okText: opts.okText || 'Evet, devam et',
      html: '<div class="text-pre">' + escapeHtml(text) + '</div>', onOk: function () { return true; }
    }).then(function (v) { return v === true; });
  }
  function promptDialog(title, label, value, opts) {
    opts = opts || {};
    return dialog({
      title: title, okText: opts.okText || 'Kaydet',
      html: '<label class="form-label">' + escapeHtml(label) + '</label><input class="form-control" type="' + (opts.type || 'text') + '" value="' + escapeHtml(value || '') + '"' + (opts.required === false ? '' : ' required') + '>' +
        (opts.hint ? '<div class="form-hint mt-2">' + escapeHtml(opts.hint) + '</div>' : ''),
      onOk: function (body) { return body.querySelector('input').value.trim(); }
    });
  }
  // Tek seferlik gosterilen sifre vb. bilgiler icin (kopyalama butonlu).
  function secretDialog(title, lines) {
    var html = '<div class="alert alert-warning mb-3"><i class="ti ti-alert-triangle me-1"></i>Bu bilgi bir daha gösterilmeyecek. Kopyalayıp kullanıcıya güvenli şekilde iletin.</div>' +
      lines.map(function (l) {
        return '<label class="form-label">' + escapeHtml(l.label) + '</label><div class="input-group mb-2"><input class="form-control mono" readonly value="' + escapeHtml(l.value) + '">' +
          '<button class="btn" type="button" data-copy="' + escapeHtml(l.value) + '"><i class="ti ti-copy"></i></button></div>';
      }).join('');
    var p = dialog({ title: title, html: html, okText: 'Tamam', cancelText: 'Kapat', onOk: function () { return true; } });
    setTimeout(function () {
      document.querySelectorAll('[data-copy]').forEach(function (b) {
        b.onclick = function () { copyText(b.getAttribute('data-copy')); };
      });
    }, 50);
    return p;
  }
  function copyText(text) {
    var done = function () { toast('Panoya kopyalandı.', 'info'); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done);
    else {
      var ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (e) {}
      ta.remove();
    }
  }
  function showModal(id) { tabler.Modal.getOrCreateInstance($(id)).show(); }
  function hideModal(id) { tabler.Modal.getOrCreateInstance($(id)).hide(); }
  function setBusy(btn, busy) {
    if (!btn) return;
    btn.disabled = !!busy;
    btn.classList.toggle('btn-loading', !!busy);
  }
  // Satir ici uyari kutusu (kalici mesajlar icin).
  function showMsg(id, ok, text) {
    var el = $(id);
    if (!el) return;
    el.className = 'alert ' + (ok ? 'alert-success' : 'alert-danger') + ' text-pre mt-3';
    el.textContent = text;
    el.hidden = false;
  }
  function hideMsg(id) { var el = $(id); if (el) el.hidden = true; }
  function emptyRow(cols, text, icon) {
    return '<tr><td colspan="' + cols + '"><div class="empty py-4"><div class="empty-icon"><i class="ti ' + (icon || 'ti-mood-empty') + ' fs-1"></i></div><p class="empty-title h4">' + escapeHtml(text) + '</p></div></td></tr>';
  }

  // ---------- Tema ----------
  function setTheme(t) {
    document.documentElement.setAttribute('data-bs-theme', t);
    try { localStorage.setItem('epaper-theme', t); } catch (e) {}
    document.querySelectorAll('[data-theme-toggle] .ti').forEach(function (i) { i.className = 'ti ' + (t === 'dark' ? 'ti-sun' : 'ti-moon'); });
    try { document.dispatchEvent(new CustomEvent('themechange', { detail: t })); } catch (e) {}
  }

  // ---------- Grafikler (Chart.js, ilk kullanimda yuklenir) ----------
  // App.chart(canvasVeyaId, config) -> Promise<Chart>. Renkler temadan gelir;
  // tema degisince grafik ayni config fonksiyonuyla yeniden cizilir.
  // config bir fonksiyon olabilir: function (renkler) { return {type, data, options}; }
  var chartLib = null;
  var charts = [];
  function loadChartLib() {
    if (window.Chart) return Promise.resolve(window.Chart);
    if (chartLib) return chartLib;
    chartLib = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = '/vendor/chartjs/chart.umd.js';
      s.onload = function () { resolve(window.Chart); };
      s.onerror = function () { chartLib = null; reject(new Error('Grafik kütüphanesi yüklenemedi')); };
      document.head.appendChild(s);
    });
    return chartLib;
  }
  function chartColors() {
    var cs = getComputedStyle(document.documentElement);
    var v = function (n) { return cs.getPropertyValue(n).trim(); };
    return {
      fg: v('--foreground'), muted: v('--muted-fg'), border: v('--border'), card: v('--card'), bg: v('--muted'),
      c1: v('--chart-1'), c2: v('--chart-2'), c3: v('--chart-3'), c4: v('--chart-4'), c5: v('--chart-5'), c6: v('--chart-6'),
      ok: v('--ok'), warn: v('--warn'), bad: v('--bad'), info: v('--info'), primary: v('--primary'),
      dark: document.documentElement.getAttribute('data-bs-theme') === 'dark'
    };
  }
  // Renge saydamlik ekle (#rrggbb -> rgba)
  function alpha(hex, a) {
    var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex).trim());
    if (!m) return hex;
    return 'rgba(' + parseInt(m[1], 16) + ',' + parseInt(m[2], 16) + ',' + parseInt(m[3], 16) + ',' + a + ')';
  }
  function chartDefaults(Chart, col) {
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.font.size = 11;
    Chart.defaults.color = col.muted;
    Chart.defaults.borderColor = col.border;
    Chart.defaults.plugins.legend.display = false;
    Chart.defaults.plugins.tooltip.backgroundColor = col.card;
    Chart.defaults.plugins.tooltip.titleColor = col.fg;
    Chart.defaults.plugins.tooltip.bodyColor = col.fg;
    Chart.defaults.plugins.tooltip.borderColor = col.border;
    Chart.defaults.plugins.tooltip.borderWidth = 1;
    Chart.defaults.plugins.tooltip.padding = 10;
    Chart.defaults.plugins.tooltip.cornerRadius = 8;
    Chart.defaults.plugins.tooltip.boxPadding = 4;
    Chart.defaults.plugins.tooltip.usePointStyle = true;
    Chart.defaults.maintainAspectRatio = false;
    Chart.defaults.animation.duration = 350;
    Chart.defaults.elements.bar.borderRadius = 4;
    Chart.defaults.elements.line.tension = 0.35;
    Chart.defaults.elements.line.borderWidth = 2;
    Chart.defaults.elements.point.radius = 0;
    Chart.defaults.elements.point.hoverRadius = 4;
    Chart.defaults.elements.arc.borderWidth = 2;
    Chart.defaults.elements.arc.borderColor = col.card;
    Chart.defaults.interaction = { mode: 'index', intersect: false };
    Chart.defaults.locale = 'tr-TR';
  }
  // Eksen ayarlari: x'te izgara yok, y'de ince kesikli cizgiler (shadcn gibi)
  function chartAxes(col, opts) {
    opts = opts || {};
    return {
      x: { stacked: !!opts.stacked, grid: { display: false }, border: { display: false }, ticks: { maxRotation: 0, autoSkip: true, autoSkipPadding: 12 } },
      y: { stacked: !!opts.stacked, beginAtZero: true, grid: { color: alpha(col.muted, col.dark ? 0.18 : 0.22) }, border: { display: false, dash: [3, 3] },
        ticks: { maxTicksLimit: 5, precision: 0, callback: opts.money ? function (v) { return formatMoney(v); } : undefined } }
    };
  }
  function chart(el, config) {
    if (typeof el === 'string') el = $(el);
    if (!el) return Promise.resolve(null);
    return loadChartLib().then(function (Chart) {
      var old = charts.filter(function (c) { return c.el === el; })[0];
      if (old) { old.chart.destroy(); charts.splice(charts.indexOf(old), 1); }
      var col = chartColors();
      chartDefaults(Chart, col);
      var cfg = typeof config === 'function' ? config(col) : config;
      var c = new Chart(el, cfg);
      charts.push({ el: el, chart: c, config: config });
      return c;
    });
  }
  document.addEventListener('themechange', function () {
    if (!window.Chart) return;
    var list = charts.slice();
    charts = [];
    list.forEach(function (x) {
      if (!document.body.contains(x.el)) { x.chart.destroy(); return; }
      x.chart.destroy();
      if (typeof x.config === 'function') chart(x.el, x.config);
    });
  });
  // Gun listesi: son n gun (YYYY-MM-DD) ve kisa etiketleri
  function lastDays(n) {
    var out = [];
    for (var i = n - 1; i >= 0; i--) {
      var d = new Date(Date.now() - i * 86400000);
      out.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'));
    }
    return out;
  }
  function dayLabel(iso) {
    var d = new Date(iso + (String(iso).length === 10 ? 'T12:00:00' : ''));
    return d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
  }
  function toggleTheme() {
    var t = document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
    setTheme(t);
    apiRequest('POST', '/api/me', { theme: t }).catch(function () {});
  }

  // ---------- Sol menu + ust bar ----------
  // Menu: sonraki fazlarin sayfalari (kampanya, rapor, alarm, entegrasyon,
  // lisans...) da buraya eklenir; her ogeyi izni olan gorur.
  var EXTRA_MENU = [];
  function menuItems(me) {
    var c = me.can;
    // Bayi katmani: tek bayi kullanan kurulumlarda (bayi modu kapali) merkez
    // kullanicilarina gizlenir; bayi kullanicisi kendi sayfasini yine gorur.
    var dealers = me.dealerMode !== false;
    var items = [
      { href: '/dashboard', icon: 'ti-layout-dashboard', text: 'Genel Bakış' },
      { section: 'Ürün ve Fiyat' },
      c['product.view'] && { href: '/products', icon: 'ti-shopping-cart', text: 'Ürünler', match: /^\/products/ },
      c['product.view'] && { href: '/stock', icon: 'ti-packages', text: 'Stok', match: /^\/stock/ },
      c['design.view'] && { href: '/designs', icon: 'ti-palette', text: 'Şablonlar', match: /^\/designs/ },
      { section: 'Etiketler' },
      c['label.send'] && { href: '/', icon: 'ti-send', text: 'Etiket Gönder' },
      c['audit.view'] && { href: '/updates', icon: 'ti-list-check', text: 'Güncellemeler', match: /^\/updates/ },
      c['device.view'] && { href: '/devices', icon: 'ti-tags', text: 'Etiketler', match: /^\/devices/ },
      c['gateway.view'] && { href: '/gateways', icon: 'ti-router', text: 'Gateway\'ler', match: /^\/gateways/ },
      c['firmware.manage'] && { href: '/firmware', icon: 'ti-cloud-upload', text: 'Firmware (OTA)', match: /^\/firmware/ },
      c['device.view'] && { href: '/rma', icon: 'ti-tool', text: 'Arıza / RMA', match: /^\/rma/ },
      (c['integration.view'] || c['integration.manage']) && { section: 'Entegrasyon' },
      c['integration.view'] && { href: '/integrations', icon: 'ti-plug-connected', text: 'ERP Bağlantıları', match: /^\/integrations/ },
      c['integration.manage'] && { href: '/api-keys', icon: 'ti-key', text: 'API Anahtarları' }
    ];
    EXTRA_MENU.forEach(function (x) { if (!x.perm || c[x.perm]) items.push(x); });
    items.push(
      { section: 'Yönetim' },
      c['dealer.view'] && dealers && { href: '/dealers', icon: 'ti-building-store', text: 'Bayiler', match: /^\/dealers/ },
      !c['dealer.view'] && me.dealerId && !me.tenantId && c['branch.view'] && { href: '/dealers/' + me.dealerId, icon: 'ti-building-store', text: 'Bayi Bilgilerim', match: /^\/dealers/ },
      c['tenant.view'] && !me.tenantId && { href: '/tenants', icon: 'ti-building-skyscraper', text: 'Firmalar (Müşteriler)', match: /^\/tenants/ },
      me.tenantId && c['branch.view'] && { href: '/tenants/' + me.tenantId, icon: 'ti-building-skyscraper', text: 'Firma Bilgilerim', match: /^\/tenants/ },
      c['branch.view'] && { href: '/branches', icon: 'ti-building', text: 'Şubeler', match: /^\/branches/ },
      c['user.view'] && { href: '/users', icon: 'ti-users', text: 'Kullanıcılar' },
      c['user.view'] && { href: '/roles', icon: 'ti-shield-lock', text: 'Roller ve İzinler' },
      c['inventory.manage'] && { href: '/inventory', icon: 'ti-barcode', text: 'Seri No Havuzu' },
      c['audit.view'] && { href: '/history', icon: 'ti-history', text: 'İşlem Geçmişi' },
      c['settings.manage'] && { href: '/settings', icon: 'ti-settings', text: 'Sistem Ayarları' }
    );
    items = items.filter(Boolean);
    // Altinda oge kalmayan bolum basliklarini at
    return items.filter(function (it, i) { return !it.section || (items[i + 1] && !items[i + 1].section); });
  }

  // Ust seritler: musteri olarak giris (impersonation), sistem duyurusu.
  function renderBanners(me) {
    var wrap = document.querySelector('.page-wrapper');
    if (!wrap) return;
    var html = '';
    if (me.impersonator) {
      html += '<div class="alert alert-warning m-0 rounded-0 d-flex align-items-center gap-2 py-2"><i class="ti ti-user-share fs-2"></i>' +
        '<div class="flex-fill"><b>' + escapeHtml(me.impersonator.name) + '</b> olarak destek için <b>' + escapeHtml(me.displayName) + '</b> (' + escapeHtml(me.tenantName || '') + ') hesabını görüntülüyorsunuz. Tüm işlemler kaydediliyor.</div>' +
        '<button class="btn btn-sm btn-warning" id="impStop"><i class="ti ti-logout me-1"></i>Kendi hesabıma dön</button></div>';
    }
    if (me.announcement && me.announcement.text && !(me.announcement.until && new Date(me.announcement.until) < new Date())) {
      var lvl = { info: 'info', warning: 'warning', danger: 'danger', success: 'success' }[me.announcement.level] || 'info';
      html += '<div class="alert alert-' + lvl + ' m-0 rounded-0 py-2"><i class="ti ti-speakerphone me-2"></i>' + escapeHtml(me.announcement.text) + '</div>';
    }
    if (!html) return;
    var div = document.createElement('div');
    div.innerHTML = html;
    wrap.insertBefore(div, wrap.firstChild);
    var stop = $('impStop');
    if (stop) stop.onclick = function () {
      apiRequest('POST', '/api/impersonation/stop').then(function () { location.href = '/tenants'; }).catch(function (e) { toast(e.message, 'danger'); });
    };
  }

  // Bildirim zili (panel ici bildirimler: alarmlar, davet, rapor vb.)
  function openNotifications() {
    apiRequest('GET', '/api/me/notifications').then(function (list) {
      var html = list.length ? '<div class="list-group list-group-flush">' + list.map(function (n) {
        return '<a class="list-group-item list-group-item-action' + (n.read_at ? '' : ' fw-bold') + '" href="' + escapeHtml(n.link || '#') + '">' +
          '<div>' + escapeHtml(n.title) + '</div><div class="small text-secondary">' + escapeHtml(n.body || '') + ' · ' + formatRelative(n.created_at) + '</div></a>';
      }).join('') + '</div>' : '<div class="text-secondary">Bildirim yok.</div>';
      dialog({ title: 'Bildirimler', html: html, okText: 'Tümünü okundu say', onOk: function () { return apiRequest('POST', '/api/me/notifications/read', {}).then(function () { document.querySelectorAll('[data-notif-count]').forEach(function (x) { x.hidden = true; }); return true; }); } });
    });
  }

  function renderShell(me) {
    var side = $('app-sidebar');
    if (!side) return;
    var path = location.pathname;
    var nav = menuItems(me).map(function (it) {
      if (it.section) return '<li class="nav-section">' + escapeHtml(it.section) + '</li>';
      var active = it.match ? it.match.test(path) : path === it.href;
      return '<li class="nav-item"><a class="nav-link' + (active ? ' active' : '') + '" href="' + it.href + '">' +
        '<span class="nav-link-icon d-md-none d-lg-inline-block"><i class="ti ' + it.icon + '"></i></span><span class="nav-link-title">' + escapeHtml(it.text) + '</span></a></li>';
    }).join('');
    var scope = !me.dealerName ? 'Merkez'
      : !me.tenantName ? me.dealerName + ' (bayi)'
        : me.branchName ? me.tenantName + ' / ' + me.branchName
          : me.branchRoles && me.branchRoles.length ? me.tenantName + ' (' + me.branchRoles.length + ' şube)' : me.tenantName + ' (tüm şubeler)';
    var initials = (me.displayName || '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(function (s) { return s[0].toUpperCase(); }).join('');
    var themeIcon = document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'ti-sun' : 'ti-moon';

    side.outerHTML =
      '<aside class="navbar navbar-vertical navbar-expand-lg">' +
      '<div class="container-fluid">' +
      '<button class="navbar-toggler" type="button" data-bs-toggle="collapse" data-bs-target="#sidebar-menu"><span class="navbar-toggler-icon"></span></button>' +
      '<a href="/dashboard" class="navbar-brand px-2"><span class="brand-mark"><i class="ti ti-tags"></i></span>' +
      '<span class="brand-text"><span class="text-truncate">' + escapeHtml(me.companyName || 'E-Paper') + '</span><small>Elektronik raf etiketi</small></span></a>' +
      '<div class="navbar-nav flex-row d-lg-none">' +
      '<a href="#" class="nav-link px-2" data-theme-toggle title="Tema"><i class="ti ' + themeIcon + '"></i></a>' +
      '<a href="/profile" class="nav-link px-2" title="Profil"><span class="avatar avatar-sm bg-primary-lt">' + escapeHtml(initials) + '</span></a></div>' +
      '<div class="collapse navbar-collapse" id="sidebar-menu">' +
      '<div class="scope-chip d-none d-lg-flex" title="' + escapeHtml(scope) + '"><i class="ti ti-map-pin"></i><span class="text-truncate">' + escapeHtml(scope) + '</span></div>' +
      '<ul class="navbar-nav pt-lg-1">' + nav +
      // Telefonda profil / cikis menunun sonunda
      '<li class="nav-section d-lg-none">Hesap</li>' +
      '<li class="nav-item d-lg-none"><a class="nav-link" href="/profile"><span class="nav-link-icon"><i class="ti ti-user-circle"></i></span><span class="nav-link-title">Profilim</span></a></li>' +
      '<li class="nav-item d-lg-none"><a class="nav-link" href="/logout"><span class="nav-link-icon"><i class="ti ti-logout"></i></span><span class="nav-link-title">Çıkış Yap</span></a></li>' +
      '</ul>' +
      // Masaustunde menunun altinda kullanici karti
      '<div class="sidebar-user d-none d-lg-block"><div class="d-flex align-items-center gap-2">' +
      '<span class="avatar avatar-sm">' + escapeHtml(initials) + '</span>' +
      '<div class="min-w-0 flex-fill"><div class="name text-truncate">' + escapeHtml(me.displayName) + '</div><div class="role text-truncate">' + escapeHtml(me.roleLabel) + '</div></div>' +
      '<a href="#" class="btn btn-icon btn-sm position-relative" data-notifications title="Bildirimler"><i class="ti ti-bell"></i>' +
      '<span class="badge bg-red badge-notification badge-pill" data-notif-count' + (me.unreadNotifications ? '' : ' hidden') + '>' + (me.unreadNotifications || '') + '</span></a>' +
      '<a href="#" class="btn btn-icon btn-sm" data-theme-toggle title="Koyu / açık tema"><i class="ti ' + themeIcon + '"></i></a>' +
      '<div class="dropdown dropup"><a href="#" class="btn btn-icon btn-sm" data-bs-toggle="dropdown" title="Hesap"><i class="ti ti-dots-vertical"></i></a>' +
      '<div class="dropdown-menu dropdown-menu-end">' +
      '<div class="px-3 py-2 small text-secondary">' + escapeHtml(me.email || me.username) + '</div>' +
      '<a href="/profile" class="dropdown-item"><i class="ti ti-user-circle me-2"></i>Profilim</a>' +
      '<a href="/profile#sessions" class="dropdown-item"><i class="ti ti-devices me-2"></i>Oturumlarım</a>' +
      '<div class="dropdown-divider"></div><a href="/logout" class="dropdown-item text-danger"><i class="ti ti-logout me-2"></i>Çıkış Yap</a>' +
      '</div></div></div></div>' +
      '</div></div></aside>';
    document.querySelectorAll('[data-theme-toggle]').forEach(function (a) {
      a.addEventListener('click', function (e) { e.preventDefault(); toggleTheme(); });
    });
    document.querySelectorAll('[data-notifications]').forEach(function (a) {
      a.addEventListener('click', function (e) { e.preventDefault(); openNotifications(); });
    });
    renderBanners(me);
    document.title = document.title.replace(/·.*$/, '').trim() + ' · ' + (me.companyName || 'E-Paper');
  }

  // "Yukleniyor..." satirlarini iskelet animasyonuna cevir.
  function skeletons() {
    document.querySelectorAll('tbody > tr > td[colspan]').forEach(function (td) {
      if (td.textContent.trim() !== 'Yükleniyor...') return;
      var cols = parseInt(td.getAttribute('colspan'), 10) || 1;
      var tr = td.parentNode, tbody = tr.parentNode;
      var row = '<tr>' + Array.from({ length: cols }, function (_, i) { return '<td><div class="skeleton-line" style="width:' + (i === 0 ? 70 : 40 + ((i * 17) % 45)) + '%"></div></td>'; }).join('') + '</tr>';
      tbody.innerHTML = row + row + row;
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', skeletons); else skeletons();

  var meReady = apiRequest('GET', '/api/me').then(function (me) {
    window.currentUser = me;
    renderShell(me);
    document.querySelectorAll('[data-can]').forEach(function (el) {
      if (!me.can[el.getAttribute('data-can')]) el.hidden = true;
    });
    return me;
  });

  window.App = {
    escapeHtml: escapeHtml, formatDate: formatDate, formatRelative: formatRelative, formatUntil: formatUntil, formatDuration: formatDuration,
    apiRequest: apiRequest, fillSelect: fillSelect, formData: formData, fillForm: fillForm, qs: qs,
    STATUS_LABELS: STATUS_LABELS, ROLE_LABELS: ROLE_LABELS, AUDIT_LABELS: AUDIT_LABELS, JOB_STATUS: JOB_STATUS,
    jobBadge: jobBadge, batchProgress: batchProgress, roles: roles, isCentral: isCentral, EXTRA_MENU: EXTRA_MENU,
    placementOptions: placementOptions, parsePlacement: parsePlacement, placementValue: placementValue,
    statusBadge: statusBadge, roleBadge: roleBadge, activeBadge: activeBadge, emptyRow: emptyRow,
    toast: toast, dialog: dialog, confirm: confirmDialog, prompt: promptDialog, secret: secretDialog, copyText: copyText,
    showModal: showModal, hideModal: hideModal, setBusy: setBusy, showMsg: showMsg, hideMsg: hideMsg,
    setTheme: setTheme, meReady: meReady,
    chart: chart, chartAxes: chartAxes, alpha: alpha, lastDays: lastDays, dayLabel: dayLabel,
    formatNumber: formatNumber, formatMoney: formatMoney
  };
  // Eski sayfa kodlariyla uyumluluk (etiket editoru).
  window.escapeHtml = escapeHtml;
  window.formatDate = formatDate;
  window.apiRequest = apiRequest;
  window.fillSelect = fillSelect;
  window.showMsg = showMsg;
  window.hideMsg = hideMsg;
  window.meReady = meReady;
  window.auditActionLabel = function (a) { return AUDIT_LABELS[a] || a; };
})();
