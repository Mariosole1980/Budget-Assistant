const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('sign-out only ends the session on this device', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'authControllerService.js'), 'utf8');
  const calls = src.match(/auth\.signOut\([^)]*\)/g) || [];
  assert.ok(calls.length > 0);
  for (const c of calls) assert.match(c, /scope:\s*'local'/, c);
});
