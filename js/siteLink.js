/**
 * SiteLink — a way back to the homepage for signed-in visitors on the web.
 *
 * budgetassistant.org sends signed-in visitors straight to /app (?from_site=1).
 * - Right after that redirect: a slim bar under the header, "Σε μεταφέραμε στην
 *   εφαρμογή σου. Ήθελες την ιστοσελίδα;" with a Website button and ×.
 * - On a desktop browser: a permanent "Ιστοσελίδα" button in the header.
 * Never in the Android app or the installed home-screen app.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SiteLink = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HOME = '/?landing=1';
  var GLOBE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/></svg>';

  function lang() {
    var s = (typeof state !== 'undefined' && state) || (typeof window !== 'undefined' && window.state) || {};
    var l = s.lang;
    if (!l) { try { l = localStorage.getItem('app_lang'); } catch (e) { } }
    return l === 'en' ? 'en' : 'el';
  }
  function L(el, en) { return lang() === 'el' ? el : en; }

  /** Plain browser tab: not the Android app, not the installed home-screen app. */
  function isBrowserTab(env) {
    var e = env || {
      native: !!(typeof window !== 'undefined' && window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()),
      standalone: (function () {
        try { if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true; } catch (x) { }
        return !!(typeof navigator !== 'undefined' && navigator.standalone);
      })()
    };
    return !e.native && !e.standalone;
  }

  function cameFromSite(search) {
    try { return new URLSearchParams(search).get('from_site') === '1'; } catch (e) { return false; }
  }

  function dropParam() {
    try {
      var u = new URL(window.location.href);
      u.searchParams.delete('from_site');
      window.history.replaceState(window.history.state, '', u.pathname + (u.search || '') + u.hash);
    } catch (e) { }
  }

  function showBar() {
    var header = document.querySelector('header.app-header');
    if (!header || document.getElementById('site-redirect-bar')) return;
    var bar = document.createElement('div');
    bar.id = 'site-redirect-bar';
    bar.className = 'site-redirect-bar';
    bar.setAttribute('role', 'status');
    bar.innerHTML = '<span class="srb-ic">' + GLOBE + '</span>' +
      '<span class="srb-txt"><b>' + L('Σε μεταφέραμε στην εφαρμογή σου.', 'We took you to your app.') + '</b> ' +
      L('Ήθελες την ιστοσελίδα;', 'Looking for the website?') + '</span>' +
      '<a class="srb-go" href="' + HOME + '">' + L('Ιστοσελίδα', 'Website') + '</a>' +
      '<button type="button" class="srb-x" aria-label="' + L('Κλείσιμο', 'Close') + '">&times;</button>';
    var forget = function () { try { sessionStorage.removeItem('ba_from_site'); } catch (e) { } };
    bar.querySelector('.srb-x').addEventListener('click', function () { forget(); bar.remove(); });
    bar.querySelector('.srb-go').addEventListener('click', forget);
    header.insertAdjacentElement('afterend', bar);
  }

  function addHeaderButton() {
    var actions = document.querySelector('header.app-header .header-actions');
    if (!actions || document.getElementById('header-site-btn')) return;
    var a = document.createElement('a');
    a.id = 'header-site-btn';
    a.className = 'header-site-btn';
    a.href = HOME;
    a.innerHTML = GLOBE + '<span>' + L('Ιστοσελίδα', 'Website') + '</span>';
    var ai = document.getElementById('header-ai-pill-btn');
    actions.insertBefore(a, ai || null);
  }

  function init() {
    if (typeof document === 'undefined' || !isBrowserTab()) return;
    addHeaderButton();
    // The landing page marks the redirect in sessionStorage (the app may tidy
    // the URL before this runs); the query parameter is a fallback.
    // The app may reload itself once while starting, so the mark is kept for a
    // minute (or until the bar is closed or used) instead of read once.
    var marked = false;
    try {
      var at = parseInt(sessionStorage.getItem('ba_from_site') || '0', 10);
      marked = at > 0 && Date.now() - at < 60000;
      if (!marked) sessionStorage.removeItem('ba_from_site');
    } catch (e) { }
    if (marked || cameFromSite(window.location.search)) {
      showBar();
      dropParam();
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  return { isBrowserTab: isBrowserTab, cameFromSite: cameFromSite, init: init };
}));
