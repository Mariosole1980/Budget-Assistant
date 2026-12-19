/**
 * js/searchWebView.js
 *
 * Search on the web (wide screens only; the phone app and narrow browsers keep
 * the existing search overlay).
 *
 * A centered window: the search box on top, results on the left, every filter
 * open on the right. Nothing is listed until you type or pick a filter (recent
 * searches and quick filters are shown instead). Results that already happened
 * come first, one line each, grouped by month; future ones (recurring
 * instalments not yet due) stay behind "+N έρχονται" in the summary line. The
 * word you typed is highlighted in the name. ↑ ↓ move, Enter opens, Esc closes.
 * "Επιλογή πολλών" opens the classic overlay in select mode for bulk actions.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SearchWebView = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var RECENT_KEY = 'ba_search_recent_v1';
  var PAGE = 100;

  // ------------------------------------------------------------ pure helpers
  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ς/g, 'σ');
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  /** Escaped text with the first match of q wrapped in <mark> (accent/case-insensitive). */
  function highlight(text, q) {
    text = String(text || '');
    var nq = norm(String(q || '').trim());
    if (!nq) return esc(text);
    // one normalized char per original char, so indexes line up
    var n = '';
    for (var i = 0; i < text.length; i++) {
      var c = norm(text[i]);
      n += c.length === 1 ? c : (text[i].toLowerCase().charAt(0) || ' ');
    }
    var at = n.indexOf(nq);
    if (at < 0) return esc(text);
    return esc(text.slice(0, at)) + '<mark>' + esc(text.slice(at, at + nq.length)) + '</mark>' + esc(text.slice(at + nq.length));
  }
  function ymd(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  /** Date range for a period choice: all | month | year | prev | custom. */
  function periodRange(period, now, from, to) {
    now = now || new Date();
    var y = now.getFullYear(), m = now.getMonth();
    if (period === 'month') return { start: ymd(new Date(y, m, 1)), end: ymd(new Date(y, m + 1, 0)) };
    if (period === 'prev') return { start: ymd(new Date(y, m - 1, 1)), end: ymd(new Date(y, m, 0)) };
    if (period === 'year') return { start: y + '-01-01', end: y + '-12-31' };
    if (period === 'custom') return { start: from || '', end: to || '' };
    return { start: '', end: '' };
  }
  function hasFilters(f) {
    return !!(f.period !== 'all' || f.type || f.cat || f.acc || f.member || f.photo || f.min !== '' || f.max !== '');
  }
  function dayOf(t) { return String(t.date || '').split('T')[0].split(' ')[0]; }
  /**
   * Split matches into done (date <= today, newest first) and future (oldest
   * first), with totals for the done ones. `amountOf(t)` gives the display amount.
   */
  function buildModel(list, today, amountOf) {
    amountOf = amountOf || function (t) { return parseFloat(t.amount) || 0; };
    var done = [], future = [], income = 0, expense = 0;
    (list || []).forEach(function (t) {
      if (!t || t.status === 'deleted' || t.deleted_at) return;
      if (dayOf(t) > today) { future.push(t); return; }
      done.push(t);
      if (t.type === 'income') income += amountOf(t);
      else if (t.type === 'expense') expense += amountOf(t);
    });
    done.sort(function (a, b) { return dayOf(b).localeCompare(dayOf(a)) || String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    future.sort(function (a, b) { return dayOf(a).localeCompare(dayOf(b)); });
    return { done: done, future: future, income: income, expense: expense };
  }
  /** Group a sorted list by YYYY-MM, keeping order, with per-month totals. */
  function byMonth(list, amountOf) {
    amountOf = amountOf || function (t) { return parseFloat(t.amount) || 0; };
    var out = [], cur = null;
    list.forEach(function (t) {
      var k = dayOf(t).slice(0, 7);
      if (!cur || cur.key !== k) { cur = { key: k, items: [], income: 0, expense: 0 }; out.push(cur); }
      cur.items.push(t);
      if (t.type === 'income') cur.income += amountOf(t);
      else if (t.type === 'expense') cur.expense += amountOf(t);
    });
    return out;
  }
  function addRecent(list, q) {
    q = String(q || '').trim();
    if (q.length < 2) return list || [];
    var nq = norm(q);
    var out = [q].concat((list || []).filter(function (x) { return norm(x) !== nq; }));
    return out.slice(0, 6);
  }

  // ------------------------------------------------------------ browser side
  var S = null; // open state
  function st() { return (typeof window !== 'undefined' && window.state) || {}; }
  function isElLang() { return st().lang !== 'en'; }
  function shouldUse() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    if (window.__swClassic) return false;
    var c = window.Capacitor;
    if (c && typeof c.isNativePlatform === 'function' && c.isNativePlatform()) return false;
    return document.documentElement.classList.contains('web-mode') && window.innerWidth >= 900;
  }
  function recent() { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') || []; } catch (e) { return []; } }
  function saveRecent(q) { try { localStorage.setItem(RECENT_KEY, JSON.stringify(addRecent(recent(), q))); } catch (e) { /* full */ } }
  function cur() { try { return getDisplayCurrency(); } catch (e) { return 'EUR'; } }
  function amt(t) {
    try { return CurrencyService.displayAmount(t, cur()); } catch (e) { return parseFloat(t.amount) || 0; }
  }
  function money(v) {
    var sym = '€';
    try { sym = getCurrencySymbol(); } catch (e) { /* default */ }
    var txt;
    try { txt = formatDisplayAmount(v, cur()); } catch (e) { txt = v.toFixed(2).replace('.', ','); }
    return sym + ' ' + txt;
  }
  var MON_EL = ['Ιανουάριος', 'Φεβρουάριος', 'Μάρτιος', 'Απρίλιος', 'Μάιος', 'Ιούνιος', 'Ιούλιος', 'Αύγουστος', 'Σεπτέμβριος', 'Οκτώβριος', 'Νοέμβριος', 'Δεκέμβριος'];
  var MON_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var SH_EL = ['Ιαν', 'Φεβ', 'Μαρ', 'Απρ', 'Μαΐ', 'Ιουν', 'Ιουλ', 'Αυγ', 'Σεπ', 'Οκτ', 'Νοε', 'Δεκ'];
  var SH_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function freshFilters() {
    return { q: '', period: 'all', from: '', to: '', type: '', cat: '', acc: '', member: '', photo: '', min: '', max: '' };
  }

  function open(initialQuery) {
    if (!S) build();
    S.f = freshFilters();
    S.f.q = initialQuery || '';
    S.limit = PAGE;
    S.showFuture = false;
    S.sel = -1;
    S.root.classList.add('active');
    document.documentElement.classList.add('sw-open');
    S.input.value = S.f.q;
    fillSelects();
    render();
    setTimeout(function () { try { S.input.focus(); } catch (e) { /* ignore */ } }, 30);
  }
  function close() {
    if (!S || !S.root.classList.contains('active')) return;
    if (S.f.q && S.lastCount) saveRecent(S.f.q);
    S.root.classList.remove('active');
    document.documentElement.classList.remove('sw-open');
  }
  function isOpen() { return !!(S && S.root.classList.contains('active')); }

  function build() {
    var isEl = isElLang();
    var root = document.createElement('div');
    root.id = 'search-web';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.innerHTML =
      '<div class="sw-dim"></div>' +
      '<div class="sw-box">' +
        '<div class="sw-head">' +
          '<label class="sw-input"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>' +
            '<input type="text" id="sw-q" autocomplete="off" spellcheck="false">' +
            '<button type="button" class="sw-clear" id="sw-clear" aria-label="' + (isEl ? 'Καθαρισμός' : 'Clear') + '"><i class="fa-solid fa-xmark"></i></button>' +
            '<kbd>Esc</kbd></label>' +
        '</div>' +
        '<div class="sw-cols">' +
          '<div class="sw-results" id="sw-results"></div>' +
          '<aside class="sw-filters" id="sw-filters"></aside>' +
        '</div>' +
      '</div>';
    document.body.appendChild(root);
    S = { root: root, input: root.querySelector('#sw-q'), results: root.querySelector('#sw-results'), filters: root.querySelector('#sw-filters') };
    root.querySelector('.sw-dim').addEventListener('click', close);
    var t = null;
    S.input.addEventListener('input', function () {
      clearTimeout(t);
      t = setTimeout(function () { S.f.q = S.input.value; S.limit = PAGE; S.showFuture = false; S.sel = -1; render(); }, 150);
    });
    S.input.addEventListener('keydown', onKey);
    root.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } });
    root.querySelector('#sw-clear').addEventListener('click', function () { S.input.value = ''; S.f.q = ''; render(); S.input.focus(); });
    S.results.addEventListener('click', onResultsClick);
    S.filters.addEventListener('click', onFilterClick);
    S.filters.addEventListener('change', onFilterChange);
    renderFilters();
  }

  function rows() { return S.results.querySelectorAll('.sw-row'); }
  function setSel(i) {
    var r = rows();
    if (!r.length) { S.sel = -1; return; }
    S.sel = Math.max(0, Math.min(r.length - 1, i));
    r.forEach(function (el, k) { el.classList.toggle('sel', k === S.sel); });
    var el = r[S.sel];
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }
  function onKey(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(S.sel + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(S.sel - 1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      var r = rows();
      var el = r[S.sel >= 0 ? S.sel : 0];
      if (el) openTx(el.getAttribute('data-id'));
    }
  }
  function openTx(id) {
    var t = (st().transactions || []).find(function (x) { return String(x.id) === String(id); });
    if (!t) return;
    if (S.f.q) saveRecent(S.f.q);
    close();
    if (typeof window.openEditTransactionModal === 'function') window.openEditTransactionModal(t);
  }
  function onResultsClick(e) {
    var row = e.target.closest('.sw-row');
    if (row) { openTx(row.getAttribute('data-id')); return; }
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var act = b.getAttribute('data-act'), v = b.getAttribute('data-v');
    if (act === 'recent') { S.input.value = v; S.f.q = v; render(); S.input.focus(); }
    else if (act === 'quick') { applyQuick(v); }
    else if (act === 'future') { S.showFuture = !S.showFuture; render(); }
    else if (act === 'more') { S.limit += PAGE; render(); }
    else if (act === 'reset') { var q = S.f.q; S.f = freshFilters(); S.f.q = q; fillSelects(); render(); }
    else if (act === 'bulk') { openClassicSelect(); }
  }
  function applyQuick(v) {
    if (v === 'month') S.f.period = 'month';
    else if (v === 'prev') S.f.period = 'prev';
    else if (v === 'expense' || v === 'income') S.f.type = v;
    else if (v === 'photo') S.f.photo = 'has_photo';
    else if (v === 'over100') S.f.min = '100';
    fillSelects();
    render();
  }
  function onFilterClick(e) {
    var b = e.target.closest('button[data-k]');
    if (!b) return;
    S.f[b.getAttribute('data-k')] = b.getAttribute('data-v');
    S.limit = PAGE; S.sel = -1;
    render();
  }
  function onFilterChange(e) {
    var el = e.target;
    var k = el.getAttribute('data-k');
    if (!k) return;
    S.f[k] = el.value;
    if ((k === 'from' || k === 'to') && el.value) S.f.period = 'custom';
    S.limit = PAGE; S.sel = -1;
    render();
  }

  function chip(k, v, label, title) {
    return '<button type="button" class="sw-chip" data-k="' + k + '" data-v="' + esc(v) + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + label + '</button>';
  }
  function renderFilters() {
    var isEl = isElLang();
    S.filters.innerHTML =
      '<div class="sw-sec">' + (isEl ? 'Περίοδος' : 'Period') + '</div>' +
      '<div class="sw-chips">' + chip('period', 'all', isEl ? 'Όλη' : 'All') + chip('period', 'month', isEl ? 'Μήνας' : 'Month') +
        chip('period', 'year', isEl ? 'Έτος' : 'Year') + chip('period', 'custom', isEl ? 'Από–έως' : 'From–to') + '</div>' +
      '<div class="sw-range sw-dates"><input type="date" data-k="from" aria-label="' + (isEl ? 'Από' : 'From') + '"><input type="date" data-k="to" aria-label="' + (isEl ? 'Έως' : 'To') + '"></div>' +
      '<div class="sw-sec">' + (isEl ? 'Τύπος' : 'Type') + '</div>' +
      '<div class="sw-chips">' + chip('type', '', isEl ? 'Όλα' : 'All') + chip('type', 'expense', isEl ? 'Έξοδα' : 'Expenses') +
        chip('type', 'income', isEl ? 'Έσοδα' : 'Income') + chip('type', 'transfer', isEl ? 'Μεταφορές' : 'Transfers') + '</div>' +
      '<div class="sw-sec">' + (isEl ? 'Κατηγορία' : 'Category') + '</div>' +
      '<select class="sw-select" data-k="cat"></select>' +
      '<div class="sw-sec">' + (isEl ? 'Λογαριασμός' : 'Account') + '</div>' +
      '<select class="sw-select" data-k="acc"></select>' +
      '<div class="sw-sec sw-member-sec">' + (isEl ? 'Μέλος' : 'Member') + '</div>' +
      '<div class="sw-chips sw-members"></div>' +
      '<div class="sw-sec">' + (isEl ? 'Ποσό' : 'Amount') + '</div>' +
      '<div class="sw-range"><input type="number" min="0" step="0.01" data-k="min" placeholder="' + (isEl ? 'από €' : 'from €') + '"><input type="number" min="0" step="0.01" data-k="max" placeholder="' + (isEl ? 'έως €' : 'to €') + '"></div>' +
      '<div class="sw-sec">' + (isEl ? 'Απόδειξη' : 'Receipt') + '</div>' +
      '<div class="sw-chips">' + chip('photo', '', isEl ? 'Όλες' : 'All') + chip('photo', 'has_photo', isEl ? 'Με' : 'With') + chip('photo', 'no_photo', isEl ? 'Χωρίς' : 'Without') + '</div>' +
      '<div class="sw-keys"><kbd>↑</kbd> <kbd>↓</kbd> ' + (isEl ? 'μετακίνηση' : 'move') + ' · <kbd>Enter</kbd> ' + (isEl ? 'άνοιγμα' : 'open') + ' · <kbd>Esc</kbd> ' + (isEl ? 'κλείσιμο' : 'close') + '</div>';
  }
  function fillSelects() {
    var isEl = isElLang();
    var s = st();
    var catSel = S.filters.querySelector('select[data-k="cat"]');
    var cats = (s.categories || []).slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'el'); });
    var dn = function (n) { try { return getCategoryDisplayName(n); } catch (e) { return n; } };
    catSel.innerHTML = '<option value="">' + (isEl ? 'Όλες' : 'All') + '</option>' +
      cats.map(function (c) { return '<option value="' + esc(c.name) + '">' + esc(dn(c.name)) + (c.type === 'income' ? (isEl ? ' (έσοδο)' : ' (income)') : '') + '</option>'; }).join('');
    catSel.value = S.f.cat;
    var accSel = S.filters.querySelector('select[data-k="acc"]');
    var names = [];
    (s.accounts || []).forEach(function (a) { if (a && a.name && names.indexOf(a.name) < 0) names.push(a.name); });
    accSel.innerHTML = '<option value="">' + (isEl ? 'Όλοι' : 'All') + '</option>' + names.map(function (n) { return '<option value="' + esc(n) + '">' + esc(n) + '</option>'; }).join('');
    accSel.value = S.f.acc;
    var profiles = (s.familyProfiles || []).slice();
    if (!profiles.length && s.currentUser) {
      profiles.push({ id: s.currentUser.id, display_name: (s.userProfile && s.userProfile.display_name) || s.currentUser.email });
      if (s.partnerProfile) profiles.push(s.partnerProfile);
    }
    var mem = S.filters.querySelector('.sw-members');
    var show = profiles.length > 1;
    mem.style.display = show ? '' : 'none';
    S.filters.querySelector('.sw-member-sec').style.display = show ? '' : 'none';
    mem.innerHTML = chip('member', '', isEl ? 'Όλα' : 'All') + profiles.map(function (p) {
      var name = p.display_name || String(p.email || '').split('@')[0] || '?';
      var ini;
      try { ini = getMemberInitials(p); } catch (e) { ini = name.slice(0, 2).toUpperCase(); }
      return chip('member', p.id, esc(ini), name);
    }).join('');
    S.filters.querySelector('input[data-k="from"]').value = S.f.from;
    S.filters.querySelector('input[data-k="to"]').value = S.f.to;
    S.filters.querySelector('input[data-k="min"]').value = S.f.min;
    S.filters.querySelector('input[data-k="max"]').value = S.f.max;
  }
  function syncChips() {
    S.filters.querySelectorAll('.sw-chip').forEach(function (b) {
      b.classList.toggle('on', S.f[b.getAttribute('data-k')] === b.getAttribute('data-v'));
    });
    S.filters.querySelector('.sw-dates').style.display = S.f.period === 'custom' ? '' : 'none';
    var cs = S.filters.querySelector('select[data-k="cat"]'); if (cs.value !== S.f.cat) cs.value = S.f.cat;
    var as = S.filters.querySelector('select[data-k="acc"]'); if (as.value !== S.f.acc) as.value = S.f.acc;
    var mi = S.filters.querySelector('input[data-k="min"]'); if (document.activeElement !== mi) mi.value = S.f.min;
  }

  function rowHtml(t, q, isEl, future) {
    var info = {};
    try { info = getCategoryInfo(t.category, t.type) || {}; } catch (e) { /* none */ }
    var icon = info.icon || '';
    var iconHtml = String(icon).indexOf('fa-') === 0 ? '<i class="' + esc(icon) + '"></i>' : esc(icon);
    var catName = '';
    try { catName = getCategoryDisplayName(t.category); } catch (e) { catName = t.category || ''; }
    catName = String(catName || '').replace(/^[^\p{L}\p{N}]+/u, '');
    var sub = '';
    if (t.subcategory) { try { sub = getSubcategoryDisplayName(t.subcategory, t.category); } catch (e) { sub = t.subcategory; } }
    var title = (t.note && t.note.trim()) || (t.description && t.description.trim()) || sub || catName;
    var accName = function (n) { try { return getAccountDisplayName(n) || n || ''; } catch (e) { return n || ''; } };
    var acc = t.type === 'transfer' ? accName(t.account_from) + ' → ' + accName(t.account_to) : accName(t.account_from);
    var badge = '';
    try { badge = getMemberBadgeHTML(t) || ''; } catch (e) { /* none */ }
    var d = dayOf(t);
    var mo = +d.slice(5, 7) - 1;
    var thisYear = String(new Date().getFullYear());
    var dateTxt = (+d.slice(8, 10)) + ' ' + (isEl ? SH_EL : SH_EN)[mo] + (d.slice(0, 4) !== thisYear ? ' ' + d.slice(0, 4) : '');
    var cls = t.type === 'expense' ? 'exp' : t.type === 'income' ? 'inc' : 'trf';
    var sign = t.type === 'expense' ? '−' : t.type === 'income' ? '+' : '';
    var meta = esc(catName) + (sub && sub !== title ? ' / ' + esc(sub) : '') + (acc ? ' · ' + esc(acc) : '');
    return '<div class="sw-row' + (future ? ' fut' : '') + '" data-id="' + esc(t.id) + '" role="button" tabindex="-1">' +
      '<span class="sw-ic" style="color:' + esc(info.color || '#94a3b8') + '">' + iconHtml + '</span>' +
      '<span class="sw-main"><span class="sw-name">' + highlight(title, q) + badge + '</span><span class="sw-meta">' + meta + '</span></span>' +
      '<span class="sw-amt"><span class="' + cls + '">' + sign + money(amt(t)) + '</span><span class="sw-date">' + (future ? (isEl ? 'Προγραμματισμένη · ' : 'Scheduled · ') : '') + dateTxt + '</span></span>' +
      '</div>';
  }
  function monthHead(g, isEl) {
    var mo = +g.key.slice(5, 7) - 1;
    var tot = (g.income ? '<span class="inc">+' + money(g.income) + '</span>' : '') +
      (g.income && g.expense ? ' · ' : '') + (g.expense ? '<span class="exp">−' + money(g.expense) + '</span>' : '');
    return '<div class="sw-month"><span>' + (isEl ? MON_EL : MON_EN)[mo] + ' ' + g.key.slice(0, 4) + '</span><span>' + tot + '</span></div>';
  }

  function render() {
    var isEl = isElLang();
    var f = S.f;
    syncChips();
    S.input.placeholder = isEl ? 'Γράψε όνομα, κατηγορία, λογαριασμό ή ποσό' : 'Type a name, category, account or amount';
    var q = String(f.q || '').trim();
    if (!q && !hasFilters(f)) {
      S.lastCount = 0;
      var rec = recent();
      S.results.innerHTML =
        (rec.length ? '<div class="sw-sec">' + (isEl ? 'Πρόσφατες αναζητήσεις' : 'Recent searches') + '</div>' +
          rec.map(function (r) { return '<button type="button" class="sw-recent" data-act="recent" data-v="' + esc(r) + '"><i class="fa-solid fa-clock-rotate-left"></i>' + esc(r) + '</button>'; }).join('') : '') +
        '<div class="sw-sec">' + (isEl ? 'Γρήγορα' : 'Quick') + '</div><div class="sw-chips">' +
        [['month', isEl ? 'Αυτός ο μήνας' : 'This month'], ['prev', isEl ? 'Προηγούμενος μήνας' : 'Last month'], ['expense', isEl ? 'Μόνο έξοδα' : 'Expenses only'],
          ['income', isEl ? 'Μόνο έσοδα' : 'Income only'], ['photo', isEl ? 'Με απόδειξη' : 'With receipt'], ['over100', isEl ? 'Πάνω από 100 €' : 'Over €100']]
          .map(function (x) { return '<button type="button" class="sw-chip" data-act="quick" data-v="' + x[0] + '">' + x[1] + '</button>'; }).join('') +
        '</div>';
      return;
    }
    var range = periodRange(f.period, new Date(), f.from, f.to);
    var svc = typeof window !== 'undefined' && window.SearchFilterService;
    var list = (svc && svc.filterTransactions)
      ? svc.filterTransactions(st().transactions || [], {
        query: q, filterType: f.type, filterAcc: f.acc, filterCat: f.cat, filterMember: f.member, filterPhoto: f.photo,
        minAmt: f.min === '' ? null : parseFloat(f.min), maxAmt: f.max === '' ? null : parseFloat(f.max),
        dateStart: range.start, dateEnd: range.end
      }) : [];
    var m = buildModel(list, ymd(new Date()), amt);
    S.lastCount = m.done.length + m.future.length;
    var html = '<div class="sw-sum"><span><b>' + m.done.length + '</b> ' +
      (isEl ? (m.done.length === 1 ? 'κίνηση έγινε' : 'κινήσεις έγιναν') : (m.done.length === 1 ? 'transaction' : 'transactions')) + '</span>' +
      (m.future.length ? '<button type="button" class="sw-up' + (S.showFuture ? ' on' : '') + '" data-act="future">' +
        (S.showFuture ? (isEl ? 'Κρύψε όσες έρχονται' : 'Hide upcoming') : '+' + m.future.length + ' ' + (isEl ? (m.future.length === 1 ? 'έρχεται' : 'έρχονται') : 'upcoming')) + '</button>' : '') +
      '<span class="sw-tot">' +
      (m.income ? (isEl ? 'Έσοδα ' : 'Income ') + '<b class="inc">' + money(m.income) + '</b>' : '') + (m.income && m.expense ? ' · ' : '') +
      (m.expense ? (isEl ? 'Έξοδα ' : 'Expenses ') + '<b class="exp">' + money(m.expense) + '</b>' : '') +
      '</span>' + (S.lastCount ? '<button type="button" class="sw-bulk" data-act="bulk">' + (isEl ? 'Επιλογή πολλών' : 'Select several') + '</button>' : '') + '</div>';
    if (!S.lastCount) {
      html += '<div class="sw-empty"><i class="fa-solid fa-magnifying-glass"></i><b>' + (isEl ? 'Δεν βρέθηκε κάτι' : 'Nothing found') + '</b><span>' +
        (isEl ? 'Δοκίμασε άλλη λέξη ή ' : 'Try another word or ') + '<button type="button" data-act="reset">' + (isEl ? 'καθάρισε τα φίλτρα' : 'clear the filters') + '</button></span></div>';
    }
    // Upcoming ones (recurring not yet due, instalments) sit on top when opened
    // from the summary line; the totals above count only what already happened.
    if (m.future.length && S.showFuture) {
      html += '<div class="sw-month sw-month-up"><span>' + (isEl ? 'Έρχονται' : 'Upcoming') + '</span><span>' + m.future.length + '</span></div>' +
        m.future.slice(0, 200).map(function (t) { return rowHtml(t, q, isEl, true); }).join('');
    }
    var shown = m.done.slice(0, S.limit);
    byMonth(shown, amt).forEach(function (g) {
      html += monthHead(g, isEl) + g.items.map(function (t) { return rowHtml(t, q, isEl, false); }).join('');
    });
    if (m.done.length > S.limit) {
      html += '<button type="button" class="sw-link" data-act="more">' +
        (isEl ? 'Δείξε περισσότερες (' + (m.done.length - S.limit) + ' ακόμα)' : 'Show more (' + (m.done.length - S.limit) + ' left)') + '</button>';
    }
    S.results.innerHTML = html;
    if (S.sel >= 0) setSel(S.sel);
  }

  /** Bulk actions live in the classic overlay: open it with the same words, in select mode. */
  function openClassicSelect() {
    var q = S.f.q;
    close();
    window.__swClassic = true;
    try { if (typeof window.openSearchOverlay === 'function') window.openSearchOverlay(); } finally { window.__swClassic = false; }
    var inp = document.getElementById('search-input');
    if (inp) inp.value = q || '';
    if (typeof window.handleSearchChange === 'function') window.handleSearchChange();
    if (typeof window.toggleSearchSelectMode === 'function' && !st().searchSelectMode) window.toggleSearchSelectMode();
  }

  return {
    shouldUse: shouldUse,
    open: open,
    close: close,
    isOpen: isOpen,
    // pure, for tests
    highlight: highlight,
    periodRange: periodRange,
    buildModel: buildModel,
    byMonth: byMonth,
    addRecent: addRecent,
    hasFilters: hasFilters
  };
});
