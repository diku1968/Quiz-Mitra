import {
  completeAuthRedirectFromUrl,
  getSession,
  isAuthAvailable,
  requestPasswordReset,
  signIn,
  signUp,
  subscribeAuthState,
  updatePassword,
} from '../core/auth-service.js';
import {$, getQueryParam} from '../core/dom.js';
import {mountAppShell, showToast} from '../core/ui.js';

const mode = document.body.dataset.authPage || 'login';
mountAppShell({activePage: mode});

const form = $('#auth-form');
const submitBtn = form?.querySelector('button[type="submit"]');
const alertBox = $('#auth-alert');
const resetToggle = $('#toggle-reset-panel');
const resetPanel = $('#reset-panel');
const resetForm = $('#reset-form');
const recoveryPanel = $('#recovery-panel');
const recoveryForm = $('#recovery-form');

function showAlert(message, type = 'info') {
  if (!alertBox) return;
  alertBox.className = `form-alert is-${type}`;
  alertBox.textContent = message;
  alertBox.classList.remove('hidden');
}

function setSubmitting(button, busy, idleText, busyText) {
  if (!button) return;
  button.disabled = busy;
  button.textContent = busy ? busyText : idleText;
}

const isRecoveryMode = getQueryParam('mode') === 'recovery' || window.location.hash.includes('type=recovery');

async function initAuthPage() {
  if (!isAuthAvailable()) {
    showAlert(
      'Supabase project credentials are not configured yet. Set VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, and VITE_SITE_URL (see supabase/SETUP_PHASE2.md).',
      'info',
    );
    return;
  }

  const callbackResult = await completeAuthRedirectFromUrl();
  if (callbackResult.error) {
    showAlert(callbackResult.error, 'error');
  } else if (callbackResult.confirmedNeedsSignIn || getQueryParam('confirmed') === '1') {
    showAlert('Email confirmed! Sign in with your email and password to access your dashboard.', 'success');
  }

  if (mode === 'login' && isRecoveryMode && recoveryPanel) {
    recoveryPanel.classList.remove('hidden');
    showAlert('Enter your new password below to complete account recovery.', 'info');
  }

  const unsub = subscribeAuthState((event) => {
    if (event === 'PASSWORD_RECOVERY' && recoveryPanel) {
      recoveryPanel.classList.remove('hidden');
      showAlert('Recovery link verified. Set your new password below.', 'info');
    }
  });
  window.addEventListener('pagehide', unsub, {once: true});

  if (!isRecoveryMode) {
    const {session} = await getSession();
    if (session?.user) {
      window.location.href = './dashboard.html';
    }
  }
}

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = ($('#email')?.value || '').trim();
  const password = $('#password')?.value || '';
  const displayName = ($('#display-name')?.value || '').trim();
  const preferredLanguage = $('#preferred-language')?.value || 'en';

  if (mode === 'signup' && (displayName.length < 2 || displayName.length > 60)) {
    showAlert('Display name must be between 2 and 60 characters.', 'error');
    return;
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showAlert('Please enter a valid email address.', 'error');
    return;
  }
  if (password.length < 8) {
    showAlert('Password must be at least 8 characters long.', 'error');
    return;
  }

  if (!isAuthAvailable()) {
    showAlert(
      'Cannot authenticate yet: configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in your environment (see supabase/SETUP_PHASE2.md).',
      'info',
    );
    return;
  }

  if (mode === 'signup') {
    setSubmitting(submitBtn, true, 'Create Account', 'Creating account...');
    const {data, error} = await signUp({email, password, displayName, preferredLanguage});
    setSubmitting(submitBtn, false, 'Create Account', 'Creating account...');
    if (error) {
      showAlert(error, 'error');
      return;
    }
    if (data?.session) {
      window.location.href = './dashboard.html';
    } else {
      showAlert('Account created! Please check your email inbox to confirm your address before signing in.', 'success');
    }
    return;
  }

  setSubmitting(submitBtn, true, 'Sign In', 'Signing in...');
  const {error} = await signIn({email, password});
  setSubmitting(submitBtn, false, 'Sign In', 'Signing in...');
  if (error) {
    showAlert(error, 'error');
    return;
  }
  window.location.href = './dashboard.html';
});

resetToggle?.addEventListener('click', () => {
  resetPanel?.classList.toggle('hidden');
});

resetForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const resetEmail = ($('#reset-email')?.value || '').trim();
  if (!resetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resetEmail)) {
    showAlert('Enter the account email address to request a password reset.', 'error');
    return;
  }
  if (!isAuthAvailable()) {
    showAlert('Configure your Supabase project in .env to enable password reset emails.', 'info');
    return;
  }
  const btn = resetForm.querySelector('button[type="submit"]');
  setSubmitting(btn, true, 'Send Reset Link', 'Sending...');
  const {error} = await requestPasswordReset(resetEmail);
  setSubmitting(btn, false, 'Send Reset Link', 'Sending...');
  if (error) {
    showAlert(error, 'error');
    return;
  }
  showAlert('If an account exists for that email, a password reset link has been sent.', 'success');
  showToast('Password reset link requested.', 'success');
});

recoveryForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const newPassword = $('#new-password')?.value || '';
  if (newPassword.length < 8) {
    showAlert('New password must be at least 8 characters long.', 'error');
    return;
  }
  const btn = recoveryForm.querySelector('button[type="submit"]');
  setSubmitting(btn, true, 'Update Password', 'Updating...');
  const {error} = await updatePassword(newPassword);
  setSubmitting(btn, false, 'Update Password', 'Updating...');
  if (error) {
    showAlert(error, 'error');
    return;
  }
  showAlert('Password updated successfully. Redirecting to your dashboard...', 'success');
  window.setTimeout(() => {
    window.location.href = './dashboard.html';
  }, 1200);
});

initAuthPage();
