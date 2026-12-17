/**
 * Web return lock.
 *
 * On the web (not the Android app), when you leave the app (for the website,
 * by closing the tab, ...) and come back after the chosen time (default 5
 * minutes), the app opens on a "Καλώς ήρθες ξανά" screen instead of your data.
 * You go on with Touch ID / Windows Hello / Face ID / fingerprint (a key kept
 * on this device only) or with your password; "Δεν είμαι εγώ" signs out.
 *
 * The decision runs while <head> loads, so nothing of the account is painted
 * before the lock covers it.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') {
    window.WebReturnLock = api;
    try { api.boot(); } catch (e) { /* never block the app */ }
  }
})(typeof self !== 'undefined' ? self : this, function () {
  var LEFT_KEY = 'web_lock_left_at';
  var DELAY_KEY = 'web_lock_delay';          // 'immediate' | '1' | '5' | '15' | 'off'
  var CRED_KEY = 'web_quick_unlock_cred';    // { id, user } of the device key
  var SKIP_KEY = 'web_lock_skip_once';       // sessionStorage: OAuth round trip
  var DEFAULT_DELAY = '5';

  function ls() { try { return window.localStorage; } catch (e) { return null; } }
  function get(k) { var s = ls(); return s ? s.getItem(k) : null; }
  function set(k, v) { var s = ls(); if (s) try { s.setItem(k, v); } catch (e) { } }
  function del(k) { var s = ls(); if (s) try { s.removeItem(k); } catch (e) { } }
  function lang() { return get('app_lang') === 'en' ? 'en' : 'el'; }
  function L(el, en) { return lang() === 'el' ? el : en; }

  function isNative() {
    var c = typeof window !== 'undefined' && window.Capacitor;
    return !!(c && typeof c.isNativePlatform === 'function' && c.isNativePlatform());
  }

  /** Pure: should the app open locked? */
  function shouldLock(o) {
    if (!o || !o.signedIn || o.native || o.guest) return false;
    if (o.delay === 'off') return false;
    if (o.reload) return false;                       // a refresh is not leaving
    if (!o.leftAt) return false;                      // first open on this browser
    var away = (o.now || Date.now()) - o.leftAt;
    if (o.delay === 'immediate') return away > 1500;  // not the instant of a refresh
    var min = parseFloat(o.delay || DEFAULT_DELAY);
    if (!(min > 0)) min = 5;
    return away >= min * 60000;
  }

  /** Pure: what the quick-unlock button is called on this device. */
  function quickLabel(ua, isEl) {
    ua = String(ua || '');
    var el = isEl !== false;
    if (/iPhone|iPad|iPod/.test(ua)) return el ? 'Είσοδος με Face ID' : 'Continue with Face ID';
    if (/Macintosh|Mac OS X/.test(ua)) return el ? 'Είσοδος με Touch ID' : 'Continue with Touch ID';
    if (/Windows/.test(ua)) return el ? 'Είσοδος με Windows Hello' : 'Continue with Windows Hello';
    if (/Android/.test(ua)) return el ? 'Είσοδος με δαχτυλικό αποτύπωμα' : 'Continue with fingerprint';
    return el ? 'Είσοδος με το κλείδωμα της συσκευής' : 'Continue with device unlock';
  }

  function cachedUser() {
    try { return JSON.parse(get('cached_current_user') || 'null'); } catch (e) { return null; }
  }
  function cachedProfile() {
    try { return JSON.parse(get('cached_user_profile') || 'null'); } catch (e) { return null; }
  }
  function displayName(u, p) {
    var n = (p && (p.display_name || p.name || p.full_name)) || get('profile_name') || (u && u.user_metadata && (u.user_metadata.full_name || u.user_metadata.name)) || '';
    return String(n).trim();
  }
  function initials(name, email) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return String(email || '?').slice(0, 1).toUpperCase();
  }
  function maskEmail(e) {
    e = String(e || '');
    var at = e.indexOf('@');
    if (at < 1) return e;
    return e.slice(0, Math.min(2, at)) + '•••' + e.slice(at);
  }
  function providers(u) {
    var a = (u && u.app_metadata && (u.app_metadata.providers || (u.app_metadata.provider ? [u.app_metadata.provider] : []))) || [];
    return a.map(String);
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  function b64(buf) { return btoa(String.fromCharCode.apply(null, new Uint8Array(buf))); }
  function unb64(s) { return new Uint8Array(atob(s).split('').map(function (c) { return c.charCodeAt(0); })); }
  function rand(n) { var a = new Uint8Array(n); window.crypto.getRandomValues(a); return a; }

  function quickCred(userId) {
    try {
      var c = JSON.parse(get(CRED_KEY) || 'null');
      return c && c.id && c.user === userId ? c : null;
    } catch (e) { return null; }
  }
  async function platformAvailable() {
    try {
      return !!(window.PublicKeyCredential && window.isSecureContext &&
        await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
    } catch (e) { return false; }
  }
  async function createQuickCred(user) {
    var cred = await navigator.credentials.create({
      publicKey: {
        challenge: rand(32),
        rp: { name: 'Budget Assistant', id: window.location.hostname },
        user: { id: rand(16), name: user.email || 'user', displayName: displayName(user, cachedProfile()) || user.email || 'Budget Assistant' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
        timeout: 60000
      }
    });
    if (!cred) return false;
    set(CRED_KEY, JSON.stringify({ id: b64(cred.rawId), user: user.id }));
    return true;
  }
  async function useQuickCred(c) {
    var a = await navigator.credentials.get({
      publicKey: { challenge: rand(32), allowCredentials: [{ id: unb64(c.id), type: 'public-key' }], userVerification: 'required', timeout: 60000 }
    });
    return !!a;
  }

  // ---------------------------------------------------------------- UI
  var _locked = false;

  function css() {
    if (document.getElementById('wrl-style')) return;
    var s = document.createElement('style');
    s.id = 'wrl-style';
    s.textContent =
      'html.web-locked body>*:not(#web-return-lock):not(#web-boot-splash):not(script):not(style),html.web-locked body>*:not(#web-return-lock):not(#web-boot-splash) *{visibility:hidden!important}' +
      '#web-return-lock{position:fixed;inset:0;z-index:2147483647;visibility:visible!important;display:flex;align-items:center;justify-content:center;padding:20px;overflow:auto;' +
      'background:radial-gradient(ellipse 60% 50% at 50% 40%,#16233a 0%,#0f121a 70%);font-family:Inter,Commissioner,system-ui,sans-serif;color:#e8edf5}' +
      '#web-return-lock .wrl-card{width:100%;max-width:400px;background:#181b22;border:1px solid #262c38;border-radius:22px;padding:32px 28px 22px;text-align:center;box-shadow:0 30px 80px rgba(0,0,0,.45)}' +
      '#web-return-lock .wrl-logo{width:46px;height:auto;display:block;margin:0 auto 16px}' +
      '#web-return-lock .wrl-av{width:66px;height:66px;border-radius:50%;margin:0 auto;display:flex;align-items:center;justify-content:center;font:700 22px Outfit,Commissioner,sans-serif;background:#1f2633;border:2px solid #38bdf8}' +
      '#web-return-lock h2{font:800 22px Outfit,Commissioner,sans-serif;margin:16px 0 0}' +
      '#web-return-lock .wrl-who{color:#8b95a7;font-size:13px;margin-top:4px}' +
      '#web-return-lock .wrl-quick{margin-top:22px;width:100%;height:50px;border:0;border-radius:14px;cursor:pointer;background:linear-gradient(90deg,#38bdf8,#4ade80);color:#062a22;font:700 15px Outfit,Commissioner,sans-serif;display:flex;align-items:center;justify-content:center;gap:10px}' +
      '#web-return-lock .wrl-or{display:flex;align-items:center;gap:10px;color:#5d6678;font-size:12px;margin:18px 0}#web-return-lock .wrl-or:before,#web-return-lock .wrl-or:after{content:"";flex:1;height:1px;background:#262c38}' +
      '#web-return-lock form{display:flex;gap:8px;margin-top:22px}#web-return-lock .wrl-or+form{margin-top:0}' +
      '#web-return-lock input[type=password]{flex:1;min-width:0;height:46px;border-radius:12px;border:1px solid #2a3140;background:#0f121a;color:#e8edf5;padding:0 14px;font-size:14px;outline:none}' +
      '#web-return-lock input[type=password]:focus{border-color:#38bdf8}' +
      '#web-return-lock .wrl-go{height:46px;padding:0 16px;border-radius:12px;border:1px solid #2f3a4c;background:#222836;color:#e8edf5;font:600 14px Inter,sans-serif;cursor:pointer}' +
      '#web-return-lock .wrl-go.primary{border:0;background:linear-gradient(90deg,#38bdf8,#4ade80);color:#062a22;font-weight:700}' +
      '#web-return-lock .wrl-google{margin-top:14px;width:100%;height:46px;border-radius:12px;border:1px solid #2f3a4c;background:#222836;color:#e8edf5;font:600 14px Inter,sans-serif;cursor:pointer}' +
      '#web-return-lock .wrl-chk{display:flex;align-items:flex-start;gap:9px;margin-top:14px;font-size:13px;color:#b6bfcc;text-align:left;cursor:pointer}#web-return-lock .wrl-chk input{margin-top:2px;accent-color:#38bdf8}' +
      '#web-return-lock .wrl-err{color:#f87171;font-size:13px;margin-top:10px;min-height:18px}' +
      '#web-return-lock .wrl-foot{margin-top:16px;padding-top:14px;border-top:1px solid #222834;display:flex;justify-content:space-between;gap:10px;font-size:12.5px}' +
      '#web-return-lock .wrl-foot button{background:none!important;border:0!important;padding:0!important;margin:0!important;width:auto!important;min-height:0!important;box-shadow:none!important;cursor:pointer;color:#8b95a7;font:500 12.5px Inter,Commissioner,sans-serif!important;white-space:nowrap}#web-return-lock .wrl-foot .out{color:#f87171}' +
      '#web-return-lock .wrl-note{margin-top:12px;font-size:12px;color:#5d6678}' +
      '#web-return-lock svg{width:20px;height:20px}';
    (document.head || document.documentElement).appendChild(s);
  }

  var FP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 11v3a8 8 0 0 1-1 4"/><path d="M8 11a4 4 0 0 1 8 0v2a12 12 0 0 1-.6 4"/><path d="M5 12a7 7 0 0 1 14 0v1a16 16 0 0 1-.5 4"/><path d="M4.5 8A9 9 0 0 1 19.5 8"/></svg>';

  function delayText(d) {
    if (d === 'immediate') return L('Κλείδωσε γιατί βγήκες από την εφαρμογή.', 'Locked because you left the app.');
    return L('Κλείδωσε γιατί έλειψες πάνω από ' + (d || DEFAULT_DELAY) + ' λεπτ' + (d === '1' ? 'ό' : 'ά') + '.',
      'Locked because you were away for more than ' + (d || DEFAULT_DELAY) + ' minute' + (d === '1' ? '' : 's') + '.');
  }

  async function render() {
    var user = cachedUser();
    if (!user) { unlock(); return; }
    var prof = cachedProfile();
    var name = displayName(user, prof);
    var cred = quickCred(user.id);
    var canQuick = await platformAvailable();
    var prov = providers(user);
    var hasPassword = prov.length === 0 || prov.indexOf('email') !== -1;
    var hasGoogle = prov.indexOf('google') !== -1;

    var el = document.getElementById('web-return-lock');
    if (!el) {
      el = document.createElement('div');
      el.id = 'web-return-lock';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-modal', 'true');
      document.body.appendChild(el);
    }
    var h = '<div class="wrl-card">' +
      '<img class="wrl-logo" src="assets/site/splash-logo.webp" alt="">' +
      '<div class="wrl-av">' + esc(initials(name, user.email)) + '</div>' +
      '<h2>' + L('Καλώς ήρθες ξανά', 'Welcome back') + '</h2>' +
      '<div class="wrl-who">' + (name ? esc(name) + ' · ' : '') + esc(maskEmail(user.email)) + '</div>';
    if (cred && canQuick) {
      h += '<button type="button" class="wrl-quick" id="wrl-quick">' + FP + '<span>' + esc(quickLabel(navigator.userAgent, lang() === 'el')) + '</span></button>';
      if (hasPassword || hasGoogle) h += '<div class="wrl-or">' + (hasPassword ? L('ή με τον κωδικό σου', 'or with your password') : L('ή', 'or')) + '</div>';
    }
    if (hasPassword) {
      h += '<form id="wrl-form" autocomplete="on">' +
        '<input type="text" name="username" autocomplete="username" value="' + esc(user.email || '') + '" hidden readonly>' +
        '<input type="password" id="wrl-pass" name="password" autocomplete="current-password" placeholder="' + L('Κωδικός', 'Password') + '" aria-label="' + L('Κωδικός', 'Password') + '">' +
        '<button type="submit" class="wrl-go' + (cred && canQuick ? '' : ' primary') + '">' + L('Είσοδος', 'Sign in') + '</button>' +
        '</form>';
    }
    if (hasGoogle) {
      h += '<button type="button" class="wrl-google" id="wrl-google">' + L('Συνέχεια με Google', 'Continue with Google') + '</button>';
    }
    if (!cred && canQuick && hasPassword) {
      h += '<label class="wrl-chk"><input type="checkbox" id="wrl-enable" checked><span>' +
        L('Την επόμενη φορά, γρήγορη είσοδος: ', 'Next time, quick sign-in: ') + esc(quickLabel(navigator.userAgent, lang() === 'el').replace(/^Είσοδος με |^Continue with /, '')) +
        '</span></label>';
    }
    h += '<div class="wrl-err" id="wrl-err" role="alert"></div>' +
      '<div class="wrl-foot"><button type="button" id="wrl-forgot">' + (hasPassword ? L('Ξέχασες τον κωδικό;', 'Forgot your password?') : '') + '</button>' +
      '<button type="button" class="out" id="wrl-out">' + L('Δεν είμαι εγώ · Αποσύνδεση', 'Not me · Sign out') + '</button></div>' +
      '<div class="wrl-note">' + esc(delayText(get(DELAY_KEY) || DEFAULT_DELAY)) + '</div>' +
      '</div>';
    el.innerHTML = h;

    var err = function (t) { var e = document.getElementById('wrl-err'); if (e) e.textContent = t || ''; };
    var q = document.getElementById('wrl-quick');
    if (q) q.addEventListener('click', async function () {
      err('');
      try { if (await useQuickCred(cred)) { unlock(); return; } } catch (e) { }
      err(L('Δεν έγινε η επιβεβαίωση. Δοκίμασε ξανά ή μπες με τον κωδικό σου.', 'Could not confirm it was you. Try again or use your password.'));
    });
    var f = document.getElementById('wrl-form');
    if (f) f.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      err('');
      var pass = document.getElementById('wrl-pass').value;
      if (!pass) { err(L('Γράψε τον κωδικό σου.', 'Enter your password.')); return; }
      var st = window.state;
      if (!st || !st.supabaseClient) { err(L('Η εφαρμογή φορτώνει ακόμα. Δοκίμασε σε λίγο.', 'Still loading. Try again in a moment.')); return; }
      var btn = f.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        var r = await st.supabaseClient.auth.signInWithPassword({ email: user.email, password: pass });
        if (r && r.error) throw r.error;
      } catch (e) {
        btn.disabled = false;
        var off = typeof navigator !== 'undefined' && navigator.onLine === false;
        err(off ? L('Δεν υπάρχει σύνδεση στο internet.', 'You are offline.') : L('Λάθος κωδικός.', 'Wrong password.'));
        return;
      }
      var want = document.getElementById('wrl-enable');
      if (want && want.checked) {
        try { await createQuickCred(user); } catch (e) { /* the person can turn it on next time */ }
      }
      unlock();
    });
    var g = document.getElementById('wrl-google');
    if (g) g.addEventListener('click', function () {
      try { sessionStorage.setItem(SKIP_KEY, '1'); } catch (e) { }
      if (typeof window.handleGoogleAuth === 'function') window.handleGoogleAuth();
    });
    var fg = document.getElementById('wrl-forgot');
    if (fg && hasPassword) fg.addEventListener('click', function () {
      var st = window.state;
      if (!st || !st.supabaseClient) return;
      st.supabaseClient.auth.resetPasswordForEmail(user.email, { redirectTo: window.location.origin + '/app' })
        .then(function () { err(''); var e = document.getElementById('wrl-err'); if (e) { e.style.color = '#4ade80'; e.textContent = L('Σου στείλαμε email για νέο κωδικό.', 'We sent you an email to reset it.'); } })
        .catch(function () { err(L('Δεν στάλθηκε το email. Δοκίμασε ξανά.', 'Could not send the email. Try again.')); });
    });
    document.getElementById('wrl-out').addEventListener('click', function () {
      if (typeof window.handleLogout === 'function') window.handleLogout({ skipConfirm: true });
    });
    var pw = document.getElementById('wrl-pass');
    if (pw && !(cred && canQuick)) setTimeout(function () { try { pw.focus(); } catch (e) { } }, 50);
  }

  var _watch = null;
  function lock() {
    _locked = true;
    document.documentElement.classList.add('web-locked');
    css();
    // If the session itself ended meanwhile (the app signed out), step aside
    // for the normal sign-in screen.
    if (!_watch) _watch = setInterval(function () {
      if (!_locked) { clearInterval(_watch); _watch = null; return; }
      if (!get('cached_current_user')) { unlock(); return; }
      // Stay on top of anything the app adds later (same z-index: last wins).
      var el = document.getElementById('web-return-lock');
      if (el && el.nextElementSibling && document.body) document.body.appendChild(el);
    }, 1000);
    if (document.body) render();
    else document.addEventListener('DOMContentLoaded', render, { once: true });
  }

  function unlock() {
    _locked = false;
    document.documentElement.classList.remove('web-locked');
    var el = document.getElementById('web-return-lock');
    if (el) el.parentNode.removeChild(el);
  }

  function isReload() {
    try {
      var n = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
      return !!(n && n.type === 'reload');
    } catch (e) { return false; }
  }

  function decide(reload) {
    var skip = false;
    try { skip = sessionStorage.getItem(SKIP_KEY) === '1'; sessionStorage.removeItem(SKIP_KEY); } catch (e) { }
    var leftAt = parseInt(get(LEFT_KEY) || '0', 10) || 0;
    return !skip && shouldLock({
      signedIn: !!get('cached_current_user'),
      guest: get('auth_guest_mode') === 'true',
      native: isNative(),
      delay: get(DELAY_KEY) || DEFAULT_DELAY,
      reload: reload,
      leftAt: leftAt,
      now: Date.now()
    });
  }

  function boot() {
    if (typeof document === 'undefined' || isNative()) return;
    if (decide(isReload())) lock();
    del(LEFT_KEY);
    window.addEventListener('pagehide', function () {
      if (!_locked && get('cached_current_user')) set(LEFT_KEY, String(Date.now()));
    });
    // Back to a page kept in the browser's memory (back button): same rule.
    window.addEventListener('pageshow', function (e) {
      if (!e.persisted) return;
      if (decide(false)) lock();
      del(LEFT_KEY);
    });
    document.addEventListener('DOMContentLoaded', addSettingsRow);
  }

  /** Web Settings → Security: how soon it locks. */
  function addSettingsRow() {
    if (isNative() || document.getElementById('web-lock-delay-row')) return;
    var anchor = document.getElementById('settings-auto-lock-display');
    var item = anchor && anchor.closest ? anchor.closest('.settings-list-item') : null;
    if (!item) return;
    var row = document.createElement('div');
    row.className = 'settings-list-item';
    row.id = 'web-lock-delay-row';
    row.style.cssText = 'padding:14px 16px;display:flex;align-items:center;justify-content:space-between;margin:0;';
    var cur = get(DELAY_KEY) || DEFAULT_DELAY;
    var opts = [['immediate', L('Αμέσως', 'Immediately')], ['1', L('1 λεπτό', '1 minute')], ['5', L('5 λεπτά', '5 minutes')], ['15', L('15 λεπτά', '15 minutes')], ['off', L('Ποτέ', 'Never')]];
    row.innerHTML = '<div style="display:flex;flex-direction:column;gap:3px;flex:1;padding-right:12px;">' +
      '<span class="settings-item-label" style="font-weight:700;font-size:14px;color:var(--text-primary);">' + L('Κλείδωμα στο web', 'Lock on the web') + '</span>' +
      '<span style="font-size:12px;color:var(--text-muted);">' + L('Όταν φεύγεις από την εφαρμογή και γυρίζεις', 'When you leave the app and come back') + '</span></div>' +
      '<select id="web-lock-delay" style="background:var(--bg-card,#222731);color:var(--text-primary);border:1px solid var(--border,#2a303c);border-radius:10px;padding:7px 10px;font-size:13px;font-weight:600;">' +
      opts.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === cur ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') +
      '</select>';
    item.parentNode.insertBefore(row, item.nextSibling);
    row.querySelector('select').addEventListener('change', function (e) { set(DELAY_KEY, e.target.value); });
  }

  /** On sign-out: forget this device's quick-sign-in key and the timer. */
  function forget() { del(CRED_KEY); del(LEFT_KEY); unlock(); }

  return {
    shouldLock: shouldLock,
    quickLabel: quickLabel,
    maskEmail: maskEmail,
    initials: initials,
    boot: boot,
    lock: lock,
    unlock: unlock,
    forget: forget,
    isLocked: function () { return _locked; },
    _keys: { LEFT_KEY: LEFT_KEY, DELAY_KEY: DELAY_KEY, CRED_KEY: CRED_KEY }
  };
});
