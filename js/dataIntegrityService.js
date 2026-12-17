/**
 * ============================================================
 * DATA INTEGRITY, DEDUPLICATION & TOMBSTONE SUBSYSTEM
 * ============================================================
 * Handles category cleanup, safe ID-based duplicate transaction cleaning,
 * permanent-delete tombstone tracking, stale tombstone self-healing,
 * and missing transaction cloud synchronization.
 *
 * Extracted from app.js (Phase 22B Architectural Modularization)
 * ============================================================
 */
(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DataIntegrityService = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const _PERMANENT_DELETED_LS_KEY = 'permanent_deleted_tx_ids';
  const _RECENTLY_DELETED_LS_KEY = 'recently_deleted_tx_ids';

  function _promiseTimeout(promise, ms) {
    if (typeof promiseTimeout === 'function') return promiseTimeout(promise, ms);
    if (typeof window !== 'undefined' && typeof window.promiseTimeout === 'function') {
      return window.promiseTimeout(promise, ms);
    }
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Promise timed out')), ms))
    ]);
  }

// Scan categories and transactions to clean up duplicates (e.g. Chinese characters)
async function cleanDuplicateCategories() {
  const targetCategoryName = '🧾ΦΟΡΟΙ/ΛΟΓΙΣΤΗΣ';

  // Find bad categories in the categories list.
  // Only the specific mojibake this repair was written for ('茶' from a broken
  // emoji decode) is matched. A blanket CJK check used to rewrite ANY category
  // containing Chinese/Japanese characters into '🧾ΦΟΡΟΙ/ΛΟΓΙΣΤΗΣ' on every load.
  const badCategories = state.categories.filter(c => c.name && (
    c.name.includes('茶') ||
    (c.name.includes('ΦΟΡΟΙ/ΛΟΓΙΣΤΗΣ') && c.name !== '🧾ΦΟΡΟΙ/ΛΟΓΙΣΤΗΣ')
  ));

  // Find bad category names in transactions
  const badCategoryNamesInTrans = new Set();
  state.transactions.forEach(t => {
    if (t.category && (
      t.category.includes('茶') ||
      (t.category.includes('ΦΟΡΟΙ/ΛΟΓΙΣΤΗΣ') && t.category !== '🧾ΦΟΡΟΙ/ΛΟΓΙΣΤΗΣ')
    )) {
      badCategoryNamesInTrans.add(t.category);
    }
  });

  if (badCategories.length === 0 && badCategoryNamesInTrans.size === 0) return;

  let didChange = false;
  const isOnline = state.supabaseClient && state.currentUser;

  // 1. Process bad category names in transactions
  for (const badCatName of badCategoryNamesInTrans) {
    try {
      if (isOnline) {
        await state.supabaseClient
          .from('transactions')
          .update({ category: targetCategoryName })
          .eq('category', badCatName);
      }

      // Update local state transactions
      state.transactions.forEach(t => {
        if (t.category === badCatName) {
          t.category = targetCategoryName;
        }
      });
      didChange = true;
    } catch (e) {
      console.error(`Error during transaction update for category name "${badCatName}":`, e);
    }
  }

  // 2. Process bad category objects from database list
  for (const badCat of badCategories) {
    try {
      if (isOnline) {
        await state.supabaseClient
          .from('transactions')
          .update({ category: targetCategoryName })
          .eq('category', badCat.name);

        await state.supabaseClient
          .from('categories')
          .delete()
          .eq('id', badCat.id);
      }

      // Update local state transactions (just in case)
      state.transactions.forEach(t => {
        if (t.category === badCat.name) {
          t.category = targetCategoryName;
        }
      });

      // Update local state categories
      state.categories = state.categories.filter(c => c.id !== badCat.id);
      didChange = true;
    } catch (e) {
      console.error(`Error cleaning up bad category object "${badCat.name}":`, e);
    }
  }

  if (didChange) {
    localStorage.setItem('offline_transactions', JSON.stringify(state.transactions));
    localStorage.setItem('offline_categories', JSON.stringify(state.categories));
    calculateInitialBalances();
    // Only call updateUI if we're not in the middle of a bulk sync operation
    // (which already schedules its own clean render at the end)
    if (typeof updateUI === 'function' && !_suppressRealtimeEvents) {
      updateUI();
    }
  }
}

// DATA-INTEGRITY SAFETY: This function previously grouped transactions by their
// VISIBLE CONTENTS (date/amount/category/note) and PERMANENTLY DELETED the
// "duplicates" from the cloud. That is unsafe: two legitimate, distinct
// transactions can be identical in every visible field, so content-based
// matching destroys real financial data. Per project policy we NEVER delete or
// overwrite user financial data based on heuristics unless the identity of the
// record is provably established.
//
// The only provable identity is the primary key `id`. Records with DIFFERENT
// ids are never considered duplicates, regardless of identical contents.
// This function now performs a safe, ID-based dedup only (removing records that
// share the exact same id) and NEVER deletes from the cloud.
async function cleanDuplicateTransactions() {
  if (!state.transactions || state.transactions.length === 0) return;

  const seenIds = new Set();
  const localCleaned = [];
  let didChangeLocal = false;

  state.transactions.forEach(t => {
    if (!t) return;
    if (t.id) {
      const idStr = String(t.id);
      if (seenIds.has(idStr)) {
        // Same provable id -> genuine duplicate; keep the first occurrence.
        didChangeLocal = true;
        return;
      }
      seenIds.add(idStr);
    }
    localCleaned.push(t);
  });

  if (didChangeLocal) {
    // Preserve sorting
    localCleaned.sort(compareTransactions);

    state.transactions = localCleaned;
    localStorage.setItem('offline_transactions', JSON.stringify(localCleaned));
    calculateInitialBalances();
    updateUI();
  }

  // NOTE: No cloud deletion is performed here. Cloud-side duplicate cleanup is
  // handled safely by the ID-based merge in js/transactionMerge.js.
}

window.cleanDuplicateTransactions = cleanDuplicateTransactions;

function getPendingLocalTransactions(cachedTransactions) {
  // Delegates to the tested pure implementation in js/transactionMerge.js.
  const deps = {
    syncQueue: readSyncQueueForMerge(),
    recentlySavedTxIds: (typeof _recentlySavedTxIds !== 'undefined' && _recentlySavedTxIds) ? _recentlySavedTxIds : null,
  };
  return window.TransactionMerge.getPendingLocalTransactions(cachedTransactions, deps);
}

// ---------------------------------------------------------------------------
// DATA-INTEGRITY HELPER: collect every transaction ID that must NEVER be
// re-uploaded / re-activated / re-introduced into local state.
//
// Sources:
//   1. The trash bin (deleted_transactions_trash) — the ONLY correct key.
//   2. Any transaction in the offline cache with status='deleted'.
//   3. The in-memory recently-deleted set (30s grace window).
//   4. Any queued 'delete' mutation in the sync queue.
//   5. The durable permanent-delete tombstone list (permanent_deleted_tx_ids).
//
// This is deliberately defensive: if the trash key is missing we log a warning
// rather than silently treating the exclusion set as empty, so a future key
// mismatch can never again silently resurrect deleted transactions.
// ---------------------------------------------------------------------------
// _PERMANENT_DELETED_LS_KEY declared at module scope
function collectPermanentlyDeletedTxIds() {
  const excludedIds = new Set();
  const add = (id) => { if (id !== null && id !== undefined && id !== '') excludedIds.add(String(id)); };

  // 1. Trash bin (correct key). Log if the legacy wrong key is present so we
  //    can detect any residual stale data from the old bug.
  try {
    const trash = JSON.parse(localStorage.getItem('deleted_transactions_trash') || '[]') || [];
    trash.forEach(it => { if (it && it.id) add(it.id); });
  } catch (e) { console.warn('[DataIntegrity] Failed to read deleted_transactions_trash:', e); }
  try {
    const legacyTrash = JSON.parse(localStorage.getItem('trash_transactions') || '[]') || [];
    if (legacyTrash.length > 0) {
      console.warn('[DataIntegrity] Legacy trash_transactions key found with', legacyTrash.length, 'items — migrating to deleted_transactions_trash semantics.');
      legacyTrash.forEach(it => { if (it && it.id) add(it.id); });
    }
  } catch (e) { }

  // 2. Offline cache items already marked deleted.
  try {
    const cache = JSON.parse(localStorage.getItem('offline_transactions') || '[]') || [];
    cache.forEach(t => { if (t && t.status === 'deleted' && t.id) add(t.id); });
  } catch (e) { }

  // 3. Recently-deleted in-memory set.
  if (typeof _recentlyDeletedTxIds !== 'undefined' && _recentlyDeletedTxIds) {
    _recentlyDeletedTxIds.forEach(add);
  }

  // 4. Queued 'delete' mutations.
  try {
    const queue = JSON.parse(localStorage.getItem('money_manager_sync_queue') || '[]') || [];
    queue.forEach(item => {
      if (item && (item.action === 'delete' || item.action === 'permanent_delete_tx') && item.payload) {
        add(item.payload);
      }
    });
  } catch (e) { }

  // 5. Durable permanent-delete tombstone list.
  try {
    const perm = JSON.parse(localStorage.getItem(_PERMANENT_DELETED_LS_KEY) || '[]') || [];
    perm.forEach(add);
  } catch (e) { }

  return excludedIds;
}

// ---------------------------------------------------------------------------
// DATA-INTEGRITY SELF-HEALING: reconcileStaleTombstones
//
// The cloud is the source of truth for what is ACTIVE. If a transaction is
// reported active by the cloud (status='active') but a stale local tombstone /
// trash entry claims it was permanently deleted, that tombstone is WRONG and
// must be cleaned up. Otherwise the stale tombstone would hide the transaction
// from the UI (the bug that caused "dozens of transactions disappeared from
// web after refresh").
//
// We NEVER clean a tombstone for a transaction that is being deleted RIGHT NOW:
//   * in-flight (_deletingTxIds)
//   * within the recent grace window (_recentlyDeletedTxIds / recently_deleted_tx_ids)
//   * with a pending 'delete' / 'permanent_delete_tx' mutation in the sync queue
//
// Those are legitimate in-progress deletions and must keep their tombstones so
// the cloud soft-delete can propagate. Only STALE tombstones (where the cloud
// still reports the row active and no deletion is in flight) are removed.
//
// @param {Array<{id:string}>} cloudActiveTransactions  transactions the cloud
//        reports as active (status='active')
// @returns {number} number of stale tombstone entries cleaned
// ---------------------------------------------------------------------------
function reconcileStaleTombstones(cloudActiveTransactions) {
  if (!cloudActiveTransactions || !Array.isArray(cloudActiveTransactions) || cloudActiveTransactions.length === 0) {
    return 0;
  }

  // IDs the cloud reports as active.
  const cloudActiveIds = new Set(cloudActiveTransactions.map(t => (t && t.id) ? String(t.id) : null).filter(Boolean));

  // IDs that are legitimately being deleted right now (must keep tombstones).
  const inFlightDeletionIds = new Set();
  const addInFlight = (id) => { if (id !== null && id !== undefined && id !== '') inFlightDeletionIds.add(String(id)); };
  if (typeof _deletingTxIds !== 'undefined' && _deletingTxIds) _deletingTxIds.forEach(addInFlight);
  if (typeof _recentlyDeletedTxIds !== 'undefined' && _recentlyDeletedTxIds) _recentlyDeletedTxIds.forEach(addInFlight);
  try {
    const stored = JSON.parse(localStorage.getItem(_RECENTLY_DELETED_LS_KEY) || '{}');
    Object.keys(stored).forEach(addInFlight);
  } catch (_) { }
  try {
    const queue = JSON.parse(localStorage.getItem('money_manager_sync_queue') || '[]') || [];
    queue.forEach(item => {
      if (item && (item.action === 'delete' || item.action === 'permanent_delete_tx') && item.payload) {
        addInFlight(item.payload);
      }
    });
  } catch (_) { }

  // A tombstone ID is stale if the cloud reports it active AND it is not being
  // deleted right now.
  const staleIds = new Set();
  cloudActiveIds.forEach(id => {
    if (!inFlightDeletionIds.has(id)) staleIds.add(id);
  });

  if (staleIds.size === 0) return 0;

  let cleaned = 0;

  // 1. Clean the durable permanent-delete tombstone list.
  try {
    const perm = JSON.parse(localStorage.getItem(_PERMANENT_DELETED_LS_KEY) || '[]') || [];
    const before = perm.length;
    const cleanedPerm = perm.filter(id => !(id && staleIds.has(String(id))));
    if (cleanedPerm.length !== before) {
      localStorage.setItem(_PERMANENT_DELETED_LS_KEY, JSON.stringify(cleanedPerm));
      cleaned += (before - cleanedPerm.length);
    }
  } catch (e) { console.warn('[DataIntegrity] reconcileStaleTombstones: failed to clean permanent_deleted_tx_ids:', e); }

  // 2. Clean the trash bin (deleted_transactions_trash).
  try {
    const trash = JSON.parse(localStorage.getItem('deleted_transactions_trash') || '[]') || [];
    const before = trash.length;
    const cleanedTrash = trash.filter(it => !(it && it.id && staleIds.has(String(it.id))));
    if (cleanedTrash.length !== before) {
      localStorage.setItem('deleted_transactions_trash', JSON.stringify(cleanedTrash));
      cleaned += (before - cleanedTrash.length);
    }
  } catch (e) { console.warn('[DataIntegrity] reconcileStaleTombstones: failed to clean deleted_transactions_trash:', e); }

  // 3. Clean the legacy trash key (trash_transactions) if present.
  try {
    const legacyTrash = JSON.parse(localStorage.getItem('trash_transactions') || '[]') || [];
    const before = legacyTrash.length;
    const cleanedLegacy = legacyTrash.filter(it => !(it && it.id && staleIds.has(String(it.id))));
    if (cleanedLegacy.length !== before) {
      localStorage.setItem('trash_transactions', JSON.stringify(cleanedLegacy));
      cleaned += (before - cleanedLegacy.length);
    }
  } catch (e) { }

  // 4. Clean status='deleted' entries from the offline cache.
  try {
    const cache = JSON.parse(localStorage.getItem('offline_transactions') || '[]') || [];
    const before = cache.length;
    const cleanedCache = cache.filter(t => !(t && t.status === 'deleted' && t.id && staleIds.has(String(t.id))));
    if (cleanedCache.length !== before) {
      localStorage.setItem('offline_transactions', JSON.stringify(cleanedCache));
      cleaned += (before - cleanedCache.length);
    }
  } catch (e) { console.warn('[DataIntegrity] reconcileStaleTombstones: failed to clean offline_transactions:', e); }

  if (cleaned > 0) {
    console.info(`[DataIntegrity] reconcileStaleTombstones: cleaned ${cleaned} stale tombstone/trash entries for cloud-active transactions.`);
  }
  return cleaned;
}

// ---------------------------------------------------------------------------
// DATA-INTEGRITY HELPER: purge permanently-deleted transaction IDs from every
// local cache and queue so they can never be re-uploaded or re-introduced.
//
//   * state.transactions (in-memory)
//   * offline_transactions (localStorage cache)
//   * money_manager_sync_queue (stale save/upsert mutations for these IDs)
//   * durable permanent-delete tombstone list (permanent_deleted_tx_ids)
//
// Also writes a durable tombstone to the cloud (sync_tombstones) so other
// devices apply the permanent deletion. Best-effort; never blocks the delete.
// ---------------------------------------------------------------------------
function purgePermanentlyDeletedTxIds(ids, { writeCloudTombstone = false } = {}) {
  if (!ids || ids.length === 0) return;
  const idSet = new Set(ids.map(id => String(id)));

  // 1. Remove from in-memory state.
  if (Array.isArray(state.transactions)) {
    const before = state.transactions.length;
    state.transactions = state.transactions.filter(t => !(t && idSet.has(String(t.id))));
    if (state.transactions.length !== before) {
      console.info(`[DataIntegrity] Purged ${before - state.transactions.length} permanently-deleted tx from state.transactions.`);
    }
  }

  // 2. Remove from offline_transactions cache.
  try {
    const cache = JSON.parse(localStorage.getItem('offline_transactions') || '[]') || [];
    const before = cache.length;
    const cleaned = cache.filter(t => !(t && idSet.has(String(t.id))));
    if (cleaned.length !== before) {
      localStorage.setItem('offline_transactions', JSON.stringify(cleaned));
      console.info(`[DataIntegrity] Purged ${before - cleaned.length} permanently-deleted tx from offline_transactions.`);
    }
  } catch (e) { console.warn('[DataIntegrity] Failed to purge offline_transactions:', e); }

  // 3. Remove stale save/upsert mutations for these IDs from the sync queue.
  try {
    const queue = JSON.parse(localStorage.getItem('money_manager_sync_queue') || '[]') || [];
    const before = queue.length;
    const cleaned = queue.filter(item => {
      if (!item) return false;
      const isDelete = item.action === 'delete' || item.action === 'permanent_delete_tx';
      const itemId = isDelete ? item.payload : (item.payload && item.payload.id ? item.payload.id : item.payload);
      return !(itemId && idSet.has(String(itemId)));
    });
    if (cleaned.length !== before) {
      localStorage.setItem('money_manager_sync_queue', JSON.stringify(cleaned));
      console.info(`[DataIntegrity] Purged ${before - cleaned.length} stale sync-queue mutations for permanently-deleted tx.`);
    }
  } catch (e) { console.warn('[DataIntegrity] Failed to purge sync queue:', e); }

  // 4. Record durable permanent-delete tombstones locally.
  try {
    const perm = JSON.parse(localStorage.getItem(_PERMANENT_DELETED_LS_KEY) || '[]') || [];
    const permSet = new Set(perm.map(id => String(id)));
    let changed = false;
    idSet.forEach(id => { if (!permSet.has(id)) { permSet.add(id); changed = true; } });
    if (changed) {
      localStorage.setItem(_PERMANENT_DELETED_LS_KEY, JSON.stringify(Array.from(permSet)));
    }
  } catch (e) { console.warn('[DataIntegrity] Failed to record permanent-delete tombstone:', e); }

  // 5. Write durable tombstones to the cloud (best-effort).
  if (writeCloudTombstone && state.supabaseClient && state.currentUser) {
    writeSyncTombstones('transactions', Array.from(idSet)).catch(err => {
      console.warn('[DataIntegrity] Failed to write permanent-delete tombstone to cloud:', err);
    });
  }
}

function isOwnOrUnowned(t, userId) {
  const uid = t && typeof t.user_id === 'string' ? t.user_id.trim() : '';
  return !uid || uid === 'guest' || uid === 'offline-user' || uid === userId;
}

/** Ids (from the given list) that exist in the cloud in any status. */
async function fetchExistingTxIds(ids) {
  const found = new Set();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const list = (ids || []).filter(id => uuid.test(id));
  if (!list.length || !state.supabaseClient) return found;
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    try {
      const { data, error } = await _promiseTimeout(
        state.supabaseClient.from('transactions').select('id').in('id', chunk),
        15000
      );
      if (error) throw error;
      (data || []).forEach(r => found.add(String(r.id)));
    } catch (e) {
      // Unknown state: do not upload what we cannot check.
      chunk.forEach(id => found.add(id));
    }
  }
  return found;
}

// Cached rows that are missing from the cloud's ACTIVE list are either local
// work not uploaded yet (keep) or rows deleted on another device (drop). A
// deletion made elsewhere does not always leave a sync tombstone (the phone
// may be offline, or the server undoes an auto-recorded payment), and the
// cache merge used to bring such rows back on this device forever (seen: an
// 18,36 EUR expense deleted on the phone still counted on the web 3 days later).
// Ask the cloud for their status: drop those it has as not active, keep those
// it does not have at all. On any error keep everything (previous behaviour).
async function dropCachedRowsDeletedInCloud(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length || !state.supabaseClient) return list;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const ids = Array.from(new Set(list.map(t => String(t && t.id)).filter(id => uuid.test(id))));
  if (!ids.length) return list;
  const notActive = new Set();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    try {
      const { data, error } = await _promiseTimeout(
        state.supabaseClient.from('transactions').select('id,status').in('id', chunk),
        15000
      );
      if (error) throw error;
      (data || []).forEach(r => { if (r && r.status && r.status !== 'active') notActive.add(String(r.id)); });
    } catch (e) {
      // Unknown state for this chunk: keep its rows.
    }
  }
  if (!notActive.size) return list;
  console.info('[Sync] Dropping ' + notActive.size + ' cached transaction(s) deleted on another device.');
  return list.filter(t => !(t && t.id && notActive.has(String(t.id))));
}

async function autoSyncMissingTransactionsToCloud(cloudTransactions, userId) {
  if (!state.supabaseClient || !userId) return [];
  const cloudIds = new Set((cloudTransactions || []).map(t => String(t.id)));

  // Collect deleted IDs from trash and sync queue so we NEVER resurrect deleted items.
  // Uses the defensive helper (correct key + deleted-status cache + tombstones).
  const excludedIds = collectPermanentlyDeletedTxIds();

  // Only consider active transactions currently in state.transactions
  const localTxs = Array.isArray(state.transactions) ? state.transactions : [];
  const missingInCloud = [];
  const seenMissingIds = new Set();
  localTxs.forEach(t => {
    if (t && t.id && !cloudIds.has(String(t.id)) && !seenMissingIds.has(String(t.id)) && !t.is_demo && !String(t.id).startsWith('demo_')) {
      if (t.status !== 'deleted' && !excludedIds.has(String(t.id))) {
        seenMissingIds.add(String(t.id));
        missingInCloud.push(t);
      }
    }
  });

  // Only rows this user created (or wrote offline before signing in) are
  // rescued. A family member's row missing from the active list was deleted or
  // changed on their device: re-uploading it would bring it back as active and
  // make it this user's (seen: a deleted auto-recorded payment came back).
  const ownMissing = missingInCloud.filter(t => isOwnOrUnowned(t, userId));
  // The active-only cloud list cannot tell "never uploaded" from "deleted
  // elsewhere": ask for these ids in any status and skip the ones that exist.
  const existing = await fetchExistingTxIds(ownMissing.map(t => String(t.id)));
  missingInCloud.length = 0;
  ownMissing.forEach(t => { if (!existing.has(String(t.id))) missingInCloud.push(t); });

  if (missingInCloud.length > 0) {
    console.info(`[AutoSync] Uploading ${missingInCloud.length} active local transactions to cloud...`);
    const dbPayloads = missingInCloud.map(t => {
      const p = mapTransactionToDb(t);
      if (p && userId) p.user_id = userId;
      return p;
    }).filter(Boolean);
    const successfullyUploaded = [];
    for (let i = 0; i < dbPayloads.length; i += 50) {
      const batch = dbPayloads.slice(i, i + 50);
      try {
        let { error } = await _promiseTimeout(
          state.supabaseClient.from('transactions').upsert(batch, { onConflict: 'id' }),
          30000
        );
        const isAuthOrRls = error && (
          (typeof isSupabaseAuthOrRlsError === 'function' && isSupabaseAuthOrRlsError(error)) ||
          (typeof window !== 'undefined' && typeof window.isSupabaseAuthOrRlsError === 'function' && window.isSupabaseAuthOrRlsError(error)) ||
          error.code === '401' || error.code === '403' || error.code === '42501' ||
          (error.message && (error.message.includes('row-level security') || error.message.includes('JWT') || error.message.includes('token') || error.message.includes('auth') || error.message.includes('security policy')))
        );
        if (isAuthOrRls) {
          try {
            let refreshedSession = null;
            if (typeof ensureAuthenticatedSession === 'function') {
              refreshedSession = await ensureAuthenticatedSession();
            } else if (typeof window !== 'undefined' && typeof window.ensureAuthenticatedSession === 'function') {
              refreshedSession = await window.ensureAuthenticatedSession();
            } else if (state.supabaseClient?.auth) {
              const r = await state.supabaseClient.auth.refreshSession();
              refreshedSession = r?.data?.session;
            }
            if (refreshedSession) {
              const retryRes = await _promiseTimeout(
                state.supabaseClient.from('transactions').upsert(batch, { onConflict: 'id' }),
                30000
              );
              error = retryRes.error;
            }
          } catch (_) {}
        }
        if (error) {
          console.error('[AutoSync] Cloud batch upload failed:', error);
        } else {
          console.info(`[AutoSync] Successfully uploaded batch of ${batch.length} transactions.`);
          const batchIds = new Set(batch.map(b => String(b.id)));
          missingInCloud.forEach(t => {
            if (t && t.id && batchIds.has(String(t.id))) {
              successfullyUploaded.push(t);
            }
          });
        }
      } catch (err) {
        console.error('[AutoSync] Cloud batch upload exception:', err);
      }
    }
    return successfullyUploaded;
  }
  return [];
}
window.autoSyncMissingTransactionsToCloud = autoSyncMissingTransactionsToCloud;
window.dropCachedRowsDeletedInCloud = dropCachedRowsDeletedInCloud;

  // ---------------------------------------------------------------------------
  // CATEGORY & SUBCATEGORY TOMBSTONE REGISTRY
  // Durable local & cloud tombstone tracking to permanently prevent
  // deleted categories and subcategories from resurrecting.
  // ---------------------------------------------------------------------------
  const _DELETED_CATEGORIES_LS_KEY = 'ba_deleted_categories';
  const _DELETED_SUBCATEGORIES_LS_KEY = 'ba_deleted_subcategories';
  const _UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  // Re-created categories/subcategories: key -> ISO time of the re-creation. A
  // cloud tombstone that is OLDER than the re-creation must not hide it again
  // (the cloud tombstone may still exist if the re-create happened offline or
  // the old app wrote it under a differently-normalised key).
  const _RECREATED_CATEGORIES_LS_KEY = 'ba_recreated_categories';
  const _RECREATED_SUBCATEGORIES_LS_KEY = 'ba_recreated_subcategories';
  // Cloud table name for subcategory tombstones written by this version onward.
  // The legacy 'subcategories' rows were never read by any app version, so they
  // are intentionally left unread: reading them now would suddenly hide old
  // subcategories on other devices, changing what users already see.
  const SUBCATEGORY_TOMBSTONE_TABLE = 'subcategories_v2';

  // Tombstones are scoped per account (and separately for guest sessions) so that
  // logout never wipes a user's delete history, while one account's deleted
  // categories can never hide another account's (or a guest's) same-named ones.
  function _getTombstoneScope() {
    try {
      let currentState = null;
      if (typeof state !== 'undefined' && state) {
        currentState = state;
      } else if (typeof window !== 'undefined' && window.state) {
        currentState = window.state;
      }
      if (!currentState) return '';
      if (currentState.guestMode) return 'guest';
      const userId = currentState.currentUser && currentState.currentUser.id;
      return userId ? String(userId) : '';
    } catch (_) {
      return '';
    }
  }

  function _tombstoneStorageKey(baseKey) {
    const scope = _getTombstoneScope();
    return scope ? `${baseKey}::${scope}` : baseKey;
  }

  // Read the active scope, falling back to (and one-time migrating) the legacy
  // unscoped key written by older app versions.
  function _readTombstoneRaw(baseKey) {
    try {
      const scope = _getTombstoneScope();
      const scopedKey = scope ? `${baseKey}::${scope}` : baseKey;
      const scoped = localStorage.getItem(scopedKey);
      if (scoped !== null) return scoped;
      if (scopedKey === baseKey) return null;
      // A guest session must never consume (or expose) a legacy user tombstone.
      // Leave the unscoped key untouched so the next signed-in account migrates it.
      if (scope === 'guest') return null;
      const legacy = localStorage.getItem(baseKey);
      if (legacy !== null) {
        localStorage.setItem(scopedKey, legacy);
        localStorage.removeItem(baseKey);
      }
      return legacy;
    } catch (_) {
      return null;
    }
  }

  function _writeTombstoneRaw(baseKey, value) {
    localStorage.setItem(_tombstoneStorageKey(baseKey), value);
  }

  function _cleanStr(str) {
    if (!str) return '';
    let s = String(str);
    try {
      s = s.replace(/^[\p{Emoji}\p{Emoji_Presentation}\p{Emoji_Modifier}\p{Emoji_Component}\s]+/gu, '').trim();
    } catch (_) {
      if (typeof stripLeadingEmoji === 'function') {
        s = stripLeadingEmoji(s);
      } else if (typeof window !== 'undefined' && typeof window.stripLeadingEmoji === 'function') {
        s = window.stripLeadingEmoji(s);
      }
    }
    if (typeof normalizeGreekString === 'function') {
      return normalizeGreekString(s);
    } else if (typeof window !== 'undefined' && typeof window.normalizeGreekString === 'function') {
      return window.normalizeGreekString(s);
    }
    return s.trim().toLowerCase();
  }

  function _getCategoryKey(name, type) {
    const cleanName = _cleanStr(name);
    const cleanType = String(type || 'expense').trim().toLowerCase();
    return cleanType + ':::' + cleanName;
  }

  function getDeletedCategoryIds() {
    try {
      const raw = _readTombstoneRaw(_DELETED_CATEGORIES_LS_KEY);
      if (!raw) return new Set();
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return new Set();
      const ids = new Set();
      list.forEach(item => {
        if (typeof item === 'string' && item.length > 20 && !item.includes(':::')) {
          ids.add(item);
        } else if (item && item.id) {
          ids.add(String(item.id));
        }
      });
      return ids;
    } catch (e) {
      return new Set();
    }
  }

  function getDeletedCategoryKeys() {
    try {
      const raw = _readTombstoneRaw(_DELETED_CATEGORIES_LS_KEY);
      if (!raw) return new Set();
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return new Set();
      const keys = new Set();
      list.forEach(item => {
        if (typeof item === 'string') {
          if (item.includes(':::')) keys.add(item);
        } else if (item && (item.key || item.name)) {
          keys.add(item.key || _getCategoryKey(item.name, item.type));
        }
      });
      return keys;
    } catch (e) {
      return new Set();
    }
  }

  // Keys of tombstones recorded before type-strict deletes existed. Only these
  // keep the old behaviour of also hiding a same-named category of the OTHER type,
  // so nothing that is hidden today becomes visible after the update.
  function _getLegacyDeletedCategoryKeys() {
    try {
      const raw = _readTombstoneRaw(_DELETED_CATEGORIES_LS_KEY);
      if (!raw) return new Set();
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return new Set();
      const keys = new Set();
      list.forEach(item => {
        if (typeof item === 'string') {
          if (item.includes(':::')) keys.add(item);
        } else if (item && !item.strictType && (item.key || item.name)) {
          keys.add(item.key || _getCategoryKey(item.name, item.type));
        }
      });
      return keys;
    } catch (e) {
      return new Set();
    }
  }

  function _readRecreatedMap(baseKey) {
    try {
      const raw = _readTombstoneRaw(baseKey);
      const parsed = raw ? JSON.parse(raw) : null;
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function _markRecreated(baseKey, key) {
    if (!key) return;
    const map = _readRecreatedMap(baseKey);
    map[key] = new Date().toISOString();
    _writeTombstoneRaw(baseKey, JSON.stringify(map));
  }

  function _clearRecreated(baseKey, key) {
    if (!key) return;
    const map = _readRecreatedMap(baseKey);
    if (map[key]) {
      delete map[key];
      _writeTombstoneRaw(baseKey, JSON.stringify(map));
    }
  }

  /** Canonical cloud/local tombstone key for a category: "<type>:::<normalised name>". */
  function getCategoryTombstoneKey(name, type) {
    return _getCategoryKey(name, type);
  }

  // ---------------------------------------------------------------------------
  // NAME-DERIVED TOMBSTONE IDS
  // sync_tombstones.row_id is a UUID column, so a name key such as
  // "expense:::δωρα" (or "cat:::sub") can never be stored there: the whole
  // upsert used to fail, taking the category's own id tombstone down with it.
  // Instead a deterministic UUID is derived from the normalised key. Every
  // device derives the same UUID for the same name and matches it against the
  // categories/subcategories it knows. Valid in a uuid AND in a text column.
  // ---------------------------------------------------------------------------
  function _hash53(str, seed) {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  }

  function _uuidFromString(str) {
    const hex = [0x9e3779b1, 0x85ebca6b, 0xc2b2ae35]
      .map(seed => _hash53(String(str), seed).toString(16).padStart(14, '0'))
      .join('')
      .slice(0, 32);
    const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  }

  /** Cloud tombstone row id for a deleted category name (type-scoped). */
  function getCategoryTombstoneUuid(name, type) {
    return _uuidFromString('ba-tomb:categories:' + _getCategoryKey(name, type));
  }

  function _subcategoryKey(categoryName, subcategoryName) {
    return `${_cleanStr(categoryName)}:::${_cleanStr(subcategoryName)}`;
  }

  /** Cloud tombstone row id for a deleted subcategory of a category. */
  function getSubcategoryTombstoneUuid(categoryName, subcategoryName) {
    return _uuidFromString('ba-tomb:subcategories:' + _subcategoryKey(categoryName, subcategoryName));
  }

  /**
   * Map name-derived tombstone UUID -> { name, type, key } for every category the
   * device knows about, so a cloud name tombstone can be resolved back.
   */
  function buildCategoryTombstoneUuidIndex(categoryLists) {
    const index = new Map();
    (Array.isArray(categoryLists) ? categoryLists : []).forEach(list => {
      (Array.isArray(list) ? list : []).forEach(c => {
        if (!c || !c.name) return;
        const type = c.type || 'expense';
        const uuid = getCategoryTombstoneUuid(c.name, type);
        const known = index.get(uuid);
        if (!known) {
          index.set(uuid, { name: c.name, type, key: _getCategoryKey(c.name, type) });
        } else if (!_sameExactName(known.name, c.name)) {
          // Two different categories share this name key ('❤️ ΥΓΕΙΑ' / 'ΥΓΕΙΑ',
          // '🏠 Σπίτι' / '🏡 ΣΠΙΤΙ'): the name tombstone cannot tell which one
          // was deleted. The deleted row's own id tombstone still hides it.
          known.ambiguous = true;
        }
      });
    });
    return index;
  }

  /**
   * True when a cloud tombstone (row_id + deleted_at) predates a local
   * re-creation of the same category, i.e. it must be ignored.
   */
  function isCategoryTombstoneSuperseded(rowId, deletedAt) {
    if (!rowId || !String(rowId).includes(':::')) return false;
    return _isSupersededByRecreation(_RECREATED_CATEGORIES_LS_KEY, String(rowId), deletedAt);
  }

  function _isSupersededByRecreation(baseKey, key, deletedAt) {
    const recreatedAt = _readRecreatedMap(baseKey)[key];
    if (!recreatedAt) return false;
    if (!deletedAt) return true;
    // Compare as instants: Postgres ("…+00:00", microseconds) and JS ("…Z")
    // timestamps are not lexicographically comparable.
    const del = Date.parse(deletedAt);
    const rec = Date.parse(recreatedAt);
    if (isNaN(del) || isNaN(rec)) return true;
    return del <= rec;
  }

  function recordDeletedCategory(id, name, type, { writeCloudTombstone = true, strictType = true } = {}) {
    try {
      const raw = _readTombstoneRaw(_DELETED_CATEGORIES_LS_KEY);
      const list = raw ? JSON.parse(raw) : [];
      const cleanList = Array.isArray(list) ? list : [];
      // Cloud-propagated tombstones only carry an id, with no name/type. Keep the
      // key null in that case so we do not register a meaningless "expense:::" key.
      const key = name ? _getCategoryKey(name, type) : null;
      const item = {
        id: id ? String(id) : null,
        key: key,
        name: name || '',
        type: type || 'expense',
        deleted_at: new Date().toISOString(),
        // Type-strict: deleting the expense "X" must not hide the income "X".
        strictType: !!strictType
      };
      const exists = cleanList.some(c => (id && c.id && String(c.id) === String(id)) || (key && c.key === key));
      if (!exists) {
        cleanList.push(item);
        _writeTombstoneRaw(_DELETED_CATEGORIES_LS_KEY, JSON.stringify(cleanList.slice(-500)));
      }
      // A fresh local delete cancels an earlier re-creation marker for the name.
      if (writeCloudTombstone && key) _clearRecreated(_RECREATED_CATEGORIES_LS_KEY, key);
      if (writeCloudTombstone) {
        // UUIDs only: a non-UUID value in the batch makes the uuid column reject
        // the whole upsert (including the category's own id tombstone).
        const tombstoneIds = [];
        if (id && _UUID_RE.test(String(id))) tombstoneIds.push(String(id));
        if (name) tombstoneIds.push(getCategoryTombstoneUuid(name, type));
        const tombFn = (typeof writeSyncTombstones === 'function')
          ? writeSyncTombstones
          : ((typeof window !== 'undefined' && typeof window.writeSyncTombstones === 'function')
            ? window.writeSyncTombstones
            : ((typeof window !== 'undefined' && window.SupabaseRealtimeService && typeof window.SupabaseRealtimeService.writeSyncTombstones === 'function')
              ? window.SupabaseRealtimeService.writeSyncTombstones
              : null));
        if (tombFn && tombstoneIds.length > 0) {
          // refreshDeletedAt: a repeat delete (after a re-create) must carry a
          // NEW deleted_at, otherwise it looks older than the re-creation.
          const p = tombFn('categories', tombstoneIds, { refreshDeletedAt: true });
          if (p && typeof p.catch === 'function') p.catch(e => console.warn('[DataIntegrity] Category tombstone write failed:', e));
        }
      }
    } catch (e) {
      console.warn('[DataIntegrity] recordDeletedCategory failed:', e);
    }
  }

  function _defaultCategoriesList() {
    if (typeof DEFAULT_CATEGORIES !== 'undefined' && Array.isArray(DEFAULT_CATEGORIES)) return DEFAULT_CATEGORIES;
    if (typeof window !== 'undefined' && Array.isArray(window.DEFAULT_CATEGORIES)) return window.DEFAULT_CATEGORIES;
    return [];
  }

  function _sameExactName(a, b) {
    return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  }

  /** True when `name` is one of the app's built-in default categories (exact name). */
  function _isBuiltInDefaultCategoryName(name, type) {
    const t = String(type || 'expense').trim().toLowerCase();
    return _defaultCategoriesList().some(d => d && d.name && _sameExactName(d.name, name)
      && String(d.type || 'expense').toLowerCase() === t);
  }

  /** Typed keys ("<type>:::<clean name>") of the built-in default categories. */
  function _defaultCategoryKeys() {
    const keys = new Set();
    _defaultCategoriesList().forEach(d => {
      if (d && d.name) keys.add(_getCategoryKey(d.name, d.type));
    });
    return keys;
  }

  /**
   * Name tombstone check for a user-created category. A tombstone that recorded
   * a name hides only that exact name. A tombstone with only a cleaned key (old
   * entries, cloud name tombstones) hides it only when no built-in default has
   * the same key, because then it cannot have come from deleting the default.
   */
  function _customCategoryNameTombstoned(name, type) {
    try {
      const raw = _readTombstoneRaw(_DELETED_CATEGORIES_LS_KEY);
      if (!raw) return false;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return false;
      const t = String(type || 'expense').trim().toLowerCase();
      const ownKey = _getCategoryKey(name, t);
      const cleanName = _cleanStr(name);
      // Keys a delete of a built-in default would have written: a tombstone
      // with only such a key may be that default's, not this category's.
      const defaultKeys = _defaultCategoryKeys();
      return list.some(item => {
        if (!item) return false;
        if (typeof item === 'string') {
          if (!item.includes(':::')) return false;
          const legacyMatch = item === ownKey || item === 'expense:::' + cleanName || item === 'income:::' + cleanName;
          return legacyMatch && !defaultKeys.has(item);
        }
        const itemType = String(item.type || 'expense').trim().toLowerCase();
        const itemKey = item.key || (item.name ? _getCategoryKey(item.name, itemType) : null);
        if (!itemKey) return false;
        if (item.strictType && itemType !== t) return false;
        const keyMatches = itemKey === ownKey || (!item.strictType && itemKey.split(':::').slice(1).join(':::') === cleanName);
        if (!keyMatches) return false;
        // A name that is already in cleaned form ('διασκεδαση', from a cloud
        // text key) carries no more than the key itself.
        if (item.name && String(item.name).trim() !== _cleanStr(item.name)) return _sameExactName(item.name, name);
        return !defaultKeys.has(itemKey);
      });
    } catch (e) {
      return false;
    }
  }

  function isCategoryDeleted(id, name, type) {
    if (id && getDeletedCategoryIds().has(String(id))) return true;
    if (name) {
      // A category the user created must never be hidden by the delete of a
      // built-in default that only looks like it (deleting the default
      // '🏠 Σπίτι' must not hide the user's own '🏡 ΣΠΙΤΙ'): for those, a name
      // tombstone counts only when it names this exact category.
      if (!_isBuiltInDefaultCategoryName(name, type)) {
        return _customCategoryNameTombstoned(name, type);
      }

      const key = _getCategoryKey(name, type);
      const keys = getDeletedCategoryKeys();
      if (keys.has(key)) return true;
      // Cross-type match only for legacy (pre type-strict) tombstones, so every
      // category hidden today stays hidden, while new deletes stay in their type.
      const cleanName = _cleanStr(name);
      const legacyKeys = _getLegacyDeletedCategoryKeys();
      if (legacyKeys.has('expense:::' + cleanName) || legacyKeys.has('income:::' + cleanName)) return true;
    }
    return false;
  }

  function removeDeletedCategoryTombstone(name, type, id) {
    try {
      const raw = _readTombstoneRaw(_DELETED_CATEGORIES_LS_KEY);
      if (!raw) return;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return;
      const targetKey = name ? _getCategoryKey(name, type) : null;
      const cleanName = name ? _cleanStr(name) : '';
      const targetType = String(type || 'expense').trim().toLowerCase();
      const targetId = id ? String(id).trim() : null;
      const filtered = list.filter(item => {
        if (!item) return false;
        if (typeof item === 'string') {
          const s = item.trim();
          if (targetId && s === targetId) return false;
          if (targetKey && s === targetKey) return false;
          // Type-less legacy strings: the bare name only.
          if (cleanName && s === cleanName) return false;
          return true;
        }
        if (targetId && item.id && String(item.id).trim() === targetId) return false;
        const itemKey = item.key || (item.name ? _getCategoryKey(item.name, item.type) : '');
        if (targetKey && itemKey === targetKey) return false;
        // Same name, same type only: re-creating the expense "X" must not
        // un-delete the income "X".
        const itemType = String(item.type || 'expense').trim().toLowerCase();
        if (cleanName && item.name && _cleanStr(item.name) === cleanName && itemType === targetType) return false;
        return true;
      });
      _writeTombstoneRaw(_DELETED_CATEGORIES_LS_KEY, JSON.stringify(filtered));
      // Remember the re-creation so an older cloud tombstone cannot hide it again
      // on the next sync (even if the cloud cleanup below never reaches the server).
      if (targetKey) _markRecreated(_RECREATED_CATEGORIES_LS_KEY, targetKey);
    } catch (e) {
      console.warn('[DataIntegrity] removeDeletedCategoryTombstone failed:', e);
    }
  }

  function recordDeletedSubcategory(categoryName, subcategoryName, { writeCloudTombstone = true } = {}) {
    if (!categoryName || !subcategoryName) return;
    try {
      const raw = _readTombstoneRaw(_DELETED_SUBCATEGORIES_LS_KEY);
      let registry = {};
      try {
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          registry = parsed;
        }
      } catch (_) { registry = {}; }

      const catKey = _cleanStr(categoryName);
      const subKey = _cleanStr(subcategoryName);
      if (!Array.isArray(registry[catKey])) {
        registry[catKey] = [];
      }
      if (!registry[catKey].some(s => _cleanStr(s) === subKey)) {
        registry[catKey].push(subcategoryName.trim());
      }
      _writeTombstoneRaw(_DELETED_SUBCATEGORIES_LS_KEY, JSON.stringify(registry));

      if (writeCloudTombstone) {
        // A fresh local delete cancels an earlier re-add marker.
        _clearRecreated(_RECREATED_SUBCATEGORIES_LS_KEY, `${catKey}:::${subKey}`);
        // Name-derived UUID row id (valid in the uuid column); other devices
        // resolve it against the subcategories they know.
        const rowId = getSubcategoryTombstoneUuid(categoryName, subcategoryName);
        const tombFn = (typeof writeSyncTombstones === 'function')
          ? writeSyncTombstones
          : ((typeof window !== 'undefined' && typeof window.writeSyncTombstones === 'function')
            ? window.writeSyncTombstones
            : ((typeof window !== 'undefined' && window.SupabaseRealtimeService && typeof window.SupabaseRealtimeService.writeSyncTombstones === 'function')
              ? window.SupabaseRealtimeService.writeSyncTombstones
              : null));
        if (tombFn) {
          const p = tombFn(SUBCATEGORY_TOMBSTONE_TABLE, [rowId], { refreshDeletedAt: true });
          if (p && typeof p.catch === 'function') p.catch(e => console.warn('[DataIntegrity] Subcategory tombstone write failed:', e));
        }
      }
    } catch (e) {
      console.warn('[DataIntegrity] recordDeletedSubcategory failed:', e);
    }
  }

  function isSubcategoryDeleted(categoryName, subcategoryName) {
    if (!categoryName || !subcategoryName) return false;
    const list = getDeletedSubcategoriesForCategory(categoryName);
    const cleanSub = _cleanStr(subcategoryName);
    return list.some(s => _cleanStr(s) === cleanSub);
  }

  function getDeletedSubcategoriesForCategory(categoryName) {
    if (!categoryName) return [];
    try {
      const raw = _readTombstoneRaw(_DELETED_SUBCATEGORIES_LS_KEY);
      if (!raw) return [];
      const registry = JSON.parse(raw);
      if (!registry || typeof registry !== 'object') return [];
      const targetCat = _cleanStr(categoryName);
      for (const [key, subs] of Object.entries(registry)) {
        if (_cleanStr(key) === targetCat && Array.isArray(subs)) {
          return subs;
        }
      }
      return [];
    } catch (e) {
      return [];
    }
  }

  function removeDeletedSubcategoryTombstone(categoryName, subcategoryName) {
    if (!categoryName || !subcategoryName) return;
    try {
      const raw = _readTombstoneRaw(_DELETED_SUBCATEGORIES_LS_KEY);
      const registry = raw ? JSON.parse(raw) : null;
      if (registry && typeof registry === 'object') {
        const targetCat = _cleanStr(categoryName);
        const targetSub = _cleanStr(subcategoryName);
        let changed = false;
        for (const [key, subs] of Object.entries(registry)) {
          if (_cleanStr(key) === targetCat && Array.isArray(subs)) {
            registry[key] = subs.filter(s => _cleanStr(s) !== targetSub);
            changed = true;
          }
        }
        if (changed) {
          _writeTombstoneRaw(_DELETED_SUBCATEGORIES_LS_KEY, JSON.stringify(registry));
        }
      }
    } catch (e) {
      console.warn('[DataIntegrity] removeDeletedSubcategoryTombstone failed:', e);
    }
    // The subcategory was re-added: an older cloud tombstone must not hide it
    // again, and the cloud row is removed best-effort.
    try {
      const catKey = _cleanStr(categoryName);
      const subKey = _cleanStr(subcategoryName);
      _markRecreated(_RECREATED_SUBCATEGORIES_LS_KEY, `${catKey}:::${subKey}`);
      const s = (typeof state !== 'undefined' && state) ? state : (typeof window !== 'undefined' ? window.state : null);
      if (s && s.supabaseClient && s.currentUser) {
        const q = s.supabaseClient
          .from('sync_tombstones')
          .delete()
          .eq('table_name', SUBCATEGORY_TOMBSTONE_TABLE)
          .eq('row_id', getSubcategoryTombstoneUuid(categoryName, subcategoryName));
        if (q && typeof q.then === 'function') q.then(() => {}, () => {});
      }
    } catch (_) { /* best effort */ }
  }

  /**
   * Every (category, subcategory) pair this device knows: default map, the
   * categories' own lists and the transactions. Used to resolve name-derived
   * subcategory tombstone UUIDs back to names.
   */
  function _knownSubcategoryPairs() {
    const s = (typeof state !== 'undefined' && state) ? state : (typeof window !== 'undefined' ? window.state : null);
    const pairs = [];
    const add = (cat, sub) => {
      if (cat && sub && String(sub).trim()) pairs.push([String(cat), String(sub).trim()]);
    };
    const defaults = (typeof DEFAULT_SUBCATEGORIES_MAP !== 'undefined' && DEFAULT_SUBCATEGORIES_MAP)
      ? DEFAULT_SUBCATEGORIES_MAP
      : ((typeof window !== 'undefined' && window.DEFAULT_SUBCATEGORIES_MAP) || {});
    const categories = (s && Array.isArray(s.categories)) ? s.categories : [];
    const catNames = new Set(categories.filter(c => c && c.name).map(c => c.name));
    Object.keys(defaults).forEach(k => catNames.add(k));
    // Defaults are keyed by their own spelling; pair them with every known
    // category name that normalises the same way.
    const defaultsByKey = new Map();
    Object.keys(defaults).forEach(k => defaultsByKey.set(_cleanStr(k), defaults[k] || []));
    catNames.forEach(name => {
      (defaultsByKey.get(_cleanStr(name)) || []).forEach(sub => add(name, sub));
    });
    categories.forEach(c => {
      if (c && c.name && Array.isArray(c.subcategories)) {
        c.subcategories.forEach(sub => add(c.name, typeof sub === 'string' ? sub : (sub && sub.name)));
      }
    });
    ((s && Array.isArray(s.transactions)) ? s.transactions : []).forEach(t => {
      if (t && t.category && t.subcategory) add(t.category, t.subcategory);
    });
    return pairs;
  }

  /**
   * Apply cloud subcategory tombstones (table 'subcategories_v2' only, written
   * by this version onward) to the local registry, skipping any that predate a
   * local re-add. Rows that match no subcategory known here are ignored.
   * @returns {number} how many were applied
   */
  function applySubcategoryTombstones(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return 0;
    const wanted = new Map();
    rows.forEach(tb => {
      if (tb && tb.table_name === SUBCATEGORY_TOMBSTONE_TABLE && tb.row_id) wanted.set(String(tb.row_id), tb);
    });
    if (wanted.size === 0) return 0;
    let applied = 0;
    const seen = new Set();
    _knownSubcategoryPairs().forEach(([cat, sub]) => {
      const uuid = getSubcategoryTombstoneUuid(cat, sub);
      const tb = wanted.get(uuid);
      if (!tb) return;
      const dedupe = uuid + '|' + sub.toLowerCase();
      if (seen.has(dedupe)) return;
      seen.add(dedupe);
      if (_isSupersededByRecreation(_RECREATED_SUBCATEGORIES_LS_KEY, _subcategoryKey(cat, sub), tb.deleted_at)) return;
      recordDeletedSubcategory(cat, sub, { writeCloudTombstone: false });
      applied++;
    });
    return applied;
  }

  // Global browser exports
  if (typeof window !== 'undefined') {
    window._PERMANENT_DELETED_LS_KEY = _PERMANENT_DELETED_LS_KEY;
    window._DELETED_CATEGORIES_LS_KEY = _DELETED_CATEGORIES_LS_KEY;
    window._DELETED_SUBCATEGORIES_LS_KEY = _DELETED_SUBCATEGORIES_LS_KEY;
    window.cleanDuplicateCategories = cleanDuplicateCategories;
    window.cleanDuplicateTransactions = cleanDuplicateTransactions;
    window.getPendingLocalTransactions = getPendingLocalTransactions;
    window.collectPermanentlyDeletedTxIds = collectPermanentlyDeletedTxIds;
    window.reconcileStaleTombstones = reconcileStaleTombstones;
    window.purgePermanentlyDeletedTxIds = purgePermanentlyDeletedTxIds;
    window.autoSyncMissingTransactionsToCloud = autoSyncMissingTransactionsToCloud;
    window.dropCachedRowsDeletedInCloud = dropCachedRowsDeletedInCloud;
    window.recordDeletedCategory = recordDeletedCategory;
    window.isCategoryDeleted = isCategoryDeleted;
    window.getDeletedCategoryIds = getDeletedCategoryIds;
    window.getDeletedCategoryKeys = getDeletedCategoryKeys;
    window.removeDeletedCategoryTombstone = removeDeletedCategoryTombstone;
    window.recordDeletedSubcategory = recordDeletedSubcategory;
    window.isSubcategoryDeleted = isSubcategoryDeleted;
    window.getDeletedSubcategoriesForCategory = getDeletedSubcategoriesForCategory;
    window.removeDeletedSubcategoryTombstone = removeDeletedSubcategoryTombstone;
    window.getCategoryTombstoneKey = getCategoryTombstoneKey;
    window.getCategoryTombstoneUuid = getCategoryTombstoneUuid;
    window.getSubcategoryTombstoneUuid = getSubcategoryTombstoneUuid;
    window.buildCategoryTombstoneUuidIndex = buildCategoryTombstoneUuidIndex;
    window.isCategoryTombstoneSuperseded = isCategoryTombstoneSuperseded;
    window.applySubcategoryTombstones = applySubcategoryTombstones;
    window.SUBCATEGORY_TOMBSTONE_TABLE = SUBCATEGORY_TOMBSTONE_TABLE;
  }

  return {
    getCategoryTombstoneKey,
    getCategoryTombstoneUuid,
    getSubcategoryTombstoneUuid,
    buildCategoryTombstoneUuidIndex,
    isCategoryTombstoneSuperseded,
    applySubcategoryTombstones,
    SUBCATEGORY_TOMBSTONE_TABLE,
    _PERMANENT_DELETED_LS_KEY,
    _RECENTLY_DELETED_LS_KEY,
    _DELETED_CATEGORIES_LS_KEY,
    _DELETED_SUBCATEGORIES_LS_KEY,
    cleanDuplicateCategories,
    cleanDuplicateTransactions,
    getPendingLocalTransactions,
    collectPermanentlyDeletedTxIds,
    reconcileStaleTombstones,
    purgePermanentlyDeletedTxIds,
    autoSyncMissingTransactionsToCloud,
    recordDeletedCategory,
    isCategoryDeleted,
    getDeletedCategoryIds,
    getDeletedCategoryKeys,
    removeDeletedCategoryTombstone,
    recordDeletedSubcategory,
    isSubcategoryDeleted,
    getDeletedSubcategoriesForCategory,
    removeDeletedSubcategoryTombstone
  };
}));
