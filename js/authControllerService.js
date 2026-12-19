// ============================================================
// AUTHENTICATION & ACCOUNT CREDENTIALS CONTROLLER
// Autonomous UMD Module (Phase 17A Architectural Extraction)
// ============================================================

(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    var rootObj = (typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : {})));
    var exports = factory();
    Object.assign(rootObj, exports);
    rootObj.AuthControllerService = exports;
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var rootObj = (typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : {})));
  var window = rootObj;
  var windowObj = rootObj;

// ============================================================
// AUTHENTICATION & PARTNER LINKING CONTROLLERS
// ============================================================

let currentAuthTab = 'password';
let currentAuthMode = 'login'; // 'login' or 'signup'

function switchAuthTab(tab) {
  currentAuthTab = tab;

  // Update tabs active state
  document.getElementById('tab-btn-password').classList.toggle('active', tab === 'password');
  document.getElementById('tab-btn-magic').classList.toggle('active', tab === 'magic');
  document.getElementById('tab-btn-google').classList.toggle('active', tab === 'google');

  // Show active form
  document.getElementById('auth-password-form').style.display = tab === 'password' ? 'flex' : 'none';
  document.getElementById('auth-magic-form').style.display = tab === 'magic' ? 'flex' : 'none';
  document.getElementById('auth-google-form').style.display = tab === 'google' ? 'block' : 'none';

  // Clear status messages
  clearAuthStatus();
}

function togglePasswordVisibility(inputId, btnEl) {
  const targetId = inputId || 'auth-password';
  const passwordInput = document.getElementById(targetId);
  if (!passwordInput) return;

  const icon = btnEl ? btnEl.querySelector('i') : document.getElementById('toggle-password-icon');

  if (passwordInput.type === 'password') {
    passwordInput.type = 'text';
    if (icon) {
      icon.className = 'fa-solid fa-eye-slash';
    }
  } else {
    passwordInput.type = 'password';
    if (icon) {
      icon.className = 'fa-regular fa-eye';
    }
  }
}

function openForgotPasswordModal() {
  const modal = document.getElementById('forgot-password-modal');
  const emailInput = document.getElementById('auth-email');
  const modalEmailInput = document.getElementById('forgot-modal-email');
  const statusBox = document.getElementById('forgot-modal-status');

  if (statusBox) statusBox.style.display = 'none';

  if (modalEmailInput) {
    modalEmailInput.value = emailInput && emailInput.value ? emailInput.value.trim() : '';
  }

  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('active');
    modal.classList.add('show');
    setTimeout(() => {
      if (modalEmailInput) modalEmailInput.focus();
    }, 150);
  }
}

function closeForgotPasswordModal() {
  const modal = document.getElementById('forgot-password-modal');
  if (modal) {
    modal.style.display = 'none';
    modal.classList.remove('active');
    modal.classList.remove('show');
  }
}

function handleForgotPasswordOverlayClick(e) {
  if (e.target && e.target.id === 'forgot-password-modal') {
    closeForgotPasswordModal();
  }
}

async function submitForgotPasswordModal(e) {
  if (e) e.preventDefault();
  if (!state.supabaseClient) {
    window.showAlert('Supabase is not initialized.');
    return;
  }

  const emailInput = document.getElementById('forgot-modal-email');
  const email = emailInput ? emailInput.value.trim() : '';
  const statusBox = document.getElementById('forgot-modal-status');
  const submitBtn = document.getElementById('forgot-modal-submit-btn');

  if (!email) {
    if (statusBox) {
      statusBox.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_email_label']) + ': ' + (state.lang === 'en' ? 'Please enter your email.' : 'Παρακαλώ εισάγετε email.');
      statusBox.className = 'auth-status-box';
      statusBox.style.display = 'block';
    }
    return;
  }

  const originalHtml = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['forgot_password_modal_sending']) || 'Αποστολή...';
  }
  if (statusBox) statusBox.style.display = 'none';

  try {
    const { error } = await state.supabaseClient.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin + window.location.pathname
    });
    if (error) throw error;

    if (statusBox) {
      statusBox.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['forgot_password_modal_success']) || '✅ Στάλθηκε σύνδεσμος επαναφοράς κωδικού! Ελέγξτε τα εισερχόμενά σας (και τα Ανεπιθύμητα).';
      statusBox.className = 'auth-status-box success';
      statusBox.style.display = 'block';
    }

    setTimeout(() => {
      closeForgotPasswordModal();
      showAuthStatus((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['forgot_password_modal_success']) || '✅ Στάλθηκε σύνδεσμος επαναφοράς κωδικού στα εισερχόμενά σας!', 'success');
    }, 2500);
  } catch (err) {
    console.error('Reset password error:', err);
    if (statusBox) {
      statusBox.textContent = ((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_error_prefix']) || '❌ Σφάλμα: ') + formatAuthErrorMessage(err);
      statusBox.className = 'auth-status-box';
      statusBox.style.display = 'block';
    }
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalHtml;
    }
  }
}

function handleForgotPassword() {
  openForgotPasswordModal();
}

// ============================================================
// CHANGE EMAIL & PASSWORD HANDLERS
// ============================================================
function openChangeEmailModal() {
  if (!state.currentUser || state.currentUser.id === 'offline-user' || !state.supabaseClient) {
    const msg = state.lang === 'el'
      ? 'Η λειτουργία αυτή απαιτεί σύνδεση σε λογαριασμό Cloud.'
      : 'This feature requires a signed-in Cloud account.';
    if (typeof showToast === 'function') showToast(msg, 'warning');
    else window.showAlert(msg);
    return;
  }

  const currentEmail = state.currentUser.email || '';
  const currentValEl = document.getElementById('change-email-current-val');
  const inputEl = document.getElementById('change-email-new-input');

  if (currentValEl) currentValEl.textContent = currentEmail;
  if (inputEl) {
    inputEl.value = '';
    setTimeout(() => inputEl.focus(), 150);
  }

  openModal('change-email-modal');
}

async function handleUserEmailChange(event) {
  if (event) event.preventDefault();

  if (!state.currentUser || !state.supabaseClient) {
    const msg = state.lang === 'el' ? 'Απαιτείται ενεργή σύνδεση.' : 'Active session required.';
    if (typeof showToast === 'function') showToast(msg, 'warning');
    return;
  }

  const inputEl = document.getElementById('change-email-new-input');
  const newEmail = (inputEl?.value || '').trim();

  if (!newEmail || !newEmail.includes('@') || !newEmail.includes('.')) {
    const msg = state.lang === 'el' ? 'Παρακαλώ εισάγετε ένα έγκυρο email.' : 'Please enter a valid email address.';
    window.showAlert(msg);
    return;
  }

  const currentEmail = (state.currentUser.email || '').trim().toLowerCase();
  if (newEmail.toLowerCase() === currentEmail) {
    const msg = state.lang === 'el' ? 'Το νέο email είναι ίδιο με το τρέχον.' : 'The new email is identical to your current one.';
    window.showAlert(msg);
    return;
  }

  const submitBtn = document.getElementById('btn-submit-change-email');
  const origBtnHtml = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> ' + (state.lang === 'el' ? 'Αποστολή...' : 'Sending...');
  }

  try {
    const { data, error } = await state.supabaseClient.auth.updateUser({
      email: newEmail
    });

    if (error) throw error;

    closeModal('change-email-modal');

    const successMsg = state.lang === 'el'
      ? `📩 Στάλθηκε σύνδεσμος επιβεβαίωσης στο ${newEmail}. Παρακαλώ επιβεβαιώστε το email σας για να ολοκληρωθεί η αλλαγή.`
      : `📩 A confirmation link was sent to ${newEmail}. Please confirm it to complete the update.`;

    if (typeof showToast === 'function') {
      showToast(successMsg, 'success');
    }
    window.showAlert(successMsg);
  } catch (err) {
    console.error('Email update error:', err);
    const errMsg = (state.lang === 'el' ? 'Σφάλμα αλλαγής email: ' : 'Email update error: ') + (err.message || err);
    window.showAlert(errMsg);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = origBtnHtml;
    }
  }
}

function openChangePasswordModal() {
  if (!state.currentUser || state.currentUser.id === 'offline-user' || !state.supabaseClient) {
    const msg = state.lang === 'el'
      ? 'Η λειτουργία αυτή απαιτεί σύνδεση σε λογαριασμό Cloud.'
      : 'This feature requires a signed-in Cloud account.';
    if (typeof showToast === 'function') showToast(msg, 'warning');
    else window.showAlert(msg);
    return;
  }

  const newPwdInput = document.getElementById('change-pwd-new-input');
  const confirmPwdInput = document.getElementById('change-pwd-confirm-input');

  if (newPwdInput) newPwdInput.value = '';
  if (confirmPwdInput) confirmPwdInput.value = '';

  openModal('change-password-modal');
  setTimeout(() => {
    if (newPwdInput) newPwdInput.focus();
  }, 150);
}

async function handleUserPasswordChange(event) {
  if (event) event.preventDefault();

  if (!state.currentUser || !state.supabaseClient) {
    const msg = state.lang === 'el' ? 'Απαιτείται ενεργή σύνδεση.' : 'Active session required.';
    if (typeof showToast === 'function') showToast(msg, 'warning');
    return;
  }

  const newPwdInput = document.getElementById('change-pwd-new-input');
  const confirmPwdInput = document.getElementById('change-pwd-confirm-input');
  const newPwd = (newPwdInput?.value || '').trim();
  const confirmPwd = (confirmPwdInput?.value || '').trim();

  if (newPwd.length < 6) {
    const msg = state.lang === 'el' ? 'Ο κωδικός πρέπει να περιέχει τουλάχιστον 6 χαρακτήρες.' : 'Password must be at least 6 characters long.';
    window.showAlert(msg);
    if (newPwdInput) newPwdInput.focus();
    return;
  }

  if (newPwd !== confirmPwd) {
    const msg = state.lang === 'el' ? 'Οι κωδικοί δεν ταιριάζουν. Παρακαλώ ελέγξτε ξανά.' : 'Passwords do not match. Please verify and try again.';
    window.showAlert(msg);
    if (confirmPwdInput) confirmPwdInput.focus();
    return;
  }

  const submitBtn = document.getElementById('btn-submit-change-pwd');
  const origBtnHtml = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> ' + (state.lang === 'el' ? 'Ενημέρωση...' : 'Updating...');
  }

  try {
    const { data, error } = await state.supabaseClient.auth.updateUser({
      password: newPwd
    });

    if (error) throw error;

    closeModal('change-password-modal');

    const successMsg = state.lang === 'el'
      ? '🔒 Ο κωδικός πρόσβασης άλλαξε με επιτυχία!'
      : '🔒 Password updated successfully!';

    if (typeof showToast === 'function') {
      showToast(successMsg, 'success');
    } else {
      window.showAlert(successMsg);
    }
  } catch (err) {
    console.error('Password update error:', err);
    const errMsg = (state.lang === 'el' ? 'Σφάλμα αλλαγής κωδικού: ' : 'Password update error: ') + (err.message || err);
    window.showAlert(errMsg);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = origBtnHtml;
    }
  }
}

window.togglePasswordVisibility = togglePasswordVisibility;
window.handleForgotPassword = handleForgotPassword;
window.openForgotPasswordModal = openForgotPasswordModal;
window.closeForgotPasswordModal = closeForgotPasswordModal;
window.handleForgotPasswordOverlayClick = handleForgotPasswordOverlayClick;
window.submitForgotPasswordModal = submitForgotPasswordModal;
window.openChangeEmailModal = openChangeEmailModal;
window.handleUserEmailChange = handleUserEmailChange;
window.openChangePasswordModal = openChangePasswordModal;
window.handleUserPasswordChange = handleUserPasswordChange;

function setAuthMode(mode) {
  currentAuthMode = mode;
  document.getElementById('btn-auth-mode-login').classList.toggle('active', mode === 'login');
  document.getElementById('btn-auth-mode-signup').classList.toggle('active', mode === 'signup');

  const submitBtn = document.getElementById('auth-password-submit-btn');
  const lang = state.lang || 'el';

  const emailInput = document.getElementById('auth-email');
  const pwdInput = document.getElementById('auth-password');
  let currentUserEmail = '';
  try {
    if (typeof state !== 'undefined' && state && state.currentUser && state.currentUser.email) {
      currentUserEmail = state.currentUser.email;
    } else if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('cached_current_user');
      if (raw) { const parsed = JSON.parse(raw); if (parsed && parsed.email) currentUserEmail = parsed.email; }
    }
  } catch (_) {}
  if (emailInput && !emailInput.value && currentUserEmail) emailInput.value = currentUserEmail;
  else if (emailInput && !currentUserEmail) emailInput.value = '';
  if (pwdInput) pwdInput.value = '';

  const forgotContainer = document.getElementById('forgot-password-container');
  if (forgotContainer) {
    forgotContainer.style.display = mode === 'login' ? 'flex' : 'none';
  }

  if (mode === 'login') {
    submitBtn.textContent = TRANSLATIONS[lang]['auth_submit_login'];
    document.getElementById('auth-subtitle').textContent = TRANSLATIONS[lang]['auth_welcome'];
  } else {
    submitBtn.textContent = TRANSLATIONS[lang]['auth_submit_signup'];
    document.getElementById('auth-subtitle').textContent = TRANSLATIONS[lang]['auth_create_account'];
  }
  // The first screen (Google / email) keeps its own line under the name.
  if (typeof window !== 'undefined' && window.WelcomeIntro && typeof window.WelcomeIntro.renderChoice === 'function') {
    window.WelcomeIntro.renderChoice();
  }
  clearAuthStatus();
  if (emailInput) {
    setTimeout(() => emailInput.focus(), 60);
  }
}

function formatAuthErrorMessage(err) {
  if (!err) return (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_fail_auth']) || 'Αποτυχία ταυτοποίησης.';
  const rawCode = err && err.code != null ? String(err.code) : '';
  const msg = typeof err === 'string' ? err : (err.message || err.error_description || err.msg || (err.error && (typeof err.error === 'string' ? err.error : err.error.message)) || '');
  const lower = String(msg).toLowerCase();
  if (lower.includes('rate limit') || lower.includes('over_email_send_rate_limit')) {
    return state.lang === 'el'
      ? 'Υπέρβαση ορίου αποστολής email. Παρακαλούμε περιμένετε 60 δευτερόλεπτα ή συνδεθείτε άμεσα με Κωδικό ή Google.'
      : 'Email rate limit reached. Please wait 60 seconds or sign in directly with Password or Google.';
  }
  if (rawCode === '10' || lower.includes('developer_error')) {
    return state.lang === 'el'
      ? 'Σφάλμα διαμόρφωσης Google (Code 10: DEVELOPER_ERROR). Το αποτύπωμα SHA-1 της εφαρμογής ή το Web Client ID δεν έχει καταχωρηθεί στο Google Cloud Console.'
      : 'Google configuration error (Code 10: DEVELOPER_ERROR). The app\'s SHA-1 fingerprint or Web Client ID is not registered in Google Cloud Console.';
  }
  if (rawCode === '12500' || lower.includes('sign_in_failed')) {
    return state.lang === 'el'
      ? 'Αποτυχία σύνδεσης Google (Code 12500: SIGN_IN_FAILED). Ελέγξτε την οθόνη συγκατάθεσης OAuth στο Google Cloud Console.'
      : 'Google sign-in failed (Code 12500: SIGN_IN_FAILED). Check the OAuth consent screen in Google Cloud Console.';
  }
  if (rawCode === '7' || lower.includes('network_error')) {
    return state.lang === 'el'
      ? 'Σφάλμα δικτύου Google (Code 7: NETWORK_ERROR). Παρακαλούμε ελέγξτε τη σύνδεσή σας στο διαδίκτυο.'
      : 'Google network error (Code 7: NETWORK_ERROR). Please check your internet connection.';
  }
  if (lower.includes('something went wrong')) {
    if (rawCode) {
      return state.lang === 'el'
        ? `Σφάλμα σύνδεσης Google (Κωδικός: ${rawCode}). Βεβαιωθείτε ότι το SHA-1 fingerprint είναι καταχωρημένο στο Google Cloud Console.`
        : `Google sign-in error (Code: ${rawCode}). Ensure your SHA-1 fingerprint is registered in Google Cloud Console.`;
    }
    return state.lang === 'el'
      ? 'Σφάλμα σύνδεσης Google. Βεβαιωθείτε ότι το SHA-1 fingerprint είναι καταχωρημένο στο Google Cloud Console.'
      : 'Google sign-in error. Ensure your SHA-1 fingerprint is registered in Google Cloud Console.';
  }
  if (msg && msg !== '{}' && String(msg).trim() !== '') return msg;
  return (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_fail_auth']) || 'Αποτυχία ταυτοποίησης.';
}

function showAuthStatus(msg, type = 'error') {
  const box = document.getElementById('auth-status-message');
  if (!box) return;
  box.textContent = msg;
  box.className = type === 'success' ? 'auth-status-box success' : 'auth-status-box';
  box.style.display = 'block';
}

function clearAuthStatus() {
  const box = document.getElementById('auth-status-message');
  if (box) box.style.display = 'none';
}

async function handlePasswordAuth(e) {
  e.preventDefault();
  if (!state.supabaseClient) {
    window.showAlert('Supabase is not initialized.');
    return;
  }

  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;

  const submitBtn = document.getElementById('auth-password-submit-btn');
  const originalText = submitBtn.textContent;
  submitBtn.disabled = true;
  submitBtn.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_please_wait']) || 'Παρακαλώ περιμένετε...';
  clearAuthStatus();

  try {
    if (currentAuthMode === 'login') {
      const { data, error } = await state.supabaseClient.auth.signInWithPassword({
        email,
        password
      });
      if (error) throw error;
      if (data && data.session && data.session.user) {
        state.currentUser = data.session.user;
        state.session = data.session;
        localStorage.setItem('cached_current_user', JSON.stringify(data.session.user));
        hideAuthOverlay();
        forceSyncNow(true).catch(console.error);
      }
    } else {
      let signedUp = false;
      try {
        const signupRes = await fetch(getBackendApiUrl('/api/auth-signup'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, lang: state.lang })
        });
        const signupData = await signupRes.json().catch(() => ({}));
        if (signupRes.ok && signupData.success) {
          signedUp = true;
          // Auto login immediately
          const { data: loginData, error: loginErr } = await state.supabaseClient.auth.signInWithPassword({
            email,
            password
          });
          if (loginErr) throw loginErr;
          if (loginData && loginData.session && loginData.session.user) {
            state.currentUser = loginData.session.user;
            localStorage.setItem('cached_current_user', JSON.stringify(loginData.session.user));
            hideAuthOverlay();
            forceSyncNow(true).catch(console.error);
            showAuthStatus((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_signup_instant_success']) || '🎉 Ο λογαριασμός δημιουργήθηκε και συνδεθήκατε επιτυχώς!', 'success');
            return;
          }
        } else if (signupData?.error) {
          const errMsg = (signupData.error || '').toLowerCase();
          if (errMsg.includes('already registered') || errMsg.includes('already exists') || signupRes.status === 422) {
            showAuthStatus((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_email_already_exists']) || '⚠️ Αυτό το email είναι ήδη εγγεγραμμένο. Παρακαλούμε συνδεθείτε με τον κωδικό σας ή πατήστε «Ξεχάσατε τον κωδικό σας;».', 'error');
            setAuthMode('login');
            return;
          }
        }
      } catch (srvErr) {
        console.warn('Backend signup failed, falling back to standard signup:', srvErr);
      }

      if (!signedUp) {
        const redirectUrl = window.location.origin + window.location.pathname;
        const { data, error } = await state.supabaseClient.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: redirectUrl,
            data: {
              lang: state.lang
            }
          }
        });

        if (error) {
          const errMsg = (error.message || '').toLowerCase();
          if (errMsg.includes('already registered') || errMsg.includes('already exists') || error.status === 422) {
            showAuthStatus((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_email_already_exists']) || '⚠️ Αυτό το email είναι ήδη εγγεγραμμένο. Παρακαλούμε συνδεθείτε με τον κωδικό σας ή πατήστε «Ξεχάσατε τον κωδικό σας;».', 'error');
            setAuthMode('login');
            return;
          }
          throw error;
        }

        // Check if user already exists (Supabase returns user object with identities: [] when email already exists)
        const isExistingUser = data && data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0;
        if (isExistingUser) {
          showAuthStatus((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_email_already_exists']) || '⚠️ Αυτό το email είναι ήδη εγγεγραμμένο. Παρακαλούμε συνδεθείτε με τον κωδικό σας ή πατήστε «Ξεχάσατε τον κωδικό σας;».', 'error');
          setAuthMode('login');
          return;
        }

        // If user is logged in immediately (email confirmation is off in Supabase)
        if (data && data.session) {
          showAuthStatus((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_signup_instant_success']) || '🎉 Ο λογαριασμός δημιουργήθηκε και συνδεθήκατε επιτυχώς!', 'success');
          return;
        }

        // If user is created but awaiting confirmation
        if (data && data.user) {
          showAuthStatus((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_signup_success']) || '🎉 Η εγγραφή ολοκληρώθηκε! Ελέγξτε τα εισερχόμενά σας (και τα Ανεπιθύμητα/Spam) για το σύνδεσμο επιβεβαίωσης.', 'success');
        }
      }
    }
  } catch (err) {
    console.error('Password auth failed:', err);
    showAuthStatus(((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_error_prefix']) || '❌ Σφάλμα: ') + formatAuthErrorMessage(err));
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = originalText;
  }
}

async function handleMagicAuth(e) {
  e.preventDefault();
  if (!state.supabaseClient) return;

  const email = document.getElementById('auth-magic-email').value.trim();
  const submitBtn = document.getElementById('auth-magic-submit-btn');
  const originalText = submitBtn.textContent;
  submitBtn.disabled = true;
  submitBtn.textContent = (TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_sending']) || 'Αποστολή...';
  clearAuthStatus();

  try {
    const { error } = await state.supabaseClient.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: window.location.origin + window.location.pathname
      }
    });
    if (error) throw error;
    showAuthStatus((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_magic_sent']) || '📩 Ο σύνδεσμος σύνδεσης στάλθηκε! Ελέγξτε τα εισερχόμενά σας (και τα Ανεπιθύμητα).', 'success');
  } catch (err) {
    console.error('Magic link failed:', err);
    showAuthStatus(((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_error_prefix']) || '❌ Σφάλμα: ') + formatAuthErrorMessage(err));
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = originalText;
  }
}

async function handleGoogleAuth() {
  if (!state.supabaseClient) return;
  clearAuthStatus();

  const googleBtn = document.getElementById('auth-google-submit-btn');
  const origGoogleBtnHtml = googleBtn ? googleBtn.innerHTML : '';
  if (googleBtn) {
    googleBtn.disabled = true;
    googleBtn.innerHTML = `<i class="fa-brands fa-google google-icon"></i> <span>${state.lang === 'el' ? 'Σύνδεση σε εξέλιξη...' : 'Signing in...'}</span>`;
  }

  const clientId = '331220079759-nrguc2ujof9u9mqhbn2mouhpga2iniqj.apps.googleusercontent.com';
  const isCapacitor = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const GoogleAuth = window.Capacitor?.Plugins?.GoogleAuth;

  // 1. Pure Native Android Google Sign-In (Zero Browser, Instant One-Tap, No screen dimming)
  if (isCapacitor && GoogleAuth) {
    try {
      if (!window._googleAuthInitialized) {
        try {
          await GoogleAuth.initialize({
            clientId: clientId,
            serverClientId: clientId,
            scopes: ['profile', 'email'],
            grantOfflineAccess: false,
          });
          window._googleAuthInitialized = true;
        } catch (initErr) {
          console.warn('[GoogleAuth] Native initialize warning:', initErr);
        }
      }

      // Force the native Google account chooser EVERY time the user taps
      // "Sign in with Google". signOut() clears the last-signed-in account;
      // without it, Google silently re-selects the previous account and the
      // user can never switch between multiple Google accounts.
      try {
        await GoogleAuth.signOut();
      } catch (signOutErr) {
        console.warn('[GoogleAuth] best-effort signOut before signIn:', signOutErr);
      }

      const googleUser = await GoogleAuth.signIn();
      const idToken = googleUser?.authentication?.idToken || googleUser?.idToken;

      if (!idToken) {
        throw new Error('Google did not return an ID token.');
      }

      // Authenticate directly with Supabase using the native Google ID token
      const { data, error } = await state.supabaseClient.auth.signInWithIdToken({
        provider: 'google',
        token: idToken,
      });

      if (error) throw error;
      if (data && data.session && data.session.user) {
        state.currentUser = data.session.user;
        localStorage.setItem('cached_current_user', JSON.stringify(data.session.user));

        // Load user-scoped notes and chat history for the new account
        loadNotes();

        // INSTANT ENTRY: Dismiss login screen immediately for zero perceived latency
        hideAuthOverlay();
        if (googleBtn) {
          googleBtn.disabled = false;
          googleBtn.innerHTML = origGoogleBtnHtml;
        }
        if (typeof updateUI === 'function') updateUI();
        if (typeof updateHeaderProfileBadge === 'function') updateHeaderProfileBadge();
        if (typeof renderNotesList === 'function') renderNotesList();

        // Background sync so user isn't kept waiting at the login screen
        forceSyncNow(true).catch(e => console.warn('Background post-login sync warning:', e));
      } else {
        if (googleBtn) {
          googleBtn.disabled = false;
          googleBtn.innerHTML = origGoogleBtnHtml;
        }
      }
      return;
    } catch (err) {
      const rawCode = err && err.code != null ? String(err.code) : '';
      const errMsg = (err?.message || '').toLowerCase();
      // If user explicitly dismissed or canceled the native picker, exit cleanly
      if (
        rawCode === '12501' ||
        errMsg.includes('cancel') ||
        errMsg.includes('canceled') ||
        errMsg.includes('cancelled') ||
        errMsg.includes('closed') ||
        errMsg.includes('dismiss') ||
        errMsg.includes('12501') ||
        errMsg.includes('abort')
      ) {
        if (googleBtn) {
          googleBtn.disabled = false;
          googleBtn.innerHTML = origGoogleBtnHtml;
        }
        console.log('[GoogleAuth] User dismissed native prompt.');
        return;
      }

      console.warn('[GoogleAuth] Native auth failed (code: ' + (rawCode || 'none') + '), attempting browser OAuth fallback:', err);

      // Resilient Dual-Strategy Fallback: If native Google Sign-In fails
      // (e.g. SHA-1 fingerprint mismatch in Google Cloud Console, Code 10, or Code 12500),
      // seamlessly fall back to secure Web OAuth via Custom Tabs so the user is never blocked!
      const Browser = window.Capacitor?.Plugins?.Browser;
      if (Browser && typeof Browser.open === 'function') {
        try {
          if (googleBtn) {
            googleBtn.innerHTML = `<i class="fa-brands fa-google google-icon"></i> <span>${state.lang === 'el' ? 'Μετάβαση σε Browser...' : 'Redirecting...'}</span>`;
          }
          const nativeRedirectUrl = 'budgetassistant://auth-callback';
          const { data, error } = await state.supabaseClient.auth.signInWithOAuth({
            provider: 'google',
            options: {
              redirectTo: nativeRedirectUrl,
              skipBrowserRedirect: true,
              queryParams: { prompt: 'select_account' }
            }
          });
          if (error) throw error;
          if (data && data.url) {
            await Browser.open({ url: data.url });
            return;
          }
        } catch (fallbackErr) {
          console.error('[GoogleAuth] Browser OAuth fallback also failed:', fallbackErr);
        }
      }

      if (googleBtn) {
        googleBtn.disabled = false;
        googleBtn.innerHTML = origGoogleBtnHtml;
      }
      showAuthStatus(((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_error_prefix']) || '❌ Σφάλμα: ') + formatAuthErrorMessage(err));
      return;
    }
  }

  // 2. Web/PWA redirect flow (Only for Desktop / Mobile Web browsers)
  try {
    toggleLoader(true);
    const redirectToUrl = window.location.origin + (window.location.pathname || '/');
    const { error } = await state.supabaseClient.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: redirectToUrl,
        queryParams: { prompt: 'select_account' }
      }
    });
    if (error) throw error;
  } catch (err) {
    toggleLoader(false);
    if (googleBtn) {
      googleBtn.disabled = false;
      googleBtn.innerHTML = origGoogleBtnHtml;
    }
    const errMsg = (err?.message || '').toLowerCase();
    if (
      errMsg.includes('cancel') ||
      errMsg.includes('canceled') ||
      errMsg.includes('cancelled') ||
      errMsg.includes('closed') ||
      errMsg.includes('dismiss') ||
      errMsg.includes('12501') ||
      errMsg.includes('abort')
    ) {
      console.log('[GoogleAuth] User dismissed prompt.');
      return;
    }
    console.error('Google auth flow failed:', err);
    showAuthStatus(((TRANSLATIONS[state.lang] && TRANSLATIONS[state.lang]['auth_error_prefix']) || '❌ Σφάλμα: ') + formatAuthErrorMessage(err));
  }
}

async function handleLogout(opts) {
  const skipConfirm = !!(opts && opts.skipConfirm === true);
  const confirmed = skipConfirm || await showConfirm(
    state.lang === 'el' ? 'Είστε σίγουροι ότι θέλετε να αποσυνδεθείτε από το λογαριασμό σας;' : 'Are you sure you want to log out of your account?',
    state.lang === 'el' ? 'Αποσύνδεση' : 'Logout',
    '🚪'
  );
  if (!confirmed) return;
  if (!state.supabaseClient) return;

  try {
    state.isLoggingOut = true;
    window._initialDataLoaded = false;
    // Stop the Android bank-notification listener from recording into this
    // account once it is signed out.
    if (window.BankNotificationService && typeof window.BankNotificationService.onLogout === 'function') {
      try { window.BankNotificationService.onLogout(); } catch (e) { /* best effort */ }
    }
    try {
      // Sign out THIS device only. The library default ('global') revokes every
      // session, so signing out on the web also signed the phone out.
      await state.supabaseClient.auth.signOut({ scope: 'local' });
    } catch (signOutErr) {
      console.warn('Supabase signOut network error (probably offline):', signOutErr);
    }

    // Also clear the native Google Sign-In session so the next sign-in shows
    // the account chooser again (otherwise Google silently re-selects the last
    // account used on the device). Best-effort — only when the plugin was
    // initialized earlier by a Google sign-in.
    if (window._googleAuthInitialized && window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
      const GoogleAuth = window.Capacitor?.Plugins?.GoogleAuth;
      if (GoogleAuth && typeof GoogleAuth.signOut === 'function') {
        try {
          await GoogleAuth.signOut();
        } catch (gErr) {
          console.warn('[GoogleAuth] Native signOut during logout:', gErr);
        }
      }
    }

    // This device has been used: never show the first-run intro again.
    try { localStorage.setItem('welcome_seen_v1', '1'); } catch (e) { /* best effort */ }
    // Clear user-specific cached data
    localStorage.removeItem('cached_current_user');
    localStorage.removeItem('cached_user_profile');
    localStorage.removeItem('cached_partner_profile');
    localStorage.removeItem('cached_family_profiles');
    localStorage.removeItem('cached_family_group');
    localStorage.removeItem('offline_transactions');
    localStorage.removeItem('offline_accounts');
    localStorage.removeItem('offline_categories');
    // Category/subcategory tombstones are deliberately NOT cleared here: they are
    // scoped per account (and separately for guest sessions) inside
    // dataIntegrityService, so logout cannot make a deleted category resurrect on
    // the next login, while other accounts/guests never inherit these tombstones.
    localStorage.removeItem('offline_transactions_owner');
    localStorage.removeItem('deleted_transactions_trash');
    localStorage.removeItem('sync_cursors_v1');
    localStorage.removeItem('sync_last_full_ts');
    localStorage.removeItem('auth_guest_mode');
    localStorage.removeItem('app_theme'); // Reset theme to default (Premium Dark) on logout
    localStorage.removeItem('account_view_mode');
    localStorage.removeItem('offline_notes');
    localStorage.removeItem('deleted_notes_trash');
    localStorage.removeItem('advisor_chat_conversations_v1');
    localStorage.removeItem('advisor_chat_active_id_v1');
    state.activeAccountMode = 'family';
    localStorage.removeItem('bg_active_modal_id');
    localStorage.removeItem('bg_active_modal_tx_id');
    localStorage.removeItem('bg_active_subcat_txs');
    localStorage.removeItem('bg_modal_scroll_top');

    // Instead of forcing a navigation (which fails offline in Android WebView with net::err_failed),
    // manually reset the application state and DOM.
    state.transactions = [];
    state.trashTransactions = [];
    state.accounts = [];
    state.categories = [];
    state.notes = [];
    state.currentUser = null;
    state.userProfile = null;
    state.partnerProfile = null;
    state.familyProfiles = [];
    state.familyGroup = null;
    state.recurringTemplates = [];
    state.deletedRecurringDates = [];
    state.notifications = [];
    state.guestMode = false;
    state.session = null;

    // Reset AI advisor conversation DOM
    const chatLog = document.getElementById('advisor-chat-log');
    if (chatLog) chatLog.innerHTML = '';
    const convList = document.getElementById('advisor-conversation-list');
    if (convList) convList.innerHTML = '';

    // Close any open modals to avoid lingering UI elements
    document.querySelectorAll('.modal-overlay').forEach(m => m.classList.remove('active'));
    document.querySelectorAll('.tx-modal-overlay').forEach(m => m.classList.remove('active'));
    document.querySelectorAll('.profile-sheet-overlay').forEach(m => m.classList.remove('active'));
    document.body.classList.remove('modal-open');

    // Show Auth UI
    const authOverlay = document.getElementById('auth-overlay');
    const formsContainer = document.getElementById('auth-forms-container');
    const authCard = document.getElementById('auth-card');
    const loadingState = document.getElementById('auth-loading-state');

    if (authOverlay) authOverlay.style.display = 'flex';
    if (formsContainer) formsContainer.style.display = 'block';
    if (authCard) authCard.style.display = 'flex';
    if (loadingState) loadingState.style.display = 'none';

    // Update main UI to clear any underlying DOM nodes
    updateUI();
    if (typeof renderNotesList === 'function') renderNotesList();

    state.isLoggingOut = false;

    // Web: forget this device's quick sign-in key and go to the landing page.
    const isNativeApp = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());
    if (!isNativeApp) {
      try { if (window.WebReturnLock) window.WebReturnLock.forget(); } catch (e) { /* best effort */ }
      try { sessionStorage.removeItem('ba_from_site'); } catch (e) { /* best effort */ }
      window.location.href = '/?landing=1';
    }
  } catch (err) {
    state.isLoggingOut = false;
    console.error('Sign out error:', err);
  }
}

// Invite links always point at the public web app, also from inside the
// Android app (where window.location is https://localhost).
const FAMILY_INVITE_WEB_BASE = 'https://www.budgetassistant.org/app';
const FAMILY_INVITE_PLAY_URL = 'https://play.google.com/store/apps/details?id=com.budgetassistant.app';

function familyInviteUrl(inviteCode) {
  return FAMILY_INVITE_WEB_BASE + '?invite=' + encodeURIComponent(String(inviteCode || '').trim().toUpperCase());
}

// One message for WhatsApp / Viber / SMS / email: the code in plain sight,
// plus the steps for someone who doesn't have the app yet.
function buildFamilyInviteMessage(inviteCode, opts) {
  opts = opts || {};
  const isEl = state.lang === 'el';
  const code = String(inviteCode || '').trim().toUpperCase();
  const familyName = opts.familyName != null ? opts.familyName : (state.familyGroup ? state.familyGroup.name : '');
  const url = familyInviteUrl(code);
  const where = familyName ? (isEl ? `στην «${familyName}»` : `"${familyName}"`) : (isEl ? 'στην οικογένειά μας' : 'our family');
  const hello = opts.email && opts.inviterName
    ? (isEl ? `Γεια σου!\n\nΟ/Η ${opts.inviterName} σε προσκαλεί ${where} στο Budget Assistant, για να βλέπετε μαζί τα έξοδα του σπιτιού.`
      : `Hi!\n\n${opts.inviterName} invites you to join ${where} on Budget Assistant, to see the household's spending together.`)
    : (isEl ? `👋 Γεια σου! Σε προσκαλώ ${where} στο Budget Assistant, για να βλέπουμε μαζί τα έξοδα του σπιτιού.`
      : `👋 Hi! I'm inviting you to join ${where} on Budget Assistant, so we can see the household's spending together.`);
  if (isEl) {
    return `${hello}\n\nΚωδικός οικογένειας: ${code}\n\nΈχεις ήδη την εφαρμογή; Πάτα εδώ:\n${url}\n\nΔεν την έχεις;\n1. Κατέβασέ την: ${FAMILY_INVITE_PLAY_URL}\n2. Κάνε εγγραφή\n3. Πάτα «Έχω κωδικό οικογένειας» και γράψε ${code}`;
  }
  return `${hello}\n\nFamily code: ${code}\n\nAlready have the app? Tap here:\n${url}\n\nDon't have it?\n1. Get it: ${FAMILY_INVITE_PLAY_URL}\n2. Sign up\n3. Tap "I have a family code" and enter ${code}`;
}

function sendFamilyInviteVia(channel, inviteCode) {
  const isEl = state.lang === 'el';
  const text = buildFamilyInviteMessage(inviteCode);
  const encodedText = encodeURIComponent(text);

  if (channel === 'whatsapp') {
    window.open(`https://api.whatsapp.com/send?text=${encodedText}`, '_blank');
  } else if (channel === 'viber') {
    window.open(`viber://forward?text=${encodedText}`, '_blank');
  } else if (channel === 'sms') {
    window.location.href = `sms:?body=${encodedText}`;
  } else if (navigator.share) {
    navigator.share({
      title: isEl ? 'Πρόσκληση στο Budget Assistant' : 'Budget Assistant Invite',
      text: text
    }).catch(err => console.log('Share canceled:', err));
  } else if (navigator.clipboard) {
    navigator.clipboard.writeText(text).then(() => {
      if (typeof showSyncToast === 'function') {
        showSyncToast(isEl ? '✓ Το μήνυμα πρόσκλησης αντεγράφη στο πρόχειρο!' : '✓ Invite message copied to clipboard!', 2500);
      }
    });
  }
}

function shareFamilyInviteCode(inviteCode) { return sendFamilyInviteVia('native', inviteCode); }

function copyDirectInviteLink(inviteCode) {
  const isEl = state.lang === 'el';
  if (!navigator.clipboard) return;
  navigator.clipboard.writeText(familyInviteUrl(inviteCode)).then(() => {
    if (typeof showSyncToast === 'function') {
      showSyncToast(isEl ? '✓ Αντεγράφη ο απευθείας σύνδεσμος πρόσκλησης!' : '✓ Direct invite link copied!', 2500);
    }
  });
}


  // Window Bindings
  window.switchAuthTab = switchAuthTab;
  window.togglePasswordVisibility = togglePasswordVisibility;
  window.openForgotPasswordModal = openForgotPasswordModal;
  window.closeForgotPasswordModal = closeForgotPasswordModal;
  window.handleForgotPasswordOverlayClick = handleForgotPasswordOverlayClick;
  window.submitForgotPasswordModal = submitForgotPasswordModal;
  window.handleForgotPassword = handleForgotPassword;
  window.openChangeEmailModal = openChangeEmailModal;
  window.handleUserEmailChange = handleUserEmailChange;
  window.openChangePasswordModal = openChangePasswordModal;
  window.handleUserPasswordChange = handleUserPasswordChange;
  window.setAuthMode = setAuthMode;
  window.formatAuthErrorMessage = formatAuthErrorMessage;
  window.showAuthStatus = showAuthStatus;
  window.clearAuthStatus = clearAuthStatus;
  window.handlePasswordAuth = handlePasswordAuth;
  window.handleMagicAuth = handleMagicAuth;
  window.handleGoogleAuth = handleGoogleAuth;
  window.handleLogout = handleLogout;
  window.sendFamilyInviteVia = sendFamilyInviteVia;
  window.buildFamilyInviteMessage = buildFamilyInviteMessage;
  window.familyInviteUrl = familyInviteUrl;
  window.shareFamilyInviteCode = shareFamilyInviteCode;
  window.copyDirectInviteLink = copyDirectInviteLink;

  return {
    switchAuthTab: switchAuthTab,
    togglePasswordVisibility: togglePasswordVisibility,
    openForgotPasswordModal: openForgotPasswordModal,
    closeForgotPasswordModal: closeForgotPasswordModal,
    handleForgotPasswordOverlayClick: handleForgotPasswordOverlayClick,
    submitForgotPasswordModal: submitForgotPasswordModal,
    handleForgotPassword: handleForgotPassword,
    openChangeEmailModal: openChangeEmailModal,
    handleUserEmailChange: handleUserEmailChange,
    openChangePasswordModal: openChangePasswordModal,
    handleUserPasswordChange: handleUserPasswordChange,
    setAuthMode: setAuthMode,
    formatAuthErrorMessage: formatAuthErrorMessage,
    showAuthStatus: showAuthStatus,
    clearAuthStatus: clearAuthStatus,
    handlePasswordAuth: handlePasswordAuth,
    handleMagicAuth: handleMagicAuth,
    handleGoogleAuth: handleGoogleAuth,
    handleLogout: handleLogout,
    sendFamilyInviteVia: sendFamilyInviteVia,
    buildFamilyInviteMessage: buildFamilyInviteMessage,
    familyInviteUrl: familyInviteUrl,
    shareFamilyInviteCode: shareFamilyInviteCode,
    copyDirectInviteLink: copyDirectInviteLink
  };
}));
