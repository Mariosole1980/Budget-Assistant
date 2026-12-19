// ============================================================
// ACCOUNT MANAGER & CUSTOM ACCOUNTS LOGIC
// Autonomous UMD Module (Phase 16C Architectural Extraction)
// ============================================================

(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    var rootObj = (typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : {})));
    var exports = factory();
    Object.assign(rootObj, exports);
    rootObj.AccountManagerService = exports;
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var rootObj = (typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : {})));
  var window = rootObj;
  var windowObj = rootObj;

// ============================================================
// ACCOUNT MANAGER & CUSTOM ACCOUNTS LOGIC
// ============================================================

function openSettingsAccountManager() {
  renderAccountManagerList();
  openModal('account-manager-modal');
}

// Amount in the wallet's own currency, e.g. «2.450,00 €».
function walletMoney(value, acc) {
  const code = acc.currency || (typeof getDisplayCurrency === 'function' ? getDisplayCurrency() : 'EUR');
  const symbol = (typeof CurrencyService !== 'undefined' && typeof CurrencyService.getSymbol === 'function') ? CurrencyService.getSymbol(code) : code;
  return `${typeof formatCurrency === 'function' ? formatCurrency(value) : value.toFixed(2)} ${symbol}`;
}

// Month's spending first; below it the declared balance, or the way to declare one.
function walletRowLines(acc) {
  const el = (state.lang || 'el') === 'el';
  const now = new Date();
  const month = (el
    ? ['Ιαν', 'Φεβ', 'Μαρ', 'Απρ', 'Μάι', 'Ιουν', 'Ιουλ', 'Αυγ', 'Σεπ', 'Οκτ', 'Νοε', 'Δεκ']
    : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'])[now.getMonth()];
  const spent = typeof walletMonthSpending === 'function' ? walletMonthSpending(acc) : 0;
  const estimate = typeof walletBalanceEstimate === 'function' ? walletBalanceEstimate(acc) : null;
  let second;
  if (estimate == null) {
    second = `<button type="button" class="wallet-set-balance">${el ? 'Όρισε υπόλοιπο' : 'Set balance'} ›</button>`;
  } else {
    const d = new Date(acc.balance_set_at);
    const about = Math.abs(estimate) >= 1000 ? walletMoney(Math.round(estimate), acc).replace(/[.,]00(?=\D*$)/, '') : walletMoney(estimate, acc);
    const date = `${d.getDate()}/${d.getMonth() + 1}${d.getFullYear() !== now.getFullYear() ? '/' + d.getFullYear() : ''}`;
    second = `<div class="wallet-balance">${el ? 'Περίπου' : 'About'} ${escapeHtml(about)} · <span>${date}</span></div>`;
  }
  return `<div class="wallet-spent">${el ? 'Έξοδα' : 'Spent'} ${month}: ${escapeHtml(walletMoney(spent, acc))}</div>${second}`;
}

function renderAccountManagerList() {
  if (!state.accounts || state.accounts.length === 0) {
    state.accounts = (typeof DEFAULT_ACCOUNTS !== 'undefined' ? DEFAULT_ACCOUNTS : [
      { name: 'Cash', type: 'cash', balance: 0 },
      { name: 'Bank Account', type: 'bank', balance: 0 },
      { name: 'Other Bank', type: 'bank', balance: 0 },
      { name: 'Card', type: 'card', balance: 0 }
    ]).slice();
  }

  const container = document.getElementById('account-manager-list');
  if (!container) return;

  container.innerHTML = '';
  const lang = state.lang || 'el';
  const accounts = state.accounts.filter(a => a.is_active !== false);

  const countLabel = document.getElementById('acc-mgr-count-label');
  if (countLabel) {
    countLabel.textContent = lang === 'el'
      ? `Σύνολο: ${accounts.length} πορτοφόλια`
      : `Total: ${accounts.length} wallets`;
  }

  if (accounts.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 24px; color: var(--text-muted); font-size: 14px; font-style: italic;">
        ${lang === 'el' ? 'Δεν βρέθηκαν πορτοφόλια.' : 'No wallets found.'}
      </div>
    `;
    return;
  }

  accounts.forEach(acc => {
    const visual = getAccountVisualInfo(acc);
    const displayName = getAccountDisplayName(acc);
    const safeName = escapeHtml(displayName);

    const card = document.createElement('div');
    card.className = 'category-mgr-item';
    card.setAttribute('data-account-name', acc.name);
    card.style.cssText = 'background: rgba(255, 255, 255, 0.03); border: 1px solid var(--border); border-radius: 14px; overflow: hidden; display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; transition: background 0.2s;';

    card.innerHTML = `
      <div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1;">
        <i class="fa-solid fa-grip-lines drag-handle-acc" style="color: var(--text-muted); cursor: grab; padding: 4px; font-size: 14px;"></i>
        <div style="width: 36px; height: 36px; border-radius: 10px; background: ${visual.color}22; border: 1px solid ${visual.color}44; color: ${visual.color}; display: flex; align-items: center; justify-content: center; font-size: 16px; flex-shrink: 0;">
          <i class="${visual.iconClass}"></i>
        </div>
        <div style="min-width: 0; flex: 1;">
          <div class="wallet-name">${safeName}</div>
          ${walletRowLines(acc)}
        </div>
      </div>
      <div style="display: flex; align-items: center; gap: 0; flex-shrink: 0;">
        <button type="button" class="icon-btn btn-edit-acc" style="font-size: 13px; color: var(--text-secondary); width: 30px; height: 30px; display: flex; align-items: center; justify-content: center; border-radius: 50%; border: none; background: transparent; cursor: pointer;" title="${lang === 'el' ? 'Επεξεργασία' : 'Edit'}">
          <i class="fa-solid fa-pen"></i>
        </button>
        <button type="button" class="icon-btn btn-delete-acc" style="font-size: 13px; color: var(--red-negative); width: 30px; height: 30px; display: flex; align-items: center; justify-content: center; border-radius: 50%; border: none; background: transparent; cursor: pointer;" title="${lang === 'el' ? 'Διαγραφή' : 'Delete'}">
          <i class="fa-solid fa-trash-can"></i>
        </button>
      </div>
    `;

    card.querySelector('.btn-edit-acc').onclick = () => openAccountEditorModal(acc);
    const setBalanceBtn = card.querySelector('.wallet-set-balance');
    if (setBalanceBtn) setBalanceBtn.onclick = () => openAccountEditorModal(acc, true);
    card.querySelector('.btn-delete-acc').onclick = () => deleteAccountFromManager(acc);

    container.appendChild(card);
  });

  if (window.Sortable) {
    if (container._sortable) { container._sortable.destroy(); }
    container._sortable = Sortable.create(container, {
      animation: 150,
      handle: '.drag-handle-acc',
      onEnd: function () {
        const newOrder = Array.from(container.children).map(el => el.getAttribute('data-account-name')).filter(Boolean);
        const map = new Map(state.accounts.map(a => [a.name, a]));
        const sorted = [];
        newOrder.forEach(name => { if (map.has(name)) sorted.push(map.get(name)); });
        state.accounts.forEach(a => { if (!newOrder.includes(a.name)) sorted.push(a); });
        state.accounts = sorted;
        localStorage.setItem('offline_accounts', JSON.stringify(state.accounts));
      }
    });
  }
}

function openAccountEditorModal(acc = null, focusBalance = false) {
  const form = document.getElementById('account-editor-form');
  if (form) form.reset();

  const titleEl = document.getElementById('acc-editor-title');
  const idInput = document.getElementById('acc-editor-id');
  const origNameInput = document.getElementById('acc-editor-orig-name');
  const nameInput = document.getElementById('acc-editor-name');
  const currencySelect = document.getElementById('acc-editor-currency');
  const balanceInput = document.getElementById('acc-editor-balance');

  if (acc) {
    if (titleEl) titleEl.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['accounts_edit_account']) || 'Επεξεργασία Πορτοφολιού';
    if (idInput) idInput.value = acc.id || '';
    if (origNameInput) origNameInput.value = acc.name || '';
    if (nameInput) nameInput.value = acc.name || '';
    if (currencySelect) currencySelect.value = acc.currency || 'EUR';
    const estimate = typeof walletBalanceEstimate === 'function' ? walletBalanceEstimate(acc) : null;
    if (balanceInput) balanceInput.value = estimate != null ? estimate : '';
    selectAccountEditorType(acc.type || 'bank');
  } else {
    if (titleEl) titleEl.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['accounts_add_account']) || 'Νέο Πορτοφόλι';
    if (idInput) idInput.value = '';
    if (origNameInput) origNameInput.value = '';
    if (nameInput) nameInput.value = '';
    if (currencySelect) currencySelect.value = state.userProfile?.currency || 'EUR';
    if (balanceInput) balanceInput.value = '';
    selectAccountEditorType('bank');
  }

  // What the field showed when it opened: saving it untouched must not re-date the balance.
  if (balanceInput) balanceInput.dataset.shown = balanceInput.value;
  const note = document.getElementById('acc-editor-balance-note');
  if (note) {
    note.textContent = state.lang === 'el'
      ? 'Προαιρετικό. Γράψε πόσα έχει τώρα το πορτοφόλι. Από εκεί και πέρα ενημερώνεται αυτόματα με τις κινήσεις που καταγράφονται.'
      : 'Optional. Enter what the wallet holds now. From then on it follows the transactions you record.';
  }

  openModal('account-editor-modal');
  if (focusBalance && balanceInput && typeof balanceInput.focus === 'function') setTimeout(() => balanceInput.focus(), 250);
}

function selectAccountEditorType(type) {
  const input = document.getElementById('acc-editor-type');
  if (input) input.value = type;

  document.querySelectorAll('#acc-editor-type-group .acc-type-pill').forEach(btn => {
    if (btn.getAttribute('data-type') === type) {
      btn.classList.add('active');
      btn.style.borderColor = '#3b82f6';
      btn.style.background = 'rgba(59,130,246,0.15)';
      btn.style.color = 'var(--text-primary)';
    } else {
      btn.classList.remove('active');
      btn.style.borderColor = 'var(--border)';
      btn.style.background = 'rgba(255,255,255,0.03)';
      btn.style.color = 'var(--text-secondary)';
    }
  });
}

function generateSafeUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    try {
      return crypto.randomUUID();
    } catch (e) {}
  }
  return 'acc_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
}

async function saveAccountEditor(e) {
  if (e) {
    if (typeof e.preventDefault === 'function') e.preventDefault();
    if (typeof e.stopPropagation === 'function') e.stopPropagation();
  }

  const id = document.getElementById('acc-editor-id')?.value;
  const origName = document.getElementById('acc-editor-orig-name')?.value;
  const name = document.getElementById('acc-editor-name')?.value.trim();
  const type = document.getElementById('acc-editor-type')?.value || 'bank';
  const currency = document.getElementById('acc-editor-currency')?.value || 'EUR';
  const balanceField = document.getElementById('acc-editor-balance');
  const balanceText = String(balanceField?.value ?? '').trim();
  const balanceChanged = balanceText !== String(balanceField?.dataset?.shown ?? '');
  const typedBalance = parseFloat(balanceText.replace(',', '.'));
  const balanceKnown = isFinite(typedBalance);

  if (!name) return false;

  if (!state.accounts) state.accounts = [];

  let accountObj = null;
  if (origName) {
    accountObj = state.accounts.find(a => a.name === origName || (id && a.id === id));
  }

  // Duplicate name check when creating or renaming to existing
  const duplicate = state.accounts.find(a => a.name.toLowerCase() === name.toLowerCase() && a !== accountObj);
  if (duplicate) {
    const warnMsg = (state.lang === 'el')
      ? 'Υπάρχει ήδη πορτοφόλι με αυτό το όνομα.'
      : 'A wallet with this name already exists.';
    if (typeof showSyncToast === 'function') {
      showSyncToast('⚠️ ' + warnMsg, 3000);
    } else {
      alert(warnMsg);
    }
    return false;
  }

  const userId = state.currentUser ? state.currentUser.id : null;
  const familyId = state.userProfile ? state.userProfile.family_id : null;

  if (accountObj) {
    // Update existing. An emptied balance field means "not known any more".
    const oldName = accountObj.name;
    const changes = { name, type, currency };
    if (balanceChanged) {
      if (balanceKnown) changes.balance = typedBalance;
      changes.balance_set_at = balanceKnown ? new Date().toISOString() : null;
    }

    // Cloud first: a change that was not stored must not look saved here.
    if (state.supabaseClient && userId && accountObj.id) {
      let stored = false, refused = false;
      try {
        const { data, error } = await state.supabaseClient.from('accounts').update(changes).eq('id', accountObj.id).select('id');
        stored = !error && Array.isArray(data) && data.length > 0;
        refused = !error && !stored;
        if (error) console.warn('Failed to update account in cloud:', error);
      } catch (err) {
        console.warn('Failed to update account in cloud:', err);
      }
      if (!stored) {
        const el = state.lang === 'el';
        const msg = refused
          ? (el ? 'Μόνο ο διαχειριστής της οικογένειας μπορεί να αλλάξει αυτό το πορτοφόλι.' : 'Only the family admin can change this wallet.')
          : (el ? 'Δεν αποθηκεύτηκε. Έλεγξε τη σύνδεσή σου και δοκίμασε ξανά.' : 'Not saved. Check your connection and try again.');
        if (typeof showSyncToast === 'function') showSyncToast('⚠️ ' + msg, 4000);
        return false;
      }
    }
    Object.assign(accountObj, changes);

    // If renamed, update transactions referencing old name
    if (oldName !== name) {
      (state.transactions || []).forEach(t => {
        if (t.account_from === oldName) t.account_from = name;
        if (t.account_to === oldName) t.account_to = name;
      });
    }

  } else {
    // Create new
    const newAcc = {
      id: generateSafeUUID(),
      name,
      type,
      currency,
      balance: balanceKnown ? typedBalance : 0,
      balance_set_at: balanceKnown ? new Date().toISOString() : null,
      user_id: userId,
      family_id: familyId,
      is_active: true
    };
    state.accounts.push(newAcc);

    if (state.supabaseClient && userId) {
      try {
        await state.supabaseClient.from('accounts').insert([newAcc]);
      } catch (err) {
        console.warn('Failed to insert account in cloud:', err);
      }
    }
  }

  try {
    localStorage.setItem('offline_accounts', JSON.stringify(state.accounts));
  } catch (err) {
    console.warn('Failed to save offline_accounts to localStorage:', err);
  }

  closeModal('account-editor-modal');
  renderAccountManagerList();
  renderAccountPickerOptions();
  if (typeof updateAccountDropdowns === 'function') updateAccountDropdowns();
  if (typeof updateUI === 'function') updateUI();

  // If transaction modal is open, auto-select the new/updated account into the active picker target
  const txModal = typeof document !== 'undefined' ? document.getElementById('transaction-modal') : null;
  const isTxModalOpen = txModal && txModal.classList.contains('active');
  if (isTxModalOpen) {
    if (typeof AccountPickerView !== 'undefined' && typeof AccountPickerView.selectAccountOption === 'function') {
      AccountPickerView.selectAccountOption(name);
    } else if (typeof selectAccountOption === 'function') {
      selectAccountOption(name);
    }
  }

  if (typeof showSyncToast === 'function') {
    showSyncToast(state.lang === 'el' ? '✓ Το πορτοφόλι αποθηκεύτηκε' : '✓ Wallet saved', 2000);
  }

  return false;
}

async function deleteAccountFromManager(acc) {
  const name = typeof acc === 'string' ? acc : acc.name;
  const confirmMsg = state.lang === 'el'
    ? `Είσαι σίγουρος ότι θέλεις να διαγράψεις το πορτοφόλι "${getAccountDisplayName(name)}";`
    : `Are you sure you want to delete wallet "${getAccountDisplayName(name)}"?`;

  const confirmed = (typeof showConfirm === 'function')
    ? await showConfirm(confirmMsg, state.lang === 'el' ? 'Διαγραφή Λογαριασμού' : 'Delete Account', state.lang === 'el' ? 'Διαγραφή' : 'Delete')
    : ((typeof window !== 'undefined' && typeof window.showConfirm === 'function')
      ? await window.showConfirm(confirmMsg, state.lang === 'el' ? 'Διαγραφή Λογαριασμού' : 'Delete Account', state.lang === 'el' ? 'Διαγραφή' : 'Delete')
      : true);

  if (!confirmed) return;

  const targetAcc = state.accounts.find(a => a.name === name || (typeof acc === 'object' && acc.id && a.id === acc.id));
  if (targetAcc) {
    targetAcc.is_active = false;
    state.accounts = state.accounts.filter(a => a !== targetAcc);
  } else {
    state.accounts = state.accounts.filter(a => a.name !== name);
  }

  if (state.supabaseClient && targetAcc && targetAcc.id) {
    try {
      await state.supabaseClient.from('accounts').delete().eq('id', targetAcc.id);
    } catch (err) {
      console.warn('Failed to delete account from cloud:', err);
    }
  }

  localStorage.setItem('offline_accounts', JSON.stringify(state.accounts));

  renderAccountManagerList();
  renderAccountPickerOptions();
  if (typeof updateAccountDropdowns === 'function') updateAccountDropdowns();
  if (typeof updateUI === 'function') updateUI();

  if (typeof showSyncToast === 'function') {
    showSyncToast(state.lang === 'el' ? '✓ Το πορτοφόλι διαγράφηκε' : '✓ Wallet deleted', 2000);
  }
}

window.openSettingsAccountManager = openSettingsAccountManager;
window.renderAccountManagerList = renderAccountManagerList;
window.openAccountEditorModal = openAccountEditorModal;
window.selectAccountEditorType = selectAccountEditorType;
window.saveAccountEditor = saveAccountEditor;
window.deleteAccountFromManager = deleteAccountFromManager;


function openSettleUpModal() {
  // Settle-Up lives in settleUpService.js (shared-only, payer, ratio, carry-over, settlements).
  if (typeof SettleUpService !== 'undefined' && typeof SettleUpService.open === 'function') {
    SettleUpService.open();
  }
}

function recordSettlementTransaction() {
  closeModal('settle-up-modal');
  if (typeof openAddTransactionModal === 'function') {
    openAddTransactionModal('transfer');
  }
}

window.openSettleUpModal = openSettleUpModal;
window.recordSettlementTransaction = recordSettlementTransaction;


  // Window Bindings
  window.openSettingsAccountManager = openSettingsAccountManager;
  window.renderAccountManagerList = renderAccountManagerList;
  window.openAccountEditorModal = openAccountEditorModal;
  window.selectAccountEditorType = selectAccountEditorType;
  window.saveAccountEditor = saveAccountEditor;
  window.deleteAccountFromManager = deleteAccountFromManager;
  window.openSettleUpModal = openSettleUpModal;
  window.recordSettlementTransaction = recordSettlementTransaction;

  return {
    openSettingsAccountManager: openSettingsAccountManager,
    renderAccountManagerList: renderAccountManagerList,
    openAccountEditorModal: openAccountEditorModal,
    selectAccountEditorType: selectAccountEditorType,
    saveAccountEditor: saveAccountEditor,
    deleteAccountFromManager: deleteAccountFromManager,
    openSettleUpModal: openSettleUpModal,
    recordSettlementTransaction: recordSettlementTransaction
  };
}));
