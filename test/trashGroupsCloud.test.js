// Recycle bin: deleted recurring series are copied to the cloud (trash_groups)
// so the web app and other phones see them; restore stays on the phone that
// deleted the series; a restore/permanent delete anywhere removes it everywhere.
const test = require('node:test');
const assert = require('node:assert/strict');

const ME = 'user-me', PARTNER = 'user-partner';

function fakeClient(rows, opts = {}) {
  const calls = { upserts: [], deletes: [] };
  const client = {
    from(table) {
      assert.equal(table, 'trash_groups');
      return {
        select() { return this; },
        order() { return this; },
        limit() { return Promise.resolve(opts.selectError ? { data: null, error: { message: 'relation does not exist' } } : { data: rows.slice(), error: null }); },
        upsert(r) { calls.upserts.push(...r); r.forEach(x => rows.push({ id: x.id, user_id: x.user_id, payload: x.payload, deleted_at: x.deleted_at })); return Promise.resolve({ error: opts.upsertError || null }); },
        delete() { return { in(col, ids) { calls.deletes.push(...ids); return Promise.resolve({ error: null }); } }; }
      };
    }
  };
  return { client, calls };
}

function setup(rows, opts) {
  const { client, calls } = fakeClient(rows, opts);
  global.state = { currentUser: { id: ME }, userProfile: { family_id: 'fam' }, supabaseClient: client, isSupabaseEnabled: true };
  global.promiseTimeout = (p) => p;
  delete require.cache[require.resolve('../js/trashBinService.js')];
  const T = require('../js/trashBinService.js');
  return { T, calls };
}

const series = (id, extra) => Object.assign({ id, is_recurring_group: true, note: 'PLAYSTATION 5', amount: 39.1, deleted_at: '2026-12-10T10:00:00Z', templateBackup: { id: 'tpl' } }, extra);

test('a series deleted on this phone is uploaded once and kept', async () => {
  const rows = [];
  const { T, calls } = setup(rows);
  const out = await T.syncTrashGroupsWithCloud([series('trash_group_1')]);
  assert.equal(calls.upserts.length, 1);
  assert.equal(calls.upserts[0].id, ME + ':trash_group_1');
  assert.equal(calls.upserts[0].family_id, 'fam');
  assert.equal('_cloud' in calls.upserts[0].payload, false);
  assert.equal(out.length, 1);
  assert.equal(out[0]._cloud, true);
  assert.equal(out[0]._remote, undefined);
  // next open: already in the cloud, nothing uploaded again
  const again = await T.syncTrashGroupsWithCloud(out);
  assert.equal(calls.upserts.length, 1);
  assert.equal(again.length, 1);
});

test('the web (or another phone) shows the series, marked remote', async () => {
  const rows = [{ id: PARTNER + ':trash_group_9', user_id: PARTNER, payload: series('trash_group_9'), deleted_at: '2026-12-10T10:00:00Z' }];
  const { T } = setup(rows);
  const out = await T.syncTrashGroupsWithCloud([]);
  assert.equal(out.length, 1);
  assert.equal(out[0]._remote, true);
  assert.equal(out[0].is_recurring_group, true);
  assert.equal(out[0].note, 'PLAYSTATION 5');
  assert.equal(out[0].cloud_id, PARTNER + ':trash_group_9');
});

test('restored or deleted elsewhere: the series leaves this bin too', async () => {
  const { T, calls } = setup([]);
  const out = await T.syncTrashGroupsWithCloud([series('trash_group_1', { _cloud: true, cloud_id: ME + ':trash_group_1' })]);
  assert.equal(out.length, 0);
  assert.equal(calls.upserts.length, 0);
});

test('cloud not ready (no table / offline): the local bin is unchanged', async () => {
  const local = [series('trash_group_1')];
  const { T, calls } = setup([], { selectError: true });
  const out = await T.syncTrashGroupsWithCloud(local);
  assert.deepEqual(out, local);
  assert.equal(calls.upserts.length, 0);
});

test('failed upload keeps the series local and unmarked (retried later)', async () => {
  const { T } = setup([], { upsertError: { message: 'denied' } });
  const out = await T.syncTrashGroupsWithCloud([series('trash_group_1')]);
  assert.equal(out.length, 1);
  assert.equal(out[0]._cloud, undefined);
});

test('removeTrashGroupsFromCloud deletes only series, by their cloud id', async () => {
  const { T, calls } = setup([]);
  await T.removeTrashGroupsFromCloud([
    series('trash_group_1'),
    series('trash_group_9', { cloud_id: PARTNER + ':trash_group_9', _remote: true }),
    { id: 'tx-1', note: 'plain transaction' }
  ]);
  assert.deepEqual(calls.deletes, [ME + ':trash_group_1', PARTNER + ':trash_group_9']);
});

test.after(() => { delete global.state; delete global.promiseTimeout; });
