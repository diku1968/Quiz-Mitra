import {callAdminModeration} from '../core/admin-service.js';
import {getCurrentProfile, isAdminUser, isAuthAvailable} from '../core/auth-service.js';
import {$, clear, el} from '../core/dom.js';
import {mountAppShell, renderStateBox, showToast} from '../core/ui.js';
import {MOCK_ADMIN_REPORTS, MOCK_ADMIN_STATS, MOCK_ADMIN_USERS, MOCK_CATEGORIES, MOCK_QUIZZES} from '../data/mock-data.js';
import {createInitialImportState, renderAdminImportPanel} from './admin-import.js';

mountAppShell({activePage: 'admin'});

const statUsers = $('#stat-users');
const statQuizzes = $('#stat-quizzes');
const statGames = $('#stat-games');
const statAttempts = $('#stat-attempts');
const tabsEl = $('#admin-tabs');
const panelEl = $('#admin-panel');
const infoNotice = document.querySelector('.form-alert.is-info');

const liveMode = isAuthAvailable();

const adminState = {
  activeTab: 'moderation',
  stats: MOCK_ADMIN_STATS,
  quizzes: MOCK_QUIZZES,
  categories: MOCK_CATEGORIES,
  users: MOCK_ADMIN_USERS,
  reports: MOCK_ADMIN_REPORTS,
  importState: createInitialImportState(),
};

function updateKpis() {
  if (statUsers) statUsers.textContent = Number(adminState.stats.totalUsers || 0).toLocaleString();
  if (statQuizzes) statQuizzes.textContent = Number(adminState.stats.publishedQuizzes || 0).toLocaleString();
  if (statGames) statGames.textContent = Number(adminState.stats.liveGamesHosted || 0).toLocaleString();
  if (statAttempts) statAttempts.textContent = Number(adminState.stats.quizAttempts || 0).toLocaleString();
}

async function runAdminAction(payload, successMsg) {
  if (!liveMode) {
    showToast('Configure Supabase & deploy moderate-quiz Edge Function to execute admin actions.');
    return;
  }
  const {error} = await callAdminModeration(payload);
  if (error) {
    showToast(error, 'error');
    return;
  }
  showToast(successMsg, 'success');
  await refreshAdminDashboard();
}

function renderTabs() {
  if (!tabsEl) return;
  clear(tabsEl);
  const tabs = [
    {id: 'moderation', label: 'Quiz Moderation'},
    {id: 'import', label: 'Import Questions'},
    {id: 'categories', label: 'Categories'},
    {id: 'users', label: 'Users'},
    {id: 'reports', label: 'Reports'},
  ];
  for (const t of tabs) {
    tabsEl.appendChild(
      el('button', {
        type: 'button',
        className: `filter-tab ${adminState.activeTab === t.id ? 'is-active' : ''}`,
        text: t.label,
        onClick: () => {
          adminState.activeTab = t.id;
          renderTabs();
          renderPanel();
        },
      }),
    );
  }
}

function renderPanel() {
  if (!panelEl) return;
  clear(panelEl);

  if (adminState.activeTab === 'import') {
    renderAdminImportPanel({
      container: panelEl,
      state: adminState.importState,
      quizzes: adminState.quizzes,
      categories: adminState.categories,
      onImportComplete: async () => {
        if (liveMode) {
          await refreshAdminDashboard({keepActivePanel: true});
        }
      },
    });
    return;
  }

  if (adminState.activeTab === 'moderation') {
    const tbody = el(
      'tbody',
      {},
      adminState.quizzes.map((q) =>
        el('tr', {}, [
          el('td', {text: q.title}),
          el('td', {text: q.profiles?.display_name || q.author || 'Creator'}),
          el('td', {text: q.categories?.name || q.category || 'General'}),
          el('td', {text: `${q.status} · ${q.visibility}`}),
          el('td', {}, [
            el('div', {className: 'cluster'}, [
              el('button', {
                type: 'button',
                className: 'btn btn-accent btn-sm',
                text: 'Approve',
                onClick: () => runAdminAction({action: 'approve', quizId: q.id}, 'Quiz approved & published.'),
              }),
              el('button', {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                text: 'Unpublish',
                onClick: () => runAdminAction({action: 'unpublish', quizId: q.id}, 'Quiz unpublished.'),
              }),
              el('button', {
                type: 'button',
                className: 'btn btn-ghost btn-sm',
                text: 'Reject',
                onClick: () =>
                  runAdminAction(
                    {action: 'reject', quizId: q.id, note: 'Flagged during admin moderation review.'},
                    'Quiz rejected.',
                  ),
              }),
            ]),
          ]),
        ]),
      ),
    );
    panelEl.appendChild(
      el('div', {className: 'table-wrap'}, [
        el('table', {className: 'data-table'}, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', {text: 'Quiz Title'}),
              el('th', {text: 'Author'}),
              el('th', {text: 'Category'}),
              el('th', {text: 'Status'}),
              el('th', {text: 'Actions'}),
            ]),
          ]),
          tbody,
        ]),
      ]),
    );
    return;
  }

  if (adminState.activeTab === 'categories') {
    const nameInput = el('input', {type: 'text', className: 'input', maxlength: '60', placeholder: 'New category name...'});
    const addForm = el(
      'form',
      {
        className: 'cluster',
        onSubmit: async (e) => {
          e.preventDefault();
          const name = nameInput.value.trim();
          if (name.length < 2) {
            showToast('Enter a category name (at least 2 characters).', 'error');
            return;
          }
          await runAdminAction({action: 'create_category', name}, `Category "${name}" created.`);
          nameInput.value = '';
        },
      },
      [
        nameInput,
        el('button', {type: 'submit', className: 'btn btn-primary btn-sm', text: 'Add Category'}),
      ],
    );

    const tbody = el(
      'tbody',
      {},
      adminState.categories.map((c) => {
        const active = c.is_active ?? c.isActive ?? true;
        return el('tr', {}, [
          el('td', {text: c.name}),
          el('td', {className: 'font-mono', text: c.slug}),
          el('td', {className: 'font-mono', text: active ? 'active' : 'hidden'}),
          el('td', {}, [
            el('button', {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              text: active ? 'Disable' : 'Enable',
              onClick: () =>
                runAdminAction(
                  {action: 'toggle_category', categoryId: c.id, isActive: !active},
                  active ? 'Category disabled.' : 'Category enabled.',
                ),
            }),
          ]),
        ]);
      }),
    );

    panelEl.appendChild(
      el('div', {className: 'stack-md'}, [
        el('div', {className: 'between'}, [el('h2', {text: 'Manage Categories'}), addForm]),
        el('div', {className: 'table-wrap'}, [
          el('table', {className: 'data-table'}, [
            el('thead', {}, [
              el('tr', {}, [el('th', {text: 'Name'}), el('th', {text: 'Slug'}), el('th', {text: 'State'}), el('th', {text: 'Action'})]),
            ]),
            tbody,
          ]),
        ]),
      ]),
    );
    return;
  }

  if (adminState.activeTab === 'users') {
    const tbody = el(
      'tbody',
      {},
      adminState.users.map((u) => {
        const active = u.is_active ?? u.active ?? true;
        return el('tr', {}, [
          el('td', {text: u.display_name || u.name || 'User'}),
          el('td', {className: 'font-mono', text: u.role}),
          el('td', {className: 'font-mono', text: active ? 'active' : 'suspended'}),
          el('td', {}, [
            u.role === 'admin'
              ? el('span', {className: 'text-muted', text: 'Protected Admin'})
              : el('button', {
                  type: 'button',
                  className: active ? 'btn btn-ghost btn-sm' : 'btn btn-accent btn-sm',
                  text: active ? 'Suspend' : 'Reactivate',
                  onClick: () =>
                    runAdminAction(
                      {action: 'toggle_user_active', userId: u.id, isActive: !active},
                      active ? 'User account suspended.' : 'User account reactivated.',
                    ),
                }),
          ]),
        ]);
      }),
    );
    panelEl.appendChild(
      el('div', {className: 'table-wrap'}, [
        el('table', {className: 'data-table'}, [
          el('thead', {}, [
            el('tr', {}, [el('th', {text: 'Display Name'}), el('th', {text: 'Role'}), el('th', {text: 'Status'}), el('th', {text: 'Action'})]),
          ]),
          tbody,
        ]),
      ]),
    );
    return;
  }

  const tbody = el(
    'tbody',
    {},
    adminState.reports.map((r) =>
      el('tr', {}, [
        el('td', {text: r.quizzes?.title || r.target || 'Reported Quiz'}),
        el('td', {text: r.reason}),
        el('td', {text: r.reporter?.display_name || r.reporter || 'User'}),
        el('td', {className: 'font-mono', text: r.status}),
        el('td', {}, [
          el('div', {className: 'cluster'}, [
            el('button', {
              type: 'button',
              className: 'btn btn-accent btn-sm',
              text: 'Resolve',
              onClick: () =>
                runAdminAction({action: 'update_report', reportId: r.id, status: 'resolved'}, 'Report marked resolved.'),
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              text: 'Dismiss',
              onClick: () =>
                runAdminAction({action: 'update_report', reportId: r.id, status: 'dismissed'}, 'Report dismissed.'),
            }),
          ]),
        ]),
      ]),
    ),
  );
  panelEl.appendChild(
    el('div', {className: 'table-wrap'}, [
      el('table', {className: 'data-table'}, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', {text: 'Target Quiz'}),
            el('th', {text: 'Reason'}),
            el('th', {text: 'Reporter'}),
            el('th', {text: 'Status'}),
            el('th', {text: 'Actions'}),
          ]),
        ]),
        tbody,
      ]),
    ]),
  );
}

async function refreshAdminDashboard({keepActivePanel = false} = {}) {
  const {data, error} = await callAdminModeration({action: 'get_dashboard'});
  if (error || !data) {
    if (panelEl && !keepActivePanel) {
      clear(panelEl);
      panelEl.appendChild(
        renderStateBox({
          title: 'Admin console unavailable',
          message: error || 'Unable to load platform statistics.',
          actionLabel: 'Retry',
          onAction: () => refreshAdminDashboard(),
        }),
      );
    }
    return;
  }
  adminState.stats = data.stats || adminState.stats;
  adminState.quizzes = data.quizzes || [];
  adminState.categories = data.categories || [];
  adminState.users = data.users || [];
  adminState.reports = data.reports || [];
  updateKpis();
  if (!keepActivePanel) {
    renderPanel();
  }
}

async function initAdmin() {
  renderTabs();
  if (!liveMode) {
    updateKpis();
    renderPanel();
    return;
  }

  const {user, profile, error} = await getCurrentProfile();
  if (error) {
    if (infoNotice) {
      infoNotice.className = 'form-alert is-error';
      infoNotice.textContent = error;
    }
    return;
  }
  if (!user) {
    window.location.href = './login.html';
    return;
  }
  if (!isAdminUser(user, profile)) {
    if (infoNotice) infoNotice.classList.add('hidden');
    if (tabsEl) clear(tabsEl);
    if (panelEl) {
      clear(panelEl);
      panelEl.appendChild(
        renderStateBox({
          title: 'Access Denied — Admin Only',
          message: 'Your account does not have Administrator privileges. All admin operations are enforced strictly on the server.',
          actionLabel: 'Return to Dashboard',
          actionHref: './dashboard.html',
        }),
      );
    }
    return;
  }

  if (infoNotice) {
    infoNotice.textContent = `Signed in as Administrator (${profile.display_name}). All moderation actions are verified server-side.`;
  }
  await refreshAdminDashboard();
}

initAdmin();
