/**
 * SettleUpFormView — the «Ποιος χρωστάει» block in the transaction form.
 *
 * Shown only when the family has Settle-Up turned on and the transaction is a
 * one-off expense (recurring templates are left as they are). It lets the user:
 *  1. mark this expense Κοινό / Προσωπικό (the category gives the default),
 *  2. say who paid («Πλήρωσε»), when someone else paid,
 *  3. with 3+ participants, say who it is shared with («Μοιράζεται με»).
 * A line underneath shows what this expense adds to «Ποιος χρωστάει».
 *
 * Only what the user changed is saved: read() returns split / paid_by /
 * split_with for the fields they touched, so an untouched expense keeps
 * following its category exactly as before.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SettleUpFormView = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var _st = null;       // { split, payer, withIds, recorder, touched: {split,payer,with} }
  var _timer = null;
  var _sig = '';

  function S() { return (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {}; }
  function isElLang() { return (S().lang || 'el') === 'el'; }
  function svc() { return typeof SettleUpService !== 'undefined' ? SettleUpService : (typeof window !== 'undefined' ? window.SettleUpService : null); }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) { return (Math.round(n * 100) / 100).toFixed(2).replace('.', ',') + ' €'; }
  function byId(id) { return typeof document !== 'undefined' ? document.getElementById(id) : null; }

  /** "1.234,50" / "80,00" / "80.5" → number. */
  function parseAmount(v) {
    var s = String(v == null ? '' : v).replace(/[^\d.,-]/g, '');
    if (s.indexOf(',') !== -1) s = s.replace(/\./g, '').replace(',', '.');
    var n = parseFloat(s);
    return isFinite(n) ? Math.abs(n) : 0;
  }

  function currentType() {
    var b = typeof document !== 'undefined' ? document.querySelector('#transaction-modal .type-tab-btn.active') : null;
    return b ? b.getAttribute('data-type') : 'expense';
  }
  function recurringOn() {
    var p = typeof window !== 'undefined' ? window._pendingRecurringSettings : null;
    return !!(p && p.isActive === true);
  }
  function isJointAccount(name) {
    var accs = S().accounts || [];
    for (var i = 0; i < accs.length; i++) if (accs[i] && accs[i].name === name && accs[i].is_joint === true) return true;
    return false;
  }

  /** Called when the transaction form opens (tx = the one being edited, or null). */
  function load(tx) {
    var s = svc();
    var ctx = s && s.formContext ? s.formContext() : null;
    var me = ctx ? ctx.myId : null;
    var recorder = (tx && tx.user_id) || me;
    _st = {
      split: tx && (tx.split === true || tx.split === false) ? tx.split : null,
      payer: (tx && tx.paid_by) || recorder,
      withIds: tx && Array.isArray(tx.split_with) ? tx.split_with.slice() : null,
      recorder: recorder,
      touched: { split: false, payer: false, with: false }
    };
    _sig = '';
    ensureBlock();
    tick();
    if (_timer) clearInterval(_timer);
    // The amount keypad and the category picker set values without events, so
    // re-check a few times a second while the form is open (cheap: it only
    // redraws when something it shows has changed).
    _timer = setInterval(tick, 300);
  }

  function ensureBlock() {
    if (byId('su-form')) return byId('su-form');
    var pair = typeof document !== 'undefined' ? document.querySelector('#transaction-modal .txv2-pair') : null;
    if (!pair || !pair.parentNode) return null;
    var div = document.createElement('div');
    div.id = 'su-form';
    div.className = 'su-form';
    div.style.display = 'none';
    pair.parentNode.insertBefore(div, pair.nextSibling);
    return div;
  }

  function tick() {
    var modal = byId('transaction-modal');
    if (!modal || !modal.classList.contains('active')) {
      if (_timer) { clearInterval(_timer); _timer = null; }
      closePayerSheet();
      return;
    }
    var sig = [currentType(), (byId('trans-category') || {}).value, (byId('trans-amount') || {}).value,
      (byId('trans-account-from') || {}).value, recurringOn(), JSON.stringify(_st)].join('|');
    if (sig === _sig) return;
    _sig = sig;
    render();
  }

  function effectiveShared(ctx) {
    if (_st.split === true || _st.split === false) return _st.split;
    var s = svc();
    return s.categoryShared((byId('trans-category') || {}).value || '');
  }

  function nameOf(ctx, id) {
    var m = ctx.members.filter(function (x) { return x.id === id; })[0];
    if (!m) return '';
    return m.id === ctx.myId ? m.name + (isElLang() ? ' (εσύ)' : ' (you)') : m.name;
  }
  function initial(name) { return String(name || '?').trim().charAt(0).toUpperCase() || '?'; }
  function avatar(ctx, id) {
    var i = ctx.members.map(function (m) { return m.id; }).indexOf(id);
    var m = ctx.members[i];
    return '<span class="su-av su-av' + ((i % 4) + 1) + '">' + esc(initial(m ? m.name : '')) + '</span>';
  }

  function render() {
    var box = ensureBlock();
    if (!box) return;
    var s = svc();
    var ctx = s && s.formContext ? s.formContext() : null;
    if (!ctx || !_st || currentType() !== 'expense' || recurringOn()) {
      box.style.display = 'none';
      box.innerHTML = '';
      return;
    }
    var isEl = isElLang();
    var shared = effectiveShared(ctx);
    if (ctx.members.map(function (m) { return m.id; }).indexOf(_st.payer) === -1) _st.payer = ctx.myId;
    var html = '<div class="su-form-seg" role="group">' +
      '<button type="button" class="' + (shared ? 'on' : '') + '" onclick="SettleUpFormView.setShared(true)">👥 ' + (isEl ? 'Κοινό' : 'Shared') + '</button>' +
      '<button type="button" class="' + (!shared ? 'on-p' : '') + '" onclick="SettleUpFormView.setShared(false)">👤 ' + (isEl ? 'Προσωπικό' : 'Personal') + '</button>' +
      '</div>';

    if (!shared) {
      var others = ctx.members.filter(function (m) { return m.id !== ctx.myId; }).map(function (m) { return m.name; });
      html += '<div class="su-form-hint">' + (isEl
        ? 'Δεν μετράει στο «Ποιος χρωστάει».' + (others.length ? ' ' + esc(others.join(', ')) + (others.length > 1 ? ' τη βλέπουν' : ' τη βλέπει') + ' κανονικά στις κινήσεις.' : '')
        : 'Not counted in «Who owes whom». ' + (others.length ? esc(others.join(', ')) + ' still see' + (others.length > 1 ? '' : 's') + ' it in transactions.' : '')) + '</div>';
      box.innerHTML = html;
      box.style.display = '';
      return;
    }

    html += '<button type="button" class="su-form-row" onclick="SettleUpFormView.openPayer()">' +
      '<span class="su-form-l">' + (isEl ? 'Πλήρωσε' : 'Paid by') + '</span>' +
      '<span class="su-form-v">' + avatar(ctx, _st.payer) + esc(nameOf(ctx, _st.payer)) + ' <i class="fa-solid fa-chevron-down"></i></span></button>';

    var withIds = _st.withIds && _st.withIds.length ? _st.withIds : ctx.members.map(function (m) { return m.id; });
    if (ctx.members.length >= 3) {
      html += '<div class="su-form-l su-form-l2">' + (isEl ? 'Μοιράζεται με' : 'Shared with') + '</div><div class="su-form-chips">' +
        ctx.members.map(function (m) {
          var on = withIds.indexOf(m.id) !== -1;
          return '<button type="button" class="su-chip' + (on ? '' : ' off') + '" onclick="SettleUpFormView.toggleWith(\'' + esc(m.id) + '\')">' + avatar(ctx, m.id) + esc(m.name) + '</button>';
        }).join('') + '</div>';
    }

    var amount = parseAmount((byId('trans-amount') || {}).value);
    var acc = (byId('trans-account-from') || {}).value || '';
    var line = '';
    if (isJointAccount(acc)) {
      line = '<div class="su-form-res su-amber">⚖️ ' + (isEl ? 'Από κοινό λογαριασμό: κανείς δεν χρωστάει' : 'From a joint account: nobody owes anything') + '</div>';
    } else if (amount > 0) {
      var sub = _st.withIds && _st.withIds.length && _st.withIds.length < ctx.members.length ? _st.withIds : null;
      var tr = s.previewExpense(amount, _st.payer, sub, ctx);
      var count = sub ? sub.length : ctx.members.length;
      var equal = Object.keys(ctx.ratio).every(function (k) { return Math.abs(ctx.ratio[k] - 1 / ctx.members.length) < 0.001; });
      var each = equal && count > 2 ? money(amount / count) + (isEl ? ' ο καθένας · ' : ' each · ') : '';
      if (!tr.length) {
        line = '<div class="su-form-res su-amber">⚖️ ' + (isEl ? 'Δεν χρεώνεται κανείς άλλος' : 'Nobody else is charged') + '</div>';
      } else {
        var txt = tr.map(function (t) {
          var from = ctx.members.filter(function (m) { return m.id === t.from; })[0];
          var to = ctx.members.filter(function (m) { return m.id === t.to; })[0];
          if (!from || !to) return '';
          if (isEl) return (t.to === ctx.myId ? esc(from.name) + ' σου χρωστάει ' : (t.from === ctx.myId ? 'Χρωστάς → ' + esc(to.name) + ' ' : esc(from.name) + ' → ' + esc(to.name) + ' ')) + money(t.amount);
          return (t.to === ctx.myId ? esc(from.name) + ' owes you ' : (t.from === ctx.myId ? 'You owe → ' + esc(to.name) + ' ' : esc(from.name) + ' → ' + esc(to.name) + ' ')) + money(t.amount);
        }).filter(Boolean);
        line = '<div class="su-form-res">⚖️ ' + each + txt.join(' · ') + '</div>';
      }
    }
    box.innerHTML = html + line;
    box.style.display = '';
  }

  function setShared(v) {
    if (!_st) return;
    _st.split = !!v;
    _st.touched.split = true;
    render();
  }

  function toggleWith(id) {
    var s = svc();
    var ctx = s && s.formContext ? s.formContext() : null;
    if (!ctx || !_st) return;
    var all = ctx.members.map(function (m) { return m.id; });
    var cur = _st.withIds && _st.withIds.length ? _st.withIds.filter(function (x) { return all.indexOf(x) !== -1; }) : all.slice();
    var i = cur.indexOf(id);
    if (i !== -1) {
      if (cur.length <= 1) return; // at least one person shares it
      cur.splice(i, 1);
    } else {
      cur.push(id);
    }
    _st.withIds = cur.length === all.length ? null : cur;
    _st.touched.with = true;
    render();
  }

  function openPayer() {
    var s = svc();
    var ctx = s && s.formContext ? s.formContext() : null;
    if (!ctx || !_st || typeof document === 'undefined') return;
    closePayerSheet();
    var isEl = isElLang();
    var wrap = document.createElement('div');
    wrap.id = 'su-payer-sheet';
    wrap.className = 'su-payer-overlay';
    wrap.onclick = function (e) { if (e.target === wrap) closePayerSheet(); };
    wrap.innerHTML = '<div class="su-payer-sheet"><div class="su-payer-grab"></div>' +
      '<div class="su-payer-t">' + (isEl ? 'Ποιος πλήρωσε;' : 'Who paid?') + '</div>' +
      '<div class="su-payer-d">' + (isEl ? 'Αυτός που πλήρωσε είναι αυτός που του χρωστάνε.' : 'The person who paid is the one who is owed.') + '</div>' +
      ctx.members.map(function (m) {
        var sel = m.id === _st.payer;
        return '<button type="button" class="su-payer-opt' + (sel ? ' sel' : '') + '" onclick="SettleUpFormView.setPayer(\'' + esc(m.id) + '\')">' +
          avatar(ctx, m.id) + '<span>' + esc(m.name) + (m.id === ctx.myId ? '<small>' + (isEl ? 'εσύ' : 'you') + '</small>' : '') + '</span>' +
          (sel ? '<b>✓</b>' : '') + '</button>';
      }).join('') + '</div>';
    document.body.appendChild(wrap);
  }

  function closePayerSheet() {
    var w = byId('su-payer-sheet');
    if (w && w.parentNode) w.parentNode.removeChild(w);
  }

  function setPayer(id) {
    if (!_st) return;
    _st.payer = id;
    _st.touched.payer = true;
    closePayerSheet();
    render();
  }

  /**
   * Fields to merge into the transaction on save: only what the user changed,
   * and nothing when the block is not shown.
   */
  function read() {
    var box = byId('su-form');
    if (!_st || !box || box.style.display === 'none') return {};
    var out = {};
    if (_st.touched.split) out.split = _st.split;
    var shared = _st.split === false ? false : (_st.split === true ? true : effectiveShared());
    if (shared) {
      if (_st.touched.payer) out.paid_by = _st.payer && _st.payer !== _st.recorder ? _st.payer : null;
      if (_st.touched.with) out.split_with = _st.withIds && _st.withIds.length ? _st.withIds.slice() : null;
    }
    return out;
  }

  return {
    load: load,
    read: read,
    render: render,
    setShared: setShared,
    toggleWith: toggleWith,
    openPayer: openPayer,
    setPayer: setPayer,
    closePayerSheet: closePayerSheet,
    _parseAmount: parseAmount,
    _state: function () { return _st; }
  };
}));
