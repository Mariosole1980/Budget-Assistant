// Family invites v2: the invite message, friendly join errors and the
// database migration (household PRO, members-only family_groups).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

test('invite message: code in plain sight, public link, Play link and the 3 steps', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'authControllerService.js'), 'utf8');
  const start = src.indexOf("const FAMILY_INVITE_WEB_BASE");
  const end = src.indexOf('function sendFamilyInviteVia');
  const body = src.slice(start, end);
  const state = { lang: 'el', familyGroup: { name: 'Οικογένεια Κοντού' } };
  const fn = new Function('state', body + '; return { buildFamilyInviteMessage, familyInviteUrl };');
  const { buildFamilyInviteMessage, familyInviteUrl } = fn(state);

  assert.strictEqual(familyInviteUrl('k7p2qx'), 'https://www.budgetassistant.org/app?invite=K7P2QX');
  const el = buildFamilyInviteMessage('K7P2QX');
  assert.match(el, /Κωδικός οικογένειας: K7P2QX/);
  assert.match(el, /https:\/\/www\.budgetassistant\.org\/app\?invite=K7P2QX/);
  assert.match(el, /play\.google\.com\/store\/apps\/details\?id=com\.budgetassistant\.app/);
  assert.match(el, /«Έχω κωδικό οικογένειας»/);
  assert.match(el, /«Οικογένεια Κοντού»/);
  assert.doesNotMatch(el, /localhost|role=/);

  state.lang = 'en';
  const en = buildFamilyInviteMessage('K7P2QX', { email: true, inviterName: 'Marios', familyName: 'Kontos' });
  assert.match(en, /Marios invites you/);
  assert.match(en, /Family code: K7P2QX/);
});

test('join errors are explained in plain words', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'partnerSyncService.js'), 'utf8');
  const start = src.indexOf('function friendlyFamilyJoinError');
  const m = /\r?\n\}\r?\n/.exec(src.slice(start));
  const end = start + m.index + m[0].length;
  const fn = new Function('state', src.slice(start, end) + '; return friendlyFamilyJoinError;');
  const f = fn({ lang: 'el' });
  assert.match(f({ message: 'Family member limit reached. Upgrade to Premium to add more members.' }), /PRO σε κάποιο μέλος του σπιτιού/);
  assert.match(f({ message: 'Invalid invite code' }), /δεν βρέθηκε/);
});

test('migration: household PRO, members-only family_groups, safe lookups', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'family-invite-v2-migration.sql'), 'utf8');
  assert.match(sql, /FUNCTION public\.family_has_pro\(fid UUID, joiner UUID\)/);
  assert.match(sql, /p\.family_id = fid OR p\.id = joiner/);
  assert.match(sql, /NOT public\.family_has_pro\(target_family_id, auth\.uid\(\)\)/);
  const policy = sql.slice(sql.indexOf('CREATE POLICY "Allow members to read family group"'));
  assert.doesNotMatch(policy.slice(0, 400), /invite_code IS NOT NULL/);
  for (const f of ['get_family_invite_preview', 'get_my_pending_invitations', 'regenerate_family_invite_code']) {
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\([A-Z]*\\) TO authenticated`));
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${f}\\([A-Z]*\\) FROM PUBLIC, anon`));
  }
  assert.match(sql, /r <> 'admin'/);
});

test('client no longer reads family_groups by invite code directly (except the old-database fallback)', () => {
  const auth = fs.readFileSync(path.join(ROOT, 'js', 'authService.js'), 'utf8');
  assert.match(auth, /rpc\('get_my_pending_invitations'\)/);
  const ps = fs.readFileSync(path.join(ROOT, 'js', 'partnerSyncService.js'), 'utf8');
  assert.match(ps, /rpc\('get_family_invite_preview', \{ code \}\)/);
});
