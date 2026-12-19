/**
 * ============================================================
 * TRANSACTION SCOPE & BALANCE ENGINE SUBSYSTEM
 * ============================================================
 * Handles active transaction scoping (personal vs family wallet, guest mode,
 * identity-based deduplication), transfer detection, multi-currency initial
 * balance calculations, and wallet theme switching.
 *
 * Extracted from app.js (Phase 21B Architectural Modularization)
 * ============================================================
 */
(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TransactionScopeService = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function _getState() {
    if (typeof state !== 'undefined' && state) return state;
    if (typeof window !== 'undefined' && window.state) return window.state;
    if (typeof globalThis !== 'undefined' && globalThis.state) return globalThis.state;
    return {};
  }

  function applyWalletTheme() {
    const s = _getState();
    if (!s) return;
    if (typeof document === 'undefined' || !document.body) return;

    if (s.partnerProfile) {
      document.body.classList.add('shared-wallet-active');
    } else {
      document.body.classList.remove('shared-wallet-active');
    }

    // IMPORTANT: Always re-apply the user's chosen theme so that shared-wallet-active
    // never overrides the colour scheme. The theme is the single source of truth.
    // Clean ALL theme classes on BOTH <body> and <html> (same set as applyTheme),
    // then re-apply the full token set from the central THEMES config.
    const savedTheme = (typeof localStorage !== 'undefined' && localStorage.getItem('app_theme')) || 'dark';
    const themeClasses = ['theme-oled', 'theme-light', 'theme-emerald', 'theme-ocean', 'theme-pink', 'theme-sakura', 'theme-rosegold', 'theme-cyber'];
    themeClasses.forEach(cls => {
      document.body.classList.remove(cls);
      if (document.documentElement) document.documentElement.classList.remove(cls);
    });
    if (savedTheme !== 'dark') {
      document.body.classList.add(`theme-${savedTheme}`);
      if (document.documentElement) document.documentElement.classList.add(`theme-${savedTheme}`);
    }
    if (typeof applyTheme === 'function') {
      applyTheme(savedTheme);
    } else if (typeof window !== 'undefined' && typeof window.applyTheme === 'function') {
      window.applyTheme(savedTheme);
    }
  }

  function getActiveTransactions() {
    const s = _getState();
    if (!s || !s.transactions) return [];

    let fallbackUid = null;
    try {
      if (typeof localStorage !== 'undefined') {
        const cachedUserStr = localStorage.getItem('cached_current_user');
        if (cachedUserStr) fallbackUid = JSON.parse(cachedUserStr).id;
      }
    } catch (_) {}

    const currentUserId = s.currentUser ? s.currentUser.id : fallbackUid;
    const partnerId = s.partnerProfile ? s.partnerProfile.id : null;
    const familyId = s.userProfile ? s.userProfile.family_id : null;
    const isPersonalMode = s.activeAccountMode === 'personal';

    // Collect all known family member IDs
    const familyMemberIds = new Set();
    if (partnerId) familyMemberIds.add(partnerId);
    if (Array.isArray(s.familyProfiles)) {
      s.familyProfiles.forEach(p => {
        if (p && p.id && p.id !== currentUserId) familyMemberIds.add(p.id);
      });
    }

    const filtered = s.transactions.filter(t => {
      if (!t) return false;
      if (t.user_id === undefined || t.user_id === null || t.user_id === '') {
        return true;
      }

      if (currentUserId) {
        if (isPersonalMode) {
          return (t.user_id === currentUserId && (!t.family_id || t.family_id === null)) ||
            (t.id && String(t.id).startsWith('local_') && (!t.family_id || t.family_id === null)) ||
            (t.user_id === null || t.user_id === undefined || t.user_id === '');
        }

        if (familyId) {
          return t.family_id === familyId ||
            t.user_id === currentUserId ||
            familyMemberIds.has(t.user_id) ||
            (t.id && String(t.id).startsWith('local_')) ||
            (t.user_id === null || t.user_id === undefined || t.user_id === '');
        }
        return t.user_id === currentUserId ||
          familyMemberIds.has(t.user_id) ||
          (t.id && String(t.id).startsWith('local_')) ||
          (t.user_id === null || t.user_id === undefined || t.user_id === '');
      } else {
        // Guest mode: show unowned/legacy transactions AND guest-owned demo data
        // (user_id === 'guest' or is_demo / demo_ id). Demo transactions created via
        // onboardingAddDemoData() carry user_id 'guest', so without this they would be
        // silently filtered out and Demo Mode would appear empty for guests.
        return t.user_id === null || t.user_id === undefined || t.user_id === '' ||
          t.user_id === 'guest' || t.is_demo === true ||
          (t.id && String(t.id).startsWith('demo_'));
      }
    });

    // Deduplicate by ID only (provable identity).
    const seenIds = new Set();
    return filtered.filter(t => {
      const id = t.id;
      if (!id) return true;
      if (seenIds.has(id)) return false;
      seenIds.add(id);
      return true;
    });
  }

  // Central helper that decides whether a transaction is a transfer.
  function isTransferTransaction(t) {
    if (!t) return false;
    if (t.type === 'transfer') return true;
    // «Μεταφορά» (money moved between accounts) — not «Μεταφορές», the
    // transport expense category (fuel, taxi, ΟΑΣΑ), which is real spending.
    const cat = t.category ? String(t.category).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '') : '';
    return /(^|[^α-ωa-z])μεταφορα([^α-ωa-z]|$)/.test(cat) || cat.includes('transfer');
  }

  function calculateInitialBalances() {
    const s = _getState();
    if (!s || !s.accounts) return;

    s.accounts.forEach(acc => {
      let netSum = 0;
      // The account balance is stored in the account's own currency (acc.currency),
      // so every transaction must be converted into that currency before being
      // added/subtracted.
      let accCurrency = acc.currency;
      if (!accCurrency) {
        if (typeof getDisplayCurrency === 'function') {
          accCurrency = getDisplayCurrency();
        } else if (typeof window !== 'undefined' && typeof window.getDisplayCurrency === 'function') {
          accCurrency = window.getDisplayCurrency();
        } else {
          accCurrency = 'EUR';
        }
      }

      // For family accounts during Personal Mode, calculate balance using all family transactions to avoid zero/distorted balances
      let activeTrans = getActiveTransactions();
      if (s.activeAccountMode === 'personal' && (acc.scope === 'family' || acc.family_id)) {
        const familyId = s.userProfile ? s.userProfile.family_id : null;
        const currentUserId = s.currentUser ? s.currentUser.id : null;
        const partnerId = s.partnerProfile ? s.partnerProfile.id : null;
        activeTrans = (s.transactions || []).filter(t => {
          if (!t) return false;
          if (t.user_id === null || t.user_id === undefined || t.user_id === '') return true;
          if (familyId) return t.family_id === familyId || t.user_id === currentUserId || t.user_id === partnerId;
          return t.user_id === currentUserId;
        });
      }

      activeTrans.forEach(t => {
        let amt = 0;
        if (typeof CurrencyService !== 'undefined' && typeof CurrencyService.displayAmount === 'function') {
          amt = CurrencyService.displayAmount(t, accCurrency);
        } else if (typeof window !== 'undefined' && window.CurrencyService && typeof window.CurrencyService.displayAmount === 'function') {
          amt = window.CurrencyService.displayAmount(t, accCurrency);
        } else {
          amt = parseFloat(t.amount) || 0;
        }

        if (isTransferTransaction(t)) {
          if (t.account_from === acc.name) netSum -= amt;
          if (t.account_to === acc.name) netSum += amt;
        } else {
          if (t.account_from === acc.name) {
            if (t.type === 'expense') netSum -= amt;
            else if (t.type === 'income') netSum += amt;
          }
        }
      });

      const parsedBalance = parseFloat(acc.balance) || 0;
      const rawInitial = parsedBalance - netSum;
      if (typeof sanitizeFloat === 'function') {
        acc.initial_balance = sanitizeFloat(rawInitial);
      } else if (typeof window !== 'undefined' && typeof window.sanitizeFloat === 'function') {
        acc.initial_balance = window.sanitizeFloat(rawInitial);
      } else {
        acc.initial_balance = Math.round(rawInitial * 100) / 100;
      }
    });
  }

  // ---------- Declared wallet balances ----------
  // A wallet's balance is only known when the user declared it (balance_set_at).
  // From then on it follows the movements recorded in the app.

  function dayKey(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function walletBalanceDeclared(acc) {
    return !!(acc && acc.balance_set_at && !isNaN(new Date(acc.balance_set_at).getTime()));
  }

  // +1: happened after the balance was declared and up to `ref`; −1: happened
  // after `ref` but is already inside the declared balance (looking back); 0: no effect.
  function movementSign(t, setAt, ref) {
    const day = String(t.date || '').split('T')[0].split(' ')[0];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return 0;
    const setDay = dayKey(setAt);
    const afterSet = day > setDay || (day === setDay && !!t.created_at && new Date(t.created_at).getTime() > setAt.getTime());
    const untilRef = day <= dayKey(ref);
    if (untilRef && afterSet) return 1;
    if (!untilRef && !afterSet) return -1;
    return 0;
  }

  // The wallet a movement belongs to. Two members may both have e.g. «Μετρητά».
  function walletOfMovement(name, t, accounts) {
    const same = (accounts || []).filter(a => a && a.name === name);
    return same.length > 1 ? (same.find(a => a.user_id && a.user_id === t.user_id) || same[0]) : (same[0] || null);
  }

  // The money legs of a movement: [wallet name, +1/−1].
  function movementLegs(t) {
    if (!t || (t.status && t.status !== 'active')) return [];
    if (isTransferTransaction(t)) return [[t.account_from, -1], [t.account_to, 1]].filter(l => l[0]);
    if (t.type === 'expense') return [[t.account_from, -1]];
    if (t.type === 'income') return [[t.account_from, 1]];
    return [];
  }

  function amountIn(t, currency) {
    if (typeof CurrencyService !== 'undefined' && typeof CurrencyService.displayAmount === 'function') {
      return Number(CurrencyService.displayAmount(t, currency)) || 0;
    }
    return parseFloat(t.amount) || 0;
  }

  // Movements of one wallet; a shared wallet keeps the whole family's in Personal Mode.
  function walletMovements(acc) {
    const s = _getState();
    if (s.activeAccountMode === 'personal' && acc && (acc.scope === 'family' || acc.family_id)) return s.transactions || [];
    return getActiveTransactions() || [];
  }

  /** What the wallet holds about now, in its own currency; null when never declared. */
  function walletBalanceEstimate(acc, transactions, ref) {
    if (!walletBalanceDeclared(acc)) return null;
    const accounts = _getState().accounts || [acc];
    const setAt = new Date(acc.balance_set_at);
    const at = ref instanceof Date ? ref : new Date();
    const currency = acc.currency || (typeof getDisplayCurrency === 'function' ? getDisplayCurrency() : 'EUR');
    let total = parseFloat(acc.balance) || 0;
    (transactions || walletMovements(acc)).forEach(t => {
      movementLegs(t).forEach(([name, dir]) => {
        if (name !== acc.name) return;
        const owner = walletOfMovement(name, t, accounts);
        if (owner && owner !== acc && owner.id !== acc.id) return;
        total += dir * movementSign(t, setAt, at) * amountIn(t, currency);
      });
    });
    return Math.round(total * 100) / 100;
  }

  /** Spending of the running month paid from this wallet, in its own currency. */
  function walletMonthSpending(acc, transactions, ref) {
    const accounts = _getState().accounts || [acc];
    const today = dayKey(ref instanceof Date ? ref : new Date());
    const currency = acc.currency || (typeof getDisplayCurrency === 'function' ? getDisplayCurrency() : 'EUR');
    const sum = (transactions || walletMovements(acc)).reduce((acc2, t) => {
      if (!t || t.type !== 'expense' || (t.status && t.status !== 'active') || t.account_from !== acc.name || isTransferTransaction(t)) return acc2;
      const day = String(t.date || '').split('T')[0].split(' ')[0];
      if (day.slice(0, 7) !== today.slice(0, 7) || day > today) return acc2;
      const owner = walletOfMovement(acc.name, t, accounts);
      if (owner && owner !== acc && owner.id !== acc.id) return acc2;
      return acc2 + amountIn(t, currency);
    }, 0);
    return Math.round(sum * 100) / 100;
  }

  /**
   * Available money across the declared wallets (investments left out).
   * Payments from wallets without a balance still count from the first
   * declaration on: a card payment leaves the bank account in the end.
   */
  function walletsLiquidity(accounts, transactions, ref) {
    const list = (accounts || []).filter(a => a && a.is_active !== false);
    const declared = list.filter(a => a.type !== 'investment' && walletBalanceDeclared(a));
    if (!declared.length) return { known: false, total: 0, declared: 0 };
    const at = ref instanceof Date ? ref : new Date();
    const first = new Date(Math.min.apply(null, declared.map(a => new Date(a.balance_set_at).getTime())));
    const toBase = a => (typeof convertWalletAmountToBase === 'function'
      ? convertWalletAmountToBase(parseFloat(a.balance) || 0, a.currency) : (parseFloat(a.balance) || 0));
    const base = declared.reduce((s, a) => s + toBase(a), 0);
    let moved = 0;
    (transactions || []).forEach(t => {
      movementLegs(t).forEach(([name, dir]) => {
        const owner = walletOfMovement(name, t, list);
        if (owner && owner.type === 'investment') return;
        const setAt = owner && walletBalanceDeclared(owner) ? new Date(owner.balance_set_at) : first;
        const sign = movementSign(t, setAt, at);
        if (sign) moved += dir * sign * (Number(CurrencyService.toBase(t)) || 0);
      });
    });
    return { known: true, total: Math.round((base + moved) * 100) / 100, declared: Math.round(base * 100) / 100 };
  }

  // Global browser exports
  if (typeof window !== 'undefined') {
    window.walletBalanceDeclared = walletBalanceDeclared;
    window.walletBalanceEstimate = walletBalanceEstimate;
    window.walletMonthSpending = walletMonthSpending;
    window.walletsLiquidity = walletsLiquidity;
    window.applyWalletTheme = applyWalletTheme;
    window.getActiveTransactions = getActiveTransactions;
    window.isTransferTransaction = isTransferTransaction;
    window.calculateInitialBalances = calculateInitialBalances;
  }

  return {
    walletBalanceDeclared,
    walletBalanceEstimate,
    walletMonthSpending,
    walletsLiquidity,
    applyWalletTheme,
    getActiveTransactions,
    isTransferTransaction,
    calculateInitialBalances
  };
}));
