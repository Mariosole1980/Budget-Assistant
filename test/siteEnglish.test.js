// Every Greek text on the Greek-only website pages has an English version
// (js/site-en/<page>.js, applied by js/siteI18n.js). A new Greek sentence added to
// one of these pages without its English fails here, before it reaches visitors abroad.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const PAGES = ['tools', 'security', 'download', 'health-quiz', 'delete-account'];
const GREEK = /[\u0370-\u03ff\u1f00-\u1fff]/;
const ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'content'];

const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
function decode(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}

function loadDict(page) {
  const ctx = { window: {} };
  vm.createContext(ctx);
  if (['tools', 'security', 'download'].includes(page)) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/site-en/common.js'), 'utf8'), ctx);
  }
  vm.runInContext(fs.readFileSync(path.join(ROOT, `js/site-en/${page}.js`), 'utf8'), ctx);
  const d = ctx.window.BA_SITE_EN;
  return { t: d.t || {}, p: (d.p || []).map(([re, to]) => [new RegExp('^' + re + '$'), to]), s: d.s || [] };
}

function covered(dict, text) {
  if (Object.prototype.hasOwnProperty.call(dict.t, text)) return true;
  return dict.p.some(([re]) => re.test(text));
}

function extract(html) {
  const scripts = [];
  const markup = html.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (m, body) => { scripts.push(body); return ' '; })
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const texts = new Set();
  const attrs = new Set();
  markup.split(/<[^>]*>/).forEach((t) => { const n = norm(decode(t)); if (n && GREEK.test(n)) texts.add(n); });
  const tagRe = /<[a-z][^>]*>/gi;
  let m;
  while ((m = tagRe.exec(markup))) {
    for (const a of ATTRS) {
      const am = new RegExp('\\s' + a + '="([^"]*)"', 'i').exec(m[0]);
      if (am && GREEK.test(am[1])) attrs.add(norm(decode(am[1])));
    }
  }
  const literals = new Set();
  const litRe = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`([^`]*)`/g;
  scripts.forEach((sc) => {
    let lm;
    while ((lm = litRe.exec(sc))) {
      const v = lm[1] ?? lm[2] ?? lm[3];
      if (GREEK.test(v)) literals.add(v.replace(/\\'/g, "'"));
    }
  });
  return { texts, attrs, literals };
}

for (const page of PAGES) {
  test(`${page}.html: every Greek text has English`, () => {
    const html = fs.readFileSync(path.join(ROOT, `${page}.html`), 'utf8');
    assert.match(html, new RegExp(`<script src="/js/site-en/${page}.js"></script>\\s*<script src="/js/siteI18n.js"></script>`));
    const dict = loadDict(page);
    const { texts, attrs, literals } = extract(html);
    assert.ok(texts.size > 10, 'page text was found');
    const missing = [];
    texts.forEach((t) => { if (!covered(dict, t)) missing.push('text: ' + t); });
    attrs.forEach((t) => { if (!covered(dict, t)) missing.push('attribute: ' + t); });
    literals.forEach((t) => {
      if (!covered(dict, norm(t)) && !dict.s.includes(t)) missing.push('script: ' + t);
    });
    assert.deepEqual(missing, [], `Greek on ${page}.html without English in js/site-en/${page}.js`);
  });
}

test('the switcher picks the visitor language: own choice, then country, then last, then browser', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js/siteI18n.js'), 'utf8');
  assert.match(src, /if \(userSet && \(saved === 'el' \|\| saved === 'en'\)\) return saved;\s*var geo = window\.__BA_GEO/);
});
