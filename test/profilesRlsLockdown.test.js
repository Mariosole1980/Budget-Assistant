'use strict';

// ============================================================================
// profiles RLS lockdown (profiles-rls-lockdown-migration.sql)
// ============================================================================
// public.profiles had SELECT policies with USING (true), so any signed-in user
// could read every user's email / premium / family data. These tests:
//   1. check the lockdown migration drops the open policies and keeps the
//      own-or-family policy, inside one transaction with a safety net;
//   2. stop any SQL file in the repo from re-creating an open SELECT policy
//      on profiles (re-running old migrations is how it came back);
//   3. stop client code from reading profiles of users outside your family
//      (the RLS policy would now return nothing for them);
//   4. model the policy predicate and assert who can see which row.
// ============================================================================

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const MIGRATION = path.join(ROOT, 'profiles-rls-lockdown-migration.sql');

function stripSqlComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
}

function norm(sql) {
  return stripSqlComments(sql).replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------------------
// 1. The migration itself
// ---------------------------------------------------------------------------

test('lockdown migration drops both open profiles SELECT policies', () => {
  const sql = norm(fs.readFileSync(MIGRATION, 'utf8'));
  assert.match(sql, /DROP POLICY IF EXISTS "Profiles visible to everyone" ON public\.profiles;/);
  assert.match(sql, /DROP POLICY IF EXISTS "Allow read-only profile access by email or id" ON public\.profiles;/);
  assert.doesNotMatch(sql, /CREATE POLICY "Profiles visible to everyone"/);
  assert.doesNotMatch(sql, /CREATE POLICY "Allow read-only profile access by email or id"/);
});

test('lockdown migration keeps the own-or-family read policy via a SECURITY DEFINER helper', () => {
  const sql = norm(fs.readFileSync(MIGRATION, 'utf8'));
  assert.match(
    sql,
    /CREATE POLICY "Allow read own or family profiles" ON public\.profiles FOR SELECT TO authenticated USING \( id = auth\.uid\(\) OR \( family_id IS NOT NULL AND family_id = public\.get_my_family_id\(\) \) \);/
  );
  const fn = sql.match(/CREATE OR REPLACE FUNCTION public\.get_my_family_id\(\)(.*?)AS \$\$/);
  assert.ok(fn, 'get_my_family_id() is (re)defined');
  assert.match(fn[1], /SECURITY DEFINER/);
  assert.match(fn[1], /SET search_path = public/);
});

test('lockdown migration is atomic and refuses to commit while profiles is still open', () => {
  const sql = norm(fs.readFileSync(MIGRATION, 'utf8'));
  const begin = sql.indexOf('BEGIN;');
  const commit = sql.lastIndexOf('COMMIT;');
  assert.ok(begin >= 0 && commit > begin, 'wrapped in BEGIN ... COMMIT');
  assert.match(sql, /RAISE EXCEPTION 'profiles still has a SELECT policy with qual = true; rolling back'/);
  assert.match(sql, /RAISE EXCEPTION 'own\/family read policy missing; rolling back'/);
  // The catch-all drop must never remove the intended policy.
  assert.match(sql, /policyname <> 'Allow read own or family profiles'/);
});

test('lockdown migration does not touch INSERT/UPDATE/DELETE policies or add an email lookup', () => {
  const sql = norm(fs.readFileSync(MIGRATION, 'utf8'));
  assert.doesNotMatch(sql, /FOR (INSERT|UPDATE|DELETE)/);
  // An exact-email lookup RPC would be an account-enumeration oracle; the
  // invite flow does not need one (it only inserts into pending_invitations).
  const functions = sql.match(/CREATE (OR REPLACE )?FUNCTION [\w.]+/g) || [];
  assert.deepStrictEqual(functions, ['CREATE OR REPLACE FUNCTION public.get_my_family_id']);
  assert.doesNotMatch(sql.replace(/"[^"]*"/g, '""'), /email/i);
});

// ---------------------------------------------------------------------------
// 2. No SQL file may re-open profiles
// ---------------------------------------------------------------------------

test('no SQL file in the repo creates an open SELECT policy on profiles', () => {
  const files = fs.readdirSync(ROOT).filter(f => f.endsWith('.sql'));
  assert.ok(files.length > 5, 'found the repo SQL files');
  const offenders = [];
  for (const f of files) {
    const sql = norm(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    const re = /CREATE POLICY "[^"]+" ON public\.profiles (.*?);/g;
    let m;
    while ((m = re.exec(sql))) {
      const body = m[1];
      if (/FOR (SELECT|ALL)\b/.test(body) || !/FOR (INSERT|UPDATE|DELETE)\b/.test(body)) {
        if (/USING \(\s*true\s*\)/i.test(body)) offenders.push(`${f}: ${m[0].slice(0, 120)}`);
      }
    }
  }
  assert.deepStrictEqual(offenders, []);
});

// ---------------------------------------------------------------------------
// 3. Client code reads only own / family profiles
// ---------------------------------------------------------------------------

function listJs(dir) {
  return fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.js') && !f.endsWith('.min.js'))
    .map(f => path.join(dir, f));
}

test('client reads of profiles filter by own id or family_id only', () => {
  const files = [...listJs(path.join(ROOT, 'js')), path.join(ROOT, 'app.js'), path.join(ROOT, 'web-ui.js')];
  const reads = [];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    const re = /\.from\(\s*['"`]profiles['"`]\s*\)/g;
    let m;
    while ((m = re.exec(src))) {
      // The query chain: up to the next statement end or the next .from(.
      const rest = src.slice(m.index + m[0].length, m.index + m[0].length + 600);
      const stop = rest.search(/;|\.from\(/);
      const chain = stop >= 0 ? rest.slice(0, stop) : rest;
      if (/\.(update|insert|upsert|delete)\(/.test(chain)) continue; // writes use other policies
      if (!/\.select\(/.test(chain)) continue;
      reads.push({ file: path.relative(ROOT, file), chain });
    }
  }
  assert.ok(reads.length >= 2, 'found the profile reads in authService/notificationHub');
  for (const r of reads) {
    assert.match(
      r.chain,
      /\.eq\(\s*['"](id|family_id)['"]/,
      `${r.file} reads profiles without an id/family_id filter: ${r.chain.trim().slice(0, 120)}`
    );
    assert.doesNotMatch(
      r.chain,
      /\.(ilike|like|or|in)\(|\.eq\(\s*['"]email['"]/,
      `${r.file} looks up profiles of other users: ${r.chain.trim().slice(0, 120)}`
    );
  }
});

test('invite-by-email does not query profiles (it only records a pending invitation)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'partnerSyncService.js'), 'utf8');
  assert.doesNotMatch(src, /\.from\(\s*['"`]profiles['"`]\s*\)/);
  assert.match(src, /\.from\('pending_invitations'\)\s*\.insert\(/);
});

// ---------------------------------------------------------------------------
// 4. Reference model of the policy predicate
// ---------------------------------------------------------------------------

// Mirrors: id = auth.uid() OR (family_id IS NOT NULL AND family_id = get_my_family_id())
function canRead(allProfiles, uid, row) {
  const me = allProfiles.find(p => p.id === uid);
  const myFamily = me ? me.family_id : null;
  return row.id === uid || (row.family_id != null && row.family_id === myFamily);
}

function visibleTo(allProfiles, uid) {
  return allProfiles.filter(r => canRead(allProfiles, uid, r)).map(r => r.id).sort();
}

const PROFILES = [
  { id: 'alice', family_id: 'fam1', email: 'a@x' },
  { id: 'bob', family_id: 'fam1', email: 'b@x' },
  { id: 'carol', family_id: 'fam2', email: 'c@x' },
  { id: 'dave', family_id: null, email: 'd@x' },
  { id: 'erin', family_id: null, email: 'e@x' },
];

test('policy model: family members see each other, nobody sees strangers', () => {
  assert.deepStrictEqual(visibleTo(PROFILES, 'alice'), ['alice', 'bob']);
  assert.deepStrictEqual(visibleTo(PROFILES, 'bob'), ['alice', 'bob']);
  assert.deepStrictEqual(visibleTo(PROFILES, 'carol'), ['carol']);
});

test('policy model: users without a family see only themselves (NULL family never matches)', () => {
  assert.deepStrictEqual(visibleTo(PROFILES, 'dave'), ['dave']);
  assert.deepStrictEqual(visibleTo(PROFILES, 'erin'), ['erin']);
});

test('policy model: an unknown/anon uid sees nothing', () => {
  assert.deepStrictEqual(visibleTo(PROFILES, 'mallory'), []);
  assert.deepStrictEqual(visibleTo(PROFILES, null), []);
});
