/**
 * errorReporter.js
 *
 * Sends uncaught errors (window "error" and "unhandledrejection") to
 * /api/client-error so the owner sees what breaks on people's phones in the
 * Admin Dashboard, before anyone reports it. Small and defensive:
 * - at most 10 reports per app start, each distinct error once;
 * - nothing personal: message, file:line, a short stack, app version, platform;
 * - never throws and never blocks the app.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ErrorReporter = factory();
    root.ErrorReporter.install();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_PER_SESSION = 10;
  var sent = 0;
  var seen = {};
  var installed = false;

  function platform() {
    try {
      var cap = typeof window !== 'undefined' && window.Capacitor;
      if (cap && typeof cap.getPlatform === 'function') {
        var p = cap.getPlatform();
        if (p && p !== 'web') return p;
      }
      var ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
      if (/iPhone|iPad|iPod/.test(ua)) return (navigator.standalone ? 'ios-pwa' : 'ios-web');
      if (/Android/.test(ua)) return 'android-web';
      return 'web';
    } catch (_) { return 'web'; }
  }

  function appVersion() {
    try {
      // eslint-disable-next-line no-undef
      if (typeof CURRENT_BUILD !== 'undefined') return String(CURRENT_BUILD);
    } catch (_) {}
    return '';
  }

  function apiUrl(path) {
    if (typeof window !== 'undefined' && typeof window.getBackendApiUrl === 'function') return window.getBackendApiUrl(path);
    var loc = (typeof window !== 'undefined' && window.location) || {};
    var native = loc.protocol === 'capacitor:' || loc.hostname === 'localhost' || loc.hostname === '127.0.0.1' ||
      (typeof window !== 'undefined' && window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    return (native ? 'https://budget-assistant-pwa.pages.dev' : '') + path;
  }

  function accessToken() {
    try {
      var s = typeof window !== 'undefined' && window.state;
      var t = s && s.session && s.session.access_token;
      return t || null;
    } catch (_) { return null; }
  }

  function shortStack(stack) {
    return String(stack || '').split('\n').slice(0, 8).join('\n').slice(0, 2000);
  }

  // Resolves true only when the server answered that it got the report.
  function send(info) {
    try {
      var headers = { 'Content-Type': 'application/json' };
      var token = accessToken();
      if (token) headers.Authorization = 'Bearer ' + token;
      var body = JSON.stringify({
        message: String(info.message).slice(0, 500),
        source: String(info.source || '').slice(0, 300),
        line: info.line || 0,
        stack: shortStack(info.stack),
        appVersion: appVersion(),
        platform: platform()
      });
      if (typeof fetch !== 'function') return Promise.resolve(false);
      return fetch(apiUrl('/api/client-error'), { method: 'POST', headers: headers, body: body, keepalive: true })
        .then(function (r) { return !!(r && r.ok); }, function () { return false; });
    } catch (_) { return Promise.resolve(false); }
  }

  function report(info) {
    try {
      if (!info || !info.message) return false;
      if (sent >= MAX_PER_SESSION) return false;
      var key = String(info.message).slice(0, 200) + '|' + (info.source || '') + ':' + (info.line || '');
      if (seen[key]) return false;
      seen[key] = true;
      sent++;
      send(info);
      return true;
    } catch (_) { return false; }
  }

  function fromErrorEvent(e) {
    var err = e && e.error;
    return {
      message: (err && err.message) || (e && e.message) || '',
      source: (e && e.filename) || '',
      line: (e && e.lineno) || 0,
      stack: err && err.stack
    };
  }

  function fromRejection(e) {
    var r = e && e.reason;
    var msg = r && (r.message || (typeof r === 'string' ? r : '')) || '';
    return { message: msg ? 'Unhandled promise: ' + msg : '', source: '', line: 0, stack: r && r.stack };
  }

  function install() {
    if (installed || typeof window === 'undefined' || !window.addEventListener) return;
    installed = true;
    window.addEventListener('error', function (e) {
      // Resource load failures (img/script 404) have no message: skip them.
      if (e && e.target && e.target !== window) return;
      report(fromErrorEvent(e));
    });
    window.addEventListener('unhandledrejection', function (e) { report(fromRejection(e)); });
  }

  function _resetForTests() { sent = 0; seen = {}; }

  return { install: install, report: report, send: send, fromErrorEvent: fromErrorEvent, fromRejection: fromRejection, _resetForTests: _resetForTests };
});
