/**
 * English for the Greek-only website pages (Tools, Security, Download, Health quiz,
 * Delete account). The Greek page stays as written; each page loads a dictionary
 * (window.BA_SITE_EN, from /js/site-en/<page>.js) and, when the visitor's language
 * is English, this swaps every Greek text and attribute for its English version,
 * including text the page's own scripts write later (calculator results, quiz).
 *
 * Language: the visitor's own EL/EN choice, else the country the server put in the
 * page (window.__BA_GEO), else the last language, else the browser's.
 * Loaded at the end of <body>, synchronously, so English is in place before paint.
 */
(function () {
  'use strict';
  var dict = window.BA_SITE_EN || {};
  var exact = dict.t || {};
  var patterns = (dict.p || []).map(function (p) { return [new RegExp('^' + p[0] + '$'), p[1]]; });
  var ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'content'];
  var GREEK = /[\u0370-\u03ff\u1f00-\u1fff]/;
  var changed = [];
  var observer = null;
  var current = 'el';

  function norm(s) { return String(s).replace(/\s+/g, ' ').trim(); }

  function english(text) {
    var key = norm(text);
    if (!key || !GREEK.test(key)) return null;
    if (Object.prototype.hasOwnProperty.call(exact, key)) return exact[key];
    for (var i = 0; i < patterns.length; i++) {
      if (patterns[i][0].test(key)) return key.replace(patterns[i][0], patterns[i][1]);
    }
    return null;
  }

  function translateText(node) {
    var v = node.nodeValue;
    var en = english(v);
    if (en == null) return;
    var lead = /^\s*/.exec(v)[0];
    var trail = /\s*$/.exec(v)[0];
    changed.push([node, null, v]);
    node.nodeValue = lead + en + trail;
  }

  function translateAttrs(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      if (!el.hasAttribute || !el.hasAttribute(a)) continue;
      var v = el.getAttribute(a);
      var en = english(v);
      if (en == null) continue;
      changed.push([el, a, v]);
      el.setAttribute(a, en);
    }
  }

  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { translateText(root); return; }
    if (root.nodeType !== 1) return;
    var tag = root.nodeName;
    if (tag === 'SCRIPT' || tag === 'STYLE') return;
    translateAttrs(root);
    var kids = root.childNodes;
    for (var i = 0; i < kids.length; i++) walk(kids[i]);
  }

  function toEnglish() {
    document.documentElement.setAttribute('lang', 'en');
    var t = english(document.title);
    if (t != null) { changed.push([document, 'title', document.title]); document.title = t; }
    var metas = document.querySelectorAll('head meta[content]');
    for (var i = 0; i < metas.length; i++) translateAttrs(metas[i]);
    walk(document.body);
    if (!observer && typeof MutationObserver === 'function') {
      observer = new MutationObserver(function (list) {
        for (var i = 0; i < list.length; i++) {
          var m = list[i];
          if (m.type === 'characterData') translateText(m.target);
          else for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j]);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
  }

  function toGreek() {
    if (observer) { observer.disconnect(); observer = null; }
    for (var i = changed.length - 1; i >= 0; i--) {
      var c = changed[i];
      if (c[0] === document) document.title = c[2];
      else if (c[1]) c[0].setAttribute(c[1], c[2]);
      else c[0].nodeValue = c[2];
    }
    changed = [];
    document.documentElement.setAttribute('lang', 'el');
  }

  function set(lang) {
    if (lang === current) return;
    current = lang;
    if (lang === 'en') toEnglish(); else toGreek();
  }

  function pick() {
    var saved = null, userSet = false;
    try { saved = localStorage.getItem('app_lang'); userSet = localStorage.getItem('app_lang_user_set') === 'true'; } catch (e) { }
    if (userSet && (saved === 'el' || saved === 'en')) return saved;
    var geo = window.__BA_GEO && window.__BA_GEO.lang;
    if (geo === 'el' || geo === 'en') return geo;
    if (saved === 'el' || saved === 'en') return saved;
    return /^el/i.test(navigator.language || '') ? 'el' : 'en';
  }

  window.baSiteLang = {
    set: set,
    get: function () { return current; },
    t: function (s) { return current === 'en' ? (english(s) || s) : s; },
    english: english
  };

  // The pages' own EL/EN buttons now switch the page too.
  var pageSet = window.setLandingLanguage;
  if (typeof pageSet === 'function') {
    window.setLandingLanguage = function (lang, notify) {
      pageSet(lang, notify);
      set(lang);
    };
  }
  window.baSiteChoose = function (lang) {
    try { localStorage.setItem('app_lang_user_set', 'true'); localStorage.setItem('app_lang', lang); } catch (e) { }
    set(lang);
    var els = document.querySelectorAll('[data-site-lang]');
    for (var i = 0; i < els.length; i++) els[i].classList.toggle('active', els[i].getAttribute('data-site-lang') === lang);
  };

  set(pick());
  var marks = document.querySelectorAll('[data-site-lang]');
  for (var k = 0; k < marks.length; k++) marks[k].classList.toggle('active', marks[k].getAttribute('data-site-lang') === current);
  var a = document.querySelectorAll('#landing-lang-el, .landing-lang-el');
  var b = document.querySelectorAll('#landing-lang-en, .landing-lang-en');
  for (var x = 0; x < a.length; x++) a[x].classList.toggle('active', current === 'el');
  for (var y = 0; y < b.length; y++) b[y].classList.toggle('active', current === 'en');
})();
