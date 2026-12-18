// ============================================================
// COLLABORATION & SHARED FAMILY / PARTNER BUDGET HUB
// Autonomous UMD Module (Phase 12B Architectural Extraction)
// ============================================================

(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PartnerSyncService = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var rootObj = (typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : {})));
  var window = rootObj;
  var windowObj = rootObj;

function _famEsc(s) {
  if (typeof escapeHtml === 'function') return escapeHtml(s == null ? '' : String(s));
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function _famMemberName(m) {
  if (!m) return '';
  return m.display_name || (m.email ? m.email.split('@')[0] : '');
}

function _famTxTime(t) {
  const v = t && (t.created_at || t.date);
  const ts = v ? new Date(v).getTime() : NaN;
  return isNaN(ts) ? 0 : ts;
}

// Latest transaction per member (any type), for "τελευταία κίνηση πριν 2 ώρες".
function _famLastTxByMember() {
  const map = {};
  (state.transactions || []).forEach(t => {
    if (!t || !t.user_id) return;
    const ts = _famTxTime(t);
    if (!map[t.user_id] || ts > map[t.user_id]) map[t.user_id] = ts;
  });
  return map;
}

// "Δεκέμβριος στο σπίτι": this calendar month's shared expenses, per member.
function _famMonthSplit(familyId, members) {
  const now = new Date();
  const ym = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  const ids = new Set((members || []).map(m => m.id));
  const cs = (typeof CurrencyService !== 'undefined' && CurrencyService) ? CurrencyService : (typeof window !== 'undefined' ? window.CurrencyService : null);
  const cur = (typeof getDisplayCurrency === 'function') ? getDisplayCurrency() : 'EUR';
  const amt = (t) => {
    if (cs && typeof cs.displayAmount === 'function') { try { return cs.displayAmount(t, cur) || 0; } catch (_) { /* fall through */ } }
    return parseFloat(t.amount) || 0;
  };
  const per = {};
  let total = 0;
  (state.transactions || []).forEach(t => {
    if (!t || t.type !== 'expense' || !t.user_id || !ids.has(t.user_id)) return;
    if (t.family_id !== familyId) return;
    if (String(t.date || '').slice(0, 7) !== ym) return;
    const a = Math.abs(amt(t));
    per[t.user_id] = (per[t.user_id] || 0) + a;
    total += a;
  });
  return { per, total, cur, monthIndex: now.getMonth() };
}

function _famMoney(v, cur) {
  const sym = (typeof getCurrencySymbol === 'function') ? getCurrencySymbol() : '€';
  const txt = (typeof formatDisplayAmount === 'function') ? formatDisplayAmount(v, cur) : Number(v).toFixed(2).replace('.', ',');
  return sym + ' ' + txt;
}

const FAM_COLORS = ['#f97316', '#38bdf8', '#c084fc', '#4ade80', '#f472b6', '#facc15', '#2dd4bf', '#a3a3ff'];

function _famSortedMembers(members) {
  const me = state.currentUser ? state.currentUser.id : null;
  return [...(members || [])].sort((a, b) => {
    if (a.id === me) return -1;
    if (b.id === me) return 1;
    if (a.role === 'admin' && b.role !== 'admin') return -1;
    if (a.role !== 'admin' && b.role === 'admin') return 1;
    return _famMemberName(a).localeCompare(_famMemberName(b));
  });
}

function _famAvatar(m, size) {
  const img = m.avatar_url || m.avatar || '';
  const cls = 'fm-av' + (size ? ' fm-av-' + size : '');
  if (img) return `<span class="${cls}" style="background-image:url(${_famEsc(img)});background-size:cover;background-position:center;"></span>`;
  return `<span class="${cls}" style="background:${getMemberColorGradient(m.id)}">${_famEsc(getMemberInitials(m))}</span>`;
}

function _famSinceText(createdAt) {
  if (!createdAt) return '';
  const d = new Date(createdAt);
  if (isNaN(d.getTime())) return '';
  const isEl = state.lang === 'el';
  const el = ['τον Ιανουάριο', 'τον Φεβρουάριο', 'τον Μάρτιο', 'τον Απρίλιο', 'τον Μάιο', 'τον Ιούνιο', 'τον Ιούλιο', 'τον Αύγουστο', 'τον Σεπτέμβριο', 'τον Οκτώβριο', 'τον Νοέμβριο', 'τον Δεκέμβριο'];
  const en = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return isEl ? `κοινό ταμείο από ${el[d.getMonth()]} ${d.getFullYear()}` : `shared since ${en[d.getMonth()]} ${d.getFullYear()}`;
}

function renderPartnerSection() {
  const container = document.getElementById('partner-linking-container-modal');
  if (typeof renderFamilyJoinCard === 'function') { try { renderFamilyJoinCard(); } catch (_) { /* optional card */ } }
  if (!container) return;

  // Anti-flicker signature check — skip rebuild if state hasn't changed.
  let _txSig = '';
  try {
    const _familyId = state.userProfile ? state.userProfile.family_id : null;
    _txSig = (state.transactions || [])
      .filter(t => t.user_id && (!t.family_id || t.family_id === _familyId))
      .slice(0, 8)
      .map(t => (t.user_id || '') + ':' + (t.created_at || t.date || '') + ':' + (t.amount || ''))
      .join('|') + '#' + (state.transactions || []).length;
  } catch (e) { _txSig = ''; }
  const _partnerSig = (state.currentUser ? state.currentUser.id : 'none')
    + '||' + (state.userProfile ? (state.userProfile.family_id || '') + '_' + (state.userProfile.role || '') : 'noprof')
    + '||' + (state.familyProfiles || []).map(p => `${p.id}_${p.display_name || ''}_${p.role || ''}`).join(',')
    + '||' + (state.familyGroup ? (state.familyGroup.name || '') + '_' + (state.familyGroup.invite_code || '') : 'nogrp')
    + '||' + (state.lang || 'el')
    + '||' + (typeof isPremium === 'function' && isPremium() ? 'pro' : 'free')
    + '||tx:' + _txSig
    + '||su:' + ((typeof SettleUpService !== 'undefined' && SettleUpService.stateKey) ? SettleUpService.stateKey() : '');
  if (container._lastRenderSignature === _partnerSig) return;
  container._lastRenderSignature = _partnerSig;

  const isEl = state.lang === 'el';

  if (!state.currentUser) {
    container.innerHTML = `
      <div class="fm">
        <div class="fm-card fm-center">
          <div class="fm-lock"><i class="fa-solid fa-lock"></i></div>
          <p class="fm-p">${isEl ? 'Συνδεθείτε για να ξεκλειδώσετε τον <strong>Οικογενειακό Προϋπολογισμό</strong>' : 'Sign in to unlock <strong>Family Budgeting</strong>'}</p>
          <button type="button" class="fm-btn fm-btn-primary fm-btn-block" onclick="showAuthOverlay()">
            <i class="fa-solid fa-right-to-bracket"></i>${isEl ? 'Σύνδεση / Εγγραφή' : 'Sign In / Register'}
          </button>
        </div>
      </div>`;
    return;
  }

  const userProfile = state.userProfile;
  const familyId = userProfile ? userProfile.family_id : null;
  const myRole = userProfile ? userProfile.role : 'member';

  if (!familyId) {
    // === NOT IN A FAMILY: join with a code first, create second ===
    container.innerHTML = `
      <div class="fm">
        <div class="fm-card fm-join">
          <div class="fm-h2"><i class="fa-solid fa-link"></i><span>${isEl ? 'Σύνδεση σε Οικογένεια με Κωδικό' : 'Join Family Group via Code'}</span></div>
          <p class="fm-p">${isEl ? 'Σου έστειλε κάποιος κωδικό; Γράψε τον εδώ.' : 'Did someone send you a code? Enter it here.'}</p>
          <div class="fm-in">
            <input type="text" id="join-family-code-input" class="fm-code-input" placeholder="X1Y2Z3" maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false"
              onkeydown="if(event.key==='Enter'){event.preventDefault();joinFamilyGroup();}">
            <button type="button" class="fm-btn fm-btn-primary" onclick="joinFamilyGroup()">${isEl ? 'Σύνδεση' : 'Join'}</button>
          </div>
        </div>
        <div class="fm-or">${isEl ? 'Ή' : 'OR'}</div>
        <div class="fm-card">
          <div class="fm-h2"><i class="fa-solid fa-square-plus"></i><span>${isEl ? 'Δημιουργία Νέας Οικογένειας' : 'Create New Family Group'}</span></div>
          <p class="fm-p">${isEl ? 'Φτιάξε τη δική σου και κάλεσε τα υπόλοιπα μέλη.' : 'Create your own and invite the others.'}</p>
          <div class="fm-in">
            <input type="text" id="create-family-name-input" class="fm-text-input" maxlength="60" placeholder="${isEl ? 'Όνομα (π.χ. Οικ. Παπαδόπουλου)' : 'Group Name (e.g. Smith Family)'}">
            <button type="button" class="fm-btn fm-btn-ghost" onclick="createFamilyGroup()">${isEl ? 'Δημιουργία' : 'Create'}</button>
          </div>
        </div>
        ${renderFamilyFeatures()}
      </div>`;
    return;
  }

  // === CONNECTED FAMILY ===
  let familyName = state.familyGroup ? state.familyGroup.name : '';
  if (!familyName || familyName.toLowerCase() === 'null') {
    const adminProfile = (state.familyProfiles || []).find(p => p.role === 'admin');
    const adminName = adminProfile ? _famMemberName(adminProfile) : '';
    familyName = adminName
      ? (isEl ? `Οικογένεια [${adminName}]` : `Family [${adminName}]`)
      : (isEl ? 'Οικογενειακός Προϋπολογισμός' : 'Family Budget');
  }
  const inviteCode = state.familyGroup ? state.familyGroup.invite_code : '';
  const members = _famSortedMembers(state.familyProfiles || []);
  const isHouseholdPro = typeof isPremium === 'function' ? isPremium() : false;
  const count = members.length;

  // Hero
  const metaParts = [isEl ? `${count} ${count === 1 ? 'μέλος' : 'μέλη'}` : `${count} ${count === 1 ? 'member' : 'members'}`];
  const since = _famSinceText(state.familyGroup ? state.familyGroup.created_at : null);
  if (since) metaParts.push(since);
  const stack = members.slice(0, 5).map(m => _famAvatar(m, 'sm')).join('');
  const planBadge = isHouseholdPro
    ? `<span class="fm-pro"><i class="fa-solid fa-crown"></i>${isEl ? 'PRO για όλο το σπίτι' : 'PRO for the whole home'}</span>`
    : `<button type="button" class="fm-free" onclick="openPremiumModal('family')"><i class="fa-solid fa-users"></i>${isEl ? 'Δωρεάν έως 2 μέλη' : 'Free for up to 2 members'}<b>PRO</b></button>`;
  const heroHtml = `
    <div class="fm-card fm-hero">
      <div class="fm-name">
        <span id="family-group-name-label">${_famEsc(familyName)}</span>
        ${myRole === 'admin' ? `<button type="button" class="fm-icon-btn" onclick="openRenameFamilyModal()" aria-label="${isEl ? 'Μετονομασία' : 'Rename'}"><i class="fa-solid fa-pen"></i></button>` : ''}
      </div>
      <div class="fm-meta">${_famEsc(metaParts.join(' · '))}</div>
      <div class="fm-row"><div class="fm-stack">${stack}</div>${planBadge}</div>
    </div>`;

  // This month at home
  let monthHtml = '';
  if (count >= 2) {
    const split = _famMonthSplit(familyId, members);
    const monthsEl = ['Ιανουάριος', 'Φεβρουάριος', 'Μάρτιος', 'Απρίλιος', 'Μάιος', 'Ιούνιος', 'Ιούλιος', 'Αύγουστος', 'Σεπτέμβριος', 'Οκτώβριος', 'Νοέμβριος', 'Δεκέμβριος'];
    const monthsEn = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const title = isEl ? `${monthsEl[split.monthIndex]} στο σπίτι` : `${monthsEn[split.monthIndex]} at home`;
    if (split.total > 0) {
      const rows = members.map((m, i) => ({ m, v: split.per[m.id] || 0, c: FAM_COLORS[i % FAM_COLORS.length] }));
      const bar = rows.filter(r => r.v > 0).map(r => `<span style="width:${(r.v / split.total * 100).toFixed(2)}%;background:${r.c}"></span>`).join('');
      const leg = rows.map(r => `<div><i style="background:${r.c}"></i><span class="fm-leg-n">${_famEsc(_famMemberName(r.m))}</span><em>${_famMoney(r.v, split.cur)}</em><small>${Math.round(r.v / split.total * 100)}%</small></div>`).join('');
      monthHtml = `
        <div class="fm-card">
          <div class="fm-h"><b>${title}</b><span>${isEl ? 'ποιος κατέγραψε τι' : 'who recorded what'}</span></div>
          <div class="fm-total">${_famMoney(split.total, split.cur)}<small>${isEl ? 'έξοδα' : 'expenses'}</small></div>
          <div class="fm-bar">${bar}</div>
          <div class="fm-leg">${leg}</div>
        </div>`;
    } else {
      monthHtml = `
        <div class="fm-card">
          <div class="fm-h"><b>${title}</b><span>${isEl ? 'ποιος κατέγραψε τι' : 'who recorded what'}</span></div>
          <p class="fm-p">${isEl ? 'Δεν υπάρχουν κοινά έξοδα αυτόν τον μήνα ακόμα.' : 'No shared expenses this month yet.'}</p>
        </div>`;
    }
  }

  // Members
  const limitText = isHouseholdPro
    ? (isEl ? `${count} από απεριόριστα` : `${count} of unlimited`)
    : (isEl ? `${count} από 2` : `${count} of 2`);
  const inviteRow = myRole === 'admin'
    ? `<div class="fm-inv">
        <div class="fm-inv-ic"><i class="fa-solid fa-user-plus"></i></div>
        <div class="fm-inv-t"><b>${isEl ? 'Προσθήκη Μέλους' : 'Add Member'}</b><div>${isEl ? 'Κωδικός' : 'Code'} <code>${_famEsc(inviteCode)}</code></div></div>
        <button type="button" class="fm-btn fm-btn-primary fm-btn-sm" onclick="openInviteModal('${_famEsc(inviteCode)}')">${isEl ? 'Κοινή χρήση' : 'Share'}</button>
      </div>`
    : renderMemberInviteCode(inviteCode);
  const membersHtml = `
    <div class="fm-card">
      <div class="fm-h"><b>${isEl ? 'Μέλη Οικογένειας' : 'Family Members'}</b><span>${limitText}</span></div>
      ${renderFamilyMembersList(members, myRole)}
      ${inviteRow}
    </div>`;

  // Latest activity: the last 3 transactions of the other members
  const me = state.currentUser.id;
  const byId = {};
  members.forEach(m => { byId[m.id] = m; });
  const recent = (state.transactions || [])
    .filter(t => t && t.user_id && t.user_id !== me && byId[t.user_id] && (!t.family_id || t.family_id === familyId))
    .sort((a, b) => _famTxTime(b) - _famTxTime(a))
    .slice(0, 3);
  let activityHtml = '';
  if (recent.length) {
    const cur = (typeof getDisplayCurrency === 'function') ? getDisplayCurrency() : 'EUR';
    const cs = (typeof CurrencyService !== 'undefined' && CurrencyService) ? CurrencyService : null;
    const rows = recent.map(t => {
      const m = byId[t.user_id];
      let a = parseFloat(t.amount) || 0;
      if (cs && typeof cs.displayAmount === 'function') { try { a = cs.displayAmount(t, cur); } catch (_) { /* keep raw */ } }
      const sign = t.type === 'expense' ? '−' : (t.type === 'income' ? '+' : '');
      const label = t.note || t.description || t.category || (t.type === 'transfer' ? (isEl ? 'Μεταφορά' : 'Transfer') : '');
      return `<div class="fm-a">${_famAvatar(m, 'xs')}<div class="fm-a-t">${_famEsc(label)}<span>${_famEsc(_famMemberName(m))} · ${_famEsc(formatRelativeTime(t.created_at || t.date))}</span></div><div class="fm-a-v ${t.type === 'income' ? 'is-inc' : ''}">${sign}${_famMoney(Math.abs(a), cur)}</div></div>`;
    }).join('');
    activityHtml = `
      <div class="fm-card">
        <div class="fm-h"><b>${isEl ? 'Τελευταία Δραστηριότητα' : 'Latest Activity'}</b><span>${isEl ? 'από τα άλλα μέλη' : 'from the others'}</span></div>
        ${rows}
      </div>`;
  }

  // Settle-up ("Ποιος χρωστάει σε ποιον")
  let settleUpHtml = '';
  if (count >= 2 && typeof SettleUpService !== 'undefined') {
    try {
      if (SettleUpService.ensureLoaded) SettleUpService.ensureLoaded();
      const summary = SettleUpService.getSummary();
      if (summary && !summary.enabled) {
        settleUpHtml = `
          <div class="fm-card fm-su">
            <div class="fm-su-ic"><i class="fa-solid fa-scale-balanced"></i></div>
            <div class="fm-su-t"><b>${isEl ? 'Ποιος χρωστάει σε ποιον' : 'Who owes whom'}</b>${isEl ? 'Πληρώνετε τα κοινά έξοδα με χωριστά χρήματα; Η εφαρμογή μπορεί να υπολογίζει ποιος χρωστάει σε ποιον.' : 'Do you pay shared expenses from separate money? The app can work out who owes whom.'}</div>
            <button type="button" class="fm-btn fm-btn-ghost fm-btn-sm" onclick="openSettleUpModal()">${isEl ? 'Ενεργοποίηση' : 'Turn on'}</button>
          </div>`;
      } else if (summary) {
        const r = summary.result;
        const fmt = (n) => '€ ' + Number(n).toFixed(2).replace('.', ',');
        const nameOf = (id) => { const m = r.members.find(x => x.id === id); return m ? m.name : ''; };
        const t = summary.myTransfer || r.transfers[0] || null;
        const isBalanced = !t;
        let debtText;
        if (isBalanced) {
          debtText = isEl ? 'Είστε πάτσι! Κανείς δεν χρωστάει.' : 'All settled up! No one owes anything.';
        } else if (t.from === summary.myId) {
          debtText = isEl
            ? `Χρωστάς <span class="settle-up-amount-highlight">${fmt(t.amount)}</span> στον/στην <strong>${_famEsc(nameOf(t.to))}</strong>`
            : `You owe <span class="settle-up-amount-highlight">${fmt(t.amount)}</span> to <strong>${_famEsc(nameOf(t.to))}</strong>`;
        } else {
          debtText = isEl
            ? `Ο/Η <strong>${_famEsc(nameOf(t.from))}</strong> ${t.to === summary.myId ? 'σου χρωστάει' : 'χρωστάει'} <span class="settle-up-amount-highlight">${fmt(t.amount)}</span>`
            : `<strong>${_famEsc(nameOf(t.from))}</strong> owes ${t.to === summary.myId ? 'you' : _famEsc(nameOf(t.to))} <span class="settle-up-amount-highlight">${fmt(t.amount)}</span>`;
        }
        const total = r.month.total;
        const ratioText = r.members.map(m => m.share_pct).join('/');
        const legend = r.members.map(m => `<span>${_famEsc(m.name)}: ${fmt(m.paid)}</span>`).join('');
        const colors = ['settle-up-bar-segment-1', 'settle-up-bar-segment-2'];
        const bars = r.members.slice(0, 2).map((m, i) => `<div class="${colors[i]}" style="width: ${total > 0 ? Math.round((m.paid / total) * 100) : 50}%;"></div>`).join('');
        settleUpHtml = `
          <div class="settle-up-card">
            <div class="settle-up-header">
              <div class="settle-up-title">
                <i class="fa-solid fa-scale-balanced" style="color: #818cf8; font-size: 15px;"></i>
                <span>${isEl ? 'Ποιος χρωστάει σε ποιον' : 'Who owes whom'} (${ratioText})</span>
              </div>
              ${isBalanced
                ? `<span class="settle-up-balanced-badge"><i class="fa-solid fa-check"></i> ${isEl ? 'Πάτσι' : 'Settled'}</span>`
                : `<span style="font-size: 11px; font-weight: 700; color: #a5b4fc; background: rgba(99,102,241,0.15); padding: 3px 8px; border-radius: 10px;">${isEl ? 'Εκκρεμεί' : 'Pending'}</span>`}
            </div>
            <div class="settle-up-summary-box"><div class="settle-up-debt-text">${debtText}</div></div>
            <div>
              <div class="settle-up-members-legend">${legend}</div>
              <div class="settle-up-comparison-bar" style="margin-top: 5px;">${bars}</div>
            </div>
            <div class="settle-up-actions">
              <button type="button" onclick="openSettleUpModal()" class="settle-up-btn-primary">
                <i class="fa-solid fa-magnifying-glass-chart"></i>
                <span>${isEl ? 'Ανάλυση & Εξόφληση' : 'Details & Settle Up'}</span>
              </button>
            </div>
          </div>`;
      }
    } catch (err) {
      console.warn('Error calculating couple settle-up:', err);
    }
  }

  container.innerHTML = `
    <div class="fm">
      ${heroHtml}
      ${monthHtml}
      ${membersHtml}
      ${activityHtml}
      ${settleUpHtml}
      <button type="button" id="family-leave-btn" class="fm-leave" onclick="leaveFamilyGroup()">
        <i class="fa-solid fa-right-from-bracket"></i><span>${isEl ? 'Αποχώρηση' : 'Leave'}</span>
      </button>
    </div>`;
}

// ============================================================
// Family Management helper renderers (refactored from renderPartnerSection)
// ============================================================

// Renders the list of family members (avatars, names, roles, admin actions)
// Relative time helper ("πριν 5 λεπτά" / "2 hours ago")
function formatRelativeTime(dateStr) {
  if (!dateStr) return '';
  const then = new Date(dateStr).getTime();
  if (isNaN(then)) return '';
  const diffMs = Date.now() - then;
  const isEl = state.lang === 'el';
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return isEl ? 'μόλις τώρα' : 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return isEl ? `πριν ${min} λεπτ${min === 1 ? 'ό' : 'ά'}` : `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return isEl ? `πριν ${hr} ώρ${hr === 1 ? 'α' : 'ες'}` : `${hr} hour${hr === 1 ? '' : 's'} ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return isEl ? `πριν ${day} ημέρ${day === 1 ? 'α' : 'ες'}` : `${day} day${day === 1 ? '' : 's'} ago`;
  const month = Math.floor(day / 30);
  return isEl ? `πριν ${month} μήν${month === 1 ? 'α' : 'ες'}` : `${month} month${month === 1 ? '' : 's'} ago`;
}

// Presence proxy: a member is considered "online" if they have a transaction within the last 10 minutes.
function getMemberPresence(memberId) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const recent = (state.transactions || []).some(t => {
    if (!t.user_id || t.user_id !== memberId) return false;
    const ts = t.created_at ? new Date(t.created_at).getTime() : (t.date ? new Date(t.date).getTime() : 0);
    if (!ts || isNaN(ts)) return false;
    return (now - ts) <= windowMs;
  });
  return recent;
}

// Find the most recent transaction by a family member (excluding the current user).
function getFamilyLastActivity() {
  const familyId = state.userProfile ? state.userProfile.family_id : null;
  const currentUserId = state.currentUser ? state.currentUser.id : null;
  if (!familyId || !currentUserId) return null;

  const candidates = (state.transactions || []).filter(t => {
    if (!t.user_id || t.user_id === currentUserId) return false;
    if (t.family_id && t.family_id !== familyId) return false;
    return true;
  });

  if (!candidates.length) return null;

  candidates.sort((a, b) => {
    const ta = a.created_at ? new Date(a.created_at).getTime() : (a.date ? new Date(a.date).getTime() : 0);
    const tb = b.created_at ? new Date(b.created_at).getTime() : (b.date ? new Date(b.date).getTime() : 0);
    return (tb || 0) - (ta || 0);
  });

  const latest = candidates[0];
  const member = (state.familyProfiles || []).find(p => p.id === latest.user_id);
  const memberName = member ? (member.display_name || (member.email ? member.email.split('@')[0] : '')) : '';

  return {
    memberName,
    type: latest.type,
    note: latest.note || latest.description || '',
    timeStr: formatRelativeTime(latest.created_at || latest.date)
  };
}

function renderFamilyMembersList(members, myRole) {
  const isEl = state.lang === 'el';
  if (!members || !members.length) {
    return `<p class="fm-p">${isEl ? 'Δεν υπάρχουν μέλη ακόμα.' : 'No members yet.'}</p>`;
  }
  const me = state.currentUser ? state.currentUser.id : null;
  const last = _famLastTxByMember();
  return _famSortedMembers(members).map(m => {
    const isMe = m.id === me;
    const roleText = m.role === 'admin' ? (isEl ? 'Διαχειριστής' : 'Admin') : (isEl ? 'Μέλος' : 'Member');
    let sub = roleText;
    if (!isMe && last[m.id]) {
      sub += ' · ' + (isEl ? 'τελευταία κίνηση ' : 'last entry ') + formatRelativeTime(new Date(last[m.id]).toISOString());
    }
    let menu = '';
    if (myRole === 'admin' && !isMe) {
      menu = `
        <div class="fm-menu-wrap">
          <button type="button" class="fm-dots" onclick="toggleMemberMenu(event, '${_famEsc(m.id)}')" aria-label="${isEl ? 'Επιλογές' : 'Options'}"><i class="fa-solid fa-ellipsis"></i></button>
          <div id="member-menu-${_famEsc(m.id)}" class="member-dropdown-menu fm-menu" style="display:none;">
            ${m.role === 'admin'
              ? `<div onclick="changeMemberRole('${_famEsc(m.id)}', 'member')"><i class="fa-solid fa-user-tag"></i>${isEl ? 'Ορισμός ως Μέλος' : 'Set as Member'}</div>`
              : `<div onclick="changeMemberRole('${_famEsc(m.id)}', 'admin')"><i class="fa-solid fa-user-shield"></i>${isEl ? 'Ορισμός ως Διαχειριστής' : 'Set as Admin'}</div>`}
            <div class="is-danger" onclick="kickFamilyMember('${_famEsc(m.id)}')"><i class="fa-solid fa-user-minus"></i>${isEl ? 'Αφαίρεση από την Οικογένεια' : 'Remove from Family'}</div>
          </div>
        </div>`;
    }
    return `
      <div class="fm-m">
        ${_famAvatar(m)}
        <div class="fm-m-t">
          <div class="fm-m-n"><span>${_famEsc(_famMemberName(m))}</span>${isMe ? `<em>${isEl ? 'Εσύ' : 'You'}</em>` : ''}</div>
          <div class="fm-m-s">${_famEsc(sub)}</div>
        </div>
        ${menu}
      </div>`;
  }).join('');
}

// Invite code row for non-admin members (copy / share)
function renderMemberInviteCode(inviteCode) {
  if (!inviteCode) return '';
  const isEl = state.lang === 'el';
  const code = _famEsc(inviteCode);
  return `
    <div class="fm-inv">
      <div class="fm-inv-ic"><i class="fa-solid fa-user-plus"></i></div>
      <div class="fm-inv-t"><b>${isEl ? 'Κωδικός Πρόσκλησης' : 'Invite Code'}</b><div><code>${code}</code></div></div>
      <button type="button" class="fm-btn fm-btn-primary fm-btn-sm" onclick="shareFamilyInviteCode('${code}')">${isEl ? 'Κοινή χρήση' : 'Share'}</button>
    </div>`;
}

// Feature highlights (shown to people who are not in a family yet)
function renderFamilyFeatures() {
  const isEl = state.lang === 'el';
  return `
    <div class="fm-card">
      <div class="fm-h"><b>${isEl ? 'Πλεονεκτήματα Οικογενειακού Group' : 'Family Group Features'}</b></div>
      <ul class="fm-feat">
        <li><i class="fa-solid fa-bolt"></i><span><strong>${isEl ? 'Ταυτόχρονος Συγχρονισμός' : 'Real-time Sync'}:</strong> ${isEl ? 'Κάθε έξοδο ή έσοδο εμφανίζεται ακαριαία στις συσκευές όλων των μελών.' : 'Every expense or income appears instantly on all members\' devices.'}</span></li>
        <li><i class="fa-solid fa-chart-pie"></i><span><strong>${isEl ? 'Κοινοί Προϋπολογισμοί' : 'Shared Budgets'}:</strong> ${isEl ? 'Θέστε κοινά όρια δαπανών για σούπερ μάρκετ, λογαριασμούς & έξοδα σπιτιού.' : 'Set shared spending limits for groceries, bills & household costs.'}</span></li>
        <li><i class="fa-solid fa-lock"></i><span><strong>${isEl ? 'Απόλυτη Ιδιωτικότητα' : 'Full Privacy'}:</strong> ${isEl ? 'Μόνο τα μέλη του δικού σας group έχουν πρόσβαση στα οικονομικά δεδομένα.' : 'Your financial data is only accessible to members of your group.'}</span></li>
      </ul>
    </div>`;
}

// ============================================================
// Invite Member Modal
// ============================================================

function openInviteModal(inviteCode) {
  if (!state.currentUser) return;
  const isEl = state.lang === 'el';
  const code = _famEsc(inviteCode || (state.familyGroup ? state.familyGroup.invite_code : ''));
  const isAdmin = state.userProfile && state.userProfile.role === 'admin';

  const existing = document.getElementById('family-invite-modal');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'family-invite-modal';
  overlay.className = 'modal-overlay';
  overlay.style.zIndex = '15000';
  overlay.style.alignItems = 'center';
  overlay.style.justifyContent = 'center';
  overlay.setAttribute('onclick', "if(event.target===this)closeInviteModal()");

  overlay.innerHTML = `
    <div class="modal-content iv">
      <div class="iv-top">
        <div class="iv-top-ic"><i class="fa-solid fa-user-plus"></i></div>
        <div class="iv-top-t"><b>${isEl ? 'Πρόσκληση Νέου Μέλους' : 'Invite New Member'}</b><span>${isEl ? 'Μοιραστείτε τον κωδικό ή τον σύνδεσμο πρόσκλησης' : 'Share the invite code or link'}</span></div>
        <button type="button" class="iv-x" onclick="closeInviteModal()" aria-label="${isEl ? 'Κλείσιμο' : 'Close'}"><i class="fa-solid fa-xmark"></i></button>
      </div>

      <div class="iv-code">
        <small>${isEl ? 'Κωδικός Πρόσκλησης' : 'Invite Code'}</small>
        <div class="iv-code-v" id="iv-code-value">${code}</div>
        <div class="iv-code-row">
          <button type="button" class="fm-btn fm-btn-ghost fm-btn-sm" onclick="copyFamilyInviteCode()"><i class="fa-regular fa-copy"></i>${isEl ? 'Κωδικός' : 'Code'}</button>
          <button type="button" class="fm-btn fm-btn-ghost fm-btn-sm" onclick="copyDirectInviteLink(currentFamilyInviteCode())"><i class="fa-solid fa-link"></i>${isEl ? 'Σύνδεσμος' : 'Link'}</button>
        </div>
        ${isAdmin ? `<button type="button" class="iv-new" onclick="regenerateFamilyInviteCode()"><i class="fa-solid fa-rotate"></i>${isEl ? 'Νέος κωδικός' : 'New code'}</button>` : ''}
        <div class="iv-note">${isEl ? 'Όποιος μπει με τον κωδικό γίνεται Μέλος. Διαχειριστή τον ορίζεις μετά από τα Μέλη.' : 'Anyone who joins with the code becomes a Member. You can make them Admin later from Members.'}</div>
      </div>

      <div>
        <span class="iv-sec">${isEl ? 'Αποστολή σε Εφαρμογή' : 'Send via App'}</span>
        <div class="iv-share">
          <button type="button" onclick="sendFamilyInviteVia('whatsapp', currentFamilyInviteCode())"><i class="fa-brands fa-whatsapp" style="background:#25d366"></i>WhatsApp</button>
          <button type="button" onclick="sendFamilyInviteVia('viber', currentFamilyInviteCode())"><i class="fa-brands fa-viber" style="background:#7360f2"></i>Viber</button>
          <button type="button" onclick="sendFamilyInviteVia('sms', currentFamilyInviteCode())"><i class="fa-solid fa-comment-sms" style="background:#2f7cf6"></i>SMS</button>
          <button type="button" onclick="sendFamilyInviteVia('native', currentFamilyInviteCode())"><i class="fa-solid fa-share-nodes iv-share-more"></i>${isEl ? 'Όλες οι Εφαρμογές' : 'All Apps'}</button>
        </div>
      </div>

      ${isAdmin ? `
      <div class="iv-box">
        <span class="iv-sec">${isEl ? 'Ή Αποστολή Πρόσκλησης μέσω Email' : 'Or Send Invite via Email'}</span>
        <div class="fm-in">
          <input type="email" id="invite-email-input" class="fm-text-input" placeholder="email@family.com" autocomplete="off"
            onkeydown="if(event.key==='Enter'){event.preventDefault();inviteMemberByEmail();}">
          <button type="button" class="fm-btn fm-btn-primary" onclick="inviteMemberByEmail()">${isEl ? 'Αποστολή' : 'Send'}</button>
        </div>
        <input type="hidden" id="invite-role-select" value="member">
        <div class="iv-seg" role="radiogroup">
          <button type="button" id="role-card-member" class="is-on" role="radio" aria-checked="true" onclick="selectInviteRole('member')">${isEl ? 'Μέλος' : 'Member'}</button>
          <button type="button" id="role-card-admin" role="radio" aria-checked="false" onclick="selectInviteRole('admin')">${isEl ? 'Διαχειριστής' : 'Admin'}</button>
        </div>
        <div class="iv-hint" id="role-permission-member">${isEl ? 'Βλέπει όλες τις κινήσεις, προσθέτει/επεξεργάζεται τις δικές του κινήσεις. Δεν μπορεί να προσθέσει ή να αφαιρέσει μέλη.' : 'Sees all transactions, adds/edits their own. Cannot add or remove members.'}</div>
        <div class="iv-hint" id="role-permission-admin" style="display:none;">${isEl ? 'Όλα τα δικαιώματα μέλους, συν: προσθήκη/αφαίρεση μελών, αλλαγή ρόλων και διαχείριση της οικογένειας.' : 'All member rights, plus: add/remove members, change roles and manage the family.'}</div>
      </div>
      <div class="iv-box" id="iv-pending" hidden></div>` : ''}
    </div>`;

  document.body.appendChild(overlay);
  openModal('family-invite-modal', { instant: true });
  if (isAdmin) loadPendingFamilyInvites();
}

function closeInviteModal() {
  const el = document.getElementById('family-invite-modal');
  if (el) {
    closeModal('family-invite-modal');
    setTimeout(() => { el.remove(); }, 250);
  }
}

function currentFamilyInviteCode() {
  const el = document.getElementById('iv-code-value');
  if (el && el.textContent.trim()) return el.textContent.trim();
  return state.familyGroup ? (state.familyGroup.invite_code || '') : '';
}

function copyFamilyInviteCode() {
  const isEl = state.lang === 'el';
  const code = currentFamilyInviteCode();
  if (!code || !navigator.clipboard) return;
  navigator.clipboard.writeText(code).then(() => {
    if (typeof showSyncToast === 'function') showSyncToast(isEl ? 'Αντεγράφη ο κωδικός' : 'Code copied', 2000);
  });
}

async function loadPendingFamilyInvites() {
  const box = document.getElementById('iv-pending');
  if (!box || !state.supabaseClient || !state.familyGroup) return;
  const isEl = state.lang === 'el';
  try {
    const { data, error } = await state.supabaseClient
      .from('pending_invitations')
      .select('id, invited_email, role, created_at')
      .eq('family_id', state.familyGroup.id)
      .order('created_at', { ascending: false });
    if (error || !data || !data.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = `<span class="iv-sec">${isEl ? 'Εκκρεμείς προσκλήσεις' : 'Pending invitations'}</span>` + data.map(p => `
      <div class="fm-a">
        <span class="fm-av fm-av-xs iv-mail-ic"><i class="fa-regular fa-envelope"></i></span>
        <div class="fm-a-t">${_famEsc(p.invited_email)}<span>${p.role === 'admin' ? (isEl ? 'Διαχειριστής' : 'Admin') : (isEl ? 'Μέλος' : 'Member')} · ${isEl ? 'στάλθηκε ' : 'sent '}${_famEsc(formatRelativeTime(p.created_at))}</span></div>
        <button type="button" class="iv-cancel" onclick="cancelPendingFamilyInvite('${_famEsc(p.id)}')">${isEl ? 'Ακύρωση' : 'Cancel'}</button>
      </div>`).join('');
    box.hidden = false;
  } catch (e) {
    box.hidden = true;
  }
}

async function cancelPendingFamilyInvite(id) {
  if (!state.supabaseClient || !id) return;
  const isEl = state.lang === 'el';
  try {
    const { error } = await state.supabaseClient.from('pending_invitations').delete().eq('id', id);
    if (error) throw error;
    if (typeof showSyncToast === 'function') showSyncToast(isEl ? 'Η πρόσκληση ακυρώθηκε' : 'Invitation cancelled', 2000);
    loadPendingFamilyInvites();
  } catch (err) {
    if (typeof showSyncToast === 'function') showSyncToast((isEl ? 'Σφάλμα: ' : 'Error: ') + (err.message || err), 3000);
  }
}

async function regenerateFamilyInviteCode() {
  if (!state.supabaseClient || !state.familyGroup) return;
  const isEl = state.lang === 'el';
  const ok = await showConfirm(
    isEl ? 'Ο τωρινός κωδικός θα σταματήσει να λειτουργεί. Όσοι τον έχουν ήδη θα χρειαστούν τον νέο. Τα μέλη που είναι ήδη μέσα δεν επηρεάζονται.'
      : 'The current code will stop working. Anyone who has it will need the new one. Members already in the family are not affected.',
    isEl ? 'Νέος κωδικός' : 'New code', '🔄');
  if (!ok) return;
  try {
    const { data, error } = await state.supabaseClient.rpc('regenerate_family_invite_code');
    if (error) throw error;
    if (!data) throw new Error('no code');
    state.familyGroup.invite_code = data;
    try { localStorage.setItem('cached_family_group', JSON.stringify(state.familyGroup)); } catch (_) { /* cache only */ }
    const el = document.getElementById('iv-code-value');
    if (el) el.textContent = data;
    renderPartnerSection();
    if (typeof showSyncToast === 'function') showSyncToast(isEl ? 'Νέος κωδικός: ' + data : 'New code: ' + data, 2500);
  } catch (err) {
    const msg = String((err && err.message) || err);
    const notReady = /regenerate_family_invite_code|function|schema cache/i.test(msg);
    if (typeof showSyncToast === 'function') {
      showSyncToast(notReady
        ? (isEl ? 'Η αλλαγή κωδικού δεν είναι διαθέσιμη ακόμα. Δοκίμασε αργότερα.' : 'Changing the code is not available yet. Please try later.')
        : ((isEl ? 'Σφάλμα: ' : 'Error: ') + msg), 3500);
    }
  }
}

// Server messages from join_family_group → plain words
function friendlyFamilyJoinError(err) {
  const isEl = state.lang === 'el';
  const msg = String((err && err.message) || err || '');
  if (/member limit/i.test(msg)) {
    return isEl ? 'Η οικογένεια έχει ήδη 2 μέλη. Για περισσότερα μέλη χρειάζεται PRO σε κάποιο μέλος του σπιτιού.'
      : 'This family already has 2 members. More members need PRO on someone in the household.';
  }
  if (/invalid invite code/i.test(msg)) {
    return isEl ? 'Ο κωδικός δεν βρέθηκε. Έλεγξε ότι τον έγραψες σωστά ή ζήτα νέο.' : 'Code not found. Check it or ask for a new one.';
  }
  return (isEl ? 'Σφάλμα κατά τη σύνδεση: ' : 'Error joining family: ') + msg;
}

// What the invitee sees before joining: family, who invites, what happens.
async function openFamilyJoinSheet(code, opts) {
  opts = opts || {};
  const isEl = state.lang === 'el';
  code = String(code || '').trim().toUpperCase();
  if (!code || !state.supabaseClient || !state.currentUser) return;

  let preview = opts.preview || null;
  if (!preview) {
    try {
      const { data, error } = await state.supabaseClient.rpc('get_family_invite_preview', { code });
      if (!error) preview = data;
      if (!error && !data) {
        window.showAlert(friendlyFamilyJoinError({ message: 'Invalid invite code' }));
        return;
      }
    } catch (_) { /* older database: fall back below */ }
  }
  if (!preview) {
    // Database without the preview function yet: the old lookup.
    try {
      const { data } = await state.supabaseClient.from('family_groups').select('name').eq('invite_code', code).single();
      if (data) preview = { name: data.name };
    } catch (_) { /* name unknown */ }
  }
  if (preview && preview.already_member) {
    if (typeof showSyncToast === 'function') showSyncToast(isEl ? 'Είσαι ήδη μέλος αυτής της οικογένειας.' : 'You are already in this family.', 2500);
    return;
  }

  const familyName = preview && preview.name ? preview.name : (isEl ? 'Οικογένεια' : 'Family');
  const inviter = opts.inviterName || (preview && preview.admin_name) || '';
  const role = opts.role === 'admin' ? 'admin' : 'member';
  const roleText = role === 'admin' ? (isEl ? 'Διαχειριστής' : 'Admin') : (isEl ? 'Μέλος' : 'Member');
  const members = preview && typeof preview.members === 'number' ? preview.members : null;
  const inFamily = !!(state.userProfile && state.userProfile.family_id);

  const existing = document.getElementById('family-join-sheet');
  if (existing) existing.remove();
  const overlay = document.createElement('div');
  overlay.id = 'family-join-sheet';
  overlay.className = 'modal-overlay';
  overlay.style.zIndex = '15500';
  overlay.style.alignItems = 'center';
  overlay.style.justifyContent = 'center';
  overlay.innerHTML = `
    <div class="modal-content iv fj">
      <div class="fj-head">
        <div class="fj-ic"><i class="fa-solid fa-people-roof"></i></div>
        <div class="fj-by">${inviter ? _famEsc(isEl ? `Ο/Η ${inviter} σε προσκαλεί στην` : `${inviter} invites you to`) : (isEl ? 'Πρόσκληση στην' : 'Invitation to')}</div>
        <div class="fj-name">${_famEsc(familyName)}</div>
        <div class="fj-meta">${members != null ? _famEsc(isEl ? `${members} ${members === 1 ? 'μέλος' : 'μέλη'} · ` : `${members} ${members === 1 ? 'member' : 'members'} · `) : ''}${_famEsc(isEl ? `θα μπεις ως ${roleText}` : `you join as ${roleText}`)}</div>
      </div>
      <div class="iv-box">
        <span class="iv-sec">${isEl ? 'Τι θα γίνει' : 'What happens'}</span>
        <div class="fm-a"><span class="fm-av fm-av-xs iv-mail-ic"><i class="fa-solid fa-eye"></i></span><div class="fm-a-t">${isEl ? 'Θα βλέπετε όλοι τις κινήσεις του σπιτιού' : 'You will all see the household\'s entries'}<span>${isEl ? 'Και οι δικές σου κινήσεις θα φαίνονται στα άλλα μέλη' : 'Your entries will be visible to the others too'}</span></div></div>
        <div class="fm-a"><span class="fm-av fm-av-xs iv-mail-ic"><i class="fa-solid fa-wallet"></i></span><div class="fm-a-t">${isEl ? 'Τα πορτοφόλια και οι κατηγορίες σου ενώνονται με της οικογένειας' : 'Your wallets and categories join the family\'s'}<span>${isEl ? 'Όσα έχουν ίδιο όνομα γίνονται ένα' : 'Ones with the same name become one'}</span></div></div>
        <div class="fm-a"><span class="fm-av fm-av-xs iv-mail-ic"><i class="fa-solid fa-right-from-bracket"></i></span><div class="fm-a-t">${isEl ? 'Μπορείς να αποχωρήσεις όποτε θέλεις' : 'You can leave whenever you like'}<span>${isEl ? 'Από Περισσότερα → Διαχείριση Οικογένειας' : 'From More → Family Management'}</span></div></div>
      </div>
      ${inFamily ? `<div class="fj-warn">${isEl ? 'Είσαι ήδη σε άλλη οικογένεια. Πρώτα κάνε Αποχώρηση από εκείνη.' : 'You are already in another family. Leave it first.'}</div>` : ''}
      <button type="button" class="fm-btn fm-btn-primary fm-btn-block fj-go" id="family-join-go" ${inFamily ? 'disabled' : ''}>${isEl ? 'Σύνδεση' : 'Join'}</button>
      <button type="button" class="fj-later" id="family-join-later">${isEl ? 'Όχι τώρα' : 'Not now'}</button>
    </div>`;
  document.body.appendChild(overlay);
  openModal('family-join-sheet', { instant: true });

  const close = () => { closeModal('family-join-sheet'); setTimeout(() => overlay.remove(), 250); };
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelector('#family-join-later').onclick = () => {
    close();
    if (typeof opts.onDecline === 'function') opts.onDecline();
  };
  overlay.querySelector('#family-join-go').onclick = async () => {
    const btn = overlay.querySelector('#family-join-go');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
    try {
      const { error } = await state.supabaseClient.rpc('join_family_group', { invite_code_input: code, invite_role_input: role });
      if (error) throw error;
      try { localStorage.setItem('family_join_card_dismissed', '1'); } catch (_) { /* ignore */ }
      window.showAlert(isEl ? 'Συνδεθήκατε επιτυχώς στην οικογένεια!' : 'Joined the family successfully!');
      window.location.reload();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = isEl ? 'Σύνδεση' : 'Join';
      window.showAlert(friendlyFamilyJoinError(err));
    }
  };
}

// "Σε κάλεσε κάποιος στην οικογένειά του;" — first days after sign-up, until dismissed.
function renderFamilyJoinCard() {
  const slot = document.getElementById('family-join-card-slot');
  if (!slot) return;
  const isEl = state.lang === 'el';
  let dismissed = false;
  try { dismissed = localStorage.getItem('family_join_card_dismissed') === '1'; } catch (_) { /* ignore */ }
  const u = state.currentUser;
  const created = u && u.created_at ? new Date(u.created_at).getTime() : NaN;
  const isNew = !isNaN(created) && (Date.now() - created) < 14 * 86400000;
  const show = !!(u && state.userProfile && !state.userProfile.family_id && isNew && !dismissed);
  if (!show) { slot.hidden = true; slot.innerHTML = ''; return; }
  if (slot.dataset.lang === (state.lang || 'el') && slot.innerHTML) { slot.hidden = false; return; }
  slot.dataset.lang = state.lang || 'el';
  slot.innerHTML = `
    <div class="fjc">
      <button type="button" class="fjc-x" onclick="dismissFamilyJoinCard()" aria-label="${isEl ? 'Κλείσιμο' : 'Close'}"><i class="fa-solid fa-xmark"></i></button>
      <div class="fjc-h">
        <div class="fjc-ic"><i class="fa-solid fa-people-roof"></i></div>
        <div><b>${isEl ? 'Σε κάλεσε κάποιος στην οικογένειά του;' : 'Did someone invite you to their family?'}</b><span>${isEl ? 'Γράψε τον κωδικό που σου έστειλε' : 'Enter the code they sent you'}</span></div>
      </div>
      <div class="fm-in">
        <input type="text" id="family-join-card-input" class="fm-code-input" placeholder="X1Y2Z3" maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false"
          onkeydown="if(event.key==='Enter'){event.preventDefault();submitFamilyJoinCard();}">
        <button type="button" class="fm-btn fm-btn-primary" onclick="submitFamilyJoinCard()">${isEl ? 'Σύνδεση' : 'Join'}</button>
      </div>
      <div class="fjc-f">${isEl ? 'Δεν έχεις κωδικό; Πάτα το ✕. Τον βρίσκεις και στο Περισσότερα → Διαχείριση Οικογένειας.' : 'No code? Tap ✕. You can also find it in More → Family Management.'}</div>
    </div>`;
  slot.hidden = false;
}

function dismissFamilyJoinCard() {
  try { localStorage.setItem('family_join_card_dismissed', '1'); } catch (_) { /* ignore */ }
  const slot = document.getElementById('family-join-card-slot');
  if (slot) { slot.hidden = true; slot.innerHTML = ''; }
}

// Android browser opened an invite link: open it in the app if installed
// (intent:// falls back to the Play Store page when it is not).
function offerOpenInviteInApp(code) {
  code = String(code || '').trim().toUpperCase();
  if (!code || document.getElementById('family-open-app-sheet')) return;
  const isEl = state.lang === 'el';
  const play = 'https://play.google.com/store/apps/details?id=com.budgetassistant.app';
  const intentUrl = 'intent://invite?invite=' + encodeURIComponent(code)
    + '#Intent;scheme=budgetassistant;package=com.budgetassistant.app;S.browser_fallback_url=' + encodeURIComponent(play) + ';end';
  const overlay = document.createElement('div');
  overlay.id = 'family-open-app-sheet';
  overlay.className = 'modal-overlay';
  overlay.style.zIndex = '16000';
  overlay.style.alignItems = 'center';
  overlay.style.justifyContent = 'center';
  overlay.innerHTML = `
    <div class="modal-content iv fj">
      <div class="fj-head">
        <div class="fj-ic"><i class="fa-solid fa-people-roof"></i></div>
        <div class="fj-name">${isEl ? 'Πρόσκληση σε οικογένεια' : 'Family invitation'}</div>
        <div class="fj-meta">${isEl ? 'Κωδικός' : 'Code'} <code class="fj-code">${_famEsc(code)}</code></div>
      </div>
      <a class="fm-btn fm-btn-primary fm-btn-block" href="${intentUrl}">${isEl ? 'Άνοιγμα στην εφαρμογή' : 'Open in the app'}</a>
      <button type="button" class="fj-later" id="family-open-app-here">${isEl ? 'Συνέχεια εδώ' : 'Continue here'}</button>
    </div>`;
  document.body.appendChild(overlay);
  openModal('family-open-app-sheet', { instant: true });
  const close = () => { closeModal('family-open-app-sheet'); setTimeout(() => overlay.remove(), 250); };
  overlay.querySelector('#family-open-app-here').onclick = close;
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
}

function submitFamilyJoinCard() {
  const input = document.getElementById('family-join-card-input');
  const code = input ? input.value.trim().toUpperCase() : '';
  if (!code) {
    window.showAlert(state.lang === 'el' ? 'Παρακαλώ εισάγετε τον κωδικό πρόσκλησης.' : 'Please enter the invite code.');
    return;
  }
  openFamilyJoinSheet(code);
}

window.openInviteModal = openInviteModal;
window.closeInviteModal = closeInviteModal;

function getMemberInitials(m) {
  const name = (m.display_name || m.email.split('@')[0] || '').trim();
  const parts = name.split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
  }
  if (name.length >= 2) {
    return name.substring(0, 2).toUpperCase();
  }
  return (name.substring(0, 1) || '?').toUpperCase();
}

function getMemberBadgeHTML(t) {
  if (state.userProfile && state.userProfile.family_id && t.user_id) {
    if (!t.family_id) {
      return `<span class="trans-personal-badge" style="background:rgba(255,255,255,0.08);color:var(--text-muted);display:inline-flex;align-items:center;gap:3px;padding:1px 6px;border-radius:10px;font-size:9.5px;font-weight:600;margin-left:6px;vertical-align:middle;border:1px solid rgba(255,255,255,0.1);" title="${state.lang === 'el' ? 'Ατομική Κίνηση' : 'Personal Entry'}"><i class="fa-solid fa-lock" style="font-size:8px;"></i> ${state.lang === 'el' ? 'Ατομική' : 'Personal'}</span>`;
    }
    const creator = state.familyProfiles.find(p => p.id === t.user_id);
    if (creator) {
      const initials = getMemberInitials(creator);
      const gradient = getMemberColorGradient(creator.id);
      const creatorName = creator.display_name || creator.email.split('@')[0];
      return `<span class="trans-member-badge" style="background:${gradient};color:white;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;font-size:8px;font-weight:800;text-transform:uppercase;margin-left:6px;vertical-align:middle;box-shadow:0 1px 3px rgba(0,0,0,0.15);border:none;flex-shrink:0;" title="${state.lang === 'el' ? 'Προστέθηκε από: ' : 'Added by: '}${creatorName}">${initials}</span>`;
    }
  }
  const isPartner = state.partnerProfile && t.user_id === state.partnerProfile.id;
  return isPartner ? ` <i class="fa-solid fa-user-group partner-badge-icon" title="${state.lang === 'el' ? 'Προστέθηκε από τον σύντροφο' : 'Added by partner'}"></i>` : '';
}

function getMemberColorGradient(userId) {
  let hash = 0;
  if (userId) {
    for (let i = 0; i < userId.length; i++) {
      hash = userId.charCodeAt(i) + ((hash << 5) - hash);
    }
  }
  const gradients = [
    'linear-gradient(135deg, #e05e55 0%, #ff8a80 100%)', // Original Coral/Red-ish
    'linear-gradient(135deg, #2ec4b6 0%, #8fd3f4 100%)', // Emerald Green
    'linear-gradient(135deg, #4facfe 0%, #00f2fe 100%)', // Neon Blue
    'linear-gradient(135deg, #ab47bc 0%, #fccb90 100%)', // Purple/Gold
    'linear-gradient(135deg, #4caf50 0%, #81c784 100%)', // Green
    'linear-gradient(135deg, #f5576c 0%, #f093fb 100%)', // Pink/Purple
    'linear-gradient(135deg, #ffa726 0%, #ffcc80 100%)', // Orange/Peach
    'linear-gradient(135deg, #00b4d8 0%, #90e0ef 100%)'  // Teal/Sky
  ];
  const index = Math.abs(hash) % gradients.length;
  return gradients[index];
}

async function createFamilyGroup() {
  if (!state.supabaseClient || !state.currentUser) return;
  const nameInput = document.getElementById('create-family-name-input');
  if (!nameInput) return;

  let groupName = nameInput.value.trim();
  if (!groupName) {
    groupName = state.lang === 'el' ? 'Οικογενειακός Προϋπολογισμός' : 'Family Budget';
  }

  try {
    const { data: newFamilyId, error } = await state.supabaseClient.rpc('create_family_group', { group_name: groupName });
    if (error) throw error;

    window.showAlert(state.lang === 'el' ? '🎉 Η οικογένεια δημιουργήθηκε με επιτυχία!' : '🎉 Family group created successfully!');
    window.location.reload();
  } catch (err) {
    console.error('Error creating family group:', err);
    window.showAlert(state.lang === 'el' ? 'Σφάλμα κατά τη δημιουργία: ' + err.message : 'Error creating group: ' + err.message);
  }
}

async function joinFamilyGroup() {
  if (!state.supabaseClient || !state.currentUser) return;
  const codeInput = document.getElementById('join-family-code-input');
  if (!codeInput) return;

  const code = codeInput.value.trim().toUpperCase();
  if (!code) {
    window.showAlert(state.lang === 'el' ? 'Παρακαλώ εισάγετε τον κωδικό πρόσκλησης.' : 'Please enter the invite code.');
    return;
  }

  // Show who/what first, then join from the sheet.
  openFamilyJoinSheet(code);
}

async function leaveFamilyGroup() {
  if (!state.supabaseClient || !state.currentUser) return;
  const isEl = state.lang === 'el';

  // Determine if this user is the last admin AND alone in the family (family will be deleted)
  const myRole = state.userProfile ? state.userProfile.role : 'member';
  const otherMembers = (state.familyProfiles || []).filter(p => p.id !== state.currentUser.id);
  const isLastAdminAlone = myRole === 'admin' && otherMembers.length === 0;

  let confirmMsg;
  if (isLastAdminAlone) {
    confirmMsg = isEl
      ? 'Είστε το μοναδικό μέλος. Με την αποχώρησή σας η οικογένεια θα διαγραφεί οριστικά.'
      : 'You are the only member. Leaving will permanently delete the family.';
  } else {
    confirmMsg = isEl
      ? 'Θα χάσετε την πρόσβαση στα κοινά οικονομικά δεδομένα και στο ιστορικό της ομάδας.'
      : 'You will lose access to the shared financial data and the family history.';
  }

  const confirmed = await showConfirm(confirmMsg, isEl ? 'Αποχώρηση από την οικογένεια' : 'Leave Family', '🚪');
  if (!confirmed) return;

  // Loading state on the Leave button to prevent double-clicks
  const leaveBtn = document.getElementById('family-leave-btn');
  if (leaveBtn) {
    leaveBtn.disabled = true;
    leaveBtn.style.opacity = '0.6';
    leaveBtn.style.pointerEvents = 'none';
    leaveBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin" style="margin-right:5px;"></i>${isEl ? 'Αποχώρηση...' : 'Leaving...'}`;
  }

  try {
    const { data, error } = await state.supabaseClient.rpc('leave_family_group');
    if (error) throw error;

    // Update local state to reflect leaving the family (no full page reload)
    if (state.userProfile) {
      state.userProfile.family_id = null;
      state.userProfile.role = 'member';
      localStorage.setItem('cached_user_profile', JSON.stringify(state.userProfile));
    }
    state.familyProfiles = [];
    state.familyGroup = null;
    state.partnerProfile = null;
    localStorage.removeItem('cached_family_profiles');
    localStorage.removeItem('cached_family_group');
    localStorage.removeItem('cached_partner_profile');

    // Re-render the Family Hub into the "Create / Join family" state
    renderPartnerSection();

    showSyncToast(isEl ? '✓ Αποχωρήσατε από την οικογένεια.' : '✓ You left the family.', 2500);
  } catch (err) {
    console.error('Error leaving family group:', err);

    // Restore the Leave button
    if (leaveBtn) {
      leaveBtn.disabled = false;
      leaveBtn.style.opacity = '1';
      leaveBtn.style.pointerEvents = 'auto';
      leaveBtn.innerHTML = `<i class="fa-solid fa-right-from-bracket" style="margin-right:5px;"></i>${isEl ? 'Αποχώρηση' : 'Leave'}`;
    }

    // Friendly Greek message for the "last admin" database safeguard
    const msg = (err && err.message) ? err.message.toLowerCase() : '';
    if (msg.includes('last admin') || msg.includes('promote another member')) {
      showSyncToast(isEl
        ? '⚠️ Δεν μπορείτε να αποχωρήσετε γιατί είστε ο μόνος διαχειριστής. Προωθήστε κάποιο μέλος σε διαχειριστή πρώτα.'
        : '⚠️ You cannot leave because you are the only admin. Promote another member to admin first.', 3500);
    } else {
      showSyncToast(isEl ? '⚠️ Σφάλμα κατά την αποχώρηση: ' + err.message : '⚠️ Error leaving family: ' + err.message, 3500);
    }
  }
}

async function kickFamilyMember(memberId) {
  if (!state.supabaseClient || !state.currentUser) return;
  const isEl = state.lang === 'el';

  const member = (state.familyProfiles || []).find(p => p.id === memberId);
  const memberName = member ? (member.display_name || (member.email ? member.email.split('@')[0] : '')) : '';

  const confirmMsg = isEl
    ? (memberName ? `Θα αφαιρέσετε τον/την ${memberName} από την οικογένεια. Θα χάσει την πρόσβαση στα κοινά οικονομικά δεδομένα.` : 'Θα αφαιρέσετε αυτό το μέλος από την οικογένεια. Θα χάσει την πρόσβαση στα κοινά οικονομικά δεδομένα.')
    : (memberName ? `You are about to remove ${memberName} from the family. They will lose access to the shared financial data.` : 'You are about to remove this member from the family. They will lose access to the shared financial data.');

  const confirmed = await showConfirm(confirmMsg, isEl ? 'Αποβολή Μέλους' : 'Kick Member', '🚪');
  if (!confirmed) return;

  try {
    const { data, error } = await state.supabaseClient.rpc('kick_family_member', { member_id_input: memberId });
    if (error) throw error;

    // Update local state: remove the member from familyProfiles
    state.familyProfiles = (state.familyProfiles || []).filter(p => p.id !== memberId);
    if (state.partnerProfile && state.partnerProfile.id === memberId) {
      state.partnerProfile = null;
      localStorage.removeItem('cached_partner_profile');
    }
    localStorage.setItem('cached_family_profiles', JSON.stringify(state.familyProfiles));

    renderPartnerSection();
    showSyncToast(isEl ? '✓ Το μέλος αφαιρέθηκε από την οικογένεια.' : '✓ Member removed from the family.', 2500);
  } catch (err) {
    console.error('Error kicking member:', err);
    showSyncToast(isEl ? '⚠️ Σφάλμα κατά την αφαίρεση: ' + err.message : '⚠️ Error kicking member: ' + err.message, 3500);
  }
}

async function changeMemberRole(memberId, role) {
  if (!state.supabaseClient || !state.currentUser) return;
  const isEl = state.lang === 'el';

  const member = (state.familyProfiles || []).find(p => p.id === memberId);
  const memberName = member ? (member.display_name || (member.email ? member.email.split('@')[0] : '')) : '';
  const isPromote = role === 'admin';

  const confirmMsg = isEl
    ? (isPromote
      ? (memberName ? `Θα ορίσετε τον/την ${memberName} ως Διαχειριστή. Θα μπορεί να διαχειρίζεται τα μέλη και την οικογένεια.` : 'Θα ορίσετε αυτό το μέλος ως Διαχειριστή.')
      : (memberName ? `Θα ορίσετε τον/την ${memberName} ως απλό Μέλος.` : 'Θα ορίσετε αυτό το μέλος ως απλό Μέλος.'))
    : (isPromote
      ? (memberName ? `You are about to make ${memberName} an Admin. They will be able to manage members and the family.` : 'You are about to make this member an Admin.')
      : (memberName ? `You are about to set ${memberName} as a regular Member.` : 'You are about to set this member as a regular Member.'));

  const confirmed = await showConfirm(confirmMsg, isEl ? 'Αλλαγή Ρόλου' : 'Change Role', '👤');
  if (!confirmed) return;

  try {
    const { data, error } = await state.supabaseClient.rpc('change_member_role', { member_id_input: memberId, new_role: role });
    if (error) throw error;

    // Update local state: change the member's role
    const target = (state.familyProfiles || []).find(p => p.id === memberId);
    if (target) {
      target.role = role;
      localStorage.setItem('cached_family_profiles', JSON.stringify(state.familyProfiles));
    }

    renderPartnerSection();
    showSyncToast(isEl
      ? (isPromote ? '✓ Ο ρόλος άλλαξε σε Διαχειριστής.' : '✓ Ο ρόλος άλλαξε σε Μέλος.')
      : (isPromote ? '✓ Role changed to Admin.' : '✓ Role changed to Member.'), 2500);
  } catch (err) {
    console.error('Error changing role:', err);
    showSyncToast(isEl ? '⚠️ Σφάλμα κατά την αλλαγή ρόλου: ' + err.message : '⚠️ Error updating role: ' + err.message, 3500);
  }
}

async function inviteMemberByEmail() {
  if (!state.supabaseClient || !state.currentUser || !state.familyGroup) return;
  const emailInput = document.getElementById('invite-email-input');
  if (!emailInput) return;

  const email = emailInput.value.trim().toLowerCase();
  if (!email) {
    window.showAlert(state.lang === 'el' ? 'Παρακαλώ εισάγετε ένα έγκυρο email.' : 'Please enter a valid email.');
    return;
  }

  if (email === state.currentUser.email.toLowerCase()) {
    window.showAlert(state.lang === 'el' ? 'Δεν μπορείτε να προσκαλέσετε το δικό σας email!' : 'You cannot invite your own email!');
    return;
  }

  try {
    const isAlreadyMember = state.familyProfiles.some(m => m.email.toLowerCase() === email);
    if (isAlreadyMember) {
      window.showAlert(state.lang === 'el' ? 'Αυτός ο χρήστης είναι ήδη μέλος της οικογένειας!' : 'This user is already a member of your family!');
      return;
    }

    // PREMIUM GATE: Free allows up to 2 members (user + 1). Adding a 3rd member
    // requires Premium. This is a UX check; the authoritative enforcement is
    // server-side in join_family_group / the RPC.
    const currentMemberCount = (state.familyProfiles || []).length;
    if (currentMemberCount >= PREMIUM_LIMITS.familyMembers && !isPremium()) {
      if (typeof showLimitSheet === 'function') showLimitSheet('members');
      else if (typeof openPremiumModal === 'function') openPremiumModal('family');
      return;
    }

    const roleSelect = document.getElementById('invite-role-select');
    const selectedRole = roleSelect ? roleSelect.value : 'member';

    const { error } = await state.supabaseClient
      .from('pending_invitations')
      .insert([{
        family_id: state.familyGroup.id,
        invited_email: email,
        invited_by: state.currentUser.id,
        role: selectedRole
      }]);

    if (error && error.code !== '23505') { // 23505 is unique constraint (already invited)
      throw error;
    }

    const adminName = state.userProfile ? (state.userProfile.display_name || state.currentUser.email.split('@')[0]) : state.currentUser.email.split('@')[0];
    const familyName = state.familyGroup.name;
    const inviteCode = state.familyGroup.invite_code;
    const subject = state.lang === 'el'
      ? `Πρόσκληση Σύνδεσης στο Budget Assistant`
      : `Invitation to Join Budget Assistant`;

    const body = (typeof window.buildFamilyInviteMessage === 'function')
      ? window.buildFamilyInviteMessage(inviteCode, { email: true, inviterName: adminName, familyName })
      : `${familyName} · ${inviteCode}`;

    const mailtoUrl = `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    window.location.href = mailtoUrl;

    window.showAlert(state.lang === 'el'
      ? '🎉 Η πρόσκληση καταχωρήθηκε στη βάση! Ανοίγει το πρόγραμμα email σας για την αποστολή του συνδέσμου.'
      : '🎉 Invitation saved! Your email client will now open to send the link.');

    emailInput.value = '';
    loadPendingFamilyInvites();
  } catch (err) {
    console.error('Error inviting member:', err);
    window.showAlert(state.lang === 'el' ? 'Σφάλμα κατά την πρόσκληση: ' + err.message : 'Error sending invitation: ' + err.message);
  }
}

function openRenameFamilyModal() {
  if (!state.currentUser || !state.familyGroup) return;
  const isEl = state.lang === 'el';
  const currentName = state.familyGroup.name || '';

  // Remove any existing instance first
  const existing = document.getElementById('family-rename-modal');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'family-rename-modal';
  overlay.className = 'modal-overlay';
  overlay.style.zIndex = '15000';
  overlay.style.alignItems = 'center';
  overlay.style.justifyContent = 'center';
  overlay.setAttribute('onclick', "if(event.target===this)closeRenameFamilyModal()");

  overlay.innerHTML = `
    <div class="modal-content" style="max-width:400px;display:flex;flex-direction:column;gap:16px;padding:24px 20px;border-radius:18px;margin:auto;">
      <div style="display:flex;align-items:center;gap:10px;">
        <div style="width:38px;height:38px;border-radius:11px;background:linear-gradient(135deg,var(--accent),#4caf50);color:#fff;display:flex;align-items:center;justify-content:center;font-size:17px;flex-shrink:0;box-shadow:0 4px 12px rgba(var(--accent-rgb,124,106,247),0.35);">
          <i class="fa-solid fa-pen-to-square"></i>
        </div>
        <div style="flex:1;min-width:0;">
          <div style="font-family:'Outfit',sans-serif;font-size:15px;font-weight:800;color:var(--text-primary);">${isEl ? 'Μετονομασία Οικογένειας' : 'Rename Family'}</div>
          <div style="font-size:11px;color:var(--text-muted);">${isEl ? 'Εισάγετε το νέο όνομα της οικογένειας' : 'Enter the new family name'}</div>
        </div>
        <button type="button" onclick="closeRenameFamilyModal()" class="icon-btn" style="color:var(--text-secondary);padding:6px;font-size:15px;cursor:pointer;background:none;border:none;flex-shrink:0;" aria-label="Close">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>

      <input type="text" id="family-rename-input" class="form-input" value="${escapeHtml(currentName)}" maxlength="60" placeholder="${isEl ? 'Όνομα οικογένειας' : 'Family name'}" style="font-size:16px !important;padding:12px 14px;margin:4px 0 6px 0;border-radius:12px;background:rgba(0,0,0,0.25);border:1px solid var(--border);color:var(--text-primary);">

      <div style="display:flex;gap:8px;justify-content:flex-end;">
        <button type="button" onclick="closeRenameFamilyModal()" class="btn btn-secondary" style="padding:9px 16px;font-size:12.5px;font-weight:700;border-radius:10px;white-space:nowrap;">
          ${isEl ? 'Ακύρωση' : 'Cancel'}
        </button>
        <button type="button" id="family-rename-save-btn" onclick="submitRenameFamily()" class="btn btn-primary" style="padding:9px 16px;font-size:12.5px;font-weight:700;border-radius:10px;white-space:nowrap;background:var(--accent);color:#fff;border:none;box-shadow:0 3px 10px rgba(var(--accent-rgb,124,106,247),0.3);cursor:pointer;">
          <i class="fa-solid fa-check" style="margin-right:4px;"></i>${isEl ? 'Αποθήκευση' : 'Save'}
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  openModal('family-rename-modal', { instant: true });

  // Focus the input safely without forcing full text selection overlay
  const input = document.getElementById('family-rename-input');
  if (input) {
    setTimeout(() => {
      input.focus();
      try {
        const len = input.value.length;
        input.setSelectionRange(len, len);
      } catch (err) { }
    }, 100);
    // Enter key submits, Escape closes
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitRenameFamily();
      } else if (e.key === 'Escape') {
        closeRenameFamilyModal();
      }
    });
  }
}

function closeRenameFamilyModal() {
  const el = document.getElementById('family-rename-modal');
  if (el) {
    closeModal('family-rename-modal', { instant: true });
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 250);
  }
}

async function submitRenameFamily() {
  if (!state.supabaseClient || !state.currentUser || !state.familyGroup) return;
  const input = document.getElementById('family-rename-input');
  const newName = input ? input.value : '';
  const trimmed = newName.trim();
  if (!trimmed) {
    showSyncToast(state.lang === 'el' ? 'Το όνομα δεν μπορεί να είναι κενό.' : 'Name cannot be empty.', 2500);
    if (input) input.focus();
    return;
  }

  const saveBtn = document.getElementById('family-rename-save-btn');
  if (saveBtn) { saveBtn.disabled = true; saveBtn.style.opacity = '0.6'; }

  try {
    const { data, error } = await state.supabaseClient.rpc('rename_family_group', { new_name: trimmed });
    if (error) throw error;

    state.familyGroup.name = trimmed;
    closeRenameFamilyModal();
    showSyncToast(state.lang === 'el' ? '✓ Το όνομα ενημερώθηκε' : '✓ Name updated successfully', 2000);
    renderPartnerSection();
  } catch (err) {
    console.error('Error renaming family group:', err);
    if (saveBtn) { saveBtn.disabled = false; saveBtn.style.opacity = '1'; }
    showSyncToast(state.lang === 'el' ? 'Σφάλμα κατά τη μετονομασία: ' + err.message : 'Error renaming family group: ' + err.message, 3000);
  }
}

// Keep the original async entry point name so the long-press handler still works
async function promptRenameFamilyGroup() {
  openRenameFamilyModal();
}

function toggleMemberMenu(event, memberId) {
  event.stopPropagation();
  document.querySelectorAll('.member-dropdown-menu').forEach(menu => {
    if (menu.id !== `member-menu-${memberId}`) {
      menu.style.display = 'none';
    }
  });

  const menu = document.getElementById(`member-menu-${memberId}`);
  if (menu) {
    if (menu.style.display === 'none' || !menu.style.display) {
      menu.style.display = 'block';
    } else {
      menu.style.display = 'none';
    }
  }
}

// Bind to window for HTML accessibility
window.createFamilyGroup = createFamilyGroup;
window.joinFamilyGroup = joinFamilyGroup;
window.leaveFamilyGroup = leaveFamilyGroup;
window.kickFamilyMember = kickFamilyMember;
window.changeMemberRole = changeMemberRole;
window.inviteMemberByEmail = inviteMemberByEmail;
window.renderPartnerSection = renderPartnerSection;
window.promptRenameFamilyGroup = promptRenameFamilyGroup;
window.openRenameFamilyModal = openRenameFamilyModal;
window.closeRenameFamilyModal = closeRenameFamilyModal;
window.submitRenameFamily = submitRenameFamily;
window.toggleMemberMenu = toggleMemberMenu;
window.selectInviteRole = selectInviteRole;

function selectInviteRole(role) {
  const r = role === 'admin' ? 'admin' : 'member';
  const hiddenInput = document.getElementById('invite-role-select');
  if (hiddenInput) hiddenInput.value = r;
  const setOn = (el, on) => {
    if (!el) return;
    if (el.classList && typeof el.classList.toggle === 'function') el.classList.toggle('is-on', on);
    if (typeof el.setAttribute === 'function') el.setAttribute('aria-checked', on ? 'true' : 'false');
  };
  setOn(document.getElementById('role-card-member'), r === 'member');
  setOn(document.getElementById('role-card-admin'), r === 'admin');
  const memberDetails = document.getElementById('role-permission-member');
  const adminDetails = document.getElementById('role-permission-admin');
  if (memberDetails && memberDetails.style) memberDetails.style.display = r === 'member' ? '' : 'none';
  if (adminDetails && adminDetails.style) adminDetails.style.display = r === 'admin' ? '' : 'none';
}

  // UMD Exports & Window Binding
  window.renderPartnerSection = renderPartnerSection;
  window.renderFamilyMembersList = renderFamilyMembersList;
  window.renderMemberInviteCode = renderMemberInviteCode;
  window.renderFamilyFeatures = renderFamilyFeatures;
  window.openInviteModal = openInviteModal;
  window.closeInviteModal = closeInviteModal;
  window.createFamilyGroup = createFamilyGroup;
  window.joinFamilyGroup = joinFamilyGroup;
  window.leaveFamilyGroup = leaveFamilyGroup;
  window.kickFamilyMember = kickFamilyMember;
  window.changeMemberRole = changeMemberRole;
  window.inviteMemberByEmail = inviteMemberByEmail;
  window.openRenameFamilyModal = openRenameFamilyModal;
  window.closeRenameFamilyModal = closeRenameFamilyModal;
  window.submitRenameFamily = submitRenameFamily;
  window.promptRenameFamilyGroup = promptRenameFamilyGroup;
  window.toggleMemberMenu = toggleMemberMenu;
  window.selectInviteRole = selectInviteRole;
  window.openFamilyJoinSheet = openFamilyJoinSheet;
  window.offerOpenInviteInApp = offerOpenInviteInApp;
  window.renderFamilyJoinCard = renderFamilyJoinCard;
  window.dismissFamilyJoinCard = dismissFamilyJoinCard;
  window.submitFamilyJoinCard = submitFamilyJoinCard;
  window.regenerateFamilyInviteCode = regenerateFamilyInviteCode;
  window.cancelPendingFamilyInvite = cancelPendingFamilyInvite;
  window.copyFamilyInviteCode = copyFamilyInviteCode;
  window.currentFamilyInviteCode = currentFamilyInviteCode;
  window.friendlyFamilyJoinError = friendlyFamilyJoinError;
  window.getMemberBadgeHTML = getMemberBadgeHTML;
  window.getMemberInitials = getMemberInitials;
  window.getMemberColorGradient = getMemberColorGradient;
  window.getMemberPresence = getMemberPresence;
  window.getFamilyLastActivity = getFamilyLastActivity;

  return {
    renderPartnerSection: renderPartnerSection,
    renderFamilyMembersList: renderFamilyMembersList,
    renderMemberInviteCode: renderMemberInviteCode,
    renderFamilyFeatures: renderFamilyFeatures,
    openInviteModal: openInviteModal,
    closeInviteModal: closeInviteModal,
    createFamilyGroup: createFamilyGroup,
    joinFamilyGroup: joinFamilyGroup,
    leaveFamilyGroup: leaveFamilyGroup,
    kickFamilyMember: kickFamilyMember,
    changeMemberRole: changeMemberRole,
    inviteMemberByEmail: inviteMemberByEmail,
    openRenameFamilyModal: openRenameFamilyModal,
    closeRenameFamilyModal: closeRenameFamilyModal,
    submitRenameFamily: submitRenameFamily,
    promptRenameFamilyGroup: promptRenameFamilyGroup,
    toggleMemberMenu: toggleMemberMenu,
    selectInviteRole: selectInviteRole,
    openFamilyJoinSheet: openFamilyJoinSheet,
    renderFamilyJoinCard: renderFamilyJoinCard,
    friendlyFamilyJoinError: friendlyFamilyJoinError,
    regenerateFamilyInviteCode: regenerateFamilyInviteCode,
    getMemberBadgeHTML: getMemberBadgeHTML,
    getMemberInitials: getMemberInitials,
    getMemberColorGradient: getMemberColorGradient,
    getMemberPresence: getMemberPresence,
    getFamilyLastActivity: getFamilyLastActivity
  };
}));
