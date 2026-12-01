import {
  getCurrentProfile,
  isAuthAvailable,
  requestPasswordReset,
  signOut,
  updateProfile,
} from '../core/auth-service.js';
import {$, clear} from '../core/dom.js';
import {
  clearLocalPlayerAvatar,
  compressClientAvatarDataUrl,
  loadLocalPlayerAvatar,
  saveLocalPlayerAvatar,
  uploadProfileAvatar,
} from '../core/image-utils.js';
import {createAvatarNode, mountAppShell, showToast} from '../core/ui.js';

mountAppShell({activePage: 'profile'});

const form = $('#profile-form');
const alertBox = $('#profile-alert');
const nameInput = $('#profile-display-name');
const emailInput = $('#profile-email');
const langSelect = $('#profile-language');
const roleReadout = document.querySelector('#profile-form strong.font-mono');
const resetBtn = $('#profile-reset-password');
const logoutBtn = $('#profile-logout-btn');
const avatarPreview = $('#profile-avatar-preview');
const avatarInput = $('#profile-avatar-input');
const avatarRemoveBtn = $('#profile-avatar-remove');

let activeEmail = '';
let activeUserId = '';
let activeAvatarUrl = loadLocalPlayerAvatar();

function renderProfileAvatar() {
  if (avatarPreview) {
    clear(avatarPreview);
    avatarPreview.appendChild(
      createAvatarNode({src: activeAvatarUrl, name: nameInput?.value || 'Player', size: 'lg'}),
    );
  }
  if (avatarRemoveBtn) {
    avatarRemoveBtn.classList.toggle('hidden', !activeAvatarUrl);
  }
}

function showProfileAlert(message, type = 'info') {
  if (!alertBox) return;
  alertBox.className = `form-alert is-${type}`;
  alertBox.textContent = message;
  alertBox.classList.remove('hidden');
}

avatarInput?.addEventListener('change', async () => {
  const file = avatarInput.files?.[0];
  avatarInput.value = '';
  if (!file) return;

  showProfileAlert('Uploading your profile picture...', 'info');
  const res =
    isAuthAvailable() && activeUserId
      ? await uploadProfileAvatar(file, activeUserId)
      : await compressClientAvatarDataUrl(file);

  if (res.error || !res.url) {
    showProfileAlert(res.error || 'Could not upload picture.', 'error');
    return;
  }

  activeAvatarUrl = res.url;
  saveLocalPlayerAvatar(activeAvatarUrl);
  renderProfileAvatar();

  if (isAuthAvailable() && activeUserId) {
    const {error} = await updateProfile({avatarUrl: activeAvatarUrl});
    if (error) {
      showProfileAlert(error, 'error');
      return;
    }
  }
  showProfileAlert('Profile picture saved!', 'success');
  showToast('Profile picture updated.', 'success');
});

avatarRemoveBtn?.addEventListener('click', async () => {
  activeAvatarUrl = '';
  clearLocalPlayerAvatar();
  renderProfileAvatar();
  if (isAuthAvailable() && activeUserId) {
    const {error} = await updateProfile({avatarUrl: null});
    if (error) {
      showProfileAlert(error, 'error');
      return;
    }
  }
  showProfileAlert('Profile picture removed.', 'info');
});

async function loadProfile() {
  renderProfileAvatar();

  if (!isAuthAvailable()) {
    showProfileAlert(
      'Supabase credentials are not configured yet (see supabase/SETUP_PHASE2.md). Showing preview profile layout.',
      'info',
    );
    return;
  }

  const {user, profile, error} = await getCurrentProfile();
  if (error) {
    showProfileAlert(error, 'error');
    return;
  }
  if (!user) {
    window.location.href = './login.html';
    return;
  }

  activeUserId = user.id;
  activeEmail = user.email || '';
  if (emailInput) emailInput.value = activeEmail;
  if (nameInput && profile?.display_name) nameInput.value = profile.display_name;
  if (langSelect && profile?.preferred_language) langSelect.value = profile.preferred_language;
  if (roleReadout && profile?.role) roleReadout.textContent = profile.role;
  if (profile?.avatar_url) {
    activeAvatarUrl = profile.avatar_url;
    saveLocalPlayerAvatar(activeAvatarUrl);
  }
  renderProfileAvatar();
}

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const displayName = (nameInput?.value || '').trim();
  const preferredLanguage = langSelect?.value || 'en';

  if (displayName.length < 2 || displayName.length > 60) {
    showProfileAlert('Display name must be between 2 and 60 characters.', 'error');
    return;
  }

  if (!isAuthAvailable()) {
    showProfileAlert('Configure your Supabase project in .env to persist profile updates.', 'info');
    return;
  }

  const submitBtn = form.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;
  const {profile, error} = await updateProfile({displayName, preferredLanguage, avatarUrl: activeAvatarUrl || null});
  if (submitBtn) submitBtn.disabled = false;

  if (error) {
    showProfileAlert(error, 'error');
    return;
  }

  if (roleReadout && profile?.role) roleReadout.textContent = profile.role;
  renderProfileAvatar();
  showProfileAlert('Profile saved.', 'success');
  showToast('Profile updated.', 'success');
});

resetBtn?.addEventListener('click', async () => {
  if (!isAuthAvailable() || !activeEmail) {
    showToast('Configure Supabase Auth in .env to request password reset emails.');
    return;
  }
  const {error} = await requestPasswordReset(activeEmail);
  if (error) {
    showProfileAlert(error, 'error');
    return;
  }
  showProfileAlert(`Password reset link sent to ${activeEmail}.`, 'success');
});

logoutBtn?.addEventListener('click', async () => {
  if (!isAuthAvailable()) {
    showToast('Configure Supabase Auth in .env to sign out of live sessions.');
    return;
  }
  const {error} = await signOut();
  if (error) {
    showProfileAlert(error, 'error');
    return;
  }
  window.location.href = './index.html';
});

loadProfile();

