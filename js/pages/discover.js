import {CONFIG, getLanguageLabel} from '../core/config.js';
import {$, clear, el} from '../core/dom.js';
import {fetchCategories} from '../core/quiz-service.js';
import {fetchPublicCatalog} from '../core/selfplay-service.js';
import {fetchUserLikedQuizIds} from '../core/social-service.js';
import {isSupabaseConfigured} from '../core/supabase-client.js';
import {mountAppShell, renderQuizCard, renderSkeletonCards, renderStateBox} from '../core/ui.js';
import {MOCK_CATEGORIES, MOCK_QUIZZES} from '../data/mock-data.js';

mountAppShell({activePage: 'discover'});

const state = {
  search: '',
  category: 'all',
  language: 'all',
  page: 1,
  simulatedState: 'ready',
  categories: MOCK_CATEGORIES,
};

const searchInput = $('#discover-search');
const categoryContainer = $('#category-tabs');
const languageContainer = $('#language-tabs');
const resultsContainer = $('#discover-results');
const countSummary = $('#discover-count');
const paginationBar = $('#discover-pagination');
const statePreviewSelect = $('#state-preview-select');

let searchDebounceId = null;

function renderCategoryTabs() {
  if (!categoryContainer) return;
  clear(categoryContainer);
  const items = [{id: 'all', name: 'All Categories'}, ...state.categories];
  for (const cat of items) {
    categoryContainer.appendChild(
      el('button', {
        type: 'button',
        className: `filter-tab ${state.category === cat.id ? 'is-active' : ''}`,
        text: cat.name,
        onClick: () => {
          state.category = cat.id;
          state.page = 1;
          renderCategoryTabs();
          loadCatalog();
        },
      }),
    );
  }
}

function renderLanguageTabs() {
  if (!languageContainer) return;
  clear(languageContainer);
  const items = [{code: 'all', label: 'All Languages'}, ...CONFIG.LANGUAGES];
  for (const lang of items) {
    languageContainer.appendChild(
      el('button', {
        type: 'button',
        className: `filter-tab ${state.language === lang.code ? 'is-active' : ''}`,
        text: lang.label,
        onClick: () => {
          state.language = lang.code;
          state.page = 1;
          renderLanguageTabs();
          loadCatalog();
        },
      }),
    );
  }
}

function renderCatalogView(quizzes, totalCount, likedIds = new Set()) {
  if (!resultsContainer) return;
  clear(resultsContainer);
  clear(paginationBar);

  const totalPages = Math.max(1, Math.ceil(totalCount / CONFIG.PAGE_SIZE));
  state.page = Math.min(state.page, totalPages);

  if (countSummary) {
    const langText = state.language === 'all' ? 'All languages' : getLanguageLabel(state.language);
    countSummary.textContent = `${totalCount} public quizzes · ${langText} · Page ${state.page} of ${totalPages}`;
  }

  if (quizzes.length === 0) {
    resultsContainer.appendChild(
      renderStateBox({
        title: 'No quizzes match these filters',
        message: 'Try clearing your search query or switching to All Categories and All Languages.',
        actionLabel: 'Reset Filters',
        onAction: () => {
          state.search = '';
          state.category = 'all';
          state.language = 'all';
          state.page = 1;
          if (searchInput) searchInput.value = '';
          renderCategoryTabs();
          renderLanguageTabs();
          loadCatalog();
        },
      }),
    );
    return;
  }

  const grid = el('div', {className: 'grid-3'});
  for (const quiz of quizzes) {
    grid.appendChild(renderQuizCard(quiz, {liked: likedIds.has(String(quiz.id))}));
  }
  resultsContainer.appendChild(grid);

  if (paginationBar && totalPages > 1) {
    paginationBar.append(
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Previous',
        disabled: state.page <= 1,
        onClick: () => {
          state.page -= 1;
          loadCatalog();
        },
      }),
      el('span', {className: 'font-mono text-muted', text: `Page ${state.page} / ${totalPages}`}),
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Next',
        disabled: state.page >= totalPages,
        onClick: () => {
          state.page += 1;
          loadCatalog();
        },
      }),
    );
  }
}

async function loadCatalog() {
  if (!resultsContainer) return;
  clear(resultsContainer);
  clear(paginationBar);

  if (state.simulatedState === 'loading') {
    if (countSummary) countSummary.textContent = 'Loading public quizzes...';
    resultsContainer.appendChild(renderSkeletonCards(3));
    return;
  }

  if (state.simulatedState === 'error') {
    if (countSummary) countSummary.textContent = 'Unable to reach quiz catalog';
    resultsContainer.appendChild(
      renderStateBox({
        title: 'Could not load public quizzes',
        message: 'Check your connection or retry. If the Supabase Free project is waking from inactivity, wait a few seconds and try again.',
        actionLabel: 'Retry Catalog',
        onAction: () => {
          state.simulatedState = 'ready';
          if (statePreviewSelect) statePreviewSelect.value = 'ready';
          loadCatalog();
        },
      }),
    );
    return;
  }

  if (state.simulatedState === 'limit') {
    if (countSummary) countSummary.textContent = 'Service temporarily paused';
    resultsContainer.appendChild(
      renderStateBox({
        title: 'Free-tier usage limit or project pause reached',
        message: 'Dhiren Pathak Present Quiz Mitra runs strictly on free-tier infrastructure and never switches to paid billing automatically. Please try again later.',
        actionLabel: 'Back to Catalog',
        onAction: () => {
          state.simulatedState = 'ready';
          if (statePreviewSelect) statePreviewSelect.value = 'ready';
          loadCatalog();
        },
      }),
    );
    return;
  }

  if (isSupabaseConfigured()) {
    if (countSummary) countSummary.textContent = 'Loading public quizzes...';
    resultsContainer.appendChild(renderSkeletonCards(3));

    const {quizzes, totalCount, error} = await fetchPublicCatalog({
      search: state.search,
      categoryId: state.category,
      language: state.language,
      page: state.page,
      pageSize: CONFIG.PAGE_SIZE,
    });

    if (error) {
      clear(resultsContainer);
      resultsContainer.appendChild(
        renderStateBox({
          title: 'Could not load public quizzes',
          message: error,
          actionLabel: 'Retry',
          onAction: () => loadCatalog(),
        }),
      );
      return;
    }

    const likedIds = await fetchUserLikedQuizIds(quizzes.map((q) => q.id));
    renderCatalogView(quizzes, totalCount, likedIds);
    return;
  }

  // Local mock fallback when Supabase credentials are not yet set
  const query = state.search.trim().toLowerCase();
  const filtered = MOCK_QUIZZES.filter((quiz) => {
    if (quiz.visibility !== 'public' || quiz.status !== 'published') return false;
    if (state.category !== 'all' && quiz.categoryId !== state.category) return false;
    if (state.language !== 'all' && quiz.language !== state.language) return false;
    if (query) {
      const hay = `${quiz.title} ${quiz.description} ${quiz.category} ${quiz.author}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const start = (state.page - 1) * CONFIG.PAGE_SIZE;
  const pageItems = filtered.slice(start, start + CONFIG.PAGE_SIZE);
  const likedIds = await fetchUserLikedQuizIds(pageItems.map((q) => q.id));
  renderCatalogView(pageItems, filtered.length, likedIds);
}

searchInput?.addEventListener('input', (event) => {
  state.search = event.target.value;
  state.page = 1;
  window.clearTimeout(searchDebounceId);
  searchDebounceId = window.setTimeout(() => {
    loadCatalog();
  }, 200);
});

statePreviewSelect?.addEventListener('change', (event) => {
  state.simulatedState = event.target.value;
  loadCatalog();
});

async function initDiscover() {
  if (isSupabaseConfigured()) {
    if (statePreviewSelect) statePreviewSelect.classList.add('hidden');
    const {categories} = await fetchCategories();
    if (categories.length > 0) {
      state.categories = categories;
    }
  }
  renderCategoryTabs();
  renderLanguageTabs();
  loadCatalog();
}

initDiscover();
