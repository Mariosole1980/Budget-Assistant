// Guards against request loops that failed with HTTP 400 on every sync:
//  - public.categories has no `hidden` / `subcategories` columns
//  - sync_tombstones.row_id is a uuid column, so text keys ("expense:::name")
//    can never be used in a filter on it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const JS_DIR = path.join(__dirname, '..', 'js');
const files = fs.readdirSync(JS_DIR).filter(f => f.endsWith('.js')).map(f => [f, fs.readFileSync(path.join(JS_DIR, f), 'utf8')]);

test('categories writes only send columns that exist', () => {
  const offenders = [];
  for (const [name, src] of files) {
    const re = /from\('categories'\)\s*\.(upsert|insert|update)\(\s*(\{[\s\S]*?\})\s*[,)]/g;
    let m;
    while ((m = re.exec(src))) {
      const body = m[2];
      if (/\bhidden\s*:/.test(body) || /\bsubcategories\s*:/.test(body)) {
        offenders.push(name + ':' + src.slice(0, m.index).split('\n').length);
      }
    }
  }
  assert.deepEqual(offenders, [], 'categories payload with hidden/subcategories');
});

test('category rename fields do not include hidden', () => {
  const src = files.find(([n]) => n === 'categoryPickerView.js')[1];
  const call = src.slice(src.indexOf('await _renameCategoryInCloud('), src.indexOf('await _renameCategoryInCloud(') + 400);
  assert.ok(!/hidden\s*:/.test(call.split('});')[0]));
});

test('sync_tombstones row_id filters never use text keys', () => {
  const offenders = [];
  for (const [name, src] of files) {
    const re = /from\('sync_tombstones'\)[\s\S]{0,200}?\.in\('row_id',\s*([^)]*)\)/g;
    let m;
    while ((m = re.exec(src))) {
      if (m[1].includes(':::') || /\[\s*canonical\.name/.test(m[1])) offenders.push(name + ':' + src.slice(0, m.index).split('\n').length);
    }
  }
  assert.deepEqual(offenders, []);
});
