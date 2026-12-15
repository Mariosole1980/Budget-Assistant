// AI chat: household PRO allowance on the server, and which typed messages
// reach Gemini instead of the local engine.
const test = require('node:test');
const assert = require('node:assert/strict');

global.normalizeGreekString = (str) => String(str || '').toLowerCase().normalize('NFD')
  .replace(/[̀-ͯ]/g, '').replace(/[.,\/#!$%\^&\*;:{}=\-_`~()?¿€]/g, '').trim();
global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
global.window = global;
const { isCoachLocalReportQuery } = require('../js/aiCoachService.js');

test('typed questions with «κατηγορία», «ιστορία», «όριο» go to the AI', () => {
  for (const q of [
    'Πόσα ξόδεψα στην κατηγορία διατροφή;',
    'άλλαξε την κατηγορία της τελευταίας κίνησης',
    'πες μου την ιστορία των εξόδων μου',
    'Πού ξοδεύω τα λεφτά μου τον Νοέμβριο;',
    'Πες μου αναλυτικά τις κινήσεις της διατροφής για τον μήνα Νοέμβρη',
    'Πόσο κοντά είμαι στο όριο για τα σούπερ μάρκετ;'
  ]) {
    assert.equal(isCoachLocalReportQuery(normalizeGreekString(q)), false, q);
  }
});

test('short report requests still use the free local report', () => {
  for (const q of ['Πού ξοδεύω τα περισσότερα;', 'Πού πάνε τα λεφτά μου;', 'Πώς πάει ο προϋπολογισμός μου;', 'Top spending']) {
    assert.equal(isCoachLocalReportQuery(normalizeGreekString(q)), true, q);
  }
});

function fakeSupabase({ me, familyRows }) {
  const calls = [];
  global.fetch = async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.searchParams.get('id')) return { ok: true, json: async () => [me] };
    if (u.searchParams.get('family_id')) return { ok: true, json: async () => familyRows };
    return { ok: false, json: async () => ({}) };
  };
  return calls;
}

test('free member of a family with PRO gets the PRO allowance', async () => {
  const { fetchAiPlan } = await import('../functions/api/_plan_limits.js');
  const calls = fakeSupabase({ me: { premium_active: false, family_id: 'fam1' }, familyRows: [{ id: 'admin' }] });
  const plan = await fetchAiPlan({ supabaseUrl: 'https://sb.test', supabaseKey: 'k', authToken: 't', userId: 'u1' });
  assert.equal(plan.tier, 'pro');
  assert.deepEqual(plan.limits, { coach: 20, receipts: 20 });
  assert.ok(calls.some(c => c.includes('family_id=eq.fam1')));
});

test('family without PRO stays free; no family means no family lookup', async () => {
  const { fetchAiPlan } = await import('../functions/api/_plan_limits.js');
  fakeSupabase({ me: { premium_active: false, family_id: 'fam1' }, familyRows: [] });
  assert.equal((await fetchAiPlan({ supabaseUrl: 'https://sb.test', supabaseKey: 'k', authToken: 't', userId: 'u1' })).tier, 'free');
  const calls = fakeSupabase({ me: { premium_active: false, family_id: null }, familyRows: [{ id: 'x' }] });
  assert.equal((await fetchAiPlan({ supabaseUrl: 'https://sb.test', supabaseKey: 'k', authToken: 't', userId: 'u1' })).tier, 'free');
  assert.ok(!calls.some(c => c.includes('family_id=eq.')));
});

test('own AI Plus beats household PRO', async () => {
  const { fetchAiPlan } = await import('../functions/api/_plan_limits.js');
  fakeSupabase({ me: { premium_active: false, family_id: 'fam1', ai_plus_until: new Date(Date.now() + 864e5).toISOString() }, familyRows: [{ id: 'admin' }] });
  assert.equal((await fetchAiPlan({ supabaseUrl: 'https://sb.test', supabaseKey: 'k', authToken: 't', userId: 'u1' })).tier, 'plus');
});

// /api/ai counts a question only after Gemini answered.
async function callAdvisor(geminiOk) {
  const { onRequestPost } = await import('../functions/api/ai.js');
  const rpcs = [];
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/auth/v1/user')) return { ok: true, status: 200, json: async () => ({ id: 'u1' }) };
    if (u.includes('/rest/v1/profiles')) return { ok: true, status: 200, json: async () => [{ premium_active: true, premium_purchased_at: '2026-12-01T00:00:00Z' }] };
    if (u.includes('/rest/v1/rpc/')) { rpcs.push(u.split('/rpc/')[1]); return { ok: true, status: 200, json: async () => 0 }; }
    if (u.includes('generativelanguage')) {
      if (u.endsWith('/models?key=k')) return { ok: false, status: 503, text: async () => 'down', json: async () => ({}) };
      return geminiOk
        ? { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"responseHtml":"ok"}' }] } }] }) }
        : { ok: false, status: 503, text: async () => 'overloaded' };
    }
    return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  };
  const request = new Request('https://www.budgetassistant.org/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://www.budgetassistant.org', Authorization: 'Bearer tok', 'CF-Connecting-IP': 'ip-' + Math.random() },
    body: JSON.stringify({ mode: 'advisor', queryText: 'γεια', stats: {} })
  });
  const res = await onRequestPost({ request, env: { GEMINI_API_KEY: 'k', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon' } });
  return { status: res.status, rpcs };
}

test('a failed AI answer does not use up a question', async () => {
  const r = await callAdvisor(false);
  assert.notEqual(r.status, 200);
  assert.ok(r.rpcs.includes('get_ai_usage'));
  assert.ok(!r.rpcs.includes('increment_ai_usage'), JSON.stringify(r.rpcs));
});

test('a successful AI answer is counted once', async () => {
  const r = await callAdvisor(true);
  assert.equal(r.status, 200);
  assert.deepEqual(r.rpcs.filter(x => x === 'increment_ai_usage'), ['increment_ai_usage']);
});
