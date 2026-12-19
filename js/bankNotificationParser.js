/**
 * BankNotificationParser - Greek Banks & Revolut Notification Parsing Engine
 *
 * Autonomous UMD Module for parsing push notifications and SMS from:
 * - Eurobank (gr.eurobank.ebanking)
 * - Piraeus Bank / Winbank (com.winbank.mobile)
 * - Alpha Bank (gr.alphabank.mobilebanking)
 * - National Bank of Greece / NBG (gr.nbg.mobilebanking)
 * - Revolut (com.revolut.revolut)
 * - PayPal (com.paypal.android.p2pmobile), in EUR only
 * - Klarna (com.myklarnamobile), paid instalments only
 * - Up Hellas (coop.up.hellas), meal/benefit card, purchases only
 *
 * Extracts: amount, type (expense/income), currency, merchant name, card suffix,
 * bank identifier, and predicts transaction category using a Greek merchant dictionary.
 */
(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BankNotificationParser = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Package ids of the banks' CURRENT Android apps (verified on Google Play,
  // Nov 2026). The previous ids (kept below for older installs) did not match
  // the real apps, so Eurobank/NBG/Alpha/Piraeus notifications were never read.
  var BANK_PACKAGES = {
    'com.EurobankEFG': 'Eurobank',                       // Eurobank Mobile App
    'mbanking.NBG': 'Εθνική Τράπεζα',                    // NBG Mobile Banking
    'gr.nbg.socialpay': 'Εθνική Τράπεζα',                // Next by NBG
    'com.mobileloft.alpha.droid': 'Alpha Bank',          // myAlpha Mobile
    'gr.winbank.mobile.redesign': 'Τράπεζα Πειραιώς',    // Piraeus app
    'com.revolut.revolut': 'Revolut',
    'com.paypal.android.p2pmobile': 'PayPal',
    'com.myklarnamobile': 'Klarna',                      // Klarna (paid instalments only)
    'coop.up.hellas': 'Up Hellas',                       // Up Hellas meal/benefit card (purchases only)
    // legacy ids
    'gr.eurobank.ebanking': 'Eurobank',
    'com.winbank.mobile': 'Τράπεζα Πειραιώς',
    'gr.alphabank.mobilebanking': 'Alpha Bank',
    'gr.nbg.mobilebanking': 'Εθνική Τράπεζα'
  };

  // Known merchant patterns and mapping to default category names.
  // NOTE: the names below must match DEFAULT_CATEGORIES (constants.js) so the
  // detected category can be auto-selected in the Add Transaction modal.
  var MERCHANT_CATEGORIES = [
    // Supermarkets & Groceries
    { keywords: ['sklavenitis', 'σκλαβενιτησ', 'σκλαβενιτης', 'ab vassilopoulos', 'αβ βασιλοπουλος', 'lidl', 'mymarket', 'my market', 'μασουτης', 'masoutis', 'γαλαξιας', 'galaxias', 'bazaar', 'market in', 'kritikos', 'κριτικος'], category: '🛒 Σούπερ Μάρκετ' },
    
    // Coffee & Bakeries
    { keywords: ['mikel', 'coffee island', 'gregorys', 'γρηγορης', 'everest', 'starbucks', 'coffee lab', 'veneti', 'βενετη', 'κουλουραδες', 'bread factory', 'mon kulur'], category: '🍔 Τρόφιμα' },
    
    // Food Delivery & Restaurants
    { keywords: ['efood', 'e-food', 'wolt', 'box delivery', 'mcdonalds', 'kfc', 'goodys', 'dominos', 'pizza fan'], category: '🍔 Τρόφιμα' },

    // Neighbourhood food shops, in Greek and as banks write them in Latin letters
    { keywords: ['kreopol', 'kreopwl', 'κρεοπωλ', 'artopoi', 'αρτοποι', 'zacharoplast', 'zaxaroplast', 'ζαχαροπλαστ', 'manavik', 'μαναβικ', 'psitopol', 'psistari', 'ψητοπωλ', 'ψησταρι', 'taverna', 'ταβερνα', 'estiatori', 'εστιατορι', 'souvlaki', 'σουβλακ'], category: '🍔 Τρόφιμα' },
    
    // Gas & Transportation
    { keywords: ['shell', 'eko', 'εκο', 'bp', 'avin', 'revoil', 'cyclon', 'ελιν', 'elin', 'oasa', 'οασα', 'uber', 'taxi', 'beat', 'freenow', 'aegean', 'ryanair'], category: '🚗 Μεταφορές' },
    
    // Utilities & Bills
    { keywords: ['dei', 'δεη', 'protergia', 'elpedison', 'heron', 'ηρων', 'zenith', 'eydap', 'ευδαπ', 'cosmote', 'vodafone', 'nova', 'wind'], category: '🏠 Σπίτι' },
    
    // Pharmacy & Health
    { keywords: ['farmakeio', 'φαρμακειο', 'pharmacy', 'care market'], category: '❤️ Υγεία' },
    
    // Shopping & Electronics
    { keywords: ['zara', 'h&m', 'public', 'plaisio', 'πλαισιο', 'kotsovolos', 'κωτσοβολος', 'amazon', 'skroutz', 'ikea', 'jumbo', 'attica', 'intersport'], category: '👕 Αγορές' },

    // Subscriptions / Digital
    { keywords: ['netflix', 'spotify', 'youtube', 'apple.com', 'google *', 'play store', 'disney', 'playstation', 'steam'], category: '📱 Συνδρομές' }
  ];

  /**
   * Cleans Greek text from accents and converts to lowercase for easy matching.
   */
  function normalizeText(str) {
    if (!str) return '';
    return str
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  }

  /**
   * Attempts to identify the bank from package name or title/text content.
   */
  function detectBank(pkg, title, text) {
    if (pkg && BANK_PACKAGES[pkg]) {
      return BANK_PACKAGES[pkg];
    }
    var combined = (title + ' ' + text).toLowerCase();
    if (combined.indexOf('eurobank') !== -1) return 'Eurobank';
    if (combined.indexOf('winbank') !== -1 || combined.indexOf('πειραιως') !== -1 || combined.indexOf('piraeus') !== -1) return 'Τράπεζα Πειραιώς';
    if (combined.indexOf('alpha') !== -1) return 'Alpha Bank';
    if (combined.indexOf('εθνικη') !== -1 || combined.indexOf('nbg') !== -1) return 'Εθνική Τράπεζα';
    if (combined.indexOf('revolut') !== -1) return 'Revolut';
    if (combined.indexOf('klarna') !== -1) return 'Klarna';
    if (combined.indexOf('up hellas') !== -1) return 'Up Hellas';
    return 'Τράπεζα';
  }

  // A money number: "1.250,50", "1,250.50", "1.500", "15,50", "6.20", "1250".
  // Thousands-grouped forms come first so "1.500" is not read as 1,5 or 500.
  var MONEY_NUM = '([0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?(?![0-9])|[0-9]+(?:[.,][0-9]{1,2})?(?![0-9]))';

  // The last separator followed by one or two digits is the decimal point;
  // followed by three digits it groups thousands ("1.500" = 1500, "1,250" = 1250).
  function parseMoneyNumber(str) {
    var raw = String(str || '').trim();
    if (!raw) return null;
    var lastSep = Math.max(raw.lastIndexOf(','), raw.lastIndexOf('.'));
    var num;
    if (lastSep !== -1 && raw.length - lastSep - 1 <= 2) {
      num = parseFloat(raw.slice(0, lastSep).replace(/[.,]/g, '') + '.' + raw.slice(lastSep + 1));
    } else {
      num = parseFloat(raw.replace(/[.,]/g, ''));
    }
    return (!isNaN(num) && num > 0) ? Math.round(num * 100) / 100 : null;
  }
  var cleanAmountNumber = parseMoneyNumber;
  var cleanForeignAmount = parseMoneyNumber;

  // Card payments abroad or in foreign shops arrive in that currency
  // ("Κάνατε αγορά/πληρωμή ηλεκτρονικά 6,20 USD"). They are recorded in that
  // currency; the app converts them to the user's currency with the day's rate.
  var FOREIGN_CODES = 'USD|GBP|CHF|JPY|CAD|AUD|NZD|SEK|NOK|DKK|ISK|PLN|CZK|HUF|RON|BGN|RSD|TRY|CNY|HKD|SGD|AED|ILS|INR|MXN|BRL|ZAR';
  var FOREIGN_SYMBOLS = { '$': 'USD', 'US$': 'USD', '£': 'GBP', '¥': 'JPY', '₺': 'TRY' };

  // An amount right after "υπόλοιπο" / "διαθέσιμο" / "balance" is the account
  // balance, never the payment.
  var BALANCE_BEFORE_RE = /(υπολοιπ|διαθεσιμ|balance|available)[^0-9]{0,25}$/;
  function isBalanceAmount(text, index) {
    return BALANCE_BEFORE_RE.test(normalizeText(text.slice(Math.max(0, index - 40), index)));
  }

  // First match of `re` (built with the 'g' flag) that is not a balance.
  // `group` is the capture holding the number, `currencyOf(m)` its currency.
  function firstMoney(text, re, group, currencyOf) {
    var m;
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      if (!isBalanceAmount(text, m.index)) {
        var amount = parseMoneyNumber(m[group]);
        if (amount) return { amount: amount, currency: currencyOf(m) };
      }
      if (m[0] === '') re.lastIndex++;
    }
    return null;
  }

  function eur() { return 'EUR'; }

  /**
   * Amount and currency of a notification. Euro wins when both appear
   * ("6,20 USD (5,74 EUR)" is the 5,74 € the card was charged), except an
   * amount that is the account balance ("Υπόλοιπο 1.234,56 EUR").
   * @returns {{amount:number, currency:string}|null}
   */
  function parseMoney(text) {
    if (!text) return null;
    var found =
      firstMoney(text, new RegExp('(?:€|\\bEUR)\\s*' + MONEY_NUM, 'gi'), 1, eur) ||
      firstMoney(text, new RegExp(MONEY_NUM + '\\s*(?:€|EUR\\b|EYΡΩ|ΕΥΡΩ)', 'gi'), 1, eur) ||
      firstMoney(text, new RegExp(MONEY_NUM + '\\s*(' + FOREIGN_CODES + ')\\b', 'gi'), 1, function (m) { return m[2].toUpperCase(); }) ||
      firstMoney(text, new RegExp('\\b(' + FOREIGN_CODES + ')\\s*' + MONEY_NUM, 'gi'), 2, function (m) { return m[1].toUpperCase(); }) ||
      firstMoney(text, new RegExp('(US\\$|\\$|£|¥|₺)\\s*' + MONEY_NUM, 'g'), 2, function (m) { return FOREIGN_SYMBOLS[m[1]]; }) ||
      firstMoney(text, new RegExp(MONEY_NUM + '\\s*(\\$|£|¥|₺)', 'g'), 1, function (m) { return FOREIGN_SYMBOLS[m[2]]; }) ||
      // "ποσό 15,50" with no currency written: euro.
      firstMoney(text, new RegExp('(?:ποσού|ποσου|ποσο|ποσό|amount)\\s*:?\\s*' + MONEY_NUM, 'gi'), 1, eur);
    return found;
  }

  /**
   * Amount in euro of a notification (null when there is none, or it is in
   * another currency).
   */
  function parseAmount(text) {
    var money = parseMoney(text);
    return money && money.currency === 'EUR' ? money.amount : null;
  }

  /**
   * Identifies if the notification corresponds to an expense or an income.
   */
  function detectTransactionType(text) {
    var norm = normalizeText(text);
    // Income indicators
    // "credit" alone is not income: "with your credit card" is a payment.
    if (norm.match(/(?:καταθεση|μισθοδοσια|επιστροφη χρηματων|πιστωση|πιστωθηκε|εμβασμα απο|εισερχομεν|ελαβες|λαβατε|σας εστειλε|σου εστειλε|received|refund|credited|sent you|credit(?!\s*card))/i)) {
      return 'income';
    }
    // "Μεταφορά 300 € από ΠΑΠΑΔΟΠΟΥΛΟΣ" is money in; "Μεταφορά από τον λογαριασμό σας … προς Χ" is not.
    // (\b does not see Greek letters, so whole words are matched with spaces.)
    if (/μεταφορα\s[^.]*(?:^|\s)απο(?=\s)/.test(norm) && !/(?:^|\s)προς(?=\s|$)/.test(norm)) {
      return 'income';
    }
    // Default is expense (αγορα, χρεωση, πληρωμη, spent, purchase)
    return 'expense';
  }

  // Cash out of the account at an ATM ("Ανάληψη μετρητών", "Cash withdrawal").
  // Money moving to the wallet, not spent: recorded as a transfer to Cash
  // unless the user chose to keep withdrawals as expenses.
  function isCashWithdrawal(text, type) {
    if (type !== 'expense') return false;
    var norm = normalizeText(text);
    return /(αναληψ|withdrawal|withdrew|\batm\b)/.test(norm);
  }

  /**
   * Extracts clean merchant / payee name from notification text.
   */
  function extractMerchant(text, bank) {
    if (!text) return '';

    // Remove amount string so it does not interfere
    var cleaned = text.replace(/(?:€|EUR)?\s*[0-9]+(?:[\.,][0-9]{1,2})?\s*(?:€|EUR)?/gi, '');

    var merchant = '';

    var match1 = cleaned.match(/(?:στην επιχείρηση|στην επιχειρηση|στην εταιρεία|στην εταιρεια|στο κατάστημα|στο καταστημα)\s+([^,.;\n\r]+)/i);
    if (match1 && match1[1]) {
      merchant = match1[1];
    }

    if (!merchant) {
      var match2 = cleaned.match(/(?:σε|στο|στη|από|απο|at|to)\s+([A-Z0-9Α-Ωa-zα-ω\s\.\&\*\-]+?)(?:\s+(?:με την κάρτα|με καρτα|με την καρτα|στις|την|μεσω|μέσω|\.|\,|$))/i);
      if (match2 && match2[1]) {
        merchant = match2[1];
      }
    }

    if (!merchant) {
      var match3 = cleaned.match(/-\s*([A-Z0-9Α-Ωa-zα-ω\s\.\&\*\-]+?)(?:\s*(?:με την κάρτα|\.|\,|$))/i);
      if (match3 && match3[1]) {
        merchant = match3[1];
      }
    }

    // Fallback: Revolut "Ξοδέψατε 5,20 € στο Coffee Island" or "You spent €12.50 at Zara"
    if (!merchant) {
      var matchRev = cleaned.match(/(?:στο|στην|at)\s+([A-Z0-9Α-Ωa-zα-ω\s\.\&\*\-]+)/i);
      if (matchRev && matchRev[1]) {
        merchant = matchRev[1];
      }
    }

    if (merchant) {
      merchant = tidyMerchant(merchant
        // The rest after a sentence end or the balance is not the shop name.
        .replace(/(?:\.\s|\s(?:υπόλοιπο|υπολοιπο|διαθέσιμο|διαθεσιμο|balance|available)\b)[\s\S]*$/i, '')
        // Greek articles and card phrases only as whole words: "ΑΥΤΟΚΙΝΗΤΟ",
        // "ΣΚΛΑΒΕΝΙΤΗΣ" and "ΦΟΥΡΝΟΣ ΤΗΣ …" keep their letters.
        .replace(/(?:^|\s)(?:με την|με τη|με κάρτα|με καρτα|στις|την|το|τον|τη|μεσω|μέσω)(?=\s|$)[\s\S]*$/i, '')
        .replace(/\s(?:with|using)\s(?:your|the|a|card)\b[\s\S]*$/i, '')
        .replace(/\.+$/, '')
        .replace(/[\*\#\-\_\:\;]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim());
    }

    return merchant || (bank ? (bank + ' Συναλλαγή') : 'Τραπεζική Συναλλαγή');
  }

  // Banks add the country of the shop and slashes after its name ("efood NL//",
  // "ANTHROPIC CLAUDE SUB IE//", "KREOPOLEIO TA TRIKAL GR").
  var COUNTRY_TAIL = /\s+(?:GR|GRC|CY|NL|IE|DE|FR|IT|ES|GB|UK|US|USA|LU|BE|AT|SE|EE|LT|MT|BG|CH|PT|IRL)$/;
  function tidyMerchant(name) {
    var out = String(name || '').replace(/[\s\/]+$/, '').replace(/\s+με$/i, '').trim();
    var noCountry = out.replace(COUNTRY_TAIL, '').replace(/[\s\/]+$/, '').trim();
    return noCountry.length >= 2 ? noCountry : (out || String(name || '').trim());
  }

  /**
   * Extracts masked card number if present (e.g. "...1234" or "*1234").
   */
  function extractCardSuffix(text) {
    if (!text) return null;
    var m = text.match(/(?:κάρτας?|καρτας?|card)\s*(?:νούμερο|αριθμός|no)?\s*[\.\*\#xX]*([0-9]{4})/i);
    if (m && m[1]) {
      return '...' + m[1];
    }
    return null;
  }

  /**
   * Predicts expense category based on merchant name or full text keywords.
   */
  function predictCategory(merchant, fullText) {
    var searchCorpus = normalizeText((merchant || '') + ' ' + (fullText || ''));
    for (var i = 0; i < MERCHANT_CATEGORIES.length; i++) {
      var entry = MERCHANT_CATEGORIES[i];
      for (var k = 0; k < entry.keywords.length; k++) {
        if (searchCorpus.indexOf(entry.keywords[k]) !== -1) {
          return entry.category;
        }
      }
    }
    return '📦 Διάφορα';
  }


  // ---------------------------------------------------------------------------
  // PayPal (com.paypal.android.p2pmobile)
  //
  // PayPal writes its notifications in the phone's language, so the movement
  // words below cover Greek, English, German, French, Italian and Spanish.
  // Only amounts in euro are recorded: "You paid $10.00 USD" is skipped rather
  // than booked as 10 €. Requests, pending and scheduled payments are skipped.
  // ---------------------------------------------------------------------------
  var PAYPAL_PACKAGE = 'com.paypal.android.p2pmobile';

  var PAYPAL_INCOME_RE = /(λαβατε|ελαβατε|ελαβες|εχετε λαβει|πηρατε|πηρεσ|εχετε χρηματα|εχεισ χρηματα|got money|σασ εστειλε|σου εστειλε|επιστροφη χρηματων|επιστροφη|received|sent you|refund|erhalten|hat (?:ihnen|dir) .*gesendet|ruckzahlung|erstattung|recu|vous a envoye|remboursement|ricevuto|ti ha inviato|rimborso|recibido|recibiste|te ha enviado|te envio|reembolso)/;
  var PAYPAL_EXPENSE_RE = /(πληρωσατε|πληρωσες|στειλατε|εστειλες|πληρωμη|you paid|you sent|paid|payment to|bezahlt|gezahlt|gesendet|zahlung an|paye|envoye|paiement|pagato|inviato|pagamento|pagado|pagaste|enviado|enviaste|pago)/;
  var PAYPAL_SKIP_RE = /(αιτημα|ζητησε|ζητησατε|εκκρεμ|request|requested|pending|angefordert|anfrage|ausstehend|demande|en attente|richiesta|richiesto|in sospeso|solicitud|solicitado|pendiente|θα χρεωθ|scheduled|upcoming|automatic payment will|geplant|programme|programmato|programado)/;
  var PAYPAL_OTHER_CURRENCY_RE = /(\$|£|¥|₺|\b(?:usd|gbp|chf|jpy|cad|aud|sek|nok|dkk|pln|czk|huf|ron|bgn|try)\b)/i;
  var PAYPAL_VERB_TAIL_RE = /\s+(?:gesendet|gezahlt|bezahlt|uberwiesen|überwiesen|envoye|envoyé|paye|payé|inviato|pagato|enviado|pagado)\b.*$/i;

  function parsePayPalAmount(text) {
    var m = text.match(/(?:€|eur)\s*([0-9][0-9.,]*)/i) || text.match(/([0-9][0-9.,]*)\s*(?:€|eur\b)/i);
    if (!m) return null;
    var raw = m[1].replace(/[.,]+$/, '');
    var lastSep = Math.max(raw.lastIndexOf(','), raw.lastIndexOf('.'));
    var num;
    if (lastSep !== -1 && raw.length - lastSep - 1 === 2) {
      num = parseFloat(raw.slice(0, lastSep).replace(/[.,]/g, '') + '.' + raw.slice(lastSep + 1));
    } else {
      num = parseFloat(raw.replace(/[.,]/g, ''));
    }
    return (!isNaN(num) && num > 0) ? Math.round(num * 100) / 100 : null;
  }

  function extractPayPalPayee(text, type) {
    // The words after the amount: "… €11.22 EUR to Wolt", "… 11,22 € EUR an Wolt gesendet".
    var after = text.replace(/^[\s\S]*?(?:€\s*[0-9][0-9.,]*|[0-9][0-9.,]*\s*€|eur\s*[0-9][0-9.,]*|[0-9][0-9.,]*\s*eur\b)/i, '');
    after = after.replace(/^\s*(?:eur\b)?\s*/i, '');
    var keywords = type === 'income'
      ? '(?:from|von|de|da|desde|απο|από)'
      : '(?:to|an|à|a|al|para|στον|στην|στη|στο|σε|προς)';
    var m = after.match(new RegExp('^' + keywords + '\\s+([^.!;\\n\\r]+)', 'i'));
    var name = m ? m[1] : '';
    if (!name && type === 'income') {
      // "Γιώργος σας έστειλε 10,00 €" / "Anna sent you €10.00"
      // Accents allowed: "Ο Γιώργος σάς έστειλε 16,00 €".
      var m2 = text.match(/^\s*([^\n\r.!]+?)\s+(?:σ[αά][ςσ]|σ[οό][υύ])\s+[εέ]στειλε|^\s*([^\n\r.!]+?)\s+(?:sent you|hat dir|hat ihnen|vous a envoy[eé]|ti ha inviato|te ha enviado)/i);
      if (m2) name = m2[1] || m2[2] || '';
    }
    // Greek articles: "από τον Γιώργο", "Ο/Η Γιώργος σάς έστειλε"
    name = name.replace(/^(?:ο\/η|ο|η|τον|την|τη|το|του|της)\s+/i, '');
    name = name.replace(PAYPAL_VERB_TAIL_RE, '').replace(/\s+/g, ' ').trim();
    if (name.length > 60) name = name.slice(0, 60).trim();
    return name || 'PayPal';
  }

  /** @returns {null|object} parsed PayPal movement (with paypalOk/paypalReason). */
  function parsePayPal(rawNotification) {
    var title = String(rawNotification.title || '');
    var text = String(rawNotification.bigText || rawNotification.text || '');
    var full = (title + ' ' + text).trim();
    if (!full) return null;
    var norm = normalizeText(full).replace(/ς/g, 'σ');
    var amount = parsePayPalAmount(full);
    var hasEuro = /€|\beur\b/i.test(full);
    var otherCurrency = PAYPAL_OTHER_CURRENCY_RE.test(full);
    var isIncome = PAYPAL_INCOME_RE.test(norm);
    var isExpense = PAYPAL_EXPENSE_RE.test(norm);
    var type = isIncome ? 'income' : 'expense';
    var reason = 'OK';
    if (!hasEuro && otherCurrency) reason = 'OTHER_CURRENCY';
    else if (!amount) reason = 'NO_AMOUNT';
    else if (PAYPAL_SKIP_RE.test(norm)) reason = 'NOT_COMPLETED';
    else if (!isIncome && !isExpense) reason = 'NOT_A_TRANSACTION';
    if (reason === 'NO_AMOUNT' || reason === 'OTHER_CURRENCY') {
      return { isValid: false, paypalOk: false, paypalReason: reason, bank: 'PayPal', packageName: PAYPAL_PACKAGE, rawTitle: title, rawText: text };
    }
    var payee = extractPayPalPayee(text || title, type);
    return {
      isValid: true,
      paypalOk: reason === 'OK',
      paypalReason: reason,
      bank: 'PayPal',
      packageName: PAYPAL_PACKAGE,
      amount: amount,
      currency: 'EUR',
      type: type,
      merchant: payee,
      cardSuffix: null,
      suggestedCategory: type === 'income' ? '💼 Μισθός' : predictCategory(payee, full),
      rawTitle: title,
      rawText: text,
      timestamp: rawNotification.timestamp || Date.now()
    };
  }

  // ---------------------------------------------------------------------------
  // Klarna (com.myklarnamobile)
  //
  // Only instalments the user has actually paid are recorded, as expenses, with
  // the shop as the note: "Η πληρωμή σου 25,00 € στο Zalando ολοκληρώθηκε",
  // "You paid €25.00 to Zalando", "We've received your payment of €25.00 for
  // Zalando". Purchases ("Pay in 4 at Zalando: €100.00"), reminders of the next
  // instalment, failed payments and refunds are not: the money leaves only when
  // an instalment is paid, and recording the purchase too would count it twice.
  // A paid instalment that also mentions the next one ("Your next payment of
  // €25.00 is due on 15 Jan") is recorded; that sentence is left out before the
  // amount, the shop and the reminder words are read.
  // ---------------------------------------------------------------------------
  var KLARNA_PACKAGE = 'com.myklarnamobile';

  // All on normalized text (lower case, no accents, final ς as σ).
  var KLARNA_PAID_RE = /(you(?:'ve| have)? paid|payment (?:was |is |has been )?(?:successful|complete|completed|received|confirmed)|successful payment|we(?:'ve| have)? received your payment|thanks? (?:you )?for your payment|(?:instal?l?ment|payment)\b(?:[^.!?]|\.\d){0,40}\b(?:has been |was |is )?(?:paid|made|collected)\b|\bpaid (?:to|at|for)\b|paid off|πληρωσεσ|πληρωσατε|(?:πληρωμη|δοση)(?:[^.!?]|[.,]\d){0,60}(?:ολοκληρωθηκε|εγινε|πραγματοποιηθηκε|πληρωθηκε|εξοφληθηκε)|λαβαμε (?:την )?πληρωμη|ευχαριστουμε για την πληρωμη|επιτυχησ πληρωμη|επιτυχημενη πληρωμη|πληρωθηκε|εξοφληθηκε)/;
  // A sentence about another instalment than the one just paid.
  var KLARNA_OTHER_SENTENCE_RE = /(\bnext\b|upcoming|remaining|επομεν|υπολοιπ|απομεν|επερχομεν)/;
  // Not paid yet. (The common reminder words are also in AUTO_RECORD_BLOCKERS.)
  var KLARNA_SKIP_RE = /(θα (?:χρεωθ|πληρωθ|αφαιρεθ|εισπραχθ)|υπενθυμισ|αυριο|σε \d+ ημερ|ληγει|ληξη|προθεσμια|εκκρεμ|ληξιπροθεσμ|καθυστερ|πληρωσε (?:τωρα|εγκαιρα|μεχρι)|reminder|\bdue\b|tomorrow|in \d+ days?|will be (?:charged|collected|taken|debited)|we(?:'ll| will) (?:charge|collect|take)|scheduled|upcoming|pending|\boverdue\b|\blate\b|pay (?:now|by)\b)/;
  var KLARNA_FAILED_RE = /(αποτυχ|απετυχ|ανεπιτυχ|απορριφθ|δεν (?:ηταν δυνατ|μπορεσαμε|ολοκληρωθηκε|πραγματοποιηθηκε|εγινε)|failed|unsuccessful|declined|could ?n[o']?t|was not (?:completed|successful)|didn't go through|insufficient)/;
  var KLARNA_REFUND_RE = /(επιστροφ|refund|\breturn(?:ed)?\b|credited|πιστωθηκε)/;

  // Shop name after "to/at/for/στο/σε/για/από", up to a verb, a date or the sentence end.
  var KLARNA_SHOP_RE = /(?:^|\s)(?:to|at|for|from|στο|στον|στην|στη|σε|για|από|απο)\s+(.+?)(?=\s+(?:(?:ολοκληρ|έγινε|εγινε|πραγματοπ|πληρώθ|πληρωθ|εξοφλ|λήγ|ληγ|απέτυχ|απετυχ)\S*|(?:θα|was|is|are|will|has|have|with|using|on|via|με|μέσω|μεσω|στις|today|σήμερα|σημερα)(?=\s|$))|[.,!;:()\n\r]|\s+-\s|$)/gi;

  function normKlarna(text) {
    return normalizeText(text).replace(/ς/g, 'σ');
  }

  function klarnaSentences(text) {
    return String(text || '').split(/(?<=[.!?])\s+|[\n\r]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  }

  function extractKlarnaShop(text) {
    var m;
    KLARNA_SHOP_RE.lastIndex = 0;
    while ((m = KLARNA_SHOP_RE.exec(text)) !== null) {
      var name = m[1]
        .replace(/^(?:your|the|σου|σασ|σας|την αγορά σου|την αγορα σου|την αγορά σας|την αγορα σας|την αγορά|την αγορα|τον|την|τη|το)\s+/i, '')
        .replace(/^(?:από|απο|στο|στον|στην|στη|σε|at|from)\s+/i, '')
        .replace(/\s+(?:purchase|order|αγορά|αγορα|παραγγελία|παραγγελια)$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
      var n = normKlarna(name);
      var rejected = !name || /^[0-9€$£]/.test(name) ||
        /^(?:klarna|eur|you|your|the|payment|instal?l?ment|purchase|order|πληρωμη|δοση|αγορα|τον|την|το|τη|σου|σασ|αυριο|tomorrow|today|σημερα)(?:\s|$)/.test(n);
      if (rejected) { KLARNA_SHOP_RE.lastIndex = m.index + 1; continue; }
      return name.length > 60 ? name.slice(0, 60).trim() : name;
    }
    return '';
  }

  /** @returns {null|object} parsed Klarna payment (with klarnaOk/klarnaReason). */
  function parseKlarna(rawNotification) {
    var title = String(rawNotification.title || '');
    var text = String(rawNotification.bigText || rawNotification.text || '');
    var full = (title + ' ' + text).trim();
    if (!full) return null;
    var normFull = normKlarna(full);
    var paid = KLARNA_PAID_RE.test(normFull);

    // A paid instalment: leave out the sentences about the next ones, and read
    // the amount and the shop from the sentence that says it was paid
    // ("Your purchase of €100.00 at Zalando is confirmed. Your first payment of
    // €25.00 has been made." is 25 €).
    var sentences = (title ? [title] : []).concat(klarnaSentences(text));
    var own = paid ? sentences.filter(function (s) { return !KLARNA_OTHER_SENTENCE_RE.test(normKlarna(s)); }) : sentences;
    if (!own.length) own = sentences;
    var kept = own.join(' ');
    var paidSentence = null;
    for (var i = 0; paid && i < own.length; i++) {
      if (KLARNA_PAID_RE.test(normKlarna(own[i])) && parseMoney(own[i])) { paidSentence = own[i]; break; }
    }
    var money = parseMoney(paidSentence || kept);
    var norm = normKlarna(kept);

    var reason = 'OK';
    if (!money || !money.amount) reason = 'NO_AMOUNT';
    else if (KLARNA_FAILED_RE.test(normFull)) reason = 'DECLINED';
    else if (KLARNA_REFUND_RE.test(norm)) reason = 'NOT_A_PAYMENT';
    else if (KLARNA_SKIP_RE.test(norm)) reason = 'FUTURE_OR_REMINDER';
    else if (!paid) reason = 'NOT_A_PAYMENT'; // a purchase, an offer, a statement
    if (reason === 'NO_AMOUNT') {
      return { isValid: false, klarnaOk: false, klarnaReason: reason, bank: 'Klarna', packageName: KLARNA_PACKAGE, rawTitle: title, rawText: text };
    }
    var shop = (paidSentence && extractKlarnaShop(paidSentence)) || extractKlarnaShop(kept) || 'Klarna';
    return {
      isValid: true,
      klarnaOk: reason === 'OK',
      klarnaReason: reason,
      bank: 'Klarna',
      packageName: KLARNA_PACKAGE,
      amount: money.amount,
      currency: money.currency,
      type: 'expense',
      merchant: shop,
      cardSuffix: null,
      suggestedCategory: predictCategory(shop, kept),
      rawTitle: title,
      rawText: text,
      klarnaText: kept,
      timestamp: rawNotification.timestamp || Date.now()
    };
  }

  // Up Hellas (coop.up.hellas): "Γεια σου KONDO," / "μόλις πλήρωσες -55.01€ στο
  // κατάστημα EKO. 💳". The title only greets the user by name; a name such as
  // "ΔΩΡΑ" must not be read as a promotion or as the shop, so it is left out.
  var UP_PACKAGE = 'coop.up.hellas';
  var GREETING_TITLE_RE = /^\s*(?:γεια σου|γεια σας|hi|hello)(?![a-zα-ω])/;

  function withoutGreeting(n) {
    if (!n || n.packageName !== UP_PACKAGE || !GREETING_TITLE_RE.test(normalizeText(String(n.title || '')))) return n;
    return Object.assign({}, n, { title: '' });
  }

  /**
   * Main parsing entry point.
   */
  function parse(rawNotification) {
    if (!rawNotification) return null;
    rawNotification = withoutGreeting(rawNotification);

    var pkg = rawNotification.packageName || '';
    if (pkg === PAYPAL_PACKAGE) {
      var pp = parsePayPal(rawNotification);
      return (pp && pp.isValid) ? pp : null;
    }
    if (pkg === KLARNA_PACKAGE) {
      var kl = parseKlarna(rawNotification);
      return (kl && kl.isValid) ? kl : null;
    }
    var title = String(rawNotification.title || '');
    var text = String(rawNotification.bigText || rawNotification.text || '');

    var fullContent = (title + ' ' + text).trim();
    if (!fullContent) return null;

    var money = parseMoney(fullContent);
    if (!money || !money.amount || money.amount <= 0) {
      return null;
    }
    var amount = money.amount;

    var bank = detectBank(pkg, title, text);
    var type = detectTransactionType(fullContent);
    var merchant = extractMerchant(fullContent, bank);
    var cardSuffix = extractCardSuffix(fullContent);
    var category = (type === 'income') ? '💼 Μισθός' : predictCategory(merchant, fullContent);

    return {
      isValid: true,
      bank: bank,
      packageName: pkg,
      amount: amount,
      currency: money.currency,
      type: type,
      merchant: merchant,
      cardSuffix: cardSuffix,
      suggestedCategory: category,
      isCashWithdrawal: isCashWithdrawal(fullContent, type),
      rawTitle: title,
      rawText: text,
      timestamp: rawNotification.timestamp || Date.now()
    };
  }

  // ---------------------------------------------------------------------------
  // Auto-record gate
  //
  // parse() accepts ANY bank notification that contains an amount. That was fine
  // while the user confirmed every capture, but transactions are now recorded
  // automatically, so balance alerts, declined payments, one-time codes, 3-D
  // Secure "approve this payment" prompts and promotions must never become
  // transactions. A notification is recorded only when it clearly describes a
  // completed movement of money and none of the blockers apply.
  // ---------------------------------------------------------------------------
  var AUTO_RECORD_BLOCKERS = [
    { reason: 'DECLINED', re: /(απορριφθ|απορριψη|αποριφθ|ανεπιτυχ|αποτυχ|δεν (?:ολοκληρωθηκε|εγκριθηκε|πραγματοποιηθηκε)|ακυρωθηκε|ακυρωση|ανεπαρκ|declined|rejected|failed|unsuccessful|insufficient|was not completed|cancell?ed|reversed)/ },
    // "Αγορά με PIN" / "Ανάληψη με χρήση PIN" / "paid with PIN" is a payment, not a PIN message.
    { reason: 'SECURITY_CODE', re: /(κωδικ|otp\b|one[- ]time|passcode|verification code|security code|(?<!(?:με|μεσω|χρηση|with|using) )\bpin\b|συνδεση στο|νεα συνδεση|login|sign[- ]in)/ },
    { reason: 'NEEDS_APPROVAL', re: /(εγκρινετε|εγκρινε |επιβεβαιωστε|επιβεβαιωσε |approve (?:this|the|your)|confirm (?:this|the|your)|tap to (?:approve|confirm)|πατηστε για (?:εγκριση|επιβεβαιωση))/ },
    // "δωρο" only as a word ("ΔΩΡΟΘΕΟΣ ΚΑΒΑ" is a shop); a percentage only next to a discount word.
    { reason: 'PROMOTION', re: /(προσφορα|κερδισ|διαγωνισμ|(?:^|[^α-ω])δωρ(?:ο|α|ου|ων)(?![α-ω])|earn |\bwin\b|offer|promo|invite|προσκαλεσ|επιτοκι|interest rate|cashback up to|\d+\s?%\s*(?:επιστροφ|εκπτωσ|cashback|off\b|discount))/ },
    // "με την κάρτα που λήγει σε 1234" names the card, it is not an expiry reminder.
    { reason: 'FUTURE_OR_REMINDER', re: /(θα χρεωθ|θα πιστωθ|υπενθυμισ|ληγει(?! σε \d{4}\b)|ληξη(?! σε \d{4}\b)|προθεσμια|πληρωτε|reminder|is due|due (?:on|date)|will be (?:charged|debited|credited)|upcoming|scheduled)/ }
  ];

  var AUTO_RECORD_MOVEMENT = /(αγορα|χρεωση|χρεωθηκε|πληρωμη|πληρωσατε|πληρωσες|ξοδεψατε|ξοδεψες|εγκριση συναλλαγης|εγκεκριμενη συναλλαγη|συναλλαγη με (?:την )?καρτα|αναληψη|καταθεση|πιστωση|πιστωθηκε|μεταφορα|εμβασμα|ελαβες|ελαβατε|λαβατε|εστειλες|στειλατε|μισθοδοσια|επιστροφη χρηματων|spent|you paid|paid|payment|purchase|withdrawal|withdrew|received|you sent|sent you|transfer|refund|card transaction|contactless|charged|debited|credited)|(?:€|eur)\s?\d[\d.,]*\s+(?:at|στο|στη|στην|σε|προς)\s|\d[\d.,]*\s?(?:€|eur)\s+(?:at|στο|στη|στην|σε|προς)\s/;

  /**
   * Decide whether a captured notification may be recorded without the user.
   * @param {object} rawNotification {packageName,title,text,bigText}
   * @returns {{ok:boolean, reason:string, parsed:(object|null)}}
   */
  function classifyForAutoRecord(rawNotification) {
    if (rawNotification && rawNotification.packageName === PAYPAL_PACKAGE) {
      var pp = parsePayPal(rawNotification);
      if (!pp) return { ok: false, reason: 'NO_AMOUNT', parsed: null };
      if (!pp.isValid) return { ok: false, reason: pp.paypalReason, parsed: null };
      var ppNorm = normalizeText(pp.rawTitle + ' ' + pp.rawText);
      var ppNormS = ppNorm.replace(/ς/g, 'σ');
      for (var j = 0; j < AUTO_RECORD_BLOCKERS.length; j++) {
        if (AUTO_RECORD_BLOCKERS[j].reason === 'FUTURE_OR_REMINDER') continue; // PayPal's own skip list covers it
        if (AUTO_RECORD_BLOCKERS[j].re.test(ppNorm) || AUTO_RECORD_BLOCKERS[j].re.test(ppNormS)) {
          return { ok: false, reason: AUTO_RECORD_BLOCKERS[j].reason, parsed: pp };
        }
      }
      return { ok: pp.paypalOk, reason: pp.paypalReason, parsed: pp };
    }
    if (rawNotification && rawNotification.packageName === KLARNA_PACKAGE) {
      var kl = parseKlarna(rawNotification);
      if (!kl || !kl.isValid) return { ok: false, reason: 'NO_AMOUNT', parsed: null };
      // The usual blockers, on the text without the sentences about the next instalment.
      var klNorm = normalizeText(kl.klarnaText);
      var klNormS = klNorm.replace(/ς/g, 'σ');
      for (var k = 0; k < AUTO_RECORD_BLOCKERS.length; k++) {
        if (AUTO_RECORD_BLOCKERS[k].re.test(klNorm) || AUTO_RECORD_BLOCKERS[k].re.test(klNormS)) {
          return { ok: false, reason: AUTO_RECORD_BLOCKERS[k].reason, parsed: kl };
        }
      }
      return { ok: kl.klarnaOk, reason: kl.klarnaReason, parsed: kl };
    }
    var parsed = parse(rawNotification);
    if (!parsed || !parsed.isValid || !parsed.amount) {
      return { ok: false, reason: 'NO_AMOUNT', parsed: null };
    }
    // The employer's monthly top-up of the card is not the user's salary.
    if (parsed.packageName === UP_PACKAGE && parsed.type !== 'expense') {
      return { ok: false, reason: 'NOT_A_PAYMENT', parsed: parsed };
    }
    var norm = normalizeText((parsed.rawTitle || '') + ' ' + (parsed.rawText || '')).replace(/ς/g, 'σ');
    var normFinal = normalizeText((parsed.rawTitle || '') + ' ' + (parsed.rawText || ''));
    for (var i = 0; i < AUTO_RECORD_BLOCKERS.length; i++) {
      var hit = AUTO_RECORD_BLOCKERS[i].re.exec(normFinal) || AUTO_RECORD_BLOCKERS[i].re.exec(norm);
      if (hit) {
        // matched: the few words of the rule that fired ("ληγει", "κωδικ"), for
        // the skipped-notifications log; never the rest of the text.
        return { ok: false, reason: AUTO_RECORD_BLOCKERS[i].reason, parsed: parsed, matched: String(hit[0]).slice(0, 40) };
      }
    }
    if (!AUTO_RECORD_MOVEMENT.test(normFinal) && !AUTO_RECORD_MOVEMENT.test(norm)) {
      return { ok: false, reason: 'NOT_A_TRANSACTION', parsed: parsed };
    }
    return { ok: true, reason: 'OK', parsed: parsed };
  }

  return {
    parse: parse,
    classifyForAutoRecord: classifyForAutoRecord,
    parseAmount: parseAmount,
    parseMoney: parseMoney,
    parsePayPal: parsePayPal,
    parseKlarna: parseKlarna,
    detectBank: detectBank,
    detectTransactionType: detectTransactionType,
    isCashWithdrawal: isCashWithdrawal,
    extractMerchant: extractMerchant,
    extractCardSuffix: extractCardSuffix,
    predictCategory: predictCategory,
    tidyMerchant: tidyMerchant,
    BANK_PACKAGES: BANK_PACKAGES
  };
}));
