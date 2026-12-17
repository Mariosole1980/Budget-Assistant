'use strict';

// ---------------------------------------------------------------------------
// GUARD: no Greek UI text may bypass the language switch.
//
// ROOT CAUSE this guards against (Dec 2026): a phone set to English still showed
// Greek on Overview, More and App Preferences («/ ημέρα», «ΕΒΔΟΜΑΔΑ», «Σκορ:»,
// «Ημερολόγιο Cash Flow», «Απτική Ανάδραση»…). Two ways Greek escaped:
//   1. Static markup in index.html written in Greek with NO data-i18n attribute.
//      applyLanguage() only rewrites elements that carry data-i18n*, so those
//      nodes stayed Greek forever. The older guard in translations.test.js only
//      checked that keys which ARE used exist — it could not see text that never
//      got a key, so the same bug kept coming back with every new feature.
//   2. JS renderers building strings in Greek only (e.g. the Safe-to-Spend
//      subtitle «N ημέρες απομένουν • Μετά από πάγιες …») with no lang branch.
//
// This test fails when:
//   - index.html has a Greek text node / title / placeholder / aria-label that is
//     not covered by data-i18n / data-i18n-html / data-i18n-title /
//     data-i18n-placeholder / data-i18n-aria;
//   - a JS file loaded by index.html (plus app.js, web-ui.js and inline <script>s)
//     contains a Greek string literal that is not behind a language switch
//     (`lang === 'el' ? … : …`, `isEl ? …`, `if (isEn) return …`, `L('…', '…')`,
//     an `el:` / `…El` / `GREEK_…` named value, a TRANSLATIONS[...] fallback, or
//     a comparison/regex/includes() used for parsing input).
//
// How to fix a failure: move the text into js/translations.js (both el and en)
// and reference it with data-i18n in HTML or TRANSLATIONS[state.lang][key] / the
// file's L(el, en) helper in JS. Only genuine data (category keys stored in the
// database, keyword lists used to parse what the user types, bank names…) may be
// added to test/fixtures/i18n-greek-allowlist.json.
// To print the current findings in allow-list format: I18N_GREEK_DUMP=1 npm test
// ---------------------------------------------------------------------------

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const espree = require('espree');

const ROOT = path.join(__dirname, '..');
const GREEK = /[Ͱ-Ͽἀ-῿]/;
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const ALLOW = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'i18n-greek-allowlist.json'), 'utf8'));

// Whole files that are data, not UI: category/keyword/currency dictionaries and
// parsers that must understand Greek input regardless of the UI language.
const DATA_FILES = new Set([
  'js/constants.js',
  'js/categoryIcons.js',
  'js/CurrencyService.js',
  'js/NLPProcessor.js',
  'js/IntentCorpus.js',
  'js/KnowledgeGraph.js',
  'js/MemoryEngine.js',
  'js/bankNotificationParser.js',
  'js/autocompleteService.js',
  'js/utils.js',
]);
// Vendored libraries and the translation table itself.
const SKIP_FILES = new Set(['js/supabase.js', 'js/chart.js', 'js/chartjs-plugin-datalabels.js', 'js/sortable.min.js', 'js/translations.js']);

// ---------------------------------------------------------------------------
// 1. index.html static markup
// ---------------------------------------------------------------------------
// Elements whose Greek default is rewritten by code on every language change.
const HTML_ALLOWED_IDS = new Set([
  'lang-setting-val', // shows the *current* language name; set by applyLanguage()
]);

function scanHtml(html) {
  const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  const ATTRS = [['title', 'data-i18n-title'], ['placeholder', 'data-i18n-placeholder'], ['aria-label', 'data-i18n-aria']];
  const lineAt = pos => html.slice(0, pos).split('\n').length;
  const out = [];
  const stack = [];
  const re = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>|<\/?([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+/g;
  let m;
  while ((m = re.exec(html))) {
    const tok = m[0];
    if (tok.startsWith('<!--') || m[1]) continue;
    if (m[2]) {
      const tag = m[2].toLowerCase();
      if (tok.startsWith('</')) {
        for (let k = stack.length - 1; k >= 0; k--) if (stack[k].tag === tag) { stack.length = k; break; }
        continue;
      }
      const attrs = m[3] || '';
      for (const [attr, dataAttr] of ATTRS) {
        const am = attrs.match(new RegExp(`\\s${attr}="([^"]*)"`));
        if (am && GREEK.test(am[1]) && !attrs.includes(dataAttr + '=')) {
          out.push(`index.html:${lineAt(m.index)} ${attr}="${am[1]}" needs ${dataAttr}`);
        }
      }
      const parent = stack[stack.length - 1];
      const node = {
        tag,
        id: (attrs.match(/\sid="([^"]+)"/) || [])[1],
        covered: /\sdata-i18n(-html)?=/.test(attrs) || !!(parent && parent.covered && parent.html),
        html: /\sdata-i18n-html=/.test(attrs) || !!(parent && parent.html),
      };
      if (!VOID.has(tag) && !/\/\s*$/.test(attrs)) stack.push(node);
      continue;
    }
    if (!GREEK.test(tok)) continue;
    const parent = stack[stack.length - 1];
    if (parent && (parent.covered || HTML_ALLOWED_IDS.has(parent.id))) continue;
    out.push(`index.html:${lineAt(m.index)} <${parent ? parent.tag : '?'}> "${tok.trim().replace(/\s+/g, ' ').slice(0, 80)}" needs data-i18n`);
  }
  return out;
}

test('index.html: every Greek text / title / placeholder / aria-label is translatable', () => {
  const leaks = scanHtml(INDEX_HTML);
  assert.deepStrictEqual(leaks, [], `Greek markup without data-i18n* (it will stay Greek in English):\n  ${leaks.join('\n  ')}`);
});

// ---------------------------------------------------------------------------
// 2. JavaScript: Greek string literals must sit behind a language switch
// ---------------------------------------------------------------------------
const LANG_TEST_RE = /\blang\b|isEl|isEn|isGreek|isEnglish|_lang|Lang\b|language|\bgreek\b|\benglish\b/i;
// flags named like `_recEn`, `isEnReport`, `useEl` (case-sensitive on purpose: not "label")
const LANG_FLAG_RE = /[a-z_](En|El)(Report|Ui)?\b/;
const LANG_BARE_RE = /^\s*!?\s*\(?\s*(el|gr|en|_el|_en|EL|EN|isGr|GR)\s*\)?\s*$/;
const isLangTest = t => LANG_TEST_RE.test(t) || LANG_FLAG_RE.test(t) || LANG_BARE_RE.test(t);
// Names that say "this is the Greek variant": monthNamesEl, GREEK_MONTHS, _EL_MONTHS, el, grAdvice…
const EL_NAME = /(^|[^a-z])(el|gr|greek)([^a-z]|$)|El$|Gr$|Greek|GREEK|_EL_|_EL\b|^EL_|^el[A-Z]|^gr[A-Z]/;
// Two-argument language pickers: L('Ελ', 'En'), t(), tr(), _chatSelectionLabel(key, el, en)…
const PICKER_CALLEE = /^(L|_L|_exL|t|tr|_t|T|loc|pick|bi|txt|tx|LL|_)$/;
const PARSE_CALLEE = /\.(includes|startsWith|endsWith|test|match|matchAll|replace|replaceAll|indexOf|lastIndexOf|split|search)$|^console\.|RegExp$/;

function precededByLangReturn(body, stmt, src) {
  const idx = body.indexOf(stmt);
  for (let j = 0; j < idx; j++) {
    const s = body[j];
    if (s.type === 'IfStatement' && isLangTest(src(s.test)) && /\breturn\b|\bthrow\b/.test(src(s.consequent))) return true;
  }
  return false;
}

function isGuarded(node, ancestors, src) {
  let child = node;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const a = ancestors[i];
    switch (a.type) {
      case 'BinaryExpression':
        if (['===', '==', '!==', '!='].includes(a.operator)) return true; // comparing input
        break;
      case 'ConditionalExpression':
        if (child !== a.test && isLangTest(src(a.test))) return true;
        break;
      case 'IfStatement':
        if (child !== a.test && isLangTest(src(a.test))) return true;
        break;
      case 'LogicalExpression':
        if (child === a.right && isLangTest(src(a.left))) return true;
        if (child === a.right && /TRANSLATIONS|langDict|\btrans\b|dict|i18n/i.test(src(a.left))) return true; // missing-key fallback
        break;
      case 'Property': {
        const k = String(a.key.name || a.key.value);
        if (child === a.value && EL_NAME.test(k)) return true;
        break;
      }
      case 'VariableDeclarator':
        if (child === a.init && a.id.type === 'Identifier' && EL_NAME.test(a.id.name)) return true;
        break;
      case 'AssignmentExpression': {
        // judge only the assigned name: `monthsEl = …` yes, `el.textContent = …` no
        const target = a.left.type === 'MemberExpression' ? src(a.left.property) : src(a.left);
        if (child === a.right && EL_NAME.test(target)) return true;
        break;
      }
      case 'CallExpression':
      case 'NewExpression': {
        const callee = src(a.callee);
        if (PICKER_CALLEE.test(callee) || PARSE_CALLEE.test(callee)) return true;
        // fn(key?, 'Ελληνικά', 'English') — a Greek literal directly followed by a non-Greek one
        const args = a.arguments;
        const k = args.indexOf(child);
        const next = args[k + 1];
        if (k >= 0 && next && (next.type === 'Literal' || next.type === 'TemplateLiteral') && !GREEK.test(src(next))) return true;
        break;
      }
      case 'SwitchCase':
        if (child === a.test) return true;
        if (precededByLangReturn(a.consequent, child, src)) return true;
        break;
      case 'BlockStatement':
      case 'Program':
        if (precededByLangReturn(a.body, child, src)) return true;
        break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
        if (a.id && EL_NAME.test(a.id.name)) return true;
        break;
      default:
        break;
    }
    child = a;
  }
  return false;
}

function literalText(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral') return node.quasis.map(q => q.value.cooked).join('${}');
  return null;
}

function scanJs(code, label) {
  let ast;
  const opts = { ecmaVersion: 'latest', range: true, loc: true };
  try { ast = espree.parse(code, Object.assign({ sourceType: 'script' }, opts)); }
  catch (e) { ast = espree.parse(code, Object.assign({ sourceType: 'module' }, opts)); }
  const src = n => code.slice(n.range[0], n.range[1]);
  const hits = [];
  (function walk(node, ancestors) {
    const text = literalText(node);
    if (text !== null && GREEK.test(text)) {
      if (!isGuarded(node, ancestors, src)) hits.push({ line: node.loc.start.line, text: text.replace(/\s+/g, ' ').trim() });
      if (node.type === 'Literal') return;
    }
    const next = ancestors.concat([node]);
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'range') continue;
      const v = node[key];
      if (Array.isArray(v)) v.forEach(c => c && typeof c.type === 'string' && walk(c, next));
      else if (v && typeof v.type === 'string') walk(v, next);
    }
  })(ast, []);
  return hits.map(h => Object.assign(h, { file: label }));
}

function loadedScripts() {
  const files = new Set(['app.js', 'web-ui.js']);
  const re = /<script\b[^>]*\bsrc="([^"?]+)(?:\?[^"]*)?"/g;
  let m;
  while ((m = re.exec(INDEX_HTML))) {
    if (/^js\/[^/]+\.js$/.test(m[1])) files.add(m[1]);
  }
  return [...files].filter(f => !SKIP_FILES.has(f) && !DATA_FILES.has(f) && fs.existsSync(path.join(ROOT, f)));
}

function inlineScripts() {
  const out = [];
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(INDEX_HTML))) {
    if (!GREEK.test(m[1])) continue;
    const offset = INDEX_HTML.slice(0, m.index).split('\n').length - 1;
    scanJs(m[1], 'index.html#inline').forEach(h => { h.line += offset; out.push(h); });
  }
  return out;
}

function collectJsLeaks() {
  const all = [];
  for (const f of loadedScripts()) all.push(...scanJs(fs.readFileSync(path.join(ROOT, f), 'utf8'), f));
  all.push(...inlineScripts());
  return all;
}

test('JS: no Greek UI string bypasses the language switch (outside the data allow-list)', () => {
  const all = collectJsLeaks();
  if (process.env.I18N_GREEK_DUMP) {
    const dump = {};
    all.forEach(h => { (dump[h.file] = dump[h.file] || new Set()).add(h.text); });
    const obj = {};
    Object.keys(dump).sort().forEach(f => { obj[f] = [...dump[f]].sort(); });
    console.log(JSON.stringify(obj, null, 2));
  }
  const leaks = all.filter(h => !(ALLOW[h.file] || []).includes(h.text));
  assert.deepStrictEqual(
    leaks.map(h => `${h.file}:${h.line} "${h.text.slice(0, 90)}"`),
    [],
    'Greek text that English users would see. Use TRANSLATIONS / L(el, en) / a lang branch ' +
    '(see the header of this test). Only real data belongs in test/fixtures/i18n-greek-allowlist.json.'
  );
});

test('allow-list has no stale entries (keeps it honest as code gets fixed)', () => {
  const found = {};
  collectJsLeaks().forEach(h => { (found[h.file] = found[h.file] || new Set()).add(h.text); });
  const stale = [];
  for (const [file, list] of Object.entries(ALLOW)) {
    if (file.startsWith('_')) continue;
    list.forEach(text => { if (!found[file] || !found[file].has(text)) stale.push(`${file}: "${text}"`); });
  }
  assert.deepStrictEqual(stale, [], 'Remove these from test/fixtures/i18n-greek-allowlist.json');
});

// ---------------------------------------------------------------------------
// 3. Self-test of the scanner, so a refactor of the guard can't silently pass everything
// ---------------------------------------------------------------------------
test('scanner flags unguarded Greek and accepts guarded Greek', () => {
  const bad = [
    "el.textContent = `${n} ημέρες απομένουν`;",
    "x.innerHTML = '<span>Σκορ:</span>';",
    "showToast('Αποθηκεύτηκε');",
  ];
  const good = [
    "el.textContent = state.lang === 'el' ? 'Σκορ:' : 'Score:';",
    "el.textContent = L('Σκορ:', 'Score:');",
    "const monthNamesEl = ['Ιαν', 'Φεβ'];",
    "if (q.includes('πόσα')) run();",
    "function f(){ if (isEn) return 'Day'; return 'Ημέρα'; }",
    "const m = { el: 'Ναι', en: 'Yes' };",
    "x = TRANSLATIONS[lang]['k'] || 'Ναι';",
  ];
  bad.forEach(c => assert.strictEqual(scanJs(c, 't').length, 1, `should flag: ${c}`));
  good.forEach(c => assert.strictEqual(scanJs(c, 't').length, 0, `should accept: ${c}`));
  assert.strictEqual(scanHtml('<div><span>Σκορ:</span></div>').length, 1);
  assert.strictEqual(scanHtml('<span data-i18n="k">Σκορ:</span>').length, 0);
  assert.strictEqual(scanHtml('<button title="Κλείσιμο"></button>').length, 1);
  assert.strictEqual(scanHtml('<button title="Κλείσιμο" data-i18n-title="btn_close"></button>').length, 0);
});
