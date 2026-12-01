// Etiket (ESL) arayuz yardimcilari: durum rozeti, pil ve baglanti kalitesi
// gostergesi, komut penceresi. Etiketler, etiket detayi ve kroki sayfalari kullanir.
(function () {
  var e = function (s) { return App.escapeHtml(s); };
  var STATUS = {
    ok: ['Güncel', 'green', 'ti-circle-check'],
    pending: ['Bekliyor', 'yellow', 'ti-clock'],
    updating: ['Güncelleniyor', 'blue', 'ti-loader'],
    failed: ['Hata', 'red', 'ti-alert-triangle'],
    offline: ['Çevrimdışı', 'orange', 'ti-wifi-off'],
    battery_low: ['Pil zayıf', 'orange', 'ti-battery-1'],
    unbound: ['Eşleşmemiş', 'secondary', 'ti-link-off'],
    lost: ['Kayıp', 'red', 'ti-map-pin-off'],
    disabled: ['Devre dışı', 'secondary', 'ti-player-pause'],
    'new': ['Hiç haberleşmedi', 'azure', 'ti-sparkles']
  };
  function statusBadge(st) {
    var s = STATUS[st] || [st || '-', 'secondary', 'ti-point'];
    return '<span class="badge bg-' + s[1] + '-lt text-nowrap"><i class="ti ' + s[2] + ' me-1"></i>' + s[0] + '</span>';
  }
  function battery(pct, mv) {
    if (pct == null) return '<span class="text-secondary">-</span>';
    var icon = pct >= 75 ? 'ti-battery-4' : pct >= 50 ? 'ti-battery-3' : pct >= 25 ? 'ti-battery-2' : pct >= 10 ? 'ti-battery-1' : 'ti-battery';
    var cls = pct < 20 ? 'text-danger' : pct < 40 ? 'text-warning' : 'text-success';
    return '<span class="text-nowrap ' + cls + '" title="' + (mv ? mv + ' mV' : '') + '"><i class="ti ' + icon + ' me-1"></i>%' + pct + '</span>';
  }
  // nRF24 gercek RSSI vermez: kalite, gateway'in yeniden deneme sayisindan (ARC) turetilir.
  function quality(q) {
    if (q == null) return '<span class="text-secondary">-</span>';
    var bars = q >= 80 ? 4 : q >= 60 ? 3 : q >= 40 ? 2 : 1;
    var cls = q >= 60 ? 'text-success' : q >= 40 ? 'text-warning' : 'text-danger';
    return '<span class="text-nowrap ' + cls + '" title="Bağlantı kalitesi (yeniden deneme sayısından)"><i class="ti ti-antenna-bars-' + (bars + 1) + ' me-1"></i>%' + q + '</span>';
  }
  var COLORS = { green: 'Yeşil', red: 'Kırmızı', blue: 'Mavi', yellow: 'Sarı', white: 'Beyaz', cyan: 'Turkuaz', magenta: 'Mor', off: 'Kapat' };
  var PATTERNS = { blink: 'Yanıp sönen', solid: 'Sabit', fast: 'Hızlı yanıp sönen', pulse: 'Nabız' };
  var CMDS = [
    { type: 'led', icon: 'ti-bulb', label: 'LED yak' },
    { type: 'find', icon: 'ti-zoom-scan', label: 'Etiketi bul' },
    { type: 'page', icon: 'ti-files', label: 'Sayfa değiştir' },
    { type: 'refresh', icon: 'ti-refresh', label: 'Ekranı yenile' },
    { type: 'ping', icon: 'ti-heartbeat', label: 'Durum sorgula' },
    { type: 'interval', icon: 'ti-clock-cog', label: 'Haberleşme aralığı' },
    { type: 'sleep', icon: 'ti-moon', label: 'Uyut' },
    { type: 'wake', icon: 'ti-sun', label: 'Uyandır' },
    { type: 'clear', icon: 'ti-eraser', label: 'Ekranı temizle' },
    { type: 'factory_reset', icon: 'ti-restore', label: 'Fabrika ayarı', danger: true }
  ];
  function opts(map, sel) {
    return Object.keys(map).map(function (k) { return '<option value="' + k + '"' + (k === sel ? ' selected' : '') + '>' + map[k] + '</option>'; }).join('');
  }
  function argsForm(type, maxPage) {
    if (type === 'led') {
      return '<div class="row g-2"><div class="col-6"><label class="form-label">Renk</label><select class="form-select" name="color">' + opts(COLORS, 'green') + '</select></div>' +
        '<div class="col-6"><label class="form-label">Desen</label><select class="form-select" name="pattern">' + opts(PATTERNS, 'blink') + '</select></div>' +
        '<div class="col-12"><label class="form-label">Süre (sn)</label><input class="form-control" type="number" name="seconds" value="30" min="1" max="3600"></div></div>';
    }
    if (type === 'find') return '<label class="form-label">LED süresi (sn)</label><input class="form-control" type="number" name="seconds" value="60" min="5" max="600"><div class="form-hint">Etiketin LED\'i yanıp söner; raf başında kolayca bulursunuz.</div>';
    if (type === 'page') {
      return '<div class="row g-2"><div class="col-6"><label class="form-label">Sayfa</label><input class="form-control" type="number" name="page" value="1" min="1" max="' + (maxPage || 8) + '"></div>' +
        '<div class="col-6"><label class="form-label">Geri dönüş (sn, 0 = kalıcı)</label><input class="form-control" type="number" name="seconds" value="0" min="0"></div></div>';
    }
    if (type === 'interval') return '<label class="form-label">Haberleşme aralığı (sn)</label><input class="form-control" type="number" name="seconds" value="60" min="5" max="86400"><div class="form-hint">Kısa aralık daha hızlı güncelleme, daha çok pil tüketimi demektir.</div>';
    if (type === 'factory_reset') return '<div class="alert alert-danger mb-0">Etiket fabrika ayarlarına döner; ekran temizlenir ve haberleşme ayarları sıfırlanır.</div>';
    if (type === 'clear') return '<div class="text-secondary">Ekran beyaza boyanır. Ürün eşleştirmesi kalır; sonraki gönderimde içerik yeniden çizilir.</div>';
    return '<div class="text-secondary">Komut etikete gateway üzerinden gönderilir.</div>';
  }
  function readArgs(body) {
    var a = {};
    body.querySelectorAll('[name]').forEach(function (el) { a[el.name] = el.type === 'number' ? Number(el.value) : el.value; });
    return a;
  }
  // serials: tek ya da cok etiket; doner Promise<sonuc|null>
  function commandDialog(serials, type, opts2) {
    opts2 = opts2 || {};
    var c = CMDS.filter(function (x) { return x.type === type; })[0] || { label: type };
    var many = serials.length > 1;
    return App.dialog({
      title: c.label + (many ? ' (' + serials.length + ' etiket)' : ' — ' + serials[0]),
      html: argsForm(type, opts2.maxPage), okText: 'Gönder', danger: !!c.danger,
      onOk: function (body) {
        var args = readArgs(body);
        var url = many ? '/api/device-commands' : '/api/devices/' + encodeURIComponent(serials[0]) + '/commands';
        return App.apiRequest('POST', url, many ? { serials: serials, type: type, args: args } : { type: type, args: args }).then(function (r) {
          if (many) App.toast(r.queued + ' etikete komut sıraya alındı.' + (r.noGateway && r.noGateway.length ? ' ' + r.noGateway.length + ' etiketin gateway\'i yok.' : ''));
          else if (r.result && r.result.status === 'acked') App.toast(c.label + ': etiket onayladı.');
          else if (r.result && r.result.status === 'failed') App.toast(c.label + ': ' + (r.result.message || 'hata').replace(/^HATA:\s*/, ''), 'danger');
          else App.toast(c.label + ': sıraya alındı, gateway gönderecek.');
          return r;
        }).catch(function (err) { App.toast(err.message, 'danger'); return false; });
      }
    });
  }
  function commandMenu(serials, opts2) {
    return CMDS.map(function (c) {
      return '<a class="dropdown-item' + (c.danger ? ' text-danger' : '') + '" href="#" data-cmd="' + c.type + '"><i class="ti ' + c.icon + ' me-2"></i>' + c.label + '</a>';
    }).join('');
  }
  // Komut parametrelerinin okunur ozeti
  function describe(type, p) {
    p = p || {};
    if (type === 'led') return (COLORS[p.color] || p.color) + ', ' + (PATTERNS[p.pattern] || p.pattern || '').toLocaleLowerCase('tr') + ', ' + p.seconds + ' sn';
    if (type === 'find') return p.seconds + ' sn LED';
    if (type === 'page') return 'Sayfa ' + p.page + (p.seconds ? ', ' + p.seconds + ' sn sonra geri döner' : ', kalıcı');
    if (type === 'interval') return p.seconds + ' sn';
    return '';
  }
  function label(type) { var c = CMDS.filter(function (x) { return x.type === type; })[0]; return c ? c.label : type; }
  window.ESL = { describe: describe, label: label, STATUS: STATUS, statusBadge: statusBadge, battery: battery, quality: quality, CMDS: CMDS, commandDialog: commandDialog, commandMenu: commandMenu, COLORS: COLORS };
})();
