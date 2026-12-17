// ============================================================
// CATEGORY & SUBCATEGORY FORM PICKER & MODAL VIEW SUBSYSTEM
// Autonomous UMD Module (Phase 18C Architectural Extraction)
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
    rootObj.CategoryPickerView = exports;
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var rootObj = (typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : {})));
  var window = rootObj;
  var windowObj = rootObj;

  let editingCategoryName = null;
  let editingCategoryType = null;
  let newCategoryDialogType = 'expense';

  // Category/subcategory names are user (and family-member) controlled text:
  // never interpolate them into innerHTML unescaped.
  function _escHtml(s) {
    if (typeof escapeHtml === 'function') return escapeHtml(s);
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  function _catType(c) { return (c && c.type) || 'expense'; }

  // Categories are identified by name AND type: the same name can exist once
  // as an expense and once as an income category.
  function _findCategory(name, type) {
    const list = (typeof state !== 'undefined' && state.categories) || [];
    return (type && list.find(c => c && c.name === name && _catType(c) === type))
      || list.find(c => c && c.name === name)
      || null;
  }

  function _isCloudUser() {
    return !!(typeof state !== 'undefined' && state.isSupabaseEnabled && state.supabaseClient && state.currentUser);
  }

  // Shared family categories can only be updated/deleted by the family admin
  // (RLS). Without this check a member's edit looked successful, failed silently
  // in the cloud and was undone by the next sync.
  function _familyEditBlocked(cat) {
    if (!_isCloudUser() || !cat || !cat.family_id) return false;
    const role = state.userProfile && state.userProfile.role;
    return !!role && role !== 'admin';
  }

  function _alertFamilyAdminOnly() {
    window.showAlert(state.lang === 'el'
      ? 'Τις κοινές κατηγορίες της οικογένειας μπορεί να τις αλλάξει ή να τις διαγράψει μόνο ο διαχειριστής της οικογένειας.'
      : 'Only the family admin can change or delete shared family categories.');
  }

  // Shared with the subcategory managers (same RLS rule applies to them).
  window.isFamilyCategoryEditBlocked = _familyEditBlocked;
  window.alertFamilyCategoryAdminOnly = _alertFamilyAdminOnly;

  function _withTimeout(promise, ms) {
    if (typeof promiseTimeout === 'function') return promiseTimeout(promise, ms);
    if (typeof window !== 'undefined' && typeof window.promiseTimeout === 'function') return window.promiseTimeout(promise, ms);
    return promise;
  }

  /**
   * Rename a category in the cloud BEFORE touching local data, so a failed or
   * offline rename can never leave the category split in two (local new name vs
   * cloud old name, restored by the next sync). Returns true on success.
   */
  async function _renameCategoryInCloud(cat, oldName, newName, catType, typeStrict, fields) {
    const client = state.supabaseClient;
    const uid = state.currentUser.id;
    const fid = state.userProfile ? state.userProfile.family_id : null;
    const isEl = state.lang === 'el';
    const failMsg = isEl
      ? 'Η μετονομασία δεν ολοκληρώθηκε. Ελέγξτε τη σύνδεσή σας και δοκιμάστε ξανά. Δεν άλλαξε τίποτα.'
      : 'The rename did not complete. Check your connection and try again. Nothing was changed.';
    try {
      if (cat.id) {
        const { error } = await _withTimeout(
          client.from('categories').update(Object.assign({ name: newName, updated_at: new Date().toISOString() }, fields || {})).eq('id', cat.id),
          15000
        );
        if (error) { console.warn('Cloud category rename failed:', error); window.showAlert(failMsg); return false; }
      }

      // The user's own transactions (also those from before joining a family)
      // plus the family's. RLS still limits it to rows the user may update.
      let txQuery = client.from('transactions').update({ category: newName }).eq('category', oldName);
      if (typeStrict) txQuery = txQuery.eq('type', catType);
      txQuery = fid ? txQuery.or(`family_id.eq.${fid},user_id.eq.${uid}`) : txQuery.eq('user_id', uid);
      const { error: txError } = await _withTimeout(txQuery, 20000);
      if (txError) {
        console.warn('Cloud transactions rename failed:', txError);
        if (cat.id) {
          try {
            await _withTimeout(client.from('categories').update({ name: oldName, updated_at: new Date().toISOString() }).eq('id', cat.id), 15000);
          } catch (_) { /* best effort revert */ }
        }
        window.showAlert(failMsg);
        return false;
      }

      // Category budgets reference the category by name (best effort; the
      // table may not exist on older databases).
      try {
        let budgetQuery = client.from('category_budgets').update({ category: newName }).eq('category', oldName);
        budgetQuery = fid ? budgetQuery.or(`family_id.eq.${fid},user_id.eq.${uid}`) : budgetQuery.eq('user_id', uid);
        await _withTimeout(budgetQuery, 10000);
      } catch (_) { /* best effort */ }

      // Recurring templates (FROZEN subsystem): only their `category` field is
      // pointed at the new name, by template id, so future occurrences are not
      // generated under the old name. Ids, dates, deleted-date markers and the
      // generator logic are untouched. On failure the local templates are left
      // as they are (same as before this change).
      _lastRenameTemplatesSynced = true;
      const tmplIds = _templatesForRename(oldName, catType, typeStrict).map(t => t.id).filter(Boolean);
      if (tmplIds.length > 0) {
        try {
          const { error: tmplError } = await _withTimeout(
            client.from('recurring_templates').update({ category: newName }).in('id', tmplIds),
            15000
          );
          if (tmplError) {
            console.warn('Cloud recurring templates rename failed:', tmplError);
            _lastRenameTemplatesSynced = false;
          }
        } catch (e) {
          console.warn('Cloud recurring templates rename threw:', e);
          _lastRenameTemplatesSynced = false;
        }
      }
      return true;
    } catch (e) {
      console.warn('Cloud category rename threw:', e);
      window.showAlert(failMsg);
      return false;
    }
  }

  /**
   * Household rows that are the same category under another spelling
   * ('ΥΓΕΙΑ' next to '❤️ ΥΓΕΙΑ'). The list shows them as one category
   * (deduplicateCategories), so a rename or delete must take them along, or
   * the other spelling shows up again afterwards. Only the user's own and the
   * family's rows are read; a partner's private rows are never touched.
   */
  async function _householdTwinRows(cat, catType) {
    const idKeyFn = (typeof window !== 'undefined' && typeof window.categoryIdentityKey === 'function') ? window.categoryIdentityKey : null;
    if (!idKeyFn || !_isCloudUser() || !cat || !cat.name) return [];
    try {
      const uid = state.currentUser.id;
      const fid = state.userProfile ? state.userProfile.family_id : null;
      let q = state.supabaseClient.from('categories').select('id,name,type').eq('type', catType);
      q = fid ? q.or(`family_id.eq.${fid},user_id.eq.${uid}`) : q.eq('user_id', uid);
      const { data, error } = await _withTimeout(q, 10000);
      if (error || !Array.isArray(data)) return [];
      const key = idKeyFn(cat.name, catType);
      return data.filter(r => r && r.name && r.name !== cat.name && String(r.id) !== String(cat.id) && idKeyFn(r.name, r.type || catType) === key);
    } catch (e) {
      console.warn('Category twin lookup failed:', e);
      return [];
    }
  }

  /** Remove twin rows from the cloud and hide them on every device (id tombstone). */
  function _deleteTwinRows(twins, catType) {
    const recFn = (typeof recordDeletedCategory === 'function') ? recordDeletedCategory
      : ((typeof window !== 'undefined' && typeof window.recordDeletedCategory === 'function') ? window.recordDeletedCategory : null);
    (twins || []).forEach(t => {
      // Name tombstones are left out on purpose: the twin's name key is the
      // kept category's key, and a name tombstone would hide that one too.
      if (recFn) recFn(t.id, null, catType);
      try {
        state.supabaseClient.from('categories').delete().eq('id', t.id)
          .then(({ error }) => { if (error) console.warn('Twin category delete warning:', error); });
      } catch (e) { console.warn('Twin category delete failed:', e); }
    });
  }

  /**
   * After a rename: the twins' own transactions move to the new name (the
   * same household scope as the main rename), then the twin rows go.
   * Recurring templates are not touched here.
   */
  async function _mergeTwinsIntoRenamed(twins, newName, catType, typeStrict) {
    if (!twins || twins.length === 0) return;
    const uid = state.currentUser.id;
    const fid = state.userProfile ? state.userProfile.family_id : null;
    for (const t of twins) {
      try {
        let txQuery = state.supabaseClient.from('transactions').update({ category: newName }).eq('category', t.name);
        if (typeStrict) txQuery = txQuery.eq('type', catType);
        txQuery = fid ? txQuery.or(`family_id.eq.${fid},user_id.eq.${uid}`) : txQuery.eq('user_id', uid);
        const { error } = await _withTimeout(txQuery, 20000);
        if (error) { console.warn('Twin transactions rename failed:', error); continue; }
        (state.transactions || []).forEach(tx => {
          if (tx && tx.category === t.name && (!typeStrict || (tx.type || 'expense') === catType)) tx.category = newName;
        });
        _deleteTwinRows([t], catType);
      } catch (e) {
        console.warn('Twin merge failed:', e);
      }
    }
    try { localStorage.setItem('offline_transactions', JSON.stringify(state.transactions)); } catch (_) { }
  }

  // Set by _renameCategoryInCloud: did the recurring-template part succeed?
  let _lastRenameTemplatesSynced = true;

  function _templatesForRename(oldName, catType, typeStrict) {
    const list = (typeof state !== 'undefined' && Array.isArray(state.recurringTemplates)) ? state.recurringTemplates : [];
    return list.filter(t => t && t.category === oldName && (!typeStrict || (t.type || 'expense') === catType));
  }

  /**
   * Point the recurring templates of the renamed category at the new name.
   * Keeps state + localStorage in step (recurring guardrail rule 3); the cloud
   * side was written by _renameCategoryInCloud.
   */
  function _renameCategoryInTemplatesLocally(oldName, newName, catType, typeStrict) {
    const templates = _templatesForRename(oldName, catType, typeStrict);
    if (templates.length === 0) return 0;
    templates.forEach(t => { t.category = newName; });
    try {
      localStorage.setItem('recurring_templates', JSON.stringify(state.recurringTemplates));
    } catch (_) { }
    return templates.length;
  }

  /** Point name-keyed local data (budgets, custom ordering) at the new name. */
  function _renameCategoryReferencesLocally(oldName, newName, catType) {
    try {
      if (Array.isArray(state.budgets)) {
        let changed = false;
        state.budgets.forEach(b => { if (b && b.category === oldName) { b.category = newName; changed = true; } });
        if (changed) {
          if (typeof saveBudgets === 'function') saveBudgets();
          else localStorage.setItem('money_manager_budgets', JSON.stringify(state.budgets));
        }
      }
    } catch (_) { }
    try {
      const orderKey = `custom_category_order_${catType}`;
      const order = JSON.parse(localStorage.getItem(orderKey) || '[]');
      if (Array.isArray(order) && order.includes(oldName)) {
        localStorage.setItem(orderKey, JSON.stringify(order.map(n => (n === oldName ? newName : n))));
      }
      const subOrder = localStorage.getItem(`custom_subcategory_order_${oldName}`);
      if (subOrder !== null && localStorage.getItem(`custom_subcategory_order_${newName}`) === null) {
        localStorage.setItem(`custom_subcategory_order_${newName}`, subOrder);
        localStorage.removeItem(`custom_subcategory_order_${oldName}`);
      }
    } catch (_) { }
  }
  let newCategorySelectedIcon = 'fa-solid fa-basket-shopping';
  let newCategorySelectedColor = '#f59e0b';

function updateCategoryDisplay() {
  const categoryHidden = document.getElementById('trans-category');
  const categoryDisplay = document.getElementById('trans-category-display');
  if (!categoryHidden || !categoryDisplay) return;

  const categoryVal = categoryHidden.value;
  if (!categoryVal) {
    categoryDisplay.innerHTML = `<span class="custom-select-placeholder">${(TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['label_select']) || 'Επιλέξτε...'}</span>`;
    const emptyIconBox = document.getElementById('trans-category-icon');
    if (emptyIconBox) emptyIconBox.innerHTML = '<i class="fa-solid fa-shapes"></i>';
    return;
  }

  const type = document.querySelector('.type-tab-btn.active')?.getAttribute('data-type') || 'expense';
  const cleanName = getCategoryDisplayName(categoryVal);
  const iconHtml = (typeof renderCategoryIconHtml === 'function')
    ? renderCategoryIconHtml(categoryVal, { size: 'inline', transType: type })
    : '';

  const subcatSelect = document.getElementById('trans-subcategory-select')?.value || '';
  const subcatCustom = document.getElementById('trans-subcategory-custom')?.value || '';

  let subcatText = '';
  if (subcatSelect === '__NEW__') {
    subcatText = subcatCustom.trim();
  } else if (subcatSelect) {
    subcatText = getSubcategoryDisplayName(subcatSelect.trim(), categoryVal);
  }

  const iconBox = document.getElementById('trans-category-icon');
  if (iconBox) {
    // New form: the category icon sits in its own box, the text reads "Category › Sub".
    iconBox.innerHTML = (typeof renderCategoryIconHtml === 'function')
      ? renderCategoryIconHtml(categoryVal, { size: 'sm', transType: type })
      : '<i class="fa-solid fa-shapes"></i>';
    categoryDisplay.innerHTML = subcatText
      ? `<span class="txv2-cat-text">${_escHtml(cleanName)}<span class="txv2-cat-sep">›</span>${_escHtml(subcatText)}</span>`
      : `<span class="txv2-cat-text">${_escHtml(cleanName)}</span>`;
    return;
  }

  const fullText = subcatText ? `${cleanName} > ${subcatText}` : cleanName;
  const isLongText = fullText.length > 20;
  const fontSizeStyle = isLongText ? 'font-size: 11.5px;' : 'font-size: 13px;';

  if (subcatText) {
    categoryDisplay.innerHTML = `
      <div style="display: flex; align-items: center; gap: 4px; ${fontSizeStyle} min-width: 0; flex: 1; overflow: hidden;">
        <span style="font-size:14px; flex-shrink:0; display:inline-flex; align-items:center;">${iconHtml}</span>
        <span style="font-weight:600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 85px; flex-shrink: 0;">${_escHtml(cleanName)}</span>
        <span style="color: var(--text-muted); margin: 0 1px; flex-shrink:0;">&gt;</span>
        <span style="font-weight:600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1;">${_escHtml(subcatText)}</span>
      </div>
    `;
  } else {
    categoryDisplay.innerHTML = `
      <div style="display: flex; align-items: center; gap: 5px; ${fontSizeStyle} min-width: 0; flex: 1; overflow: hidden;">
        <span style="font-size:14px; flex-shrink:0; display:inline-flex; align-items:center;">${iconHtml}</span>
        <span style="font-weight:600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1;">${_escHtml(cleanName)}</span>
      </div>
    `;
  }
}

function updateSubcategoryRowVisibility() {
  const subcatGroup = document.getElementById('form-row-subcategory');
  if (!subcatGroup) return;
  const type = document.querySelector('.type-tab-btn.active')?.getAttribute('data-type') || 'expense';
  const subcatSelect = document.getElementById('trans-subcategory-select')?.value || '';

  if (type === 'transfer') {
    subcatGroup.style.display = 'none';
  } else {
    if (subcatSelect === '__NEW__') {
      subcatGroup.style.display = 'flex';
    } else {
      subcatGroup.style.display = 'none';
    }
  }
}

function setTransactionFormType(type) {
  try {
    if (!type) type = 'expense';
    const form = document.getElementById('transaction-form');
    if (form && form.getAttribute('data-readonly') === 'true') return;

    document.querySelectorAll('.type-tab-btn').forEach(btn => {
      const btnType = btn.getAttribute('data-type');
      if (btnType) {
        btn.classList.toggle('active', btnType === type);
      }
    });

    const modalEl = document.getElementById('transaction-modal');
    if (modalEl) {
      modalEl.classList.remove('expense', 'income', 'transfer');
      modalEl.classList.add(type);
    }

    const currentLang = state.lang || 'el';
    const langDict = TRANSLATIONS[currentLang] || TRANSLATIONS['el'];
    let typeLabel = langDict['type_tab_expense'] || 'Έξοδο';
    if (type === 'income') typeLabel = langDict['type_tab_income'] || 'Έσοδο';
    else if (type === 'transfer') typeLabel = langDict['type_tab_transfer'] || 'Μεταφορά';

    const titleEl = document.getElementById('modal-trans-title');
    if (titleEl) {
      if (modalEl && modalEl.classList.contains('tx-v2')) {
        const isEdit = !!(document.getElementById('trans-id') && document.getElementById('trans-id').value);
        titleEl.textContent = isEdit
          ? (langDict['tx_title_edit'] || (currentLang === 'en' ? 'Edit transaction' : 'Επεξεργασία'))
          : (langDict['tx_title_new'] || (currentLang === 'en' ? 'New transaction' : 'Νέα κίνηση'));
      } else {
        titleEl.textContent = typeLabel;
      }
    }

    const catGroup = document.getElementById('form-row-category');
    const toAccGroup = document.getElementById('form-row-account-to');
    const fromAccLabel = document.getElementById('label-account-from');

    if (type === 'transfer') {
      if (catGroup) catGroup.style.display = 'none';
      updateSubcategoryRowVisibility();
      if (toAccGroup) toAccGroup.style.display = 'flex';
      if (fromAccLabel) fromAccLabel.textContent = langDict['label_from'] || 'Από';

      // Ensure from and to accounts are distinct
      const fromEl = document.getElementById('trans-account-from');
      const toEl = document.getElementById('trans-account-to');
      if (fromEl && toEl && fromEl.value && fromEl.value === toEl.value) {
        const altAcc = (state.accounts || []).find(a => a.name !== fromEl.value && a.is_active !== false);
        if (altAcc) {
          toEl.value = altAcc.name;
          if (typeof updateAccountTriggerDisplay === 'function') {
            updateAccountTriggerDisplay('to');
          }
        }
      }
    } else {
      if (catGroup) catGroup.style.display = 'flex';
      updateSubcategoryRowVisibility();
      if (toAccGroup) toAccGroup.style.display = 'none';
      if (fromAccLabel) fromAccLabel.textContent = langDict['row_account_from'] || langDict['label_account'] || 'Τρόπος πληρωμής';
      updateCategoryDropdowns(type);
      updateSubcategorySuggestions();
    }
  } catch (err) {
    console.error('Error in setTransactionFormType:', err);
  }
}

let categoryPickerEditMode = false;

function toggleCategoryPickerEditMode() {
  categoryPickerEditMode = !categoryPickerEditMode;
  const btn = document.getElementById('btn-toggle-cat-edit');
  if (btn) {
    btn.textContent = categoryPickerEditMode
      ? (TRANSLATIONS[state.lang]['keypad_btn_done'] || 'Τέλος')
      : (TRANSLATIONS[state.lang]['btn_manage'] || 'Διαχείριση');
    if (categoryPickerEditMode) {
      btn.style.borderColor = 'var(--accent)';
      btn.style.color = 'var(--accent)';
    } else {
      btn.style.borderColor = 'var(--border)';
      btn.style.color = 'var(--text-secondary)';
    }
  }
  const currentType = window._openedCategoryPickerFromSettings
    ? (window._categoryPickerSettingsType || 'expense')
    : document.querySelector('.type-tab-btn.active').getAttribute('data-type');
  updateCategoryDropdowns(currentType, true);
}

async function inlineDeleteCustomCategory(categoryName, type) {
  if (_familyEditBlocked(_findCategory(categoryName, type || 'expense'))) {
    _alertFamilyAdminOnly();
    return;
  }
  const cleanName = (typeof stripLeadingEmoji === 'function' ? stripLeadingEmoji(categoryName) : categoryName).toUpperCase().trim();
  const isCoreCategory = ['ΣΠΙΤΙ', 'HOME', 'ΓΡΑΦΕΙΟ', 'ΑΥΤΟΚΙΝΗΤΟ', 'ΔΙΑΤΡΟΦΗ', 'ΦΑΓΗΤΟ', 'ΜΕΤΑΚΙΝΗΣΗ', 'ΦΟΡΟΙ', 'ΜΙΣΘΟΣ'].some(k => cleanName.includes(k));
  const subCount = (typeof getSortedSubcategoriesForCategory === 'function') ? getSortedSubcategoriesForCategory(categoryName).length : 0;
  // Count every spelling the rest of the app treats as this category
  // ("ΦΑΓΗΤΟ", "🍔 Φαγητό", …), so the safety warning never says 0 by mistake.
  const normTarget = (typeof normalizeCategoryName === 'function') ? normalizeCategoryName(categoryName) : '';
  const count = (state.transactions || []).filter(t => t && t.category && (
    t.category === categoryName ||
    (normTarget && typeof normalizeCategoryName === 'function' && normalizeCategoryName(t.category) === normTarget)
  )).length;

  if (isCoreCategory || subCount > 0 || count > 0) {
    const requiredWord = (state.lang || 'el') === 'el' ? 'ΔΙΑΓΡΑΦΗ' : 'DELETE';
    const warningMsg = (state.lang || 'el') === 'el'
      ? `🔒 ΔΙΚΛΕΙΔΑ ΑΣΦΑΛΕΙΑΣ: Η κατηγορία "${categoryName}" ${subCount > 0 ? `περιέχει ${subCount} υποκατηγορίες` : ''}${count > 0 ? ` και ${count} συναλλαγές` : ''}. Για να αποφευχθεί τυχαία διαγραφή, πληκτρολογήστε τη λέξη "${requiredWord}" για επιβεβαίωση:`
      : `🔒 SAFETY GUARD: Category "${categoryName}" ${subCount > 0 ? `contains ${subCount} subcategories` : ''}${count > 0 ? ` and ${count} transactions` : ''}. To prevent accidental deletion, please type "${requiredWord}" to confirm:`;

    const promptFn = (typeof promptForTypedConfirmation === 'function')
      ? promptForTypedConfirmation
      : ((typeof window !== 'undefined' && typeof window.promptForTypedConfirmation === 'function')
        ? window.promptForTypedConfirmation
        : null);

    if (promptFn) {
      const typedConfirmed = await promptFn(warningMsg, requiredWord, state.lang === 'el' ? 'Ασφαλής Διαγραφή' : 'Safe Deletion', state.lang === 'el' ? 'Διαγραφή' : 'Delete');
      if (!typedConfirmed) {
        return;
      }
    } else {
      // showConfirm renders HTML; the message is plain text.
      const confirmed = await showConfirm(_escHtml(warningMsg), state.lang === 'el' ? 'Επιβεβαίωση' : 'Confirmation', '⚠️');
      if (!confirmed) return;
    }
  } else {
    const confirmMsg = state.lang === 'el'
      ? `Είστε σίγουροι ότι θέλετε να διαγράψετε την κατηγορία "${_escHtml(categoryName)}";`
      : `Are you sure you want to delete category "${_escHtml(categoryName)}"?`;
    const confirmed = await showConfirm(confirmMsg, state.lang === 'el' ? 'Διαγραφή Κατηγορίας' : 'Delete Category', '📂');
    if (!confirmed) {
      return;
    }
  }

  // Find the category to get its ID before removing it (type-aware: the same name
  // can exist once as an expense and once as an income category).
  const catType = type || 'expense';
  const catToDelete = state.categories.find(c => c && c.name === categoryName && (c.type || 'expense') === catType);
  if (!catToDelete) return;

  state.categories = state.categories.filter(c => !(c && c.name === categoryName && (c.type || 'expense') === catType));
  saveCategoriesToStorage();

  // Record durable tombstone locally & on cloud
  const recCatTombFn = (typeof recordDeletedCategory === 'function')
    ? recordDeletedCategory
    : ((typeof window !== 'undefined' && typeof window.recordDeletedCategory === 'function')
      ? window.recordDeletedCategory
      : null);
  if (recCatTombFn) {
    recCatTombFn(catToDelete.id, catToDelete.name, type);
  }

  // Queue delete mutation for offline resilience (with object payload so name/type are preserved)
  const catDeletePayload = { id: catToDelete.id, name: catToDelete.name, type: catType };
  if (typeof enqueueSyncMutation === 'function') {
    enqueueSyncMutation('delete_category', catDeletePayload);
  } else if (typeof window !== 'undefined' && typeof window.enqueueSyncMutation === 'function') {
    window.enqueueSyncMutation('delete_category', catDeletePayload);
  }

  // Sync delete to cloud if enabled
  if (state.isSupabaseEnabled && state.supabaseClient && state.currentUser) {
    try {
      if (catToDelete.id) {
        state.supabaseClient
          .from('categories')
          .delete()
          .eq('id', catToDelete.id)
          .then(({ error }) => {
            if (error) {
              console.warn('Cloud category delete warning:', error);
            } else {
              if (typeof dequeueSyncMutation === 'function') {
                dequeueSyncMutation('delete_category', catDeletePayload);
              } else if (typeof window !== 'undefined' && typeof window.dequeueSyncMutation === 'function') {
                window.dequeueSyncMutation('delete_category', catDeletePayload);
              }
            }
          });
      }
      // Also delete any duplicate rows with this exact name and type, in the
      // user's own and the family's categories only (never a partner's private ones).
      const delUid = state.currentUser.id;
      const delFid = state.userProfile ? state.userProfile.family_id : null;
      let nameDeleteQuery = state.supabaseClient
        .from('categories')
        .delete()
        .eq('name', catToDelete.name);
      if (catToDelete.type) {
        nameDeleteQuery = nameDeleteQuery.eq('type', catToDelete.type);
      }
      nameDeleteQuery = delFid
        ? nameDeleteQuery.or(`family_id.eq.${delFid},user_id.eq.${delUid}`)
        : nameDeleteQuery.eq('user_id', delUid);
      nameDeleteQuery.then(({ error }) => {
        if (error) console.warn('Cloud category delete by name warning:', error);
      });
      // The same category under another spelling goes too, or it would show up
      // in its place.
      _householdTwinRows(catToDelete, catType).then(twins => _deleteTwinRows(twins, catType));
    } catch (e) {
      console.warn('Cloud category delete failed:', e);
    }
  }

  updateCategoryDropdowns(type);
  if (typeof renderCategoryManagerList === 'function') {
    renderCategoryManagerList();
  }
  updateUI();
}

function inlineRenameCategory(categoryName, type) {
  const cat = state.categories.find(c => c.name === categoryName);
  if (!cat) return;

  const currentDisplayName = getCategoryDisplayName(categoryName);
  const newName = prompt(
    state.lang === 'el' ? 'Εισάγετε το νέο όνομα της κατηγορίας:' : 'Enter the new category name:',
    currentDisplayName
  );

  if (newName === null) return; // User cancelled
  const trimmed = newName.trim();
  if (trimmed === '') {
    window.showAlert(state.lang === 'el' ? 'Το όνομα δεν μπορεί να είναι κενό!' : 'Category name cannot be empty!');
    return;
  }

  // If the display name did not change, do nothing
  if (trimmed === currentDisplayName) return;

  // Check if another category with the same name and type already exists
  const exists = state.categories.find(c => c.type === type && getCategoryDisplayName(c.name).toLowerCase() === trimmed.toLowerCase());
  if (exists) {
    window.showAlert(
      state.lang === 'el'
        ? 'Υπάρχει ήδη κατηγορία με αυτό το όνομα!'
        : 'A category with this name already exists!'
    );
    return;
  }

  const oldName = cat.name;
  const now = new Date().toISOString();

  // Update category name
  cat.name = trimmed;
  cat.updated_at = now;

  // Update all transactions that were using the old category name
  let transactionsUpdated = 0;
  state.transactions.forEach(t => {
    if (t.category === oldName) {
      t.category = trimmed;
      transactionsUpdated++;
    }
  });

  saveCategoriesToStorage();

  if (transactionsUpdated > 0) {
    localStorage.setItem('offline_transactions', JSON.stringify(state.transactions));
  }

  // Sync to Cloud if enabled
  if (state.isSupabaseEnabled && state.supabaseClient && state.currentUser) {
    try {
      // Update the category in cloud
      state.supabaseClient
        .from('categories')
        .update({
          name: cat.name,
          updated_at: now
        })
        .eq('id', cat.id)
        .then(({ error }) => {
          if (error) console.warn('Cloud category rename warning:', error);
        });

      // 3. Update transactions in Supabase if any were updated locally
      if (transactionsUpdated > 0) {
        state.supabaseClient
          .from('transactions')
          .update({ category: trimmed })
          .match({ user_id: state.currentUser.id, category: oldName })
          .then(({ error: transErr }) => {
            if (transErr) console.warn('Cloud transactions category update warning:', transErr);
          });
      }
    } catch (e) {
      console.warn('Cloud category rename sync failed:', e);
    }
  }

  updateCategoryDropdowns(type, true);
  updateUI();
}

window.inlineRenameCategory = inlineRenameCategory;
window.openEditCategoryDialog = openEditCategoryDialog;
window.openNewCategoryDialog = openNewCategoryDialog;
window.closeNewCategoryDialog = closeNewCategoryDialog;
window.openCategoryModal = openCategoryModal;

function getCustomCategoryOrder(type) { try { return JSON.parse(localStorage.getItem(`custom_category_order_${type}`)) || []; } catch(e) { return []; } }
function setCustomCategoryOrder(type, arr) { localStorage.setItem(`custom_category_order_${type}`, JSON.stringify(arr)); }
function getCustomSubcategoryOrder(cat) { try { return JSON.parse(localStorage.getItem(`custom_subcategory_order_${cat}`)) || []; } catch(e) { return []; } }
function setCustomSubcategoryOrder(cat, arr) { localStorage.setItem(`custom_subcategory_order_${cat}`, JSON.stringify(arr)); }

let lastRenderedCategoryType = null;
let lastRenderedCategoryEditMode = null;

function updateCategoryDropdowns(type = 'expense', force = false) {
  if (!state.categories || state.categories.length === 0) {
    // Seed defaults only for categories the user never deleted (durable tombstones win).
    const isCatDeletedFn = (typeof isCategoryDeleted === 'function')
      ? isCategoryDeleted
      : ((typeof window !== 'undefined' && typeof window.isCategoryDeleted === 'function')
        ? window.isCategoryDeleted
        : () => false);
    const defaults = (typeof DEFAULT_CATEGORIES !== 'undefined' && Array.isArray(DEFAULT_CATEGORIES)) ? DEFAULT_CATEGORIES : [];
    state.categories = defaults
      .filter(c => !c || !isCatDeletedFn(c.id, c.name, c.type))
      .map(c => (c ? { ...c } : c));
  }
  deduplicateCategories();
  const grid = document.getElementById('category-picker-grid');
  if (!grid) return;

  // Performance optimization to prevent modal opening lag
  if (!force && lastRenderedCategoryType === type && lastRenderedCategoryEditMode === categoryPickerEditMode) {
    return;
  }

  grid.innerHTML = '';
  lastRenderedCategoryType = type;
  lastRenderedCategoryEditMode = categoryPickerEditMode;

  const currentCategory = document.getElementById('trans-category').value;
  let categoryExists = false;

  // Filter by type. In edit mode, show all. Otherwise, hide hidden categories.
  let visibleCategories = state.categories.filter(c => c.type === type && (categoryPickerEditMode || !c.hidden));

  // Fallback: If no categories found for this type, inject defaults for this type (skipping user-deleted defaults)
  if (visibleCategories.length === 0) {
    const isCatDeletedFn = (typeof isCategoryDeleted === 'function')
      ? isCategoryDeleted
      : ((typeof window !== 'undefined' && typeof window.isCategoryDeleted === 'function')
        ? window.isCategoryDeleted
        : () => false);
    const defaultsForType = (typeof DEFAULT_CATEGORIES !== 'undefined' && Array.isArray(DEFAULT_CATEGORIES) ? DEFAULT_CATEGORIES : [])
      .filter(c => c && c.type === type && !isCatDeletedFn(c.id, c.name, c.type))
      .map(c => ({ ...c }));
    if (defaultsForType.length > 0) {
      state.categories.push(...defaultsForType);
      deduplicateCategories();
      visibleCategories = state.categories.filter(c => c.type === type && (categoryPickerEditMode || !c.hidden));
    }
  }

  // Sort categories alphabetically based on display name in the active language
  const lang = state.lang || 'el';
    const customOrder = getCustomCategoryOrder(type);
  visibleCategories.sort((a, b) => {
    const idxA = customOrder.indexOf(a.name);
    const idxB = customOrder.indexOf(b.name);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    const nameA = getCategoryDisplayName(a.name);
    const nameB = getCategoryDisplayName(b.name);
    return nameA.localeCompare(nameB, lang === 'el' ? 'el' : 'en', { sensitivity: 'base' });
  });

  visibleCategories.forEach(c => {
    const div = document.createElement('div');
    div.className = 'category-picker-item';
    div.setAttribute('data-category-name', c.name);

    const displayName = getCategoryDisplayName(c.name);
    const catBadge = (typeof renderCategoryIconHtml === 'function')
      ? renderCategoryIconHtml(c, { size: 'sm', transType: type })
      : `<span class="category-picker-icon">${c.icon}</span>`;

    if (categoryPickerEditMode) {
      div.classList.add('in-edit-mode');
      if (c.hidden) div.style.opacity = '0.55';
      div.innerHTML = `
        ${catBadge}
        <span class="category-picker-name">${_escHtml(displayName)}</span>
        <span class="category-delete-badge" title="${state.lang === 'el' ? 'Διαγραφή' : 'Delete'}">
          <i class="fa-solid fa-xmark"></i>
        </span>
      `;
      // Tap the badge = delete
      div.querySelector('.category-delete-badge').addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        inlineDeleteCustomCategory(c.name, type);
      });
      // Tap the card body = edit
      div.onclick = () => openEditCategoryDialog(c.name, type);
    } else {
      if (c.name === currentCategory || (currentCategory && normalizeCategoryName(c.name) === normalizeCategoryName(currentCategory))) {
        div.classList.add('selected');
        categoryExists = true;
      }
      div.innerHTML = `${catBadge}<span class="category-picker-name">${_escHtml(displayName)}</span>`;
      div.onclick = () => selectCategory(c.name, c.icon, c.color, true);
    }

    grid.appendChild(div);
  });

  // "+" New Category box (always visible, both in normal and edit mode)
  const addBox = document.createElement('div');
  addBox.className = 'category-picker-item category-picker-add';
  addBox.innerHTML = `<div class="cat-vector-badge" style="width:28px; height:28px; border-radius:8px; background:rgba(124,106,247,0.15); border:1px solid rgba(124,106,247,0.3); color:var(--accent); display:inline-flex; align-items:center; justify-content:center; font-size:14px;"><i class="fa-solid fa-plus"></i></div><span class="category-picker-name">${state.lang === 'el' ? 'Νέα Κατηγορία' : 'New Category'}</span>`;
  addBox.onclick = () => openNewCategoryDialog(type);
  grid.appendChild(addBox);

    if (!categoryPickerEditMode && !categoryExists && currentCategory !== '') {
    document.getElementById('trans-category').value = '';
    updateCategoryDisplay();
  }
  if (window.Sortable) {
    if (grid._sortable) {
      grid._sortable.destroy();
      grid._sortable = null;
    }
    if (categoryPickerEditMode) {
      grid._sortable = Sortable.create(grid, {
        animation: 150, delay: 250, delayOnTouchOnly: true, touchStartThreshold: 5, filter: '.category-picker-add',
        onEnd: function (evt) {
          const newOrder = Array.from(grid.children).filter(el => !el.classList.contains('category-picker-add')).map(el => el.getAttribute('data-category-name')).filter(Boolean);
          setCustomCategoryOrder(type, newOrder);
        }
      });
    }
  }
}


function selectCategory(name, icon, color, isManual = false) {
  document.getElementById('trans-category').value = name;
  document.querySelectorAll('.category-picker-item').forEach(item => {
    item.classList.remove('selected');
    if (item.getAttribute('data-category-name') === name) {
      item.classList.add('selected');
    }
  });

  // Reset subcategory selection when category changes
  document.getElementById('trans-subcategory-select').value = '';
  const customInput = document.getElementById('trans-subcategory-custom');
  if (customInput) customInput.value = '';

  updateCategoryDisplay();
  updateSubcategorySuggestions();
  updateSubcategoryRowVisibility();

  if (isManual) {
    const subs = (typeof window !== 'undefined' && typeof window.getSortedSubcategoriesForCategory === 'function')
      ? (window.getSortedSubcategoriesForCategory(name) || [])
      : [];
    if (subs.length > 0 && document.getElementById('category-sheet-sub-section')) {
      // Same sheet: show this category's subcategories right under the grid.
      showCategorySheetSubcategories(true);
      return;
    }
    closeModal('category-picker-modal');
    if (!document.getElementById('category-sheet-sub-section')) openSubcategoryModal();
  } else {
    closeModal('category-picker-modal');
  }
}

function showCategorySheetSubcategories(scrollIntoView) {
  const section = document.getElementById('category-sheet-sub-section');
  if (!section) return;
  const cat = document.getElementById('trans-category')?.value || '';
  if (!cat) {
    section.style.display = 'none';
    return;
  }
  const titleEl = document.getElementById('category-sheet-sub-title');
  if (titleEl) titleEl.textContent = getCategoryDisplayName(cat);
  updateSubcategorySuggestions();
  section.style.display = 'flex';
  if (scrollIntoView && typeof section.scrollIntoView === 'function') {
    setTimeout(() => section.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 30);
  }
}

function filterCategoryPicker(query) {
  const grid = document.getElementById('category-picker-grid');
  if (!grid) return;
  const norm = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ς/g, 'σ').trim();
  const q = norm(query);
  Array.from(grid.children).forEach(item => {
    if (!item.classList || item.classList.contains('category-picker-add')) return;
    const nameEl = item.querySelector ? item.querySelector('.category-picker-name') : null;
    const text = norm((nameEl && nameEl.textContent) || item.getAttribute('data-category-name'));
    item.classList.toggle('txv2-hidden-by-search', !!q && text.indexOf(q) === -1);
  });
}

function selectSubcategory(name) {
  document.getElementById('trans-subcategory-select').value = name;
  const customInput = document.getElementById('trans-subcategory-custom');
  if (customInput) customInput.value = '';

  updateCategoryDisplay();
  updateSubcategoryRowVisibility();
  closeModal('subcategory-picker-modal');
  closeModal('category-picker-modal');
}

function openCategoryModal() {
  if (window.autocompleteJustSelected) return;
  const form = document.getElementById('transaction-form');
  if (form && form.getAttribute('data-readonly') === 'true') return;
  const activeTypeTab = document.querySelector('.type-tab-btn.active');
  const currentType = activeTypeTab ? activeTypeTab.getAttribute('data-type') : 'expense';

  // Reset edit mode on modal open
  categoryPickerEditMode = false;
  const btn = document.getElementById('btn-toggle-cat-edit');
  if (btn) {
    btn.textContent = state.lang === 'el' ? 'Διαχείριση' : 'Manage';
    btn.style.borderColor = 'var(--border)';
    btn.style.color = 'var(--text-secondary)';
  }

  // Force update to prevent any stale flash or lag when switching tabs
  updateCategoryDropdowns(currentType, true);
  closeNewCategoryDialog(); // Reset dialog state
  const search = document.getElementById('category-picker-search');
  if (search) {
    search.value = '';
    filterCategoryPicker('');
  }
  showCategorySheetSubcategories(false);
  openModal('category-picker-modal');
}

function openEditCategoryDialog(categoryName, type) {
  const cat = _findCategory(categoryName, type);
  if (!cat) return;

  editingCategoryName = categoryName;
  editingCategoryType = _catType(cat);
  newCategoryDialogType = type || cat.type || 'expense';

  const visual = (typeof getCategoryVisual === 'function')
    ? getCategoryVisual(cat, newCategoryDialogType)
    : { iconClass: 'fa-solid fa-shapes', color: '#f59e0b' };

  newCategorySelectedIcon = visual.iconClass || 'fa-solid fa-shapes';
  newCategorySelectedColor = cat.color || visual.color || '#f59e0b';

  const nameInput = document.getElementById('new-cat-name-input');
  const titleEl = document.getElementById('new-cat-dialog-title');
  const searchInput = document.getElementById('new-cat-icon-search');

  if (titleEl) {
    titleEl.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['new_category_edit_title']) || (state.lang === 'el' ? 'Επεξεργασία Κατηγορίας' : 'Edit Category');
  }

  if (searchInput) {
    searchInput.value = '';
    searchInput.placeholder = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['new_category_search_placeholder']) || (state.lang === 'el' ? '🔍 Αναζήτηση (π.χ. καφές, burger, car)...' : '🔍 Search (e.g. coffee, burger, car)...');
  }
  if (nameInput) {
    nameInput.value = getCategoryDisplayName(categoryName);
    nameInput.placeholder = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['new_category_name_placeholder']) || (state.lang === 'el' ? 'Όνομα κατηγορίας' : 'Category name');
  }

  const modal = document.getElementById('category-editor-modal');
  if (modal) {
    modal.querySelectorAll('[data-i18n]').forEach(el => {
      const k = el.getAttribute('data-i18n');
      if (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang][k]) {
        el.textContent = TRANSLATIONS[state.lang][k];
      }
    });
    modal.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
      const k = el.getAttribute('data-i18n-placeholder');
      if (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang][k]) {
        el.placeholder = TRANSLATIONS[state.lang][k];
      }
    });
  }

  renderCategoryIconDialog('all', '');

  const saveBtn = document.querySelector('#category-editor-modal .btn-primary');
  if (saveBtn) saveBtn.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['btn_save']) || (state.lang === 'el' ? 'Αποθήκευση' : 'Save');
  const cancelBtn = document.querySelector('#category-editor-modal .btn-secondary');
  if (cancelBtn) cancelBtn.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['btn_cancel']) || (state.lang === 'el' ? 'Άκυρο' : 'Cancel');

  renderEditCategorySubcategories(categoryName);
  openModal('category-editor-modal');
  if (nameInput) setTimeout(() => nameInput.focus(), 150);
}

function openNewCategoryDialog(type) {
  editingCategoryName = null; // ensure we are in create mode
  newCategoryDialogType = type || (window._categoryManagerType || 'expense');
  newCategorySelectedIcon = newCategoryDialogType === 'income' ? 'fa-solid fa-wallet' : 'fa-solid fa-basket-shopping';
  newCategorySelectedColor = newCategoryDialogType === 'income' ? '#4caf50' : '#f59e0b';

  const nameInput = document.getElementById('new-cat-name-input');
  const titleEl = document.getElementById('new-cat-dialog-title');
  const searchInput = document.getElementById('new-cat-icon-search');

  if (titleEl) {
    titleEl.textContent = newCategoryDialogType === 'income'
      ? ((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['new_category_title_income']) || (state.lang === 'el' ? 'Νέα Κατηγορία Εσόδου' : 'New Income Category'))
      : ((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['new_category_title_expense']) || (state.lang === 'el' ? 'Νέα Κατηγορία Εξόδου' : 'New Expense Category'));
  }

  if (searchInput) {
    searchInput.value = '';
    searchInput.placeholder = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['new_category_search_placeholder']) || (state.lang === 'el' ? '🔍 Αναζήτηση (π.χ. καφές, burger, car)...' : '🔍 Search (e.g. coffee, burger, car)...');
  }
  if (nameInput) {
    nameInput.value = '';
    nameInput.placeholder = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['new_category_name_placeholder']) || (state.lang === 'el' ? 'Όνομα κατηγορίας' : 'Category name');
  }

  const modal = document.getElementById('category-editor-modal');
  if (modal) {
    modal.querySelectorAll('[data-i18n]').forEach(el => {
      const k = el.getAttribute('data-i18n');
      if (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang][k]) {
        el.textContent = TRANSLATIONS[state.lang][k];
      }
    });
    modal.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
      const k = el.getAttribute('data-i18n-placeholder');
      if (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang][k]) {
        el.placeholder = TRANSLATIONS[state.lang][k];
      }
    });
  }

  renderCategoryIconDialog('all', '');

  const saveBtn = document.querySelector('#category-editor-modal .btn-primary');
  if (saveBtn) {
    saveBtn.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['btn_save']) || (state.lang === 'el' ? 'Αποθήκευση' : 'Save');
  }
  const cancelBtn = document.querySelector('#category-editor-modal .btn-secondary');
  if (cancelBtn) {
    cancelBtn.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['btn_cancel']) || (state.lang === 'el' ? 'Άκυρο' : 'Cancel');
  }

  renderEditCategorySubcategories(null);
  openModal('category-editor-modal');
  if (nameInput) setTimeout(() => nameInput.focus(), 150);
}

function closeNewCategoryDialog() {
  closeModal('category-editor-modal');
  newCategoryDialogType = 'expense';
  newCategorySelectedIcon = 'fa-solid fa-basket-shopping';
  newCategorySelectedColor = '#f59e0b';
  editingCategoryName = null;
  editingCategoryType = null;
  renderEditCategorySubcategories(null);
}

// ═══════════════════════════════════════════════════════════════════════
// Vector Category Icon Dialog – renders library tabs, color palette,
// icon grid, and live preview inside the #category-editor-modal.
// ═══════════════════════════════════════════════════════════════════════

const NEON_BADGE_COLORS = [
  '#f59e0b', '#ef5350', '#ec407a', '#ab47bc', '#7c6af7',
  '#5c6bc0', '#42a5f5', '#26c6da', '#26a69a', '#66bb6a',
  '#8bc34a', '#4caf50', '#ff7043', '#78909c', '#8d6e63'
];

function renderCategoryIconDialog(libraryFilter, searchQuery) {
  const tabsContainer = document.getElementById('new-cat-library-tabs');
  const grid = document.getElementById('new-cat-emoji-grid');
  const colorPalette = document.getElementById('new-cat-color-palette');
  if (!grid) return;

  // ── Library Tabs ──
  if (tabsContainer) {
    tabsContainer.innerHTML = '';
    const lang = state.lang || 'el';
    const libs = (typeof ICON_LIBRARIES !== 'undefined') ? ICON_LIBRARIES : [];
    const allTab = document.createElement('button');
    allTab.type = 'button';
    allTab.textContent = lang === 'el' ? 'Όλα' : 'All';
    allTab.style.cssText = `padding:6px 12px; font-size:11px; font-weight:700; border-radius:8px; cursor:pointer; white-space:nowrap; border:1px solid ${libraryFilter === 'all' ? 'var(--accent)' : 'rgba(255,255,255,0.1)'}; background:${libraryFilter === 'all' ? 'rgba(124,106,247,0.18)' : 'rgba(0,0,0,0.25)'}; color:${libraryFilter === 'all' ? 'var(--accent)' : 'var(--text-secondary)'};`;
    allTab.onclick = () => renderCategoryIconDialog('all', searchQuery || '');
    tabsContainer.appendChild(allTab);

    libs.forEach(lib => {
      const tab = document.createElement('button');
      tab.type = 'button';
      const isActive = libraryFilter === lib.id;
      tab.innerHTML = `<i class="${lib.icon}" style="margin-right:4px;"></i>${lang === 'el' ? lib.labelEl : lib.labelEn}`;
      tab.style.cssText = `padding:6px 12px; font-size:11px; font-weight:600; border-radius:8px; cursor:pointer; white-space:nowrap; border:1px solid ${isActive ? 'var(--accent)' : 'rgba(255,255,255,0.1)'}; background:${isActive ? 'rgba(124,106,247,0.18)' : 'rgba(0,0,0,0.25)'}; color:${isActive ? 'var(--accent)' : 'var(--text-secondary)'};`;
      tab.onclick = () => renderCategoryIconDialog(lib.id, searchQuery || '');
      tabsContainer.appendChild(tab);
    });
  }

  // ── Color Palette ──
  if (colorPalette && colorPalette.children.length === 0) {
    NEON_BADGE_COLORS.forEach(hex => {
      const swatch = document.createElement('div');
      const isSelected = hex === newCategorySelectedColor;
      swatch.style.cssText = `width:28px; height:28px; min-width:28px; border-radius:50%; background:${hex}; cursor:pointer; border:2.5px solid ${isSelected ? 'white' : 'transparent'}; box-shadow:${isSelected ? '0 0 0 2px var(--accent)' : 'none'}; transition:all 0.15s;`;
      swatch.onclick = () => {
        newCategorySelectedColor = hex;
        colorPalette.querySelectorAll('div').forEach(s => {
          s.style.border = '2.5px solid transparent';
          s.style.boxShadow = 'none';
        });
        swatch.style.border = '2.5px solid white';
        swatch.style.boxShadow = '0 0 0 2px var(--accent)';
        updateNewCategoryLivePreview();
      };
      colorPalette.appendChild(swatch);
    });
  }

  // ── Icon Grid ──
  grid.innerHTML = '';
  const searchFn = (typeof searchCategoryIcons === 'function') ? searchCategoryIcons : null;
  const registry = (typeof CATEGORY_ICON_REGISTRY !== 'undefined') ? CATEGORY_ICON_REGISTRY : [];
  let icons;
  if (searchFn) {
    icons = searchFn(searchQuery || '', libraryFilter || 'all');
  } else {
    icons = registry.filter(item => {
      if (libraryFilter && libraryFilter !== 'all' && item.library !== libraryFilter) return false;
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        return item.id.includes(q) || (item.keywords && item.keywords.some(kw => kw.toLowerCase().includes(q)));
      }
      return true;
    });
  }

  if (icons.length === 0) {
    grid.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:16px; color:var(--text-muted); font-size:12px;">${state.lang === 'el' ? 'Δε βρέθηκαν εικονίδια' : 'No icons found'}</div>`;
    return;
  }

  icons.forEach(item => {
    const btn = document.createElement('div');
    const isSelected = item.icon === newCategorySelectedIcon;
    btn.style.cssText = `display:flex; align-items:center; justify-content:center; width:46px; height:46px; border-radius:9px; cursor:pointer; transition:all 0.15s; font-size:22px; color:${isSelected ? newCategorySelectedColor : 'var(--text-secondary)'}; border:2px solid ${isSelected ? newCategorySelectedColor : 'transparent'}; background:${isSelected ? 'rgba(124,106,247,0.12)' : 'transparent'};`;
    btn.innerHTML = (typeof renderIconGlyph === 'function')
      ? renderIconGlyph(item.icon, '', 'style="pointer-events:none;"')
      : (String(item.icon).startsWith('fa-') ? `<i class="${item.icon}"></i>` : `<span>${item.icon}</span>`);
    btn.title = item.id;
    btn.onclick = () => {
      newCategorySelectedIcon = item.icon;
      grid.querySelectorAll('div').forEach(d => {
        d.style.border = '2px solid transparent';
        d.style.background = 'transparent';
        d.style.color = 'var(--text-secondary)';
      });
      btn.style.border = `2px solid ${newCategorySelectedColor}`;
      btn.style.background = 'rgba(124,106,247,0.12)';
      btn.style.color = newCategorySelectedColor;
      updateNewCategoryLivePreview();
    };
    grid.appendChild(btn);
  });

  updateNewCategoryLivePreview();
}

function handleCategoryIconSearch(value) {
  const tabsContainer = document.getElementById('new-cat-library-tabs');
  // Determine currently active library tab
  let activeLib = 'all';
  if (tabsContainer) {
    const activeBtn = tabsContainer.querySelector('button[style*="accent"]');
    if (activeBtn) {
      const libs = (typeof ICON_LIBRARIES !== 'undefined') ? ICON_LIBRARIES : [];
      const btnText = activeBtn.textContent.trim();
      const match = libs.find(l => l.labelEl === btnText || l.labelEn === btnText);
      if (match) activeLib = match.id;
    }
  }
  renderCategoryIconDialog(activeLib, value || '');
}

function updateNewCategoryLivePreview() {
  const previewContainer = document.getElementById('new-cat-preview-icon-container');
  const previewName = document.getElementById('new-cat-preview-name');
  const previewType = document.getElementById('new-cat-preview-type');
  const nameInput = document.getElementById('new-cat-name-input');

  if (previewContainer) {
    const color = newCategorySelectedColor || '#f59e0b';
    const iconClass = newCategorySelectedIcon || 'fa-solid fa-basket-shopping';
    const hexToRgbaFn = (typeof hexToRgba === 'function') ? hexToRgba : (h, a) => `rgba(120,144,156,${a})`;
    const bgGlow = hexToRgbaFn(color, 0.15);
    const borderGlow = hexToRgbaFn(color, 0.28);
    previewContainer.innerHTML = `<div class="cat-vector-badge" style="width:44px; height:44px; min-width:44px; border-radius:12px; background:${bgGlow}; border:1px solid ${borderGlow}; color:${color}; display:inline-flex; align-items:center; justify-content:center; font-size:22px;">${(typeof renderIconGlyph === 'function') ? renderIconGlyph(iconClass) : (String(iconClass).startsWith('fa-') ? `<i class="${iconClass}"></i>` : `<span>${iconClass}</span>`)}</div>`;
  }

  if (previewName && nameInput) {
    const val = nameInput.value.trim();
    previewName.textContent = val || ((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['new_category_name_placeholder']) || (state.lang === 'el' ? 'Όνομα κατηγορίας' : 'Category name'));
  }

  if (previewType) {
    const label = newCategoryDialogType === 'income'
      ? ((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['new_category_preview_type_income']) || (state.lang === 'el' ? 'Κατηγορία Εσόδου' : 'Income Category'))
      : ((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['new_category_preview_type_expense']) || (state.lang === 'el' ? 'Κατηγορία Εξόδου' : 'Expense Category'));
    previewType.textContent = editingCategoryName
      ? ((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['btn_edit']) || (state.lang === 'el' ? 'Επεξεργασία' : 'Editing'))
      : label;
  }
}

function renderEditCategorySubcategories(categoryName) {
  const section = document.getElementById('edit-cat-subcategories-section');
  if (!section) return;

  if (!categoryName) {
    section.style.display = 'none';
    return;
  }

  section.style.display = 'flex';
  section.innerHTML = '';

  const lang = state.lang || 'el';
  const stats = (typeof getSubcategoriesStatsForCategory === 'function')
    ? getSubcategoriesStatsForCategory(categoryName)
    : {};
  const subcatKeys = Object.keys(stats);

  // Header
  const header = document.createElement('div');
  header.style.cssText = 'display:flex; align-items:center; justify-content:space-between;';
  header.innerHTML = `
    <label style="font-size:11px; color:var(--text-muted); font-weight:600; text-transform:uppercase; letter-spacing:0.5px;">
      ${lang === 'el' ? 'Υποκατηγορίες' : 'Subcategories'}
      <span style="color:var(--accent); font-weight:800; margin-left:4px;">${subcatKeys.length > 0 ? `(${subcatKeys.length})` : ''}</span>
    </label>
  `;
  section.appendChild(header);

  if (subcatKeys.length === 0) {
    const empty = document.createElement('div');
    empty.style.cssText = 'font-size:12.5px; color:var(--text-muted); padding:16px 12px; text-align:center; line-height:1.5; background:rgba(0,0,0,0.1); border:1px solid rgba(255,255,255,0.04); border-radius:10px;';
    empty.innerHTML = lang === 'el'
      ? 'Δεν υπάρχουν ακόμη υποκατηγορίες.<br><span style="font-size:11px; opacity:0.8;">Οι υποκατηγορίες δημιουργούνται αυτόματα όταν καταχωρείς συναλλαγές.</span>'
      : 'No subcategories yet.<br><span style="font-size:11px; opacity:0.8;">Subcategories are created automatically when you record transactions.</span>';
    section.appendChild(empty);
    return;
  }

  const sortedSubs = subcatKeys.sort((a, b) => {
    const diff = stats[b].count - stats[a].count;
    if (diff !== 0) return diff;
    return a.localeCompare(b);
  });

  sortedSubs.forEach(sub => {
    const item = document.createElement('div');
    item.style.cssText = 'display:flex; align-items:center; justify-content:space-between; padding:8px 12px; background:rgba(255,255,255,0.02); border:1px solid rgba(255,255,255,0.04); border-radius:10px; font-size:13px; color:var(--text-secondary); transition: background 0.2s;';

    const count = stats[sub].count;
    const lastUsed = stats[sub].lastUsedDate;
    let lastUsedStr = '';
    if (lastUsed) {
      const parts = lastUsed.split('-');
      if (parts.length === 3) {
        lastUsedStr = lang === 'el'
          ? ` • Τελ. χρήση: ${parts[2]}/${parts[1]}/${parts[0]}`
          : ` • Last used: ${parts[2]}/${parts[1]}/${parts[0]}`;
      }
    }

    const txLabel = lang === 'el'
      ? (count === 1 ? 'συναλλαγή' : 'συναλλαγές')
      : (count === 1 ? 'transaction' : 'transactions');

    item.innerHTML = `
      <div style="display:flex; flex-direction:column; flex:1; overflow:hidden; margin-right:8px;">
        <span style="font-weight:600; color:var(--text-primary); text-overflow:ellipsis; overflow:hidden; white-space:nowrap;">${_escHtml(sub)}</span>
        <span style="font-size:11px; color:var(--text-muted); margin-top:2px;">${count} ${txLabel}${lastUsedStr}</span>
      </div>
      <div style="display:flex; gap:8px; align-items:center;">
        <button type="button" class="icon-btn edit-sub-btn" style="color:var(--text-muted); cursor:pointer; font-size:12.5px; background:none; border:none; padding:6px; transition:color 0.2s;"><i class="fa-solid fa-pen"></i></button>
        <button type="button" class="icon-btn delete-sub-btn" style="color:var(--red-negative, #ff4a4a); cursor:pointer; font-size:12.5px; background:none; border:none; padding:6px; transition:color 0.2s;"><i class="fa-solid fa-trash-can"></i></button>
      </div>
    `;

    item.querySelector('.edit-sub-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      item.innerHTML = `
        <div style="display:flex; align-items:center; gap:8px; flex:1; margin-right:8px;">
          <input type="text" class="rename-sub-input" value="${_escHtml(sub)}" style="flex:1; padding:6px 10px; font-size:13px; border-radius:8px; background:rgba(0,0,0,0.35); border:1px solid var(--accent, #7c6af7); color:var(--text-primary); outline:none; font-family:'Outfit',sans-serif;">
        </div>
        <div style="display:flex; gap:8px; align-items:center;">
          <button type="button" class="icon-btn save-rename-btn" style="color:var(--accent, #7c6af7); cursor:pointer; font-size:13px; background:none; border:none; padding:6px;"><i class="fa-solid fa-check"></i></button>
          <button type="button" class="icon-btn cancel-rename-btn" style="color:var(--text-muted); cursor:pointer; font-size:13px; background:none; border:none; padding:6px;"><i class="fa-solid fa-xmark"></i></button>
        </div>
      `;

      const input = item.querySelector('.rename-sub-input');
      if (input) {
        input.focus();
        input.addEventListener('keydown', (evt) => {
          if (evt.key === 'Enter') {
            evt.preventDefault();
            item.querySelector('.save-rename-btn').click();
          }
        });
      }

      item.querySelector('.save-rename-btn').addEventListener('click', async (evt) => {
        evt.stopPropagation();
        const newName = input.value.trim();
        if (newName === '') {
          showSyncToast(lang === 'el' ? '⚠️ Το όνομα δεν μπορεί να είναι κενό!' : '⚠️ Name cannot be empty!', 2500);
          return;
        }
        if (/^[ \-_\.\*]+$/.test(newName)) {
          showSyncToast(lang === 'el' ? '⚠️ Μη έγκυρο όνομα υποκατηγορίας!' : '⚠️ Invalid subcategory name!', 2500);
          return;
        }
        if (newName === sub) {
          renderEditCategorySubcategories(categoryName);
          return;
        }
        if (stats[newName]) {
          const confirmTitle = lang === 'el' ? 'Συγχώνευση Υποκατηγοριών' : 'Merge Subcategories';
          const confirmMsg = lang === 'el'
            ? `Η υποκατηγορία "${_escHtml(newName)}" υπάρχει ήδη. Θέλετε να συγχωνεύσετε όλες τις συναλλαγές της "${_escHtml(sub)}" στην "${_escHtml(newName)}";`
            : `Subcategory "${_escHtml(newName)}" already exists. Do you want to merge all transactions from "${_escHtml(sub)}" into "${_escHtml(newName)}"?`;
          const confirmed = await showConfirm(confirmMsg, confirmTitle, '🔀');
          if (!confirmed) return;
        }
        await renameSubcategoryGlobally(categoryName, sub, newName);
        renderEditCategorySubcategories(categoryName);
      });

      item.querySelector('.cancel-rename-btn').addEventListener('click', (evt) => {
        evt.stopPropagation();
        renderEditCategorySubcategories(categoryName);
      });
    });

    item.querySelector('.delete-sub-btn').addEventListener('click', async (e) => {
      e.stopPropagation();
      const confirmTitle = lang === 'el' ? 'Διαγραφή Υποκατηγορίας' : 'Delete Subcategory';
      const confirmMsg = lang === 'el'
        ? `Είστε σίγουροι ότι θέλετε να διαγράψετε την υποκατηγορία "${_escHtml(sub)}";\nΘα αφαιρεθεί από όλες τις συναλλαγές.`
        : `Are you sure you want to delete subcategory "${_escHtml(sub)}"?\nIt will be removed from all transactions.`;
      const confirmed = await showConfirm(confirmMsg, confirmTitle, '🗑️');
      if (confirmed) {
        await deleteSubcategoryGlobally(categoryName, sub);
        renderEditCategorySubcategories(categoryName);
      }
    });

    section.appendChild(item);
  });
}

let _categorySaveInFlight = false;

// A rename now waits for the cloud: ignore repeated taps on Save meanwhile.
async function saveNewCategoryFromPicker() {
  if (_categorySaveInFlight) return;
  _categorySaveInFlight = true;
  try {
    return await _saveNewCategoryFromPickerImpl();
  } finally {
    _categorySaveInFlight = false;
  }
}

async function _saveNewCategoryFromPickerImpl() {
  const nameInput = document.getElementById('new-cat-name-input');
  const name = nameInput ? nameInput.value.trim() : '';

  if (!name) {
    window.showAlert(TRANSLATIONS[state.lang]['alert_enter_category_name']);
    return;
  }

  // === EDIT MODE: Update existing category ===
  if (editingCategoryName) {
    const cat = _findCategory(editingCategoryName, editingCategoryType);
    if (!cat) {
      closeNewCategoryDialog();
      return;
    }

    const oldName = cat.name;
    const catType = _catType(cat);
    const currentDisplayName = getCategoryDisplayName(oldName);
    const nameChanged = name !== currentDisplayName;
    const iconChanged = newCategorySelectedIcon !== cat.icon;
    const colorChanged = newCategorySelectedColor !== cat.color;

    if (!nameChanged && !iconChanged && !colorChanged) {
      closeNewCategoryDialog();
      return;
    }

    if (_familyEditBlocked(cat)) {
      _alertFamilyAdminOnly();
      return;
    }

    // Check for name collision with another category (only if name changed)
    if (nameChanged) {
      const collision = state.categories.find(c => c && c !== cat && getCategoryDisplayName(c.name).toLowerCase() === name.toLowerCase() && _catType(c) === catType);
      if (collision) {
        window.showAlert(state.lang === 'el' ? 'Υπάρχει ήδη κατηγορία με αυτό το όνομα!' : 'A category with this name already exists!');
        return;
      }
    }

    // When a same-named category of the OTHER type exists, only this type's
    // transactions belong to the category being renamed.
    const typeStrict = state.categories.some(c => c && c !== cat && c.name === oldName && _catType(c) !== catType);
    const txBelongs = (t) => t && t.category === oldName && (!typeStrict || (t.type || 'expense') === catType);

    if (nameChanged && _isCloudUser()) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        window.showAlert(state.lang === 'el'
          ? 'Η μετονομασία κατηγορίας χρειάζεται σύνδεση στο internet, ώστε να ενημερωθούν μαζί και οι κινήσεις σας σε όλες τις συσκευές. Δεν άλλαξε τίποτα.'
          : 'Renaming a category needs an internet connection so your transactions are updated on every device too. Nothing was changed.');
        return;
      }
      const twins = await _householdTwinRows(cat, catType);
      const ok = await _renameCategoryInCloud(cat, oldName, name, catType, typeStrict, {
        icon: newCategorySelectedIcon,
        color: newCategorySelectedColor
      });
      if (!ok) return;
      await _mergeTwinsIntoRenamed(twins, name, catType, typeStrict);
    }

    const now = new Date().toISOString();
    cat.name = name;
    cat.icon = newCategorySelectedIcon;
    cat.color = newCategorySelectedColor;
    cat.updated_at = now;

    // Update transactions using old name
    let transactionsUpdated = 0;
    if (nameChanged) {
      state.transactions.forEach(t => {
        if (txBelongs(t)) {
          t.category = name;
          transactionsUpdated++;
        }
      });
      if (transactionsUpdated > 0) {
        localStorage.setItem('offline_transactions', JSON.stringify(state.transactions));
      }
      _renameCategoryReferencesLocally(oldName, name, catType);
      // Cloud users: only if the cloud templates were renamed too, so local and
      // cloud never disagree. Local-only users: always.
      if (!_isCloudUser() || _lastRenameTemplatesSynced) {
        _renameCategoryInTemplatesLocally(oldName, name, catType, typeStrict);
      }
    }

    saveCategoriesToStorage();

    // Cloud sync for icon/colour-only edits (a rename was already written to
    // the cloud, together with icon/colour, before the local change above).
    if (!nameChanged && _isCloudUser()) {
      try {
        state.supabaseClient.from('categories').update({
          icon: cat.icon,
          color: cat.color,
          updated_at: now
        }).eq('id', cat.id)
          .then(({ error }) => { if (error) console.warn('Cloud category update warning:', error); });
      } catch (e) {
        console.warn('Cloud category edit sync failed:', e);
      }
    }

    closeNewCategoryDialog();
    updateCategoryDropdowns(newCategoryDialogType, true);
    if (typeof renderCategoryManagerList === 'function') {
      renderCategoryManagerList();
    }
    updateUI();
    showSyncToast(state.lang === 'el' ? '✓ Κατηγορία ενημερώθηκε' : '✓ Category updated', 2000);
    return;
  }

  // === CREATE MODE: New category ===
  // Check for duplicate
  // Same type and same name once emoji, accents and case are ignored:
  // 'ΥΓΕΙΑ' is the existing '❤️ ΥΓΕΙΑ', not a new category.
  const idKeyFn = (typeof window !== 'undefined' && typeof window.categoryIdentityKey === 'function') ? window.categoryIdentityKey : null;
  const newType = newCategoryDialogType || 'expense';
  const exists = state.categories.find(c => {
    if (!c || !c.name) return false;
    if (idKeyFn) return idKeyFn(c.name, c.type) === idKeyFn(name, newType);
    return c.name.toUpperCase() === name.toUpperCase();
  });
  if (exists) {
    window.showAlert(TRANSLATIONS[state.lang]['alert_category_exists']);
    return;
  }

  // Create new category
  const now = new Date().toISOString();
  const newCategory = {
    id: typeof generateUUID === 'function' ? generateUUID() : crypto.randomUUID(),
    name: name,
    type: newCategoryDialogType,
    icon: newCategorySelectedIcon,
    color: newCategorySelectedColor,
    user_id: state.currentUser ? state.currentUser.id : null,
    family_id: state.userProfile ? state.userProfile.family_id : null,
    created_at: now,
    updated_at: now
  };

  state.categories.push(newCategory);
  saveCategoriesToStorage();

  // Clear any previous deletion tombstone for this category
  const remCatTombFn = (typeof removeDeletedCategoryTombstone === 'function')
    ? removeDeletedCategoryTombstone
    : ((typeof window !== 'undefined' && typeof window.removeDeletedCategoryTombstone === 'function')
      ? window.removeDeletedCategoryTombstone
      : null);
  if (remCatTombFn) {
    remCatTombFn(name, newCategoryDialogType);
  }

  // Clear cloud tombstone if any existed previously. The delete flow writes the
  // key as "<type>:::<name without emoji/accents/punctuation>" (dataIntegrityService
  // _getCategoryKey); the plain lower-cased key is kept for older tombstones.
  // Even if this request never reaches the server, the re-creation marker set by
  // removeDeletedCategoryTombstone() stops the old tombstone from hiding it again.
  if (state.isSupabaseEnabled && state.supabaseClient && state.currentUser) {
    try {
      const catTypeForKey = newCategoryDialogType || 'expense';
      const keyFn = (typeof getCategoryTombstoneKey === 'function')
        ? getCategoryTombstoneKey
        : ((typeof window !== 'undefined' && typeof window.getCategoryTombstoneKey === 'function') ? window.getCategoryTombstoneKey : null);
      const uuidFn = (typeof getCategoryTombstoneUuid === 'function')
        ? getCategoryTombstoneUuid
        : ((typeof window !== 'undefined' && typeof window.getCategoryTombstoneUuid === 'function') ? window.getCategoryTombstoneUuid : null);
      // sync_tombstones.row_id is a uuid column, so only UUID ids are sent
      // (text keys always failed with 400).
      void keyFn;
      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const uuidIds = [newCategory.id];
      if (uuidFn) uuidIds.push(uuidFn(name, catTypeForKey));
      [uuidIds.filter(id => uuidRe.test(String(id || '')))].filter(b => b.length).forEach(batch => {
        state.supabaseClient
          .from('sync_tombstones')
          .delete()
          .eq('table_name', 'categories')
          .in('row_id', batch)
          .then(() => {}, () => {});
      });
    } catch (_) {}
  }

  // Sync to cloud if enabled. Until the insert is confirmed the category is
  // flagged, so the next sync uploads it if this request fails or is offline.
  if (state.isSupabaseEnabled && state.supabaseClient && state.currentUser) {
    newCategory._pendingUpload = true;
    saveCategoriesToStorage();
    try {
      state.supabaseClient
        .from('categories')
        .insert({
          id: newCategory.id,
          user_id: state.currentUser.id,
          family_id: state.userProfile ? state.userProfile.family_id : null,
          name: newCategory.name,
          type: newCategory.type,
          icon: newCategory.icon,
          color: newCategory.color,
          created_at: newCategory.created_at,
          updated_at: newCategory.updated_at
        })
        .then(({ error }) => {
          if (error) {
            console.warn('Cloud category insert warning:', error);
            return;
          }
          delete newCategory._pendingUpload;
          saveCategoriesToStorage();
        }, () => { /* offline: uploaded by the next sync */ });
    } catch (e) {
      console.warn('Cloud category insert catch:', e);
    }
  }

  // Close dialog
  closeNewCategoryDialog();

  // Refresh grid
  updateCategoryDropdowns(newCategoryDialogType);
  if (typeof renderCategoryManagerList === 'function') {
    renderCategoryManagerList();
  }

  // Auto-select the new category
  document.getElementById('trans-category').value = newCategory.name;
  document.querySelectorAll('.category-picker-item').forEach(item => {
    item.classList.remove('selected');
    if (item.getAttribute('data-category-name') === newCategory.name) {
      item.classList.add('selected');
    }
  });

  updateCategoryDisplay();
  updateSubcategorySuggestions();
  updateSubcategoryRowVisibility();

  // Close the category picker modal
  closeModal('category-picker-modal');
}

function openSubcategoryModal() {
  if (window.autocompleteJustSelected) return;
  const form = document.getElementById('transaction-form');
  if (form && form.getAttribute('data-readonly') === 'true') return;
  if (!document.getElementById('trans-category').value) {
    window.showAlert(TRANSLATIONS[state.lang]['alert_select_category_first']);
    return;
  }
  if (document.getElementById('category-sheet-sub-section')) {
    openCategoryModal();
    showCategorySheetSubcategories(true);
    return;
  }
  updateSubcategorySuggestions();
  openModal('subcategory-picker-modal');
}

  // Window Bindings
  window.updateCategoryDisplay = updateCategoryDisplay;
  window.filterCategoryPicker = filterCategoryPicker;
  window.showCategorySheetSubcategories = showCategorySheetSubcategories;
  window.updateSubcategoryRowVisibility = updateSubcategoryRowVisibility;
  window.setTransactionFormType = setTransactionFormType;
  window.toggleCategoryPickerEditMode = toggleCategoryPickerEditMode;
  window.inlineDeleteCustomCategory = inlineDeleteCustomCategory;
  window.inlineRenameCategory = inlineRenameCategory;
  window.getCustomCategoryOrder = getCustomCategoryOrder;
  window.setCustomCategoryOrder = setCustomCategoryOrder;
  window.getCustomSubcategoryOrder = getCustomSubcategoryOrder;
  window.setCustomSubcategoryOrder = setCustomSubcategoryOrder;
  window.updateCategoryDropdowns = updateCategoryDropdowns;
  window.selectCategory = selectCategory;
  window.selectSubcategory = selectSubcategory;
  window.openCategoryModal = openCategoryModal;
  window.openEditCategoryDialog = openEditCategoryDialog;
  window.openNewCategoryDialog = openNewCategoryDialog;
  window.closeNewCategoryDialog = closeNewCategoryDialog;
  window.renderCategoryIconDialog = renderCategoryIconDialog;
  window.handleCategoryIconSearch = handleCategoryIconSearch;
  window.updateNewCategoryLivePreview = updateNewCategoryLivePreview;
  window.renderEditCategorySubcategories = renderEditCategorySubcategories;
  window.saveNewCategoryFromPicker = saveNewCategoryFromPicker;
  window.openSubcategoryModal = openSubcategoryModal;

  return {
    updateCategoryDisplay: updateCategoryDisplay,
    updateSubcategoryRowVisibility: updateSubcategoryRowVisibility,
    setTransactionFormType: setTransactionFormType,
    toggleCategoryPickerEditMode: toggleCategoryPickerEditMode,
    inlineDeleteCustomCategory: inlineDeleteCustomCategory,
    inlineRenameCategory: inlineRenameCategory,
    getCustomCategoryOrder: getCustomCategoryOrder,
    setCustomCategoryOrder: setCustomCategoryOrder,
    getCustomSubcategoryOrder: getCustomSubcategoryOrder,
    setCustomSubcategoryOrder: setCustomSubcategoryOrder,
    updateCategoryDropdowns: updateCategoryDropdowns,
    selectCategory: selectCategory,
    selectSubcategory: selectSubcategory,
    openCategoryModal: openCategoryModal,
    openEditCategoryDialog: openEditCategoryDialog,
    openNewCategoryDialog: openNewCategoryDialog,
    closeNewCategoryDialog: closeNewCategoryDialog,
    renderCategoryIconDialog: renderCategoryIconDialog,
    handleCategoryIconSearch: handleCategoryIconSearch,
    updateNewCategoryLivePreview: updateNewCategoryLivePreview,
    renderEditCategorySubcategories: renderEditCategorySubcategories,
    saveNewCategoryFromPicker: saveNewCategoryFromPicker,
    openSubcategoryModal: openSubcategoryModal
  };
}));
