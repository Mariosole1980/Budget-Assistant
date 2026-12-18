/**
 * SettleUpService — "Ποιος χρωστάει σε ποιον" for family members.
 *
 * Rules (see settle-up-migration.sql for the data):
 *  - Only shared expenses count: transaction.split, else the category's
 *    split_default, else shared.
 *  - Payments from a joint account (accounts.is_joint) create no debt.
 *  - The payer is transaction.paid_by (a participant chosen in the form), else
 *    whoever recorded it (user_id); for auto-recorded card payments that is
 *    the card holder.
 *  - Each expense is split by the family's ratio (default equal shares), or
 *    only among transaction.split_with when it names some participants.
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

  /**
   * Each participant's share of one expense. Normally the family ratio; when the
   * expense names who it is shared with (split_with, «Μοιράζεται με»), only
   * those participants share it, by the same ratio between them.
   */
  function sharesFor(tx, members, ratio) {
    var out = {};
    var ids = Array.isArray(tx && tx.split_with) ? tx.split_with : null;
    var subset = ids ? members.filter(function (m) { return ids.indexOf(m.id) !== -1; }) : [];
    if (!ids || !subset.length || subset.length === members.length) {
      members.forEach(function (m) { out[m.id] = ratio[m.id]; });
      return out;
    }
    var sum = 0;
    subset.forEach(function (m) { sum += ratio[m.id]; });
    members.forEach(function (m) { out[m.id] = 0; });
    subset.forEach(function (m) { out[m.id] = sum > 0 ? ratio[m.id] / sum : 1 / subset.length; });
    Object.defineProperty(out, '_subset', { value: subset.map(function (m) { return m.id; }), enumerable: false });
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
   *   ratio {id: share}, startDate 'YYYY-MM-DD', year, month0, toBase(tx) optional,
   *   otherMemberIds: family members who do not take part (e.g. children)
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

    var others = {};
    (input.otherMemberIds || []).forEach(function (id) { if (id && !memberIds[id]) others[id] = true; });
    var month = { total: 0, sharedCount: 0, personalCount: 0, jointCount: 0, otherCount: 0, items: [], settlements: [] };

    (input.transactions || []).forEach(function (tx) {
      if (!tx || tx.type !== 'expense' || tx.status === 'deleted' || tx.is_demo) return;
      var d = dateOnly(tx.date);
      if (!d || d < start || d > bounds.end) return;
      // Who paid: the member chosen in the form («Πλήρωσε»), else whoever recorded it.
      var payer = (tx.paid_by && memberIds[tx.paid_by]) ? tx.paid_by : tx.user_id;
      var inMonth = d >= bounds.start;
      if (!memberIds[payer]) { if (inMonth && others[payer]) month.otherCount++; return; }

      if (!isSharedExpense(tx, categoryDefaults)) { if (inMonth) month.personalCount++; return; }
      if (jointAccounts[normName(tx.account_from)]) { if (inMonth) month.jointCount++; return; }

      var amt = Math.abs(toBase ? Number(toBase(tx)) : Number(tx.amount)) || 0;
      if (!amt) return;
      var shares = sharesFor(tx, members, ratio);
      var target = inMonth ? net : netBefore;
      target[payer] += amt;
      members.forEach(function (m) { target[m.id] -= amt * shares[m.id]; });
      if (inMonth) {
        month.total += amt;
        month.sharedCount++;
        paidMonth[payer] += amt;
        members.forEach(function (m) { shareMonth[m.id] += amt * shares[m.id]; });
        month.items.push({ id: tx.id, date: d, note: tx.note || tx.description || tx.category || '', category: tx.category || '', payerId: payer, account: tx.account_from || '', amount: round2(amt), withIds: shares._subset || null });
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

  /**
   * Settle-Up is off until a family turns it on. Settings: { ratio, start_date }
   * where ratio's keys are the members who take part (children are left out)
   * and its values their shares. No settings / fewer than 2 participants = off.
   */
  function participantIds(s) {
    var members = getMembers();
    if (!s || !s.ratio || typeof s.ratio !== 'object') return [];
    return members.filter(function (m) { return typeof s.ratio[m.id] === 'number'; }).map(function (m) { return m.id; });
  }
  function isEnabled() { return participantIds(getSettings()).length >= 2; }
  function firstOfThisMonth() { var now = new Date(); return monthBounds(now.getFullYear(), now.getMonth()).start; }

  function client() { var st = S(); return st.supabaseClient && st.currentUser ? st.supabaseClient : null; }

  /** Pull settings and settlements from the cloud (no row = off). */
  async function loadFromCloud() {
    var c = client(), fid = familyId();
    if (!c || !fid) return;
    try {
      var r1 = await c.from('settle_settings').select('*').eq('family_id', fid).maybeSingle();
      if (!r1.error) putSettings(r1.data ? { ratio: r1.data.ratio || null, start_date: r1.data.start_date } : null);
      var r2 = await c.from('settlements').select('*').eq('family_id', fid).order('date', { ascending: true });
      if (!r2.error && Array.isArray(r2.data)) putSettlements(r2.data);
    } catch (e) {
      console.warn('[SettleUp] cloud load failed (offline?):', e);
    }
  }

  var _loadedFor = null;
  /** Load once per family, then refresh whatever shows Settle-Up. */
  function ensureLoaded() {
    var fid = familyId();
    if (!fid || _loadedFor === fid || !client()) return;
    _loadedFor = fid;
    loadFromCloud().then(function () {
      render();
      refreshCard();
    });
  }

  /** Changes whenever what the family card shows could change. */
  function stateKey() {
    var s = getSettings();
    return (s ? JSON.stringify(s) : 'off') + '#' + getSettlements().length;
  }

  function compute(year, month0) {
    var st = S();
    var s = getSettings() || {};
    var ids = participantIds(s);
    var all = getMembers();
    return computeSettleUp({
      transactions: st.transactions || [],
      members: all.filter(function (m) { return ids.indexOf(m.id) !== -1; }),
      otherMemberIds: all.filter(function (m) { return ids.indexOf(m.id) === -1; }).map(function (m) { return m.id; }),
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

  /** For the family card: null (no family), { enabled:false }, or the result. */
  function getSummary() {
    if (getMembers().length < 2) return null;
    if (!isEnabled()) return { enabled: false };
    var now = new Date();
    var r = compute(now.getFullYear(), now.getMonth());
    var myId = S().currentUser ? S().currentUser.id : null;
    var mine = r.transfers.filter(function (t) { return t.from === myId || t.to === myId; })[0] || null;
    return { enabled: true, result: r, myTransfer: mine, myId: myId };
  }

  function nameOf(r, id) {
    var m = r.members.filter(function (x) { return x.id === id; })[0];
    return m ? m.name : '';
  }

  // ---------------- rendering ----------------

  function render() {
    var root = typeof document !== 'undefined' ? document.getElementById('settle-up-root') : null;
    if (!root) return;
    if (_view === 'main' && !isEnabled()) _view = 'setup';
    root.innerHTML = _view === 'settings' ? renderSettings() : (_view === 'setup' ? renderSetup() : renderMain());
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
      if (r.month.otherCount) excluded.push(r.month.otherCount + (el ? ' από μέλη που δεν συμμετέχουν' : ' by members not taking part'));
      if (excluded.length) parts.push((el ? 'Δεν μετράνε: ' : 'Not counted: ') + excluded.join(', '));
      var btnLabel = t.from === myId ? (el ? 'Εξόφληση ' : 'Settle ') + money(t.amount) : (el ? 'Λήψη ' : 'Received ') + money(t.amount);
      verdict = '<div class="su-verdict"><div class="su-v-k">' + heading + '</div><div class="su-v-v">' + money(t.amount) + '</div>' +
        (parts.length ? '<div class="su-v-s">' + parts.join('<br>') + '</div>' : '') +
        '<button type="button" class="su-btn" onclick="SettleUpService.settle(\'' + esc(t.from) + '\',\'' + esc(t.to) + '\',' + t.amount + ')">' + btnLabel + '</button></div>';
    }

    var ratioText = r.members.map(function (m) { return m.share_pct; }).join(' / ');
    var whoText = r.members.map(function (m) { return esc(m.name); }).join(', ');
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
      '<div class="su-opt" onclick="SettleUpService.showSetup()"><span>' + (el ? 'Συμμετέχουν' : 'Taking part') + '</span><b>' + whoText + ' ›</b></div>' +
      (r.members.length === 2
        ? '<div class="su-opt" onclick="SettleUpService.chooseRatio()"><span>' + (el ? 'Αναλογία' : 'Split ratio') + '</span><b>' + ratioText + ' ›</b></div>'
        : '<div class="su-opt" onclick="SettleUpService.showSetup()"><span>' + (el ? 'Αναλογία' : 'Split ratio') + '</span><b>' + (el ? 'Ίσα μερίδια ›' : 'Equal shares ›') + '</b></div>') +
      '<div class="su-opt" onclick="SettleUpService.showSettings()"><span>' + (el ? 'Τι είναι κοινό' : 'What is shared') + '</span><b>' + (el ? 'Κατηγορίες & λογαριασμοί ›' : 'Categories & accounts ›') + '</b></div>' +
      '<div class="su-opt" onclick="SettleUpService.disable()"><span class="su-danger">' + (el ? 'Απενεργοποίηση' : 'Turn off') + '</span><span></span></div>' +
      '<div class="su-note">' + (el ? 'Μετράει από ' : 'Counting from ') + startText + '</div>' +
      '<div class="su-sect">' + (el ? 'ΚΟΙΝΑ ΕΞΟΔΑ ΜΗΝΑ (' : 'SHARED THIS MONTH (') + r.month.sharedCount + ')</div>' +
      (rows ? '<div class="su-card su-list">' + rows + '</div>' : '<div class="su-note">' + (el ? 'Δεν υπάρχουν κοινά έξοδα αυτόν τον μήνα.' : 'No shared expenses this month.') + '</div>');
  }

  // Draft while choosing participants and ratio: { ids: {id:true}, pct: number }
  var _draft = null;
  function initDraft() {
    var members = getMembers();
    var myId = S().currentUser ? S().currentUser.id : null;
    var cur = getSettings();
    var ids = {}, curIds = participantIds(cur);
    if (curIds.length >= 2) curIds.forEach(function (id) { ids[id] = true; });
    else if (members.length === 2) members.forEach(function (m) { ids[m.id] = true; });
    else if (myId) ids[myId] = true;
    var pct = 50;
    if (curIds.length === 2 && cur.ratio) pct = Math.round((cur.ratio[curIds[0]] / (cur.ratio[curIds[0]] + cur.ratio[curIds[1]])) * 100);
    _draft = { ids: ids, pct: pct };
  }
  function draftIds() { return getMembers().filter(function (m) { return _draft && _draft.ids[m.id]; }); }

  function renderSetup() {
    var el = isEl();
    if (!_draft) initDraft();
    var colors = ['#38bdf8', '#f472b6', '#a78bfa', '#fbbf24', '#4ade80'];
    var members = getMembers();
    var chosen = draftIds();
    var rows = members.map(function (m, i) {
      var on = !!_draft.ids[m.id];
      var c = colors[i % colors.length];
      return '<div class="su-row su-pick" onclick="SettleUpService.toggleParticipant(\'' + esc(m.id) + '\')"><span class="su-row-n su-who">' +
        '<span class="su-avatar" style="background:' + c + '22;color:' + c + '">' + esc(String(m.name).charAt(0).toUpperCase()) + '</span>' + esc(m.name) + '</span>' +
        '<span class="su-check' + (on ? ' su-check-on' : '') + '">' + (on ? '<i class="fa-solid fa-check"></i>' : '') + '</span></div>';
    }).join('');
    var ratioHtml;
    if (chosen.length === 2) {
      var presets = [50, 60, 40, 70];
      var isPreset = presets.indexOf(_draft.pct) !== -1;
      ratioHtml = '<div class="su-seg su-seg-full">' + presets.map(function (p) {
        return '<span class="' + (_draft.pct === p ? 'su-on-sh' : '') + '" onclick="SettleUpService.setDraftRatio(' + p + ')">' + p + '/' + (100 - p) + '</span>';
      }).join('') + '<span class="' + (!isPreset ? 'su-on-sh' : '') + '" onclick="SettleUpService.customRatio()">' + (isPreset ? (el ? 'Άλλη' : 'Other') : _draft.pct + '/' + (100 - _draft.pct)) + '</span></div>' +
        '<div class="su-note">' + esc(chosen[0].name) + ' ' + _draft.pct + '% · ' + esc(chosen[1].name) + ' ' + (100 - _draft.pct) + '%</div>';
    } else if (chosen.length > 2) {
      ratioHtml = '<div class="su-note">' + (el ? 'Ίσα μερίδια ανάμεσα σε ' + chosen.length + ' άτομα.' : 'Equal shares between ' + chosen.length + ' people.') + '</div>';
    } else {
      ratioHtml = '<div class="su-note">' + (el ? 'Διάλεξε τουλάχιστον 2 άτομα.' : 'Choose at least 2 people.') + '</div>';
    }
    var enabled = isEnabled();
    var start = enabled ? (getSettings().start_date || firstOfThisMonth()) : firstOfThisMonth();
    var canSave = chosen.length >= 2;
    return (enabled ? '<div class="su-opt" onclick="SettleUpService.showMain()"><b>‹ ' + (el ? 'Πίσω' : 'Back') + '</b><span></span></div>' : '') +
      '<div class="su-setup-h">' + (el ? 'Ποιοι μοιράζονται τα έξοδα;' : 'Who shares expenses?') + '</div>' +
      '<div class="su-note" style="margin-top:4px">' + (el ? 'Μόνο αυτοί χρωστάνε ή παίρνουν χρήματα. Ό,τι πληρώνουν οι υπόλοιποι (π.χ. τα παιδιά) δεν μετράει.'
        : 'Only they owe or get money. What the others (e.g. children) pay is not counted.') + '</div>' +
      '<div class="su-card" style="margin-top:12px">' + rows + '</div>' +
      '<div class="su-sect">' + (el ? 'ΑΝΑΛΟΓΙΑ' : 'SPLIT') + '</div>' + ratioHtml +
      '<div class="su-note">' + (el ? 'Μετράει από ' : 'Counting from ') + start.split('-').reverse().join('/') + (enabled ? '' : (el ? '. Προηγούμενες κινήσεις δεν μετράνε.' : '. Earlier transactions are not counted.')) + '</div>' +
      '<button type="button" class="su-btn" style="margin-top:16px"' + (canSave ? '' : ' disabled') + ' onclick="SettleUpService.saveSetup()">' +
      (enabled ? (el ? 'Αποθήκευση' : 'Save') : (el ? 'Ενεργοποίηση' : 'Turn on')) + '</button>';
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
    // "Ποιος χρωστάει σε ποιον" is part of PRO.
    if (typeof isPremium === 'function' && !isPremium() && typeof showLimitSheet === 'function') { showLimitSheet('settleUp'); return; }
    _draft = null;
    _view = isEnabled() ? 'main' : 'setup';
    render();
    if (typeof openModal === 'function') openModal('settle-up-modal');
    _loadedFor = null;
    ensureLoaded();
  }

  function showSetup() { initDraft(); _view = 'setup'; render(); }
  function toggleParticipant(id) {
    if (!_draft) initDraft();
    if (_draft.ids[id]) delete _draft.ids[id]; else _draft.ids[id] = true;
    render();
  }
  function setDraftRatio(pct) { if (!_draft) initDraft(); _draft.pct = pct; render(); }

  async function customRatio() {
    var el = isEl();
    var chosen = draftIds();
    if (chosen.length !== 2 || typeof showCustomDialog !== 'function') return;
    var p = showCustomDialog({
      title: el ? 'Άλλη αναλογία' : 'Custom split',
      icon: '<i class="fa-solid fa-scale-balanced"></i>',
      message: '<div class="su-ratio"><label class="su-note" style="margin:0">' + (el ? 'Μερίδιο για ' : 'Share for ') + '<b>' + esc(chosen[0].name) + '</b> (%)</label>' +
        '<input id="su-custom-pct" type="number" inputmode="numeric" min="1" max="99" value="' + _draft.pct + '" class="su-ratio-btn" style="text-align:center"></div>',
      showCancel: true,
      confirmBtnText: el ? 'Εφαρμογή' : 'Apply',
      cancelBtnText: el ? 'Άκυρο' : 'Cancel'
    });
    var val = null;
    setTimeout(function () {
      var inp = document.getElementById('su-custom-pct');
      if (inp) { inp.focus(); inp.addEventListener('input', function () { val = inp.value; }); }
    }, 50);
    var ok = await p;
    var n = Math.round(Number(val == null ? _draft.pct : val));
    if (ok && n >= 1 && n <= 99) { _draft.pct = n; render(); }
  }

  async function saveSettings(s) {
    putSettings(s);
    var c = client(), fid = familyId();
    if (c && fid) {
      try {
        var res = await c.from('settle_settings').upsert({ family_id: fid, ratio: s.ratio, start_date: s.start_date, updated_by: S().currentUser.id, updated_at: new Date().toISOString() });
        if (res && res.error) console.warn('[SettleUp] settings save failed:', res.error);
      } catch (e) { console.warn('[SettleUp] settings save failed:', e); }
    }
  }

  function refreshCard() {
    if (typeof renderPartnerSection === 'function') { try { renderPartnerSection(); } catch (e) { /* ignore */ } }
  }

  async function saveSetup() {
    var chosen = draftIds();
    if (chosen.length < 2) return;
    var wasEnabled = isEnabled();
    var ratio = {};
    if (chosen.length === 2) {
      ratio[chosen[0].id] = _draft.pct / 100;
      ratio[chosen[1].id] = (100 - _draft.pct) / 100;
    } else {
      chosen.forEach(function (m) { ratio[m.id] = 1; });
    }
    var s = { ratio: ratio, start_date: wasEnabled ? (getSettings().start_date || firstOfThisMonth()) : firstOfThisMonth() };
    _view = 'main';
    var pending = saveSettings(s);
    render();
    refreshCard();
    if (typeof showSyncToast === 'function') showSyncToast(isEl() ? (wasEnabled ? '✓ Αποθηκεύτηκε' : '✓ Ενεργοποιήθηκε') : (wasEnabled ? '✓ Saved' : '✓ Turned on'), 2000);
    await pending;
  }

  async function disable() {
    var el = isEl();
    var ok = true;
    if (typeof showCustomDialog === 'function') {
      ok = await showCustomDialog({
        title: el ? 'Απενεργοποίηση' : 'Turn off',
        icon: '<i class="fa-solid fa-scale-balanced"></i>',
        message: el ? 'Να σταματήσει ο υπολογισμός «ποιος χρωστάει σε ποιον» για όλη την οικογένεια; Οι κινήσεις σας δεν αλλάζουν.'
          : 'Stop working out who owes whom for the whole family? Your transactions are not changed.',
        showCancel: true,
        confirmBtnText: el ? 'Απενεργοποίηση' : 'Turn off',
        cancelBtnText: el ? 'Άκυρο' : 'Cancel'
      });
    }
    if (!ok) return;
    putSettings(null);
    _draft = null;
    if (typeof closeModal === 'function') closeModal('settle-up-modal');
    refreshCard();
    var c = client(), fid = familyId();
    if (c && fid) {
      try { await c.from('settle_settings').delete().eq('family_id', fid); } catch (e) { console.warn('[SettleUp] turn off failed:', e); }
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
    var cur = getSettings();
    var ids = participantIds(cur);
    var members = getMembers().filter(function (m) { return ids.indexOf(m.id) !== -1; });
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
    var ratio = {};
    ratio[members[0].id] = choice[0] / 100;
    ratio[members[1].id] = choice[1] / 100;
    var pending = saveSettings({ ratio: ratio, start_date: cur.start_date || firstOfThisMonth() });
    render();
    refreshCard();
    await pending;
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
    refreshCard();
    var c = client();
    if (c && row.family_id) {
      try {
        var res = await c.from('settlements').insert(row);
        if (res && res.error) console.warn('[SettleUp] settlement save failed:', res.error);
      } catch (e) { console.warn('[SettleUp] settlement save failed:', e); }
    }
  }

  // ---------------- transaction form & list helpers ----------------

  /**
   * What the transaction form needs: null when Settle-Up is off, else the
   * participants (me first), my id and the normalised family ratio.
   */
  var _ctxCache = null;
  function formContext() {
    // The transaction list asks once per row: reuse the answer for a moment.
    var now = Date.now();
    if (_ctxCache && now - _ctxCache.at < 1000) return _ctxCache.val;
    var val = buildFormContext();
    _ctxCache = { at: now, val: val };
    return val;
  }
  function buildFormContext() {
    if (!isEnabled()) return null;
    var s = getSettings() || {};
    var ids = participantIds(s);
    var members = getMembers().filter(function (m) { return ids.indexOf(m.id) !== -1; });
    var st = S();
    return {
      members: members,
      myId: st.currentUser ? st.currentUser.id : null,
      ratio: normalizeRatio(members, s.ratio)
    };
  }

  /** The category's own Κοινό/Προσωπικό setting (true = shared). */
  function categoryShared(categoryName) {
    var key = normName(categoryName);
    var cats = S().categories || [];
    for (var i = 0; i < cats.length; i++) {
      var c = cats[i];
      if (c && c.name && normName(c.name) === key && (!c.type || c.type === 'expense') && (c.split_default === true || c.split_default === false)) return c.split_default;
    }
    return true;
  }

  /**
   * Who owes whom for ONE shared expense, for the line under the form:
   * [{ from, to, amount }] (names resolved by the caller).
   */
  function previewExpense(amount, payerId, withIds, ctx) {
    ctx = ctx || formContext();
    if (!ctx || !(amount > 0) || !payerId) return [];
    var shares = sharesFor({ split_with: withIds || null }, ctx.members, ctx.ratio);
    var out = [];
    ctx.members.forEach(function (m) {
      if (m.id === payerId) return;
      var owe = round2(amount * shares[m.id]);
      if (owe >= 0.01) out.push({ from: m.id, to: payerId, amount: owe });
    });
    return out;
  }

  /**
   * Small pill for the transaction list, shown only when a transaction differs
   * from what you would expect: marked Προσωπικό/Κοινό against its category,
   * paid by someone other than who recorded it, or shared with only some.
   */
  function txBadgeHtml(t) {
    if (!t || t.type !== 'expense') return '';
    var ctx = formContext();
    if (!ctx) return '';
    var el = isEl();
    var catShared = categoryShared(t.category);
    var shared = (t.split === true || t.split === false) ? t.split : catShared;
    if (!shared) {
      if (catShared) return '<span class="su-pill su-pill-p">👤 ' + (el ? 'Προσωπικό' : 'Personal') + '</span>';
      return '';
    }
    var parts = [];
    if (!catShared) parts.push(el ? 'Κοινό' : 'Shared');
    var name = function (id) { var m = ctx.members.filter(function (x) { return x.id === id; })[0]; return m ? m.name : ''; };
    if (t.paid_by && t.paid_by !== t.user_id && name(t.paid_by)) parts.push((el ? 'πλήρωσε ' : 'paid by ') + name(t.paid_by));
    if (Array.isArray(t.split_with)) {
      var w = ctx.members.filter(function (m) { return t.split_with.indexOf(m.id) !== -1; });
      if (w.length && w.length < ctx.members.length) parts.push((el ? 'με ' : 'with ') + w.map(function (m) { return m.name; }).join(', '));
    }
    if (!parts.length) return '';
    return '<span class="su-pill">👥 ' + esc(parts.join(' · ')) + '</span>';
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
    loadFromCloud: loadFromCloud,
    ensureLoaded: ensureLoaded,
    stateKey: stateKey,
    isEnabled: isEnabled,
    showSetup: showSetup,
    toggleParticipant: toggleParticipant,
    setDraftRatio: setDraftRatio,
    customRatio: customRatio,
    saveSetup: saveSetup,
    disable: disable,
    sharesFor: sharesFor,
    formContext: formContext,
    categoryShared: categoryShared,
    previewExpense: previewExpense,
    txBadgeHtml: txBadgeHtml
  };
  return api;
}));
