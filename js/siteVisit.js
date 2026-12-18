/**
 * Anonymous visit counter for the website and the web app (owner.html shows
 * the numbers). No cookies, nothing stored on the device except a flag that
 * the owner's own browser is not counted. Sends: page name, the site the
 * visitor came from, utm_* of an ad campaign. Server: functions/api/visit.js.
 * Also counts clicks on the Google Play links ("event:play_click").
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;
  try {
    // The installed app (Capacitor) is not the website.
    if (window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()) return;
    if (localStorage.getItem('ba_owner_no_count') === '1') return;
  } catch (e) { /* storage blocked: still count */ }

  function send(path) {
    try {
      var q = new URLSearchParams(location.search);
      fetch('/api/visit', {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: path,
          ref: document.referrer || '',
          utm_source: q.get('utm_source') || '',
          utm_medium: q.get('utm_medium') || '',
          utm_campaign: q.get('utm_campaign') || ''
        })
      }).catch(function () {});
    } catch (e) { /* never break the page */ }
  }

  var page = document.documentElement.getAttribute('data-visit-page') || location.pathname;
  send(page);

  document.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href*="play.google.com"]') : null;
    if (a) send('event:play_click');
  }, true);
})();
