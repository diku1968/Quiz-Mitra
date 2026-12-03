import {$, clear} from '../core/dom.js';
import {fetchPublicCatalog} from '../core/selfplay-service.js';
import {fetchUserLikedQuizIds} from '../core/social-service.js';
import {isSupabaseConfigured} from '../core/supabase-client.js';
import {mountAppShell, renderQuizCard, showToast} from '../core/ui.js';
import {ASSETS, MOCK_QUIZZES} from '../data/mock-data.js';

mountAppShell({activePage: 'index'});

const heroImg = $('#hero-illustration');
if (heroImg) {
  heroImg.src = ASSETS.hero;
}

const pinForm = $('#quick-pin-form');
const pinInput = $('#quick-pin-input');
const pinError = $('#quick-pin-error');

if (pinInput) {
  pinInput.addEventListener('input', () => {
    pinInput.value = pinInput.value.replace(/\D/g, '').slice(0, 6);
    if (pinError) pinError.textContent = '';
  });
}

if (pinForm) {
  pinForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const pin = (pinInput?.value || '').trim();
    if (!/^\d{6}$/.test(pin)) {
      if (pinError) {
        pinError.textContent = 'Enter a valid 6-digit numeric game PIN.';
      }
      pinInput?.focus();
      return;
    }
    window.location.href = `./join.html?pin=${encodeURIComponent(pin)}`;
  });
}

const previewNote = $('#phase-preview-note');
const noticeDismiss = $('#dismiss-preview-notice');
if (noticeDismiss) {
  noticeDismiss.addEventListener('click', () => {
    previewNote?.classList.add('hidden');
    showToast('Explore Discover, Join Live Game, or Quiz Creator anytime.');
  });
}

async function loadFeatured() {
  const featuredGrid = $('#featured-quizzes');
  if (!featuredGrid) return;
  clear(featuredGrid);

  if (isSupabaseConfigured()) {
    previewNote?.classList.add('hidden');
    const {quizzes} = await fetchPublicCatalog({page: 1, pageSize: 3});
    if (quizzes.length > 0) {
      const likedIds = await fetchUserLikedQuizIds(quizzes.map((q) => q.id));
      for (const quiz of quizzes) {
        featuredGrid.appendChild(renderQuizCard(quiz, {liked: likedIds.has(String(quiz.id))}));
      }
      return;
    }
  }

  const publicQuizzes = MOCK_QUIZZES.filter((q) => q.visibility === 'public' && q.status === 'published').slice(0, 3);
  const likedIds = await fetchUserLikedQuizIds(publicQuizzes.map((q) => q.id));
  for (const quiz of publicQuizzes) {
    featuredGrid.appendChild(renderQuizCard(quiz, {liked: likedIds.has(String(quiz.id))}));
  }
}

loadFeatured();
