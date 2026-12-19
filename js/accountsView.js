// ============================================================
// ACCOUNTS & WALLETS MANAGEMENT TAB
// Autonomous UMD Module (Phase 12D Architectural Extraction)
// ============================================================

(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AccountsView = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var rootObj = (typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : {})));
  var window = rootObj;
  var windowObj = rootObj;

// ------------------------------------------------------------------
// Financial Health window. Three layers, so it reads well for everyone:
//   1. the score, its band and one plain sentence;
//   2. one line per pillar with the real figure behind it;
//   3. on tap, the exact inputs, the scale and the formula — for people who
//      want to check the number themselves.
// ------------------------------------------------------------------
function renderFhsModal(fhs, srcCurrency) {
  const root = document.getElementById('fhs2-root');
  if (!root || !fhs) return;
  const el = state.lang === 'el';
  const L = (g, e) => (el ? g : e);
  const esc = (v) => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const money = (v) => `${getCurrencySymbol()} ${formatDisplayAmount(Math.abs(v) < 0.005 ? 0 : v, srcCurrency)}`;
  const num1 = (v) => (Math.round(v * 10) / 10).toLocaleString(el ? 'el-GR' : 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const pct = (v) => (Math.round(v * 1000) / 10).toLocaleString(el ? 'el-GR' : 'en-US', { minimumFractionDigits: 0, maximumFractionDigits: 1 }) + '%';
  const pts = (v) => (Math.round(v * 10) / 10).toLocaleString(el ? 'el-GR' : 'en-US', { maximumFractionDigits: 1 });
  const mName = (key, short) => {
    const m = ((key % 12) + 12) % 12;
    const y = Math.floor(key / 12);
    const n = typeof getMonthName === 'function' ? getMonthName(m, short) : String(m + 1);
    return short ? n : `${n} ${y}`;
  };
  // «του Νοεμβρίου»: Greek needs the genitive after «του».
  const GEN_EL = ['Ιανουαρίου', 'Φεβρουαρίου', 'Μαρτίου', 'Απριλίου', 'Μαΐου', 'Ιουνίου', 'Ιουλίου', 'Αυγούστου', 'Σεπτεμβρίου', 'Οκτωβρίου', 'Νοεμβρίου', 'Δεκεμβρίου'];
  const EN_M = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const mOf = (key) => { const m = ((key % 12) + 12) % 12; return el ? GEN_EL[m] : EN_M[m]; };
  const span = (keys) => {
    if (!keys || !keys.length) return '';
    const y = Math.floor(keys[keys.length - 1] / 12);
    if (keys.length === 1) return `${mName(keys[0], true)} ${y}`;
    return `${mName(keys[0], true)} – ${mName(keys[keys.length - 1], true)} ${y}`;
  };
  const basisEl = document.getElementById('fhs2-basis');

  if (fhs.isNoData || typeof fhs.score !== 'number') {
    if (basisEl) basisEl.textContent = '';
    root.innerHTML = `<div class="fh-empty"><i class="fa-solid fa-chart-simple"></i><p>${L('Το σκορ βγαίνει μόλις καταγράψεις έσοδα και έξοδα. Μετά από έναν ολόκληρο μήνα γίνεται ακριβές.', 'Your score appears once you record income and expenses. After one full month it becomes accurate.')}</p></div>`;
    return;
  }

  const d = fhs.details || {};
  const score = Math.round(fhs.score);
  const band = score >= 85 ? { k: 'ex', t: L('Εξαιρετική', 'Excellent') }
    : score >= 70 ? { k: 'good', t: L('Καλή', 'Good') }
      : score >= 50 ? { k: 'mid', t: L('Μέτρια', 'Fair') }
        : { k: 'low', t: L('Χρειάζεται προσοχή', 'Needs attention') };
  if (basisEl) {
    basisEl.textContent = d.provisional
      ? L('Προσωρινό · με βάση τον τρέχοντα μήνα', 'Provisional · based on the current month')
      : L('Με βάση ', 'Based on ') + span(d.basisKeys);
  }

  // Sentence a non-expert can read in two seconds.
  const sr = d.savingsRate;
  const life = fhs.lifestyleRunway || 0;
  let s1;
  if (sr == null) s1 = L('Δεν έχεις καταγράψει έσοδα', 'No income recorded');
  else if (sr >= 0.5) s1 = L('Κρατάς πάνω από τα μισά σου έσοδα', 'You keep more than half of your income');
  else if (sr >= 0.2) s1 = L('Κρατάς ένα υγιές μέρος των εσόδων σου', 'You keep a healthy share of your income');
  else if (sr > 0) s1 = L('Κρατάς λίγα από τα έσοδά σου', 'You keep a small part of your income');
  else s1 = L('Ξοδεύεις όσα βγάζεις ή και παραπάνω', 'You spend all you earn or more');
  let s2;
  if (life >= 12) s2 = L('το μαξιλάρι σου καλύπτει πάνω από έναν χρόνο', 'your cushion covers more than a year');
  else if (life >= 6) s2 = L(`το μαξιλάρι σου φτάνει για ${num1(life)} μήνες`, `your cushion lasts ${num1(life)} months`);
  else if (life >= 3) s2 = L(`το μαξιλάρι σου φτάνει για ${num1(life)} μήνες — ο στόχος είναι 6`, `your cushion lasts ${num1(life)} months — the goal is 6`);
  else s2 = L(`το μαξιλάρι σου φτάνει για ${num1(life)} μήνες, κάτω από το ελάχιστο των 3`, `your cushion lasts ${num1(life)} months, under the minimum of 3`);
  const summary = fhs.cushionKnown ? `${s1}${L(' και ', ' and ')}${s2}.` : `${s1}.`;

  let delta = '';
  if (typeof fhs.prevScore === 'number') {
    const dv = score - Math.round(fhs.prevScore);
    const cls = dv > 0 ? 'up' : (dv < 0 ? 'down' : 'flat');
    const icon = dv > 0 ? 'fa-arrow-up' : (dv < 0 ? 'fa-arrow-down' : 'fa-minus');
    const txt = dv === 0 ? L('Ίδιο με πριν έναν μήνα', 'Same as a month ago')
      : `${dv > 0 ? '+' : '−'}${Math.abs(dv)} ${L('από πριν έναν μήνα', 'since a month ago')}`;
    delta = `<span class="fh-delta ${cls}"><i class="fa-solid ${icon}"></i>${txt}</span>`;
  }

  const R = 44, C = 2 * Math.PI * R;
  const ring = `<div class="fh-ring fh-${band.k}"><svg viewBox="0 0 104 104" aria-hidden="true"><circle cx="52" cy="52" r="${R}" class="trk"/><circle cx="52" cy="52" r="${R}" class="val" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - score / 100)).toFixed(2)}"/></svg><div class="fh-ring-n">${score}<small>/100</small></div></div>`;

  const scale = `<div class="fh-scale" aria-hidden="true"><div class="seg low"></div><div class="seg mid"></div><div class="seg good"></div><div class="seg ex"></div><i class="mk" style="left:${Math.min(100, Math.max(0, score))}%"></i></div>
    <div class="fh-scale-l"><span>0</span><span style="left:50%">50</span><span style="left:70%">70</span><span style="left:85%">85</span><span style="left:100%">100</span></div>`;

  // Scale strip used inside each pillar's details: ticks at the thresholds and the user's position.
  const strip = (pos, ticks) => `<div class="fh-strip"><div class="fill" style="width:${Math.min(100, Math.max(0, pos))}%"></div>${ticks.map(t => `<span class="tk" style="left:${t.at}%"><b>${esc(t.top)}</b><em>${esc(t.bot)}</em></span>`).join('')}</div>`;
  const kv = (rows) => `<dl class="fh-kv">${rows.map(r => `<div${r.total ? ' class="tot"' : ''}><dt>${r.k}</dt><dd>${r.v}</dd></div>`).join('')}</dl>`;

  // --- Pillar 1: savings
  const p1 = {
    id: 'sav', icon: 'fa-piggy-bank', name: L('Αποταμίευση', 'Savings'), max: 40, got: fhs.weightedSavings, frac: fhs.savingsRateScore / 100,
    line: sr == null ? L('Δεν υπάρχουν έσοδα για να μετρηθεί.', 'No income to measure.')
      : L(`Κρατάς το <strong>${pct(Math.max(sr, -9.99))}</strong> των εσόδων σου`, `You keep <strong>${pct(Math.max(sr, -9.99))}</strong> of your income`) + (d.provisional ? L(' (τρέχων μήνας).', ' (current month).') : L(` (${span(d.basisKeys)}).`, ` (${span(d.basisKeys)}).`)),
    more: kv([
      { k: L('Έσοδα', 'Income'), v: money(d.income || 0) },
      { k: L('Έξοδα', 'Expenses'), v: money(d.expense || 0) },
      { k: L('Έμειναν', 'Kept'), v: money((d.income || 0) - (d.expense || 0)), total: true },
      { k: L('Ποσοστό αποταμίευσης', 'Savings rate'), v: sr == null ? '—' : pct(sr) }
    ]) + strip((sr == null ? 0 : Math.max(0, sr)) / 0.4 * 100, [
      { at: 25, top: '10%', bot: L('20 μον.', '20 pts') }, { at: 50, top: '20%', bot: L('32 μον.', '32 pts') }, { at: 100, top: '40%+', bot: L('40 μον.', '40 pts') }
    ]) + `<p class="fh-note">${L('Μετράνε μόνο οι ολόκληροι μήνες. Ο τρέχων μήνας μπαίνει όταν κλείσει, γιατί στην αρχή του μήνα ο μισθός έχει μπει αλλά τα περισσότερα έξοδα όχι.', 'Only complete months count. The running month joins when it ends, because early in a month the salary is in but most spending is not.')}</p>`
  };

  // --- Pillar 2: cushion
  const surv = fhs.survivalRunway || 0;
  const p2 = {
    id: 'cush', icon: 'fa-shield-halved', name: L('Μαξιλάρι ασφαλείας', 'Safety cushion'), max: 40, got: fhs.weightedEmergency, frac: fhs.emergencyFundScore / 100,
    line: L(`Όσα έχεις μαζέψει καλύπτουν <strong>${num1(life)} μήνες</strong> όπως ζεις τώρα, ή <strong>${num1(surv)}</strong> μόνο με τα απαραίτητα.`,
      `What you have saved covers <strong>${num1(life)} months</strong> as you live now, or <strong>${num1(surv)}</strong> on essentials only.`),
    more: kv([
      { k: L('Υπόλοιπα που όρισες', 'Balances you set'), v: money(d.declaredBalances || 0) },
      { k: L('Έσοδα − έξοδα από τότε', 'Income − expenses since then'), v: money(d.movedSince || 0) },
      { k: L('Διαθέσιμα', 'Available'), v: money(fhs.liquidBalance || 0), total: true },
      { k: L('Μέσα έξοδα τον μήνα', 'Average monthly spending'), v: money(d.avgMonthlyExpense || 0) },
      { k: L('Από αυτά απαραίτητα', 'Of which essentials'), v: money(d.avgEssentialMonthlyExpense || 0) + (d.essentialEstimated ? ' *' : '') }
    ]) + strip(Math.min(12, life) / 12 * 100, [
      { at: 25, top: L('3 μ.', '3 mo'), bot: L('20 μον.', '20 pts') }, { at: 50, top: L('6 μ.', '6 mo'), bot: L('32 μον.', '32 pts') }, { at: 100, top: L('12 μ.', '12 mo'), bot: L('40 μον.', '40 pts') }
    ]) + `<p class="fh-note">${L('Απαραίτητα: σπίτι, λογαριασμοί, τρόφιμα, υγεία, φόροι, δάνεια, ασφάλειες, μετακίνηση, εκπαίδευση — από το όνομα της κατηγορίας.', 'Essentials: housing, bills, food, health, taxes, loans, insurance, transport, education — from the category name.')}${d.essentialEstimated ? L(' * Δεν βρέθηκαν τέτοιες κατηγορίες, οπότε υπολογίζονται στο 75% των εξόδων.', ' * No such categories found, so they are taken as 75% of spending.') : ''} ${L('Μετράνε μόνο τα πορτοφόλια στα οποία έχεις ορίσει υπόλοιπο.', 'Only wallets with a balance you set are counted.')}</p>`
  };

  if (!fhs.cushionKnown) {
    p2.unknown = true;
    p2.line = L('Δεν ξέρουμε ακόμη πόσα χρήματα έχεις. Προς το παρόν το σκορ βγαίνει από τους άλλους δύο δείκτες.',
      'We do not know yet how much money you have. For now the score comes from the other two pillars.')
      + `<br><button type="button" class="wallet-set-balance" onclick="closeModal('fhs-details-modal', { userInitiated: true }); setTimeout(openSettingsAccountManager, 350)">${L('Όρισε υπόλοιπα', 'Set balances')} ›</button>`;
    p2.more = '';
  }

  // --- Pillar 3: stability
  let line3, more3;
  if (d.stabilityProvisional) {
    line3 = L('Χρειάζονται τουλάχιστον δύο ολόκληροι μήνες για σύγκριση. Ως τότε μετράει αν τα έξοδα μένουν κάτω από τα έσοδα.', 'At least two complete months are needed to compare. Until then it checks that spending stays under income.');
    more3 = '';
  } else {
    const dev = d.expenseDeviation || 0;
    const absPct = pct(Math.abs(dev));
    line3 = dev <= 0.05
      ? (dev < 0
        ? L(`Τα έξοδα του ${mOf(d.lastMonthKey)} ήταν <strong>${absPct} κάτω</strong> από τον μέσο όρο των προηγούμενων μηνών.`,
          `Spending in ${mOf(d.lastMonthKey)} was <strong>${absPct} below</strong> the average of the months before.`)
        : L(`Τα έξοδα του ${mOf(d.lastMonthKey)} ήταν στο ύψος του μέσου όρου των προηγούμενων μηνών.`,
          `Spending in ${mOf(d.lastMonthKey)} was in line with the average of the months before.`))
      : L(`Τα έξοδα του ${mOf(d.lastMonthKey)} ήταν <strong>${absPct} πάνω</strong> από τον μέσο όρο των προηγούμενων μηνών.`,
        `Spending in ${mOf(d.lastMonthKey)} was <strong>${absPct} above</strong> the average of the months before.`);
    more3 = kv([
      { k: L('Έξοδα ', 'Spending in ') + mOf(d.lastMonthKey), v: money(d.lastMonthExpense || 0) },
      { k: L('Μέσος όρος ', 'Average ') + span(d.baselineKeys), v: money(d.baselineExpense || 0) },
      { k: L('Απόκλιση', 'Difference'), v: (dev > 0 ? '+' : dev < 0 ? '−' : '') + absPct, total: true }
    ]) + `<p class="fh-note">${L('Έως +5% από τα συνηθισμένα παίρνει όλες τις μονάδες. Κάθε 1% πάνω από αυτό αφαιρεί 0,4 μονάδες, άρα στο +55% μηδενίζει.', 'Up to +5% over the usual earns full points. Every 1% above that takes 0.4 points off, reaching zero at +55%.')}</p>`;
  }
  const p3 = { id: 'stab', icon: 'fa-chart-line', name: L('Σταθερότητα εξόδων', 'Spending stability'), max: 20, got: fhs.weightedTrend, frac: fhs.expenseTrendScore / 100, line: line3, more: more3 };

  const pillar = (p) => {
    const tone = p.frac >= 0.8 ? 'ok' : (p.frac >= 0.5 ? 'warn' : 'bad');
    return `<div class="fh-p" data-p="${p.id}">
      <button type="button" class="fh-p-head" ${p.more ? `onclick="this.parentNode.classList.toggle('open')"` : ''} aria-expanded="false">
        <span class="fh-p-ic"><i class="fa-solid ${p.icon}"></i></span>
        <span class="fh-p-name">${p.name}</span>
        <span class="fh-p-pts"><b>${p.unknown ? '–' : pts(p.got)}</b>/${p.max}</span>
        ${p.more ? '<i class="fa-solid fa-chevron-down fh-p-chev"></i>' : ''}
      </button>
      <div class="fh-p-bar ${tone}"><div style="width:${p.unknown ? 0 : Math.round(p.frac * 100)}%"></div></div>
      <p class="fh-p-line">${p.line}</p>
      ${p.more ? `<div class="fh-p-more">${p.more}</div>` : ''}
    </div>`;
  };

  // One concrete next step: the pillar with most points still to gain.
  const gains = [
    { p: p1, gap: 40 - fhs.weightedSavings },
    { p: p2, gap: 40 - fhs.weightedEmergency },
    { p: p3, gap: 20 - fhs.weightedTrend }
  ].filter(g => !g.p.unknown).sort((a, b) => b.gap - a.gap);
  let tip;
  const top = gains[0];
  if (p2.unknown) {
    tip = L('Όρισε πόσα έχει τώρα ένα πορτοφόλι σου, για να μετρήσει και το μαξιλάρι ασφαλείας.', 'Set what one of your wallets holds now, so the safety cushion counts too.');
  } else if (top.gap < 0.5) {
    tip = L('Όλοι οι δείκτες είναι στο μέγιστο. Κράτα αυτόν τον ρυθμό — το σκορ ξαναμετριέται κάθε φορά που κλείνει ένας μήνας.', 'Every pillar is at its maximum. Keep this pace — the score is measured again each time a month closes.');
  } else if (top.p.id === 'cush') {
    const target = life < 3 ? 3 : (life < 6 ? 6 : 12);
    const need = Math.max(0, target * (d.avgMonthlyExpense || 0) - Math.max(0, fhs.liquidBalance || 0));
    tip = L(`Για μαξιλάρι <strong>${target} μηνών</strong> χρειάζεσαι ακόμα <strong>${money(need)}</strong>. Μια σταθερή μεταφορά κάθε μήνα σε ξεχωριστό λογαριασμό το κάνει χωρίς να το σκέφτεσαι.`,
      `For a <strong>${target}-month</strong> cushion you need another <strong>${money(need)}</strong>. A fixed monthly transfer to a separate account gets you there without thinking about it.`);
  } else if (top.p.id === 'sav') {
    const goal = (sr == null || sr < 0.2) ? 0.2 : 0.4;
    const months = (d.basisKeys && d.basisKeys.length) || 1;
    const extra = Math.max(0, (goal * (d.income || 0) - ((d.income || 0) - (d.expense || 0))) / months);
    tip = L(`Αν κρατάς το <strong>${pct(goal)}</strong> των εσόδων σου — περίπου <strong>${money(extra)}</strong> περισσότερα τον μήνα — ανεβαίνεις στις ${goal >= 0.4 ? 40 : 32} μονάδες.`,
      `Keeping <strong>${pct(goal)}</strong> of your income — about <strong>${money(extra)}</strong> more a month — takes you to ${goal >= 0.4 ? 40 : 32} points.`);
  } else {
    tip = d.stabilityProvisional
      ? L('Κράτα τα έξοδα κάτω από τα έσοδα και κατέγραψε όλο τον μήνα· στο τέλος του επόμενου μήνα η σύγκριση γίνεται ακριβής.', 'Keep spending under income and record the whole month; by the end of next month the comparison becomes exact.')
      : L(`Τα έξοδα του ${mOf(d.lastMonthKey)} ήταν <strong>${money(Math.max(0, (d.lastMonthExpense || 0) - (d.baselineExpense || 0)))}</strong> πάνω από τα συνηθισμένα. Δες στα Στατιστικά ποια κατηγορία ανέβηκε.`,
        `In ${mOf(d.lastMonthKey)} you spent <strong>${money(Math.max(0, (d.lastMonthExpense || 0) - (d.baselineExpense || 0)))}</strong> more than usual. Check Statistics for the category that rose.`);
  }

  const how = `<details class="fh-how"><summary><span>${L('Πώς υπολογίζεται', 'How it is calculated')}</span><i class="fa-solid fa-chevron-down"></i></summary>
    <div class="fh-formula">${L('Σκορ', 'Score')} = 0,4 × ${L('Αποταμίευση', 'Savings')} + 0,4 × ${L('Μαξιλάρι', 'Cushion')} + 0,2 × ${L('Σταθερότητα', 'Stability')}</div>
    <p>${L('Κάθε δείκτης βαθμολογείται από 0 έως 100 και μετά πολλαπλασιάζεται με το βάρος του. Οι καμπύλες είναι γραμμικές ανάμεσα στα όρια που βλέπεις στις λεπτομέρειες κάθε δείκτη.', 'Each pillar is scored 0–100 and then multiplied by its weight. Between the thresholds shown in each pillar\'s details the curves are linear.')}</p>
    <p>${L('<strong>Αποταμίευση</strong> = (έσοδα − έξοδα) ÷ έσοδα, στους έως 3 τελευταίους ολόκληρους μήνες. <strong>Μαξιλάρι</strong> = διαθέσιμα ÷ μέσα μηνιαία έξοδα των ίδιων μηνών. <strong>Σταθερότητα</strong> = έξοδα του τελευταίου ολόκληρου μήνα σε σχέση με τον μέσο όρο των έως 3 προηγούμενων.', '<strong>Savings</strong> = (income − expenses) ÷ income over the last up to 3 complete months. <strong>Cushion</strong> = available money ÷ average monthly spending of the same months. <strong>Stability</strong> = last complete month\'s spending against the average of the up to 3 before it.')}</p>
    <p>${L('Οι μεταφορές ανάμεσα στα πορτοφόλια σου δεν μετράνε ως έσοδα ή έξοδα. Οι μελλοντικές κινήσεις μετράνε όταν φτάσει η ημερομηνία τους.', 'Transfers between your wallets are not income or spending. Future-dated entries count once their date arrives.')}</p>
    <p class="fh-disc">${L('Ο δείκτης σε βοηθά να βλέπεις την πορεία σου. Δεν είναι επενδυτική ή πιστωτική αξιολόγηση.', 'The score helps you follow your progress. It is not an investment or credit rating.')}</p>
  </details>`;

  root.innerHTML = `
    <section class="fh-hero">
      ${ring}
      <div class="fh-hero-txt">
        <div class="fh-band fh-${band.k}">${band.t}${fhs.isTemporary ? `<span class="fh-prov">${L('προσωρινό', 'provisional')}</span>` : ''}</div>
        <p class="fh-sum">${summary}</p>
        ${delta}
      </div>
    </section>
    ${scale}
    <section class="fh-pillars">${pillar(p1)}${pillar(p2)}${pillar(p3)}</section>
    <section class="fh-tip"><div class="fh-tip-h"><i class="fa-solid fa-location-arrow"></i>${L('Επόμενο βήμα', 'Next step')}</div><p>${tip}</p></section>
    ${how}`;
}

// Savings goal numbers. December counts as one month left, so the sheet keeps
// showing real amounts until the year closes. All amounts in display currency.
function computeSavingsGoal(d) {
  const remaining = Math.max(0, d.target - d.saved);
  const pct = d.target > 0 && d.saved > 0 ? Math.min(100, Math.round((d.saved / d.target) * 100)) : 0;
  const monthsLeft = Math.max(1, 11 - d.month);
  return {
    pct: remaining > 0 ? Math.min(99, pct) : pct,
    requiredMonthly: remaining / monthsLeft,
    achieved: d.target > 0 && remaining <= 0,
    monthsNeeded: remaining > 0 && d.avgMonthly > 0 ? remaining / d.avgMonthly : null
  };
}

// Fills the "Savings Goal & Runway" sheet (#forecast-details-modal).
function renderSavingsGoalModal(d) {
  const el = state.lang === 'el';
  const $ = (id) => document.getElementById(id);
  const put = (id, text) => { const n = $(id); if (n) n.textContent = text; };
  const width = (id, pct) => { const n = $(id); if (n) n.style.width = `${pct}%`; };
  const money = (v) => `${getCurrencySymbol()}\u00a0${formatCurrency(v)}`;
  const goal = computeSavingsGoal(d);

  put('forecast-saved-val', money(d.saved));
  put('forecast-target-val', `/ ${money(d.target)}`);
  put('forecast-goal-pct', `${goal.pct}%`);
  width('forecast-goal-bar', goal.pct);

  const input = $('forecast-target-input');
  if (input && !input.matches(':focus')) input.value = Math.round(d.target);

  put('forecast-required-monthly-val', money(goal.requiredMonthly));
  const timeline = $('forecast-goal-timeline-val');
  if (timeline) {
    if (goal.achieved) {
      timeline.textContent = el ? 'Επιτεύχθηκε!' : 'Achieved!';
      timeline.className = 'good';
    } else if (goal.monthsNeeded == null) {
      timeline.textContent = el ? 'Μη εφικτό (Έλλειμμα)' : 'Not feasible (Deficit)';
      timeline.className = 'bad';
    } else {
      const months = goal.monthsNeeded.toLocaleString(el ? 'el-GR' : 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      timeline.textContent = goal.monthsNeeded <= 1
        ? (el ? 'Λιγότερο από 1 μήνα' : 'Less than 1 month')
        : `${months} ${el ? 'μήνες' : 'months'}`;
      timeline.className = '';
    }
  }

  const explanation = $('forecast-modal-explanation');
  if (explanation) {
    const b = (text) => `<strong>${text}</strong>`;
    const rate = b(`${money(d.avgMonthly)} / ${el ? 'μήνα' : 'month'}`);
    if (!d.scenarios) {
      explanation.innerHTML = el
        ? `Έχετε αποταμιεύσει ${b(money(d.saved))} φέτος, κατά μέσο όρο ${rate}.<br>Η χρονιά κλείνει στις 31 Δεκεμβρίου.`
        : `You have saved ${b(money(d.saved))} this year, ${rate} on average.<br>The year closes on 31 December.`;
    } else {
      const projected = b(money(d.scenarios.expected));
      explanation.innerHTML = el
        ? `Έχετε αποταμιεύσει ${b(money(d.saved))} κατά τους πρώτους ${b(d.month + 1)} μήνες του έτους.<br>Με βάση τον τρέχοντα μέσο ρυθμό σας (${rate}), η προβλεπόμενη αποταμίευση για το τέλος του έτους είναι ${projected}.`
        : `You have saved ${b(money(d.saved))} during the first ${b(d.month + 1)} months of the year.<br>Based on your current average rate (${rate}), the projected savings for the end of the year is ${projected}.`;
    }
  }

  const scenarios = $('forecast-scenarios');
  if (scenarios) scenarios.hidden = !d.scenarios;
  if (d.scenarios) {
    put('forecast-best-val', money(d.scenarios.best));
    put('forecast-expected-val', money(d.scenarios.expected));
    put('forecast-worst-val', money(d.scenarios.worst));
  }

  // The four steps: months of runway where each one opens and completes.
  [[0, 3], [3, 6], [6, 12], [12, 24]].forEach(([from, to], i) => {
    const n = i + 1;
    const card = $(`milestone-step-${n}`);
    if (!card) return;
    const status = d.runwayMonths == null ? 'locked' : d.runwayMonths >= to ? 'achieved' : (d.runwayMonths >= from ? 'active' : 'locked');
    // Never "100%" before the step is really complete.
    const pct = Math.max(0, Math.min(99, Math.round((d.runwayMonths / to) * 100)));
    card.className = `milestone-step-card ${status}`;
    const dot = $(`milestone-step-${n}-dot`);
    if (dot) {
      if (status === 'active') dot.textContent = n;
      else dot.innerHTML = `<i class="fa-solid ${status === 'achieved' ? 'fa-check' : 'fa-lock'}"></i>`;
    }
    width(`milestone-step-${n}-bar`, pct);
    put(`milestone-step-${n}-badge`, status === 'achieved' ? '100%'
      : status === 'locked' ? ''
        : (n === 4 ? (el ? 'Σε εξέλιξη' : 'In progress') : `${pct}%`));
  });
}

function renderAccountsTab() {
  const assetsEl = document.getElementById('accounts-assets-list');
  const liabEl = document.getElementById('accounts-liabilities-list');

  // Anti-flicker signature check — skip full rebuild if data hasn't changed
  const _now = new Date();
  const _acctSig = (state.accounts || []).map(a => `${a.id}_${a.name}_${a.balance}_${a.balance_set_at || ''}_${a.type}`).join('|')
    + '||' + (state.transactions || []).length
    + '||' + (state.overviewYear || _now.getFullYear())
    + '||' + (state.lang || 'el')
    + '||' + (state.currentUser ? state.currentUser.id : 'none')
    + '||' + (state.customSavingsTarget || '')
    + '||' + `${_now.getFullYear()}-${_now.getMonth()}`
    + '||' + getDisplayCurrency();
  if (assetsEl && assetsEl._lastRenderSignature === _acctSig) return;
  if (assetsEl) assetsEl._lastRenderSignature = _acctSig;

  if (assetsEl) assetsEl.innerHTML = '';
  if (liabEl) liabEl.innerHTML = '';

  // Restore collapsible list preferences
  ['income', 'expense'].forEach(type => {
    const isExpanded = localStorage.getItem(`overview_collapse_${type}`) === 'expanded'; // default to false (collapsed)
    const content = document.getElementById(type === 'income' ? 'accounts-assets-list' : 'accounts-liabilities-list');
    const icon = document.getElementById(type === 'income' ? 'collapse-icon-income' : 'collapse-icon-expense');
    if (content && icon) {
      content.classList.toggle('active', isExpanded);
      icon.classList.toggle('active', isExpanded);
    }
  });

  // 1. Calculate current year history values from transactions (excluding transfers)
  const activeTrans = getActiveTransactions();
  const currentYearOverview = state.overviewYear || new Date().getFullYear();

  const nonTransferTrans = activeTrans.filter(t => {
    if (isTransferTransaction(t)) return false;
    if (!t.date) return false;
    const y = parseInt(String(t.date).split('T')[0].split('-')[0], 10);
    return y === currentYearOverview;
  });

  let overallMinDate = null;
  let overallMaxDate = null;
  let overallIncome = 0;
  let overallExpense = 0;

  // Aggregate directly in the display (app) currency so each transaction is
  // converted from its own stored base_currency with the exchange rate when the
  // app currency changes (e.g. 1316 € → ~1420 $).
  const displayCurrency = getDisplayCurrency();
  // FHS and forecast values are computed via CurrencyService.toBase(t), so they
  // are cached in each transaction's `base_currency` (the OLD app currency after
  // a currency change). Convert them from that source currency to the display
  // currency when rendering.
  const fhsSourceCurrency = getTransactionsBaseCurrency(activeTrans);

  nonTransferTrans.forEach(t => {
    if (!t.date) return;
    if (!overallMinDate || t.date < overallMinDate) overallMinDate = t.date;
    if (!overallMaxDate || t.date > overallMaxDate) overallMaxDate = t.date;

    const amt = CurrencyService.displayAmount(t, displayCurrency);
    if (t.type === 'income') {
      overallIncome += amt;
    } else if (t.type === 'expense') {
      overallExpense += amt;
    }
  });

  const overallNet = overallIncome - overallExpense;

  const titleEl = document.getElementById('dynamic-overview-title');
  if (titleEl) {
    titleEl.textContent = state.lang === 'el' ? 'ΕΠΙΣΚΟΠΗΣΗ' : 'OVERVIEW';
  }
  const subtitleEl = document.getElementById('dynamic-overview-subtitle');
  if (subtitleEl) {
    subtitleEl.textContent = state.lang === 'el' ? `Έτος ${currentYearOverview}` : `Year ${currentYearOverview}`;
  }

  // Set selected year title
  const yearTitleEl = document.getElementById('overview-year-title');
  if (yearTitleEl) {
    yearTitleEl.textContent = currentYearOverview;
  }

  // 2. Set the overall history period (From 01/01/YYYY to today)
  const overallDatesEl = document.getElementById('overall-history-dates');
  const overallMathEl = document.getElementById('overall-history-math');

  if (overallDatesEl) {
    overallDatesEl.textContent = state.lang === 'el' ? `Περίοδος: 01/01/${currentYearOverview} - Σήμερα` : `Period: 01/01/${currentYearOverview} - Today`;
  }

  if (overallMathEl) {
    overallMathEl.style.display = 'none';
  }

  // 3. Populate the top card overall columns (Income, Expenses, Net Balance)
  document.getElementById('total-assets-val').textContent = `${getCurrencySymbol()} ${formatDisplayAmount(overallIncome, displayCurrency)}`;
  document.getElementById('total-liabilities-val').textContent = `${getCurrencySymbol()} ${formatDisplayAmount(overallExpense, displayCurrency)}`;
  const netElContainer = document.getElementById('total-net-val-container');
  const netEl = document.getElementById('total-net-val');
  if (netEl) netEl.textContent = `${getCurrencySymbol()} ${formatDisplayAmount(overallNet, displayCurrency)}`;
  if (netElContainer) {
    netElContainer.className = overallNet >= 0 ? 'overview-val' : 'overview-val negative';
  }

  const incomeSecTotal = document.getElementById('income-section-total');
  if (incomeSecTotal) incomeSecTotal.textContent = `${getCurrencySymbol()} ${formatDisplayAmount(overallIncome, displayCurrency)}`;
  const expenseSecTotal = document.getElementById('expense-section-total');
  if (expenseSecTotal) expenseSecTotal.textContent = `${getCurrencySymbol()} ${formatDisplayAmount(overallExpense, displayCurrency)}`;

  // 3b. Multi-currency: Net Worth across all accounts (converted to base currency).
  // Only shown when multi-currency is enabled AND at least one account uses a
  // different currency than the base currency.
  const netWorthRow = document.getElementById('multi-currency-net-worth-row');
  const netWorthVal = document.getElementById('multi-currency-net-worth-val');
  if (netWorthRow && netWorthVal) {
    const baseCurrency = localStorage.getItem('app_currency') || 'EUR';
    const hasForeignAccounts = (state.accounts || []).some(a => (a.currency || baseCurrency) !== baseCurrency);
    if (hasForeignAccounts) {
      const netWorth = computeNetWorth();
      if (netWorth != null) {
        netWorthRow.style.display = '';
        const displayCurrency = getDisplayCurrency();
        const displayVal = displayAmountInDisplayCurrency(netWorth);
        netWorthVal.textContent = `${CurrencyService.getSymbol(displayCurrency)} ${formatCurrency(displayVal != null ? displayVal : netWorth)}`;
        netWorthVal.style.color = netWorth >= 0 ? 'var(--blue-positive, #10b981)' : 'var(--red-negative, #ff5b5b)';
      } else {
        netWorthRow.style.display = 'none';
      }
    } else {
      netWorthRow.style.display = 'none';
    }
  }

  // --- FINANCIAL HEALTH SCORE CALCULATIONS & RENDERING ---
  const today = new Date();
  const currentYear = today.getFullYear();
  const currentMonth = today.getMonth();
  const hasHistoricalData = activeTrans.some(t => {
    if (!t.date || isTransferTransaction(t)) return false;
    const datePart = String(t.date || '').split('T')[0].split(' ')[0];
    const parts = datePart.split('-');
    if (parts.length !== 3) return false;
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    // Only check historical months within the current calendar year to prevent score dilution
    return y === currentYear && m < currentMonth;
  });

  const fhs = calculateFinancialHealthScore(activeTrans, state.accounts, hasHistoricalData);
  state.currentFhs = fhs; // Save globally so click listeners can read it

  const scoreEl = document.getElementById('fhs-score-value');
  const labelEl = document.getElementById('fhs-label');
  const hintEl = document.getElementById('fhs-hint');

  const scoreStr = typeof fhs.score === 'number' ? Math.round(fhs.score) + '/100' : (fhs.displayScore || '--');
  if (scoreEl) scoreEl.textContent = scoreStr;
  if (labelEl) labelEl.textContent = fhs.label;
  if (hintEl) {
    if (fhs.isNoData) {
      hintEl.textContent = state.lang === 'el'
        ? 'Καταχωρήστε τα πρώτα σας έσοδα και έξοδα για να υπολογιστεί το σκορ'
        : 'Add your first income and expenses to calculate your score';
    } else if (fhs.isTemporary) {
      hintEl.textContent = state.lang === 'el'
        ? 'Προσωρινό σκορ βάσει των πρώτων δεδομένων'
        : 'Temporary score based on initial data';
    } else {
      hintEl.textContent = state.lang === 'el'
        ? 'Βασίζεται στο ρυθμό αποταμίευσης και το ταμείο έκτακτης ανάγκης'
        : 'Based on savings rate and emergency fund';
    }
  }

  // Financial Health window (drawn whole; see renderFhsModal below)
  try { renderFhsModal(fhs, fhsSourceCurrency); } catch (e) { console.warn('[FHS] render failed', e); }

  // --- SPENDING ADVISOR LOGIC ---
  const todayDate = new Date();
  const currYear = todayDate.getFullYear();
  const currMonth = todayDate.getMonth(); // 0-11

  const prevMonthDate = new Date(currYear, currMonth - 1, 1);
  const prevYearNum = prevMonthDate.getFullYear();
  const prevMonthNum = prevMonthDate.getMonth();

  const currMonthExpenses = {};
  const prevMonthExpenses = {};

  // Aggregate in the display (app) currency so the advisor comparison reflects
  // the exchange rate when the app currency changes.
  // NOTE: `displayCurrency` is already declared earlier in renderAccountsTab.

  activeTrans.forEach(t => {
    if (t.type !== 'expense' || !t.date) return;
    const datePart = String(t.date || '').split('T')[0].split(' ')[0];
    const parts = datePart.split('-');
    if (parts.length !== 3) return;
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    const amt = CurrencyService.displayAmount(t, displayCurrency);
    const cat = t.category || '';

    if (y === currYear && m === currMonth) {
      currMonthExpenses[cat] = (currMonthExpenses[cat] || 0) + amt;
    } else if (y === prevYearNum && m === prevMonthNum) {
      prevMonthExpenses[cat] = (prevMonthExpenses[cat] || 0) + amt;
    }
  });

  // Determine the comparison category: prefer the category with the largest
  // month-over-month increase, otherwise fall back to the top spending
  // category of the current month so the comparison always has content.
  let maxIncreaseCat = null;
  let maxIncreaseAmt = 0;

  Object.keys(currMonthExpenses).forEach(cat => {
    const currAmt = currMonthExpenses[cat] || 0;
    const prevAmt = prevMonthExpenses[cat] || 0;
    const diff = currAmt - prevAmt;
    if (diff > maxIncreaseAmt) {
      maxIncreaseAmt = diff;
      maxIncreaseCat = cat;
    }
  });

  // If there is no increase, fall back to the top current-month category so the
  // comparison bars always render below the advisor.
  if (!maxIncreaseCat || maxIncreaseAmt <= 0) {
    let topCat = null;
    let topAmt = 0;
    Object.keys(currMonthExpenses).forEach(cat => {
      const amt = currMonthExpenses[cat] || 0;
      if (amt > topAmt) {
        topAmt = amt;
        topCat = cat;
      }
    });
    if (topCat) {
      maxIncreaseCat = topCat;
      maxIncreaseAmt = (currMonthExpenses[topCat] || 0) - (prevMonthExpenses[topCat] || 0);
    }
  }

  const hasComparison = !!maxIncreaseCat;

  let advisorText = '';
  const advisorEl = document.getElementById('advisor-text');
  const cardEl = document.getElementById('advisor-card');
  const chevronEl = document.getElementById('advisor-chevron');
  const expandedContentEl = document.getElementById('advisor-expanded-content');

  if (hasComparison) {
    const prevAmt = prevMonthExpenses[maxIncreaseCat] || 0;
    const currAmt = currMonthExpenses[maxIncreaseCat] || 0;
    const diffAmt = currAmt - prevAmt;
    const isIncrease = diffAmt > 0;
    const pctVal = prevAmt > 0 ? Math.round((diffAmt / prevAmt) * 100) : null;
    const pctStr = pctVal !== null ? `${Math.abs(pctVal)}%` : '';

    // Clean emojis from category name for advice matching
    // Shown to the user: translated name (stored categories are Greek keys).
    const advisorCatLabel = (typeof getCategoryDisplayName === 'function') ? getCategoryDisplayName(maxIncreaseCat) : maxIncreaseCat;
    const cleanCat = maxIncreaseCat.replace(/[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDD10-\uDDFF]/g, '').trim().toUpperCase();

    // Map keywords to advice
    let grConsequence = "θα μειώσει το ποσοστό αποταμίευσής σου";
    let grAdvice = "έλεγξε τις επιμέρους συναλλαγές για να εντοπίσεις πού οφείλεται η αύξηση";
    let enConsequence = "will lower your savings rate";
    let enAdvice = "review individual transactions to identify what drove the increase";

    if (cleanCat.includes('ΣΠΙΤΙ') || cleanCat.includes('HOME') || cleanCat.includes('HOUSE')) {
      grConsequence = "θα επιβαρύνει σημαντικά τις σταθερές σου υποχρεώσεις";
      grAdvice = "προσπάθησε να ελέγξεις την κατανάλωση ρεύματος/θέρμανσης ή να συγκρίνεις παρόχους";
      enConsequence = "will heavily weigh on your fixed obligations";
      enAdvice = "try checking electricity/heating usage or compare utility providers";
    } else if (cleanCat.includes('ΔΙΑΤΡΟΦΗ') || cleanCat.includes('SUPERMARKET') || cleanCat.includes('MARKET') || cleanCat.includes('FOOD')) {
      grConsequence = "θα επηρεάσει άμεσα το μηνιαίο σου δείκτη αποταμίευσης";
      grAdvice = "σκέψου να προγραμματίσεις τα γεύματα της εβδομάδας (meal prep) ή να περιορίσεις 1-2 παραγγελίες delivery";
      enConsequence = "will directly affect your monthly savings rate";
      enAdvice = "consider planning your weekly meals (meal prep) or cutting 1-2 delivery orders";
    } else if (cleanCat.includes('ΑΥΤΟΚΙΝΗΤΟ') || cleanCat.includes('CAR') || cleanCat.includes('ΜΕΤΑΚΙΝΗΣΗ') || cleanCat.includes('TRANSPORT')) {
      grConsequence = "θα αυξήσει τα πάγια έξοδα μετακίνησής σου";
      grAdvice = "προσπάθησε να ομαδοποιήσεις τις διαδρομές σου ή να επιλέξεις εναλλακτικούς τρόπους μετακίνησης όπου είναι εφικτό";
      enConsequence = "will increase your fixed transportation costs";
      enAdvice = "try bundling your trips or using alternative transportation methods where possible";
    } else if (cleanCat.includes('ΔΙΑΣΚΕΔΑΣΗ') || cleanCat.includes('ΕΞΟΔΟΙ') || cleanCat.includes('ENTERTAINMENT') || cleanCat.includes('LEISURE')) {
      grConsequence = "μειώνει γρήγορα το διαθέσιμο υπόλοιπό σου για αποταμίευση";
      grAdvice = "θέσε ένα σαφές εβδομαδιαίο όριο εξόδων για τις εξόδους σου αυτόν τον μήνα";
      enConsequence = "quickly depletes your available balance for savings";
      enAdvice = "set a clear weekly spending limit for your outings this month";
    } else if (cleanCat.includes('ΠΡΟΣΩΠΙΚΗ') || cleanCat.includes('ΦΡΟΝΤΙΔΑ') || cleanCat.includes('SHOPPING') || cleanCat.includes('CLOTHES') || cleanCat.includes('PERSONAL')) {
      grConsequence = "θα στερήσει πόρους από τους μελλοντικούς σου στόχους";
      grAdvice = "κάνε μια λίστα με τα απολύτως απαραίτητα πριν τις επόμενες αγορές σου και απόφυγε τις παρορμητικές αγορές";
      enConsequence = "will drain resources from your future goals";
      enAdvice = "make a list of absolute essentials before your next purchase and avoid impulsive buying";
    } else if (cleanCat.includes('ΤΕΧΝΟΛΟΓΙΑ') || cleanCat.includes('TECH') || cleanCat.includes('GADGET')) {
      grConsequence = "δημιουργεί μια προσωρινή αλλά μεγάλη πίεση στο ταμείο σου";
      grAdvice = "απόφυγε νέες αγορές τεχνολογίας αυτόν τον μήνα και προτίμησε να αποσβέσεις την τρέχουσα αγορά";
      enConsequence = "creates temporary but high pressure on your funds";
      enAdvice = "avoid new tech purchases this month and allow your current spending to amortize";
    } else if (cleanCat.includes('ΣΥΝΔΡΟΜΕΣ') || cleanCat.includes('SUBSCRIPTION')) {
      grConsequence = "δημιουργεί αθόρυβη, μόνιμη διαρροή χρημάτων";
      grAdvice = "έλεγξε ποιες συνδρομές δεν χρησιμοποιείς συχνά και κάνε προσωρινή ακύρωση/διακοπή";
      enConsequence = "creates a quiet, permanent money leak";
      enAdvice = "review which subscriptions you don't use regularly and cancel/pause them";
    } else if (cleanCat.includes('ΓΥΜΝΑΣΤΗΡΙΟ') || cleanCat.includes('GYM') || cleanCat.includes('ΥΓΕΙΑ') || cleanCat.includes('HEALTH')) {
      grConsequence = "είναι επένδυση, αλλά επηρεάζει τη βραχυπρόθεσμη ρευστότητά σου";
      grAdvice = "αξιολόγησε αν υπάρχουν πιο οικονομικά πακέτα συνδρομών ή οικογενειακά προγράμματα";
      enConsequence = "is an investment, but impacts your short-term liquidity";
      enAdvice = "evaluate if there are cheaper subscription packages or family plans";
    }

    if (state.lang === 'el') {
      if (isIncrease) {
        const pctPart = pctStr ? ` κατά **${pctStr}**` : '';
        advisorText = `Τα έξοδα στην κατηγορία **${advisorCatLabel}** ανέβηκαν${pctPart} (+${formatDisplayAmount(diffAmt, displayCurrency)}) αυτόν τον μήνα. Αν συνεχιστεί, ${grConsequence} — ${grAdvice}.`;
      } else if (diffAmt < 0) {
        const pctPart = pctStr ? ` κατά **${pctStr}**` : '';
        advisorText = `Τα έξοδα στην κατηγορία **${advisorCatLabel}** μειώθηκαν${pctPart} (−${formatDisplayAmount(Math.abs(diffAmt), displayCurrency)}) σε σχέση με τον προηγούμενο μήνα. Συνέχισε έτσι!`;
      } else {
        advisorText = `Τα έξοδα στην κατηγορία **${advisorCatLabel}** παρέμειναν σταθερά σε σχέση με τον προηγούμενο μήνα. Συνέχισε έτσι!`;
      }
    } else {
      if (isIncrease) {
        const pctPart = pctStr ? ` by **${pctStr}**` : '';
        advisorText = `Expenses in **${advisorCatLabel}** rose${pctPart} (+${formatDisplayAmount(diffAmt, displayCurrency)}) this month. If this continues, it ${enConsequence} — ${enAdvice}.`;
      } else if (diffAmt < 0) {
        const pctPart = pctStr ? ` by **${pctStr}**` : '';
        advisorText = `Expenses in **${advisorCatLabel}** decreased${pctPart} (−${formatDisplayAmount(Math.abs(diffAmt), displayCurrency)}) compared to last month. Keep it up!`;
      } else {
        advisorText = `Expenses in **${advisorCatLabel}** stayed flat compared to last month. Keep it up!`;
      }
    }

    // Enable interaction (always expandable so the comparison is reachable)
    if (cardEl) {
      cardEl.classList.add('interactive');
      cardEl.onclick = () => {
        const isExpanded = cardEl.classList.toggle('expanded');
        if (chevronEl) {
          chevronEl.classList.toggle('rotated', isExpanded);
        }
      };
    }
    if (chevronEl) {
      chevronEl.style.display = 'inline-block';
    }

    // Populate Top 3 Transactions list
    const currentMonthTrans = activeTrans.filter(t => {
      if (t.type !== 'expense' || !t.date || t.category !== maxIncreaseCat) return false;
      const datePart = String(t.date || '').split('T')[0].split(' ')[0];
      const parts = datePart.split('-');
      if (parts.length !== 3) return false;
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      return y === currYear && m === currMonth;
    });

    const topTrans = currentMonthTrans
      .sort((a, b) => (parseFloat(b.amount) || 0) - (parseFloat(a.amount) || 0))
      .slice(0, 3);

    const topTransListEl = document.getElementById('advisor-top-transactions-list');
    const transSectionEl = document.getElementById('advisor-transactions-section');
    if (topTransListEl && transSectionEl) {
      if (topTrans.length > 0) {
        transSectionEl.style.display = 'block';
        topTransListEl.innerHTML = topTrans.map(t => {
          const dateObj = new Date(t.date);
          const formattedDate = dateObj.toLocaleDateString(state.lang === 'el' ? 'el-GR' : 'en-US', { day: '2-digit', month: '2-digit' });

          const translatedSub = getSubcategoryDisplayName(t.subcategory, t.category);
          const translatedCat = getCategoryDisplayName(t.category);
          const displayTitle = (t.note && t.note.trim()) ? t.note.trim()
            : (t.description && t.description.trim()) ? t.description.trim()
              : (translatedSub && translatedSub.trim()) ? translatedSub.trim()
                : (translatedCat || '');

          return `
            <div class="advisor-trans-row">
              <span class="advisor-trans-desc">${escapeHtml(formattedDate)} - ${escapeHtml(displayTitle)}</span>
              <span class="advisor-trans-amount">${formatDisplayAmount(CurrencyService.displayAmount(t, displayCurrency), displayCurrency)}</span>
            </div>
          `;
        }).join('');
      } else {
        transSectionEl.style.display = 'none';
        topTransListEl.innerHTML = '';
      }
    }

    // Populate Month comparison bars
    const maxVal = Math.max(prevAmt, currAmt, 1);
    const prevPct = Math.round((prevAmt / maxVal) * 100);
    const currPct = Math.round((currAmt / maxVal) * 100);

    const barsEl = document.getElementById('advisor-comparison-bars');
    if (barsEl) {
      const prevLabel = state.lang === 'el' ? 'Προηγούμενος' : 'Previous';
      const currLabel = state.lang === 'el' ? 'Τρέχων' : 'Current';

      barsEl.innerHTML = `
        <div class="advisor-bar-row previous">
          <span class="advisor-bar-label">${prevLabel}</span>
          <div class="advisor-bar-container">
            <div class="advisor-bar" style="width: ${prevPct}%;"></div>
          </div>
          <span class="advisor-bar-val">${formatDisplayAmount(prevAmt, displayCurrency)}</span>
        </div>
        <div class="advisor-bar-row current">
          <span class="advisor-bar-label">${currLabel}</span>
          <div class="advisor-bar-container">
            <div class="advisor-bar" style="width: ${currPct}%;"></div>
          </div>
          <span class="advisor-bar-val">${formatDisplayAmount(currAmt, displayCurrency)}</span>
        </div>
      `;
    }

    // Setup action button
    const actionBtn = document.getElementById('advisor-action-btn');
    if (actionBtn) {
      actionBtn.onclick = (e) => {
        e.stopPropagation();
        const catFilter = document.getElementById('search-filter-category');
        if (catFilter) {
          catFilter.value = maxIncreaseCat;
          handleSearchChange();
        }
        switchTab('trans');
      };
    }
  } else {
    advisorText = state.lang === 'el'
      ? "Δεν υπάρχουν ακόμη έξοδα αυτόν τον μήνα για σύγκριση."
      : "No expenses yet this month to compare.";

    // Disable interaction
    if (cardEl) {
      cardEl.classList.remove('interactive');
      cardEl.classList.remove('expanded');
      cardEl.onclick = null;
    }
    if (chevronEl) {
      chevronEl.style.display = 'none';
      chevronEl.classList.remove('rotated');
    }
  }

  if (advisorEl) {
    let html = advisorText.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    if (hasComparison && maxIncreaseAmt > 0) {
      const discussText = '<i class="fa-regular fa-comment" style="margin-right:4px;"></i>' + (state.lang === 'el' ? 'Συζήτησέ το' : 'Discuss it');
      const discussQuery = state.lang === 'el'
        ? `Γιατί αυξήθηκαν οι ${maxIncreaseCat} μου αυτόν τον μήνα;`
        : `Why did my ${maxIncreaseCat} increase this month?`;
      html += ` <button type="button" class="advisor-discuss-btn" onclick="event.stopPropagation(); openAdvisorChat('${discussQuery}');">${discussText}</button>`;
    }
    advisorEl.innerHTML = html;
  }

  // --- FORECASTING CALCULATIONS & RENDERING ---
  const forecast = calculateForecasting(activeTrans, hasHistoricalData);
  const targetYearEl = document.getElementById('forecast-target-year');
  if (targetYearEl) targetYearEl.textContent = currentYear;

  // Calculate 2025 savings
  let targetSavings = 15000; // default fallback
  const prevYear = currentYear - 1;
  let prevYearIncome = 0;
  let prevYearExpense = 0;
  activeTrans.forEach(t => {
    if (!t.date || isTransferTransaction(t)) return;
    const parts = String(t.date || '').split('T')[0].split(' ')[0].split('-');
    if (parts.length === 3 && parseInt(parts[0], 10) === prevYear) {
      const amt = CurrencyService.toBase(t);
      if (t.type === 'income') prevYearIncome += amt;
      else if (t.type === 'expense') prevYearExpense += amt;
    }
  });
  const prevYearSavings = prevYearIncome - prevYearExpense;

  // Check localstorage custom target first
  const customTarget = localStorage.getItem('overview_savings_target');
  const monthlyGoal = localStorage.getItem('ba_monthly_savings_goal');
  if (customTarget && parseFloat(customTarget) > 0) {
    targetSavings = parseFloat(customTarget);
  } else if (monthlyGoal && parseFloat(monthlyGoal) > 0) {
    targetSavings = parseFloat(monthlyGoal) * 12;
  } else if (prevYearSavings > 0) {
    targetSavings = Math.round(prevYearSavings);
  }
  // Convert the target to the display currency so the progress bar and target
  // input stay consistent with `overallNet` (which is aggregated in the display
  // currency). `targetSavings` is derived from prev-year values in the OLD base
  // currency (via CurrencyService.toBase).
  const targetSavingsDisplay = displayAmountInDisplayCurrency(targetSavings, fhsSourceCurrency);
  if (targetSavingsDisplay != null) {
    targetSavings = targetSavingsDisplay;
  }

  const normalStateEl = document.getElementById('forecast-normal-state');
  const yearendStateEl = document.getElementById('forecast-yearend-state');

  if (forecast.isYearEnd) {
    if (normalStateEl) normalStateEl.style.display = 'none';
    if (yearendStateEl) {
      yearendStateEl.style.display = 'block';
      const msgEl = document.getElementById('forecast-yearend-msg');
      if (msgEl) msgEl.textContent = forecast.message;
    }
  } else {
    if (yearendStateEl) yearendStateEl.style.display = 'none';
    if (normalStateEl) {
      normalStateEl.style.display = 'block';

      let progressPct = 0;
      if (targetSavings > 0 && overallNet > 0) {
        progressPct = Math.max(0, Math.min(100, Math.round((overallNet / targetSavings) * 100)));
      }

      const progressBarEl = document.getElementById('forecast-progress-bar');
      if (progressBarEl) progressBarEl.style.width = `${progressPct}%`;

      const progressBadgeEl = document.getElementById('forecast-progress-badge');
      if (progressBadgeEl) {
        progressBadgeEl.textContent = `${progressPct}%`;
        const clampedBadgePct = Math.max(7, Math.min(93, progressPct));
        progressBadgeEl.style.left = `${clampedBadgePct}%`;
      }

      const projectedValEl = document.getElementById('forecast-projected-val');
      if (projectedValEl) {
        projectedValEl.textContent = formatDisplayAmount(forecast.projectedSavings, fhsSourceCurrency);
      }
    }
  }

  // ============================================================
  // UNIFIED RUNWAY & SAVINGS GOAL CARD + MILESTONES LADDER
  // ============================================================
  const stsOverviewCard = document.getElementById('safe-to-spend-overview-card');
  const runwayCardTitle = document.getElementById('runway-card-title');
  const runwayCardSubtitle = document.getElementById('runway-card-subtitle');
  const runwayHealthBadge = document.getElementById('runway-health-badge');
  const runwayHealthDot = document.getElementById('runway-health-dot');
  const runwayHealthScoreVal = document.getElementById('runway-health-score-val');
  const runwayMonthsLabel = document.getElementById('runway-months-label');
  const runwayMonthsVal = document.getElementById('runway-months-val');
  const runwayMonthsUnit = document.getElementById('runway-months-unit');
  const runwayMonthsSub = document.getElementById('runway-months-sub');
  const runwayGoalLabel = document.getElementById('runway-goal-label');
  const runwaySavedVal = document.getElementById('runway-saved-val');
  const runwayTargetVal = document.getElementById('runway-target-val');
  const runwayTargetSub = document.getElementById('runway-target-sub');
  const runwayProgressBar = document.getElementById('runway-progress-bar');
  const runwayMilestoneIcon = document.getElementById('runway-milestone-icon');
  const runwayMilestoneTitle = document.getElementById('runway-milestone-title');
  const runwayMilestoneStatus = document.getElementById('runway-milestone-status');

  // From here on these lines hold live figures: the language pass must not write
  // their start-up placeholders ("Ορόσημο 1", "0% του ετήσιου στόχου") over them.
  [runwayCardSubtitle, runwayMonthsSub, runwayTargetSub, runwayMilestoneTitle, runwayMilestoneStatus].forEach(el => {
    if (el && typeof el.removeAttribute === 'function') el.removeAttribute('data-i18n');
  });

  const isHistoricalYear = currentYearOverview < currentYear;
  // No declared wallet balance: ask for one instead of showing months that may be wrong.
  const cushionUnknown = !isHistoricalYear && !fhs.isNoData && !fhs.cushionKnown;
  if (runwayMonthsVal && runwayMonthsVal.classList) runwayMonthsVal.classList.toggle('runway-unknown', cushionUnknown);
  if (runwayMonthsSub) {
    if (runwayMonthsSub.classList) runwayMonthsSub.classList.toggle('runway-set-balance', cushionUnknown);
    runwayMonthsSub.onclick = cushionUnknown
      ? (e) => { e.stopPropagation(); openSettingsAccountManager(); }
      : null;
  }

  if (isHistoricalYear) {
    // 1. In historical year (e.g. 2025), hide Safe-to-Spend
    if (stsOverviewCard) {
      stsOverviewCard.style.display = 'none';
    }

    if (runwayCardTitle) {
      runwayCardTitle.textContent = state.lang === 'el' ? `Απολογισμός Έτους ${currentYearOverview}` : `Year Review ${currentYearOverview}`;
    }
    if (runwayCardSubtitle) {
      runwayCardSubtitle.textContent = state.lang === 'el' ? 'Ιστορικό Αποταμίευσης' : 'Historical Savings';
    }
    if (runwayHealthBadge) {
      runwayHealthBadge.style.display = 'none';
    }

    if (runwayMonthsLabel) {
      runwayMonthsLabel.textContent = state.lang === 'el' ? 'Καθαρή Αποταμίευση' : 'Net Savings';
    }
    if (runwayMonthsVal) {
      runwayMonthsVal.textContent = formatDisplayAmount(overallNet, displayCurrency);
      runwayMonthsVal.style.color = overallNet >= 0 ? 'var(--blue-positive)' : 'var(--red-negative)';
    }
    if (runwayMonthsUnit) {
      runwayMonthsUnit.textContent = getCurrencySymbol();
      runwayMonthsUnit.style.color = overallNet >= 0 ? 'var(--blue-positive)' : 'var(--red-negative)';
    }
    if (runwayMonthsSub) {
      runwayMonthsSub.textContent = overallNet >= 0
        ? (state.lang === 'el' ? 'Θετικό κλείσιμο έτους' : 'Positive year close')
        : (state.lang === 'el' ? 'Έλλειμμα έτους' : 'Year deficit');
    }

    if (runwayGoalLabel) {
      runwayGoalLabel.textContent = state.lang === 'el' ? 'Στόχος Έτους' : 'Year Target';
    }
    if (runwaySavedVal) {
      runwaySavedVal.textContent = `${getCurrencySymbol()} ${formatDisplayAmount(overallNet, displayCurrency)}`;
    }
    if (runwayTargetVal) {
      runwayTargetVal.textContent = `/ ${getCurrencySymbol()} ${formatDisplayAmount(targetSavings, displayCurrency)}`;
    }

    const histPct = targetSavings > 0 ? Math.max(0, Math.min(100, Math.round((overallNet / targetSavings) * 100))) : (overallNet > 0 ? 100 : 0);
    if (runwayTargetSub) {
      runwayTargetSub.textContent = `${histPct}% ${state.lang === 'el' ? 'επίτευξη στόχου' : 'goal achieved'}`;
    }
    if (runwayProgressBar) {
      runwayProgressBar.style.width = `${histPct}%`;
    }

    if (runwayMilestoneIcon) {
      runwayMilestoneIcon.textContent = overallNet >= targetSavings ? '🎉' : (overallNet > 0 ? '👍' : '⚠️');
    }
    if (runwayMilestoneTitle) {
      runwayMilestoneTitle.textContent = state.lang === 'el' ? `Απολογισμός ${currentYearOverview}` : `Summary ${currentYearOverview}`;
    }
    if (runwayMilestoneStatus) {
      runwayMilestoneStatus.textContent = overallNet >= targetSavings
        ? (state.lang === 'el' ? 'Επιτεύχθηκε! ✅' : 'Achieved! ✅')
        : (overallNet > 0 ? (state.lang === 'el' ? 'Πλεόνασμα' : 'Surplus') : (state.lang === 'el' ? 'Έλλειμμα' : 'Deficit'));
    }
  } else {
    // 2. Current Year: Safe-to-Spend is visible
    if (stsOverviewCard) {
      stsOverviewCard.style.display = 'flex';
    }

    if (runwayCardTitle) {
      runwayCardTitle.textContent = state.lang === 'el' ? 'Στόχος Αποταμίευσης & Μαξιλάρι' : 'Savings Goal & Runway';
    }
    if (runwayCardSubtitle) {
      runwayCardSubtitle.textContent = state.lang === 'el' ? `Οικονομική Ασφάλεια ${currentYear}` : `Financial Security ${currentYear}`;
    }
    if (runwayHealthBadge) {
      runwayHealthBadge.style.display = 'inline-flex';
    }

    // Financial Health Score
    const scoreVal = typeof fhs.score === 'number' ? Math.round(fhs.score) : null;
    if (runwayHealthScoreVal) {
      runwayHealthScoreVal.textContent = scoreVal != null ? `${scoreVal}/100` : (fhs.displayScore || '--');
      const scoreColor = scoreVal != null ? (scoreVal >= 75 ? '#34d399' : (scoreVal >= 50 ? '#f59e0b' : '#f43f5e')) : '#34d399';
      runwayHealthScoreVal.style.color = scoreColor;
      if (runwayHealthDot) {
        runwayHealthDot.style.background = scoreColor;
        runwayHealthDot.style.boxShadow = `0 0 8px ${scoreColor}`;
      }
    }

    // Runway Months
    const rawRunway = fhs.lifestyleRunway || 0;
    const monthsNum = isFinite(rawRunway) ? Math.min(99, Math.max(0, Math.round(rawRunway * 10) / 10)) : 0;
    if (runwayMonthsLabel) {
      runwayMonthsLabel.textContent = state.lang === 'el' ? 'Μαξιλάρι Ασφαλείας' : 'Safety Runway';
    }
    if (runwayMonthsVal) {
      runwayMonthsVal.textContent = fhs.isNoData ? '--' : monthsNum.toLocaleString(state.lang === 'el' ? 'el-GR' : 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      runwayMonthsVal.style.color = 'var(--text-primary)';
    }
    if (runwayMonthsUnit) {
      runwayMonthsUnit.textContent = state.lang === 'el' ? 'Μήνες' : 'Months';
      runwayMonthsUnit.style.color = '#818cf8';
    }
    if (runwayMonthsSub) {
      const survMonths = isFinite(fhs.survivalRunway) ? Math.round(fhs.survivalRunway * 10) / 10 : 0;
      runwayMonthsSub.textContent = state.lang === 'el'
        ? `Βασική επιβίωση: ${survMonths.toFixed(1)} μήνες`
        : `Survival: ${survMonths.toFixed(1)} mo`;
    }

    // Savings Goal
    if (runwayGoalLabel) {
      runwayGoalLabel.textContent = state.lang === 'el' ? 'Αποταμίευση Έτους' : 'Year Savings';
    }
    if (runwaySavedVal) {
      runwaySavedVal.textContent = `${getCurrencySymbol()} ${formatDisplayAmount(overallNet, displayCurrency)}`;
    }
    if (runwayTargetVal) {
      runwayTargetVal.textContent = `/ ${getCurrencySymbol()} ${formatDisplayAmount(targetSavings, displayCurrency)}`;
    }

    let progressPct = 0;
    if (targetSavings > 0 && overallNet > 0) {
      progressPct = Math.max(0, Math.min(100, Math.round((overallNet / targetSavings) * 100)));
    }
    if (runwayTargetSub) {
      runwayTargetSub.textContent = `${progressPct}% ${state.lang === 'el' ? 'του ετήσιου στόχου' : 'of annual target'}`;
    }
    if (runwayProgressBar) {
      runwayProgressBar.style.width = `${progressPct}%`;
    }

    // Active Milestone Pill
    let mIcon = 'fa-shield-halved';
    let mTitle = state.lang === 'el' ? 'Ορόσημο 1: Ταμείο Ανάγκης (3 μήνες)' : 'Milestone 1: Emergency Fund (3 mo)';
    let mStatus = state.lang === 'el' ? 'Σε εξέλιξη' : 'In progress';

    if (monthsNum >= 12) {
      mIcon = 'fa-crown';
      mTitle = state.lang === 'el' ? 'Ορόσημο 4: Πλήρης Αυτονομία' : 'Milestone 4: Full Autonomy';
      mStatus = state.lang === 'el' ? 'Εξαιρετικό (>12 μήνες)' : 'Excellent (>12 mo)';
    } else if (monthsNum >= 6) {
      mIcon = 'fa-rocket';
      mTitle = state.lang === 'el' ? 'Ορόσημο 3: 1 Έτος Ελευθερίας (12 μήνες)' : 'Milestone 3: 1 Year Runway (12 mo)';
      const pctL3 = Math.min(100, Math.round((monthsNum / 12) * 100));
      mStatus = `${pctL3}% (${monthsNum.toFixed(1)}/12 ${state.lang === 'el' ? 'μ.' : 'mo'})`;
    } else if (monthsNum >= 3) {
      mIcon = 'fa-flag-checkered';
      mTitle = state.lang === 'el' ? 'Ορόσημο 2: Ισχυρό Μαξιλάρι (6 μήνες)' : 'Milestone 2: Strong Cushion (6 mo)';
      const pctL2 = Math.min(100, Math.round((monthsNum / 6) * 100));
      mStatus = `${pctL2}% (${monthsNum.toFixed(1)}/6 ${state.lang === 'el' ? 'μ.' : 'mo'})`;
    } else {
      mIcon = 'fa-shield-halved';
      mTitle = state.lang === 'el' ? 'Ορόσημο 1: Ταμείο Ανάγκης (3 μήνες)' : 'Milestone 1: Emergency Fund (3 mo)';
      const pctL1 = Math.min(100, Math.round((monthsNum / 3) * 100));
      mStatus = `${pctL1}% (${monthsNum.toFixed(1)}/3 ${state.lang === 'el' ? 'μ.' : 'mo'})`;
    }

    if (runwayMilestoneIcon) runwayMilestoneIcon.innerHTML = '<i class="fa-solid ' + mIcon + '" style="color:#fbbf24;font-size:12px;"></i>';
    if (cushionUnknown) {
      if (runwayMonthsVal) runwayMonthsVal.textContent = state.lang === 'el' ? 'Δεν το ξέρουμε ακόμη' : 'Not known yet';
      if (runwayMonthsUnit) runwayMonthsUnit.textContent = '';
      if (runwayMonthsSub) runwayMonthsSub.textContent = state.lang === 'el' ? 'Όρισε υπόλοιπα ›' : 'Set balances ›';
      mTitle = state.lang === 'el' ? 'Ορόσημο: όρισε πρώτα τα υπόλοιπά σου' : 'Milestone: set your balances first';
      mStatus = '';
    }
    if (runwayMilestoneTitle) runwayMilestoneTitle.textContent = mTitle;
    if (runwayMilestoneStatus) runwayMilestoneStatus.textContent = mStatus;
  }

  // The sheet always speaks about the running year, also while the overview
  // shows an older one.
  const toDisplay = (v) => {
    const shown = displayAmountInDisplayCurrency(v, fhsSourceCurrency);
    return shown != null ? shown : v;
  };
  renderSavingsGoalModal({
    saved: isHistoricalYear ? toDisplay(forecast.currentYearSavings) : overallNet,
    target: targetSavings,
    avgMonthly: toDisplay(forecast.avgMonthlySavings),
    month: currentMonth,
    runwayMonths: fhs.isNoData || fhs.cushionKnown ? (fhs.lifestyleRunway || 0) : null,
    scenarios: forecast.isYearEnd ? null : {
      best: toDisplay(forecast.bestCaseSavings),
      expected: toDisplay(forecast.projectedSavings),
      worst: toDisplay(forecast.worstCaseSavings)
    }
  });

  const icons = { cash: '💵', bank: '🏦', card: '💳' };

  // Payment method breakdown removed as requested

  // 4. Render Income section (Cash & Bank Account only)
  state.accounts.forEach(acc => {
    if (acc.type !== 'cash' && acc.type !== 'bank') return;

    // Calculate income and date range for this account
    let accIncome = 0;
    let minAccDate = null;
    let maxAccDate = null;

    activeTrans.forEach(t => {
      if (t.type === 'income' && t.account_from === acc.name) {
        if (!t.date) return;
        const y = parseInt(String(t.date).split('T')[0].split('-')[0], 10);
        if (y === currentYearOverview) {
          accIncome += CurrencyService.displayAmount(t, displayCurrency);
        }
      }
    });

    const row = document.createElement('div');
    row.className = 'account-row';
    const icon = icons[acc.type] || '💳';

    const displayHtml = `
      <div style="display: flex; flex-direction: column;">
        <span class="account-title" style="font-weight: 600;">${getAccountDisplayName(acc)}</span>
      </div>
    `;

    row.innerHTML = `
      <div class="account-name-group">
        <div class="account-icon">${icon}</div>
        ${displayHtml}
      </div>
      <div class="account-value positive">${getCurrencySymbol()} ${formatDisplayAmount(accIncome, displayCurrency)}</div>`;

    if (assetsEl) assetsEl.appendChild(row);
  });

  // 5. Render Expenses section (Cash, Cards & Bank Accounts)
  state.accounts.forEach(acc => {
    if (acc.type !== 'cash' && acc.type !== 'card' && acc.type !== 'bank') return;

    // Calculate expenses and date range for this account
    let accExpense = 0;
    let minAccDate = null;
    let maxAccDate = null;

    activeTrans.forEach(t => {
      if (t.type === 'expense' && t.account_from === acc.name) {
        if (!t.date) return;
        const y = parseInt(String(t.date).split('T')[0].split('-')[0], 10);
        if (y === currentYearOverview) {
          accExpense += CurrencyService.displayAmount(t, displayCurrency);
        }
      }
    });

    const row = document.createElement('div');
    row.className = 'account-row';
    const icon = icons[acc.type] || '💳';

    const displayHtml = `
      <div style="display: flex; flex-direction: column;">
        <span class="account-title" style="font-weight: 600;">${getAccountDisplayName(acc)}</span>
      </div>
    `;

    row.innerHTML = `
      <div class="account-name-group">
        <div class="account-icon">${icon}</div>
        ${displayHtml}
      </div>
      <div class="account-value negative">${getCurrencySymbol()} ${formatDisplayAmount(accExpense, displayCurrency)}</div>`;

    if (liabEl) liabEl.appendChild(row);
  });

  // 6. Period breakdown logic (group active transactions by year and get dates range, excluding transfers)
  const yearlyData = {};

  activeTrans.forEach(t => {
    const amt = CurrencyService.displayAmount(t, displayCurrency);
    if (!t.date) return;
    if (isTransferTransaction(t)) return;

    let year;
    if (t.date) {
      const d = new Date(t.date);
      if (!isNaN(d.getTime())) {
        year = d.getFullYear();
      } else {
        const match = String(t.date).match(/^(\d{4})/);
        if (match) year = parseInt(match[1], 10);
      }
    }
    if (!year || isNaN(year)) return;

    if (!yearlyData[year]) {
      yearlyData[year] = {
        income: 0,
        expense: 0,
        net: 0,
        minDate: t.date,
        maxDate: t.date
      };
    }

    if (t.type === 'income') {
      yearlyData[year].income += amt;
      yearlyData[year].net += amt;
    } else if (t.type === 'expense') {
      yearlyData[year].expense += amt;
      yearlyData[year].net -= amt;
    }

    if (t.date < yearlyData[year].minDate) yearlyData[year].minDate = t.date;
    if (t.date > yearlyData[year].maxDate) yearlyData[year].maxDate = t.date;
  });

  const breakdownEl = document.getElementById('accounts-periods-breakdown');
  const periodsList = document.getElementById('accounts-periods-list');
  const sortedYears = Object.keys(yearlyData).sort((a, b) => parseInt(b, 10) - parseInt(a, 10));

  if (breakdownEl && periodsList) {
    periodsList.innerHTML = '';
    let visibleYearIdx = 0;

    if (sortedYears.length > 0) {
      sortedYears.forEach(year => {
        const yearNum = parseInt(year, 10);
        if (yearNum >= currentYearOverview) return; // SKIP current & future years
        const data = yearlyData[year];
        if (data.income === 0 && data.expense === 0) return; // Skip if no transaction data

        const container = document.createElement('div');
        container.className = 'period-history-item';
        visibleYearIdx++;

        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.justifyContent = 'space-between';
        row.style.alignItems = 'center';
        row.style.cursor = 'pointer';
        row.style.userSelect = 'none';

        const label = TRANSLATIONS[state.lang]['period_label'] + ' ' + yearNum;
        const sign = data.net >= 0 ? '+' : '-';
        const amountClass = data.net >= 0 ? 'period-item-amount positive' : 'period-item-amount negative';

        row.innerHTML = `
          <span class="period-item-title">${label}</span>
          <div style="display: flex; align-items: center; gap: 12px;">
            <span class="${amountClass}">${sign}${getCurrencySymbol()}${formatDisplayAmount(Math.abs(data.net), displayCurrency)}</span>
            <i class="fa-solid fa-chevron-right archive-collapse-icon" style="font-size: 13px; color: var(--text-muted); transition: transform 0.25s;"></i>
          </div>
        `;

        const incomeLabel = state.lang === 'el' ? 'Έσοδα Έτους' : 'Year Income';
        const expenseLabel = state.lang === 'el' ? 'Έξοδα Έτους' : 'Year Expenses';
        const savingsRateLabel = state.lang === 'el' ? 'Ποσοστό Αποταμίευσης' : 'Savings Rate';
        const savingsRate = data.income > 0 ? Math.round((data.net / data.income) * 100) : 0;

        const dropdown = document.createElement('div');
        dropdown.style.maxHeight = '0';
        dropdown.style.overflow = 'hidden';
        dropdown.style.transition = 'max-height 0.25s ease';

        dropdown.innerHTML = `
          <div style="padding: 10px 0 2px 0; margin-top: 8px; border-top: 1px solid rgba(255, 255, 255, 0.06); display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--text-secondary); opacity: 0.95; font-family: 'Outfit', sans-serif;">
            <div style="display: flex; justify-content: space-between;">
              <span>${incomeLabel}:</span>
              <span style="font-weight: 700; color: #34d399;">${getCurrencySymbol()}${formatDisplayAmount(data.income, displayCurrency)}</span>
            </div>
            <div style="display: flex; justify-content: space-between;">
              <span>${expenseLabel}:</span>
              <span style="font-weight: 700; color: #f43f5e;">${getCurrencySymbol()}${formatDisplayAmount(data.expense, displayCurrency)}</span>
            </div>
            <div style="display: flex; justify-content: space-between;">
              <span>${savingsRateLabel}:</span>
              <span style="font-weight: 700; color: var(--text-primary);">${savingsRate}%</span>
            </div>
          </div>
        `;

        row.addEventListener('click', (e) => {
          e.stopPropagation();
          const chevron = row.querySelector('.archive-collapse-icon');
          const isCollapsed = !dropdown.style.maxHeight || dropdown.style.maxHeight === '0' || dropdown.style.maxHeight === '0px';
          if (isCollapsed) {
            dropdown.style.maxHeight = dropdown.scrollHeight + 'px';
            if (chevron) chevron.style.transform = 'rotate(90deg)';
          } else {
            dropdown.style.maxHeight = '0px';
            if (chevron) chevron.style.transform = 'rotate(0deg)';
          }
        });

        container.appendChild(row);
        container.appendChild(dropdown);
        periodsList.appendChild(container);
      });
    }

    if (visibleYearIdx > 0) {
      breakdownEl.style.display = 'block';
    } else {
      breakdownEl.style.display = 'none';
    }
  }

  // Update Safe-to-Spend Radar in Επισκόπηση
  if (typeof updateSafeToSpendUI === 'function') {
    updateSafeToSpendUI();
  }

  // Ensure Safe-to-Spend is hidden when browsing historical years
  const stsRadarCard = document.getElementById('safe-to-spend-overview-card');
  if (stsRadarCard) {
    stsRadarCard.style.display = currentYearOverview < currentYear ? 'none' : 'flex';
  }
}

  // UMD Exports & Window Binding
  window.renderAccountsTab = renderAccountsTab;

  return {
    renderAccountsTab: renderAccountsTab,
    computeSavingsGoal: computeSavingsGoal
  };
}));
