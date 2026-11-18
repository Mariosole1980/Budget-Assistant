const test = require('node:test');
const assert = require('node:assert/strict');

// Setup mock DOM & environment
global.state = { lang: 'el' };
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || null; },
  setItem(k, v) { this._store[k] = String(v); },
  removeItem(k) { delete this._store[k]; }
};

const domElements = {};
function getMockEl(id) {
  if (!domElements[id]) {
    domElements[id] = {
      id,
      style: {},
      textContent: '',
      innerHTML: '',
      className: '',
      appendChild(child) {}
    };
  }
  return domElements[id];
}

global.document = {
  getElementById: getMockEl,
  createElement(tag) {
    return {
      tagName: tag,
      id: '',
      className: '',
      style: {},
      innerHTML: '',
      appendChild() {}
    };
  },
  body: {
    appendChild(child) {}
  },
  title: 'Budget Assistant',
  addEventListener() {}
};

global.window = {
  document: global.document,
  localStorage: global.localStorage,
  location: {
    origin: 'https://www.budgetassistant.org',
    pathname: '/index.html',
    search: '',
    href: 'https://www.budgetassistant.org/index.html'
  },
  history: {
    replaceState() {}
  },
  showToast: () => {},
  showAlert: () => {}
};

const OpenBankingService = require('../js/openBankingService.js');

test('OpenBankingService: exports expected API methods', () => {
  assert.equal(typeof OpenBankingService.supportedBanks, 'object');
  assert.equal(Array.isArray(OpenBankingService.supportedBanks), true);
  assert.equal(typeof OpenBankingService.openConnectModal, 'function');
  assert.equal(typeof OpenBankingService.closeConnectModal, 'function');
  assert.equal(typeof OpenBankingService.startConnection, 'function');
  assert.equal(typeof OpenBankingService.syncTransactions, 'function');
  assert.equal(typeof OpenBankingService.checkForAuthCallback, 'function');
  assert.equal(typeof OpenBankingService.getConnectedBanks, 'function');
  assert.equal(typeof OpenBankingService.disconnectBank, 'function');
});

test('OpenBankingService: supportedBanks contains all Greek systemic banks and Revolut', () => {
  const bankNames = OpenBankingService.supportedBanks.map(b => b.name);
  assert.ok(bankNames.includes('National Bank of Greece'));
  assert.ok(bankNames.includes('Eurobank'));
  assert.ok(bankNames.includes('Alpha Bank'));
  assert.ok(bankNames.includes('Piraeus Bank'));
  assert.ok(bankNames.includes('Revolut'));
});

test('OpenBankingService: openConnectModal creates and displays modal without throwing', async () => {
  await OpenBankingService.openConnectModal();
  const modal = global.document.getElementById('open-banking-modal');
  assert.ok(modal);
  assert.equal(modal.style.display, 'flex');

  OpenBankingService.closeConnectModal();
  assert.equal(modal.style.display, 'none');
});

test('OpenBankingService: syncTransactions guards against unauthenticated user', async () => {
  const result = await OpenBankingService.syncTransactions({ silent: true });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Unauthorized');
});

test('OpenBankingService: recoverPendingConnection is exported for app-resume recovery', () => {
  assert.equal(typeof OpenBankingService.recoverPendingConnection, 'function');
});

function stubFetch(calls) {
  return async (url, options) => {
    calls.push({
      url: String(url),
      method: (options && options.method) || 'GET',
      body: options && options.body
    });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
}

test('OpenBankingService: a bare Supabase PKCE code is not forwarded to /api/bank-callback', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = stubFetch(calls);

  try {
    // Supabase PKCE logins also come back with ?code=... — only a bank callback
    // carries the JSON state blob produced by /api/bank-auth.
    await OpenBankingService.checkForAuthCallback(
      'https://www.budgetassistant.org/index.html?code=pkce-login-code&state=not-a-bank-state'
    );
  } finally {
    global.fetch = originalFetch;
  }

  assert.equal(calls.filter((call) => call.url.includes('/api/bank-callback')).length, 0);
});

test('OpenBankingService: a bank callback carrying the JSON state blob is forwarded to /api/bank-callback', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  const state = JSON.stringify({ userId: 'user-1', bankName: 'Eurobank', timestamp: Date.now() });

  global.localStorage.setItem('ob_auth_bank', 'Eurobank');
  global.fetch = stubFetch(calls);

  try {
    await OpenBankingService.checkForAuthCallback(
      'com.budgetassistant.app://login-callback?code=auth-code-1&state=' + encodeURIComponent(state)
    );
  } finally {
    global.fetch = originalFetch;
    global.localStorage.removeItem('ob_auth_bank');
    global.localStorage.removeItem('ob_processed_code');
  }

  const posted = calls.filter((call) => call.url.includes('/api/bank-callback'));
  assert.equal(posted.length, 1, 'expected exactly one callback POST');

  const payload = JSON.parse(posted[0].body);
  assert.equal(payload.code, 'auth-code-1');
  assert.equal(payload.state, state);
  assert.equal(payload.bankName, 'Eurobank');
});

test('OpenBankingService: duplicate deliveries of the same bank code only post once', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  const state = JSON.stringify({ userId: 'user-2', bankName: 'Alpha Bank', timestamp: Date.now() });
  const url = 'com.budgetassistant.app://login-callback?code=auth-code-2&state=' + encodeURIComponent(state);

  global.fetch = stubFetch(calls);

  try {
    await OpenBankingService.checkForAuthCallback(url);
    await OpenBankingService.checkForAuthCallback(url);
  } finally {
    global.fetch = originalFetch;
    global.localStorage.removeItem('ob_processed_code');
  }

  assert.equal(calls.filter((call) => call.url.includes('/api/bank-callback')).length, 1);
});

test('OpenBankingService: a success-only deep link triggers recovery instead of a callback POST', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = stubFetch(calls);

  try {
    await OpenBankingService.checkForAuthCallback('com.budgetassistant.app://bank-callback?success=true');
  } finally {
    global.fetch = originalFetch;
  }

  assert.equal(calls.filter((call) => call.url.includes('/api/bank-callback')).length, 0);
});

// ── Bank logos: always the official artwork returned by the provider ─────────
const providerInstitutionFixtures = [
  { name: 'National Bank of Greece', country: 'GR', logo: 'https://enablebanking.com/brands/GR/National%20Bank%20of%20Greece/' },
  { name: 'Eurobank', country: 'GR', logo: 'https://enablebanking.com/brands/GR/Eurobank/' },
  { name: 'Alpha Bank', country: 'GR', logo: 'https://enablebanking.com/brands/GR/Alpha%20Bank/' },
  { name: 'Piraeus Bank', country: 'GR', logo: 'https://enablebanking.com/brands/GR/Piraeus%20Bank/' },
  // A bank the app never hardcoded: the catalogue must still offer it, because
  // a bank missing from the list simply cannot be connected.
  { name: 'Optima Bank', country: 'GR', logo: 'https://enablebanking.com/brands/GR/Optima%20Bank/' },
  { name: 'Revolut', country: 'GR', logo: 'https://enablebanking.com/brands/GR/Revolut/' },
  // Must be dropped by the https-only sanitizer:
  { name: 'Evil Bank', country: 'GR', logo: 'javascript:alert(1)' },
  { name: 'Insecure Bank', country: 'GR', logo: 'http://insecure.example/bank.png' }
];

function stubBankApi(calls, connections) {
  return async (url, options) => {
    const target = String(url);
    calls.push({ url: target, method: (options && options.method) || 'GET' });
    if (target.includes('/api/bank-institutions')) {
      return { ok: true, status: 200, json: async () => ({ institutions: providerInstitutionFixtures }) };
    }
    if (target.includes('/api/bank-connections')) {
      return { ok: true, status: 200, json: async () => ({ connections: connections || [] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

test('OpenBankingService: loads official bank logos live from the provider endpoint', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = stubBankApi(calls);

  let logos;
  try {
    logos = await OpenBankingService.getInstitutionLogos();
  } finally {
    global.fetch = originalFetch;
  }

  assert.equal(calls.filter((call) => call.url.includes('/api/bank-institutions')).length, 1);
  assert.ok(
    logos.eurobank.startsWith('https://enablebanking.com/brands/GR/Eurobank/'),
    'expected the provider Eurobank artwork, got: ' + logos.eurobank
  );
  // Monthly cache-bust so a refreshed logo is not pinned for a year by the
  // provider's `Cache-Control: immutable` response.
  assert.match(logos.eurobank, /[?&]v=\d{4}-\d{2}$/);
  // Only https artwork is accepted — no javascript:, no plain http:
  assert.equal(Object.prototype.hasOwnProperty.call(logos, 'evilbank'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(logos, 'insecurebank'), false);
});

test('OpenBankingService: every supported bank resolves to its current logo', async () => {
  const logos = await OpenBankingService.getInstitutionLogos();

  OpenBankingService.supportedBanks.forEach((bank) => {
    const url = OpenBankingService.resolveBankLogo(bank.name, logos);
    // Greek banks: the bundled official (post-rebrand) logo; others: provider artwork.
    assert.match(url, /^(assets\/banks\/[a-z]+\.svg|https:\/\/enablebanking\.com\/brands\/.+)$/, bank.name + ' should resolve a logo, got: ' + url);
  });
});

test('OpenBankingService: resolveBankLogo rejects unsafe/unknown sources and tolerates name variants', () => {
  assert.equal(OpenBankingService.resolveBankLogo('Optima Bank', { optimabank: 'javascript:alert(1)' }), '');
  assert.equal(OpenBankingService.resolveBankLogo('Optima Bank', { optimabank: 'http://insecure.example/bank.png' }), '');
  assert.equal(OpenBankingService.resolveBankLogo('Άγνωστη Τράπεζα', {}), '');
  assert.equal(OpenBankingService.resolveBankLogo('', {}), '');
  assert.equal(
    OpenBankingService.resolveBankLogo('OPTIMA BANK S.A.', { optimabank: 'https://enablebanking.com/brands/GR/Optima%20Bank/' }),
    'https://enablebanking.com/brands/GR/Optima%20Bank/'
  );
});

test('OpenBankingService: connect modal renders provider logos for connected and available banks', async () => {
  const originalFetch = global.fetch;
  const connections = [{ id: 'conn-1', aspsp_name: 'Eurobank', bank_accounts: [{ balance: '120.00' }] }];
  global.fetch = stubBankApi([], connections);
  global.window.state = { session: { access_token: 'test-token' } };

  try {
    await OpenBankingService.openConnectModal();
  } finally {
    global.fetch = originalFetch;
    delete global.window.state;
  }

  const html = global.document.getElementById('open-banking-modal').innerHTML;
  const eurobankLogo = 'assets/banks/eurobank.svg';

  assert.ok(html.includes(eurobankLogo), 'expected the bundled official Eurobank logo in the modal');
  assert.equal(
    html.split(eurobankLogo).length - 1,
    2,
    'Eurobank logo must appear once for the connection row and once in the bank list'
  );
  assert.ok(html.includes('loading="lazy"'));
  assert.ok(html.includes('decoding="async"'));
  // Graceful fallback when the provider image cannot be loaded (offline).
  assert.ok(html.includes('onerror="this.style.display=\'none\';"'));
  // Banks without a resolved logo still render an icon tile instead of nothing.
  assert.ok(html.includes('fa-solid fa-building-columns'));
  assert.equal(OpenBankingService.resolveBankLogo('Eurobank'), eurobankLogo);
});

test('OpenBankingService: connect modal lists banks known only to the provider catalogue', async () => {
  const originalFetch = global.fetch;
  global.fetch = stubBankApi([], []);
  try {
    await OpenBankingService.openConnectModal();
  } finally {
    global.fetch = originalFetch;
  }

  const html = global.document.getElementById('open-banking-modal').innerHTML;
  assert.ok(html.includes('Optima Bank'), 'the provider catalogue must be rendered, not just the hardcoded five');
  assert.ok(html.includes('Σύνδεση με <strong>επαγγελματικό</strong> λογαριασμό'),
    'business accounts need the PSU-type switch, otherwise the bank shows no accounts');
});

test('OpenBankingService: startConnection sends the ASPSP country and the PSU type', async () => {
  const originalFetch = global.fetch;
  const originalHref = global.window.location.href;
  const calls = [];

  global.fetch = async (url, options) => {
    calls.push({
      url: String(url),
      body: options && options.body ? JSON.parse(options.body) : null
    });
    const payload = JSON.stringify({ url: 'https://auth.enablebanking.com/ais/start?x=1' });
    return { ok: true, status: 200, text: async () => payload, json: async () => JSON.parse(payload) };
  };
  global.window.state = { session: { access_token: 'test-token' } };
  global.localStorage.setItem('ob_psu_type', 'business');

  try {
    // The modal passes the bank object, which carries the provider's country.
    await OpenBankingService.startConnection({ name: 'Revolut', country: 'GB' });
  } finally {
    global.fetch = originalFetch;
    delete global.window.state;
    global.window.location.href = originalHref;
    global.localStorage.removeItem('ob_psu_type');
    global.localStorage.removeItem('ob_auth_pending');
    global.localStorage.removeItem('ob_auth_bank');
  }

  const posted = calls.filter((call) => call.url.includes('/api/bank-auth'));
  assert.equal(posted.length, 1, 'expected exactly one /api/bank-auth call');
  assert.equal(posted[0].body.bankName, 'Revolut');
  assert.equal(posted[0].body.country, 'GB', 'Revolut is published under GB — sending GR makes /auth fail');
  assert.equal(posted[0].body.psuType, 'business');
  assert.equal(posted[0].body.language, 'el');
  assert.equal(posted[0].body.redirectUrl, 'https://www.budgetassistant.org/index.html');
});

test('OpenBankingService: registry keeps each bank country (Revolut is GB)', () => {
  const countries = {};
  OpenBankingService.supportedBanks.forEach((bank) => { countries[bank.id] = bank.country; });

  assert.equal(countries.nbg, 'GR');
  assert.equal(countries.eurobank, 'GR');
  assert.equal(countries.alpha, 'GR');
  assert.equal(countries.piraeus, 'GR');
  assert.equal(countries.revolut, 'GB');
  assert.equal(OpenBankingService.resolveBankCountry('Eurobank'), 'GR');
});

test('OpenBankingService: bundled current official logos win over the provider artwork', () => {
  const fs = require('fs');
  const path = require('path');
  const providerMap = {
    nationalbankofgreece: 'https://enablebanking.com/brands/GR/National%20Bank%20of%20Greece/',
    eurobank: 'https://enablebanking.com/brands/GR/Eurobank/',
    alphabank: 'https://enablebanking.com/brands/GR/Alpha%20Bank/',
    piraeusbank: 'https://enablebanking.com/brands/GR/Piraeus%20Bank/',
    revolut: 'https://enablebanking.com/brands/GR/Revolut/'
  };
  const cases = {
    'National Bank of Greece': 'assets/banks/nbg.svg',
    'Eurobank': 'assets/banks/eurobank.svg',
    'ALPHA BANK S.A.': 'assets/banks/alpha.svg',
    'Piraeus Bank': 'assets/banks/piraeus.svg'
  };
  for (const [name, src] of Object.entries(cases)) {
    assert.equal(OpenBankingService.resolveBankLogo(name, providerMap), src, name);
    assert.ok(fs.existsSync(path.join(__dirname, '..', src)), `${src} is bundled`);
  }
  // No bundled logo → provider artwork is still used.
  assert.equal(OpenBankingService.resolveBankLogo('Revolut', providerMap), providerMap.revolut);
});
