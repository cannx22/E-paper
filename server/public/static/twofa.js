// Iki adimli dogrulama (TOTP) kurulum / kapatma bileseni. Profil sayfasi ve
// zorunlu kurulum sayfasi (/setup-2fa) ortak kullanir. App.js gerektirmez.
(function () {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function req(method, url, body) {
    return fetch(url, { method: method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        var ct = r.headers.get('content-type') || '';
        return (ct.indexOf('json') !== -1 ? r.json() : r.text()).then(function (d) {
          if (!r.ok) throw new Error(String(d).replace(/^HATA:\s*/, ''));
          return d;
        });
      });
  }

  function mount(el, me, onDone) {
    if (me.totpEnabled) {
      el.innerHTML = '<div class="d-flex align-items-center gap-2 mb-3"><span class="badge bg-green-lt"><i class="ti ti-shield-check me-1"></i>Açık</span>' +
        '<span class="text-secondary small">Girişte şifrenizden sonra doğrulama kodu istenir.</span></div>' +
        '<details><summary class="text-danger small">İki adımlı doğrulamayı kapat</summary><form class="row g-2 mt-2" data-off>' +
        '<div class="col-md-5"><input class="form-control" type="password" name="password" placeholder="Şifreniz" required></div>' +
        '<div class="col-md-4"><input class="form-control mono" name="code" placeholder="6 haneli kod" inputmode="numeric" required></div>' +
        '<div class="col-md-3"><button class="btn btn-outline-danger w-100">Kapat</button></div><div class="col-12 small text-danger" data-err></div></form></details>';
      el.querySelector('[data-off]').onsubmit = function (e) {
        e.preventDefault();
        var f = e.target;
        req('POST', '/api/me/2fa/disable', { password: f.password.value, code: f.code.value })
          .then(function () { me.totpEnabled = false; mount(el, me, onDone); })
          .catch(function (err) { f.querySelector('[data-err]').textContent = err.message; });
      };
      return;
    }
    el.innerHTML = '<div class="d-flex align-items-center gap-2 mb-3"><span class="badge bg-secondary-lt">Kapalı</span>' +
      '<span class="text-secondary small">Telefonunuzdaki doğrulama uygulamasıyla (Google / Microsoft Authenticator, Authy) hesabınızı koruyun.</span></div>' +
      '<button class="btn btn-primary" data-start><i class="ti ti-shield-plus me-1"></i>Kurulumu başlat</button>';
    el.querySelector('[data-start]').onclick = function () {
      req('POST', '/api/me/2fa/setup').then(function (s) {
        el.innerHTML = '<div class="row g-3 align-items-center"><div class="col-auto"><img src="' + s.qr + '" width="180" height="180" alt="QR" style="background:#fff;padding:6px;border-radius:8px"></div>' +
          '<div class="col"><ol class="mb-2"><li>Doğrulama uygulamasında <b>Hesap ekle → QR kod tara</b> seçin ve kodu okutun.</li>' +
          '<li>QR okutamıyorsanız bu anahtarı elle girin:<div class="mono user-select-all my-1">' + esc(s.secret.replace(/(.{4})/g, '$1 ').trim()) + '</div></li>' +
          '<li>Uygulamanın gösterdiği 6 haneli kodu aşağıya yazın.</li></ol>' +
          '<form class="d-flex gap-2" data-verify><input class="form-control mono" name="code" style="max-width:10rem" placeholder="123456" inputmode="numeric" autocomplete="one-time-code" required autofocus>' +
          '<button class="btn btn-primary">Doğrula ve aç</button></form><div class="small text-danger mt-1" data-err></div></div></div>';
        el.querySelector('[data-verify]').onsubmit = function (e) {
          e.preventDefault();
          req('POST', '/api/me/2fa/enable', { code: e.target.code.value }).then(function (r) {
            me.totpEnabled = true;
            el.innerHTML = '<div class="alert alert-success"><i class="ti ti-circle-check me-1"></i>İki adımlı doğrulama açıldı.</div>' +
              '<p><b>Kurtarma kodları:</b> telefonunuzu kaybederseniz bu kodlardan biriyle giriş yapabilirsiniz (her kod bir kez). Güvenli bir yere kaydedin; bir daha gösterilmeyecek.</p>' +
              '<div class="row g-2 mono mb-3">' + r.recoveryCodes.map(function (c) { return '<div class="col-6 col-md-3"><div class="border rounded px-2 py-1 text-center">' + esc(c) + '</div></div>'; }).join('') + '</div>' +
              '<button class="btn btn-primary" data-done>Kaydettim, devam et</button>';
            el.querySelector('[data-done]').onclick = function () { if (onDone) onDone(); else mount(el, me, onDone); };
          }).catch(function (err) { el.querySelector('[data-err]').textContent = err.message; });
        };
      }).catch(function (err) { el.innerHTML = '<div class="alert alert-danger">' + esc(err.message) + '</div>'; });
    };
  }

  window.TwoFA = { mount: mount };
})();
