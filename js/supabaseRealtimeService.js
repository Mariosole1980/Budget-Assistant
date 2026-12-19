/**
 * Supabase Realtime & Incremental Sync Engine Subsystem
 * Extracted from app.js (Phase 20A Architectural Modularization)
 * Handles Supabase realtime subscriptions, event listeners, debounce, watchdog,
 * incremental sync cursors, full sync fallback, and partner sync polling.
 */

(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SupabaseRealtimeService = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  let _supabaseRealtimeChannel = null;
  // Dynamic state accessor proxy to ensure safe access in all environments
  const state = new Proxy({}, {
    get(target, prop) {
      const s = (typeof window !== 'undefined' && window.state)
        ? window.state
        : (typeof global !== 'undefined' && global.state
          ? global.state
          : (typeof getState === 'function' ? getState() : {}));
      return s ? s[prop] : undefined;
    },
    set(target, prop, val) {
      const s = (typeof window !== 'undefined' && window.state)
        ? window.state
        : (typeof global !== 'undefined' && global.state
          ? global.state
          : (typeof getState === 'function' ? getState() : null));
      if (s) s[prop] = val;
      return true;
    }
  });
let _realtimeReconnectTimer = null;
let _realtimeWatchdogInterval = null;
let _syncQueueWorkerInterval = null;
let _channelGeneration = 0;       // Monotonically increasing — captured in subscribe closure for identity
let _isSettingUp = false;          // Single-flight guard for setupSupabaseRealtimeSubscription()
let _reconnectAttempts = 0;        // Exponential backoff counter (reset on SUBSCRIBED)
let _setupSafetyTimer = null;      // Safety timeout: releases _isSettingUp if callback never fires
let _currentChannelScope = null;   // Active subscription scope: `${userId}:${familyId || ''}:${partnerId || ''}`
const MAX_RECONNECT_ATTEMPTS = 5;  // Production circuit breaker cap

function resetRealtimeCircuitBreaker(force = false) {
  if (!force) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem('supabase_realtime_restricted') === 'true') {
        return;
      }
    } catch (_) {}
  }
  _reconnectAttempts = 0;
  if (_realtimeReconnectTimer) {
    clearTimeout(_realtimeReconnectTimer);
    _realtimeReconnectTimer = null;
  }
}

function _scheduleRealtimeReconnect(delayMs = 3000) {
  if (_realtimeReconnectTimer) return;
  if (_isSettingUp) return;

  // Circuit breaker: halt reconnects after MAX_RECONNECT_ATTEMPTS
  if (_reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    console.warn(`[Realtime] Max reconnect attempts (${MAX_RECONNECT_ATTEMPTS}) reached. Circuit breaker active. Pausing automatic retries.`);
    return;
  }

  // Exponential backoff (3s, 6s, 12s, 24s, cap at 60s)
  _reconnectAttempts++;
  const backoffDelay = Math.min(delayMs * Math.pow(2, _reconnectAttempts - 1), 60000);

  console.info(`[Realtime] Scheduling reconnect #${_reconnectAttempts} in ${backoffDelay}ms`);

  _realtimeReconnectTimer = setTimeout(() => {
    _realtimeReconnectTimer = null;
    if (state.supabaseClient && state.currentUser && navigator.onLine !== false) {
      setupSupabaseRealtimeSubscription();
    }
  }, backoffDelay);
}

function _startRealtimeWatchdog() {
  if (_realtimeWatchdogInterval) return;
  _realtimeWatchdogInterval = setInterval(() => {
    if (!state.supabaseClient || !state.currentUser || navigator.onLine === false) return;
    if (document.visibilityState === 'hidden') return;
    if (_isSettingUp) return;
    if (_reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) return; // Respect circuit breaker

    const channelState = _supabaseRealtimeChannel ? _supabaseRealtimeChannel.state : null;
    const isJoined = channelState === 'joined';
    const isJoining = channelState === 'joining';

    if (!isJoined && !isJoining) {
      console.info('[RealtimeWatchdog] Channel not joined (state=' + (channelState || 'null') + '), scheduling reconnect...');
      _scheduleRealtimeReconnect(3000);
    }
  }, 30000);
}

function _startSyncQueueWorker() {
  if (_syncQueueWorkerInterval) return;
  _syncQueueWorkerInterval = setInterval(async () => {
    if (!state.supabaseClient || !state.currentUser || navigator.onLine === false) return;
    try {
      const queueStr = localStorage.getItem('money_manager_sync_queue');
      if (queueStr) {
        const q = JSON.parse(queueStr) || [];
        if (q.length > 0 && typeof processSyncQueue === 'function' && !_isProcessingSyncQueue) {
          // Backoff guard: when every queued mutation is waiting for its next
          // retry window, skip the whole tick. This stops a permanently failing
          // row from spending Supabase requests (and quota) every 12 seconds.
          const queueService = (typeof SyncQueueService !== 'undefined' && SyncQueueService)
            ? SyncQueueService
            : (typeof window !== 'undefined' ? window.SyncQueueService : null);
          if (queueService && typeof queueService.hasDueSyncItems === 'function' && !queueService.hasDueSyncItems()) {
            return;
          }
          console.info(`[SyncQueueWorker] Flushing ${q.length} pending mutations...`);
          await processSyncQueue({ skipReload: true });
        }
      }
    } catch (_) {}
  }, 12000);
}

function setupSupabaseRealtimeSubscription() {
  if (!state.supabaseClient || !state.currentUser) return;
  if (_isSettingUp) return;  // Single-flight guard

  // Check persistent quota restriction flag
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('supabase_realtime_restricted') === 'true') {
      const restrictedAt = Number(localStorage.getItem('supabase_realtime_restricted_at') || 0);
      if (Date.now() - restrictedAt < 3600000) {
        console.warn('[Realtime] Quota restriction active. Skipping subscription to conserve quota.');
        return;
      } else {
        localStorage.removeItem('supabase_realtime_restricted');
        localStorage.removeItem('supabase_realtime_restricted_at');
      }
    }
  } catch (_) {}

  const userId = state.currentUser.id;
  let partnerId = state.partnerProfile ? (state.partnerProfile.id || state.partnerProfile.user_id) : null;
  let familyId = state.userProfile ? state.userProfile.family_id : null;

  // Fallback to cached profiles if not yet loaded in memory
  if (!familyId) {
    try {
      const cached = JSON.parse(localStorage.getItem('cached_user_profile') || '{}');
      if (cached && cached.family_id) familyId = cached.family_id;
    } catch (_) {}
  }
  if (!partnerId) {
    try {
      const cachedPartner = JSON.parse(localStorage.getItem('cached_partner_profile') || '{}');
      if (cachedPartner && (cachedPartner.id || cachedPartner.user_id)) {
        partnerId = cachedPartner.id || cachedPartner.user_id;
      }
    } catch (_) {}
  }

  // ACTIVE CONNECTION GUARD: If channel is already joined/joining and scope is unchanged, DO NOT touch it!
  const targetScope = `${userId}:${familyId || ''}:${partnerId || ''}`;
  const channelState = _supabaseRealtimeChannel ? _supabaseRealtimeChannel.state : null;
  const isHealthy = channelState === 'joined' || channelState === 'joining';

  if (isHealthy && _currentChannelScope === targetScope) {
    return;
  }

  _isSettingUp = true;
  _currentChannelScope = targetScope;

  // Increment generation — invalidates all callbacks from previous channels
  const thisGeneration = ++_channelGeneration;

  if (_supabaseRealtimeChannel) {
    try {
      state.supabaseClient.removeChannel(_supabaseRealtimeChannel);
      // removeChannel() fires CLOSED callback asynchronously,
      // but thisGeneration > old generation, so it will be ignored
    } catch (_) {}
    _supabaseRealtimeChannel = null;
  }

  // Clear any pending reconnect since we're re-establishing now
  if (_realtimeReconnectTimer) {
    clearTimeout(_realtimeReconnectTimer);
    _realtimeReconnectTimer = null;
  }

  // Multi-tenant scoped channel naming for production scalability and isolation from stale builds
  const channelName = familyId
    ? `sync:family:${familyId}`
    : `sync:user:${userId}`;

  _supabaseRealtimeChannel = state.supabaseClient.channel(channelName);

  // 1. Always listen for personal changes by user_id
  _supabaseRealtimeChannel.on(
    'postgres_changes',
    { event: '*', schema: 'public', table: 'transactions', filter: `user_id=eq.${userId}` },
    handleRealtimeTransactionChange
  ).on(
    'postgres_changes',
    { event: '*', schema: 'public', table: 'categories', filter: `user_id=eq.${userId}` },
    handleRealtimeCategoryChange
  );

  // 2. If in family, also listen for family changes
  if (familyId) {
    _supabaseRealtimeChannel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'transactions', filter: `family_id=eq.${familyId}` },
      handleRealtimeTransactionChange
    ).on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'categories', filter: `family_id=eq.${familyId}` },
      handleRealtimeCategoryChange
    );
  }

  // 3. If partner present, also listen for partner changes
  if (partnerId && partnerId !== userId) {
    _supabaseRealtimeChannel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'transactions', filter: `user_id=eq.${partnerId}` },
      handleRealtimeTransactionChange
    ).on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'categories', filter: `user_id=eq.${partnerId}` },
      handleRealtimeCategoryChange
    );
  }

  // Safety timeout: if subscribe callback never fires, release lock after 30s
  if (_setupSafetyTimer) clearTimeout(_setupSafetyTimer);
  _setupSafetyTimer = setTimeout(() => {
    if (_isSettingUp && thisGeneration === _channelGeneration) {
      console.warn('[Realtime] Setup safety timeout — releasing lock after 30s');
      _isSettingUp = false;
      _scheduleRealtimeReconnect(3000);
    }
  }, 30000);

  _supabaseRealtimeChannel.subscribe((status, err) => {
    // Ignore callbacks from stale channel generations
    if (thisGeneration !== _channelGeneration) {
      console.info(`[Realtime] Ignoring stale callback (gen ${thisGeneration}, current ${_channelGeneration}): ${status}`);
      return;
    }

    if (status === 'SUBSCRIBED') {
      console.info('[Realtime] Subscribed to sync channel successfully');
      // Changes made while the socket was down are not replayed by realtime.
      setTimeout(() => { catchUpTransactions('subscribed'); }, 300);
      _reconnectAttempts = 0;
      _isSettingUp = false;
      if (_setupSafetyTimer) { clearTimeout(_setupSafetyTimer); _setupSafetyTimer = null; }
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem('supabase_realtime_restricted');
          localStorage.removeItem('supabase_realtime_restricted_at');
        }
      } catch (_) {}
    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      console.warn(`[Realtime] Subscription error: ${status}`, err);
      _isSettingUp = false;
      if (_setupSafetyTimer) { clearTimeout(_setupSafetyTimer); _setupSafetyTimer = null; }

      // Check if error is a quota / 402 restriction
      const errMsg = (err && (err.message || String(err))) || '';
      if (errMsg.includes('402') || errMsg.includes('quota') || errMsg.includes('restricted')) {
        console.error('[Realtime] Supabase project quota restriction detected. Halting reconnects.');
        _reconnectAttempts = MAX_RECONNECT_ATTEMPTS; // Trip circuit breaker immediately
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('supabase_realtime_restricted', 'true');
            localStorage.setItem('supabase_realtime_restricted_at', String(Date.now()));
          }
        } catch (_) {}
        if (state.supabaseClient && state.supabaseClient.realtime && typeof state.supabaseClient.realtime.disconnect === 'function') {
          try { state.supabaseClient.realtime.disconnect(); } catch (_) {}
        }
        return;
      }
      _scheduleRealtimeReconnect(3000);
    } else if (status === 'CLOSED') {
      // CLOSED on the CURRENT generation = unexpected server close → reconnect
      console.warn('[Realtime] Channel closed unexpectedly, scheduling reconnect');
      _isSettingUp = false;
      if (_setupSafetyTimer) { clearTimeout(_setupSafetyTimer); _setupSafetyTimer = null; }
      _scheduleRealtimeReconnect(3000);
    }
  });

  _startRealtimeWatchdog();
  _startSyncQueueWorker();
}

function stopSupabaseRealtimeSubscription() {
  // Increment generation to invalidate any pending async CLOSED callbacks
  _channelGeneration++;
  _isSettingUp = false;
  _currentChannelScope = null;
  if (_setupSafetyTimer) { clearTimeout(_setupSafetyTimer); _setupSafetyTimer = null; }

  if (_supabaseRealtimeChannel && state.supabaseClient) {
    try {
      state.supabaseClient.removeChannel(_supabaseRealtimeChannel);
    } catch (_) {}
    _supabaseRealtimeChannel = null;
  }
  if (state.supabaseClient && state.supabaseClient.realtime && typeof state.supabaseClient.realtime.disconnect === 'function') {
    try {
      state.supabaseClient.realtime.disconnect();
    } catch (_) {}
  }
  if (_realtimeWatchdogInterval) {
    clearInterval(_realtimeWatchdogInterval);
    _realtimeWatchdogInterval = null;
  }
  if (_syncQueueWorkerInterval) {
    clearInterval(_syncQueueWorkerInterval);
    _syncQueueWorkerInterval = null;
  }
  if (_realtimeReconnectTimer) {
    clearTimeout(_realtimeReconnectTimer);
    _realtimeReconnectTimer = null;
  }
  _reconnectAttempts = 0;
}

// Auto-reset circuit breaker when network connectivity recovers
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('online', () => {
    console.info('[Realtime] Network online detected — resetting circuit breaker');
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('supabase_realtime_restricted');
        localStorage.removeItem('supabase_realtime_restricted_at');
      }
    } catch (_) {}
    resetRealtimeCircuitBreaker(true);
    if (typeof state !== 'undefined' && state.supabaseClient && state.currentUser) {
      setupSupabaseRealtimeSubscription();
    }
  });
}

// Debounce timer for realtime changes — prevents rapid-fire UI re-renders when
// multiple INSERT/UPDATE/DELETE events arrive in quick succession (e.g. after bulk upsert).
let _realtimeDebounceTimer = null;
let _pendingRealtimeEvents = [];

// Flag: set to true during internal cleanup (e.g. duplicate deletion) so that
// the resulting DB DELETE events do NOT trigger a UI re-render / flicker.
let _suppressRealtimeEventsCount = 0;
Object.defineProperty(window, '_suppressRealtimeEvents', {
  get: () => _suppressRealtimeEventsCount > 0,
  set: (val) => {
    if (val) {
      _suppressRealtimeEventsCount++;
    } else {
      _suppressRealtimeEventsCount = Math.max(0, _suppressRealtimeEventsCount - 1);
    }
  },
  configurable: true
});

// Increment the suppression counter and ALWAYS schedule a matching decrement
// after delayMs. Safe to call multiple times concurrently — each call adds its
// own independent decrement, so the counter can never get stuck.
function suppressRealtimeFor(delayMs) {
  _suppressRealtimeEvents = true;
  setTimeout(() => {
    _suppressRealtimeEvents = false;
  }, delayMs);
}

function handleRealtimeTransactionChange(payload) {
  const isDelete = payload.eventType === 'DELETE';
  const eventId = isDelete ? (payload.old && payload.old.id) : (payload.new && payload.new.id);

  // 1. If it's a delete event of a transaction we are actively deleting locally, always suppress it
  if (isDelete && eventId && _deletingTxIds.has(String(eventId))) {
    return;
  }

  // 2. If global suppression is active, only suppress our own events, let partner events pass
  if (_suppressRealtimeEvents) {
    const isPartnerEvent = isDelete
      ? true // Since it's a delete and not in our deleting set, it's a partner delete
      : (payload.new && state.currentUser && payload.new.user_id !== state.currentUser.id);

    if (!isPartnerEvent) {
      return;
    }
  }

  // Accumulate events, then apply them all at once after a short delay (150ms for near-instant cross-device updates).
  _pendingRealtimeEvents.push(payload);

  const _realtimeDebounceMs = 150;

  if (_realtimeDebounceTimer) clearTimeout(_realtimeDebounceTimer);
  _realtimeDebounceTimer = setTimeout(() => {
    const events = _pendingRealtimeEvents.slice();
    _pendingRealtimeEvents = [];
    _realtimeDebounceTimer = null;

    let trans = [...state.transactions];
    let changed = false;
    let insertedByPartner = false;

    // Collect active in-flight deletions
    const inFlightDeletionIds = new Set();
    const addInFlight = (id) => { if (id !== null && id !== undefined && id !== '') inFlightDeletionIds.add(String(id)); };
    if (typeof _deletingTxIds !== 'undefined' && _deletingTxIds) _deletingTxIds.forEach(addInFlight);
    if (typeof _recentlyDeletedTxIds !== 'undefined' && _recentlyDeletedTxIds) _recentlyDeletedTxIds.forEach(addInFlight);
    try {
      const queue = JSON.parse(localStorage.getItem('money_manager_sync_queue') || '[]') || [];
      queue.forEach(item => {
        if (item && (item.action === 'delete' || item.action === 'permanent_delete_tx') && item.payload) {
          addInFlight(item.payload);
        }
      });
    } catch (_) { }

    events.forEach(ev => {
      const eventType = ev.eventType;
      if (eventType === 'INSERT') {
        const newTrans = ev.new;
        if (newTrans && newTrans.id) {
          const idStr = String(newTrans.id);
          if (inFlightDeletionIds.has(idStr)) {
            return;
          }
          // Reconcile stale tombstone
          try {
            reconcileStaleTombstones([newTrans]);
          } catch (_) { }
        }
        if (!trans.some(t => t.id === newTrans.id)) {
          trans.unshift(newTrans);
          changed = true;
          if (newTrans && state.currentUser && newTrans.user_id !== state.currentUser.id) {
            insertedByPartner = true;
            if (typeof notifyPartnerTransaction === 'function') {
              notifyPartnerTransaction(newTrans);
            } else if (typeof window !== 'undefined' && typeof window.notifyPartnerTransaction === 'function') {
              window.notifyPartnerTransaction(newTrans);
            }
            if (newTrans.type === 'expense') {
              checkHighExpenseAlert(newTrans);
            }
          }
        }
      } else if (eventType === 'UPDATE') {
        const updatedTrans = ev.new;
        const idx = trans.findIndex(t => t.id === updatedTrans.id);
        if (idx !== -1) {
          if (updatedTrans.status === 'deleted') {
            trans.splice(idx, 1);
            changed = true;
          } else {
            trans[idx] = updatedTrans;
            changed = true;
            if (updatedTrans && state.currentUser && updatedTrans.user_id !== state.currentUser.id && updatedTrans.type === 'expense') {
              checkHighExpenseAlert(updatedTrans);
            }
          }
        }
      } else if (eventType === 'DELETE') {
        const deletedId = ev.old && ev.old.id;
        if (deletedId && trans.some(t => t.id === deletedId)) {
          trans = trans.filter(t => t.id !== deletedId);
          changed = true;
        }
      }
    });

    // Only update UI if something actually changed
    if (!changed) {
      return;
    }

    trans.sort(compareTransactions);

    state.transactions = trans;
    localStorage.setItem('offline_transactions', JSON.stringify(trans));

    calculateInitialBalances();
    // ANTI-FLICKER FIX (resume flash): Wrap the re-render in no-transition so a
    // realtime event arriving during the resume cycle (after re-subscribing) does
    // not cause a visible flash. Previously this was gated only on the short-lived
    // _appJustResumed flag, which expires at _RESUME_GUARD_MS (~1.7s) while the
    // 5s debounce below still fires - leaving the reconnect batch re-render
    // UNCOVERED with transitions enabled. _isWithinResumeWindow() covers the full
    // reconnect window. Uses the reference-counted guard so guards never race.
    const _inResumeWindow = _isWithinResumeWindow(typeof _REALTIME_RESUME_GUARD_MS !== "undefined" ? _REALTIME_RESUME_GUARD_MS : 10000);
    if (_inResumeWindow) pushNoTransition();
    updateUI();
    if (_inResumeWindow) {
      setTimeout(() => {
        popNoTransition();
      }, 800);
    }

    if (insertedByPartner) {
      showSyncToast(state.lang === 'en' ? '📥 A family member added a new transaction' : '📥 Νέα κίνηση προστέθηκε από άλλο μέλος', 3000);
    }
  }, _realtimeDebounceMs); // 300ms for partner events (near-instant), 5000ms for own bulk events (anti-flicker batching)
}

function handleRealtimeCategoryChange(payload) {
  // Ignore events generated by our own internal cleanup operations.
  if (_suppressRealtimeEvents) {
    return;
  }

  let cats = [...state.categories];
  const eventType = payload.eventType;

  const isCatDeletedFn = (typeof isCategoryDeleted === 'function')
    ? isCategoryDeleted
    : ((typeof window !== 'undefined' && typeof window.isCategoryDeleted === 'function')
      ? window.isCategoryDeleted
      : () => false);
  const getDelSubsFn = (typeof getDeletedSubcategoriesForCategory === 'function')
    ? getDeletedSubcategoriesForCategory
    : ((typeof window !== 'undefined' && typeof window.getDeletedSubcategoriesForCategory === 'function')
      ? window.getDeletedSubcategoriesForCategory
      : () => []);

  if (eventType === 'INSERT') {
    const newCat = payload.new;
    // Identity check only: an old name-based tombstone must not block a cloud row
    // that was deliberately re-created (new id) by the user or a partner.
    if (newCat && !isCatDeletedFn(newCat.id)) {
      const regDeleted = getDelSubsFn(newCat.name);
      newCat.deleted_subcategories = Array.from(new Set([...(newCat.deleted_subcategories || []), ...regDeleted]));
      if (!cats.some(c => c.id === newCat.id)) {
        cats.push(newCat);
      }
    }
  } else if (eventType === 'UPDATE') {
    const updatedCat = payload.new;
    if (updatedCat && !isCatDeletedFn(updatedCat.id)) {
      const regDeleted = getDelSubsFn(updatedCat.name);
      updatedCat.deleted_subcategories = Array.from(new Set([...(updatedCat.deleted_subcategories || []), ...regDeleted]));
      cats = cats.map(c => c.id === updatedCat.id ? updatedCat : c);
    } else if (updatedCat) {
      cats = cats.filter(c => c.id !== updatedCat.id);
    }
  } else if (eventType === 'DELETE') {
    const deletedId = payload.old.id;
    cats = cats.filter(c => c.id !== deletedId);
    const recCatTombFn = (typeof recordDeletedCategory === 'function')
      ? recordDeletedCategory
      : ((typeof window !== 'undefined' && typeof window.recordDeletedCategory === 'function')
        ? window.recordDeletedCategory
        : null);
    if (recCatTombFn && payload.old) {
      recCatTombFn(deletedId, payload.old.name, payload.old.type, { writeCloudTombstone: false });
    }
  }

  state.categories = cats;
  localStorage.setItem('offline_categories', JSON.stringify(cats));

  // ANTI-FLICKER FIX (resume flash): Same resume-cycle guard as
  // handleRealtimeTransactionChange (see there for details). Covers the full
  // 5s reconnect debounce window instead of the short-lived _appJustResumed flag.
  // Uses the reference-counted guard so overlapping guards never race.
  const _inResumeWindow = _isWithinResumeWindow(typeof _REALTIME_RESUME_GUARD_MS !== "undefined" ? _REALTIME_RESUME_GUARD_MS : 10000);
  if (_inResumeWindow) pushNoTransition();
  updateUI();
  if (_inResumeWindow) {
    setTimeout(() => {
      popNoTransition();
    }, 800);
  }
}

if (typeof generateUUID !== 'undefined') window.generateUUID = generateUUID;
if (typeof enqueueSyncMutation !== 'undefined') window.enqueueSyncMutation = enqueueSyncMutation;
if (typeof processSyncQueue !== 'undefined') window.processSyncQueue = processSyncQueue;
window.setupSupabaseRealtimeSubscription = setupSupabaseRealtimeSubscription;
window.stopSupabaseRealtimeSubscription = stopSupabaseRealtimeSubscription;
window.resetRealtimeCircuitBreaker = resetRealtimeCircuitBreaker;

// Handle online connectivity restore events
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.supabaseClient && state.currentUser) {
      const ensureFn = (typeof ensureAuthenticatedSession === 'function') ? ensureAuthenticatedSession : ((typeof window !== 'undefined') ? window.ensureAuthenticatedSession : null);
      if (typeof ensureFn === 'function') {
        ensureFn().then(s => {
          if (s && typeof processSyncQueue === 'function') {
            processSyncQueue();
          }
        }).catch(() => {});
      }
    }
  });
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('online', () => {

  // Re-establish the Supabase session now that we are online again. If the
  // access token expired while offline (which triggered a null-session auth
  // event that we intentionally ignored), this refresh restores a valid
  // session so cloud sync resumes. If the refresh token itself was rejected,
  // getSession() returns no session and the normal auth flow takes over.
  const refreshSessionAndProfile = async () => {
    if (!state.supabaseClient) return;
    try {
      let session = null;
      if (typeof ensureAuthenticatedSession === 'function') {
        session = await ensureAuthenticatedSession();
      } else if (typeof window !== 'undefined' && typeof window.ensureAuthenticatedSession === 'function') {
        session = await window.ensureAuthenticatedSession();
      } else {
        const { data } = await state.supabaseClient.auth.refreshSession();
        session = data && data.session;
      }
      if (session && session.user) {
        const data = { session: session };
        state.currentUser = data.session.user;
        localStorage.setItem('cached_current_user', JSON.stringify(data.session.user));
        updateHeaderSyncIcon('synced');
        // PREMIUM FIX: Refresh the authoritative user profile BEFORE replaying
        // the sync queue. Without this, isPremium() can read a stale/null
        // state.userProfile (e.g. from before Premium was activated) and
        // incorrectly trigger the monthly cloud-limit toast for a Premium user.
        if (typeof loadUserProfiles === 'function') {
          await loadUserProfiles(data.session.user);
        }
      }
    } catch (err) {
      // Session refresh failed; fall through to queue replay which will
      // surface any auth errors gracefully.
      console.warn('Online session/profile refresh failed:', err);
    }
  };

  refreshSessionAndProfile().finally(() => {
    // Connectivity is back: clear the per-item backoff so pending mutations
    // retry immediately instead of waiting for their (possibly 30min) window.
    const queueService = (typeof SyncQueueService !== 'undefined' && SyncQueueService)
      ? SyncQueueService
      : (typeof window !== 'undefined' ? window.SyncQueueService : null);
    if (queueService && typeof queueService.resetSyncQueueBackoff === 'function') {
      queueService.resetSyncQueueBackoff();
    }
    processSyncQueue();
    if (typeof setupSupabaseRealtimeSubscription === 'function') {
      setupSupabaseRealtimeSubscription();
    }
  });
});

// ============================================================
// REAL-TIME PARTNER SYNC POLLING
// Every 15 seconds, if logged in, silently refresh data
// ============================================================
let _partnerSyncInterval = null;

// Sync status tracking
function _ensureSyncStateFields() {
  if (state && (typeof window !== 'undefined' && window.state || typeof global !== 'undefined' && global.state)) {
    if (state.lastSyncTime === undefined) state.lastSyncTime = null;
    if (state.syncStatus === undefined) state.syncStatus = 'idle';
    if (state.syncPendingCount === undefined) state.syncPendingCount = 0;
  }
}
_ensureSyncStateFields();

function updateSyncStatusIndicator() {
  _ensureSyncStateFields();
  const dot = document.getElementById('header-sync-dot');
  const icon = document.getElementById('header-sync-cloud-icon');
  const btn = document.getElementById('header-sync-icon');

  if (state.currentUser) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      state.syncStatus = 'offline';
    } else if (state.syncStatus === 'error') {
      if (!state._syncErrorTimestamp) state._syncErrorTimestamp = Date.now();
      if (Date.now() - state._syncErrorTimestamp > 4000) {
        state.syncStatus = 'synced';
        state._syncErrorTimestamp = null;
      }
    } else if (!state.syncStatus || state.syncStatus === 'idle' || state.syncStatus === 'offline') {
      state.syncStatus = 'synced';
    }
  } else {
    state.syncStatus = 'offline';
  }

  const colors = {
    idle: '#9e9e9e',
    offline: '#9e9e9e',
    syncing: '#ffb300',
    success: '#4caf50',
    synced: '#4caf50',
    error: '#e05e55'
  };

  if (dot) {
    dot.style.background = colors[state.syncStatus] || colors.idle;
    // Animate dot on sync
    if (state.syncStatus === 'syncing') {
      dot.style.animation = 'syncDotPulse 0.8s infinite alternate';
    } else {
      dot.style.animation = 'none';
    }

    // Inject dot keyframes once
    if (!document.getElementById('sync-dot-styles')) {
      const s = document.createElement('style');
      s.id = 'sync-dot-styles';
      s.innerHTML = `@keyframes syncDotPulse { from { transform: scale(1); opacity: 0.6; } to { transform: scale(1.4); opacity: 1; } }`;
      document.head.appendChild(s);
    }
  }

  if (icon) {
    if (state.syncStatus === 'syncing') {
      icon.className = 'fa-solid fa-cloud-arrow-up';
    } else if (state.syncStatus === 'error') {
      icon.className = 'fa-solid fa-cloud-bolt';
    } else {
      icon.className = 'fa-solid fa-cloud';
    }
  }

  // Update tooltip with last sync time
  if (btn) {
    let tooltip = state.lang === 'en' ? 'Cloud Account' : 'Λογαριασμός Cloud';
    if (state.lastSyncTime) {
      const d = new Date(state.lastSyncTime);
      const timeStr = d.toLocaleTimeString(state.lang === 'el' ? 'el-GR' : 'en-US', { hour: '2-digit', minute: '2-digit' });
      tooltip += ' • ' + (state.lang === 'en' ? 'Last sync: ' : 'Τελ. συγχρονισμός: ') + timeStr;
    }
    if (state.syncPendingCount > 0) {
      tooltip += ' • ' + state.syncPendingCount + ' ' + (state.lang === 'en' ? 'pending' : 'εκκρεμούν');
    }
    btn.title = tooltip;
  }

  // Update sync status text in settings (check both element IDs)
  const syncStatusEl = document.getElementById('sync-status-label') || document.getElementById('val_sync_status');
  if (syncStatusEl) {
    const lang = state.lang || 'el';
    if (!state.currentUser) {
      syncStatusEl.textContent = lang === 'en' ? 'Local Storage' : 'Τοπική Αποθήκευση';
      syncStatusEl.style.color = 'var(--text-muted)';
    } else {
      const email = state.currentUser.email ? state.currentUser.email.split('@')[0] : '';
      if (state.syncStatus === 'syncing') {
        syncStatusEl.textContent = lang === 'en' ? 'Syncing...' : 'Συγχρονισμός...';
        syncStatusEl.style.color = '#ffb300';
      } else if (state.syncStatus === 'error') {
        syncStatusEl.textContent = lang === 'en' ? 'Sync Error' : 'Σφάλμα Συγχρονισμού';
        syncStatusEl.style.color = '#ef5350';
      } else {
        const userLabel = email ? ` (${email})` : '';
        syncStatusEl.textContent = lang === 'en' ? `Cloud Active${userLabel}` : `Cloud Ενεργός${userLabel}`;
        syncStatusEl.style.color = '#4caf50';
      }
    }
  }
}

// ============================================================
// INCREMENTAL SYNC INFRASTRUCTURE
// ============================================================
// Lossless incremental sync using a composite cursor (updated_at, id) for
// keyset pagination. The full re-fetch in forceSyncNow() remains the durable
// fallback; incremental is an optimization layered on top, gated by a flag.
// ============================================================

const SYNC_CURSORS_KEY = 'sync_cursors_v1';
const SYNC_INCREMENTAL_FLAG = 'sync_incremental_enabled';
const SYNC_DELETED_RECONCILE_KEY = 'sync_deleted_reconcile_v1841';
const SYNC_FULL_INTERVAL_MS = 24 * 60 * 60 * 1000; // full reconcile every 24h (was 7 days) to self-heal lost realtime events faster

function isIncrementalSyncEnabled() {
  try {
    return localStorage.getItem(SYNC_INCREMENTAL_FLAG) === '1';
  } catch (e) { return false; }
}

function setIncrementalSyncEnabled(enabled) {
  try {
    localStorage.setItem(SYNC_INCREMENTAL_FLAG, enabled ? '1' : '0');
  } catch (e) { /* ignore */ }
}

// Probe whether the live schema supports incremental sync (i.e. the migration
// has been applied and transactions.updated_at exists). If it does, auto-enable
// the flag so rollout is automatic once the migration is deployed. If the probe
// fails or the column is absent, keep the flag off (full sync remains safe).
// Cached per session to avoid a probe on every sync.
let _incrementalCapabilityChecked = false;
async function ensureIncrementalSyncCapability() {
  if (_incrementalCapabilityChecked) return isIncrementalSyncEnabled();
  _incrementalCapabilityChecked = true;
  if (!state.supabaseClient || !state.currentUser) return false;
  try {
    const { data, error } = await promiseTimeout(
      state.supabaseClient
        .from('transactions')
        .select('updated_at')
        .limit(1),
      8000
    );
    // If the column exists, the query succeeds (even with 0 rows). If the
    // migration hasn't been applied, PostgREST returns a 42703 column error.
    if (error) {
      console.warn('[IncrementalSync] schema probe failed, keeping full sync:', error.message || error);
      setIncrementalSyncEnabled(false);
      return false;
    }
    setIncrementalSyncEnabled(true);
    return true;
  } catch (err) {
    console.warn('[IncrementalSync] schema probe error, keeping full sync:', err);
    setIncrementalSyncEnabled(false);
    return false;
  }
}

function getSyncCursors() {
  try {
    return JSON.parse(localStorage.getItem(SYNC_CURSORS_KEY) || '{}');
  } catch (e) { return {}; }
}

function saveSyncCursors(cursors) {
  try {
    localStorage.setItem(SYNC_CURSORS_KEY, JSON.stringify(cursors));
  } catch (e) { /* ignore */ }
}

// A cursor is { ts: <ISO string>, id: <uuid> }. Returns null if not set.
function getTableCursor(cursors, table) {
  const c = cursors && cursors[table];
  if (!c || !c.ts || !c.id) return null;
  return c;
}

// Write durable tombstones for deleted rows so other devices can apply the
// deletion without a full re-fetch. Best-effort; never throws.
async function writeSyncTombstones(tableName, rowIds, opts) {
  if (!state.supabaseClient || !state.currentUser) return;
  if (!Array.isArray(rowIds) || rowIds.length === 0) return;
  const userId = state.currentUser.id;
  const familyId = state.userProfile ? state.userProfile.family_id : null;
  // refreshDeletedAt: on conflict the upsert only updates the columns sent, so
  // without it a repeat delete keeps the FIRST deleted_at (category/subcategory
  // callers need the new time to beat an earlier re-creation).
  const deletedAt = (opts && opts.refreshDeletedAt) ? new Date().toISOString() : null;
  const rows = rowIds.map(rid => {
    const row = {
      table_name: tableName,
      row_id: rid,
      user_id: userId,
      family_id: familyId
    };
    if (deletedAt) row.deleted_at = deletedAt;
    return row;
  });
  try {
    await promiseTimeout(
      state.supabaseClient.from('sync_tombstones').upsert(rows, { onConflict: 'table_name,row_id' }),
      8000
    );
  } catch (err) {
    console.warn('[IncrementalSync] tombstone write failed:', err);
  }
}

function resetSyncCursors() {
  try {
    localStorage.removeItem(SYNC_CURSORS_KEY);
    localStorage.removeItem('sync_last_full_ts');
  } catch (e) { /* ignore */ }
}

// Should we run a full re-fetch this cycle instead of incremental?
function shouldFullSync() {
  // If local transactions array is empty or offline_transactions is missing,
  // incremental sync CANNOT work (there is no local baseline to apply diffs to).
  // A full re-fetch is mandatory to load all transactions from the cloud.
  const offlineTrans = localStorage.getItem('offline_transactions');
  if (!offlineTrans || !Array.isArray(state.transactions) || state.transactions.length === 0) {
    return true;
  }
  // No cursor baseline yet → must full sync to establish it.
  const cursors = getSyncCursors();
  if (!getTableCursor(cursors, 'transactions')) return true;
  // One full reconcile after the update that stopped deleted rows coming
  // back: deletions missed before it sit behind the cursor, and only a full
  // sync drops them (otherwise they would wait for the daily reconcile).
  if (localStorage.getItem(SYNC_DELETED_RECONCILE_KEY) !== '1') return true;
  // Periodic full reconcile to catch any drift / lost realtime events.
  const lastFull = parseInt(localStorage.getItem('sync_last_full_ts') || '0', 10);
  if (Date.now() - lastFull > SYNC_FULL_INTERVAL_MS) return true;
  return false;
}

function markFullSyncDone() {
  try {
    localStorage.setItem('sync_last_full_ts', String(Date.now()));
    localStorage.setItem(SYNC_DELETED_RECONCILE_KEY, '1');
  } catch (e) { /* ignore */ }
}

// Build the scope filter string (family/partner/user) reused by incremental
// queries. Returns a PostgREST or-filter string (comma-separated OR list).
function buildIncrementalScopeString() {
  const userId = state.currentUser.id;
  const partnerId = state.partnerProfile ? state.partnerProfile.id : null;
  const familyId = state.userProfile ? state.userProfile.family_id : null;
  if (familyId && partnerId) {
    return `family_id.eq.${familyId},user_id.eq.${userId},user_id.eq.${partnerId}`;
  } else if (familyId) {
    return `family_id.eq.${familyId},user_id.eq.${userId}`;
  } else if (partnerId) {
    return `user_id.eq.${userId},user_id.eq.${partnerId}`;
  }
  return `user_id.eq.${userId}`;
}

// Combine the scope OR-list with an optional keyset predicate into a single
// PostgREST or-filter. The keyset predicate is:
//   updated_at > ts OR (updated_at = ts AND id > lastId)
// ANDed with the scope. PostgREST supports nested and()/or().
function buildIncrementalFilter(scopeStr, tsCol, ts, id) {
  if (!ts || !id) return scopeStr; // first page: scope only
  const keyset = `or(${tsCol}.gt.${ts},and(${tsCol}.eq.${ts},id.gt.${id}))`;
  // The scope is an OR-list (family_id / own user_id / partner user_id). It must
  // stay an OR inside the AND: and(a,b,c,keyset) required a row to match ALL
  // scope terms at once (own AND partner user_id), so for a family member the
  // incremental sync returned nothing and new rows only appeared after a full
  // reload (e.g. a transaction auto-recorded from a bank notification).
  return `and(or(${scopeStr}),${keyset})`;
}

// Keyset-paginated incremental fetch of transactions changed since the cursor.
// Returns { rows, nextCursor } where nextCursor is the last consumed (updated_at, id).
async function fetchIncrementalTransactions(cursor) {
  const pageSize = 1000;
  let allRows = [];
  let lastTs = cursor ? cursor.ts : null;
  let lastId = cursor ? cursor.id : null;
  let hasMore = true;
  const scopeStr = buildIncrementalScopeString();

  while (hasMore) {
    let q = state.supabaseClient
      .from('transactions')
      .select('*')
      // Deleted rows too: their updated_at moves on delete, so this is how a
      // deletion made on another device arrives even without a tombstone.
      .in('status', ['active', 'deleted'])
      .order('updated_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(pageSize);

    q = q.or(buildIncrementalFilter(scopeStr, 'updated_at', lastTs, lastId));

    const { data, error } = await promiseTimeout(q, 15000);
    if (error) throw error;

    const page = data || [];
    if (page.length === 0) {
      hasMore = false;
    } else {
      allRows = allRows.concat(page);
      const lastRow = page[page.length - 1];
      lastTs = lastRow.updated_at;
      lastId = lastRow.id;
      if (page.length < pageSize) hasMore = false;
    }
  }

  return {
    rows: allRows,
    nextCursor: allRows.length > 0 ? { ts: lastTs, id: lastId } : (cursor || null)
  };
}

// Pull tombstones newer than the cursor and apply local deletions.
async function fetchIncrementalTombstones(cursor) {
  const pageSize = 1000;
  let allTombstones = [];
  let lastTs = cursor ? cursor.ts : null;
  let lastId = cursor ? cursor.id : null;
  let hasMore = true;
  const scopeStr = buildIncrementalScopeString();

  while (hasMore) {
    let q = state.supabaseClient
      .from('sync_tombstones')
      .select('*')
      .order('deleted_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(pageSize);

    q = q.or(buildIncrementalFilter(scopeStr, 'deleted_at', lastTs, lastId));

    const { data, error } = await promiseTimeout(q, 15000);
    if (error) throw error;

    const page = data || [];
    if (page.length === 0) {
      hasMore = false;
    } else {
      allTombstones = allTombstones.concat(page);
      const lastRow = page[page.length - 1];
      lastTs = lastRow.deleted_at;
      lastId = lastRow.id;
      if (page.length < pageSize) hasMore = false;
    }
  }

  return {
    rows: allTombstones,
    nextCursor: allTombstones.length > 0 ? { ts: lastTs, id: lastId } : (cursor || null)
  };
}

// Fetch every category tombstone visible in the current account/family scope.
// Full category reconciliation always re-fetches categories, so it also needs
// the matching tombstones; otherwise a category deleted on another device while
// this device was offline would be retained as a "local custom" category and
// re-inserted into the cloud. Best-effort: callers treat failures as no tombstones.
async function fetchCategoryTombstones() {
  return fetchTombstonesForTable('categories');
}

async function fetchTombstonesForTable(tableName) {
  const pageSize = 1000;
  let allTombstones = [];
  let lastTs = null;
  let lastId = null;
  let hasMore = true;
  const scopeStr = buildIncrementalScopeString();

  while (hasMore) {
    let q = state.supabaseClient
      .from('sync_tombstones')
      .select('*')
      .eq('table_name', tableName)
      .order('deleted_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(pageSize);

    q = q.or(buildIncrementalFilter(scopeStr, 'deleted_at', lastTs, lastId));

    const { data, error } = await promiseTimeout(q, 15000);
    if (error) throw error;

    const page = data || [];
    if (page.length === 0) {
      hasMore = false;
    } else {
      allTombstones = allTombstones.concat(page);
      const lastRow = page[page.length - 1];
      lastTs = lastRow.deleted_at;
      lastId = lastRow.id;
      if (page.length < pageSize) hasMore = false;
    }
  }

  return allTombstones;
}

// Merge cloud category tombstones into the local tombstone registry. Only the
// row id is available from sync_tombstones; identity matching is enough because
// cache entries, cloud rows and queue payloads all carry the same category id.
function applyCategoryTombstones(tombstoneRows, cloudCategories) {
  if (!Array.isArray(tombstoneRows) || tombstoneRows.length === 0) return 0;

  // Name tombstones are stored as name-derived UUIDs (the row_id column is a
  // uuid): resolve them against every category this device knows.
  const indexFn = (typeof buildCategoryTombstoneUuidIndex === 'function')
    ? buildCategoryTombstoneUuidIndex
    : ((typeof window !== 'undefined' && typeof window.buildCategoryTombstoneUuidIndex === 'function') ? window.buildCategoryTombstoneUuidIndex : null);
  const defaultCats = (typeof DEFAULT_CATEGORIES !== 'undefined' && Array.isArray(DEFAULT_CATEGORIES))
    ? DEFAULT_CATEGORIES
    : ((typeof window !== 'undefined' && Array.isArray(window.DEFAULT_CATEGORIES)) ? window.DEFAULT_CATEGORIES : []);
  const nameIndex = indexFn ? indexFn([cloudCategories || [], state.categories || [], defaultCats]) : new Map();

  const recCatTombFn = (typeof recordDeletedCategory === 'function')
    ? recordDeletedCategory
    : ((typeof window !== 'undefined' && typeof window.recordDeletedCategory === 'function')
      ? window.recordDeletedCategory
      : ((typeof window !== 'undefined' && window.DataIntegrityService && typeof window.DataIntegrityService.recordDeletedCategory === 'function')
        ? window.DataIntegrityService.recordDeletedCategory
        : null));
  if (!recCatTombFn) return 0;

  const supersededFn = (typeof isCategoryTombstoneSuperseded === 'function')
    ? isCategoryTombstoneSuperseded
    : ((typeof window !== 'undefined' && typeof window.isCategoryTombstoneSuperseded === 'function')
      ? window.isCategoryTombstoneSuperseded
      : () => false);

  let applied = 0;
  const staleCloudRowIds = [];
  tombstoneRows.forEach(tb => {
    if (!tb || tb.table_name !== 'categories' || !tb.row_id) return;
    const rowIdStr = String(tb.row_id);
    if (rowIdStr.includes(':::')) {
      // The user re-created this category after the tombstone was written:
      // ignore it (and clean it up in the cloud) instead of hiding it again.
      if (supersededFn(rowIdStr, tb.deleted_at)) {
        staleCloudRowIds.push(rowIdStr);
        return;
      }
      const parts = rowIdStr.split(':::');
      const tombType = parts[0] || 'expense';
      const tombName = parts.slice(1).join(':::');
      // Deletes written before type-strict tombstones existed keep their old
      // cross-type effect, so nothing hidden today reappears.
      const strictType = !!(tb.deleted_at && Date.parse(tb.deleted_at) >= TYPE_STRICT_CATEGORY_TOMBSTONES_SINCE);
      recCatTombFn(null, tombName, tombType, { writeCloudTombstone: false, strictType });
    } else if (nameIndex.has(rowIdStr)) {
      // Name-derived UUID (written by this version onward → type-strict).
      const named = nameIndex.get(rowIdStr);
      // Shared by two different categories: leave it to the id tombstone.
      if (named.ambiguous) return;
      if (supersededFn(named.key, tb.deleted_at)) {
        staleCloudRowIds.push(rowIdStr);
        return;
      }
      recCatTombFn(null, named.name, named.type, { writeCloudTombstone: false, strictType: true });
    } else {
      recCatTombFn(rowIdStr, null, null, { writeCloudTombstone: false });
    }
    applied++;
  });

  if (staleCloudRowIds.length > 0 && state.supabaseClient && state.currentUser) {
    // sync_tombstones.row_id is a uuid column: a text key can never match and
    // the request fails with 400 on every sync, so only UUIDs are sent.
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    [staleCloudRowIds.filter(r => uuidRe.test(r))].forEach(batch => {
      if (batch.length === 0) return;
      try {
        state.supabaseClient
          .from('sync_tombstones')
          .delete()
          .eq('table_name', 'categories')
          .in('row_id', batch)
          .then(() => {}, () => {});
      } catch (_) { /* best effort */ }
    });
  }
  return applied;
}

// Category tombstones written from this release on only hide their own type.
const TYPE_STRICT_CATEGORY_TOMBSTONES_SINCE = Date.parse('2026-11-17T00:00:00Z');

/**
 * Upload categories that were created while the cloud insert could not run
 * (offline / failed request). Only categories flagged `_pendingUpload` by the
 * create flow are sent, so categories that existed before this logic was added
 * are never touched. The flag is cleared once the row is in the cloud.
 */
function uploadPendingLocalCategories(candidates) {
  if (!state.supabaseClient || !state.currentUser) return;
  const pending = (Array.isArray(candidates) ? candidates : []).filter(c => c && c._pendingUpload && c.id && c.name);
  if (pending.length === 0) return;
  const familyId = state.userProfile ? state.userProfile.family_id : null;
  pending.forEach(cat => {
    try {
      state.supabaseClient
        .from('categories')
        .upsert({
          id: cat.id,
          user_id: state.currentUser.id,
          family_id: familyId,
          name: cat.name,
          type: cat.type || 'expense',
          icon: cat.icon || '',
          color: cat.color || '',
          created_at: cat.created_at || new Date().toISOString(),
          updated_at: new Date().toISOString()
        }, { onConflict: 'id' })
        .then(({ error }) => {
          if (error) {
            console.warn('[CategorySync] pending category upload failed:', error.message || error);
            return;
          }
          delete cat._pendingUpload;
          try { localStorage.setItem('offline_categories', JSON.stringify(state.categories)); } catch (_) { }
        }, () => { });
    } catch (_) { /* retried on the next sync */ }
  });
}

// Apply incremental transaction rows + tombstones into local state.
function applyIncrementalTransactions(newRows, tombstones) {
  const current = Array.isArray(state.transactions) ? state.transactions : [];
  const byId = new Map(current.map(t => [String(t.id), t]));

  // CLOUD-AUTHORITY PRINCIPLE: Rows returned by incremental fetch are active in
  // the cloud (status='active'). Only skip if actively being deleted right now
  // (in-flight, 30s grace window, or pending in sync queue).
  const inFlightDeletionIds = new Set();
  const addInFlight = (id) => { if (id !== null && id !== undefined && id !== '') inFlightDeletionIds.add(String(id)); };
  if (typeof _deletingTxIds !== 'undefined' && _deletingTxIds) _deletingTxIds.forEach(addInFlight);
  if (typeof _recentlyDeletedTxIds !== 'undefined' && _recentlyDeletedTxIds) _recentlyDeletedTxIds.forEach(addInFlight);
  try {
    const queue = JSON.parse(localStorage.getItem('money_manager_sync_queue') || '[]') || [];
    queue.forEach(item => {
      if (item && (item.action === 'delete' || item.action === 'permanent_delete_tx') && item.payload) {
        addInFlight(item.payload);
      }
    });
  } catch (_) { }

  // Reconcile stale tombstones for incoming active cloud rows
  const activeRows = (newRows || []).filter(t => t && (!t.status || t.status === 'active'));
  if (activeRows.length > 0) {
    try {
      reconcileStaleTombstones(activeRows);
    } catch (_) { }
  }

  // Upsert changed/new rows, skipping only those actively being deleted.
  // A row the cloud now has as deleted is removed here.
  (newRows || []).forEach(t => {
    if (!t || !t.id) return;
    if (t.status && t.status !== 'active') {
      byId.delete(String(t.id));
      return;
    }
    if (inFlightDeletionIds.has(String(t.id))) {
      return;
    }
    byId.set(String(t.id), t);
  });

  // Apply deletions from tombstones (only for transactions).
  (tombstones || []).forEach(tb => {
    if (tb.table_name === 'transactions') {
      byId.delete(String(tb.row_id));
    }
  });

  const merged = Array.from(byId.values());
  merged.sort(compareTransactions);
  state.transactions = merged;
  localStorage.setItem('offline_transactions', JSON.stringify(merged));
  if (state.currentUser && state.currentUser.id) {
    localStorage.setItem('offline_transactions_owner', state.currentUser.id);
  }
}


// Pending changes cannot upload because the cloud session is dead. No
// confirmation dialog: go straight to sign-in; the queue flushes by itself
// right after a successful sign-in.
async function promptReauthForPendingSync(count) {
  if (typeof window !== 'undefined' && typeof window.promptReloginIfSessionInvalid === 'function') {
    const shown = await window.promptReloginIfSessionInvalid({ force: true });
    if (shown) return;
  }
  const isEl = (typeof state !== 'undefined' && state.lang === 'el');
  const countStr = count || (typeof state !== 'undefined' && state.syncPendingCount) || '';
  if (typeof showSyncToast === 'function') {
    showSyncToast(isEl
      ? '⏳ ' + countStr + ' αλλαγές θα συγχρονιστούν αυτόματα μόλις αποκατασταθεί η σύνδεση'
      : '⏳ ' + countStr + ' changes will sync automatically once the connection is back', 3500);
  }
}
if (typeof window !== 'undefined') window.promptReauthForPendingSync = promptReauthForPendingSync;
let _forceSyncInFlight = null;

/** "X added a transaction" for rows that were not in prevIdSet (skipped on a cold load). */
function notifyNewPartnerTransactions(prevIdSet, rows) {
  if (!prevIdSet || prevIdSet.size === 0 || !state.currentUser) return;
  const recent = (rows || []).filter(t => {
    if (!t || !t.id || prevIdSet.has(String(t.id))) return false;
    if (!t.user_id || t.user_id === state.currentUser.id || t.status === 'deleted') return false;
    const ts = t.created_at ? new Date(t.created_at).getTime() : (t.date ? new Date(t.date).getTime() : 0);
    return ts > 0 && (Date.now() - ts) < 48 * 3600 * 1000;
  });
  if (recent.length > 0 && recent.length <= 3) {
    recent.forEach(tx => {
      if (typeof notifyPartnerTransaction === 'function') notifyPartnerTransaction(tx);
      else if (typeof window !== 'undefined' && typeof window.notifyPartnerTransaction === 'function') window.notifyPartnerTransaction(tx);
    });
  } else if (recent.length > 3) {
    if (typeof notifyPartnerTransactionsSummary === 'function') notifyPartnerTransactionsSummary(recent);
    else if (typeof window !== 'undefined' && typeof window.notifyPartnerTransactionsSummary === 'function') window.notifyPartnerTransactionsSummary(recent);
  }
}

let _catchUpInFlight = null;
/**
 * Light catch-up: only transactions changed since the incremental cursor (a
 * few hundred bytes when nothing changed). Brings in what a partner added or
 * what auto-record wrote while realtime was not connected (app in the
 * background, socket reconnecting) and re-renders right away. The heavy
 * forceSyncNow() still handles categories, accounts and templates.
 * Returns true when something changed.
 */
async function catchUpTransactions(reason) {
  if (!state.supabaseClient || !state.currentUser) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (_catchUpInFlight) return _catchUpInFlight;
  _catchUpInFlight = (async () => {
    try {
      if (!(await ensureIncrementalSyncCapability()) || shouldFullSync()) return false;
      const cursors = getSyncCursors();
      const [txResult, tombResult] = await promiseTimeout(Promise.all([
        fetchIncrementalTransactions(getTableCursor(cursors, 'transactions')),
        fetchIncrementalTombstones(getTableCursor(cursors, 'transactions_tombstones'))
      ]), 12000);
      const rows = (txResult && txResult.rows) || [];
      const tombs = (tombResult && tombResult.rows) || [];
      const nextCursors = { ...getSyncCursors() };
      if (txResult && txResult.nextCursor) nextCursors.transactions = txResult.nextCursor;
      if (tombResult && tombResult.nextCursor) nextCursors.transactions_tombstones = tombResult.nextCursor;
      if (rows.length === 0 && tombs.length === 0) {
        saveSyncCursors(nextCursors);
        return false;
      }
      const prevIdSet = new Set((state.transactions || []).map(t => String(t.id || '')));
      const before = (state.transactions || []).map(t => (t.id || '') + ':' + (t.updated_at || '') + ':' + (t.status || '')).join(',');
      applyIncrementalTransactions(rows, tombs);
      saveSyncCursors(nextCursors);
      notifyNewPartnerTransactions(prevIdSet, state.transactions);
      const after = (state.transactions || []).map(t => (t.id || '') + ':' + (t.updated_at || '') + ':' + (t.status || '')).join(',');
      if (before === after) return false;
      if (typeof calculateInitialBalances === 'function') calculateInitialBalances();
      if (typeof updateUI === 'function') updateUI();
      else if (typeof window !== 'undefined' && typeof window.updateUI === 'function') window.updateUI();
      state.lastSyncTime = Date.now();
      return true;
    } catch (err) {
      console.warn('[CatchUp] failed (' + (reason || '') + '):', err && err.message ? err.message : err);
      return false;
    } finally {
      _catchUpInFlight = null;
    }
  })();
  return _catchUpInFlight;
}
if (typeof window !== 'undefined') window.catchUpTransactions = catchUpTransactions;

/**
 * Cheap structural signature of the non-transaction UI state that the sync tail
 * re-renders (categories, accounts, recurring templates, budgets, notes). It lets
 * forceSyncNow() skip a pointless full updateUI() pass when a resume sync came
 * back with exactly the same data set.
 */
function _buildSidecarSignature() {
  // Accounts/categories are keyed by name in some code paths, so fall back to it.
  const idList = (arr) => (arr || []).map(x => (x && (x.id || x.name)) || '').join(',');
  return [
    (state.categories || []).length, idList(state.categories),
    (state.accounts || []).length, idList(state.accounts),
    (state.recurringTemplates || []).length, idList(state.recurringTemplates),
    (state.budgets || []).length, idList(state.budgets),
    (state.notes || []).length, idList(state.notes)
  ].join('|');
}

async function forceSyncNow(silent = false) {
  if (!state.supabaseClient || !state.currentUser) {
    if (!silent) {
      const msg = (state.lang === 'el')
        ? '☁️ Παρακαλώ συνδεθείτε πρώτα για συγχρονισμό στο Cloud.'
        : '☁️ Please log in first to sync to the Cloud.';
      if (typeof showSyncToast === 'function') {
        showSyncToast(msg, 3500);
      }
      if (typeof openSupabaseSettings === 'function') {
        openSupabaseSettings();
      }
    }
    return false;
  }

  if (_forceSyncInFlight) {
    return _forceSyncInFlight;
  }

  _forceSyncInFlight = (async () => {
    state.syncStatus = 'syncing';
    updateSyncStatusIndicator();

    // Snapshot before the sync mutates state (see the resume-freeze guard at the tail).
    const _sidecarSigBefore = _buildSidecarSignature();

    // Suppress realtime events for the duration of this sync
    suppressRealtimeFor(4000);

    try {
      const userId = state.currentUser.id;

      // Ensure active/refreshed session before proceeding
      let activeSession = null;
      if (typeof ensureAuthenticatedSession === 'function') {
        activeSession = await ensureAuthenticatedSession();
      } else if (typeof window !== 'undefined' && typeof window.ensureAuthenticatedSession === 'function') {
        activeSession = await window.ensureAuthenticatedSession();
      } else if (state.supabaseClient?.auth) {
        try { const r = await state.supabaseClient.auth.refreshSession(); activeSession = r?.data?.session; } catch (_) {}
      }

      // Dead session (rejected by the server, not a network problem): running the
      // sync unauthenticated cannot work. Send the user to sign-in instead; the
      // sign-in itself reloads cloud data and flushes the queue automatically.
      if (!activeSession && typeof window !== 'undefined' && typeof window.promptReloginIfSessionInvalid === 'function') {
        const needsLogin = await window.promptReloginIfSessionInvalid({ alreadyChecked: true, force: !silent });
        if (needsLogin) {
          state.syncStatus = 'error';
          updateSyncStatusIndicator();
          return false;
        }
      }

      // Auto-sync any stuck local transactions (e.g. from guest mode or legacy local_ items)
      await syncLocalTransactionsToCloud(userId, { silent: true });

      // Process offline sync queue (applies offline deletes/saves to cloud) before fetching
      await processSyncQueue({ skipReload: true });

      const partnerId = state.partnerProfile ? state.partnerProfile.id : null;
      const familyId = state.userProfile ? state.userProfile.family_id : null;

      let catsQuery = state.supabaseClient.from('categories').select('*');
      let accsQuery = state.supabaseClient.from('accounts').select('*');
      let tempsQuery = state.supabaseClient.from('recurring_templates').select('*');

      if (familyId && partnerId) {
        const filter = `family_id.eq.${familyId},user_id.eq.${userId},user_id.eq.${partnerId}`;
        catsQuery = catsQuery.or(filter);
        accsQuery = accsQuery.or(filter);
        tempsQuery = tempsQuery.or(filter);
      } else if (familyId) {
        const filter = `family_id.eq.${familyId},user_id.eq.${userId}`;
        catsQuery = catsQuery.or(filter);
        accsQuery = accsQuery.or(filter);
        tempsQuery = tempsQuery.or(filter);
      } else if (partnerId) {
        const filter = `user_id.eq.${userId},user_id.eq.${partnerId}`;
        catsQuery = catsQuery.or(filter);
        accsQuery = accsQuery.or(filter);
        tempsQuery = tempsQuery.or(filter);
      } else {
        catsQuery = catsQuery.eq('user_id', userId);
        accsQuery = accsQuery.eq('user_id', userId);
        tempsQuery = tempsQuery.eq('user_id', userId);
      }

      // 1. Fetch categories, accounts, recurring templates, and category tombstones.
      // Tombstones are fetched in parallel and treated as best-effort so an older
      // schema without sync_tombstones cannot break the full category reconcile.
      const categoryTombstonesPromise = fetchCategoryTombstones()
        .then(rows => ({ data: rows, error: null }))
        .catch(error => ({ data: [], error }));
      // Subcategory deletes from other devices (v2 rows only; see
      // dataIntegrityService SUBCATEGORY_TOMBSTONE_TABLE). Best-effort.
      const subcategoryTombstoneTable = (typeof window !== 'undefined' && window.SUBCATEGORY_TOMBSTONE_TABLE) || 'subcategories_v2';
      const subcategoryTombstonesPromise = fetchTombstonesForTable(subcategoryTombstoneTable)
        .then(rows => ({ data: rows, error: null }))
        .catch(error => ({ data: [], error }));
      const [catsRes, accsRes, tempsRes, catTombRes, subTombRes] = await promiseTimeout(
        Promise.all([
          catsQuery,
          accsQuery,
          tempsQuery.then(r => r, () => ({ data: [], error: null })),
          categoryTombstonesPromise,
          subcategoryTombstonesPromise
        ]),
        15000
      );

      if (catTombRes && catTombRes.error) {
        console.warn('[DataIntegrity] Category tombstone fetch warning:', catTombRes.error.message || catTombRes.error);
      }
      applyCategoryTombstones(catTombRes && catTombRes.data, catsRes && catsRes.data);
      if (subTombRes && Array.isArray(subTombRes.data) && subTombRes.data.length > 0) {
        const applySubTombFn = (typeof applySubcategoryTombstones === 'function')
          ? applySubcategoryTombstones
          : ((typeof window !== 'undefined' && typeof window.applySubcategoryTombstones === 'function') ? window.applySubcategoryTombstones : null);
        if (applySubTombFn) applySubTombFn(subTombRes.data);
      }

      if (!catsRes.error && catsRes.data) {
        const isCatDeletedFn = (typeof isCategoryDeleted === 'function')
          ? isCategoryDeleted
          : ((typeof window !== 'undefined' && typeof window.isCategoryDeleted === 'function')
            ? window.isCategoryDeleted
            : () => false);
        const getDelSubsFn = (typeof getDeletedSubcategoriesForCategory === 'function')
          ? getDeletedSubcategoriesForCategory
          : ((typeof window !== 'undefined' && typeof window.getDeletedSubcategoriesForCategory === 'function')
            ? window.getDeletedSubcategoriesForCategory
            : () => []);

        if (Array.isArray(catsRes.data) && catsRes.data.length > 0) {
          const syncQueue = (typeof getSyncQueue === 'function')
            ? getSyncQueue()
            : ((typeof window !== 'undefined' && typeof window.getSyncQueue === 'function') ? window.getSyncQueue() : []);
          const pendingDeleteCatIds = new Set(
            (Array.isArray(syncQueue) ? syncQueue : [])
              .filter(item => item && item.action === 'delete_category')
              .map(item => (item.payload && typeof item.payload === 'object') ? String(item.payload.id) : String(item.payload))
              .filter(Boolean)
          );
          const pendingDeleteCatNames = new Set(
            (Array.isArray(syncQueue) ? syncQueue : [])
              .filter(item => item && item.action === 'delete_category')
              .map(item => (item.payload && typeof item.payload === 'object' && item.payload.name) ? item.payload.name.trim().toLowerCase() : '')
              .filter(Boolean)
          );

          // DURABLE-DELETE RULE: a locally deleted category must stay deleted even while its
          // cloud row is still present (delete in flight / offline / RLS failure). Tombstones
          // are only cleared when the user explicitly re-creates the category.
          let activeCloudCats = catsRes.data.filter(c => {
            if (!c || !c.name || c.hidden) return false;
            if (isCatDeletedFn(c.id, c.name, c.type)) return false;
            if (c.id && pendingDeleteCatIds.has(String(c.id))) return false;
            if (c.name && pendingDeleteCatNames.has(c.name.trim().toLowerCase())) return false;
            return true;
          });

          // Name + type: a local income "X" must survive a cloud expense "X".
          const catIdentity = (c) => `${(c && c.type) || 'expense'}|${c && c.name ? c.name.trim().toLowerCase() : ''}`;
          const cloudNames = new Set(activeCloudCats.map(catIdentity));
          const localCustom = (state.categories || []).filter(c => {
            if (!c || !c.name || c.is_deleted) return false;
            if (isCatDeletedFn(c.id, c.name, c.type)) return false;
            return !cloudNames.has(catIdentity(c));
          });
          const carryFn = (typeof window !== 'undefined' && typeof window.carryOverLocalCategoryFields === 'function')
            ? window.carryOverLocalCategoryFields : null;
          if (carryFn) carryFn(activeCloudCats, state.categories);
          state.categories = [...activeCloudCats, ...localCustom];
          state.categories.forEach(cat => {
            if (!cat) return;
            const regDeleted = getDelSubsFn(cat.name);
            const existingDeleted = Array.isArray(cat.deleted_subcategories) ? cat.deleted_subcategories : [];
            cat.deleted_subcategories = Array.from(new Set([...existingDeleted, ...regDeleted]));
          });
          deduplicateCategories();
          uploadPendingLocalCategories(localCustom);
        } else {
          // Cloud categories empty (e.g. newly registered account) -> preserve local categories or seed with non-deleted defaults
          if (!state.categories || state.categories.length === 0) {
            state.categories = (typeof DEFAULT_CATEGORIES !== 'undefined' ? DEFAULT_CATEGORIES : [])
              .filter(c => !c || !isCatDeletedFn(c.id, c.name, c.type))
              .map(c => (c ? { ...c } : c));
          }
          // Seed defaults in Supabase in background for this new user
          // Only after a second look: see DataLoaderService.isReallyEmptyInCloud.
          const reallyEmptyFn = (typeof window !== 'undefined' && window.DataLoaderService) ? window.DataLoaderService.isReallyEmptyInCloud : null;
          const mayLackCategories = !!(state.currentUser && state.currentUser.id && state.categories.length > 0 && reallyEmptyFn);
          if (mayLackCategories && await reallyEmptyFn(state.supabaseClient, state.currentUser.id, 'categories')) {
            const now = new Date().toISOString();
            const catsToInsert = state.categories.filter(c => !isCatDeletedFn(c.id, c.name, c.type)).map(c => ({
              id: c.id || (typeof generateUUID === 'function' ? generateUUID() : crypto.randomUUID()),
              name: c.name,
              type: c.type || 'expense',
              icon: c.icon || 'fa-solid fa-shapes',
              color: c.color || '#78909c',
              user_id: state.currentUser.id,
              family_id: state.userProfile ? state.userProfile.family_id : null,
              created_at: c.created_at || now,
              updated_at: now
            }));
            if (catsToInsert.length > 0) {
              state.supabaseClient.from('categories').insert(catsToInsert).then(({ error }) => {
                if (error) console.warn('Background category seeding warning:', error);
              });
            }
          }
        }
        localStorage.setItem('offline_categories', JSON.stringify(state.categories));
      }
      if (!accsRes.error && accsRes.data) {
        state.accounts = accsRes.data;
        // The cloud rows carry no opening balance. Without it every later redraw
        // counted all savings ever recorded on top (safety runway 11.4 months instead of 5.6).
        if (typeof calculateInitialBalances === 'function') calculateInitialBalances();
        localStorage.setItem('offline_accounts', JSON.stringify(state.accounts));
      }
      if (tempsRes && tempsRes.data) {
        const cloudTemps = tempsRes.data.map(mapTemplateFromDb);
        state.recurringTemplates = mergeAndDeduplicateTemplates(cloudTemps, state.recurringTemplates);
        cleanDuplicateTemplates();
        localStorage.setItem('recurring_templates', JSON.stringify(state.recurringTemplates));
      }

      // 2. Fetch transactions — INCREMENTAL (fast) or FULL (fallback)
      // Incremental uses a composite cursor (updated_at, id) for lossless
      // keyset pagination. Full re-fetch remains the durable fallback and is
      // used on first run, after N days, or whenever the flag is off.
      let allTransactions = [];
      let usedIncremental = false;

      // Auto-detect incremental capability: if the migration has been applied
      // (transactions.updated_at exists), the probe enables the flag so rollout
      // is automatic. If the probe fails or the column is absent, the flag stays
      // off and we fall through to the durable full re-fetch.
      const incrementalReady = (await ensureIncrementalSyncCapability()) && !shouldFullSync();
      if (incrementalReady) {
        try {
          const cursors = getSyncCursors();
          const txCursor = getTableCursor(cursors, 'transactions');
          const tombCursor = getTableCursor(cursors, 'transactions_tombstones');

          const [txResult, tombResult] = await Promise.all([
            fetchIncrementalTransactions(txCursor),
            fetchIncrementalTombstones(tombCursor)
          ]);

          // Apply incremental changes into local state (upserts + deletions).
          applyIncrementalTransactions(txResult.rows, tombResult.rows);

          // Advance cursors to the last consumed row (composite cursor).
          const nextCursors = { ...cursors };
          nextCursors.transactions = txResult.nextCursor;
          nextCursors.transactions_tombstones = tombResult.nextCursor;
          saveSyncCursors(nextCursors);

          // Keep local pending transactions (never dropped).
          const localPending = getPendingLocalTransactions(state.transactions);
          allTransactions = mergeAndDeduplicateTransactions(state.transactions, localPending);
          usedIncremental = true;
        } catch (incErr) {
          // Any incremental failure → fall back to full re-fetch (data safety).
          console.warn('[IncrementalSync] incremental fetch failed, falling back to full sync:', incErr);
          usedIncremental = false;
        }
      }

      if (!usedIncremental) {
        // FULL re-fetch (existing behavior) — also establishes the cursor baseline.
        let page = 0;
        const pageSize = 1000;
        let hasMore = true;

        while (hasMore) {
          let transQuery = state.supabaseClient
            .from('transactions')
            .select('*')
            .eq('status', 'active')
            .order('date', { ascending: false })
            .order('id', { ascending: false })
            .range(page * pageSize, (page + 1) * pageSize - 1);

          // FIX: Use proper Supabase .or() syntax with individual conditions
          if (familyId && partnerId) {
            transQuery = transQuery.or(`family_id.eq.${familyId},user_id.eq.${userId},user_id.eq.${partnerId}`);
          } else if (familyId) {
            transQuery = transQuery.or(`family_id.eq.${familyId},user_id.eq.${userId}`);
          } else if (partnerId) {
            transQuery = transQuery.or(`user_id.eq.${userId},user_id.eq.${partnerId}`);
          } else {
            transQuery = transQuery.eq('user_id', userId);
          }

          const { data: pageData, error: pageErr } = await promiseTimeout(
            transQuery,
            15000
          );
          if (pageErr) throw pageErr;

          if (pageData && pageData.length > 0) {
            allTransactions = allTransactions.concat(pageData);
            page++;
            if (pageData.length < pageSize) hasMore = false;
          } else {
            hasMore = false;
          }
        }

        // Establish the incremental cursor baseline from the full fetch.
        const cursors = getSyncCursors();
        const nextCursors = { ...cursors };
        if (allTransactions.length > 0) {
          let maxTs = '';
          let maxId = '';
          for (let i = 0; i < allTransactions.length; i++) {
            const tx = allTransactions[i];
            const txTs = tx.updated_at || tx.created_at || '';
            if (txTs && (!maxTs || txTs > maxTs)) {
              maxTs = txTs;
              maxId = tx.id || '';
            }
          }
          nextCursors.transactions = maxTs ? { ts: maxTs, id: maxId } : { ts: new Date().toISOString(), id: '00000000-0000-0000-0000-000000000000' };
        } else {
          nextCursors.transactions = { ts: new Date(0).toISOString(), id: '00000000-0000-0000-0000-000000000000' };
        }
        saveSyncCursors(nextCursors);
        markFullSyncDone();
      }

      // DATA-INTEGRITY SELF-HEALING: The cloud is the source of truth for what is
      // active. Clean any stale local tombstone/trash entries that claim a
      // cloud-active transaction was permanently deleted.
      try {
        reconcileStaleTombstones(allTransactions);
      } catch (reconcileErr) {
        console.warn('[DataIntegrity] reconcileStaleTombstones failed in forceSyncNow:', reconcileErr);
      }

      // Auto-rescue & sync any local transactions missing in the cloud
      const missingSynced = await autoSyncMissingTransactionsToCloud(allTransactions, userId);
      if (missingSynced && missingSynced.length > 0) {
        allTransactions = [...allTransactions, ...missingSynced];
      }

      // 4. Keep local pending transactions
      const localPending = getPendingLocalTransactions(state.transactions);

      // 5. Update state
      const cachedForMerge = (JSON.parse(localStorage.getItem('offline_transactions') || '[]') || []);
      const updatedCloudIds = new Set(allTransactions.map(t => String(t.id)));
      let cachedMissingFromCloud = cachedForMerge.filter(t => !(t && t.id && updatedCloudIds.has(String(t.id))));
      // Defense-in-depth: never reintroduce a permanently-deleted transaction from the offline cache.
      const permanentlyDeletedSet = new Set(Array.from(collectPermanentlyDeletedTxIds()).map(id => String(id)));
      if (permanentlyDeletedSet.size > 0) {
        cachedMissingFromCloud = cachedMissingFromCloud.filter(t => !(t && t.id && permanentlyDeletedSet.has(String(t.id))));
      }
      if (cachedMissingFromCloud.length > 0 && typeof dropCachedRowsDeletedInCloud === 'function') {
        cachedMissingFromCloud = await dropCachedRowsDeletedInCloud(cachedMissingFromCloud);
      }
      const dedupedCombined = mergeAndDeduplicateTransactions(allTransactions, [...localPending, ...cachedMissingFromCloud]);
      dedupedCombined.sort(compareTransactions);

      // Snapshot IDs that existed BEFORE the sync to detect truly new entries
      const prevIdSet = new Set((state.transactions || []).map(t => String(t.id || '')));

      // === ANTI-FLICKER GUARD ===
      const newIds = dedupedCombined.map(t => t.id || '').join(',');
      const oldIds = (state.transactions || []).map(t => t.id || '').join(',');
      const dataChanged = newIds !== oldIds;

      state.transactions = dedupedCombined;
      cleanCrossLanguageRecurringDuplicates();
      processRecurringTemplates();
      cleanCrossLanguageRecurringDuplicates();

      // Recurring materialisation can append rows after the id comparison above,
      // so the "did anything change" check is re-evaluated once it has run.
      const txSetChanged = dataChanged || (state.transactions || []).length !== dedupedCombined.length;

      // Notify for newly synced partner/family transactions (if not initial cold load)
      notifyNewPartnerTransactions(prevIdSet, dedupedCombined);

      // ANTI-FREEZE: rewriting the offline cache means serialising EVERY transaction
      // (a multi-MB string on long histories) synchronously on the main thread. Only
      // do that when something actually changed; otherwise hand it to an idle slot so
      // a tap that is already queued gets served first.
      const persistOfflineTransactions = () => {
        try {
          localStorage.setItem('offline_transactions', JSON.stringify(state.transactions));
          if (state.currentUser && state.currentUser.id) {
            localStorage.setItem('offline_transactions_owner', state.currentUser.id);
          }
        } catch (e) { }
      };
      if (txSetChanged) {
        persistOfflineTransactions();
      } else if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(persistOfflineTransactions, { timeout: 3000 });
      } else {
        setTimeout(persistOfflineTransactions, 800);
      }

      // Sync notes, budgets & AI conversations. These are independent of each
      // other, so run them concurrently to cut total sync time (previously they
      // ran sequentially, adding each network round-trip's latency together).
      await Promise.all([
        syncNotes(),
        syncBudgets(),
        syncAdvisorConversations()
      ]);

      // 6. Check sync queue status
      const queueStr = localStorage.getItem('money_manager_sync_queue');
      if (queueStr) {
        try {
          const queue = JSON.parse(queueStr) || [];
          state.syncPendingCount = queue.length;
        } catch (e) { state.syncPendingCount = 0; }
      } else {
        state.syncPendingCount = 0;
      }

      state.lastSyncTime = Date.now();
      state.syncStatus = 'success';
      updateSyncStatusIndicator();

      // Update last sync time display in settings
      const lastSyncEl = document.getElementById('val_last_sync_time');
      if (lastSyncEl) {
        const d = new Date(state.lastSyncTime);
        lastSyncEl.textContent = d.toLocaleTimeString(state.lang === 'el' ? 'el-GR' : 'en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      }

      // ANTI-FREEZE (resume tap latency): the full updateUI() pass is what kept the
      // main thread busy and made the first tap after returning from the background
      // feel ignored for 1-2s. When the round-trip produced no changes (the normal
      // outcome after a short background trip) only the header / sync badge is
      // refreshed: the tab DOM is left untouched and the next tap re-renders from the
      // already-updated state, so nothing is ever shown stale for longer than a tap.
      const sidecarChanged = _sidecarSigBefore !== _buildSidecarSignature();
      if (txSetChanged || sidecarChanged) {
        calculateInitialBalances();
        pushNoTransition();
        updateUI();
        setTimeout(() => {
          popNoTransition();
        }, 1000);
      } else if (typeof updateHeaderAndSync === 'function') {
        updateHeaderAndSync();
      } else if (typeof window !== 'undefined' && typeof window.updateHeaderAndSync === 'function') {
        window.updateHeaderAndSync();
      }

      // Compute how many transactions are genuinely new
      const newCount = dedupedCombined.filter(t => !prevIdSet.has(String(t.id || ''))).length;
      if (!silent) {
        if (state.syncPendingCount > 0) {
          const hasValidCloudSession = !!(activeSession && activeSession.access_token) || !!(state.session && state.session.access_token);
          if (!hasValidCloudSession && typeof promptReauthForPendingSync === 'function') {
            promptReauthForPendingSync(state.syncPendingCount);
          } else {
            showSyncToast(state.lang === 'en'
              ? '⏳ ' + state.syncPendingCount + ' changes pending sync'
              : '⏳ ' + state.syncPendingCount + ' κινήσεις εκκρεμούν προς συγχρονισμό', 3000);
          }
        } else if (newCount > 0) {
          showSyncToast('✅ +' + newCount + ' ' + (state.lang === 'en' ? 'new transactions synced' : 'νέες κινήσεις συγχρονίστηκαν'), 3000);
        } else {
          showSyncToast('✅ ' + (state.lang === 'en' ? 'Everything is up to date' : 'Όλα είναι ενημερωμένα'), 2000);
        }
      }

      return true;
    } catch (e) {
      console.error('Force sync failed:', e);
      state.syncStatus = 'error';
      updateSyncStatusIndicator();
      if (!silent) {
        showSyncToast('❌ ' + (state.lang === 'en' ? 'Sync failed: ' : 'Αποτυχία συγχρονισμού: ') + (e.message || e), 4000);
      }
      return false;
    } finally {
      _forceSyncInFlight = null;
      suppressRealtimeFor(4000);
    }
  })();

  return _forceSyncInFlight;
}

function stopPartnerSyncPolling() {
  if (_partnerSyncInterval) {
    clearInterval(_partnerSyncInterval);
    _partnerSyncInterval = null;
  }
}

// Cross-script exports used by the data-integrity and sync-queue subsystems.
// This service is wrapped in an IIFE, so these must be attached explicitly to
// window for classic scripts to see them.
if (typeof window !== 'undefined') {
  window.fetchCategoryTombstones = fetchCategoryTombstones;
  window.applyCategoryTombstones = applyCategoryTombstones;
}

let _partnerSyncTicks = 0;
function startPartnerSyncPolling() {
  if (_partnerSyncInterval) clearInterval(_partnerSyncInterval);
  _partnerSyncTicks = 0;
  _partnerSyncInterval = setInterval(async () => {
    if (!state.supabaseClient || !state.currentUser || navigator.onLine === false) return;
    if (document.visibilityState === 'hidden') return;
    // Quiet partner sync: only runs if user is not currently interacting or submitting
    if (typeof _isSubmittingTransaction !== 'undefined' && _isSubmittingTransaction) return;
    if (typeof _isProcessingSyncQueue !== 'undefined' && _isProcessingSyncQueue) return;
    _partnerSyncTicks++;
    try {
      // Every 60s only new/changed transactions (tiny request); the full sync
      // (categories, accounts, templates…) every 10 minutes.
      if (_partnerSyncTicks % 10 === 0 && typeof forceSyncNow === 'function') {
        await forceSyncNow(true);
      } else {
        await catchUpTransactions('poll');
      }
    } catch (_) {}
  }, 60000);
}

  return {
    setupSupabaseRealtimeSubscription,
    stopSupabaseRealtimeSubscription,
    _scheduleRealtimeReconnect,
    _startRealtimeWatchdog,
    _startSyncQueueWorker,
    suppressRealtimeFor,
    handleRealtimeTransactionChange,
    handleRealtimeCategoryChange,
    updateSyncStatusIndicator,
    isIncrementalSyncEnabled,
    setIncrementalSyncEnabled,
    getSyncCursors,
    saveSyncCursors,
    getTableCursor,
    resetSyncCursors,
    shouldFullSync,
    markFullSyncDone,
    buildIncrementalScopeString,
    buildIncrementalFilter,
    applyIncrementalTransactions,
    fetchIncrementalTransactions,
    fetchIncrementalTombstones,
    fetchCategoryTombstones,
    fetchTombstonesForTable,
    applyCategoryTombstones,
    uploadPendingLocalCategories,
    writeSyncTombstones,
    ensureIncrementalSyncCapability,
    catchUpTransactions,
    forceSyncNow,
    startPartnerSyncPolling,
    stopPartnerSyncPolling,
    getChannel: function () { return _supabaseRealtimeChannel; },
    isForceSyncInFlight: function () { return !!_forceSyncInFlight; },
    _getChannelGeneration: function () { return _channelGeneration; },
    _getIsSettingUp: function () { return _isSettingUp; },
    _getReconnectAttempts: function () { return _reconnectAttempts; },
    resetRealtimeCircuitBreaker,
    _getCurrentChannelScope: function () { return _currentChannelScope; },
  };
}));
