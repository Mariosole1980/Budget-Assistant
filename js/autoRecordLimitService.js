/**
 * AutoRecordLimitService — free automatic recording: 30 a month per household.
 *
 * Past the 30, a bank payment is not recorded by itself: the server keeps it as
 * a suggestion and the user adds it with one tap. This file shows:
 * - the card in Transactions ("3 πληρωμές περιμένουν"),
 * - the sheet with the waiting payments (✓ / ✕ / "Καταχώριση όλων" / PRO),
 * - the monthly counter under the auto-record setting.
 *
 * Server: /api/auto-record-suggestions (functions/api/_auto_record_limit.js).
 * PRO (bought, yearly, trial, legacy) and AI Plus households have no limit.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AutoRecordLimitService = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LIMIT = 30;
  var FROM = '2027-01';
  var REFRESH_EVERY_MS = 60 * 1000;
  var MONTHS_EL = ['Ιανουαρίου', 'Φεβρουαρίου', 'Μαρτίου', 'Απριλίου', 'Μαΐου', 'Ιουνίου', 'Ιουλίου', 'Αυγούστου', 'Σεπτεμβρίου', 'Οκτωβρίου', 'Νοεμβρίου', 'Δεκεμβρίου'];
  var MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  var _data = { pending: [], usage: null };
  var _fetchedAt = 0;
  var _inFlight = null;
  var _busy = {};

  function S() { return (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {}; }
  function isEl() { return (S().lang || 'el') !== 'en'; }
  function L(el, en) { return isEl() ? el : en; }
  function g(name) { return typeof window !== 'undefined' ? window[name] : undefined; }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function isNativeAndroid() {
    var c = typeof window !== 'undefined' && window.Capacitor;
    return !!(c && typeof c.isNativePlatform === 'function' && c.isNativePlatform() &&
      (typeof c.getPlatform !== 'function' || c.getPlatform() === 'android'));
  }

  function apiUrl(path) {
    var fn = g('getBackendApiUrl');
    return typeof fn === 'function' ? fn(path) : 'https://www.budgetassistant.org' + path;
  }

  async function accessToken() {
    var st = S();
    if (st.session && st.session.access_token) return st.session.access_token;
    var client = st.supabaseClient;
    if (client && client.auth && typeof client.auth.getSession === 'function') {
      try {
        var res = await client.auth.getSession();
        return res && res.data && res.data.session ? res.data.session.access_token : null;
      } catch (e) { return null; }
    }
    return null;
  }

  async function call(body) {
    var token = await accessToken();
    if (!token) return null;
    var res = await fetch(apiUrl('/api/auto-record-suggestions'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body)
    });
    if (!res.ok) return null;
    return res.json().catch(function () { return null; });
  }

  // ------------------------------------------------------------ formatting
  function money(s) {
    var amt = Math.abs(Number(s.amount) || 0);
    var fmt = g('formatDisplayAmount');
    var txt = typeof fmt === 'function' ? fmt(amt) : amt.toFixed(2).replace('.', ',');
    var cur = (s.currency && String(s.currency).toUpperCase() !== 'EUR') ? String(s.currency).toUpperCase() : '€';
    return (s.type === 'income' ? '+' : '−') + txt + ' ' + cur;
  }

  function when(s) {
    var t = Date.parse(s.created_at || '');
    if (isNaN(t)) return s.date || '';
    var d = new Date(t);
    var now = new Date();
    var hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (t >= today) return L('σήμερα ', 'today ') + hm;
    if (t >= today - 86400000) return L('χθες', 'yesterday');
    return d.getDate() + '/' + (d.getMonth() + 1);
  }

  function nextMonthLabel(month) {
    var m = /^(\d{4})-(\d{2})$/.exec(month || '');
    var idx = m ? Number(m[2]) % 12 : (new Date().getMonth() + 1) % 12;
    return isEl() ? '1η ' + MONTHS_EL[idx] : MONTHS_EN[idx] + ' 1';
  }

  function monthName(month) {
    var m = /^(\d{4})-(\d{2})$/.exec(month || '');
    var idx = m ? Number(m[2]) - 1 : new Date().getMonth();
    return isEl() ? MONTHS_EL[idx] : MONTHS_EN[idx];
  }

  function currentMonth() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  // ------------------------------------------------------------ data
  function refresh(force) {
    renderBanner();
    renderSettings();
    var st = S();
    if (!st.currentUser || st.isGuest) return Promise.resolve(_data);
    if (!force && Date.now() - _fetchedAt < REFRESH_EVERY_MS) return Promise.resolve(_data);
    if (_inFlight) return _inFlight;
    _inFlight = call({ action: 'list' }).then(function (r) {
      if (r && r.ok) {
        _data = { pending: Array.isArray(r.pending) ? r.pending : [], usage: r.usage || null };
        _fetchedAt = Date.now();
      }
      return _data;
    }).catch(function () { return _data; }).then(function (d) {
      _inFlight = null;
      renderBanner();
      renderSettings();
      var sheet = typeof document !== 'undefined' && document.getElementById('auto-record-sheet');
      if (sheet) renderSheet();
      return d;
    });
    return _inFlight;
  }

  function reloadTransactions() {
    try {
      if (typeof g('catchUpTransactions') === 'function') return g('catchUpTransactions')('auto-record');
      if (typeof g('syncCloudTransactions') === 'function') return g('syncCloudTransactions')(true);
    } catch (e) { /* ignore */ }
    return null;
  }

  function removeLocal(id) {
    _data.pending = _data.pending.filter(function (s) { return s.id !== id; });
  }

  function accept(id) {
    if (!id || _busy[id]) return Promise.resolve(false);
    _busy[id] = true;
    renderSheet();
    return call({ action: 'accept', id: id }).then(function (r) {
      delete _busy[id];
      var ok = !!(r && (r.accepted || r.reason === 'ALREADY_ACCEPTED' || r.reason === 'ALREADY_HANDLED'));
      if (ok) {
        removeLocal(id);
        reloadTransactions();
        if (typeof g('showSyncToast') === 'function') g('showSyncToast')(L('✓ Καταχωρίστηκε', '✓ Added'), 2000);
      } else if (typeof g('showSyncToast') === 'function') {
        g('showSyncToast')(L('Δεν καταχωρίστηκε. Δοκίμασε ξανά.', 'Not added. Please try again.'), 2500);
      }
      afterChange();
      return ok;
    }).catch(function () { delete _busy[id]; afterChange(); return false; });
  }

  function dismiss(id) {
    if (!id || _busy[id]) return Promise.resolve(false);
    _busy[id] = true;
    renderSheet();
    return call({ action: 'dismiss', id: id }).then(function (r) {
      delete _busy[id];
      if (r && (r.dismissed || r.reason)) removeLocal(id);
      afterChange();
      return !!(r && r.dismissed);
    }).catch(function () { delete _busy[id]; afterChange(); return false; });
  }

  function acceptAll() {
    if (_busy.__all) return Promise.resolve(0);
    _busy.__all = true;
    renderSheet();
    return call({ action: 'acceptAll' }).then(function (r) {
      delete _busy.__all;
      var n = (r && r.accepted) || 0;
      if (n) {
        reloadTransactions();
        if (typeof g('showSyncToast') === 'function') g('showSyncToast')(L('✓ Καταχωρίστηκαν ' + n, '✓ Added ' + n), 2000);
      }
      _fetchedAt = 0;
      return refresh(true).then(function () {
        if (!_data.pending.length) closeSheet();
        return n;
      });
    }).catch(function () { delete _busy.__all; afterChange(); return 0; });
  }

  function afterChange() {
    renderBanner();
    renderSettings();
    if (!_data.pending.length) closeSheet(); else renderSheet();
  }

  // ------------------------------------------------------------ transactions card
  function renderBanner() {
    if (typeof document === 'undefined') return;
    var slot = document.getElementById('auto-record-pending-slot');
    if (!slot) return;
    var n = _data.pending.length;
    if (!n) { slot.innerHTML = ''; slot.hidden = true; return; }
    var usage = _data.usage;
    var sub = usage && !usage.unlimited
      ? L('Καλύφθηκαν οι ' + (usage.limit || LIMIT) + ' δωρεάν αυτόματες του μήνα', 'The month\'s ' + (usage.limit || LIMIT) + ' free automatic recordings are used')
      : L('Πάτα για να τις καταχωρίσεις', 'Tap to add them');
    slot.hidden = false;
    slot.innerHTML = '<button type="button" class="arl-banner" onclick="AutoRecordLimitService.openSheet()">' +
      '<span class="arl-banner-ic">⏳</span>' +
      '<span class="arl-banner-txt"><b>' + (n === 1 ? L('1 πληρωμή περιμένει', '1 payment is waiting') : L(n + ' πληρωμές περιμένουν', n + ' payments are waiting')) + '</b>' +
      '<small>' + esc(sub) + '</small></span>' +
      '<span class="arl-banner-go">' + L('Δες', 'View') + ' ›</span></button>';
  }

  // ------------------------------------------------------------ sheet
  function closeSheet() {
    var m = typeof document !== 'undefined' && document.getElementById('auto-record-sheet');
    if (m) m.remove();
  }

  function proButton() {
    var info = typeof g('getProTrialInfo') === 'function' ? g('getProTrialInfo')() : null;
    if (info && !info.active && info.eligible) {
      return '<button type="button" class="ptr-btn ptr-gold" onclick="AutoRecordLimitService.openPro()">' + L('Χωρίς όριο με PRO · 7 μέρες δωρεάν', 'No limit with PRO · 7 days free') + '</button>';
    }
    return '<button type="button" class="ptr-btn ptr-gold" onclick="AutoRecordLimitService.openPro()">' + L('Χωρίς όριο με PRO', 'No limit with PRO') + '</button>';
  }

  function sheetHtml() {
    var pending = _data.pending;
    var usage = _data.usage;
    var limit = (usage && usage.limit) || LIMIT;
    var limited = usage && !usage.unlimited && usage.month >= FROM;
    var n = pending.length;
    var html = '<div class="ptr-grab"></div>' +
      '<div class="arl-title">⏳ ' + (n === 1 ? L('1 πληρωμή περιμένει', '1 payment is waiting') : L(n + ' πληρωμές περιμένουν', n + ' payments are waiting')) + '</div>' +
      '<p class="arl-desc">' + (limited
        ? L('Το σπίτι σας χρησιμοποίησε τις ' + limit + ' δωρεάν αυτόματες καταγραφές του ' + monthName(usage.month) + '. Δεν χάθηκε καμία πληρωμή: πάτα ✓ για να μπει.',
          'Your household used the ' + limit + ' free automatic recordings of ' + monthName(usage.month) + '. No payment was lost: tap ✓ to add it.')
        : L('Δεν χάθηκε καμία πληρωμή: πάτα ✓ για να μπει.', 'No payment was lost: tap ✓ to add it.')) + '</p>';
    if (limited) {
      var pct = Math.min(100, Math.round((Math.min(usage.count, limit) / limit) * 100));
      html += '<div class="arl-meter full"><i style="width:' + pct + '%"></i></div>' +
        '<div class="arl-mrow"><span>' + Math.min(usage.count, limit) + ' / ' + limit + ' ' + L('αυτόματες', 'automatic') + '</span>' +
        '<span>' + L('Νέες ' + limit + ' την ' + nextMonthLabel(usage.month), limit + ' new on ' + nextMonthLabel(usage.month)) + '</span></div>';
    }
    html += '<div class="arl-list">';
    pending.forEach(function (s) {
      var busy = !!_busy[s.id] || !!_busy.__all;
      var sub = [s.category, when(s)].filter(Boolean).join(' · ');
      html += '<div class="arl-item' + (busy ? ' busy' : '') + '">' +
        '<div class="arl-item-main"><b>' + esc(s.note || s.bank || L('Πληρωμή', 'Payment')) + '</b><small>' + esc(sub) + '</small></div>' +
        '<span class="arl-amt' + (s.type === 'income' ? ' inc' : '') + '">' + esc(money(s)) + '</span>' +
        '<button type="button" class="arl-ok" aria-label="' + L('Καταχώριση', 'Add') + '" ' + (busy ? 'disabled ' : '') + 'onclick="AutoRecordLimitService.accept(\'' + esc(s.id) + '\')">✓</button>' +
        '<button type="button" class="arl-no" aria-label="' + L('Απόρριψη', 'Dismiss') + '" ' + (busy ? 'disabled ' : '') + 'onclick="AutoRecordLimitService.dismiss(\'' + esc(s.id) + '\')">✕</button>' +
        '</div>';
    });
    html += '</div>';
    if (n > 1) {
      html += '<button type="button" class="ptr-btn ptr-ghost ptr-sm" ' + (_busy.__all ? 'disabled ' : '') + 'onclick="AutoRecordLimitService.acceptAll()">✓ ' + L('Καταχώριση όλων', 'Add all') + '</button>';
    }
    if (limited) html += proButton();
    return html;
  }

  function renderSheet() {
    var m = typeof document !== 'undefined' && document.getElementById('auto-record-sheet');
    if (!m) return;
    var inner = m.querySelector('.ptr-sheet');
    if (inner) inner.innerHTML = sheetHtml();
  }

  function openSheet() {
    if (typeof document === 'undefined') return;
    var show = function () {
      if (!_data.pending.length) {
        if (typeof g('showSyncToast') === 'function') g('showSyncToast')(L('Δεν περιμένει καμία πληρωμή', 'No payments are waiting'), 2000);
        return;
      }
      closeSheet();
      var m = document.createElement('div');
      m.id = 'auto-record-sheet';
      m.className = 'ptr-overlay';
      m.innerHTML = '<div class="ptr-sheet arl-sheet" role="dialog" aria-modal="true"></div>';
      m.addEventListener('click', function (e) { if (e.target === m) closeSheet(); });
      document.body.appendChild(m);
      renderSheet();
    };
    if (_data.pending.length) show();
    // From the phone notification the app may still be signing in: wait a little.
    var tries = 0;
    (function load() {
      refresh(true).then(function () {
        if (document.getElementById('auto-record-sheet')) return;
        if (_data.pending.length) { show(); return; }
        if (!S().currentUser && tries++ < 10) setTimeout(load, 1500);
      });
    })();
  }

  function openPro() {
    closeSheet();
    var info = typeof g('getProTrialInfo') === 'function' ? g('getProTrialInfo')() : null;
    if (info && !info.active && info.eligible && g('ProTrialService') && typeof g('ProTrialService').openSheet === 'function') {
      g('ProTrialService').openSheet('autoRecord');
      return;
    }
    if (typeof g('openPremiumModal') === 'function') g('openPremiumModal')('autoRecord');
  }

  // ------------------------------------------------------------ settings counter
  function renderSettings() {
    if (typeof document === 'undefined') return;
    var box = document.getElementById('bank-notif-usage');
    if (!box) return;
    var enabled = false;
    try { enabled = localStorage.getItem('bank_notifications_reader_enabled') === 'true'; } catch (e) { enabled = false; }
    if (!isNativeAndroid() || !enabled) { box.hidden = true; return; }
    var usage = _data.usage;
    var month = (usage && usage.month) || currentMonth();
    if (usage && usage.unlimited) {
      box.hidden = false;
      box.innerHTML = '<span class="arl-pro-pill">★ ' + L('Απεριόριστες αυτόματες καταγραφές με PRO', 'Unlimited automatic recordings with PRO') + '</span>';
      return;
    }
    if (month < FROM) {
      box.hidden = false;
      box.innerHTML = '<div class="arl-set-note">' + L('Από 1 Ιανουαρίου: ' + LIMIT + ' δωρεάν αυτόματες καταγραφές τον μήνα για όλο το σπίτι. Μετά, κάθε πληρωμή μπαίνει με ένα πάτημα. Με PRO χωρίς όριο.',
        'From January 1: ' + LIMIT + ' free automatic recordings a month for the whole household. After that, each payment is added with one tap. No limit with PRO.') + '</div>';
      return;
    }
    if (!usage) { box.hidden = true; return; }
    var limit = usage.limit || LIMIT;
    var count = Math.min(usage.count || 0, limit);
    var pct = Math.round((count / limit) * 100);
    box.hidden = false;
    box.innerHTML = '<div class="arl-meter' + (count >= limit ? ' full' : '') + '"><i style="width:' + pct + '%"></i></div>' +
      '<div class="arl-mrow"><span>' + L(count + ' από ' + limit + ' δωρεάν αυτόματες', count + ' of ' + limit + ' free automatic') + '</span><span>' + L('για όλο το σπίτι', 'whole household') + '</span></div>' +
      '<button type="button" class="arl-set-link" onclick="AutoRecordLimitService.openPro()">' + L('Χωρίς όριο με PRO', 'No limit with PRO') + ' ›</button>';
  }

  /** Native event from the phone (recorded / suggested / dismissed). */
  function onNativeEvent(payload) {
    if (!payload) return;
    if (payload.usage && _data) _data.usage = Object.assign({}, _data.usage || {}, payload.usage, { month: currentMonth() });
    if (payload.suggested || payload.suggestionDismissed || payload.usage) refresh(true);
  }

  return {
    LIMIT: LIMIT,
    FROM: FROM,
    refresh: refresh,
    openSheet: openSheet,
    closeSheet: closeSheet,
    accept: accept,
    dismiss: dismiss,
    acceptAll: acceptAll,
    openPro: openPro,
    renderSettings: renderSettings,
    onNativeEvent: onNativeEvent,
    _setData: function (d) { _data = d; _fetchedAt = Date.now(); },
    _sheetHtml: sheetHtml
  };
}));
