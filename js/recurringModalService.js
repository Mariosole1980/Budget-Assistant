/**
 * recurringModalService.js - Recurring Settings Modal Service
 * Handles frequency preset selection, specific months picker,
 * recurring expiration (end date/perpetual), summary calculations,
 * and button state styling in transaction editor.
 *
 * Extracted in Phase 29A Architectural Modularization
 */
(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.RecurringModalService = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  let _customSelectedEndYear = null;

  const GREEK_MONTHS_SHORT = (typeof I18nService !== 'undefined' && I18nService.GREEK_MONTHS_SHORT) ||
    (typeof window !== 'undefined' && window.GREEK_MONTHS_SHORT) ||
    ['Ιαν', 'Φεβ', 'Μαρ', 'Απρ', 'Μαϊ', 'Ιουν', 'Ιουλ', 'Αυγ', 'Σεπ', 'Οκτ', 'Νοε', 'Δεκ'];

  const ENGLISH_MONTHS_SHORT = (typeof I18nService !== 'undefined' && I18nService.ENGLISH_MONTHS_SHORT) ||
    (typeof window !== 'undefined' && window.ENGLISH_MONTHS_SHORT) ||
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function getState() {
    if (typeof window !== 'undefined' && window.state) return window.state;
    if (typeof state !== 'undefined') return state;
    return { lang: 'el' };
  }

  function getTranslations() {
    if (typeof TRANSLATIONS !== 'undefined') return TRANSLATIONS;
    if (typeof window !== 'undefined' && window.TRANSLATIONS) return window.TRANSLATIONS;
    return { el: {}, en: {} };
  }

  function getPendingSettings() {
    if (typeof window !== 'undefined' && window._pendingRecurringSettings) {
      return window._pendingRecurringSettings;
    }
    if (typeof _pendingRecurringSettings !== 'undefined') {
      return _pendingRecurringSettings;
    }
    const defaultSettings = { isActive: false, days: [], months: [], years: [], preset: 'monthly', endType: 'perpetual', endDate: null, endYear: null };
    if (typeof window !== 'undefined') {
      window._pendingRecurringSettings = defaultSettings;
    }
    return defaultSettings;
  }

  function setPendingSettings(settings) {
    if (typeof window !== 'undefined') {
      window._pendingRecurringSettings = settings;
    }
    return settings;
  }

  function openRecurringModal(e) {
    if (e && e.stopPropagation) e.stopPropagation();
    if (typeof document === 'undefined') return;
    const monthsGrid = document.getElementById('recurring-specific-months-grid');
    if (!monthsGrid) return;

    monthsGrid.innerHTML = '';

    const appState = getState();
    const pending = getPendingSettings();

    // Generate 1-12 months grid inside the Specific Months container
    const monthNames = appState.lang === 'en' ? ENGLISH_MONTHS_SHORT : GREEK_MONTHS_SHORT;
    for (let m = 1; m <= 12; m++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'google-picker-btn';
      btn.textContent = monthNames[m - 1];
      if (pending.months && pending.months.includes(m)) {
        btn.classList.add('active');
      }
      btn.onclick = () => {
        toggleRecurringSpecificMonth(m, btn);
      };
      monthsGrid.appendChild(btn);
    }

    // Sync frequency preset and dropdown UI
    const currentPreset = pending.preset || 'monthly';
    const presetInput = document.getElementById('recurring-simple-preset');
    if (presetInput) {
      presetInput.value = currentPreset;
    }

    const lang = appState.lang || 'el';
    const freqLabel = document.getElementById('recurring-frequency-label');
    const icon = document.getElementById('recurring-frequency-icon');
    const meta = {
      daily: { icon: '☀️', el: 'Daily (Καθημερινά)', en: 'Daily' },
      weekly: { icon: '📆', el: 'Weekly (Εβδομαδιαία)', en: 'Weekly' },
      monthly: { icon: '📅', el: 'Monthly (Μηνιαία)', en: 'Monthly' },
      yearly: { icon: '🎆', el: 'Yearly (Ετήσια)', en: 'Yearly' },
      specific_months: { icon: '📌', el: 'Specific Months (Συγκεκριμένοι Μήνες)', en: 'Specific Months' }
    }[currentPreset] || { icon: '📅', el: 'Monthly (Μηνιαία)', en: 'Monthly' };

    if (icon) icon.textContent = meta.icon;
    if (freqLabel) freqLabel.textContent = lang === 'el' ? meta.el : meta.en;

    const options = document.querySelectorAll('#recurring-frequency-options-list .freq-option-item');
    options.forEach(opt => {
      const isSelected = opt.getAttribute('data-value') === currentPreset;
      opt.classList.toggle('selected', isSelected);
      opt.style.background = isSelected ? 'rgba(59, 130, 246, 0.12)' : 'transparent';
      opt.style.border = isSelected ? '1px solid rgba(59, 130, 246, 0.3)' : 'none';
      const check = opt.querySelector('.freq-check-icon');
      if (check) check.style.display = isSelected ? 'block' : 'none';
    });

    const list = document.getElementById('recurring-frequency-options-list');
    const chevron = document.getElementById('recurring-frequency-chevron');
    if (list) list.style.display = 'none';
    if (chevron) chevron.style.transform = 'rotate(0deg)';

    // Show or hide Specific Months container
    const monthsContainer = document.getElementById('recurring-specific-months-container');
    if (monthsContainer) {
      if (currentPreset === 'specific_months') {
        monthsContainer.style.display = 'flex';
      } else {
        monthsContainer.style.display = 'none';
      }
    }

    // Set Expiration UI state
    const btnPerpetual = document.getElementById('recurring-end-type-perpetual');
    const btnInstallments = document.getElementById('recurring-end-type-installments');
    const btnDate = document.getElementById('recurring-end-type-date');
    const installmentsContainer = document.getElementById('recurring-installments-container');
    const dateContainer = document.getElementById('recurring-custom-end-date-container');
    const hiddenInput = document.getElementById('recurring-end-date');
    const dateLabel = document.getElementById('recurring-end-date-label');
    const translations = getTranslations();

    if (!pending.endType || pending.endType === 'perpetual') {
      if (btnPerpetual) btnPerpetual.classList.add('active');
      if (btnInstallments) btnInstallments.classList.remove('active');
      if (btnDate) btnDate.classList.remove('active');
      if (installmentsContainer) installmentsContainer.style.display = 'none';
      if (dateContainer) dateContainer.style.display = 'none';
      if (hiddenInput) hiddenInput.value = '';
      if (dateLabel) dateLabel.textContent = (translations[appState.lang] && translations[appState.lang]['select_date']) || 'Επιλογή ημερομηνίας...';
    } else if (pending.endType === 'installments') {
      if (btnPerpetual) btnPerpetual.classList.remove('active');
      if (btnInstallments) btnInstallments.classList.add('active');
      if (btnDate) btnDate.classList.remove('active');
      if (installmentsContainer) installmentsContainer.style.display = 'flex';
      if (dateContainer) dateContainer.style.display = 'none';

      const count = pending.installmentsCount || 18;
      const input = document.getElementById('recurring-installments-input');
      if (input) input.value = count;

      const pills = document.querySelectorAll('#recurring-installments-pills-row .recurring-preset-chip');
      pills.forEach(p => {
        const val = parseInt(p.getAttribute('data-installments'), 10);
        p.classList.toggle('active', val === count);
      });

      const autoNumCb = document.getElementById('recurring-installments-autonumber');
      if (autoNumCb) autoNumCb.checked = pending.autoNumber !== false;

      updateRecurringInstallmentsBreakdown();
    } else {
      if (btnPerpetual) btnPerpetual.classList.remove('active');
      if (btnInstallments) btnInstallments.classList.remove('active');
      if (btnDate) btnDate.classList.add('active');
      if (installmentsContainer) installmentsContainer.style.display = 'none';
      if (dateContainer) dateContainer.style.display = 'flex';

      if (pending.endDate) {
        if (hiddenInput) hiddenInput.value = pending.endDate;
        if (dateLabel) {
          const parts = pending.endDate.split('-');
          if (parts.length === 3) {
            dateLabel.textContent = `${parts[2]}/${parts[1]}/${parts[0]}`;
          }
        }
      }
    }

    updateRecurringSummary();
    syncRecurringSheetUI(pending.isActive ? (pending.endType === 'installments' ? 'installments' : 'repeat') : 'once');
    if (typeof openModal === 'function') {
      openModal('recurring-picker-modal');
    } else if (typeof window !== 'undefined' && typeof window.openModal === 'function') {
      window.openModal('recurring-picker-modal');
    }
  }

  function toggleRecurringFrequencyList() {
    if (typeof document === 'undefined') return;
    const list = document.getElementById('recurring-frequency-options-list');
    const chevron = document.getElementById('recurring-frequency-chevron');
    if (!list) return;
    const isHidden = list.style.display === 'none' || (typeof getComputedStyle === 'function' && getComputedStyle(list).display === 'none');
    list.style.display = isHidden ? 'flex' : 'none';
    if (chevron) {
      chevron.style.transform = isHidden ? 'rotate(180deg)' : 'rotate(0deg)';
    }
  }

  function selectRecurringFrequencyOption(val) {
    const pending = getPendingSettings();
    pending.preset = val;
    if (typeof document === 'undefined') return;
    const input = document.getElementById('recurring-simple-preset');
    if (input) input.value = val;

    const appState = getState();
    const lang = appState.lang || 'el';
    const label = document.getElementById('recurring-frequency-label');
    const icon = document.getElementById('recurring-frequency-icon');

    const meta = {
      daily: { icon: '☀️', el: 'Daily (Καθημερινά)', en: 'Daily' },
      weekly: { icon: '📆', el: 'Weekly (Εβδομαδιαία)', en: 'Weekly' },
      monthly: { icon: '📅', el: 'Monthly (Μηνιαία)', en: 'Monthly' },
      yearly: { icon: '🎆', el: 'Yearly (Ετήσια)', en: 'Yearly' },
      specific_months: { icon: '📌', el: 'Specific Months (Συγκεκριμένοι Μήνες)', en: 'Specific Months' }
    }[val] || { icon: '📅', el: 'Monthly (Μηνιαία)', en: 'Monthly' };

    if (icon) icon.textContent = meta.icon;
    if (label) label.textContent = lang === 'el' ? meta.el : meta.en;

    const options = document.querySelectorAll('#recurring-frequency-options-list .freq-option-item');
    options.forEach(opt => {
      const isSelected = opt.getAttribute('data-value') === val;
      opt.classList.toggle('selected', isSelected);
      opt.style.background = isSelected ? 'rgba(59, 130, 246, 0.12)' : 'transparent';
      opt.style.border = isSelected ? '1px solid rgba(59, 130, 246, 0.3)' : 'none';
      const check = opt.querySelector('.freq-check-icon');
      if (check) check.style.display = isSelected ? 'block' : 'none';
    });

    const monthsContainer = document.getElementById('recurring-specific-months-container');
    if (monthsContainer) {
      if (val === 'specific_months') {
        monthsContainer.style.display = 'flex';
        if (!pending.months || pending.months.length === 0) {
          const transDateVal = document.getElementById('trans-date')?.value;
          const currentMonth = transDateVal ? new Date(transDateVal).getMonth() + 1 : new Date().getMonth() + 1;
          pending.months = [currentMonth];
          openRecurringModal();
          return;
        }
      } else {
        monthsContainer.style.display = 'none';
      }
    }

    const list = document.getElementById('recurring-frequency-options-list');
    const chevron = document.getElementById('recurring-frequency-chevron');
    if (list) list.style.display = 'none';
    if (chevron) chevron.style.transform = 'rotate(0deg)';

    syncFrequencyChips(val);
    updateRecurringSummary();
  }

  function onSimplePresetChange() {
    if (typeof document === 'undefined') return;
    const select = document.getElementById('recurring-simple-preset');
    if (!select) return;
    const val = select.value;
    const pending = getPendingSettings();
    pending.preset = val;

    const monthsContainer = document.getElementById('recurring-specific-months-container');
    if (monthsContainer) {
      if (val === 'specific_months') {
        monthsContainer.style.display = 'flex';
        // If specific_months is selected and no months are selected yet, default to current transaction month
        if (!pending.months || pending.months.length === 0) {
          const transDateVal = document.getElementById('trans-date')?.value;
          const currentMonth = transDateVal ? new Date(transDateVal).getMonth() + 1 : new Date().getMonth() + 1;
          pending.months = [currentMonth];
          openRecurringModal(); // re-render grid
        }
      } else {
        monthsContainer.style.display = 'none';
      }
    }
    updateRecurringSummary();
  }

  function toggleRecurringSpecificMonth(month, element) {
    const pending = getPendingSettings();
    if (!pending.months) {
      pending.months = [];
    }
    const idx = pending.months.indexOf(month);
    if (idx > -1) {
      if (pending.months.length > 1) {
        pending.months.splice(idx, 1);
        if (element && element.classList) element.classList.remove('active');
      }
    } else {
      pending.months.push(month);
      if (element && element.classList) element.classList.add('active');
    }
    updateRecurringSummary();
  }

  function computeInstallmentEndDate(startDateStr, installmentsCount) {
    const parts = String(startDateStr || '').split('T')[0].split(' ')[0].split('-');
    let y = parseInt(parts[0], 10);
    let m = parseInt(parts[1], 10) - 1;
    let d = parseInt(parts[2], 10);
    if (isNaN(y) || isNaN(m) || isNaN(d)) {
      const now = new Date();
      y = now.getFullYear();
      m = now.getMonth();
      d = now.getDate();
    }
    const count = Math.max(1, parseInt(installmentsCount, 10) || 1);
    const targetDate = new Date(y, m + (count - 1), 1);
    const targetYear = targetDate.getFullYear();
    const targetMonth = targetDate.getMonth();
    const lastDayOfTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
    const finalDay = Math.min(d, lastDayOfTargetMonth);

    const yyyy = targetYear;
    const mm = String(targetMonth + 1).padStart(2, '0');
    const dd = String(finalDay).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function selectInstallmentPreset(n) {
    const pending = getPendingSettings();
    pending.installmentsCount = n;
    if (typeof document !== 'undefined') {
      const input = document.getElementById('recurring-installments-input');
      if (input) input.value = n;

      const pills = document.querySelectorAll('#recurring-installments-pills-row .recurring-preset-chip');
      pills.forEach(p => {
        const val = parseInt(p.getAttribute('data-installments'), 10);
        p.classList.toggle('active', val === n);
      });

      const transDate = document.getElementById('trans-date')?.value || new Date().toISOString().split('T')[0];
      pending.endDate = computeInstallmentEndDate(transDate, n);
      updateRecurringInstallmentsBreakdown();
      updateRecurringSummary();
    }
  }

  function onInstallmentCountInput(val) {
    const pending = getPendingSettings();
    let n = parseInt(val, 10);
    if (isNaN(n) || n < 1) n = 1;
    if (n > 120) n = 120;
    pending.installmentsCount = n;

    if (typeof document !== 'undefined') {
      const pills = document.querySelectorAll('#recurring-installments-pills-row .recurring-preset-chip');
      pills.forEach(p => {
        const pVal = parseInt(p.getAttribute('data-installments'), 10);
        p.classList.toggle('active', pVal === n);
      });

      const transDate = document.getElementById('trans-date')?.value || new Date().toISOString().split('T')[0];
      pending.endDate = computeInstallmentEndDate(transDate, n);
      updateRecurringInstallmentsBreakdown();
      updateRecurringSummary();
    }
  }

  function stepInstallmentCount(delta) {
    if (typeof document === 'undefined') return;
    const input = document.getElementById('recurring-installments-input');
    if (!input) return;
    let current = parseInt(input.value, 10) || 18;
    current = Math.max(1, Math.min(120, current + delta));
    input.value = current;
    onInstallmentCountInput(current);
  }

  function toggleInstallmentAutoNumber(checked) {
    const pending = getPendingSettings();
    pending.autoNumber = checked;
    updateRecurringSummary();
  }

  function updateRecurringInstallmentsBreakdown() {
    if (typeof document === 'undefined') return;
    const pending = getPendingSettings();
    const count = pending.installmentsCount || parseInt(document.getElementById('recurring-installments-input')?.value, 10) || 18;
    const amountVal = parseFloat(String(document.getElementById('trans-amount')?.value || '0').replace(',', '.')) || 0;
    const transDateVal = document.getElementById('trans-date')?.value || new Date().toISOString().split('T')[0];

    const endDate = computeInstallmentEndDate(transDateVal, count);
    pending.endDate = endDate;

    const appState = getState();
    const lang = appState.lang || 'el';

    const getSymbol = (typeof CurrencyService !== 'undefined' && CurrencyService.getSymbol)
      ? CurrencyService.getSymbol
      : () => '€';
    const curr = (typeof getTransactionCurrency === 'function' ? getTransactionCurrency() : 'EUR');
    const sym = getSymbol(curr);

    const fmtMoney = (amt) => {
      return (amt || 0).toLocaleString(lang === 'el' ? 'el-GR' : 'en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }) + ' ' + sym;
    };

    const monthlyEl = document.getElementById('recurring-inst-breakdown-monthly');
    const totalEl = document.getElementById('recurring-inst-breakdown-total');
    const schedEl = document.getElementById('recurring-inst-breakdown-schedule');

    if (monthlyEl) monthlyEl.textContent = fmtMoney(amountVal);
    if (totalEl) totalEl.textContent = fmtMoney(amountVal * count);

    const fmtDate = (dStr) => {
      if (!dStr) return '';
      // trans-date is a datetime ("2026-11-16T23:15") — drop the time part first.
      const parts = String(dStr).split('T')[0].split(' ')[0].split('-');
      return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : dStr;
    };

    if (schedEl) {
      schedEl.textContent = `${fmtDate(transDateVal)} (1/${count}) ➔ ${fmtDate(endDate)} (${count}/${count})`;
    }
  }

  function selectRecurringEndType(type) {
    const pending = getPendingSettings();
    if (typeof document === 'undefined') return;
    const btnPerpetual = document.getElementById('recurring-end-type-perpetual');
    const btnInstallments = document.getElementById('recurring-end-type-installments');
    const btnDate = document.getElementById('recurring-end-type-date');
    const installmentsContainer = document.getElementById('recurring-installments-container');
    const dateContainer = document.getElementById('recurring-custom-end-date-container');

    if (btnPerpetual && btnPerpetual.classList) btnPerpetual.classList.toggle('active', type === 'perpetual');
    if (btnInstallments && btnInstallments.classList) btnInstallments.classList.toggle('active', type === 'installments');
    if (btnDate && btnDate.classList) btnDate.classList.toggle('active', type === 'date');

    if (type === 'perpetual') {
      if (installmentsContainer) installmentsContainer.style.display = 'none';
      if (dateContainer) dateContainer.style.display = 'none';
      pending.endType = 'perpetual';
      pending.endDate = null;
      pending.endYear = null;
      pending.installmentsCount = null;
    } else if (type === 'installments') {
      if (installmentsContainer) installmentsContainer.style.display = 'flex';
      if (dateContainer) dateContainer.style.display = 'none';
      pending.endType = 'installments';
      pending.preset = 'monthly';
      const presetInput = document.getElementById('recurring-simple-preset');
      if (presetInput) presetInput.value = 'monthly';
      selectRecurringFrequencyOption('monthly');

      const countInput = document.getElementById('recurring-installments-input');
      const count = (countInput && parseInt(countInput.value, 10)) || pending.installmentsCount || 18;
      pending.installmentsCount = count;
      if (countInput) countInput.value = count;

      const transDate = document.getElementById('trans-date')?.value || new Date().toISOString().split('T')[0];
      pending.endDate = computeInstallmentEndDate(transDate, count);
      updateRecurringInstallmentsBreakdown();
    } else {
      if (installmentsContainer) installmentsContainer.style.display = 'none';
      if (dateContainer) dateContainer.style.display = 'flex';
      pending.endType = 'date';
      pending.installmentsCount = null;

      // Default to end of current year if no end date selected
      if (!pending.endDate) {
        const today = new Date();
        const endOfYear = new Date(today.getFullYear(), 11, 31);
        const yyyy = endOfYear.getFullYear();
        const mm = String(endOfYear.getMonth() + 1).padStart(2, '0');
        const dd = String(endOfYear.getDate()).padStart(2, '0');
        const formatted = `${yyyy}-${mm}-${dd}`;

        const hiddenInput = document.getElementById('recurring-end-date');
        if (hiddenInput) hiddenInput.value = formatted;

        const label = document.getElementById('recurring-end-date-label');
        if (label) {
          label.textContent = `${dd}/${mm}/${yyyy}`;
        }
        pending.endDate = formatted;
      }
    }
    updateRecurringSummary();
  }

  function updateRecurringSummary() {
    if (typeof document === 'undefined') return;
    const summaryText = document.getElementById('recurring-summary-text');
    if (!summaryText) return;

    const appState = getState();
    const lang = appState.lang || 'el';
    const pending = getPendingSettings();
    const preset = pending.preset || 'monthly';
    const endType = pending.endType || 'perpetual';
    const endDate = pending.endDate;

    if (endType === 'installments') {
      const count = pending.installmentsCount || 18;
      const fmtEnd = endDate ? endDate.split('-').reverse().join('/') : '';
      summaryText.textContent = lang === 'el'
        ? `Θα δημιουργηθούν: ${count} μηνιαίες δόσεις (1/${count} έως ${count}/${count}) μέχρι ${fmtEnd}`
        : `Will be created: ${count} monthly installments (1/${count} to ${count}/${count}) until ${fmtEnd}`;
      return;
    }

    let freqPart = '';
    if (lang === 'el') {
      if (preset === 'daily') freqPart = 'Καθημερινά';
      else if (preset === 'weekly') freqPart = 'Κάθε εβδομάδα';
      else if (preset === 'monthly') freqPart = 'Κάθε μήνα';
      else if (preset === 'yearly') freqPart = 'Κάθε χρόνο';
      else if (preset === 'specific_months') {
        const shortMonths = pending.months || [];
        const monthNames = GREEK_MONTHS_SHORT;
        const selectedNames = shortMonths.sort((a, b) => a - b).map(m => monthNames[m - 1]).join(', ');
        freqPart = selectedNames ? `Στους μήνες (${selectedNames})` : 'Επιλεγμένους μήνες';
      } else {
        freqPart = 'Προσαρμοσμένα';
      }
    } else {
      if (preset === 'daily') freqPart = 'Daily';
      else if (preset === 'weekly') freqPart = 'Weekly';
      else if (preset === 'monthly') freqPart = 'Monthly';
      else if (preset === 'yearly') freqPart = 'Yearly';
      else if (preset === 'specific_months') {
        const shortMonths = pending.months || [];
        const monthNames = ENGLISH_MONTHS_SHORT;
        const selectedNames = shortMonths.sort((a, b) => a - b).map(m => monthNames[m - 1]).join(', ');
        freqPart = selectedNames ? `In months (${selectedNames})` : 'Selected months';
      } else {
        freqPart = 'Custom';
      }
    }

    let endPart = '';
    if (lang === 'el') {
      if (endType === 'perpetual') {
        endPart = 'για πάντα';
      } else if (endDate) {
        const parts = endDate.split('-');
        if (parts.length === 3) {
          endPart = `μέχρι τις ${parts[2]}/${parts[1]}/${parts[0]}`;
        } else {
          endPart = `μέχρι ${endDate}`;
        }
      } else {
        endPart = 'για πάντα';
      }
    } else {
      if (endType === 'perpetual') {
        endPart = 'forever';
      } else if (endDate) {
        const parts = endDate.split('-');
        if (parts.length === 3) {
          endPart = `until ${parts[2]}/${parts[1]}/${parts[0]}`;
        } else {
          endPart = `until ${endDate}`;
        }
      } else {
        endPart = 'forever';
      }
    }

    summaryText.textContent = lang === 'el'
      ? `Θα δημιουργούνται: ${freqPart} ${endPart}`
      : `Will be created: ${freqPart} ${endPart}`;
  }

  function clearRecurringSettings(shouldCloseModal = true) {
    const pending = getPendingSettings();
    pending.isActive = false;
    pending.days = [];
    pending.months = [];
    pending.years = [];
    pending.preset = 'monthly';
    pending.endType = 'perpetual';
    pending.endDate = null;
    pending.endYear = null;
    pending.installmentsCount = null;
    pending.autoNumber = true;
    delete pending.templateId;

    if (typeof document !== 'undefined') {
      const select = document.getElementById('recurring-simple-preset');
      if (select) {
        select.value = 'monthly';
      }

      const monthsContainer = document.getElementById('recurring-specific-months-container');
      if (monthsContainer) monthsContainer.style.display = 'none';

      selectRecurringEndType('perpetual');
      resetRepInstButton();

      if (shouldCloseModal) {
        if (typeof closeModal === 'function') {
          closeModal('recurring-picker-modal');
        } else if (typeof window !== 'undefined' && typeof window.closeModal === 'function') {
          window.closeModal('recurring-picker-modal');
        }
      }
    }
  }

  function saveRecurringSettings() {
    const pending = getPendingSettings();
    pending.isActive = true;
    const appState = getState();
    const lang = appState.lang || 'el';

    if (typeof document !== 'undefined') {
      if (pending.endType === 'installments') {
        const countInput = document.getElementById('recurring-installments-input');
        const count = (countInput && parseInt(countInput.value, 10)) || pending.installmentsCount || 18;
        pending.installmentsCount = count;
        const autoNumCb = document.getElementById('recurring-installments-autonumber');
        pending.autoNumber = autoNumCb ? autoNumCb.checked : true;
        pending.preset = 'monthly';
        const transDate = document.getElementById('trans-date')?.value || new Date().toISOString().split('T')[0];
        pending.endDate = computeInstallmentEndDate(transDate, count);
      } else if (pending.endType === 'date') {
        const hiddenInput = document.getElementById('recurring-end-date');
        if (hiddenInput && hiddenInput.value) {
          pending.endDate = hiddenInput.value;
        }
      } else {
        pending.endDate = null;
      }
    }

    if (pending.templateId) {
      const template = (appState.recurringTemplates || []).find(t => String(t.id) === String(pending.templateId));
      if (template) {
        template.preset = pending.preset || 'monthly';
        template.endType = pending.endType || 'perpetual';
        template.endDate = (pending.endType === 'date' || pending.endType === 'installments') ? (pending.endDate || null) : null;
        template.installmentsCount = pending.installmentsCount || null;
        template.autoNumber = pending.autoNumber !== false;
        template.endYear = pending.endYear || null;
        template.months = Array.isArray(pending.months) ? [...pending.months] : [];
        template.days = Array.isArray(pending.days) ? [...pending.days] : [];
        template.updated_at = new Date().toISOString();
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('recurring_templates', JSON.stringify(appState.recurringTemplates));
        }
        if (typeof enqueueSyncMutation === 'function') {
          enqueueSyncMutation('save_template', template);
        } else if (typeof window !== 'undefined' && typeof window.enqueueSyncMutation === 'function') {
          window.enqueueSyncMutation('save_template', template);
        }
        if (appState.isSupabaseEnabled && appState.supabaseClient && appState.currentUser) {
          const dbPayload = (typeof mapTemplateToDb === 'function')
            ? mapTemplateToDb(template)
            : (typeof window !== 'undefined' && typeof window.mapTemplateToDb === 'function' ? window.mapTemplateToDb(template) : template);

          appState.supabaseClient
            .from('recurring_templates')
            .upsert([dbPayload])
            .then(({ error }) => {
              if (error) {
                console.warn('Cloud recurring template update warning:', error);
              } else {
                if (typeof dequeueSyncMutation === 'function') {
                  dequeueSyncMutation('save_template', template.id);
                } else if (typeof window !== 'undefined' && typeof window.dequeueSyncMutation === 'function') {
                  window.dequeueSyncMutation('save_template', template.id);
                }
              }
            }).catch(() => { });
        }
        if (typeof regenerateRecurringTemplateTransactions === 'function') {
          regenerateRecurringTemplateTransactions(template);
        } else if (typeof window !== 'undefined' && typeof window.regenerateRecurringTemplateTransactions === 'function') {
          window.regenerateRecurringTemplateTransactions(template);
        } else if (typeof processRecurringTemplates === 'function') {
          processRecurringTemplates();
        } else if (typeof window !== 'undefined' && typeof window.processRecurringTemplates === 'function') {
          window.processRecurringTemplates();
        }
        if (typeof updateUI === 'function') {
          updateUI();
        } else if (typeof window !== 'undefined' && typeof window.updateUI === 'function') {
          window.updateUI();
        }
        const toastMsg = lang === 'el' ? '✓ Οι ρυθμίσεις επανάληψης αποθηκεύτηκαν' : '✓ Recurring settings saved';
        if (typeof showSyncToast === 'function') {
          showSyncToast(toastMsg, 2500);
        } else if (typeof window !== 'undefined' && typeof window.showSyncToast === 'function') {
          window.showSyncToast(toastMsg, 2500);
        }
      }
    }

    if (typeof document !== 'undefined') {
      updateRepInstSummary();
      if (typeof closeModal === 'function') {
        closeModal('recurring-picker-modal');
      } else if (typeof window !== 'undefined' && typeof window.closeModal === 'function') {
        window.closeModal('recurring-picker-modal');
      }
    }
  }

  function resetRepInstButton() {
    if (typeof document === 'undefined') return;
    const btn = document.getElementById('btn-rep-inst');
    if (btn) {
      btn.style.background = '';
      btn.style.color = '';
      btn.style.borderColor = '';
      if (btn.classList) btn.classList.remove('is-active');
      const lang = getState().lang || 'el';
      btn.textContent = lang === 'en' ? 'Once' : 'Μία φορά';
    }
  }

  // ---------------------------------------------------------------------------
  // "Επανάληψη / Δόσεις" — readable summary for the form card and the
  // three-option sheet (Μία φορά / Επανάληψη / Δόσεις). UI only: the saved
  // settings (preset, endType, endDate, installmentsCount, …) are unchanged.
  // ---------------------------------------------------------------------------
  function _dayMonthFromDate(transDateStr) {
    const parts = String(transDateStr || '').split('T')[0].split(' ')[0].split('-');
    if (parts.length !== 3) return null;
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    const d = parseInt(parts[2], 10);
    if (isNaN(y) || isNaN(m) || isNaN(d)) return null;
    return { y, m, d, weekday: new Date(y, m - 1, d).getDay() };
  }

  function formatRecurringSummaryLabel(pending, transDateStr, lang) {
    const isEn = lang === 'en';
    if (!pending || !pending.isActive) return isEn ? 'Once' : 'Μία φορά';

    const fmtEnd = (iso) => {
      const p = String(iso || '').split('-');
      return p.length === 3 ? `${p[2]}/${p[1]}/${p[0].slice(2)}` : '';
    };
    const date = _dayMonthFromDate(transDateStr);

    if (pending.endType === 'installments') {
      const count = pending.installmentsCount || 18;
      const end = fmtEnd(pending.endDate);
      if (isEn) return `${count} installments${end ? ' until ' + end : ''}`;
      return `${count} δόσεις${end ? ' έως ' + end : ''}`;
    }

    const preset = pending.preset || 'monthly';
    const weekdaysEl = ['Κυριακή', 'Δευτέρα', 'Τρίτη', 'Τετάρτη', 'Πέμπτη', 'Παρασκευή', 'Σάββατο'];
    const weekdaysEn = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    let label;
    if (preset === 'daily') label = isEn ? 'Every day' : 'Κάθε μέρα';
    else if (preset === 'weekly') {
      label = isEn ? 'Every week' : 'Κάθε εβδομάδα';
      if (date) label += isEn ? ` on ${weekdaysEn[date.weekday]}` : ` (${weekdaysEl[date.weekday]})`;
    } else if (preset === 'monthly') {
      label = isEn ? 'Every month' : 'Κάθε μήνα';
      if (date) label += isEn ? ` on the ${date.d}` : ` στις ${date.d}`;
    } else if (preset === 'yearly') {
      label = isEn ? 'Every year' : 'Κάθε χρόνο';
      if (date) label += isEn ? ` on ${date.d}/${date.m}` : ` στις ${date.d}/${date.m}`;
    } else if (preset === 'specific_months') {
      const names = isEn ? ENGLISH_MONTHS_SHORT : GREEK_MONTHS_SHORT;
      const months = Array.isArray(pending.months) ? pending.months.slice().sort((a, b) => a - b) : [];
      label = months.length ? months.map(m => names[m - 1]).join(', ') : (isEn ? 'Selected months' : 'Επιλεγμένοι μήνες');
    } else {
      label = isEn ? 'Custom' : 'Προσαρμοσμένη';
    }

    if (pending.endType === 'date' && pending.endDate) {
      label += isEn ? ` until ${fmtEnd(pending.endDate)}` : ` έως ${fmtEnd(pending.endDate)}`;
    }
    return label;
  }

  function updateRepInstSummary() {
    if (typeof document === 'undefined') return;
    const btn = document.getElementById('btn-rep-inst');
    if (!btn) return;
    const pending = getPendingSettings();
    const lang = getState().lang || 'el';
    const transDate = document.getElementById('trans-date') ? document.getElementById('trans-date').value : '';
    btn.style.background = '';
    btn.style.color = '';
    btn.style.borderColor = '';
    btn.textContent = formatRecurringSummaryLabel(pending, transDate, lang);
    if (btn.classList) btn.classList.toggle('is-active', !!pending.isActive);
  }

  function syncFrequencyChips(preset) {
    if (typeof document === 'undefined' || !document.querySelectorAll) return;
    document.querySelectorAll('#rec-freq-chips .rec-chip').forEach(chip => {
      chip.classList.toggle('active', chip.getAttribute('data-value') === preset);
    });
  }

  let _recurringSheetMode = 'once';

  function syncRecurringSheetUI(mode) {
    if (typeof document === 'undefined') return;
    const pending = getPendingSettings();
    _recurringSheetMode = mode || _recurringSheetMode || 'once';
    const sheet = document.getElementById('recurring-picker-modal');
    if (sheet && sheet.setAttribute) sheet.setAttribute('data-rec-mode', _recurringSheetMode);
    // A transaction that already belongs to a recurring series cannot be turned
    // into a one-off from here (that is handled by the series' own delete/stop flows).
    const onceCard = document.querySelector ? document.querySelector('#recurring-picker-modal .rec-mode-card[data-mode="once"]') : null;
    if (onceCard) onceCard.style.display = pending.templateId ? 'none' : '';
    syncFrequencyChips(pending.preset || 'monthly');
  }

  function selectRecurringMode(mode) {
    const pending = getPendingSettings();
    if (mode === 'repeat' && pending.endType === 'installments') {
      selectRecurringEndType('perpetual');
    } else if (mode === 'installments' && pending.endType !== 'installments') {
      selectRecurringEndType('installments');
    }
    syncRecurringSheetUI(mode);
    updateRecurringSummary();
  }

  function applyRecurringSheet() {
    const pending = getPendingSettings();
    if (_recurringSheetMode === 'once' && !pending.templateId) {
      clearRecurringSettings(true);
      return;
    }
    if (_recurringSheetMode === 'repeat' && pending.endType === 'installments') {
      selectRecurringEndType('perpetual');
    }
    if (_recurringSheetMode === 'installments' && pending.endType !== 'installments') {
      selectRecurringEndType('installments');
    }
    saveRecurringSettings();
  }

  // Attach directly to window for global HTML handler access
  if (typeof window !== 'undefined') {
    window.openRecurringModal = openRecurringModal;
    window.toggleRecurringFrequencyList = toggleRecurringFrequencyList;
    window.selectRecurringFrequencyOption = selectRecurringFrequencyOption;
    window.onSimplePresetChange = onSimplePresetChange;
    window.toggleRecurringSpecificMonth = toggleRecurringSpecificMonth;
    window.selectRecurringEndType = selectRecurringEndType;
    window.updateRecurringSummary = updateRecurringSummary;
    window.clearRecurringSettings = clearRecurringSettings;
    window.saveRecurringSettings = saveRecurringSettings;
    window.resetRepInstButton = resetRepInstButton;
    window.computeInstallmentEndDate = computeInstallmentEndDate;
    window.selectInstallmentPreset = selectInstallmentPreset;
    window.onInstallmentCountInput = onInstallmentCountInput;
    window.stepInstallmentCount = stepInstallmentCount;
    window.toggleInstallmentAutoNumber = toggleInstallmentAutoNumber;
    window.updateRecurringInstallmentsBreakdown = updateRecurringInstallmentsBreakdown;
    window.formatRecurringSummaryLabel = formatRecurringSummaryLabel;
    window.updateRepInstSummary = updateRepInstSummary;
    window.selectRecurringMode = selectRecurringMode;
    window.applyRecurringSheet = applyRecurringSheet;
    window.syncRecurringSheetUI = syncRecurringSheetUI;
  }

  return {
    openRecurringModal,
    toggleRecurringFrequencyList,
    selectRecurringFrequencyOption,
    onSimplePresetChange,
    toggleRecurringSpecificMonth,
    selectRecurringEndType,
    updateRecurringSummary,
    clearRecurringSettings,
    saveRecurringSettings,
    resetRepInstButton,
    computeInstallmentEndDate,
    selectInstallmentPreset,
    onInstallmentCountInput,
    stepInstallmentCount,
    toggleInstallmentAutoNumber,
    updateRecurringInstallmentsBreakdown,
    getPendingSettings,
    setPendingSettings,
    formatRecurringSummaryLabel,
    updateRepInstSummary,
    selectRecurringMode,
    applyRecurringSheet,
    syncRecurringSheetUI
  };
}));
