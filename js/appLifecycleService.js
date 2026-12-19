/**
 * App Lifecycle & Resume Subsystem
 * Extracted from app.js (Phase 19D Architectural Modularization)
 * Handles app backgrounding state persistence, auto-lock check, resume recovery,
 * visibilitychange, and Capacitor app state listeners.
 */

(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AppLifecycleService = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const _RESUME_GUARD_MS = 1700;
  const _REALTIME_RESUME_GUARD_MS = 10000;
  // FOREGROUND SYNC SCHEDULING (resume tap latency) — see handleAppForegroundSync().
  // The sync is never fired 1.5s after the resume any more (that landed exactly on
  // the "I'm back, let me open Περισσότερα / Επισκόπηση" tap). It now waits for the
  // resume guard to expire AND for a quiet moment (no touch/scroll in the last
  // _FOREGROUND_SYNC_QUIET_MS), retrying every _FOREGROUND_SYNC_POLL_MS.
  const _FOREGROUND_SYNC_MIN_DELAY_MS = 2100;
  const _FOREGROUND_SYNC_QUIET_MS = 900;
  const _FOREGROUND_SYNC_POLL_MS = 700;
  const _FOREGROUND_SYNC_MAX_DEFER_MS = 12000;
  let _visibilitySyncTimer = null;
  let _resumeDebounceTimer = null;

  function saveCurrentUIStateToStorage() {
    try {
      if (typeof window !== 'undefined') {
        window._appIsBackgrounding = true;
      }
      const now = Date.now();
      if (typeof window !== 'undefined') {
        window._lastBackgroundTimestamp = now;
      }
      try {
        localStorage.setItem('app_background_timestamp', String(now));
      } catch (e) {}
      // Ensure last user activity is tracked
      if (typeof window !== 'undefined' && !window._lastUserActivity) {
        window._lastUserActivity = now;
      }
      // Blur any focused input so the keyboard doesn't re-appear on resume
      if (typeof document !== 'undefined' && document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA')) {
        document.activeElement.blur();
        // Instantly reset the CSS keyboard variable so the UI layout is correct for the background screenshot
        // and doesn't get stuck suspended in mid-air during the 600ms _appJustResumed resume guard on Android.
        document.documentElement.style.setProperty('--keyboard-height', '0px');
      }

      // 1. Scroll Position
      const scrollContainer = (typeof getActiveScrollContainer === 'function')
        ? getActiveScrollContainer()
        : (typeof window !== 'undefined' && typeof window.getActiveScrollContainer === 'function' ? window.getActiveScrollContainer() : null);
      if (scrollContainer) {
        localStorage.setItem('bg_scroll_top', scrollContainer.scrollTop);
      }

      // 2. Open Modals (Match any active overlay)
      if (typeof document !== 'undefined') {
        const activeModal = document.querySelector('.modal-overlay.active, .tx-modal-overlay.active, .profile-sheet-overlay.active');
        if (activeModal) {
          const modalId = activeModal.id;
          localStorage.setItem('bg_active_modal_id', modalId);

          const modalBody = activeModal.querySelector('.modal-body');
          if (modalBody) {
            localStorage.setItem('bg_modal_scroll_top', modalBody.scrollTop);
          }

          if (modalId === 'transaction-modal') {
            const txInput = document.getElementById('trans-id');
            const txId = txInput ? txInput.value : '';
            localStorage.setItem('bg_active_modal_tx_id', txId || '');
          } else {
            localStorage.removeItem('bg_active_modal_tx_id');
          }

          const appState = (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : {})) || {};
          if (modalId === 'stats-transactions-modal') {
            localStorage.setItem('bg_active_subcat_txs', JSON.stringify(appState.activeSubcategoryTransactions || []));
          } else {
            localStorage.removeItem('bg_active_subcat_txs');
          }
        }
      }
    } catch (e) {
      console.warn('[STATE] Failed to save UI state:', e);
    } finally {
      if (typeof window !== 'undefined') {
        window._appIsBackgrounding = false;
      }
    }
  }

  async function _refreshSessionIfNeeded() {
    const appState = (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : {})) || {};
    if (!appState.supabaseClient || !appState.currentUser) return;
    try {
      const { data, error } = await appState.supabaseClient.auth.getSession();
      if (error) {
        console.warn('[SYNC] Session refresh failed on resume:', error.message);
        return;
      }
      if (data && data.session) {
        const sessionUser = data.session.user;
        if (sessionUser && sessionUser.id && appState.currentUser.id !== sessionUser.id) {
          appState.currentUser = sessionUser;
        }
      }
    } catch (e) {
      console.warn('[SYNC] Session refresh threw on resume:', e);
    }
  }

  /**
   * ANTI-FREEZE (resume tap latency): the foreground sync ends with a full
   * updateUI() render pass that holds the main thread. Firing it 1.5s after the
   * resume meant a tap landing in that window (the natural "I'm back, let me open
   * Περισσότερα / Επισκόπηση" moment) was queued behind the network sync + render
   * and only opened 1-2s later, with no press feedback. The sync is now started at
   * the first quiet moment after the resume guard window and keeps being pushed
   * back while the user is touching/scrolling, so the first tap after returning is
   * served immediately.
   */
  function _isScreenBeingTouched() {
    if (typeof window === 'undefined') return false;
    // _lastUserActivity is fed by securityLockService on touchstart/pointerdown/
    // click/scroll/keydown, so it is a reliable "finger is on the screen" signal.
    const lastActivity = Number(window._lastUserActivity) || 0;
    return lastActivity > 0 && (Date.now() - lastActivity) < _FOREGROUND_SYNC_QUIET_MS;
  }

  function handleAppForegroundSync() {
    const appState = (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : {})) || {};
    if (!appState.currentUser || !appState.supabaseClient) return;

    if (_visibilitySyncTimer) clearTimeout(_visibilitySyncTimer);
    _visibilitySyncTimer = null;

    const timeSinceLastSync = Date.now() - (appState.lastSyncTime || 0);
    // Fresh enough already — nothing to do.
    if (timeSinceLastSync <= 2000) return;

    const scheduledAt = Date.now();

    const runForegroundSync = async () => {
      await _refreshSessionIfNeeded();
      const pushNoTrans = (typeof pushNoTransition === 'function')
        ? pushNoTransition
        : (typeof window !== 'undefined' && typeof window.pushNoTransition === 'function' ? window.pushNoTransition : () => {});
      const popNoTrans = (typeof popNoTransition === 'function')
        ? popNoTransition
        : (typeof window !== 'undefined' && typeof window.popNoTransition === 'function' ? window.popNoTransition : () => {});

      pushNoTrans();
      const _syncGuardTimer = setTimeout(() => { popNoTrans(); }, 6000);
      try {
        if (typeof forceSyncNow === 'function') {
          await forceSyncNow(true);
        } else if (typeof window !== 'undefined' && typeof window.forceSyncNow === 'function') {
          await window.forceSyncNow(true);
        }
        if (typeof window !== 'undefined' && window.OpenBankingService && typeof window.OpenBankingService.maybeAutoSyncBankTransactions === 'function') {
          window.OpenBankingService.maybeAutoSyncBankTransactions().catch(() => {});
        }
      } finally {
        clearTimeout(_syncGuardTimer);
        setTimeout(() => { popNoTrans(); }, 500);
      }
    };

    const startWhenQuiet = () => {
      _visibilitySyncTimer = null;
      const deferredFor = Date.now() - scheduledAt;
      // Never start the heavy sync under the user's finger: retry until the screen
      // has been idle for _FOREGROUND_SYNC_QUIET_MS (with a hard cap so a user who
      // keeps scrolling still gets fresh data eventually).
      if (_isScreenBeingTouched() && deferredFor < _FOREGROUND_SYNC_MAX_DEFER_MS) {
        _visibilitySyncTimer = setTimeout(startWhenQuiet, _FOREGROUND_SYNC_POLL_MS);
        return;
      }
      _visibilitySyncTimer = setTimeout(() => {
        _visibilitySyncTimer = null;
        runForegroundSync();
      }, 0);
    };

    _visibilitySyncTimer = setTimeout(startWhenQuiet, _FOREGROUND_SYNC_MIN_DELAY_MS);
  }

  function _handleAppResumed() {
    // Left and came back while the app was still loading: nothing to resume yet,
    // the normal start-up is on its way.
    if (typeof document !== 'undefined' && !document.body) return;

    // FIX (duplicate resume work): Android fires BOTH visibilitychange and the
    // Capacitor appStateChange for a single resume. Everything below is expensive
    // (auto-lock check, modal restore, a fresh realtime WebSocket, the deferred
    // full sync), so the whole handler — not only its tail — runs once per resume
    // cycle. The 800ms window is far shorter than any real background trip.
    if (_resumeDebounceTimer) return;
    _resumeDebounceTimer = setTimeout(() => { _resumeDebounceTimer = null; }, 800);

    // AUTO-LOCK: Check if the app should lock on resume based on user's auto-lock settings.
    try {
      const autoLockSetting = localStorage.getItem('settings_auto_lock_delay') || 'disabled';
      if (autoLockSetting !== 'disabled') {
        const savedPin = localStorage.getItem('app_pin');
        const validPin = savedPin && savedPin.length === 4;
        if (validPin) {
          const lockFn = typeof showLockScreen === 'function'
            ? showLockScreen
            : (typeof window !== 'undefined' && typeof window.showLockScreen === 'function' ? window.showLockScreen : null);

          if (autoLockSetting === 'immediate' || autoLockSetting === '0') {
            if (lockFn) lockFn();
          } else {
            const delayMs = (typeof window !== 'undefined' && typeof window._getAutoLockDelayMs === 'function')
              ? window._getAutoLockDelayMs()
              : (parseInt(autoLockSetting, 10) * 60 * 1000);
            if (delayMs > 0) {
              const storedActivity = Number(localStorage.getItem('last_user_activity_timestamp')) || 0;
              const lastActivity = storedActivity || (typeof window !== 'undefined' ? window._lastUserActivity : 0) || Date.now();
              const elapsed = Date.now() - lastActivity;
              if (elapsed >= delayMs) {
                if (lockFn) lockFn();
              } else {
                if (typeof window !== 'undefined' && typeof window._resetAutoLockTimer === 'function') {
                  window._resetAutoLockTimer();
                }
              }
            }
          }
        }
      }
    } catch (e) {
      console.warn('[AUTO-LOCK] Resume check failed:', e);
    }

    if (typeof document !== 'undefined') {
      document.body.classList.add('no-transitions');
      setTimeout(() => {
        document.body.classList.remove('no-transitions');
      }, _RESUME_GUARD_MS);
    }

    const _isNativeAndroid = typeof window !== 'undefined' && !!(window.Capacitor &&
      window.Capacitor.isNativePlatform &&
      window.Capacitor.isNativePlatform());
    const _isWebMode = typeof document !== 'undefined' && document.documentElement.classList.contains('web-mode');
    if (!_isNativeAndroid && !_isWebMode && typeof window !== 'undefined' && typeof window.showResumeOverlay === 'function') {
      window.showResumeOverlay();
    }

    if (_isNativeAndroid && typeof window !== 'undefined') {
      window._contentPaintNotified = false;
      if (typeof _notifyNativeContentPainted === 'function') {
        _notifyNativeContentPainted();
      } else if (typeof window._notifyNativeContentPainted === 'function') {
        window._notifyNativeContentPainted();
      }
    }

    if (typeof window !== 'undefined') {
      window._appJustResumed = true;
      setTimeout(() => { window._appJustResumed = false; }, _RESUME_GUARD_MS);
      window._lastResumeTimestamp = Date.now();
    }

    const pushNoTrans = (typeof pushNoTransition === 'function')
      ? pushNoTransition
      : (typeof window !== 'undefined' && typeof window.pushNoTransition === 'function' ? window.pushNoTransition : () => {});
    const popNoTrans = (typeof popNoTransition === 'function')
      ? popNoTransition
      : (typeof window !== 'undefined' && typeof window.popNoTransition === 'function' ? window.popNoTransition : () => {});

    pushNoTrans();
    setTimeout(() => {
      popNoTrans();
    }, _RESUME_GUARD_MS);

    if (typeof window !== 'undefined' && typeof window._updateViewportHeight === 'function') {
      window._updateViewportHeight(true);
    }

    // Restore modals that were open before backgrounding.
    if (typeof document !== 'undefined') {
      const savedModalId = localStorage.getItem('bg_active_modal_id');
      const savedEl = savedModalId ? document.getElementById(savedModalId) : null;
      const needsRestore = savedEl && !savedEl.classList.contains('active');
      if (needsRestore && typeof window !== 'undefined' && typeof window.restoreActiveModalsWithoutTransition === 'function') {
        window.restoreActiveModalsWithoutTransition();
      }
    }

    if (typeof resetRealtimeCircuitBreaker === 'function') {
      resetRealtimeCircuitBreaker();
    } else if (typeof window !== 'undefined' && typeof window.resetRealtimeCircuitBreaker === 'function') {
      window.resetRealtimeCircuitBreaker();
    }

    if (typeof setupSupabaseRealtimeSubscription === 'function') {
      setupSupabaseRealtimeSubscription();
    } else if (typeof window !== 'undefined' && typeof window.setupSupabaseRealtimeSubscription === 'function') {
      window.setupSupabaseRealtimeSubscription();
    }

    // New transactions first (light request), so what a partner or auto-record
    // added while the app was in the background shows without a manual refresh.
    const catchUp = (typeof catchUpTransactions === 'function') ? catchUpTransactions
      : (typeof window !== 'undefined' && typeof window.catchUpTransactions === 'function' ? window.catchUpTransactions : null);
    if (catchUp) { try { catchUp('resume'); } catch (_) { } }

    handleAppForegroundSync();
  }

  function _handleAppBackgrounded() {
    saveCurrentUIStateToStorage();
    if (typeof stopSupabaseRealtimeSubscription === 'function') {
      stopSupabaseRealtimeSubscription();
    } else if (typeof window !== 'undefined' && typeof window.stopSupabaseRealtimeSubscription === 'function') {
      window.stopSupabaseRealtimeSubscription();
    }
  }

  function initLifecycleListeners() {
    if (typeof document === 'undefined') return;

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        _handleAppResumed();
      } else if (document.visibilityState === 'hidden') {
        _handleAppBackgrounded();
      }
    });

    if (typeof window !== 'undefined' && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
      try {
        const App = window.Capacitor.Plugins.App;
        if (App && typeof App.addListener === 'function') {
          App.addListener('appStateChange', (appState) => {
            if (appState.isActive) {
              _handleAppResumed();
            } else {
              _handleAppBackgrounded();
            }
          });
        }
      } catch (e) {
        console.warn('[Capacitor] Failed to register appStateChange listener:', e);
      }
    }

    document.addEventListener('DOMContentLoaded', () => {
      setTimeout(() => {
        const appState = (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : {})) || {};
        if (appState.currentUser) {
          if (typeof startPartnerSyncPolling === 'function') startPartnerSyncPolling();
          else if (typeof window !== 'undefined' && typeof window.startPartnerSyncPolling === 'function') window.startPartnerSyncPolling();

          if (typeof setupSupabaseRealtimeSubscription === 'function') setupSupabaseRealtimeSubscription();
          else if (typeof window !== 'undefined' && typeof window.setupSupabaseRealtimeSubscription === 'function') window.setupSupabaseRealtimeSubscription();

          if (typeof processSyncQueue === 'function') processSyncQueue({ skipReload: true });
          else if (typeof window !== 'undefined' && typeof window.processSyncQueue === 'function') window.processSyncQueue({ skipReload: true });
        }
      }, 5000);
    });
  }

  // Auto-register listeners in browser environment
  if (typeof window !== 'undefined') {
    initLifecycleListeners();
  }

  return {
    saveCurrentUIStateToStorage,
    _handleAppBackgrounded,
    _refreshSessionIfNeeded,
    handleAppForegroundSync,
    _handleAppResumed,
    initLifecycleListeners,
    getResumeGuardMs: () => _RESUME_GUARD_MS,
    getRealtimeResumeGuardMs: () => _REALTIME_RESUME_GUARD_MS
  };
}));
