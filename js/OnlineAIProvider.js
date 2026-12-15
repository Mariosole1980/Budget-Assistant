window.OnlineAIProvider = (function () {

  async function getAuthHeader() {
    if (window.state && window.state.supabaseClient) {
      try {
        const { data } = await window.state.supabaseClient.auth.getSession();
        if (data && data.session) {
          const nowSec = Math.floor(Date.now() / 1000);
          if (data.session.expires_at && data.session.expires_at < nowSec + 60) {
            try {
              const refreshRes = await window.state.supabaseClient.auth.refreshSession();
              if (refreshRes && refreshRes.data && refreshRes.data.session) {
                return `Bearer ${refreshRes.data.session.access_token}`;
              }
            } catch (refErr) {
              console.warn('[OnlineAIProvider] Session refresh error:', refErr);
            }
          }
          return `Bearer ${data.session.access_token}`;
        }
      } catch (e) {
        console.error('Failed to get session for auth header:', e);
      }
    }
    return '';
  }

  function getTargetUrl() {
    if (
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.protocol.startsWith('capacitor') ||
      (window.location.protocol.startsWith('http') && !window.location.hostname.includes('pages.dev'))
    ) {
      return 'https://budget-assistant-pwa.pages.dev/api/ai';
    }
    return '/api/ai';
  }

  async function processQuery(queryText, categoriesArr = [], accountsArr = [], subcategoriesArr = [], currentDate = null) {
    const categoriesStr = (categoriesArr || []).map(c => (typeof c === 'string' ? c : c.name)).filter(Boolean).join(', ');
    const accountsStr = (accountsArr || []).map(a => (typeof a === 'string' ? a : a.name)).filter(Boolean).join(', ');
    const subcategoriesStr = (subcategoriesArr || []).map(s => (typeof s === 'string' ? s : s.name)).filter(Boolean).join(', ');
    const currDate = currentDate || new Date().toISOString().split('T')[0];

    window.AIDebugLog = window.AIDebugLog || [];
    const log = (msg) => {
      const time = new Date().toLocaleTimeString();
      window.AIDebugLog.push(`[${time}] ${msg}`);
      if (window.AI_DEBUG) console.log(`[OnlineAIProvider] ${msg}`);
    };

    log(`Starting AI query: "${queryText}"`);
    const targetUrl = getTargetUrl();
    log(`Target URL: ${targetUrl}`);

    try {
      const authHeader = await getAuthHeader();
      const headers = { 'Content-Type': 'application/json' };
      if (authHeader) {
        headers['Authorization'] = authHeader;
      }
      const payload = {
        queryText,
        categoriesStr,
        accountsStr,
        subcategoriesStr,
        currentDate: currDate
      };
      let response = await fetch(targetUrl, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(payload)
      });

      // Defensive fallback: if 401 returned due to invalid/expired token, retry once as guest
      if (response.status === 401 && headers['Authorization']) {
        log('Got 401 with Authorization header, retrying once as guest...');
        response = await fetch(targetUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }

      log(`Response status: ${response.status}`);

      if (!response.ok) {
        const errText = await response.text();
        log(`Backend AI failed. Response: ${errText}`);
        return null;
      }

      const data = await response.json();
      log(`Successfully parsed JSON: ${JSON.stringify(data)}`);
      return data;
    } catch (e) {
      log(`Network or parsing error: ${e.message || e}`);
      return null;
    }
  }

  // The server tries several Gemini models within ~55 s; give it a little more,
  // then stop waiting so the chat never hangs with no answer.
  const ADVISOR_TIMEOUT_MS = 65000;

  async function fetchWithTimeout(url, options, timeoutMs) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      return await fetch(url, controller ? { ...options, signal: controller.signal } : options);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Retry once on a dropped connection or a temporary server error
  // (not on 4xx such as the monthly limit).
  function isRetryable(response) {
    return !response || response.status >= 500;
  }

  async function processAdvisorQuery(queryText, stats, history = []) {
    window.AIDebugLog = window.AIDebugLog || [];
    const log = (msg) => {
      const time = new Date().toLocaleTimeString();
      window.AIDebugLog.push(`[${time}] ${msg}`);
      if (window.AI_DEBUG) console.log(`[OnlineAIProvider] ${msg}`);
    };

    log(`Starting AI Advisor query: "${queryText}" with history length: ${history.length}`);
    const targetUrl = getTargetUrl();
    log(`Target URL: ${targetUrl}`);

    try {
      const authHeader = await getAuthHeader();
      const headers = { 'Content-Type': 'application/json' };
      if (authHeader) {
        headers['Authorization'] = authHeader;
      }
      const payload = { mode: 'advisor', queryText, stats, history };
      const send = (h) => fetchWithTimeout(targetUrl, { method: 'POST', headers: h, body: JSON.stringify(payload) }, ADVISOR_TIMEOUT_MS);
      let response = null;
      try { response = await send(headers); } catch (e) { log(`Advisor attempt 1 failed: ${e.message || e}`); }
      if (isRetryable(response)) {
        log('Retrying advisor call once...');
        response = await send(headers);
      }

      // Defensive fallback: if 401 returned due to invalid/expired token, retry once as guest
      if (response.status === 401 && headers['Authorization']) {
        log('Got 401 with Authorization header in Advisor, retrying once as guest...');
        response = await send({ 'Content-Type': 'application/json' });
      }

      log(`Advisor Response status: ${response.status}`);

      if (!response.ok) {
        const errText = await response.text();
        log(`Backend AI Advisor failed. Response: ${errText}`);
        try {
          return JSON.parse(errText);
        } catch (e) {
          return { error: errText };
        }
      }

      const data = await response.json();
      log(`Successfully parsed JSON Advisor response: ${JSON.stringify(data)}`);
      return data;
    } catch (e) {
      log(`Network or parsing error in Advisor: ${e.message || e}`);
      return null;
    }
  }

  return {
    processQuery,
    processAdvisorQuery
  };
})();
