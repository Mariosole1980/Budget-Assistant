// ============================================================
// FINANCIAL HEALTH SCORE (FHS) & FORECASTING ENGINE
// Autonomous UMD Module (Phase 11C Architectural Extraction)
// ============================================================

(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FinancialHealthEngine = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var rootObj = (typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : {})));
  var window = rootObj;
  var windowObj = rootObj;

function classifyCategory(categoryName) {
  const norm = normalizeString(categoryName);
  // Spending you cannot easily stop for a few months: housing, bills, food,
  // health, taxes, loans, insurance, getting to work and school.
  const essentialKeywords = [
    'ΣΠΙΤΙ', 'HOME', 'RENT', 'ΕΝΟΙΚΙΟ', 'ΚΟΙΝΟΧΡΗΣΤ', 'HOUSING',
    'ΛΟΓΑΡΙΑΣΜ', 'BILLS', 'UTILIT', 'ΡΕΥΜΑ', 'ΔΕΗ', 'ΝΕΡΟ', 'ΕΥΔΑΠ', 'ΘΕΡΜΑΝΣ', 'ΠΕΤΡΕΛΑΙΟ ΘΕΡΜ', 'ΑΕΡΙΟ', 'ELECTRIC', 'WATER',
    'ΤΗΛΕΦΩΝ', 'ΙΝΤΕΡΝΕΤ', 'INTERNET', 'PHONE',
    'ΔΙΑΤΡΟΦΗ', 'ΤΡΟΦΙΜ', 'FOOD', 'GROCER', 'SUPERMARKET', 'ΣΟΥΠΕΡ ΜΑΡΚΕΤ', 'ΣΟΥΠΕΡΜΑΡΚΕΤ', 'ΛΑΙΚΗ',
    'ΥΓΕΙΑ', 'HEALTH', 'PHARMACY', 'ΦΑΡΜΑΚ', 'ΓΙΑΤΡ', 'DOCTOR',
    'ΦΟΡΟΙ', 'ΦΟΡΟΣ', 'ΕΦΚΑ', 'ΕΝΦΙΑ', 'TAX', 'ΛΟΓΙΣΤΗΣ', 'ACCOUNTANT',
    'ΔΑΝΕΙ', 'ΔΟΣΗ', 'LOAN', 'MORTGAGE', 'ΑΣΦΑΛ', 'INSURANCE',
    'ΜΕΤΑΚΙΝΗΣΗ', 'ΜΕΤΑΦΟΡ', 'TRANSPORT', 'TRANSIT', 'METRO', 'ΛΕΩΦΟΡΕΙΟ', 'BUS', 'ΣΥΓΚΟΙΝΩΝΙΕΣ', 'ΚΑΥΣΙΜ', 'ΒΕΝΖΙΝ', 'FUEL',
    'ΕΚΠΑΙΔΕΥΣ', 'ΣΧΟΛ', 'ΦΡΟΝΤΙΣΤ', 'EDUCATION', 'SCHOOL', 'ΠΑΙΔΙ', 'CHILD'
  ];
  const isEssential = essentialKeywords.some(kw => norm.includes(kw));
  return {
    isEssential: isEssential,
    isLifestyle: !isEssential
  };
}

// Points for each pillar (0–100 before weighting). The curves are the same
// for everyone and are shown to the user in «Πώς υπολογίζεται».
function fhsSavingsPoints(rate) {
  if (rate == null) return 50;
  if (rate <= 0) return 0;
  if (rate <= 0.10) return (rate / 0.10) * 50;
  if (rate <= 0.20) return 50 + ((rate - 0.10) / 0.10) * 30;
  if (rate < 0.40) return 80 + ((rate - 0.20) / 0.20) * 20;
  return 100;
}
function fhsCushionPoints(months) {
  if (!(months > 0)) return 0;
  if (months <= 3) return (months / 3) * 50;
  if (months <= 6) return 50 + ((months - 3) / 3) * 30;
  if (months < 12) return 80 + ((months - 6) / 6) * 20;
  return 100;
}
// Spending of the last full month against the months before it: at or under
// the usual (+5% tolerance) is full marks; every 1% above that costs 2 points.
function fhsStabilityPoints(deviation) {
  if (deviation <= 0.05) return 100;
  return Math.max(0, 100 - (deviation - 0.05) * 200);
}

function fhsLabel(score, lang) {
  const el = lang === 'el';
  if (score >= 85) return el ? 'Εξαιρετική Οικονομική Υγεία' : 'Excellent Financial Health';
  if (score >= 70) return el ? 'Καλή Οικονομική Υγεία' : 'Good Financial Health';
  if (score >= 50) return el ? 'Μέτρια Οικονομική Υγεία' : 'Average Financial Health';
  return el ? 'Χρειάζεται Προσοχή' : 'Needs Attention';
}

/**
 * Financial Health Score (0–100) = 40% savings + 40% cushion + 20% stability.
 *
 * - Savings: share of income kept over the last (up to) 3 complete months.
 *   The running month is left out, because early in a month the salary is in
 *   and most spending is not, which made the rate look far too high.
 * - Cushion: the balances the user declared for their wallets (investments left
 *   out), moved by what was recorded since, divided by the average monthly
 *   spending of those same complete months. Unknown until one is declared.
 * - Stability: the last complete month's spending against the average of the
 *   (up to) 3 months before it — whole months against whole months.
 *
 * With no complete month yet the running month is used and the result is
 * marked provisional (isTemporary).
 */
function calculateFinancialHealthScore(transactions, accounts, hasHistoricalData, asOfDate) {
  const lang = state.lang || 'el';
  const ref = asOfDate instanceof Date ? asOfDate : new Date();
  const curKey = ref.getFullYear() * 12 + ref.getMonth();

  const months = {}; // key -> { inc, exp, ess }
  let firstKey = null;
  (Array.isArray(transactions) ? transactions : []).forEach(t => {
    if (!t || !t.date || isTransferTransaction(t)) return;
    if (t.type !== 'income' && t.type !== 'expense') return;
    const parts = String(t.date).split('T')[0].split(' ')[0].split('-');
    if (parts.length !== 3) return;
    const key = parseInt(parts[0], 10) * 12 + (parseInt(parts[1], 10) - 1);
    if (!isFinite(key) || key > curKey) return; // future-dated rows do not count yet
    if (key === curKey && parseInt(parts[2], 10) > ref.getDate()) return;
    const amt = CurrencyService.toBase(t) || 0;
    const b = months[key] || (months[key] = { inc: 0, exp: 0, ess: 0 });
    if (t.type === 'income') { b.inc += amt; }
    else {
      b.exp += amt;
      if (classifyCategory(t.category).isEssential) b.ess += amt;
    }
    if (firstKey === null || key < firstKey) firstKey = key;
  });

  if (firstKey === null) {
    return {
      score: null, displayScore: '--',
      label: lang === 'el' ? 'Αναμονή Δεδομένων' : 'Awaiting Data',
      isNoData: true, isTemporary: true,
      savingsRateScore: 0, emergencyFundScore: 0, expenseTrendScore: 0,
      weightedSavings: 0, weightedEmergency: 0, weightedTrend: 0,
      monthsCovered: 0, savingsRate: 0, survivalRunway: 0, lifestyleRunway: 0, liquidBalance: 0,
      prevScore: null, details: null
    };
  }

  const get = k => months[k] || { inc: 0, exp: 0, ess: 0 };
  const range = (from, to) => { const r = []; for (let k = Math.max(from, firstKey); k <= to; k++) r.push(k); return r; };

  // Complete months used for savings and average spending.
  const windowKeys = range(curKey - 3, curKey - 1);
  const provisional = windowKeys.length === 0;
  const basisKeys = provisional ? [curKey] : windowKeys;
  let inc = 0, exp = 0, ess = 0;
  basisKeys.forEach(k => { const b = get(k); inc += b.inc; exp += b.exp; ess += b.ess; });

  // 1. Savings
  const savingsRate = inc > 0 ? (inc - exp) / inc : (exp > 0 ? -1 : null);
  const savingsRateScore = fhsSavingsPoints(savingsRate);

  // 2. Cushion
  const liquidity = walletsLiquidity(accounts, transactions, ref);
  const cushionKnown = liquidity.known;
  const liquidBalance = liquidity.total;
  const avgMonthlyExpense = exp / basisKeys.length;
  let avgEssentialMonthlyExpense = ess / basisKeys.length;
  const essentialEstimated = !(avgEssentialMonthlyExpense > 0);
  if (essentialEstimated) avgEssentialMonthlyExpense = avgMonthlyExpense * 0.75;
  if (avgEssentialMonthlyExpense > avgMonthlyExpense) avgEssentialMonthlyExpense = avgMonthlyExpense;
  let lifestyleRunway, survivalRunway;
  if (avgMonthlyExpense > 0) {
    lifestyleRunway = Math.max(0, liquidBalance) / avgMonthlyExpense;
    survivalRunway = Math.max(0, liquidBalance) / avgEssentialMonthlyExpense;
  } else {
    // No spending recorded yet: any money saved covers "everything".
    lifestyleRunway = liquidBalance > 0 ? 12 : 0;
    survivalRunway = lifestyleRunway;
  }
  const emergencyFundScore = fhsCushionPoints(lifestyleRunway);

  // 3. Stability
  let expenseTrendScore, stabilityProvisional = false, lastMonthKey = null, lastMonthExpense = null, baselineExpense = null, expenseDeviation = null;
  const lastKey = curKey - 1;
  const baseKeys = range(lastKey - 3, lastKey - 1).filter(k => get(k).exp > 0);
  if (lastKey >= firstKey && baseKeys.length > 0) {
    lastMonthKey = lastKey;
    lastMonthExpense = get(lastKey).exp;
    baselineExpense = baseKeys.reduce((s, k) => s + get(k).exp, 0) / baseKeys.length;
    expenseDeviation = (lastMonthExpense - baselineExpense) / baselineExpense;
    expenseTrendScore = fhsStabilityPoints(expenseDeviation);
  } else {
    stabilityProvisional = true;
    const b = provisional ? get(curKey) : get(lastKey);
    expenseTrendScore = b.exp <= b.inc ? 100 : 50;
  }

  // Without a declared wallet balance the cushion is unknown: the other two
  // pillars keep their proportion and make up the whole score.
  const score = Math.min(100, Math.max(0, cushionKnown
    ? savingsRateScore * 0.4 + emergencyFundScore * 0.4 + expenseTrendScore * 0.2
    : (savingsRateScore * 0.4 + expenseTrendScore * 0.2) / 0.6));
  const isTemporary = provisional || stabilityProvisional || !cushionKnown;

  // Where the score stood a month ago (same rules, one month earlier).
  let prevScore = null;
  if (!(asOfDate instanceof Date) && curKey - 1 >= firstKey) {
    try {
      const prevRef = new Date(ref.getFullYear(), ref.getMonth() - 1, Math.min(ref.getDate(), 28), 23, 59);
      const prev = calculateFinancialHealthScore(transactions, accounts, hasHistoricalData, prevRef);
      if (prev && typeof prev.score === 'number') prevScore = prev.score;
    } catch (_) { prevScore = null; }
  }

  return {
    score: score,
    label: fhsLabel(score, lang),
    isTemporary: isTemporary,
    savingsRateScore: savingsRateScore,
    emergencyFundScore: emergencyFundScore,
    expenseTrendScore: expenseTrendScore,
    weightedSavings: savingsRateScore * 0.4,
    weightedEmergency: emergencyFundScore * 0.4,
    weightedTrend: expenseTrendScore * 0.2,
    monthsCovered: lifestyleRunway,
    savingsRate: savingsRate == null ? 0 : savingsRate,
    survivalRunway: survivalRunway,
    lifestyleRunway: lifestyleRunway,
    liquidBalance: liquidBalance,
    cushionKnown: cushionKnown,
    prevScore: prevScore,
    details: {
      basisKeys: basisKeys,
      provisional: provisional,
      income: inc,
      expense: exp,
      savingsRate: savingsRate,
      declaredBalances: liquidity.declared,
      movedSince: liquidBalance - liquidity.declared,
      avgMonthlyExpense: avgMonthlyExpense,
      avgEssentialMonthlyExpense: avgEssentialMonthlyExpense,
      essentialEstimated: essentialEstimated,
      lastMonthKey: lastMonthKey,
      lastMonthExpense: lastMonthExpense,
      baselineKeys: baseKeys,
      baselineExpense: baselineExpense,
      expenseDeviation: expenseDeviation,
      stabilityProvisional: stabilityProvisional,
      dataMonths: curKey - firstKey + 1
    }
  };
}

/**
 * Calculates Year-End Forecasting (Run-Rate)
 */
function calculateForecasting(transactions, hasHistoricalData) {
  const today = new Date();
  const currentYear = today.getFullYear();
  const currentMonth = today.getMonth(); // 0-11

  // Filter current year transactions (excluding transfers)
  const currentYearTrans = transactions.filter(t => {
    if (!t.date || isTransferTransaction(t)) return false;
    const datePart = String(t.date || '').split('T')[0].split(' ')[0];
    const parts = datePart.split('-');
    if (parts.length !== 3) return false;
    const y = parseInt(parts[0], 10);
    return y === currentYear;
  });

  let currentYearIncome = 0;
  let currentYearExpense = 0;
  currentYearTrans.forEach(t => {
    const amt = CurrencyService.toBase(t);
    if (t.type === 'income') currentYearIncome += amt;
    if (t.type === 'expense') currentYearExpense += amt;
  });

  const currentYearSavings = currentYearIncome - currentYearExpense;
  const lang = state.lang || 'el';

  // Handle December case (Year-End Review)
  if (currentMonth === 11) {
    if (!hasHistoricalData) {
      const juneTrans = currentYearTrans.filter(t => {
        const datePart = String(t.date || '').split('T')[0].split(' ')[0];
        const parts = datePart.split('-');
        if (parts.length !== 3) return false;
        const m = parseInt(parts[1], 10) - 1;
        return m <= 5; // Jan to Jun
      });

      let juneIncome = 0;
      let juneExpense = 0;
      juneTrans.forEach(t => {
        const amt = CurrencyService.toBase(t);
        if (t.type === 'income') juneIncome += amt;
        if (t.type === 'expense') juneExpense += amt;
      });

      const juneSavings = juneIncome - juneExpense;
      const juneAvgMonthly = juneSavings / 6;
      const juneForecastProjection = juneSavings + (juneAvgMonthly * 6);

      const msg = lang === 'el'
        ? `Ολοκληρώθηκε ο πρώτος σας χρόνος! Η αρχική εκτίμηση του Ιουνίου προέβλεπε αποταμίευση € ${formatCurrency(juneForecastProjection)} και καταφέρατε να φτάσετε τα € ${formatCurrency(currentYearSavings)}. Είστε εντός στόχων!`
        : `Your first year is complete! The initial projection in June was € ${formatCurrency(juneForecastProjection)} and you achieved € ${formatCurrency(currentYearSavings)}. You are on track!`;

      return {
        isYearEnd: true,
        isNewUser: true,
        actualSavings: currentYearSavings,
        currentYearSavings: currentYearSavings,
        avgMonthlySavings: currentYearSavings / 12,
        projectedSavings: juneForecastProjection,
        diff: currentYearSavings - juneForecastProjection,
        message: msg
      };
    } else {
      const prevYear = currentYear - 1;
      const prevYearTrans = transactions.filter(t => {
        if (!t.date || isTransferTransaction(t)) return false;
        const datePart = String(t.date || '').split('T')[0].split(' ')[0];
        const parts = datePart.split('-');
        if (parts.length !== 3) return false;
        const y = parseInt(parts[0], 10);
        return y === prevYear;
      });

      let prevYearIncome = 0;
      let prevYearExpense = 0;
      prevYearTrans.forEach(t => {
        const amt = CurrencyService.toBase(t);
        if (t.type === 'income') prevYearIncome += amt;
        if (t.type === 'expense') prevYearExpense += amt;
      });

      const prevYearSavings = prevYearIncome - prevYearExpense;
      const pctDiff = prevYearSavings > 0
        ? ((currentYearSavings - prevYearSavings) / prevYearSavings) * 100
        : 0;

      const sign = pctDiff >= 0 ? '+' : '';
      const msg = lang === 'el'
        ? `Το ${prevYear} είχατε αποταμιεύσει € ${formatCurrency(prevYearSavings)}. Φέτος κλείσατε στα € ${formatCurrency(currentYearSavings)} (${sign}${pctDiff.toFixed(1)}%). Εξαιρετική εξέλιξη!`
        : `In ${prevYear} you saved € ${formatCurrency(prevYearSavings)}. This year you closed at € ${formatCurrency(currentYearSavings)} (${sign}${pctDiff.toFixed(1)}%). Great progress!`;

      return {
        isYearEnd: true,
        isNewUser: false,
        actualSavings: currentYearSavings,
        currentYearSavings: currentYearSavings,
        avgMonthlySavings: currentYearSavings / 12,
        prevYearSavings: prevYearSavings,
        pctDiff: pctDiff,
        message: msg
      };
    }
  }

  const elapsedMonths = currentMonth + 1; // 1-indexed (June = 6)
  const avgMonthlyIncome = currentYearIncome / elapsedMonths;
  const avgMonthlyExpense = currentYearExpense / elapsedMonths;
  const avgMonthlySavings = currentYearSavings / elapsedMonths;
  const remainingMonths = 12 - elapsedMonths;
  const projectedYearEndSavings = currentYearSavings + (avgMonthlySavings * remainingMonths);

  // Best Case: expenses reduced by 15% for the remaining months
  const bestMonthlySavings = avgMonthlyIncome - (avgMonthlyExpense * 0.85);
  const bestCaseSavings = currentYearSavings + (bestMonthlySavings * remainingMonths);

  // Worst Case: expenses increased by 15% for the remaining months
  const worstMonthlySavings = avgMonthlyIncome - (avgMonthlyExpense * 1.15);
  const worstCaseSavings = currentYearSavings + (worstMonthlySavings * remainingMonths);

  return {
    isYearEnd: false,
    currentYearSavings: currentYearSavings,
    avgMonthlySavings: avgMonthlySavings,
    projectedSavings: projectedYearEndSavings,
    bestCaseSavings: bestCaseSavings,
    worstCaseSavings: worstCaseSavings,
    remainingMonths: remainingMonths
  };
}

  // UMD Exports & Window Binding
  window.classifyCategory = classifyCategory;
  window.calculateFinancialHealthScore = calculateFinancialHealthScore;
  window.calculateForecasting = calculateForecasting;

  return {
    classifyCategory: classifyCategory,
    calculateFinancialHealthScore: calculateFinancialHealthScore,
    calculateForecasting: calculateForecasting
  };
}));
