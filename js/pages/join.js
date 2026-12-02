import {$, clear, getQueryParam} from '../core/dom.js';
import {joinLiveGame, loadPlayerSession, savePlayerSession} from '../core/game-service.js';
import {
  clearLocalPlayerAvatar,
  compressClientAvatarDataUrl,
  loadLocalPlayerAvatar,
  saveLocalPlayerAvatar,
} from '../core/image-utils.js';
import {isSupabaseConfigured} from '../core/supabase-client.js';
import {createAvatarNode, mountAppShell, showToast} from '../core/ui.js';

mountAppShell({activePage: 'join', arenaMode: true});

const pinInput = $('#join-pin');
const nicknameInput = $('#join-nickname');
const form = $('#join-game-form');
const submitBtn = form?.querySelector('button[type="submit"]');
const errorBox = $('#join-error');
const avatarPreview = $('#join-avatar-preview');
const avatarInput = $('#join-avatar-input');
const avatarRemoveBtn = $('#join-avatar-remove');

let selectedAvatarUrl = loadLocalPlayerAvatar();

function renderJoinAvatar() {
  if (avatarPreview) {
    clear(avatarPreview);
    avatarPreview.appendChild(
      createAvatarNode({src: selectedAvatarUrl, name: nicknameInput?.value || 'Player', size: 'md'}),
    );
  }
  if (avatarRemoveBtn) {
    avatarRemoveBtn.classList.toggle('hidden', !selectedAvatarUrl);
  }
}

const prefilledPin = (getQueryParam('pin') || '').replace(/\D/g, '').slice(0, 6);
if (pinInput && prefilledPin) {
  pinInput.value = prefilledPin;
  if (prefilledPin.length === 6 && nicknameInput) {
    window.setTimeout(() => nicknameInput.focus(), 60);
  }
} else {
  const previous = loadPlayerSession();
  if (previous?.pin && pinInput && !pinInput.value) {
    pinInput.value = previous.pin;
  }
  if (previous?.nickname && nicknameInput && !nicknameInput.value) {
    nicknameInput.value = previous.nickname;
  }
  if (previous?.avatarUrl && !selectedAvatarUrl) {
    selectedAvatarUrl = previous.avatarUrl;
  }
}
renderJoinAvatar();

avatarInput?.addEventListener('change', async () => {
  const file = avatarInput.files?.[0];
  avatarInput.value = '';
  if (!file) return;
  const {url, error} = await compressClientAvatarDataUrl(file);
  if (error || !url) {
    showToast(error || 'Could not process player picture.', 'error');
    return;
  }
  selectedAvatarUrl = url;
  saveLocalPlayerAvatar(url);
  renderJoinAvatar();
  showToast('Player picture added!', 'success');
});

avatarRemoveBtn?.addEventListener('click', () => {
  selectedAvatarUrl = '';
  clearLocalPlayerAvatar();
  renderJoinAvatar();
});

pinInput?.addEventListener('input', () => {
  pinInput.value = pinInput.value.replace(/\D/g, '').slice(0, 6);
  errorBox?.classList.add('hidden');
});

nicknameInput?.addEventListener('input', () => {
  errorBox?.classList.add('hidden');
  renderJoinAvatar();
});

function showJoinError(message) {
  if (!errorBox) return;
  errorBox.textContent = message;
  errorBox.classList.remove('hidden');
}

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const pin = (pinInput?.value || '').trim();
  const nickname = (nicknameInput?.value || '').trim();

  if (!/^\d{6}$/.test(pin)) {
    showJoinError('Enter a valid 6-digit game PIN.');
    pinInput?.focus();
    return;
  }

  if (nickname.length < 2 || nickname.length > 24) {
    showJoinError('Nickname must be between 2 and 24 characters.');
    nicknameInput?.focus();
    return;
  }

  if (selectedAvatarUrl) {
    saveLocalPlayerAvatar(selectedAvatarUrl);
  }

  if (!isSupabaseConfigured()) {
    window.location.href = `./game-screen.html?pin=${encodeURIComponent(pin)}&nickname=${encodeURIComponent(nickname)}`;
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Joining Lobby...';
  }

  const prev = loadPlayerSession();
  const isSamePlayer =
    prev &&
    prev.pin === pin &&
    String(prev.nickname || '').trim().toLowerCase() === nickname.toLowerCase();
  const reconnectToken = isSamePlayer ? prev.reconnectToken || '' : '';
  const existingPlayerId = isSamePlayer ? prev.playerId || prev.participantId || '' : '';

  const {data, error} = await joinLiveGame({
    pin,
    nickname,
    reconnectToken,
    playerId: existingPlayerId,
    avatarUrl: selectedAvatarUrl,
  });

  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Enter Lobby';
  }

  if (error || !data?.game || !data?.player) {
    showJoinError(error || 'Invalid PIN or game session not found.');
    return;
  }

  savePlayerSession({
    gameId: data.game.id,
    pin: data.game.pin,
    participantId: data.player.id,
    playerId: data.player.id,
    nickname: data.player.nickname,
    avatarUrl: data.player.avatar_url || selectedAvatarUrl || '',
    reconnectToken: data.reconnectToken || '',
  });

  window.location.href = `./game-screen.html?game=${encodeURIComponent(data.game.id)}&pin=${encodeURIComponent(data.game.pin)}`;
});

