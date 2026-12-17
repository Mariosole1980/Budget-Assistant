/**
 * WebPushService — family notifications in the installed web app (mainly
 * iPhone, iOS 16.4+ home-screen app), where Firebase does not reach.
 *
 * - Card in Transactions for family members on a supported browser, until they
 *   enable or dismiss it ("Μάθε όταν ο/η σύντροφός σου προσθέτει κίνηση").
 * - Row in Settings → Notifications.
 * - On iPhone in Safari (not installed) it explains "Προσθήκη στην οικ. οθόνη".
 * - Keeps the server copy of the subscription current after sign-in.
 * Server: /api/web-push (store), /api/push-notify (send), sw.js (show).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WebPushService = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VAPID_PUBLIC_KEY = 'BFbIsrfdQsgYYXM8xFOF85tz6lhV-Jtlm6keK0j-KqEzofQGkjLsL5wegVfZkVXP5jVEy9X0G12woVJg_bWHl-g';
  var DISMISS_KEY = 'web_push_prompt_dismissed_v1';

  function S() { return (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {}; }
  function L(el, en) { return (S().lang || 'el') === 'el' ? el : en; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { } return null; }

  function isNative() {
    var c = typeof window !== 'undefined' && window.Capacitor;
    return !!(c && typeof c.isNativePlatform === 'function' && c.isNativePlatform());
  }
  function isIos(nav) {
    var n = nav || (typeof navigator !== 'undefined' ? navigator : {});
    var ua = String(n.userAgent || '');
    return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (n.maxTouchPoints || 0) > 1);
  }
  /** A computer (not a phone or tablet): family alerts there are not what the
   *  card is for, the phone app already gets them. */
  function isDesktop(nav) {
    var n = nav || (typeof navigator !== 'undefined' ? navigator : {});
    var ua = String(n.userAgent || '');
    if (isIos(n) || /Android|Mobile/i.test(ua)) return false;
    return (n.maxTouchPoints || 0) === 0 || /Windows NT|Macintosh|X11|CrOS/.test(ua);
  }
  function isStandalone() {
    if (typeof window === 'undefined') return false;
    try { if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true; } catch (e) { }
    return !!(typeof navigator !== 'undefined' && navigator.standalone);
  }

  /**
   * What this device can do:
   *  'native'     Android app (Firebase handles it)
   *  'install'    iPhone in Safari: must be added to the home screen first
   *  'unsupported'
   *  'ready'      can subscribe
   */
  function capability(env) {
    var e = env || {
      native: isNative(),
      ios: isIos(),
      standalone: isStandalone(),
      hasPush: typeof window !== 'undefined' && 'PushManager' in window && 'Notification' in window,
      hasSw: typeof navigator !== 'undefined' && 'serviceWorker' in navigator
    };
    if (e.native) return 'native';
    if (e.ios && !e.standalone) return 'install';
    if (!e.hasPush || !e.hasSw) return 'unsupported';
    return 'ready';
  }

  function permission() {
    try { return (typeof Notification !== 'undefined' && Notification.permission) || 'default'; } catch (e) { return 'default'; }
  }

  function hasFamily() {
    var p = S().userProfile;
    return !!(p && p.family_id) && !!(S().currentUser && !S().guestMode);
  }

  function keyBytes(b64) {
    var s = b64.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = atob(s);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function token() {
    var st = S();
    try {
      var r = await st.supabaseClient.auth.getSession();
      return r && r.data && r.data.session ? r.data.session.access_token : null;
    } catch (e) { return null; }
  }

  function apiUrl() {
    return typeof window.getBackendApiUrl === 'function' ? window.getBackendApiUrl('/api/web-push') : '/api/web-push';
  }

  async function post(body) {
    var t = await token();
    if (!t) return { ok: false, reason: 'UNAUTHORIZED' };
    var r = await fetch(apiUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify(body) });
    return r.json().catch(function () { return { ok: r.ok }; });
  }

  async function currentSubscription(createIfMissing) {
    var reg = await navigator.serviceWorker.ready;
    var sub = await reg.pushManager.getSubscription();
    if (!sub && createIfMissing) {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
    }
    return sub;
  }

  function toast(msg) {
    if (typeof window.showSyncToast === 'function') window.showSyncToast(msg, 3000);
  }

  /** Must run from a tap (iOS asks for permission only on a user gesture). */
  async function enable() {
    if (capability() !== 'ready') { render(); return false; }
    try {
      var p = await Notification.requestPermission();
      if (p !== 'granted') {
        toast(L('Οι ειδοποιήσεις δεν επιτράπηκαν. Μπορείς να τις ανοίξεις από τις ρυθμίσεις του κινητού.', 'Notifications were not allowed. You can turn them on in the phone settings.'));
        render();
        return false;
      }
      var sub = await currentSubscription(true);
      var r = await post({ action: 'subscribe', subscription: sub.toJSON() });
      store(DISMISS_KEY, '1');
      toast(r && r.ok ? L('✓ Θα μαθαίνεις όταν προστίθεται κίνηση', '✓ You will be notified about new transactions')
        : L('Οι ειδοποιήσεις ενεργοποιήθηκαν, αλλά ο server δεν απάντησε. Θα ξαναδοκιμάσουμε.', 'Enabled, but the server did not answer. We will retry.'));
      render();
      return !!(r && r.ok);
    } catch (e) {
      toast(L('Δεν ενεργοποιήθηκαν οι ειδοποιήσεις.', 'Could not enable notifications.'));
      return false;
    }
  }

  async function disable() {
    try {
      var sub = await currentSubscription(false);
      if (sub) {
        await post({ action: 'unsubscribe', endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
    } catch (e) { }
    render();
  }

  /** After sign-in / app open: the server copy follows this device and account. */
  var _synced = false;
  async function syncIfGranted() {
    if (_synced || capability() !== 'ready' || permission() !== 'granted' || !S().currentUser || S().guestMode) return;
    _synced = true;
    try {
      var sub = await currentSubscription(true);
      if (sub) await post({ action: 'subscribe', subscription: sub.toJSON() });
    } catch (e) { _synced = false; }
  }

  function dismiss() {
    store(DISMISS_KEY, '1');
    render();
  }

  function promptHtml(cap) {
    var body = cap === 'install'
      ? L('Στο iPhone οι ειδοποιήσεις δουλεύουν όταν η εφαρμογή είναι στην αρχική οθόνη: πάτα <b>Κοινοποίηση</b> <i class="fa-solid fa-arrow-up-from-bracket"></i> → <b>Προσθήκη στην οθόνη Αφετηρίας</b> και άνοιξέ την από εκεί.',
        'On iPhone, notifications work when the app is on the home screen: tap <b>Share</b> <i class="fa-solid fa-arrow-up-from-bracket"></i> → <b>Add to Home Screen</b> and open it from there.')
      : L('Μάθε αμέσως όταν ο/η σύντροφός σου προσθέτει κίνηση.', 'Know right away when your partner adds a transaction.');
    return '<div class="wp-card"><div class="wp-top"><div class="wp-ic"><i class="fa-solid fa-bell"></i></div>' +
      '<div class="wp-txt"><b>' + L('Ειδοποιήσεις οικογένειας', 'Family notifications') + '</b><span>' + body + '</span></div>' +
      '<button type="button" class="wp-x" aria-label="' + L('Κλείσιμο', 'Close') + '" onclick="WebPushService.dismiss()">&times;</button></div>' +
      (cap === 'ready' ? '<button type="button" class="wp-btn" onclick="WebPushService.enable()">' + L('Ενεργοποίηση', 'Turn on') + '</button>' : '') +
      '</div>';
  }

  function shouldShowPrompt(cap, perm, desktop) {
    if (cap !== 'ready' && cap !== 'install') return false;
    // The card is for phone browsers; on a computer the setting stays in Settings.
    if (desktop === undefined ? isDesktop() : desktop) return false;
    if (perm === 'granted' || perm === 'denied') return false;
    if (store(DISMISS_KEY) === '1') return false;
    return hasFamily();
  }

  function render() {
    if (typeof document === 'undefined') return;
    var cap = capability();
    var perm = permission();
    var slot = document.getElementById('web-push-prompt-slot');
    if (slot) {
      var show = shouldShowPrompt(cap, perm);
      slot.hidden = !show;
      slot.innerHTML = show ? promptHtml(cap) : '';
    }
    var row = document.getElementById('web-push-settings-slot');
    if (row) {
      if (cap === 'native' || cap === 'unsupported') { row.hidden = true; row.innerHTML = ''; return; }
      row.hidden = false;
      var status, action;
      if (cap === 'install') {
        status = L('Πρόσθεσε την εφαρμογή στην αρχική οθόνη για να λαμβάνεις ειδοποιήσεις.', 'Add the app to your home screen to get notifications.');
        action = '';
      } else if (perm === 'granted') {
        status = L('Ενεργές σε αυτή τη συσκευή', 'On for this device');
        action = '<button type="button" class="wp-link" onclick="WebPushService.disable()">' + L('Απενεργοποίηση', 'Turn off') + '</button>';
      } else if (perm === 'denied') {
        status = L('Αποκλεισμένες. Ενεργοποίησέ τες από τις ρυθμίσεις του κινητού για την εφαρμογή.', 'Blocked. Allow them in the phone settings for this app.');
        action = '';
      } else {
        status = L('Ανενεργές σε αυτή τη συσκευή', 'Off for this device');
        action = '<button type="button" class="wp-btn wp-sm" onclick="WebPushService.enable()">' + L('Ενεργοποίηση', 'Turn on') + '</button>';
      }
      row.innerHTML = '<div class="wp-row"><div class="wp-ic"><i class="fa-solid fa-bell"></i></div><div class="wp-txt"><b>' +
        L('Ειδοποιήσεις οικογένειας σε αυτή τη συσκευή', 'Family notifications on this device') + '</b><span>' + status + '</span></div>' + action + '</div>';
    }
  }

  function refresh() {
    try { render(); } catch (e) { }
    syncIfGranted();
  }

  // Opened from a family notification: fetch the new transaction now.
  if (typeof navigator !== 'undefined' && navigator.serviceWorker && typeof navigator.serviceWorker.addEventListener === 'function') {
    navigator.serviceWorker.addEventListener('message', function (e) {
      if (e && e.data && e.data.type === 'WEB_PUSH_OPENED' && typeof window.catchUpTransactions === 'function') {
        window.catchUpTransactions('web-push');
      }
    });
  }

  var api = {
    VAPID_PUBLIC_KEY: VAPID_PUBLIC_KEY,
    capability: capability,
    shouldShowPrompt: shouldShowPrompt,
    isDesktop: isDesktop,
    isIos: isIos,
    enable: enable,
    disable: disable,
    dismiss: dismiss,
    render: render,
    refresh: refresh,
    syncIfGranted: syncIfGranted
  };
  if (typeof window !== 'undefined') window.WebPushService = api;
  return api;
}));
