/**
 * js/onboardingWizard.js
 *
 * Quick-Start 60-Second Onboarding Wizard & Sample Data Generator.
 * Extracted from app.js (Phase 10 Architectural Domain Extraction).
 *
 * Manages the 60-second baseline profile wizard (income, fixed bills,
 * savings targets), sample/demo transactions & budgets generator,
 * and demo mode lifecycle (header badges, confirmation dialogs, cleanup).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    // Node / CommonJS
    module.exports = factory();
  } else {
    // Browser: attach to root (window)
    var exports = factory();
    Object.assign(root, exports);
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Greek or English variant for the current UI language.
  function L(el, en) {
    return (typeof state !== 'undefined' && state && state.lang === 'en') ? en : el;
  }

  var rootObj = (typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : {})));
  var window = rootObj;
  var windowObj = rootObj;

// Empty on purpose: what is typed here becomes recurring bills, so a person who
// only taps «Συνέχεια» must not end up with a rent they never entered.
let _qsDraft = {
  monthly_income: 0,
  is_household: false,
  rent: 0,
  utilities: 0,
  transport: 0,
  subscriptions: 0,
  target_savings: 0
};

function getQuickStartProfile() {
  try {
    const raw = localStorage.getItem('ba_quick_start_profile');
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function openQuickStartModal(step = 0) {
  const existing = getQuickStartProfile();
  if (existing) {
    if (typeof existing.monthly_income === 'number') _qsDraft.monthly_income = existing.monthly_income;
    if (typeof existing.is_household === 'boolean') _qsDraft.is_household = existing.is_household;
    if (existing.fixed_bills) {
      if (typeof existing.fixed_bills.rent === 'number') _qsDraft.rent = existing.fixed_bills.rent;
      if (typeof existing.fixed_bills.utilities === 'number') _qsDraft.utilities = existing.fixed_bills.utilities;
      if (typeof existing.fixed_bills.transport === 'number') _qsDraft.transport = existing.fixed_bills.transport;
      if (typeof existing.fixed_bills.subscriptions === 'number') _qsDraft.subscriptions = existing.fixed_bills.subscriptions;
    }
    if (typeof existing.target_savings === 'number') _qsDraft.target_savings = existing.target_savings;
  }
  renderQuickStartStep(step);
  openModal('quick-start-modal');
}

function closeQuickStartModal(markSkipped = false) {
  if (markSkipped) {
    localStorage.setItem('ba_ftux_status', 'skipped');
  }
  closeModal('quick-start-modal');
}

// ---------- First transaction ----------
// A new person is asked for one thing they just paid, not for salary and rent.
// `cat` finds the matching category among the ones this account really has.
const FIRST_TX_CHOICES = [
  { id: 'market', icon: 'fa-basket-shopping', color: '#22c55e', el: 'Σούπερ μάρκετ', en: 'Groceries', cat: /σουπερ|supermarket|grocer|τροφιμ|διατροφ|food/ },
  { id: 'coffee', icon: 'fa-mug-hot', color: '#f59e0b', el: 'Καφές', en: 'Coffee', cat: /καφε|coffee|τροφιμ|διατροφ|food/ },
  { id: 'fuel', icon: 'fa-gas-pump', color: '#ef4444', el: 'Βενζίνη', en: 'Fuel', cat: /βενζιν|καυσιμ|fuel|μεταφορες|μετακινησ|transport/ },
  { id: 'eatout', icon: 'fa-burger', color: '#f97316', el: 'Φαγητό έξω', en: 'Eating out', cat: /εστιατορ|φαγητ|restaurant|eating|τροφιμ|διατροφ|food/ },
  { id: 'bill', icon: 'fa-file-invoice', color: '#38bdf8', el: 'Λογαριασμός', en: 'Bill', cat: /λογαριασμ|bills|utilit|σπιτι|home|hous/ },
  { id: 'other', icon: 'fa-ellipsis', color: '#94a3b8', el: 'Κάτι άλλο', en: 'Something else', cat: null }
];

// The regex alternatives go from the closest category to the more general one.
function firstTxCategory(choice, categories) {
  if (!choice || !choice.cat) return '';
  const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const names = (categories || []).filter(c => c && c.name && (!c.type || c.type === 'expense')).map(c => c.name);
  for (const word of choice.cat.source.split('|')) {
    const hit = names.find(n => plain(n).includes(word));
    if (hit) return hit;
  }
  return '';
}

function openFirstTransactionSheet() {
  const body = document.getElementById('quick-start-body');
  const modal = document.getElementById('quick-start-modal');
  if (!body || (modal && modal.classList && modal.classList.contains('active'))) return;
  body.innerHTML = `
    <h3 class="ft-title">${L('Τι πλήρωσες τελευταία;', 'What did you last pay for?')}</h3>
    <p class="ft-desc">${L('Διάλεξε ένα και γράψε το ποσό.', 'Pick one and enter the amount.')}</p>
    <div class="ft-grid">
      ${FIRST_TX_CHOICES.map(c => `
        <button type="button" class="ft-choice" onclick="startFirstTransaction('${c.id}')">
          <span class="ft-ic" style="color:${c.color};background:${c.color}22"><i class="fa-solid ${c.icon}"></i></span>
          <span>${L(c.el, c.en)}</span>
        </button>`).join('')}
    </div>
    <button type="button" class="ft-later" onclick="closeQuickStartModal(true)">${L('Όχι τώρα', 'Not now')}</button>
  `;
  // The next-steps card (js/growthPromptsService.js) is only for people who start here.
  localStorage.setItem('ba_start_steps', '1');
  openModal('quick-start-modal');
}

function startFirstTransaction(id) {
  const choice = FIRST_TX_CHOICES.find(c => c.id === id);
  localStorage.setItem('ba_ftux_status', 'first_transaction');
  closeModal('quick-start-modal', { userInitiated: true });
  openAddTransactionModal();
  if (!choice || !choice.cat) return;
  const note = document.getElementById('trans-note');
  if (note) note.value = L(choice.el, choice.en);
  const category = firstTxCategory(choice, state.categories);
  if (category && typeof selectCategory === 'function') selectCategory(category);
}

function setQsIncomeChip(amount) {
  _qsDraft.monthly_income = Number(amount) || 0;
  const input = document.getElementById('qs-income-input');
  if (input) input.value = _qsDraft.monthly_income;
  renderQuickStartStep(1);
}

function onQsIncomeInputChange(val) {
  _qsDraft.monthly_income = Math.max(0, parseFloat(val) || 0);
}

function nextQsStepFromIncome() {
  const input = document.getElementById('qs-income-input');
  if (input) {
    _qsDraft.monthly_income = Math.max(0, parseFloat(input.value) || 0);
  }
  const toggle = document.getElementById('qs-household-toggle');
  if (toggle) {
    _qsDraft.is_household = !!toggle.checked;
  }
  if (_qsDraft.monthly_income <= 0) {
    if (typeof showSyncToast === 'function') {
      showSyncToast(state.lang === 'el' ? 'Παρακαλώ συμπληρώστε ένα ποσό εισοδήματος' : 'Please enter an income amount', 3000);
    }
    return;
  }
  openQuickStartModal(2);
}

function updateQsFixedTotal() {
  const rentInput = document.getElementById('qs-rent');
  const utilInput = document.getElementById('qs-utilities');
  const transInput = document.getElementById('qs-transport');
  const subsInput = document.getElementById('qs-subs');
  const savInput = document.getElementById('qs-savings');

  const rent = rentInput ? (parseFloat(rentInput.value) || 0) : _qsDraft.rent;
  const util = utilInput ? (parseFloat(utilInput.value) || 0) : _qsDraft.utilities;
  const trans = transInput ? (parseFloat(transInput.value) || 0) : _qsDraft.transport;
  const subs = subsInput ? (parseFloat(subsInput.value) || 0) : _qsDraft.subscriptions;
  const sav = savInput ? (parseFloat(savInput.value) || 0) : _qsDraft.target_savings;

  const total = rent + util + trans + subs + sav;
  const totalEl = document.getElementById('qs-fixed-total-val');
  if (totalEl) {
    totalEl.textContent = formatDisplayAmount(total) + ' €';
  }
}

function nextQsStepFromFixed() {
  const rentInput = document.getElementById('qs-rent');
  const utilInput = document.getElementById('qs-utilities');
  const transInput = document.getElementById('qs-transport');
  const subsInput = document.getElementById('qs-subs');
  const savInput = document.getElementById('qs-savings');

  if (rentInput) _qsDraft.rent = Math.max(0, parseFloat(rentInput.value) || 0);
  if (utilInput) _qsDraft.utilities = Math.max(0, parseFloat(utilInput.value) || 0);
  if (transInput) _qsDraft.transport = Math.max(0, parseFloat(transInput.value) || 0);
  if (subsInput) _qsDraft.subscriptions = Math.max(0, parseFloat(subsInput.value) || 0);
  if (savInput) _qsDraft.target_savings = Math.max(0, parseFloat(savInput.value) || 0);

  openQuickStartModal(3);
}

function renderQuickStartStep(step) {
  const body = document.getElementById('quick-start-body');
  if (!body) return;

  if (step === 0) {
    // Screen 0: Welcome Gate
    body.innerHTML = `
      <div style="display: flex; flex-direction: column; align-items: center; text-align: center; gap: 16px; padding: 6px 4px;">
        <div style="width: 58px; height: 58px; border-radius: 18px; background: rgba(99, 102, 241, 0.15); border: 1px solid rgba(99, 102, 241, 0.3); display: flex; align-items: center; justify-content: center; font-size: 24px; color: var(--accent); margin-top: 4px;">
          <i class="fa-solid fa-calculator"></i>
        </div>
        <div style="display: flex; flex-direction: column; gap: 8px;">
          <h3 style="font-family: 'Outfit', sans-serif; font-size: 20px; font-weight: 800; color: #fff; margin: 0; line-height: 1.3;">${L('Ξέρεις πόσα σου μένουν για ξόδεμα;', 'Do you know how much you have left to spend?')}</h3>
          <p style="font-size: 13.5px; color: var(--text-secondary); margin: 0; line-height: 1.5;">${L('Βάλε τα έσοδα και τα πάγια έξοδά σου. Σε ένα λεπτό θα έχεις ένα καθαρό ημερήσιο όριο για να μην ξεμένεις ποτέ.', 'Enter your income and fixed bills. In one minute you\'ll have a clear daily limit so you never run short.')}</p>
        </div>
        <div style="display: flex; flex-direction: column; gap: 10px; width: 100%; margin-top: 10px;">
          <button type="button" onclick="openQuickStartModal(1)" style="width: 100%; padding: 14px 20px; border-radius: 14px; background: linear-gradient(135deg, var(--accent, #6366f1) 0%, #4f46e5 100%); border: none; color: #fff; font-size: 15px; font-weight: 700; cursor: pointer; box-shadow: 0 4px 16px rgba(99, 102, 241, 0.35);">
            ${L('Υπολογισμός σε 1′', 'Work it out in 1′')}
          </button>
          <button type="button" onclick="closeQuickStartModal(); onboardingAddDemoData();" style="width: 100%; padding: 13px 20px; border-radius: 14px; background: rgba(255, 255, 255, 0.07); border: 1px solid rgba(255, 255, 255, 0.12); color: var(--text-primary); font-size: 14px; font-weight: 600; cursor: pointer;">
            ${L('Δες πώς λειτουργεί (Demo)', 'See how it works (Demo)')}
          </button>
          <button type="button" onclick="closeQuickStartModal(true)" style="background: transparent; border: none; color: var(--text-muted); font-size: 13px; cursor: pointer; padding: 6px; text-decoration: underline;">
            ${L('Όχι τώρα', 'Not now')}
          </button>
        </div>
      </div>
    `;
    return;
  }

  if (step === 1) {
    // Step 1: Inflow
    const chips = [900, 1200, 1800, 2500];
    body.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 18px; padding: 4px 2px;">
        <div style="display: flex; align-items: center; justify-content: space-between;">
          <span style="font-size: 12px; font-weight: 700; color: var(--accent); text-transform: uppercase; letter-spacing: 0.5px;">${L('1 από 3', '1 of 3')}</span>
          <span onclick="closeQuickStartModal(true)" style="cursor: pointer; font-size: 20px; color: var(--text-muted); line-height: 1;">&times;</span>
        </div>

        <div style="display: flex; flex-direction: column; gap: 4px;">
          <h3 style="font-family: 'Outfit', sans-serif; font-size: 20px; font-weight: 800; color: #fff; margin: 0;">${L('Πόσα χρήματα μπαίνουν κάθε μήνα;', 'How much money comes in each month?')}</h3>
          <p style="font-size: 13px; color: var(--text-secondary); margin: 0;">${L('Ο καθαρός μισθός σου ή το κοινό εισόδημα του σπιτιού.', 'Your take-home pay or the household’s combined income.')}</p>
        </div>

        <div style="display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.3); border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 18px; padding: 16px 20px; gap: 8px;">
          <input id="qs-income-input" type="number" step="10" min="0" value="${_qsDraft.monthly_income || ''}" placeholder="0" style="font-family: 'Outfit', sans-serif; font-size: 32px; font-weight: 800; color: #fff; background: transparent; border: none; outline: none; width: 160px; text-align: right;" oninput="onQsIncomeInputChange(this.value)">
          <span style="font-family: 'Outfit', sans-serif; font-size: 26px; font-weight: 700; color: var(--accent);">€</span>
        </div>

        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px;">
          ${chips.map(amt => `
            <button type="button" onclick="setQsIncomeChip(${amt})" style="padding: 9px 4px; border-radius: 10px; background: ${_qsDraft.monthly_income === amt ? 'var(--accent, #6366f1)' : 'rgba(255, 255, 255, 0.06)'}; border: 1px solid ${_qsDraft.monthly_income === amt ? 'var(--accent, #6366f1)' : 'rgba(255, 255, 255, 0.1)'}; color: ${_qsDraft.monthly_income === amt ? '#fff' : 'var(--text-primary)'}; font-size: 13px; font-weight: 700; cursor: pointer;">
              ${amt} €
            </button>
          `).join('')}
        </div>

        <label style="display: flex; align-items: center; gap: 12px; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 14px; padding: 12px 14px; cursor: pointer;">
          <input type="checkbox" id="qs-household-toggle" ${_qsDraft.is_household ? 'checked' : ''} onchange="_qsDraft.is_household = this.checked" style="width: 18px; height: 18px; accent-color: var(--accent); cursor: pointer;">
          <span style="font-size: 13.5px; font-weight: 600; color: var(--text-primary);">${L('Κοινό ταμείο με σύντροφο', 'Shared budget with a partner')}</span>
        </label>

        <button type="button" onclick="nextQsStepFromIncome()" style="width: 100%; padding: 14px 20px; border-radius: 14px; background: linear-gradient(135deg, var(--accent, #6366f1) 0%, #4f46e5 100%); border: none; color: #fff; font-size: 15px; font-weight: 700; cursor: pointer; box-shadow: 0 4px 14px rgba(99, 102, 241, 0.35);">
          ${L('Συνέχεια', 'Continue')}
        </button>
      </div>
    `;
    return;
  }

  if (step === 2) {
    // Step 2: Fixed expenses & savings
    const fixedTotal = _qsDraft.rent + _qsDraft.utilities + _qsDraft.transport + _qsDraft.subscriptions + _qsDraft.target_savings;
    body.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 15px; padding: 4px 2px;">
        <div style="display: flex; align-items: center; justify-content: space-between;">
          <span style="font-size: 12px; font-weight: 700; color: var(--accent); text-transform: uppercase; letter-spacing: 0.5px;">${L('2 από 3', '2 of 3')}</span>
          <span onclick="closeQuickStartModal(true)" style="cursor: pointer; font-size: 20px; color: var(--text-muted); line-height: 1;">&times;</span>
        </div>

        <div style="display: flex; flex-direction: column; gap: 4px;">
          <h3 style="font-family: 'Outfit', sans-serif; font-size: 20px; font-weight: 800; color: #fff; margin: 0;">${L('Ποια είναι τα σταθερά σου έξοδα;', 'What are your fixed expenses?')}</h3>
          <p style="font-size: 13px; color: var(--text-secondary); margin: 0;">${L('Όσα πληρώνεις στάνταρ κάθε μήνα.', 'What you pay every month without fail.')}</p>
        </div>

        <div style="display: flex; flex-direction: column; gap: 9px;">
          <div style="display: flex; align-items: center; justify-content: space-between; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 10px 14px;">
            <div style="display: flex; align-items: center; gap: 10px; font-size: 13.5px; color: var(--text-primary); font-weight: 600;">
              <span>🏠</span> <span>${L('Ενοίκιο ή δόση', 'Rent or mortgage')}</span>
            </div>
            <div style="display: flex; align-items: center; gap: 4px;">
              <input id="qs-rent" type="number" step="10" min="0" value="${_qsDraft.rent || ''}" placeholder="0" oninput="updateQsFixedTotal()" style="width: 80px; text-align: right; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.12); color: #fff; border-radius: 8px; padding: 6px 8px; font-size: 14px; font-weight: 700; outline: none;">
              <span style="color: var(--text-muted); font-size: 13px;">€</span>
            </div>
          </div>

          <div style="display: flex; align-items: center; justify-content: space-between; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 10px 14px;">
            <div style="display: flex; align-items: center; gap: 10px; font-size: 13.5px; color: var(--text-primary); font-weight: 600;">
              <span>⚡</span> <span>${L('Ρεύμα &amp; λογαριασμοί', 'Electricity &amp; bills')}</span>
            </div>
            <div style="display: flex; align-items: center; gap: 4px;">
              <input id="qs-utilities" type="number" step="5" min="0" value="${_qsDraft.utilities || ''}" placeholder="0" oninput="updateQsFixedTotal()" style="width: 80px; text-align: right; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.12); color: #fff; border-radius: 8px; padding: 6px 8px; font-size: 14px; font-weight: 700; outline: none;">
              <span style="color: var(--text-muted); font-size: 13px;">€</span>
            </div>
          </div>

          <div style="display: flex; align-items: center; justify-content: space-between; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 10px 14px;">
            <div style="display: flex; align-items: center; gap: 10px; font-size: 13.5px; color: var(--text-primary); font-weight: 600;">
              <span>🚗</span> <span>${L('Μετακίνηση', 'Transport')}</span>
            </div>
            <div style="display: flex; align-items: center; gap: 4px;">
              <input id="qs-transport" type="number" step="5" min="0" value="${_qsDraft.transport || ''}" placeholder="0" oninput="updateQsFixedTotal()" style="width: 80px; text-align: right; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.12); color: #fff; border-radius: 8px; padding: 6px 8px; font-size: 14px; font-weight: 700; outline: none;">
              <span style="color: var(--text-muted); font-size: 13px;">€</span>
            </div>
          </div>

          <div style="display: flex; align-items: center; justify-content: space-between; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 10px 14px;">
            <div style="display: flex; align-items: center; gap: 10px; font-size: 13.5px; color: var(--text-primary); font-weight: 600;">
              <span>📱</span> <span>${L('Συνδρομές (Netflix κ.ά.)', 'Subscriptions (Netflix etc.)')}</span>
            </div>
            <div style="display: flex; align-items: center; gap: 4px;">
              <input id="qs-subs" type="number" step="5" min="0" value="${_qsDraft.subscriptions || ''}" placeholder="0" oninput="updateQsFixedTotal()" style="width: 80px; text-align: right; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.12); color: #fff; border-radius: 8px; padding: 6px 8px; font-size: 14px; font-weight: 700; outline: none;">
              <span style="color: var(--text-muted); font-size: 13px;">€</span>
            </div>
          </div>

          <div style="display: flex; align-items: center; justify-content: space-between; background: rgba(52, 211, 153, 0.06); border: 1px solid rgba(52, 211, 153, 0.2); border-radius: 12px; padding: 10px 14px;">
            <div style="display: flex; align-items: center; gap: 10px; font-size: 13.5px; color: #a7f3d0; font-weight: 600;">
              <span>🎯</span> <span>${L('Στόχος αποταμίευσης', 'Savings goal')}</span>
            </div>
            <div style="display: flex; align-items: center; gap: 4px;">
              <input id="qs-savings" type="number" step="10" min="0" value="${_qsDraft.target_savings || ''}" placeholder="0" oninput="updateQsFixedTotal()" style="width: 80px; text-align: right; background: rgba(0,0,0,0.3); border: 1px solid rgba(52, 211, 153, 0.3); color: #34d399; border-radius: 8px; padding: 6px 8px; font-size: 14px; font-weight: 700; outline: none;">
              <span style="color: #34d399; font-size: 13px;">€</span>
            </div>
          </div>
        </div>

        <div style="padding: 10px 14px; border-radius: 12px; background: rgba(0,0,0,0.25); border: 1px solid rgba(255,255,255,0.06); display: flex; align-items: center; justify-content: space-between; font-size: 13px;">
          <span style="color: var(--text-secondary);">${L('Σύνολο δεσμευμένων:', 'Total committed:')}</span>
          <span id="qs-fixed-total-val" style="font-family: 'Outfit', sans-serif; font-weight: 800; color: #fff; font-size: 15px;">${formatDisplayAmount(fixedTotal)} €</span>
        </div>

        <div style="display: flex; gap: 10px; margin-top: 2px;">
          <button type="button" onclick="openQuickStartModal(1)" style="flex: 1; padding: 13px; border-radius: 12px; background: rgba(255, 255, 255, 0.07); border: 1px solid rgba(255, 255, 255, 0.12); color: var(--text-primary); font-size: 14px; font-weight: 600; cursor: pointer;">
            ${L('Πίσω', 'Back')}
          </button>
          <button type="button" onclick="nextQsStepFromFixed()" style="flex: 2; padding: 13px; border-radius: 12px; background: linear-gradient(135deg, var(--accent, #6366f1) 0%, #4f46e5 100%); border: none; color: #fff; font-size: 14px; font-weight: 700; cursor: pointer; box-shadow: 0 4px 14px rgba(99, 102, 241, 0.35);">
            ${L('Συνέχεια', 'Continue')}
          </button>
        </div>
      </div>
    `;
    return;
  }

  if (step === 3) {
    // Step 3: Result
    const now = new Date();
    const totalDays = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const daysRemaining = Math.max(1, totalDays - now.getDate() + 1);
    const income = _qsDraft.monthly_income;
    const fixedSum = _qsDraft.rent + _qsDraft.utilities + _qsDraft.transport + _qsDraft.subscriptions;
    const savings = _qsDraft.target_savings;
    const committed = fixedSum + savings;
    const pool = Math.max(0, income - committed);
    const dailySafe = Math.round((pool / daysRemaining) * 100) / 100;
    const weeklySafe = Math.round((dailySafe * Math.min(7, daysRemaining)) * 100) / 100;

    body.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 16px; text-align: center; padding: 4px 2px;">
        <div style="display: flex; align-items: center; justify-content: space-between;">
          <span style="font-size: 12px; font-weight: 700; color: #34d399; text-transform: uppercase; letter-spacing: 0.5px;">${L('3 από 3', '3 of 3')}</span>
          <span onclick="closeQuickStartModal(true)" style="cursor: pointer; font-size: 20px; color: var(--text-muted); line-height: 1;">&times;</span>
        </div>

        <div style="display: flex; flex-direction: column; gap: 4px;">
          <h3 style="font-family: 'Outfit', sans-serif; font-size: 20px; font-weight: 800; color: #fff; margin: 0;">${L('Αυτό είναι το ημερήσιο όριό σου', 'This is your daily limit')}</h3>
          <p style="font-size: 13px; color: var(--text-secondary); margin: 0; line-height: 1.4;">${L('Αν μένεις σε αυτό το ποσό, καλύπτεις όλα τα πάγια του μήνα και σου μένουν και στην άκρη.', 'Stay within this amount and all of this month’s bills are covered, with savings left over.')}</p>
        </div>

        <div style="padding: 18px 16px; border-radius: 20px; background: linear-gradient(145deg, rgba(16, 185, 129, 0.15) 0%, rgba(15, 23, 42, 0.7) 100%); border: 1px solid rgba(16, 185, 129, 0.3); display: flex; flex-direction: column; align-items: center; gap: 6px;">
          <div style="font-family: 'Outfit', sans-serif; font-size: 36px; font-weight: 900; color: #ffffff; letter-spacing: -0.5px;">
            ${formatDisplayAmount(dailySafe)} € <span style="font-size: 16px; font-weight: 600; color: #a7f3d0;">${L('/ μέρα', '/ day')}</span>
          </div>
          <div style="font-size: 13px; font-weight: 600; color: #34d399;">
            ${L(`ή ${formatDisplayAmount(weeklySafe)} € αυτή την εβδομάδα`, `or ${formatDisplayAmount(weeklySafe)} € this week`)}
          </div>
        </div>

        <div style="background: rgba(0, 0, 0, 0.25); border: 1px solid rgba(255, 255, 255, 0.06); border-radius: 14px; padding: 12px 16px; display: flex; flex-direction: column; gap: 8px; font-size: 13px; text-align: left;">
          <div style="display: flex; justify-content: space-between;">
            <span style="color: var(--text-secondary);">${L('Μηνιαίο εισόδημα:', 'Monthly income:')}</span>
            <span style="font-weight: 700; color: #34d399;">+${formatDisplayAmount(income)} €</span>
          </div>
          <div style="display: flex; justify-content: space-between;">
            <span style="color: var(--text-secondary);">${L('Σταθερά πάγια:', 'Fixed bills:')}</span>
            <span style="font-weight: 700; color: #f87171;">-${formatDisplayAmount(fixedSum)} €</span>
          </div>
          <div style="display: flex; justify-content: space-between;">
            <span style="color: var(--text-secondary);">${L('Στόχος αποταμίευσης:', 'Savings goal:')}</span>
            <span style="font-weight: 700; color: #fbbf24;">-${formatDisplayAmount(savings)} €</span>
          </div>
          <div style="height: 1px; background: rgba(255,255,255,0.08); margin: 2px 0;"></div>
          <div style="display: flex; justify-content: space-between;">
            <span style="color: #fff; font-weight: 600;">${L('Ελεύθερο για τον μήνα:', 'Free to spend this month:')}</span>
            <span style="font-weight: 800; color: #fff;">${formatDisplayAmount(pool)} €</span>
          </div>
        </div>

        <button type="button" onclick="applyQuickStartProfile()" style="width: 100%; padding: 15px 20px; border-radius: 14px; background: linear-gradient(135deg, #10b981 0%, #059669 100%); border: none; color: #fff; font-size: 15px; font-weight: 800; cursor: pointer; box-shadow: 0 4px 16px rgba(16, 185, 129, 0.35);">
          ${L('Πάμε στην εφαρμογή', 'Go to the app')}
        </button>
      </div>
    `;
    return;
  }
}

function applyQuickStartProfile() {
  const profile = {
    monthly_income: _qsDraft.monthly_income,
    is_household: _qsDraft.is_household,
    fixed_bills: {
      rent: _qsDraft.rent,
      utilities: _qsDraft.utilities,
      transport: _qsDraft.transport,
      subscriptions: _qsDraft.subscriptions
    },
    target_savings: _qsDraft.target_savings,
    updated_at: new Date().toISOString()
  };

  localStorage.setItem('ba_quick_start_profile', JSON.stringify(profile));
  localStorage.setItem('ba_ftux_status', 'completed_wizard');

  // Register Recurring Templates for fixed bills
  if (!state.recurringTemplates) state.recurringTemplates = [];
  state.recurringTemplates = state.recurringTemplates.filter(t => !(t && t.is_quick_start));

  const uid = state.currentUser ? state.currentUser.id : 'guest';
  const nowStr = new Date().toISOString().slice(0, 10);

  if (_qsDraft.rent > 0) {
    state.recurringTemplates.push({
      id: 'qs_tpl_rent_' + Date.now(),
      name: L('Ενοίκιο', 'Rent'),
      title: L('Ενοίκιο', 'Rent'),
      category: '🏠 Σπίτι',
      subcategory: 'Ενοίκιο',
      amount: _qsDraft.rent,
      type: 'expense',
      preset: 'monthly',
      due_day: 1,
      day_of_month: 1,
      startDate: nowStr,
      endType: 'perpetual',
      user_id: uid,
      is_quick_start: true,
      created_at: new Date().toISOString()
    });
  }

  if (_qsDraft.utilities > 0) {
    state.recurringTemplates.push({
      id: 'qs_tpl_util_' + Date.now(),
      name: L('Ρεύμα & λογαριασμοί', 'Electricity & bills'),
      title: L('Ρεύμα & λογαριασμοί', 'Electricity & bills'),
      category: '🏠 Σπίτι',
      subcategory: 'Ρεύμα',
      amount: _qsDraft.utilities,
      type: 'expense',
      preset: 'monthly',
      due_day: 5,
      day_of_month: 5,
      startDate: nowStr,
      endType: 'perpetual',
      user_id: uid,
      is_quick_start: true,
      created_at: new Date().toISOString()
    });
  }

  if (_qsDraft.transport > 0) {
    state.recurringTemplates.push({
      id: 'qs_tpl_trans_' + Date.now(),
      name: L('Μετακίνηση', 'Transport'),
      title: L('Μετακίνηση', 'Transport'),
      category: '🚗 Μεταφορές',
      subcategory: 'Καύσιμα',
      amount: _qsDraft.transport,
      type: 'expense',
      preset: 'monthly',
      due_day: 1,
      day_of_month: 1,
      startDate: nowStr,
      endType: 'perpetual',
      user_id: uid,
      is_quick_start: true,
      created_at: new Date().toISOString()
    });
  }

  if (_qsDraft.subscriptions > 0) {
    state.recurringTemplates.push({
      id: 'qs_tpl_subs_' + Date.now(),
      name: L('Συνδρομές', 'Subscriptions'),
      title: L('Συνδρομές', 'Subscriptions'),
      category: '📱 Συνδρομές',
      subcategory: 'Streaming',
      amount: _qsDraft.subscriptions,
      type: 'expense',
      preset: 'monthly',
      due_day: 1,
      day_of_month: 1,
      startDate: nowStr,
      endType: 'perpetual',
      user_id: uid,
      is_quick_start: true,
      created_at: new Date().toISOString()
    });
  }

  localStorage.setItem('recurring_templates', JSON.stringify(state.recurringTemplates));

  // If Savings Goal set, ensure a savings budget exists
  if (!state.budgets) state.budgets = [];
  state.budgets = state.budgets.filter(b => !(b && b.is_quick_start));
  if (_qsDraft.target_savings > 0) {
    state.budgets.push({
      id: 'qs_budget_savings_' + Date.now(),
      user_id: uid,
      category: '🎯 Αποταμίευση',
      amount: _qsDraft.target_savings,
      is_quick_start: true,
      created_at: new Date().toISOString()
    });
    localStorage.setItem('cached_budgets', JSON.stringify(state.budgets));
  }

  closeModal('quick-start-modal');
  updateSafeToSpendUI();
  updateUI();

  if (typeof showSyncToast === 'function') {
    showSyncToast(state.lang === 'el' ? '✓ Το ημερήσιο όριο ρυθμίστηκε με επιτυχία' : '✓ Daily spending limit configured', 3500);
  }
}

// Window bindings
window.getQuickStartProfile = getQuickStartProfile;
window.openQuickStartModal = openQuickStartModal;
window.closeQuickStartModal = closeQuickStartModal;
window.setQsIncomeChip = setQsIncomeChip;
window.onQsIncomeInputChange = onQsIncomeInputChange;
window.nextQsStepFromIncome = nextQsStepFromIncome;
window.updateQsFixedTotal = updateQsFixedTotal;
window.nextQsStepFromFixed = nextQsStepFromFixed;
window.renderQuickStartStep = renderQuickStartStep;
window.applyQuickStartProfile = applyQuickStartProfile;

// ============================================================
// ONBOARDING & SAMPLE DATA GENERATOR (15 TX + 5 BUDGETS)
// ============================================================
function hasDemoData() {
  const hasDemoTx = Array.isArray(state.transactions) && state.transactions.some(t => t && (t.is_demo || (t.id && String(t.id).startsWith('demo_'))));
  const hasDemoBudget = Array.isArray(state.budgets) && state.budgets.some(b => b && (b.is_demo || (b.id && String(b.id).startsWith('demo_'))));
  return hasDemoTx || hasDemoBudget;
}

function updateHeaderDemoBadge() {
  const badge = document.getElementById('header-demo-badge');
  const hasDemo = hasDemoData();
  if (badge) {
    badge.style.display = hasDemo ? 'inline-flex' : 'none';
  }
  const clearRow = document.getElementById('sync-demo-clear-row');
  if (clearRow) {
    clearRow.style.display = hasDemo ? 'flex' : 'none';
  }
}

async function handleHeaderDemoClick() {
  const lang = state.lang || 'el';
  const confirmMsg = (TRANSLATIONS[lang] && TRANSLATIONS[lang]['demo_exit_confirm']) ||
    (lang === 'el'
      ? 'Βρίσκεστε σε λειτουργία Demo.\n\nΘέλετε να βγείτε από το Demo και να επιστρέψετε στα πραγματικά σας δεδομένα;'
      : 'You are currently in Demo Mode.\n\nDo you want to exit Demo Mode and return to your real account?');

  const btnText = (TRANSLATIONS[lang] && TRANSLATIONS[lang]['demo_exit_btn']) || (lang === 'el' ? 'Έξοδος από Demo' : 'Exit Demo');

  const confirmed = await showConfirm(
    confirmMsg,
    btnText,
    '⚡'
  );
  if (confirmed) {
    await onboardingClearDemoData(true);
  }
}

async function onboardingAddDemoData() {
  closeModal('onboarding-modal');

  // Demo dates: the last three months, never after today. Each sample row has a
  // day of the month; in the current month only days up to today are used.
  const _today = new Date();
  const D = (day) => day; // the template keeps the day; real dates are set below
  const isoFor = (y, m, day) => {
    const last = new Date(y, m + 1, 0).getDate();
    const d = String(Math.min(Math.max(1, day), last)).padStart(2, '0');
    return `${y}-${String(m + 1).padStart(2, '0')}-${d}T12:00:00Z`;
  };

  const uid = state.currentUser ? state.currentUser.id : 'guest';

  // Sample month (day of month in `date`).
  const demoTemplate = [
    { amount: 1850, type: 'income', category: '💼 Μισθοδοσία', subcategory: '', date: D(1), note: 'Μηνιαίος μισθός', description: 'Τακτική μισθοδοσία', account_from: 'Bank Account', account_to: '' },
    { amount: 320, type: 'income', category: '💻 Freelance', subcategory: '', date: D(12), note: 'Πρόσθετο project', description: 'Έξτρα εργασία & συμβουλευτική', account_from: 'Bank Account', account_to: '' },
    { amount: 450, type: 'expense', category: '🏠 Σπίτι', subcategory: 'Ενοίκιο', date: D(2), note: 'Μηνιαίο ενοίκιο', description: 'Ενοίκιο κατοικίας', account_from: 'Bank Account', account_to: '' },
    { amount: 115, type: 'expense', category: '🏠 Σπίτι', subcategory: 'Ρεύμα', date: D(4), note: 'Εκκαθαριστικός ΔΕΗ', description: 'Λογαριασμός ηλεκτρικού ρεύματος', account_from: 'Card', account_to: '' },
    { amount: 84.50, type: 'expense', category: '🍔 Τρόφιμα', subcategory: 'Σουπερμάρκετ', date: D(5), note: 'Εβδομαδιαία ψώνια', description: 'Σουπερμάρκετ προμήθειες', account_from: 'Card', account_to: '' },
    { amount: 42.30, type: 'expense', category: '🍔 Τρόφιμα', subcategory: 'Μανάβικο', date: D(10), note: 'Μανάβικο & κρεοπωλείο', description: 'Φρέσκα φρούτα και κρέας', account_from: 'Card', account_to: '' },
    { amount: 18.50, type: 'expense', category: '🍔 Τρόφιμα', subcategory: 'Delivery', date: D(14), note: 'Delivery πίτσες', description: 'Παραγγελία έτοιμου φαγητού', account_from: 'Card', account_to: '' },
    { amount: 60, type: 'expense', category: '🚗 Μεταφορές', subcategory: 'Καύσιμα', date: D(7), note: 'Βενζίνη', description: 'Γέμισμα ρεζερβουάρ', account_from: 'Card', account_to: '' },
    { amount: 14, type: 'expense', category: '📦 Διάφορα', subcategory: 'Καφέδες', date: D(8), note: 'Καφέδες εβδομάδας', description: 'Καθημερινοί καφέδες & σνακ', account_from: 'Cash', account_to: '' },
    { amount: 28, type: 'expense', category: '🎉 Διασκέδαση', subcategory: 'Σινεμά', date: D(11), note: 'Εισιτήρια σινεμά', description: 'Έξοδος σινεμά & ποπ κορν', account_from: 'Card', account_to: '' },
    { amount: 17.98, type: 'expense', category: '📱 Συνδρομές', subcategory: 'Streaming', date: D(9), note: 'Netflix & Spotify', description: 'Μηνιαίες ψηφιακές συνδρομές', account_from: 'Card', account_to: '' },
    { amount: 24.50, type: 'expense', category: '💊 Υγεία', subcategory: 'Φαρμακείο', date: D(13), note: 'Φάρμακα & βιταμίνες', description: 'Εποχιακά φάρμακα', account_from: 'Cash', account_to: '' },
    { amount: 55, type: 'expense', category: '👕 Αγορές', subcategory: 'Ρούχα', date: D(16), note: 'Αθλητικά ρούχα', description: 'Αγορά αθλητικού εξοπλισμού', account_from: 'Card', account_to: '' },
    { amount: 35, type: 'expense', category: '🏋️ Γυμναστήριο', subcategory: 'Συνδρομή', date: D(3), note: 'Μηνιαία συνδρομή', description: 'Συνδρομή γυμναστηρίου', account_from: 'Card', account_to: '' },
    { amount: 200, type: 'transfer', category: 'ΜΕΤΑΦΟΡΑ', subcategory: '', date: D(18), note: 'Μεταφορά στην Αποταμίευση', description: 'Μηνιαία αποταμίευση', account_from: 'Bank Account', account_to: 'Other Bank' }
  ];

  const DEMO_FIXED = ['Ενοίκιο', 'Ρεύμα', 'Streaming', 'Συνδρομή'];
  const demoTplId = (sub) => 'demo_tpl_' + ({ 'Ενοίκιο': 'rent', 'Ρεύμα': 'power', 'Streaming': 'streaming', 'Συνδρομή': 'gym' })[sub];

  // Small, fixed variations so earlier months don't look identical.
  const monthFactor = [1, 0.92, 1.07];
  const demoTxs = [];
  for (let back = 2; back >= 0; back--) {
    const ref = new Date(_today.getFullYear(), _today.getMonth() - back, 1);
    const y = ref.getFullYear(), m = ref.getMonth();
    demoTemplate.forEach((t, i) => {
      if (back === 0 && t.date > _today.getDate()) return; // nothing in the future
      if (back === 1 && t.type === 'income' && t.amount === 320) return; // no side project that month
      const fixed = t.type !== 'expense' || DEMO_FIXED.includes(t.subcategory);
      const amount = fixed ? t.amount : Math.round(t.amount * monthFactor[(i + back) % 3] * 100) / 100;
      const row = Object.assign({}, t, { amount, date: isoFor(y, m, t.date), _i: i });
      if (t.type === 'expense' && DEMO_FIXED.includes(t.subcategory)) row.recurring_template_id = demoTplId(t.subcategory);
      demoTxs.push(row);
    });
  }

  // Fixed costs (rent, electricity, streaming, gym) also become demo recurring
  // templates, so "Πάγια & Συνδρομές" and the daily limit work as with real data.
  // They end this month, so nothing is generated for later months, and
  // onboardingClearDemoData removes them together with every row linked to them.
  const firstRef = new Date(_today.getFullYear(), _today.getMonth() - 2, 1);
  const monthEnd = new Date(_today.getFullYear(), _today.getMonth() + 1, 0);
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const demoTemplates = demoTemplate
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t.type === 'expense' && DEMO_FIXED.includes(t.subcategory))
    .map(({ t, i }) => ({ t, i, start: isoFor(firstRef.getFullYear(), firstRef.getMonth(), t.date).slice(0, 10) }));

  // Notes/descriptions are shown as-is in the list, so give English users English
  // sample text (categories stay as the canonical stored names; they are translated
  // at display time).
  if (state.lang === 'en') {
    const enText = [
      ['Monthly salary', 'Regular payroll'],
      ['Side project', 'Extra work & consulting'],
      ['Monthly rent', 'Home rent'],
      ['Electricity bill', 'Electricity bill'],
      ['Weekly groceries', 'Supermarket shopping'],
      ['Greengrocer & butcher', 'Fresh fruit and meat'],
      ['Pizza delivery', 'Takeaway order'],
      ['Fuel', 'Filling up the tank'],
      ['Coffees this week', 'Daily coffees & snacks'],
      ['Cinema tickets', 'Cinema & popcorn'],
      ['Netflix & Spotify', 'Monthly digital subscriptions'],
      ['Medicine & vitamins', 'Seasonal medicine'],
      ['Sportswear', 'Sports gear'],
      ['Monthly membership', 'Gym membership'],
      ['Transfer to savings', 'Monthly savings']
    ];
    demoTxs.forEach((t) => {
      if (enText[t._i]) { t.note = enText[t._i][0]; t.description = enText[t._i][1]; }
    });
  }

  const tplText = (i) => {
    const t = demoTemplate[i];
    const en = state.lang === 'en' && demoTxs.find(r => r._i === i);
    return en ? { note: en.note, description: en.description } : { note: t.note, description: t.description };
  };

  // 5 Realistic Category Budgets
  const demoBudgets = [
    { category: '🍔 Τρόφιμα', amount: 350 },
    { category: '🏠 Σπίτι', amount: 600 },
    { category: '🚗 Μεταφορές', amount: 150 },
    { category: '🎉 Διασκέδαση', amount: 100 },
    { category: '💊 Υγεία', amount: 80 }
  ];

  try {
    // 1. Save demo transactions
    for (let i = 0; i < demoTxs.length; i++) {
      const item = demoTxs[i];
      const tx = {
        id: 'demo_' + Date.now() + '_' + i + '_' + Math.random().toString(36).substr(2, 6),
        amount: item.amount,
        type: item.type,
        category: item.category,
        subcategory: item.subcategory,
        date: item.date,
        note: item.note,
        description: item.description,
        account_from: item.account_from,
        account_to: item.account_to,
        user_id: uid,
        is_demo: true
      };
      if (item.recurring_template_id) tx.recurring_template_id = item.recurring_template_id;

      if (state.isSupabaseEnabled && state.supabaseClient && state.currentUser) {
        await saveTransaction(tx);
      } else {
        saveTransactionOffline(tx);
      }
    }

    // 2. Save demo budgets
    if (!state.budgets) state.budgets = [];
    state.budgets = state.budgets.filter(b => !(b && (b.is_demo || (b.id && String(b.id).startsWith('demo_')))));

    for (let i = 0; i < demoBudgets.length; i++) {
      const bItem = demoBudgets[i];
      const budgetRecord = {
        id: 'demo_budget_' + Date.now() + '_' + i,
        user_id: uid,
        family_id: null,
        category: bItem.category,
        subcategory: '',
        amount: bItem.amount,
        currency: getDisplayCurrency(),
        period: 'monthly',
        scope: 'personal',
        notify_threshold: 0.8,
        is_demo: true,
        is_deleted: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      state.budgets.push(budgetRecord);
    }
    localStorage.setItem('cached_budgets', JSON.stringify(state.budgets));

    // 3. Save demo fixed costs as recurring templates (local only, like Quick Start)
    if (!state.recurringTemplates) state.recurringTemplates = [];
    state.recurringTemplates = state.recurringTemplates.filter(tp => !(tp && String(tp.id || '').startsWith('demo_tpl_')));
    demoTemplates.forEach(({ t, i, start }) => {
      const txt = tplText(i);
      state.recurringTemplates.push({
        id: demoTplId(t.subcategory),
        name: txt.note,
        title: txt.note,
        note: txt.note,
        description: txt.description,
        category: t.category,
        subcategory: t.subcategory,
        amount: t.amount,
        type: 'expense',
        preset: 'monthly',
        due_day: t.date,
        day_of_month: t.date,
        startDate: start,
        endType: 'date',
        endDate: ymd(monthEnd),
        account_from: t.account_from,
        user_id: uid,
        is_demo: true,
        created_at: new Date().toISOString()
      });
    });
    localStorage.setItem('recurring_templates', JSON.stringify(state.recurringTemplates));

    // Reload data & refresh UI
    await loadData();
    updateUI();
    updateHeaderDemoBadge();

    const successMsg = state.lang === 'el'
      ? ('⚡ Είσοδος σε Demo Mode! (' + demoTxs.length + ' κινήσεις σε 3 μήνες & 5 budgets)')
      : ('⚡ Entered Demo Mode! (' + demoTxs.length + ' transactions over 3 months & 5 budgets)');
    if (typeof showToast === 'function') showToast(successMsg, 'success');
  } catch (err) {
    console.error('Failed to pre-populate demo data:', err);
  }
}

function onboardingCreateTransaction() {
  closeModal('onboarding-modal');
  openModal('transaction-modal');
}

function onboardingShowGuide() {
  closeModal('onboarding-modal');
  const lang = state.lang || 'el';
  const welcomeText = lang === 'el'
    ? '👋 Γεια σας! Είμαι ο ψηφιακός σας βοηθός για τα οικογενειακά οικονομικά. Ας δούμε γρήγορα πώς λειτουργεί η εφαρμογή:\n\n' +
    '1️⃣ **Γράψτε ένα έξοδο:** Πατήστε το κουμπί **"+"** κάτω-κάτω. Μπορείτε να πληκτρολογήσετε, να μιλήσετε ή ακόμα και να βγάλετε φωτογραφία μια απόδειξη.\n' +
    '2️⃣ **Κοινό πορτοφόλι:** Από το μενού **"Περισσότερα -> Διαχείριση Οικογένειας"** μπορείτε να συνδεθείτε με τον/την σύντροφό σας για να βλέπετε μαζί τα έξοδα της οικογένειας.\n' +
    '3️⃣ **Έξυπνες ερωτήσεις:** Εδώ στο chat μπορείτε να με ρωτήσετε ό,τι θέλετε με απλά λόγια, π.χ. "πόσα δώσαμε για σουπερμάρκετ;" ή "κάνε μου μια πρόβλεψη για τον επόμενο μήνα".\n\n' +
    'Πώς μπορώ να σας βοηθήσω σήμερα;'
    : '👋 Hello! I am your AI Coach. Let\'s do a quick tour:\n\n' +
    '1️⃣ **Tracking:** Tap the **"+"** button at the bottom to quickly log transactions via keypad, voice or receipts.\n' +
    '2️⃣ **Shared Budget:** From **"More -> Family Management"** you can link with your partner for real-time synchronization.\n' +
    '3️⃣ **AI Analysis:** You can ask me anything right here, e.g. "How much did I spend this month?" or "Give me an expense forecast".\n\n' +
    'How can I help you today?';

  openAdvisorChat();
  const chatList = document.getElementById('advisor-chat-messages');
  if (chatList) chatList.innerHTML = '';
  appendChatMessage('advisor', welcomeText);
}

async function onboardingClearDemoData(isSilent = false) {
  if (!isSilent) {
    const lang = state.lang || 'el';
    const confirmed = await showConfirm(
      (TRANSLATIONS[lang] && TRANSLATIONS[lang]['demo_exit_confirm']) ||
      (lang === 'el' ? 'Θέλετε να βγείτε από το Demo και να σβήσετε όλα τα δοκιμαστικά δεδομένα;' : 'Do you want to exit Demo Mode and delete all sample data?'),
      (TRANSLATIONS[lang] && TRANSLATIONS[lang]['demo_exit_btn']) || (lang === 'el' ? 'Έξοδος από Demo' : 'Exit Demo'),
      '🗑️'
    );
    if (!confirmed) return;
  }

  // Demo rows, plus any row the recurring engine created from a demo fixed cost.
  const isDemoTx = (t) => !!(t && (t.is_demo || (t.id && String(t.id).startsWith('demo_')) || String(t.recurring_template_id || '').startsWith('demo_tpl_')));
  const demoTxs = (state.transactions || []).filter(isDemoTx);

  try {
    if (state.isSupabaseEnabled && state.supabaseClient && state.currentUser) {
      const ids = demoTxs.map(t => t.id).filter(Boolean);
      if (ids.length > 0) {
        await state.supabaseClient.from('transactions').delete().in('id', ids);
      }
    }

    // Delete from local memory/cache
    state.transactions = (state.transactions || []).filter(t => !isDemoTx(t));
    localStorage.setItem('offline_transactions', JSON.stringify(state.transactions));

    const demoTplIds = (state.recurringTemplates || []).filter(tp => tp && String(tp.id || '').startsWith('demo_tpl_')).map(tp => tp.id);
    if (demoTplIds.length > 0) {
      state.recurringTemplates = state.recurringTemplates.filter(tp => !demoTplIds.includes(tp.id));
      localStorage.setItem('recurring_templates', JSON.stringify(state.recurringTemplates));
      if (state.isSupabaseEnabled && state.supabaseClient && state.currentUser) {
        try { await state.supabaseClient.from('recurring_templates').delete().in('id', demoTplIds); } catch (e) { /* never synced */ }
      }
    }

    state.budgets = (state.budgets || []).filter(b => !(b && (b.is_demo || (b.id && String(b.id).startsWith('demo_')))));
    localStorage.setItem('cached_budgets', JSON.stringify(state.budgets));

    // Reload & Update UI
    await loadData();
    updateUI();
    updateHeaderDemoBadge();

    const msg = state.lang === 'el'
      ? '👋 Επιστρέψατε στα πραγματικά σας δεδομένα!'
      : '👋 Returned to your real account data!';
    if (typeof showToast === 'function') showToast(msg, 'info');
    else window.showAlert(msg);
  } catch (err) {
    console.error('Failed to delete demo data:', err);
  }
}

function onSubscreenShow_sync() {
  updateHeaderDemoBadge();
}
window.onSubscreenShow_sync = onSubscreenShow_sync;

// Bind to window for HTML access
window.hasDemoData = hasDemoData;
window.updateHeaderDemoBadge = updateHeaderDemoBadge;
window.handleHeaderDemoClick = handleHeaderDemoClick;
window.onboardingAddDemoData = onboardingAddDemoData;
window.onboardingCreateTransaction = onboardingCreateTransaction;
window.onboardingShowGuide = onboardingShowGuide;
window.onboardingClearDemoData = onboardingClearDemoData;

  // Attach all public functions to window / global
  windowObj._qsDraft = _qsDraft;
  windowObj.getQuickStartProfile = getQuickStartProfile;
  windowObj.openQuickStartModal = openQuickStartModal;
  windowObj.openFirstTransactionSheet = openFirstTransactionSheet;
  windowObj.startFirstTransaction = startFirstTransaction;
  windowObj.closeQuickStartModal = closeQuickStartModal;
  windowObj.setQsIncomeChip = setQsIncomeChip;
  windowObj.onQsIncomeInputChange = onQsIncomeInputChange;
  windowObj.nextQsStepFromIncome = nextQsStepFromIncome;
  windowObj.updateQsFixedTotal = updateQsFixedTotal;
  windowObj.nextQsStepFromFixed = nextQsStepFromFixed;
  windowObj.renderQuickStartStep = renderQuickStartStep;
  windowObj.applyQuickStartProfile = applyQuickStartProfile;
  windowObj.hasDemoData = hasDemoData;
  windowObj.updateHeaderDemoBadge = updateHeaderDemoBadge;
  windowObj.handleHeaderDemoClick = handleHeaderDemoClick;
  windowObj.onboardingAddDemoData = onboardingAddDemoData;
  windowObj.onboardingCreateTransaction = onboardingCreateTransaction;
  windowObj.onboardingShowGuide = onboardingShowGuide;
  windowObj.onboardingClearDemoData = onboardingClearDemoData;
  windowObj.onSubscreenShow_sync = onSubscreenShow_sync;

  return {
    _qsDraft: _qsDraft,
    getQuickStartProfile: getQuickStartProfile,
    openQuickStartModal: openQuickStartModal,
    openFirstTransactionSheet: openFirstTransactionSheet,
    startFirstTransaction: startFirstTransaction,
    firstTxCategory: firstTxCategory,
    FIRST_TX_CHOICES: FIRST_TX_CHOICES,
    closeQuickStartModal: closeQuickStartModal,
    setQsIncomeChip: setQsIncomeChip,
    onQsIncomeInputChange: onQsIncomeInputChange,
    nextQsStepFromIncome: nextQsStepFromIncome,
    updateQsFixedTotal: updateQsFixedTotal,
    nextQsStepFromFixed: nextQsStepFromFixed,
    renderQuickStartStep: renderQuickStartStep,
    applyQuickStartProfile: applyQuickStartProfile,
    hasDemoData: hasDemoData,
    updateHeaderDemoBadge: updateHeaderDemoBadge,
    handleHeaderDemoClick: handleHeaderDemoClick,
    onboardingAddDemoData: onboardingAddDemoData,
    onboardingCreateTransaction: onboardingCreateTransaction,
    onboardingShowGuide: onboardingShowGuide,
    onboardingClearDemoData: onboardingClearDemoData,
    onSubscreenShow_sync: onSubscreenShow_sync
  };
});
