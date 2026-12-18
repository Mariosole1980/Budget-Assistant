/* ============================================================ */
/* BUDGET ASSISTANT — DESKTOP WEB UI (web-ui.js)                 */
/* ============================================================ */
/* Desktop/PWA UI layer for the WEB version only.                */
/*                                                               */
/* SAFETY: All entry points are guarded by `html.web-mode` so    */
/* the Android/iOS native app (Capacitor) is NEVER affected.     */
/* `html.web-mode` is added by index.html only when NOT running  */
/* inside Capacitor.                                             */
/*                                                               */
/* This file is loaded with `defer` AFTER app.js (see index.html) */
/* and is invoked by a single hook line at the end of initApp(). */
/* ============================================================ */

(function () {
    'use strict';

    // Guard: only run on the web (non-native) platform.
    function isWebMode() {
        return document.documentElement && document.documentElement.classList.contains('web-mode');
    }

    // Localize the dynamically-injected "New Transaction" buttons using the
    // fab_add_transaction translation key (kept in sync with the current lang).
    function localizeAddButton(btn) {
        var span = btn.querySelector('span[data-i18n="fab_add_transaction"]');
        if (!span) return;
        var lang = (window.state && window.state.lang) || 'el';
        var dict = (window.TRANSLATIONS && window.TRANSLATIONS[lang]) || {};
        span.textContent = dict.fab_add_transaction || (lang === 'en' ? 'Add Transaction' : 'Προσθήκη Συναλλαγής');
    }

    var TAB_TITLES = {
        'trans': {
            icon: 'fa-receipt',
            el: 'Κινήσεις',
            en: 'Transactions'
        },
        'stats': {
            icon: 'fa-chart-pie',
            el: 'Στατιστικά & Ανάλυση',
            en: 'Statistics & Analytics'
        },
        'accounts': {
            icon: 'fa-chart-line',
            el: 'Επισκόπηση',
            en: 'Overview'
        },
        'more': {
            icon: 'fa-sliders',
            el: 'Περισσότερα & Ρυθμίσεις',
            en: 'More & Settings'
        }
    };

    var LOGO_IMG_HTML = '<img src="logo-mark.png" id="header-wallet-icon" class="header-app-logo" alt="Budget Assistant Logo">';

    function updateDesktopTopbarTitle(tabKey) {
        if (!isWebMode()) return;
        var tab = tabKey || (window.state && window.state.activeTab) || 'trans';
        var info = TAB_TITLES[tab] || TAB_TITLES['trans'];
        var lang = (window.state && window.state.lang) || 'el';
        var text = info[lang] || info['el'];

        var heading = document.getElementById('app-heading-title');
        if (heading) {
            if (window.innerWidth >= 768) {
                heading.innerHTML =
                    '<div class="desktop-header-title-badge" data-tab="' + tab + '">' +
                    (function () { var sv = document.querySelector('#tab-nav-' + tab + ' svg'); return sv ? sv.outerHTML : '<i class="fa-solid ' + info.icon + '"></i>'; })() +
                    '</div>' +
                    '<span class="desktop-header-title-text">' + text + '</span>';
            } else {
                heading.innerHTML =
                    LOGO_IMG_HTML +
                    '<span class="header-title-text">Budget Assistant</span>';
            }
        }
    }

    // ------------------------------------------------------------
    // Step 2: Desktop sidebar brand header & User Profile Card
    // ------------------------------------------------------------
    function initDesktopSidebar() {
        var nav = document.querySelector('.bottom-nav');
        if (!nav) return;

        // Avoid double-injection
        if (nav.querySelector('.desktop-sidebar-brand')) return;

        // Brand header (logo + app name + desktop badge)
        var brand = document.createElement('div');
        brand.className = 'desktop-sidebar-brand';
        brand.innerHTML =
            '<div class="desktop-brand-logo">' +
            LOGO_IMG_HTML +
            '</div>' +
            '<div class="desktop-brand-text">' +
            '  <span class="desktop-brand-name">Budget Assistant</span>' +
            '  <span class="desktop-brand-badge">' + ((window.state && window.state.lang === 'en') ? 'Web version' : 'Έκδοση web') + '</span>' +
            '</div>';
        nav.insertBefore(brand, nav.firstChild);

        // Sidebar User Profile widget at bottom
        var userCard = document.createElement('div');
        userCard.className = 'desktop-sidebar-user-card';
        userCard.setAttribute('title', ((window.state && window.state.lang) === 'en') ? 'Profile & Settings' : 'Προφίλ & Ρυθμίσεις');
        userCard.innerHTML =
            '<div class="desktop-user-avatar" id="desktop-sidebar-avatar">' +
            '  <i class="fa-solid fa-user"></i>' +
            '</div>' +
            '<div class="desktop-user-info">' +
            '  <span class="desktop-user-name" id="desktop-sidebar-name">Mario</span>' +
            '  <span class="desktop-user-status" id="desktop-sidebar-status"><i class="fa-solid fa-crown" style="color:#ffc107;font-size:10px;"></i> Premium</span>' +
            '</div>' +
            '<i class="fa-solid fa-chevron-right desktop-user-chevron"></i>';

        userCard.addEventListener('click', function () {
            if (window.state && (window.state.guestMode || !window.state.currentUser)) {
                if (typeof window.showAuthOverlay === 'function') {
                    window.showAuthOverlay();
                    return;
                }
            }
            if (typeof window.openProfileSettingsModal === 'function') {
                window.openProfileSettingsModal();
            } else if (typeof window.switchTab === 'function') {
                window.switchTab('more');
            }
        });

        nav.appendChild(userCard);
        // Sign out (web): goes to the landing page.
        var outBtn = document.createElement('button');
        outBtn.type = 'button';
        outBtn.id = 'desktop-sidebar-logout';
        outBtn.className = 'desktop-sidebar-logout';
        outBtn.innerHTML = '<i class="fa-solid fa-right-from-bracket"></i><span>' + ((window.state && window.state.lang === 'en') ? 'Sign out' : 'Αποσύνδεση') + '</span>';
        outBtn.addEventListener('click', function () {
            if (typeof window.handleLogout === 'function') window.handleLogout();
        });
        // (the visible sign-out now sits in the user card; see initWebShell)
        updateDesktopSidebarUser();
    }

    function updateDesktopSidebarUser() {
        if (!isWebMode()) return;
        var nameEl = document.getElementById('desktop-sidebar-name');
        var avatarEl = document.getElementById('desktop-sidebar-avatar');
        var statusEl = document.getElementById('desktop-sidebar-status');

        var state = window.state || {};
        var user = state.currentUser;
        var isPrem = (typeof window.isPremium === 'function') ? window.isPremium() : true;

        if (nameEl) {
            var profileName = (state.userProfile && (state.userProfile.display_name || state.userProfile.name)) ||
                              localStorage.getItem('profile_name') ||
                              (user ? (user.user_metadata && user.user_metadata.full_name) : null);
            if (!profileName && user && user.email) {
                profileName = user.email.split('@')[0];
            }
            nameEl.textContent = profileName || (state.lang === 'en' ? 'Guest' : 'Επισκέπτης');
        }

        if (avatarEl) {
            var avatarUrl = localStorage.getItem('profile_avatar_url') || (state.userProfile && state.userProfile.avatar_url);
            if (avatarUrl) {
                avatarEl.innerHTML = '<img src="' + avatarUrl + '" alt="Avatar" style="width:100%;height:100%;border-radius:50%;object-fit:cover;">';
            } else {
                var nm = (nameEl && nameEl.textContent) ? nameEl.textContent.trim() : '';
                var parts = nm.split(/\s+/).filter(Boolean);
                var ini = parts.length > 1 ? (parts[0].charAt(0) + parts[1].charAt(0)) : nm.slice(0, 2);
                avatarEl.textContent = (ini || '?').toUpperCase();
            }
        }

        var cardOut = document.querySelector('.desktop-user-logout');
        if (cardOut) cardOut.style.display = (user && !state.guestMode) ? '' : 'none';
        var outBtn = document.getElementById('desktop-sidebar-logout');
        if (outBtn) {
            outBtn.style.display = (user && !state.guestMode) ? '' : 'none';
            var outTxt = outBtn.querySelector('span');
            if (outTxt) outTxt.textContent = state.lang === 'en' ? 'Sign out' : 'Αποσύνδεση';
        }

        if (statusEl) {
            var hasFamily = Boolean(state.familyGroup || (state.userProfile && state.userProfile.family_id) || (user && user.family_id));
            var currentMode = state.activeAccountMode || (hasFamily ? 'family' : 'personal');
            var isFamilyActive = (currentMode === 'family' && hasFamily);
            var planLabel = isPrem ? 'PRO' : 'Free';
            var scopeLabel = isFamilyActive ? (state.lang === 'en' ? 'Family' : 'Οικογένεια') : (state.lang === 'en' ? 'Personal' : 'Ατομικό');
            statusEl.textContent = planLabel + ' · ' + scopeLabel;
        }
    }
    window.updateDesktopSidebarUser = updateDesktopSidebarUser;

    // ------------------------------------------------------------
    // Step 2: Desktop topbar (Dynamic Breadcrumb, Search, Add Button)
    // ------------------------------------------------------------
    function initDesktopTopbar() {
        var header = document.querySelector('.app-header');
        if (!header) return;

        // Set initial dynamic section title
        updateDesktopTopbarTitle(window.state && window.state.activeTab);

        var actions = header.querySelector('.header-actions');
        if (!actions) return;

        // Desktop Global Search Trigger Chip
        if (!header.querySelector('.desktop-topbar-search')) {
            var searchChip = document.createElement('button');
            searchChip.type = 'button';
            searchChip.className = 'desktop-topbar-search';
            searchChip.innerHTML =
                '<i class="fa-solid fa-magnifying-glass"></i>' +
                '<span data-i18n="search_placeholder">' + (window.state && window.state.lang === 'en' ? 'Search in expenses, accounts or dates...' : 'Αναζήτηση σε έξοδα, λογαριασμούς ή ημερομηνία...') + '</span>' +
                '<kbd>/</kbd>';
            searchChip.addEventListener('click', function () {
                if (typeof window.openSearchOverlay === 'function') {
                    window.openSearchOverlay();
                }
            });
            actions.insertBefore(searchChip, actions.firstChild);
        }

        // Single Primary "New Transaction" Button in Header
        if (!header.querySelector('.desktop-topbar-add')) {
            var addBtn = document.createElement('button');
            addBtn.type = 'button';
            addBtn.className = 'desktop-topbar-add';
            addBtn.innerHTML = '<i class="fa-solid fa-plus"></i> <span data-i18n="fab_add_transaction">' + (window.state && window.state.lang === 'en' ? 'Add Transaction' : 'Προσθήκη Συναλλαγής') + '</span>';
            addBtn.addEventListener('click', function () {
                if (typeof window.openAddTransactionModal === 'function') {
                    window.openAddTransactionModal();
                }
            });
            actions.insertBefore(addBtn, actions.firstChild.nextSibling);
            localizeAddButton(addBtn);
        }

        // Quick Notepad: lives in the sidebar ('Εργαλεία') now.
        if (false) {
            var noteBtn = document.createElement('button');
            noteBtn.type = 'button';
            noteBtn.className = 'icon-btn desktop-topbar-note';
            noteBtn.setAttribute('title', window.state && window.state.lang === 'en' ? 'Notepad & Reminders' : 'Σημειωματάριο & Υπενθυμίσεις');
            noteBtn.innerHTML = '<i class="fa-solid fa-note-sticky"></i>';
            noteBtn.addEventListener('click', function () {
                if (typeof window.openNotesManagerModal === 'function') {
                    window.openNotesManagerModal();
                }
            });
            actions.appendChild(noteBtn);
        }
    }

    // ------------------------------------------------------------
    // Step 3: Keyboard shortcuts (desktop only).
    //   N        → New transaction
    //   Escape   → Close any open modal / sheet
    //   /        → Focus global search
    //   ← / →    → Navigate between tabs
    // ------------------------------------------------------------
    function initKeyboardShortcuts() {
        if (document.documentElement.classList.contains('desktop-shortcuts-ready')) return;
        document.documentElement.classList.add('desktop-shortcuts-ready');

        var TAB_ORDER = ['trans', 'stats', 'accounts', 'more'];

        function isTypingTarget(e) {
            var t = e.target;
            if (!t) return false;
            var tag = t.tagName;
            return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
                t.isContentEditable === true;
        }

        document.addEventListener('keydown', function (e) {
            if (!isWebMode()) return;

            if (isTypingTarget(e) && e.key !== 'Escape') return;

            // N → New transaction
            if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                if (typeof window.openAddTransactionModal === 'function') {
                    window.openAddTransactionModal();
                }
                return;
            }

            // Escape → close modals / sheets
            if (e.key === 'Escape') {
                if (typeof window.forceCloseAllModals === 'function') {
                    window.forceCloseAllModals();
                }
                return;
            }

            // / → open search
            if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                if (typeof window.openSearchOverlay === 'function') {
                    window.openSearchOverlay();
                }
                return;
            }

            // ← / → → tab navigation
            if (isTypingTarget(e)) return;
            if (e.altKey || e.ctrlKey || e.metaKey) return;

            var currentIdx = TAB_ORDER.indexOf(window.state && window.state.activeTab);
            if (currentIdx === -1) return;

            if (e.key === 'ArrowRight') {
                var next = TAB_ORDER[(currentIdx + 1) % TAB_ORDER.length];
                if (typeof window.switchTab === 'function') {
                    e.preventDefault();
                    window.switchTab(next);
                }
            } else if (e.key === 'ArrowLeft') {
                var prev = TAB_ORDER[(currentIdx - 1 + TAB_ORDER.length) % TAB_ORDER.length];
                if (typeof window.switchTab === 'function') {
                    e.preventDefault();
                    window.switchTab(prev);
                }
            }
        });
    }

    // ------------------------------------------------------------
    // Hook into switchTab to update the topbar title & sidebar
    // ------------------------------------------------------------
    function initTabSwitchHook() {
        if (window.__desktopTabSwitchHooked) return;
        window.__desktopTabSwitchHooked = true;

        var origSwitchTab = window.switchTab;
        if (typeof origSwitchTab === 'function') {
            window.switchTab = function (tab, instant) {
                var res = origSwitchTab(tab, instant);
                if (isWebMode()) {
                    updateDesktopTopbarTitle(tab);
                    updateDesktopSidebarUser();
                }
                return res;
            };
        }
    }

    // ------------------------------------------------------------
    // Stats Summary (desktop-only).
    // ------------------------------------------------------------
    function sumCurrencySymbol() {
        var code = (typeof window.getDisplayCurrency === 'function')
            ? window.getDisplayCurrency()
            : 'EUR';
        var map = { 'EUR': '€', 'USD': '$', 'GBP': '£', 'JPY': '¥', 'CHF': 'CHF' };
        return map[code] || (code || '€');
    }

    function sumFmt(val) {
        if (typeof window.formatCurrency === 'function') {
            return window.formatCurrency(val);
        }
        return (parseFloat(val) || 0).toFixed(2);
    }

    function sumMonthKey(date) {
        var d = date ? new Date(date) : new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    }

    function sumSetText(id, text) {
        var el = document.getElementById(id);
        if (el) el.textContent = text;
    }

    function renderStatsSummary() {
        var summary = document.getElementById('stats-summary');
        if (!summary) return;

        var state = window.state || {};
        var transactions = (typeof window.getActiveTransactions === 'function')
            ? window.getActiveTransactions()
            : (state.transactions || []);
        var accounts = state.accounts || [];
        var symbol = sumCurrencySymbol();

        // Net worth
        var netWorth = 0;
        if (typeof window.computeNetWorth === 'function') {
            netWorth = window.computeNetWorth();
        } else {
            accounts.forEach(function (a) {
                netWorth += (parseFloat(a.balance) || 0);
            });
        }
        sumSetText('sum-net-worth', symbol + ' ' + sumFmt(netWorth));
        sumSetText('sum-net-worth-sub', accounts.length + ' ' + (state.lang === 'en' ? 'accounts' : 'λογαριασμοί'));

        // Income / Expense / Savings
        var now = new Date();
        var curKey = sumMonthKey(now);
        var monthIncome = 0, monthExpense = 0;
        transactions.forEach(function (t) {
            var key = sumMonthKey(t.date);
            if (key !== curKey) return;
            var amt = 0;
            if (typeof window.CurrencyService !== 'undefined' && window.CurrencyService.toBase) {
                amt = window.CurrencyService.toBase(t) || 0;
            } else {
                amt = parseFloat(t.amount) || 0;
            }
            if (t.type === 'income') monthIncome += amt;
            else if (t.type === 'expense') monthExpense += amt;
        });
        var monthSavings = monthIncome - monthExpense;

        sumSetText('sum-month-income', symbol + ' ' + sumFmt(monthIncome));
        sumSetText('sum-month-expense', symbol + ' ' + sumFmt(monthExpense));
        sumSetText('sum-month-savings', symbol + ' ' + sumFmt(monthSavings));

        var monthName = (state.lang === 'en')
            ? now.toLocaleDateString('en-US', { month: 'long' })
            : now.toLocaleDateString('el-GR', { month: 'long' });
        sumSetText('sum-month-income-sub', monthName);
        sumSetText('sum-month-expense-sub', monthName);
        sumSetText('sum-month-savings-sub', monthName);

        // Recent transactions (last 6)
        var recent = transactions.slice().sort(function (a, b) {
            var ta = (typeof window.getTransactionTime === 'function') ? window.getTransactionTime(a) : 0;
            var tb = (typeof window.getTransactionTime === 'function') ? window.getTransactionTime(b) : 0;
            return tb - ta;
        }).slice(0, 6);
        renderSummaryRecent(recent, symbol);
    }

    function renderSummaryRecent(recent, symbol) {
        var container = document.getElementById('sum-recent-list');
        if (!container) return;
        if (!recent.length) {
            container.innerHTML = '<div class="stats-summary-empty">' +
                (window.state && window.state.lang === 'en' ? 'No transactions yet.' : 'Δεν υπάρχουν ακόμη κινήσεις.') +
                '</div>';
            return;
        }
        var html = '';
        recent.forEach(function (t) {
            var cat = (typeof window.getCategoryInfo === 'function')
                ? window.getCategoryInfo(t.category, t.type)
                : { icon: '💸', color: '#78909c' };
            var icon = cat.icon || '💸';
            var color = cat.color || '#78909c';
            var catName = (typeof window.getCategoryDisplayName === 'function')
                ? window.getCategoryDisplayName(t.category)
                : (t.category || '');
            var amt = 0;
            if (typeof window.CurrencyService !== 'undefined' && window.CurrencyService.toBase) {
                amt = window.CurrencyService.toBase(t) || 0;
            } else {
                amt = parseFloat(t.amount) || 0;
            }
            var sign = (t.type === 'income') ? '+' : (t.type === 'expense' ? '-' : '');
            var cls = (t.type === 'income') ? 'sum-income' : (t.type === 'expense' ? 'sum-expense' : 'sum-transfer');
            var dateStr = '';
            if (t.date) {
                var d = new Date(t.date);
                dateStr = (window.state && window.state.lang === 'en')
                    ? d.toLocaleDateString('en-US', { day: 'numeric', month: 'short' })
                    : d.toLocaleDateString('el-GR', { day: 'numeric', month: 'short' });
            }
            html +=
                '<div class="stats-summary-recent-item">' +
                '  <div class="stats-summary-recent-icon" style="background:' + color + '22;color:' + color + ';">' + icon + '</div>' +
                '  <div class="stats-summary-recent-info">' +
                '    <div class="stats-summary-recent-name">' + escapeHtml(catName || (t.note || '—')) + '</div>' +
                '    <div class="stats-summary-recent-date">' + escapeHtml(dateStr) + '</div>' +
                '  </div>' +
                '  <div class="stats-summary-recent-amount ' + cls + '">' + sign + symbol + ' ' + sumFmt(amt) + '</div>' +
                '</div>';
        });
        container.innerHTML = html;
    }

    function initStatsSummaryHook() {
        if (window.__desktopStatsSummaryHooked) return;
        window.__desktopStatsSummaryHooked = true;

        var original = window.renderStatsTab;
        if (typeof original !== 'function') return;

        window.renderStatsTab = function (skipChart) {
            var result = original(skipChart);
            if (isWebMode()) {
                try {
                    renderStatsSummary();
                } catch (e) {
                    console.error('[DesktopUI] renderStatsSummary failed:', e);
                }
            }
            return result;
        };
    }

    // ------------------------------------------------------------
    // Main entry point — called from app.js initApp() hook.
    // ------------------------------------------------------------
    // ------------------------------------------------------------
    // Web shell: profile menu (Settings, Website, Help, Sign out),
    // sidebar tools (Assistant, Notepad) and a visible sign-out.
    // ------------------------------------------------------------
    function wL(el, en) { return (window.state && window.state.lang === 'en') ? en : el; }
    var WSVG = {
        ai: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.7 4.7 1.8-4.7 1.8L12 16l-1.8-4.7-4.7-1.8 4.7-1.8z"/><path d="M19 15l.8 2.2 2.2.8-2.2.8L19 21l-.8-2.2-2.2-.8 2.2-.8z"/></svg>',
        note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>',
        out: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v9"/><path d="M6.4 7.4a8 8 0 1 0 11.2 0"/></svg>',
        gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg>',
        site: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
        help: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01"/></svg>'
    };

    function goWebsite() {
        try { sessionStorage.removeItem('ba_from_site'); } catch (e) { }
        window.location.href = '/?landing=1';
    }

    function closeProfileMenu() {
        var m = document.getElementById('web-profile-menu');
        if (m) m.parentNode.removeChild(m);
        document.removeEventListener('mousedown', onMenuOutside, true);
        document.removeEventListener('keydown', onMenuKey, true);
    }
    function onMenuOutside(e) {
        var m = document.getElementById('web-profile-menu');
        if (m && !m.contains(e.target) && !(e.target.closest && e.target.closest('#user-profile-badge'))) closeProfileMenu();
    }
    function onMenuKey(e) { if (e.key === 'Escape') closeProfileMenu(); }

    function openProfileMenu(anchor) {
        if (document.getElementById('web-profile-menu')) { closeProfileMenu(); return; }
        var st = window.state || {};
        var user = st.currentUser;
        var name = (st.userProfile && (st.userProfile.display_name || st.userProfile.name)) || localStorage.getItem('profile_name') || (user && user.email ? user.email.split('@')[0] : '');
        var email = user && user.email ? user.email : '';
        var m = document.createElement('div');
        m.id = 'web-profile-menu';
        m.className = 'web-profile-menu';
        m.setAttribute('role', 'menu');
        var esc = function (t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
        m.innerHTML =
            '<div class="wpm-head"><div class="wpm-av">' + esc(((name || '?').trim().split(/\s+/).length > 1 ? name.trim().split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0); }).join('') : (name || '?').slice(0, 2)).toUpperCase()) + '</div><div class="wpm-id"><b>' + esc(name) + '</b><small>' + esc(email) + '</small></div></div>' +
            '<button type="button" role="menuitem" data-act="settings">' + WSVG.gear + '<span>' + wL('Ρυθμίσεις', 'Settings') + '</span></button>' +
            '<button type="button" role="menuitem" data-act="site">' + WSVG.site + '<span>' + wL('Ιστοσελίδα', 'Website') + '</span></button>' +
            '<button type="button" role="menuitem" data-act="help">' + WSVG.help + '<span>' + wL('Βοήθεια & οδηγοί', 'Help & guides') + '</span></button>' +
            '<hr>' +
            '<button type="button" role="menuitem" data-act="out" class="wpm-out">' + WSVG.out + '<span>' + wL('Αποσύνδεση', 'Sign out') + '</span></button>';
        document.body.appendChild(m);
        var r = anchor.getBoundingClientRect();
        m.style.top = Math.round(r.bottom + 8) + 'px';
        m.style.right = Math.max(12, Math.round(window.innerWidth - r.right)) + 'px';
        m.addEventListener('click', function (e) {
            var b = e.target.closest('button[data-act]');
            if (!b) return;
            var act = b.getAttribute('data-act');
            closeProfileMenu();
            if (act === 'settings' && typeof window.switchTab === 'function') window.switchTab('more');
            else if (act === 'site') goWebsite();
            else if (act === 'help') window.open('/guides/', '_blank', 'noopener');
            else if (act === 'out' && typeof window.handleLogout === 'function') window.handleLogout();
        });
        setTimeout(function () {
            document.addEventListener('mousedown', onMenuOutside, true);
            document.addEventListener('keydown', onMenuKey, true);
        }, 0);
    }

    // Overview (web): income & expenses per month for the selected year.
    function renderWebOverviewChart() {
        if (!isWebMode()) return;
        var host = document.querySelector('#accounts-screen .accounts-scroll-content');
        if (!host) return;
        var box = document.getElementById('web-ov-chart');
        if (!box) {
            box = document.createElement('div');
            box.id = 'web-ov-chart';
            box.className = 'web-ov-chart';
            var acc = host.querySelector('.collapsible-sections-container');
            host.insertBefore(box, acc || null);
        }
        var st = window.state || {};
        var year = st.overviewYear || new Date().getFullYear();
        var inc = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], exp = inc.slice();
        try {
            var list = typeof window.getActiveTransactions === 'function' ? window.getActiveTransactions() : (st.transactions || []);
            var cur = typeof window.getDisplayCurrency === 'function' ? window.getDisplayCurrency() : null;
            list.forEach(function (t) {
                if (!t || !t.date) return;
                if (typeof window.isTransferTransaction === 'function' && window.isTransferTransaction(t)) return;
                var d = String(t.date).split('T')[0].split('-');
                if (parseInt(d[0], 10) !== year) return;
                var m = parseInt(d[1], 10) - 1;
                if (!(m >= 0 && m < 12)) return;
                var a = (window.CurrencyService && cur) ? window.CurrencyService.displayAmount(t, cur) : Math.abs(parseFloat(t.amount) || 0);
                if (t.type === 'income') inc[m] += a; else if (t.type === 'expense') exp[m] += a;
            });
        } catch (e) { }
        var max = Math.max.apply(null, inc.concat(exp).concat([1]));
        var names = (st.lang === 'en')
            ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
            : ['Ιαν', 'Φεβ', 'Μαρ', 'Απρ', 'Μάι', 'Ιουν', 'Ιουλ', 'Αυγ', 'Σεπ', 'Οκτ', 'Νοε', 'Δεκ'];
        var fmt = function (v) { return (typeof window.formatDisplayAmount === 'function' ? window.formatDisplayAmount(v) : v.toFixed(2)); };
        var sym = (typeof window.getCurrencySymbol === 'function') ? window.getCurrencySymbol() : '€';
        var W = 600, H = 170, slot = W / 12, bw = slot * 0.3, svg = '';
        for (var i = 0; i < 12; i++) {
            var x = i * slot + slot * 0.18;
            var hi = Math.round(inc[i] / max * H), he = Math.round(exp[i] / max * H);
            svg += '<rect x="' + x.toFixed(1) + '" y="' + (H - hi) + '" width="' + bw.toFixed(1) + '" height="' + hi + '" rx="3" fill="#4ade80"><title>' + names[i] + ' · ' + wL('Έσοδα', 'Income') + ' ' + sym + ' ' + fmt(inc[i]) + '</title></rect>';
            svg += '<rect x="' + (x + bw + 3).toFixed(1) + '" y="' + (H - he) + '" width="' + bw.toFixed(1) + '" height="' + he + '" rx="3" fill="#f87171"><title>' + names[i] + ' · ' + wL('Έξοδα', 'Expenses') + ' ' + sym + ' ' + fmt(exp[i]) + '</title></rect>';
            svg += '<text x="' + (x + bw + 1.5).toFixed(1) + '" y="' + (H + 18) + '" text-anchor="middle">' + names[i] + '</text>';
        }
        box.innerHTML = '<div class="wov-h">' + wL('ΕΣΟΔΑ & ΕΞΟΔΑ ΑΝΑ ΜΗΝΑ', 'INCOME & EXPENSES BY MONTH') +
            '<span><i style="background:#4ade80"></i>' + wL('Έσοδα', 'Income') + '<i style="background:#f87171"></i>' + wL('Έξοδα', 'Expenses') + '</span></div>' +
            '<svg viewBox="0 -4 ' + W + ' ' + (H + 26) + '" preserveAspectRatio="none">' + svg + '</svg>';
    }

    /**
     * Web "Περισσότερα": one band on top (profile + PRO) and the four groups
     * in two balanced columns, so everything fits on one screen. Web-only
     * wording (no PIN/biometrics, no theme, Greek words), the Play Store
     * rating row is hidden, and the build shows at the bottom. The phone app
     * keeps its own layout. Safe to run again (language change, tab visit).
     */
    function arrangeWebMore() {
        if (!isWebMode()) return;
        var screen = document.getElementById('more-screen');
        var content = screen && screen.querySelector('.more-scroll-content');
        var groups = screen && screen.querySelector('.settings-groups-container');
        var profile = screen && screen.querySelector('.profile-header-card');
        var premium = groups && groups.querySelector('.premium-banner-card');
        if (!content || !groups || !profile) return;
        content.classList.add('wm-on');
        if (!groups.id) groups.id = 'wm-groups';

        if (!content.querySelector('.wm-top')) {
            var top = document.createElement('div');
            top.className = 'wm-top';
            top.id = 'wm-top';
            profile.parentNode.insertBefore(top, profile);
            top.appendChild(profile);
            if (premium) top.appendChild(premium);
        }
        if (!groups.querySelector('.wm-col')) {
            var heads = Array.prototype.slice.call(groups.querySelectorAll(':scope > .settings-group-heading'));
            var pairs = heads.map(function (h) {
                var card = h.nextElementSibling;
                return { key: h.getAttribute('data-i18n') || '', head: h, card: card && card.classList.contains('settings-group-card') ? card : null };
            });
            var colL = document.createElement('div'); colL.className = 'wm-col';
            var colR = document.createElement('div'); colR.className = 'wm-col';
            var put = function (col, key) {
                var p = pairs.filter(function (x) { return x.key === key; })[0];
                if (!p) return;
                var box = document.createElement('div'); box.className = 'wm-group';
                box.appendChild(p.head);
                if (p.card) box.appendChild(p.card);
                col.appendChild(box);
                p.done = true;
            };
            put(colL, 'settings_group_financial');
            put(colL, 'settings_group_support');
            put(colR, 'settings_group_preferences');
            put(colR, 'settings_group_security_data');
            // anything unexpected goes to the shorter column
            pairs.forEach(function (p) {
                if (p.done) return;
                var box = document.createElement('div'); box.className = 'wm-group';
                box.appendChild(p.head); if (p.card) box.appendChild(p.card);
                (colL.childElementCount <= colR.childElementCount ? colL : colR).appendChild(box);
            });
            groups.appendChild(colL);
            groups.appendChild(colR);
            // Notes last: it is also in the sidebar.
            var notes = document.getElementById('hub-row-notes');
            if (notes && notes.parentNode) notes.parentNode.appendChild(notes);
        }

        var setText = function (el, text) { if (el) { el.removeAttribute('data-i18n'); el.textContent = text; } };
        var row = function (id) { return document.getElementById(id); };
        var label = function (id) { var r = row(id); return r && r.querySelector('.settings-item-label'); };
        var desc = function (id) { var l = label(id); return l && l.parentNode ? l.parentNode.querySelector('span:not(.settings-item-label)') : null; };
        setText(label('hub-row-notes'), wL('Σημειωματάριο & λίστες', 'Notes & lists'));
        setText(label('hub-row-cash-flow'), wL('Ημερολόγιο ροής χρημάτων', 'Cash flow calendar'));
        setText(document.querySelector('#notes-manager-modal [data-i18n="notes_manager_title"]'), wL('Σημειωματάριο & λίστες', 'Notes & lists'));
        setText(desc('hub-row-preferences'), wL('Κύριο νόμισμα, γλώσσα & έξυπνος τίτλος', 'Main currency, language & smart title'));
        var quick = '';
        try { quick = window.WebReturnLock ? window.WebReturnLock.quickLabel(navigator.userAgent, !(window.state && window.state.lang === 'en')).replace(/^Είσοδος με |^Continue with /, '') : ''; } catch (e) { quick = ''; }
        setText(desc('hub-row-security'), quick
            ? quick + ' ' + wL('& πότε κλειδώνει στο web', '& when the web locks')
            : wL('Γρήγορη είσοδος & πότε κλειδώνει στο web', 'Quick sign-in & when the web locks'));
        // Play Store rating row: hidden on the web by desktop.css (#hub-row-rate).

        var ver = content.querySelector('.wm-ver');
        if (!ver) { ver = document.createElement('div'); ver.className = 'wm-ver'; ver.id = 'wm-ver'; groups.parentNode.insertBefore(ver, groups.nextSibling); }
        var vb = document.getElementById('user-guide-version-badge');
        ver.textContent = 'Budget Assistant · ' + wL('Έκδοση web', 'Web version') + ' ' + (vb ? vb.textContent.trim() : '');
    }

    function initWebShell() {
        // Profile badge opens the menu (capture phase: before the app's own handler).
        document.addEventListener('click', function (e) {
            if (!isWebMode()) return;
            var badge = e.target && e.target.closest ? e.target.closest('#user-profile-badge') : null;
            if (!badge) return;
            var st = window.state || {};
            if (!st.currentUser || st.guestMode) return; // guests keep the sign-in behaviour
            e.preventDefault();
            e.stopImmediatePropagation();
            openProfileMenu(badge);
        }, true);

        // Sidebar tools: Assistant and Notepad.
        var nav = document.querySelector('.bottom-nav');
        var card = nav && nav.querySelector('.desktop-sidebar-user-card');
        if (nav && card && !document.getElementById('desktop-sidebar-tools')) {
            var tools = document.createElement('div');
            tools.id = 'desktop-sidebar-tools';
            tools.className = 'desktop-sidebar-tools';
            tools.innerHTML =
                '<div class="dst-title">' + wL('ΕΡΓΑΛΕΙΑ', 'TOOLS') + '</div>' +
                '<button type="button" class="dst-item" data-tool="ai">' + WSVG.ai + '<span>' + wL('Βοηθός AI', 'AI Assistant') + '</span></button>' +
                '<button type="button" class="dst-item" data-tool="notes">' + WSVG.note + '<span>' + wL('Σημειωματάριο', 'Notepad') + '</span></button>';
            tools.addEventListener('click', function (e) {
                var b = e.target.closest('[data-tool]');
                if (!b) return;
                if (b.getAttribute('data-tool') === 'ai' && typeof window.openAdvisorChat === 'function') window.openAdvisorChat();
                if (b.getAttribute('data-tool') === 'notes' && typeof window.openNotesManager === 'function') window.openNotesManager();
            });
            nav.insertBefore(tools, card);
        }

        // Visible sign-out next to the name, instead of the small text link.
        if (card && !card.querySelector('.desktop-user-logout')) {
            var chev = card.querySelector('.desktop-user-chevron');
            if (chev) chev.style.display = 'none';
            var out = document.createElement('button');
            out.type = 'button';
            out.className = 'desktop-user-logout';
            out.title = wL('Αποσύνδεση', 'Sign out');
            out.setAttribute('aria-label', wL('Αποσύνδεση', 'Sign out'));
            out.innerHTML = WSVG.out;
            out.addEventListener('click', function (e) {
                e.stopPropagation();
                if (typeof window.handleLogout === 'function') window.handleLogout();
            });
            card.appendChild(out);
            var old = document.getElementById('desktop-sidebar-logout');
            if (old) old.parentNode.removeChild(old);
        }

        // Notepad split (list left, note right): save the open note before
        // switching to another one, so an edit never lands on the wrong note.
        if (typeof window.openNoteEditor === 'function' && !window.openNoteEditor._webSplit) {
            var origOpen = window.openNoteEditor;
            var wrapped = function (id) {
                var ed = document.getElementById('note-editor-modal');
                if (ed && ed.classList.contains('active') && typeof window.closeNoteEditor === 'function') {
                    return Promise.resolve(window.closeNoteEditor()).then(function () {
                        setTimeout(function () { origOpen(id); }, 60);
                    });
                }
                return origOpen(id);
            };
            wrapped._webSplit = true;
            window.openNoteEditor = wrapped;
        }
        var nm = document.querySelector('#notes-manager-modal > .modal-content');
        if (nm) nm.setAttribute('data-empty', wL('Διάλεξε μια σημείωση ή φτιάξε νέα', 'Pick a note or create a new one'));
        // When the notepad closes, close the open note too.
        var nmo = document.getElementById('notes-manager-modal');
        if (nmo && window.MutationObserver) {
            new MutationObserver(function () {
                var nt = document.querySelector('.desktop-sidebar-tools [data-tool="notes"]');
                if (nt) nt.classList.toggle('on', nmo.classList.contains('active'));
                // The top bar names the notepad while it is open, then the tab again.
                var tt = document.querySelector('#app-heading-title .desktop-header-title-text');
                if (nmo.classList.contains('active')) { if (tt) tt.textContent = wL('Σημειωματάριο', 'Notepad'); }
                else updateDesktopTopbarTitle();
                var ed = document.getElementById('note-editor-modal');
                if (!nmo.classList.contains('active') && ed && ed.classList.contains('active') && typeof window.closeNoteEditor === 'function') window.closeNoteEditor();
            }).observe(nmo, { attributes: true, attributeFilter: ['class'] });
        }

        // Overview chart follows every redraw of the Overview tab.
        if (typeof window.renderAccountsTab === 'function' && !window.renderAccountsTab._webChart) {
            var origAcc = window.renderAccountsTab;
            var accWrapped = function () { var r = origAcc.apply(this, arguments); try { renderWebOverviewChart(); } catch (e) { } return r; };
            accWrapped._webChart = true;
            window.renderAccountsTab = accWrapped;
        }
        renderWebOverviewChart();

        // Choosing a tab in the sidebar leaves the notepad.
        var navEl = document.querySelector('.bottom-nav');
        if (navEl) navEl.addEventListener('click', function (e) {
            if (!e.target.closest || !e.target.closest('.nav-item')) return;
            var m = document.getElementById('notes-manager-modal');
            if (m && m.classList.contains('active') && typeof window.closeModal === 'function') window.closeModal('notes-manager-modal');
        }, true);

        // Top bar labels as in the mockup (short and clear).
        var addSpan = document.querySelector('.desktop-topbar-add span');
        if (addSpan) { addSpan.removeAttribute('data-i18n'); addSpan.textContent = wL('Νέα κίνηση', 'New transaction'); }
        var searchSpan = document.querySelector('.desktop-topbar-search span');
        if (searchSpan) { searchSpan.removeAttribute('data-i18n'); searchSpan.textContent = wL('Αναζήτηση κινήσεων', 'Search transactions'); }

        // More tab: two-column layout and web wording; again after a language change.
        try { arrangeWebMore(); } catch (e) { /* never block the shell */ }
        if (typeof window.applyLanguage === 'function' && !window.applyLanguage._webMore) {
            var origLang = window.applyLanguage;
            var langWrapped = function () { var r = origLang.apply(this, arguments); try { arrangeWebMore(); } catch (e) { } return r; };
            langWrapped._webMore = true;
            window.applyLanguage = langWrapped;
        }
        var aiTxt = document.querySelector('#header-ai-pill-btn .header-ai-text');
        var aiIco = document.querySelector('#header-ai-pill-btn .header-ai-icon');
        if (aiIco && !aiIco.getAttribute('data-web')) {
            var tmp = document.createElement('span');
            tmp.innerHTML = WSVG.ai;
            var svg = tmp.firstChild;
            svg.setAttribute('class', 'header-ai-icon');
            svg.setAttribute('data-web', '1');
            aiIco.parentNode.replaceChild(svg, aiIco);
        }

        // The header "Website" pill moves into the profile menu.
        var site = document.getElementById('header-site-btn');
        if (site) site.style.display = 'none';
    }

    function initDesktopUI() {
        if (!isWebMode()) return;
        if (window._desktopUIInitDone) return; // may be called early (before the splash lifts) and again later
        window._desktopUIInitDone = true;

        initDesktopSidebar();
        initDesktopTopbar();
        initWebShell();
        initKeyboardShortcuts();
        initTabSwitchHook();
        initStatsSummaryHook();
        renderStatsSummary();

        document.documentElement.classList.add('desktop-ui-ready');

        window.addEventListener('resize', function () {
            updateDesktopTopbarTitle();
        });
    }

    window.initDesktopUI = initDesktopUI;

    function autoInit() {
        if (isWebMode() && typeof window.initDesktopUI === 'function') {
            setTimeout(function () {
                window.initDesktopUI();
            }, 0);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', autoInit);
    } else {
        autoInit();
    }
})();
