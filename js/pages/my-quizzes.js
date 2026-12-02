import {getCurrentProfile, isAdminUser, isAuthAvailable} from '../core/auth-service.js';
import {CONFIG} from '../core/config.js';
import {$, clear, el} from '../core/dom.js';
import {deleteQuiz, fetchOwnedQuizzes, setQuizStatus} from '../core/quiz-service.js';
import {mountAppShell, renderQuizCard, renderSkeletonCards, renderStateBox, showToast} from '../core/ui.js';
import {MOCK_QUIZZES} from '../data/mock-data.js';

mountAppShell({activePage: 'my-quizzes'});

const state = {
  filter: 'all',
  page: 1,
  scopeAll: false,
  user: null,
  profile: null,
  pendingDeleteId: null,
  mockQuizzes: [MOCK_QUIZZES[0], MOCK_QUIZZES[1], MOCK_QUIZZES[6]],
};

const tabsWrap = $('#my-quiz-tabs');
const listWrap = $('#my-quizzes-grid');
const paginationWrap = $('#my-quizzes-pagination');
const alertBox = $('#my-quizzes-alert');
const adminScopeBtn = $('#toggle-admin-scope');
const deleteModal = $('#delete-modal');
const deleteMsg = $('#delete-modal-message');
const cancelDeleteBtn = $('#cancel-delete-btn');
const confirmDeleteBtn = $('#confirm-delete-btn');

function showAlert(msg, type = 'info') {
  if (!alertBox) return;
  alertBox.className = `form-alert is-${type}`;
  alertBox.textContent = msg;
  alertBox.classList.remove('hidden');
}

function renderTabs() {
  if (!tabsWrap) return;
  clear(tabsWrap);
  const filters = [
    {id: 'all', label: 'All'},
    {id: 'published', label: 'Published'},
    {id: 'draft', label: 'Drafts'},
    {id: 'private', label: 'Private'},
  ];
  for (const f of filters) {
    tabsWrap.appendChild(
      el('button', {
        type: 'button',
        className: `filter-tab ${state.filter === f.id ? 'is-active' : ''}`,
        text: f.label,
        onClick: () => {
          state.filter = f.id;
          state.page = 1;
          renderTabs();
          loadQuizzes();
        },
      }),
    );
  }
}

function openDeleteModal(quiz) {
  state.pendingDeleteId = quiz.id;
  if (deleteMsg) {
    deleteMsg.textContent = `Delete "${quiz.title}"? This permanently removes the quiz, all questions, and all isolated answer keys.`;
  }
  deleteModal?.classList.remove('hidden');
}

function closeDeleteModal() {
  state.pendingDeleteId = null;
  deleteModal?.classList.add('hidden');
}

function renderQuizCards(quizzes, totalCount) {
  if (!listWrap) return;
  clear(listWrap);
  clear(paginationWrap);

  if (quizzes.length === 0) {
    listWrap.appendChild(
      renderStateBox({
        title: 'No quizzes found in this view',
        message: 'Create a new multilingual quiz in English, Hindi, or Gujarati to host live or share in Self Play.',
        actionLabel: 'Create Quiz',
        actionHref: './create-quiz.html',
      }),
    );
    return;
  }

  const grid = el('div', {className: 'grid-3'});
  for (const quiz of quizzes) {
    const isPublished = quiz.status === 'published';
    const actions = el('div', {className: 'cluster'}, [
      el('a', {
        href: `./create-quiz.html?edit=${encodeURIComponent(quiz.id)}`,
        className: 'btn btn-secondary btn-sm',
        text: 'Edit',
      }),
      isPublished
        ? el('a', {
            href: `./host.html?quiz=${encodeURIComponent(quiz.id)}`,
            className: 'btn btn-primary btn-sm',
            text: 'Host',
          })
        : null,
      el('button', {
        type: 'button',
        className: isPublished ? 'btn btn-ghost btn-sm' : 'btn btn-accent btn-sm',
        text: isPublished ? 'Unpublish' : 'Publish',
        onClick: async () => {
          if (!isAuthAvailable()) {
            showToast('Configure Supabase & deploy publish-quiz Edge Function to update status.');
            return;
          }
          const action = isPublished ? 'unpublish' : 'publish';
          const {error} = await setQuizStatus(quiz.id, action);
          if (error) {
            showAlert(error, 'error');
            return;
          }
          showToast(isPublished ? 'Quiz unpublished.' : 'Quiz published.', 'success');
          loadQuizzes();
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-sm',
        text: 'Delete',
        onClick: () => openDeleteModal(quiz),
      }),
    ]);

    grid.appendChild(renderQuizCard(quiz, {customActions: actions}));
  }
  listWrap.appendChild(grid);

  const totalPages = Math.max(1, Math.ceil(totalCount / CONFIG.PAGE_SIZE));
  if (paginationWrap && totalPages > 1) {
    paginationWrap.append(
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Previous',
        disabled: state.page <= 1,
        onClick: () => {
          state.page -= 1;
          loadQuizzes();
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
          loadQuizzes();
        },
      }),
    );
  }
}

async function loadQuizzes() {
  if (!listWrap) return;

  if (!isAuthAvailable()) {
    const filtered = state.mockQuizzes.filter((q) => {
      if (state.filter === 'published') return q.status === 'published';
      if (state.filter === 'draft') return q.status === 'draft';
      if (state.filter === 'private') return q.visibility === 'private';
      return true;
    });
    renderQuizCards(filtered, filtered.length);
    return;
  }

  clear(listWrap);
  listWrap.appendChild(renderSkeletonCards(3));

  const {quizzes, totalCount, error} = await fetchOwnedQuizzes({
    userId: state.user.id,
    scopeAll: state.scopeAll && isAdminUser(state.user, state.profile),
    filter: state.filter,
    page: state.page,
    pageSize: CONFIG.PAGE_SIZE,
  });

  if (error) {
    clear(listWrap);
    listWrap.appendChild(
      renderStateBox({
        title: 'Could not load quizzes',
        message: error,
        actionLabel: 'Retry',
        onAction: () => loadQuizzes(),
      }),
    );
    return;
  }

  renderQuizCards(quizzes, totalCount);
}

cancelDeleteBtn?.addEventListener('click', closeDeleteModal);

confirmDeleteBtn?.addEventListener('click', async () => {
  const targetId = state.pendingDeleteId;
  if (!targetId) return;

  if (!isAuthAvailable()) {
    state.mockQuizzes = state.mockQuizzes.filter((q) => q.id !== targetId);
    closeDeleteModal();
    loadQuizzes();
    showToast('Removed from local Phase 3 preview list. Configure Supabase to delete in PostgreSQL.');
    return;
  }

  confirmDeleteBtn.disabled = true;
  const {error} = await deleteQuiz(targetId);
  confirmDeleteBtn.disabled = false;
  closeDeleteModal();

  if (error) {
    showAlert(error, 'error');
    return;
  }
  showToast('Quiz deleted.', 'success');
  loadQuizzes();
});

adminScopeBtn?.addEventListener('click', () => {
  state.scopeAll = !state.scopeAll;
  state.page = 1;
  adminScopeBtn.textContent = state.scopeAll ? 'Show Only My Quizzes' : 'Show All Platform Quizzes';
  loadQuizzes();
});

async function initMyQuizzes() {
  renderTabs();
  if (!isAuthAvailable()) {
    showAlert('Supabase credentials not configured yet. Displaying preview quizzes.', 'info');
    loadQuizzes();
    return;
  }

  const {user, profile, error} = await getCurrentProfile();
  if (error) {
    showAlert(error, 'error');
    return;
  }
  if (!user) {
    window.location.href = './login.html';
    return;
  }

  state.user = user;
  state.profile = profile;
  if (isAdminUser(user, profile) && adminScopeBtn) {
    adminScopeBtn.classList.remove('hidden');
  }
  loadQuizzes();
}

initMyQuizzes();
