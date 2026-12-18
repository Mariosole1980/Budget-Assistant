'use strict';

// Reported 2026-12-18: notes permanently deleted on the phone kept showing on
// the web, and the web kept re-uploading them so the phone deleted them again
// on every sync. Cause: notesService called a bare `writeSyncTombstones`, which
// only exists inside the SupabaseRealtimeService module, so the cloud deletion
// marker was never written and other devices never learned of the delete.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'notesService.js'), 'utf8');

function extract(startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, 'not found: ' + startMarker);
  let end;
  if (endMarker === 'FN_END') {
    const m = /\r?\n\}\r?\n/.exec(src.slice(start));
    end = m ? start + m.index : -1;
  } else {
    end = src.indexOf(endMarker, start);
  }
  assert.ok(end > start, 'end not found for: ' + startMarker);
  return src.slice(start, end);
}

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function makeSandbox(cloudTombIds) {
  const written = [];
  const recorded = [];
  const sandbox = {
    console: { warn() {}, log() {} },
    state: { supabaseClient: {}, currentUser: { id: 'u1' } },
    window: {
      SupabaseRealtimeService: {
        fetchTombstonesForTable: async (t) => (t === 'notes' ? cloudTombIds.map(id => ({ row_id: id })) : []),
        writeSyncTombstones: async (t, ids) => { written.push([t, ids]); },
      },
    },
    recordPermanentlyDeletedNoteIds: (ids, opts) => { recorded.push([ids, opts]); },
  };
  const code = extract('function _notesRealtimeFn(name) {', 'function recordPermanentlyDeletedNoteIds(');
  vm.createContext(sandbox);
  vm.runInContext(code + '\nthis.exchangeNoteTombstones = exchangeNoteTombstones;', sandbox);
  return { sandbox, written, recorded };
}

test('a delete made on another device is applied locally and excluded from upload', async () => {
  const { sandbox, written, recorded } = makeSandbox([A]);
  const out = await sandbox.exchangeNoteTombstones(new Set());
  assert.ok(out.has(A));
  assert.strictEqual(JSON.stringify(recorded.map(r => r[0])), JSON.stringify([[A]]));
  assert.strictEqual(recorded[0][1].writeCloudTombstone, false);
  assert.strictEqual(written.length, 0);
});

test('an old local-only delete is published to the cloud once', async () => {
  const { sandbox, written } = makeSandbox([A]);
  const out = await sandbox.exchangeNoteTombstones(new Set([A, B, 'local_123']));
  assert.ok(out.has(B));
  // A is already in the cloud, non-UUID ids are skipped.
  assert.strictEqual(JSON.stringify(written), JSON.stringify([['notes', [B]]]));
});

test('nothing is written when both sides already agree', async () => {
  const { sandbox, written, recorded } = makeSandbox([C]);
  await sandbox.exchangeNoteTombstones(new Set([C]));
  assert.strictEqual(written.length, 0);
  assert.strictEqual(recorded.length, 0);
});

test('syncNotes runs the exchange before merging, and the delete path no longer uses a bare global', () => {
  const body = extract('async function syncNotes() {', 'FN_END');
  const ex = body.indexOf('pendingDeleteNoteIds = await exchangeNoteTombstones(pendingDeleteNoteIds);');
  assert.ok(ex > 0);
  assert.ok(ex < body.indexOf('mergeNotes(state.notes, remoteNotes)'));
  const rec = extract('function recordPermanentlyDeletedNoteIds(', 'FN_END');
  assert.doesNotMatch(rec, /typeof writeSyncTombstones === 'function'/);
  assert.match(rec, /_notesTombstoneWriter\(\)/);
});
