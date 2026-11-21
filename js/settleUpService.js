/**
 * SettleUpService — "Ποιος χρωστάει σε ποιον" for family members.
 *
 * Rules (see settle-up-migration.sql for the data):
 *  - Only shared expenses count: transaction.split, else the category's
 *    split_default, else shared.
 *  - Payments from a joint account (accounts.is_joint) create no debt.
 *  - The payer is transaction.paid_by, else whoever recorded it (user_id); for
 *    auto-recorded card payments that is the card holder.
 *  - Each expense is split by the family's ratio (default equal shares).
 *  - The balance is cumulative from the tracking start date, so an unpaid
 *    amount carries over to the next month; recorded settlements reduce it.
 *
 * The engine (computeSettleUp) is pure and unit-tested; the rest renders the
 * settle-up sheet and stores settings, settlements and category/account flags.
 */
(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SettleUpService = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ------------------------------------------------------------------
  // Pure engine
  // ------------------------------------------------------------------

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  function normName(s) {
    var str = String(s || '');
    try { str = str.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (e) { /* old engines */ }
    return str.toLowerCase().replace(/[^0-9a-zͰ-Ͽ]+/g, ' ').trim();
  }

  function dateOnly(d) { return String(d || '').slice(0, 10); }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function monthBounds(year, month0) {
    var last = new Date(year, month0 + 1, 0).getDate();
    return { start: year + '-' + pad2(month0 + 1) + '-01', end: year + '-' + pad2(month0 + 1) + '-' + pad2(last) };
  }

  function normalizeRatio(members, ratio) {
    var out = {}, sum = 0;
    members.forEach(function (m) {
      var v = ratio && typeof ratio[m.id] === 'number' && ratio[m.id] >= 0 ? ratio[m.id] : null;
      out[m.id] = v;
    });
    var given = members.filter(function (m) { return out[m.id] !== null; });
    if (given.length !== members.length) {
      members.forEach(function (m) { out[m.id] = 1 / members.length; });
      return out;
    }
    members.forEach(function (m) { sum += out[m.id]; });
    if (!(sum > 0)) { members.forEach(function (m) { out[m.id] = 1 / members.length; }); return out; }
    members.forEach(function (m) { out[m.id] = out[m.id] / sum; });
    return out;
  }

  /** Is this expense shared? Transaction override → category default → shared. */
  function isSharedExpense(tx, categoryDefaults) {
    if (tx.split === true || tx.split === false) return tx.split;
    var d = categoryDefaults[normName(tx.category)];
    if (d === true || d === false) return d;
    return true;
  }

  /**
   * @param {object} input
   *   transactions, members [{id,name}], categories [{name,type,split_default}],
   *   accounts [{name,is_joint}], settlements [{from_user,to_user,amount,date}],
   *   ratio {id: share}, startDate 'YYYY-MM-DD', year, month0, toBase(tx) optional
   */
  function computeSettleUp(input) {
    var members = (input.members || []).filter(function (m) { return m && m.id; });
    var memberIds = {};
    members.forEach(function (m) { memberIds[m.id] = true; });
    var ratio = normalizeRatio(members, input.ratio || null);
    var toBase = typeof input.toBase === 'function' ? input.toBase : null;

    var categoryDefaults = {};
    (input.categories || []).forEach(function (c) {
      if (!c || !c.name || (c.type && c.type !== 'expense')) return;
      if (c.split_default === true || c.split_default === false) categoryDefaults[normName(c.name)] = c.split_default;
    });
    var jointAccounts = {};
    (input.accounts || []).forEach(function (a) {
      if (a && a.name && a.is_joint === true) jointAccounts[normName(a.name)] = true;
    });

    var bounds = monthBounds(input.year, input.month0);
    var start = dateOnly(input.startDate) || bounds.start;

    var net = {}, netBefore = {}, paidMonth = {}, shareMonth = {};
    members.forEach(function (m) { net[m.id] = 0; netBefore[m.id] = 0; paidMonth[m.id] = 0; shareMonth[m.id] = 0; });

    var month = { total: 0, sharedCount: 0, personalCount: 0, jointCount: 0, items: [], settlements: [] };

    (input.transactions || []).forEach(function (tx) {
      if (!tx || tx.type !== 'expense' || tx.status === 'deleted' || tx.is_demo) return;
      var d = dateOnly(tx.date);
      if (!d || d < start || d > bounds.end) return;
      var payer = tx.paid_by || tx.user_id;
      if (!memberIds[payer]) return;
      var inMonth = d >= bounds.start;

      if (!isSharedExpense(tx, categoryDefaults)) { if (inMonth) month.personalCount++; return; }
      if (jointAccounts[normName(tx.account_from)]) { if (inMonth) month.jointCount++; return; }

      var amt = Math.abs(toBase ? Number(toBase(tx)) : Number(tx.amount)) || 0;
      if (!amt) return;
      var target = inMonth ? net : netBefore;
      target[payer] += amt;
      members.forEach(function (m) { target[m.id] -= amt * ratio[m.id]; });
      if (inMonth) {
        month.total += amt;
        month.sharedCount++;
        paidMonth[payer] += amt;
        members.forEach(function (m) { shareMonth[m.id] += amt * ratio[m.id]; });
        month.items.push({ id: tx.id, date: d, note: tx.note || tx.description || tx.category || '', category: tx.category || '', payerId: payer, account: tx.account_from || '', amount: round2(amt) });
      }
    });

    (input.settlements || []).forEach(function (s) {
      if (!s || !memberIds[s.from_user] || !memberIds[s.to_user]) return;
      var d = dateOnly(s.date);
      if (!d || d < start || d > bounds.end) return;
      var amt = Math.abs(Number(s.amount)) || 0;
      var target = d >= bounds.start ? net : netBefore;
      target[s.from_user] += amt;
      target[s.to_user] -= amt;
      if (d >= bounds.start) month.settlements.push({ id: s.id, date: d, from: s.from_user, to: s.to_user, amount: round2(amt) });
    });

    var balance = {};
    members.forEach(function (m) { balance[m.id] = round2(net[m.id] + netBefore[m.id]); });

    month.total = round2(month.total);
    month.items.sort(function (a, b) { return a.date < b.date ? 1 : -1; });

    return {
      start: start,
      ratio: ratio,
      month: month,
      members: members.map(function (m) {
        return { id: m.id, name: m.name, paid: round2(paidMonth[m.id]), share: round2(shareMonth[m.id]), share_pct: Math.round(ratio[m.id] * 100), carryOver: round2(netBefore[m.id]), balance: balance[m.id] };
      }),
      transfers: minimalTransfers(members, balance)
    };
  }

  /** Greedy debtor → creditor transfers (exact for 2 members). */
  function minimalTransfers(members, balance) {
    var debtors = [], creditors = [];
    members.forEach(function (m) {
      var b = round2(balance[m.id]);
      if (b <= -0.01) debtors.push({ id: m.id, amt: -b });
      else if (b >= 0.01) creditors.push({ id: m.id, amt: b });
    });
    debtors.sort(function (a, b) { return b.amt - a.amt; });
    creditors.sort(function (a, b) { return b.amt - a.amt; });
    var out = [], i = 0, j = 0;
    while (i < debtors.length && j < creditors.length) {
      var pay = Math.min(debtors[i].amt, creditors[j].amt);
      if (pay >= 0.01) out.push({ from: debtors[i].id, to: creditors[j].id, amount: round2(pay) });
      debtors[i].amt = round2(debtors[i].amt - pay);
      creditors[j].amt = round2(creditors[j].amt - pay);
      if (debtors[i].amt < 0.01) i++;
      if (creditors[j].amt < 0.01) j++;
    }
    return out;
  }

  // ------------------------------------------------------------------
  // App wiring (browser only)
  // ------------------------------------------------------------------

  var SETTINGS_KEY = 'settle_settings_v1';
  var SETTLEMENTS_KEY = 'settlements_v1';
  var _view = 'main';
  var _loaded = false;

  function S() { return (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {}; }
  function isEl() { return (S().lang || 'el') === 'el'; }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) { return '€ ' + round2(n).toFixed(2).replace('.', ','); }
  function readJson(key, fallback) { try { var v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? fallback : v; } catch (e) { return fallback; } }
  function writeJson(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage full / blocked */ } }
  function familyId() { var p = S().userProfile; return p && p.family_id ? p.family_id : null; }

  function getMembers() {
    var st = S();
    var myId = st.currentUser ? st.currentUser.id : null;
    var list = (st.familyProfiles || []).filter(function (p) { return p && p.id; });
    var label = function (p) {
      if (p.display_name) return p.display_name;
      if (p.email) return String(p.email).split('@')[0];
      return p.id === myId ? (isEl() ? 'Εσύ' : 'You') : (isEl() ? 'Σύντροφος' : 'Partner');
    };
    list.sort(function (a, b) { return (a.id === myId ? -1 : 0) - (b.id === myId ? -1 : 0); });
    return list.map(function (p) { return { id: p.id, name: label(p) }; });
  }

  function getSettings() {
    var all = readJson(SETTINGS_KEY, {});
    return all[familyId() || 'none'] || null;
  }
  function putSettings(s) {
    var all = readJson(SETTINGS_KEY, {});
    all[familyId() || 'none'] = s;
    writeJson(SETTINGS_KEY, all);
  }
  function getSettlements() {
    var all = readJson(SETTLEMENTS_KEY, {});
    return all[familyId() || 'none'] || [];
  }
  function putSettlements(list) {
    var all = readJson(SETTLEMENTS_KEY, {});
    all[familyId() || 'none'] = list;
    writeJson(SETTLEMENTS_KEY, all);
  }

  /** Tracking starts on the 1st of the month the feature is first opened. */
  function ensureSettings() {
    var s = getSettings();
    if (!s) {
      var now = new Date();
      s = { ratio: null, start_date: monthBounds(now.getFullYear(), now.getMonth()).start };
      putSettings(s);
    }
    return s;
  }

  function client() { var st = S(); return st.supabaseClient && st.currentUser ? st.supabaseClient : null; }

  /** Pull settings and settlements from the cloud (missing tables → local only). */
  async function loadFromCloud() {
    var c = client(), fid = familyId();
    if (!c || !fid) return;
    try {
      var r1 = await c.from('settle_settings').select('*').eq('family_id', fid).maybeSingle();
      if (!r1.error) {
        if (r1.data) putSettings({ ratio: r1.data.ratio || null, start_date: r1.data.start_date });
        else {
          var s = ensureSettings();
          await c.from('settle_settings').upsert({ family_id: fid, ratio: s.ratio, start_date: s.start_date, updated_by: S().currentUser.id });
        }
      }
      var r2 = await c.from('settlements').select('*').eq('family_id', fid).order('date', { ascending: true });
      if (!r2.error && Array.isArray(r2.data)) putSettlements(r2.data);
    } catch (e) {
      console.warn('[SettleUp] cloud load failed (offline or migration not applied):', e);
    }
  }

  function compute(year, month0) {
    var st = S();
    var s = ensureSettings();
    return computeSettleUp({
      transactions: st.transactions || [],
      members: getMembers(),
      categories: st.categories || [],
      accounts: st.accounts || [],
      settlements: getSettlements(),
      ratio: s.ratio,
      startDate: s.start_date,
      year: year,
      month0: month0,
      toBase: (typeof CurrencyService !== 'undefined' && typeof CurrencyService.toBase === 'function') ? function (tx) { return CurrencyService.toBase(tx); } : null
    });
  }

  /** Compact result for the family card. */
  function getSummary() {
    var members = getMembers();
    if (members.length < 2) return null;
    var now = new Date();
    var r = compute(now.getFullYear(), now.getMonth());
    var myId = S().currentUser ? S().currentUser.id : null;
    var mine = r.transfers.filter(function (t) { return t.from === myId || t.to === myId; })[0] || null;
    return { result: r, myTransfer: mine, myId: myId };
  }

  function nameOf(r, id) {
    var m = r.members.filter(function (x) { return x.id === id; })[0];
    return m ? m.name : '';
  }

  // ---------------- rendering ----------------

  function render() {
    var root = typeof document !== 'undefined' ? document.getElementById('settle-up-root') : null;
    if (!root) return;
    root.innerHTML = _view === 'settings' ? renderSettings() : renderMain();
  }

  function renderMain() {
    var el = isEl();
    var now = new Date();
    var r = compute(now.getFullYear(), now.getMonth());
    var myId = S().currentUser ? S().currentUser.id : null;
    var colors = ['#38bdf8', '#f472b6', '#a78bfa', '#fbbf24'];
    var total = r.month.total;

    var bars = r.members.map(function (m, i) {
      var pct = total > 0 ? Math.round((m.paid / total) * 100) : 0;
      return '<div class="su-bar-row"><div class="su-bar-label"><span>' + esc(m.name) + ' · ' + money(m.paid) + '</span>' +
        '<span class="su-muted">' + (el ? 'μερίδιο ' : 'share ') + m.share_pct + '%</span></div>' +
        '<div class="su-bar"><div style="width:' + pct + '%;background:' + colors[i % colors.length] + '"></div></div></div>';
    }).join('');

    var mine = r.transfers.filter(function (t) { return t.from === myId || t.to === myId; });
    var verdict;
    if (!r.transfers.length) {
      verdict = '<div class="su-verdict su-ok"><div class="su-v-k">' + (el ? 'Είστε πάτσι' : 'All settled') + '</div>' +
        '<div class="su-v-s">' + (el ? 'Κανείς δεν χρωστάει σε κανέναν.' : 'No one owes anything.') + '</div></div>';
    } else {
      var t = mine[0] || r.transfers[0];
      var me = r.members.filter(function (m) { return m.id === myId; })[0];
      // Carry-over is shown only when it points the same way as the debt.
      var payerSide = t.from === myId ? -1 : (t.to === myId ? 1 : 0);
      var carry = (me && payerSide && me.carryOver * payerSide > 0) ? Math.min(Math.abs(me.carryOver), t.amount) : 0;
      var heading = t.from === myId
        ? (el ? 'Πρέπει να δώσεις σε ' : 'You owe ') + esc(nameOf(r, t.to))
        : (t.to === myId ? esc(nameOf(r, t.from)) + (el ? ' σου χρωστάει' : ' owes you') : esc(nameOf(r, t.from)) + ' → ' + esc(nameOf(r, t.to)));
      var parts = [];
      if (carry >= 0.01) parts.push((el ? 'μαζί με ' : 'incl. ') + money(carry) + (el ? ' από προηγούμενους μήνες' : ' from earlier months'));
      var excluded = [];
      if (r.month.personalCount) excluded.push(r.month.personalCount + (el ? ' προσωπικά' : ' personal'));
      if (r.month.jointCount) excluded.push(r.month.jointCount + (el ? ' από κοινό λογαριασμό' : ' from a joint account'));
      if (excluded.length) parts.push((el ? 'Δεν μετράνε: ' : 'Not counted: ') + excluded.join(', '));
      var btnLabel = t.from === myId ? (el ? 'Εξόφληση ' : 'Settle ') + money(t.amount) : (el ? 'Λήψη ' : 'Received ') + money(t.amount);
      verdict = '<div class="su-verdict"><div class="su-v-k">' + heading + '</div><div class="su-v-v">' + money(t.amount) + '</div>' +
        (parts.length ? '<div class="su-v-s">' + parts.join('<br>') + '</div>' : '') +
        '<button type="button" class="su-btn" onclick="SettleUpService.settle(\'' + esc(t.from) + '\',\'' + esc(t.to) + '\',' + t.amount + ')">' + btnLabel + '</button></div>';
    }

    var ratioText = r.members.map(function (m) { return m.share_pct; }).join(' / ');
    var startText = r.start.split('-').reverse().join('/');

    var rows = r.month.items.slice(0, 40).map(function (it) {
      return '<div class="su-tx"><div><div class="su-tx-n">' + esc(it.note) + '</div><div class="su-tx-w">' +
        (el ? 'Πλήρωσε: ' : 'Paid by: ') + esc(nameOf(r, it.payerId)) + (it.account ? ' · ' + esc(it.account) : '') + ' · ' + esc(it.date.split('-').reverse().slice(0, 2).join('/')) +
        '</div></div><span class="su-tx-a">−' + money(it.amount) + '</span></div>';
    }).concat(r.month.settlements.map(function (s) {
      return '<div class="su-tx"><div><div class="su-tx-n">' + (el ? 'Εξόφληση' : 'Settlement') + '</div><div class="su-tx-w">' +
        esc(nameOf(r, s.from)) + ' → ' + esc(nameOf(r, s.to)) + ' · ' + esc(s.date.split('-').reverse().slice(0, 2).join('/')) +
        '</div></div><span class="su-tx-a su-pos">' + money(s.amount) + '</span></div>';
    })).join('');

    return '<div class="su-total"><div class="su-total-k">' + (el ? 'ΚΟΙΝΑ ΕΞΟΔΑ ΜΗΝΑ' : 'SHARED THIS MONTH') + '</div><div class="su-total-v">' + money(total) + '</div></div>' +
      '<div class="su-card">' + bars + '</div>' + verdict +
      '<div class="su-opt" onclick="SettleUpService.chooseRatio()"><span>' + (el ? 'Αναλογία' : 'Split ratio') + '</span><b>' + ratioText + ' ›</b></div>' +
      '<div class="su-opt" onclick="SettleUpService.showSettings()"><span>' + (el ? 'Τι είναι κοινό' : 'What is shared') + '</span><b>' + (el ? 'Κατηγορίες & λογαριασμοί ›' : 'Categories & accounts ›') + '</b></div>' +
      '<div class="su-note">' + (el ? 'Μετράει από ' : 'Counting from ') + startText + '</div>' +
      '<div class="su-sect">' + (el ? 'ΚΟΙΝΑ ΕΞΟΔΑ ΜΗΝΑ (' : 'SHARED THIS MONTH (') + r.month.sharedCount + ')</div>' +
      (rows ? '<div class="su-card su-list">' + rows + '</div>' : '<div class="su-note">' + (el ? 'Δεν υπάρχουν κοινά έξοδα αυτόν τον μήνα.' : 'No shared expenses this month.') + '</div>');
  }

  function renderSettings() {
    var el = isEl();
    var st = S();
    var cats = (st.categories || []).filter(function (c) { return c && c.name && (!c.type || c.type === 'expense') && !c.hidden; });
    var seen = {};
    cats = cats.filter(function (c) { var k = normName(c.name); if (seen[k]) return false; seen[k] = true; return true; });
    var catRows = cats.map(function (c) {
      var shared = c.split_default !== false;
      var key = esc(c.id || c.name);
      return '<div class="su-row"><span class="su-row-n">' + esc(c.name) + '</span><div class="su-seg">' +
        '<span class="' + (shared ? 'su-on-sh' : '') + '" onclick="SettleUpService.setCategoryShared(\'' + key + '\', true)">' + (el ? 'Κοινό' : 'Shared') + '</span>' +
        '<span class="' + (!shared ? 'su-on-pr' : '') + '" onclick="SettleUpService.setCategoryShared(\'' + key + '\', false)">' + (el ? 'Προσωπικό' : 'Personal') + '</span></div></div>';
    }).join('');
    var accRows = (st.accounts || []).filter(function (a) { return a && a.name && a.is_active !== false; }).map(function (a) {
      var joint = a.is_joint === true;
      return '<div class="su-row"><span class="su-row-n">' + esc(a.name) + (joint ? ' <span class="su-badge">' + (el ? 'Κοινός' : 'Joint') + '</span>' : '') + '</span>' +
        '<label class="switch"><input type="checkbox" ' + (joint ? 'checked' : '') + ' onchange="SettleUpService.setAccountJoint(\'' + esc(a.id || a.name) + '\', this.checked)"><span class="slider round"></span></label></div>';
    }).join('');
    return '<div class="su-opt" onclick="SettleUpService.showMain()"><b>‹ ' + (el ? 'Πίσω' : 'Back') + '</b><span></span></div>' +
      '<div class="su-sect">' + (el ? 'ΚΑΤΗΓΟΡΙΕΣ' : 'CATEGORIES') + '</div><div class="su-card">' + catRows + '</div>' +
      '<div class="su-sect">' + (el ? 'ΛΟΓΑΡΙΑΣΜΟΙ' : 'ACCOUNTS') + '</div><div class="su-card">' + accRows + '</div>' +
      '<div class="su-note">' + (el ? 'Πληρωμές από κοινό λογαριασμό δεν δημιουργούν χρέος σε κανέναν. Οι αυτόματες κινήσεις παίρνουν το «κοινό/προσωπικό» από την κατηγορία.'
        : 'Payments from a joint account create no debt. Auto-recorded transactions take shared/personal from their category.') + '</div>';
  }

  // ---------------- actions ----------------

  function open() {
    _view = 'main';
    ensureSettings();
    render();
    if (typeof openModal === 'function') openModal('settle-up-modal');
    if (!_loaded) {
      _loaded = true;
      loadFromCloud().then(render);
    }
  }

  function showSettings() { _view = 'settings'; render(); }
  function showMain() { _view = 'main'; render(); }

  function findBy(list, key) {
    return (list || []).filter(function (x) { return x && (String(x.id) === String(key) || x.name === key); })[0] || null;
  }

  async function setCategoryShared(key, shared) {
    var st = S();
    var cat = findBy(st.categories, key);
    if (!cat) return;
    var targets = (st.categories || []).filter(function (c) { return c && normName(c.name) === normName(cat.name) && (!c.type || c.type === 'expense'); });
    targets.forEach(function (c) { c.split_default = shared; });
    writeJson('offline_categories', st.categories);
    render();
    var c = client();
    if (!c) return;
    for (var i = 0; i < targets.length; i++) {
      if (!targets[i].id || String(targets[i].id).indexOf('-') === -1) continue;
      try { await c.from('categories').update({ split_default: shared }).eq('id', targets[i].id); } catch (e) { console.warn('[SettleUp] category update failed:', e); }
    }
  }

  async function setAccountJoint(key, joint) {
    var st = S();
    var acc = findBy(st.accounts, key);
    if (!acc) return;
    acc.is_joint = !!joint;
    writeJson('offline_accounts', st.accounts);
    render();
    var c = client();
    if (c && acc.id && String(acc.id).indexOf('-') !== -1) {
      try { await c.from('accounts').update({ is_joint: !!joint }).eq('id', acc.id); } catch (e) { console.warn('[SettleUp] account update failed:', e); }
    }
  }

  async function chooseRatio() {
    var el = isEl();
    var members = getMembers();
    if (members.length !== 2) return;
    var options = [[50, 50], [60, 40], [40, 60], [70, 30], [30, 70]];
    var choice = null;
    if (typeof showCustomDialog === 'function') {
      var html = '<div class="su-ratio">' + options.map(function (o, i) {
        return '<button type="button" class="su-ratio-btn" data-i="' + i + '">' + esc(members[0].name) + ' ' + o[0] + '% · ' + esc(members[1].name) + ' ' + o[1] + '%</button>';
      }).join('') + '</div>';
      var picked = { i: null };
      var p = showCustomDialog({ title: el ? 'Αναλογία κοινών εξόδων' : 'Split ratio', icon: '<i class="fa-solid fa-scale-balanced"></i>', message: html, showCancel: true, confirmBtnText: el ? 'Εφαρμογή' : 'Apply', cancelBtnText: el ? 'Άκυρο' : 'Cancel' });
      setTimeout(function () {
        var btns = document.querySelectorAll('.su-ratio-btn');
        btns.forEach(function (b) {
          b.addEventListener('click', function () {
            picked.i = Number(b.getAttribute('data-i'));
            btns.forEach(function (x) { x.classList.toggle('su-ratio-on', x === b); });
          });
        });
      }, 50);
      var accepted = await p;
      if (accepted && picked.i !== null) choice = options[picked.i];
    }
    if (!choice) return;
    var s = ensureSettings();
    s.ratio = {};
    s.ratio[members[0].id] = choice[0] / 100;
    s.ratio[members[1].id] = choice[1] / 100;
    putSettings(s);
    render();
    var c = client(), fid = familyId();
    if (c && fid) {
      try { await c.from('settle_settings').upsert({ family_id: fid, ratio: s.ratio, start_date: s.start_date, updated_by: S().currentUser.id, updated_at: new Date().toISOString() }); } catch (e) { console.warn('[SettleUp] ratio save failed:', e); }
    }
  }

  async function settle(fromId, toId, amount) {
    var el = isEl();
    var myId = S().currentUser ? S().currentUser.id : null;
    var now = new Date();
    var r = compute(now.getFullYear(), now.getMonth());
    var ok = true;
    if (typeof showCustomDialog === 'function') {
      ok = await showCustomDialog({
        title: el ? 'Καταγραφή εξόφλησης' : 'Record settlement',
        icon: '<i class="fa-solid fa-hand-holding-dollar"></i>',
        message: (el
          ? (fromId === myId ? 'Έδωσες <b>' + money(amount) + '</b> στον/στην <b>' + esc(nameOf(r, toId)) + '</b>;'
            : toId === myId ? 'Ο/Η <b>' + esc(nameOf(r, fromId)) + '</b> σου έδωσε <b>' + money(amount) + '</b>;'
            : 'Ο/Η <b>' + esc(nameOf(r, fromId)) + '</b> έδωσε <b>' + money(amount) + '</b> στον/στην <b>' + esc(nameOf(r, toId)) + '</b>;')
          : '<b>' + esc(nameOf(r, fromId)) + '</b> paid <b>' + money(amount) + '</b> to <b>' + esc(nameOf(r, toId)) + '</b>?'),
        showCancel: true,
        confirmBtnText: el ? 'Ναι, καταγραφή' : 'Yes, record',
        cancelBtnText: el ? 'Άκυρο' : 'Cancel'
      });
    }
    if (!ok) return;
    var row = { id: (typeof generateUUID === 'function' ? generateUUID() : String(Date.now())), family_id: familyId(), from_user: fromId, to_user: toId, amount: round2(amount), date: new Date().toISOString().slice(0, 10), created_by: S().currentUser ? S().currentUser.id : null };
    var list = getSettlements().concat([row]);
    putSettlements(list);
    render();
    if (typeof showSyncToast === 'function') showSyncToast(el ? '✓ Η εξόφληση καταγράφηκε' : '✓ Settlement recorded', 2500);
    if (typeof renderPartnerSection === 'function') { try { renderPartnerSection(); } catch (e) { /* ignore */ } }
    var c = client();
    if (c && row.family_id) {
      try {
        var res = await c.from('settlements').insert(row);
        if (res && res.error) console.warn('[SettleUp] settlement save failed:', res.error);
      } catch (e) { console.warn('[SettleUp] settlement save failed:', e); }
    }
  }

  var api = {
    computeSettleUp: computeSettleUp,
    minimalTransfers: minimalTransfers,
    isSharedExpense: function (tx, cats) {
      var defaults = {};
      (cats || []).forEach(function (c) { if (c && c.name && (c.split_default === true || c.split_default === false)) defaults[normName(c.name)] = c.split_default; });
      return isSharedExpense(tx, defaults);
    },
    open: open,
    render: render,
    getSummary: getSummary,
    showSettings: showSettings,
    showMain: showMain,
    setCategoryShared: setCategoryShared,
    setAccountJoint: setAccountJoint,
    chooseRatio: chooseRatio,
    settle: settle,
    loadFromCloud: loadFromCloud
  };
  return api;
}));
