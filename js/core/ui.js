import {getCurrentProfile, isAdminUser, isAuthAvailable, subscribeAuthState} from './auth-service.js';
import {CONFIG, getLanguageLabel} from './config.js';
import {clear, el, safeImageUrl} from './dom.js';
import {loadLocalPlayerAvatar} from './image-utils.js';
import {toggleQuizLike} from './social-service.js';

export function createAvatarNode({src = '', name = 'P', size = 'sm'} = {}) {
  const safeSrc = safeImageUrl(src);
  const initials = String(name || 'P')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0))
    .join('')
    .toUpperCase() || 'P';

  const wrap = el('span', {className: `avatar-circle avatar-${size}`, 'aria-hidden': 'true'});
  if (safeSrc) {
    const img = el('img', {
      src: safeSrc,
      alt: '',
      referrerPolicy: 'no-referrer',
    });
    img.addEventListener('error', () => {
      img.style.display = 'none';
      img.remove();
      wrap.textContent = initials;
    });
    wrap.appendChild(img);
  } else {
    wrap.textContent = initials;
  }
  return wrap;
}

export const KAHOOT_SHAPES = [
  {letter: 'A', shape: '▲', label: 'Triangle A'},
  {letter: 'B', shape: '◆', label: 'Diamond B'},
  {letter: 'C', shape: '●', label: 'Circle C'},
  {letter: 'D', shape: '■', label: 'Square D'},
];

const TILE_SHAPES = KAHOOT_SHAPES;

function createBrandLogo(sizeClass = '') {
  const safeSrc = safeImageUrl(CONFIG.BRAND_LOGO_URL);
  const wrap = el('span', {
    className: `avatar-circle brand-mark brand-logo-photo ${sizeClass}`.trim(),
    'aria-hidden': 'true',
  });
  if (safeSrc) {
    const img = el('img', {
      src: safeSrc,
      alt: `${CONFIG.APP_NAME} logo`,
      referrerPolicy: 'no-referrer',
    });
    img.addEventListener('error', () => {
      img.style.display = 'none';
      img.remove();
      wrap.textContent = 'DP';
    });
    wrap.appendChild(img);
  } else {
    wrap.textContent = 'DP';
  }
  return wrap;
}

export function mountAppShell({activePage = '', arenaMode = false} = {}) {
  if (arenaMode) {
    document.body.classList.add('arena-body');
  }

  const navItems = [
    {href: './discover.html', label: 'Discover', id: 'discover'},
    {href: './join.html', label: 'Join Game', id: 'join'},
    {href: './create-quiz.html', label: 'Create', id: 'create-quiz'},
    {href: './dashboard.html', label: 'Dashboard', id: 'dashboard'},
  ];

  const drawerLinks = [
    {href: './index.html', label: 'Home', id: 'index'},
    {href: './discover.html', label: 'Discover Quizzes', id: 'discover'},
    {href: './join.html', label: 'Join Live Game', id: 'join'},
    {href: './host.html', label: 'Host Live Game', id: 'host'},
    {href: './create-quiz.html', label: 'Create Quiz', id: 'create-quiz'},
    {href: './my-quizzes.html', label: 'My Quizzes', id: 'my-quizzes'},
    {href: './dashboard.html', label: 'Dashboard', id: 'dashboard'},
    {href: './profile.html', label: 'Profile', id: 'profile'},
    {href: './admin.html', label: 'Admin', id: 'admin', adminOnly: true},
    {href: './login.html', label: 'Sign In', id: 'login', guestOnly: true},
    {href: './signup.html', label: 'Create Account', id: 'signup', guestOnly: true},
  ];

  const headerMount = document.getElementById('site-header');
  let primaryCtaNode = null;
  const drawerNodeMap = new Map();

  if (headerMount) {
    clear(headerMount);
    const drawer = el(
      'nav',
      {className: 'mobile-drawer hidden', id: 'mobile-drawer', 'aria-label': 'Mobile navigation'},
      drawerLinks.map((item) => {
        const link = el('a', {
          href: item.href,
          text: item.label,
          'aria-current': activePage === item.id ? 'page' : null,
        });
        drawerNodeMap.set(item.id, {link, meta: item});
        return link;
      }),
    );

    const menuBtn = el(
      'button',
      {
        type: 'button',
        className: 'mobile-menu-btn',
        'aria-expanded': 'false',
        'aria-controls': 'mobile-drawer',
        'aria-label': 'Toggle navigation menu',
        onClick: () => {
          const isOpen = !drawer.classList.contains('hidden');
          drawer.classList.toggle('hidden', isOpen);
          menuBtn.setAttribute('aria-expanded', String(!isOpen));
          menuBtn.textContent = isOpen ? '☰' : '✕';
        },
      },
      '☰',
    );

    primaryCtaNode =
      activePage === 'login'
        ? el('a', {href: './signup.html', className: 'btn btn-primary btn-sm', text: 'Sign Up'})
        : el('a', {href: './login.html', className: 'btn btn-primary btn-sm', text: 'Sign In'});

    const brandNode = el('a', {href: './index.html', className: 'brand-link', 'aria-label': CONFIG.APP_NAME}, [
      createBrandLogo(),
      el('span', {className: 'brand-text-wrap'}, [
        el('span', {className: 'brand-presenter', text: CONFIG.BRAND_PRESENTER}),
        el('span', {className: 'brand-main', text: CONFIG.BRAND_TITLE}),
      ]),
    ]);

    const header = el('header', {className: 'site-header'}, [
      el('div', {className: 'container header-inner'}, [
        brandNode,
        el(
          'nav',
          {className: 'primary-nav', 'aria-label': 'Primary navigation'},
          navItems.map((item) =>
            el('a', {
              href: item.href,
              text: item.label,
              'aria-current': activePage === item.id ? 'page' : null,
            }),
          ),
        ),
        el('div', {className: 'header-actions'}, [primaryCtaNode, menuBtn]),
      ]),
    ]);

    headerMount.append(header, drawer);
  }

  if (isAuthAvailable()) {
    const syncHeaderAuth = async () => {
      const {user, profile} = await getCurrentProfile();
      if (primaryCtaNode) {
        if (user) {
          const displayLabel = profile?.display_name ? profile.display_name.slice(0, 18) : 'Profile';
          const avatarSrc = profile?.avatar_url || loadLocalPlayerAvatar();
          primaryCtaNode.setAttribute('href', './profile.html');
          primaryCtaNode.className = 'btn btn-primary btn-sm header-profile-btn';
          clear(primaryCtaNode);
          primaryCtaNode.append(
            createAvatarNode({src: avatarSrc, name: displayLabel, size: 'xs'}),
            el('span', {text: displayLabel}),
          );
        } else {
          primaryCtaNode.setAttribute('href', activePage === 'login' ? './signup.html' : './login.html');
          primaryCtaNode.className = 'btn btn-primary btn-sm';
          primaryCtaNode.textContent = activePage === 'login' ? 'Sign Up' : 'Sign In';
        }
      }
      for (const {link, meta} of drawerNodeMap.values()) {
        if (meta.adminOnly) {
          link.classList.toggle('hidden', !isAdminUser(user, profile));
        }
        if (meta.guestOnly) {
          link.classList.toggle('hidden', Boolean(user));
        }
      }
    };

    syncHeaderAuth();
    const unsubAuth = subscribeAuthState(() => {
      syncHeaderAuth();
    });
    window.addEventListener('pagehide', unsubAuth, {once: true});
  }

  const offlineBanner = el('div', {
    id: 'offline-banner',
    className: 'status-banner is-offline hidden',
    role: 'alert',
    text: 'You appear to be offline. Live games and quiz saving require an internet connection.',
  });
  document.body.insertBefore(offlineBanner, document.body.children[1] || null);

  const syncOnlineState = () => {
    offlineBanner.classList.toggle('hidden', navigator.onLine !== false);
  };
  window.addEventListener('online', syncOnlineState);
  window.addEventListener('offline', syncOnlineState);
  syncOnlineState();

  const footerMount = document.getElementById('site-footer');
  if (footerMount) {
    clear(footerMount);
    const footer = el('footer', {className: 'site-footer'}, [
      el('div', {className: 'container footer-inner'}, [
        el('div', {className: 'player-chip'}, [
          createBrandLogo('brand-logo-footer'),
          el('div', {className: 'stack-sm'}, [
            el('strong', {text: `${CONFIG.APP_NAME} — ${CONFIG.TAGLINE}`}),
            el('span', {text: 'Free-tier open quiz platform for classrooms, teams, and self-paced learners.'}),
          ]),
        ]),
        el('nav', {className: 'footer-links', 'aria-label': 'Footer navigation'}, [
          el('a', {href: './discover.html', text: 'Discover'}),
          el('a', {href: './join.html', text: 'Join PIN'}),
          el('a', {href: './host.html', text: 'Host'}),
          el('a', {href: './my-quizzes.html', text: 'My Quizzes'}),
          el('a', {href: './profile.html', text: 'Profile'}),
          el('a', {href: './admin.html', text: 'Admin'}),
        ]),
      ]),
    ]);
    footerMount.append(footer);
  }

  if (!document.getElementById('toast-region')) {
    document.body.appendChild(
      el('div', {id: 'toast-region', className: 'toast-region', 'aria-live': 'polite', role: 'status'}),
    );
  }
}

export function showToast(message, variant = 'default') {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const toast = el('div', {
    className: `toast ${variant === 'error' ? 'is-error' : variant === 'success' ? 'is-success' : ''}`,
    text: message,
  });
  region.appendChild(toast);
  window.setTimeout(() => {
    toast.remove();
  }, 3600);
}

export function renderStateBox({title, message, actionLabel = '', actionHref = '', onAction = null}) {
  const children = [el('h3', {text: title}), el('p', {className: 'text-secondary', text: message})];
  if (actionLabel && actionHref) {
    children.push(el('a', {href: actionHref, className: 'btn btn-primary', text: actionLabel}));
  } else if (actionLabel && typeof onAction === 'function') {
    children.push(el('button', {type: 'button', className: 'btn btn-primary', text: actionLabel, onClick: onAction}));
  }
  return el('div', {className: 'state-box'}, children);
}

export function renderSkeletonCards(count = 3) {
  const grid = el('div', {className: 'grid-3', 'aria-busy': 'true', 'aria-label': 'Loading quizzes'});
  for (let i = 0; i < count; i += 1) {
    grid.appendChild(
      el('div', {className: 'card stack-md'}, [
        el('div', {className: 'skeleton-line', style: 'height: 140px; width: 100%;'}),
        el('div', {className: 'skeleton-line', style: 'width: 72%;'}),
        el('div', {className: 'skeleton-line', style: 'width: 92%;'}),
        el('div', {className: 'skeleton-line', style: 'width: 48%;'}),
      ]),
    );
  }
  return grid;
}

export function renderQuizCard(quiz, {showHostAction = true, customActions = null, liked = false, onToggleLike = null} = {}) {
  const coverWrap = el('div', {className: 'quiz-cover-wrap'});
  const safeSrc = safeImageUrl(quiz.coverImage);

  const fallback = el('div', {className: 'quiz-cover-fallback'}, [
    el('span', {text: quiz.category}),
    el('small', {text: getLanguageLabel(quiz.language)}),
  ]);

  if (safeSrc) {
    const img = el('img', {
      src: safeSrc,
      alt: `${quiz.title} cover illustration`,
      className: 'quiz-cover-img',
      loading: 'lazy',
      referrerPolicy: 'no-referrer',
    });
    img.addEventListener('error', () => {
      img.remove();
      coverWrap.insertBefore(fallback, coverWrap.firstChild);
    });
    coverWrap.appendChild(img);
  } else {
    coverWrap.appendChild(fallback);
  }

  coverWrap.appendChild(
    el('span', {className: 'quiz-cover-qcount', text: `${Number(quiz.questionCount || 0)} Qs`}),
  );

  const metaLine = el('div', {className: 'meta-line'}, [
    el('span', {text: quiz.category}),
    el('span', {className: 'meta-sep', 'aria-hidden': 'true', text: '·'}),
    el('span', {text: getLanguageLabel(quiz.language)}),
  ]);

  const creatorRow = el('div', {className: 'quiz-creator-row'}, [
    createAvatarNode({src: quiz.authorAvatar || '', name: quiz.author || 'Creator', size: 'xs'}),
    el('span', {text: quiz.author || 'Creator'}),
  ]);

  const playsVal = Number(quiz.playsCount ?? quiz.playCount ?? 0);
  const participantsVal = Number(quiz.participantsCount ?? 0);
  let isLikedState = Boolean(liked);
  let likesVal = Number(quiz.likesCount ?? 0);
  let likeBusy = false;

  const likeIcon = el('span', {'aria-hidden': 'true', text: isLikedState ? '♥' : '♡'});
  const likeCountSpan = el('span', {text: likesVal.toLocaleString()});
  const likeBtn = el(
    'button',
    {
      type: 'button',
      className: `quiz-like-btn${isLikedState ? ' is-liked' : ''}`,
      'aria-pressed': String(isLikedState),
      'aria-label': isLikedState ? `Unlike ${quiz.title}` : `Like ${quiz.title}`,
      onClick: async (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (likeBusy) return;
        likeBusy = true;
        likeBtn.disabled = true;

        const prevLiked = isLikedState;
        const prevCount = likesVal;
        // Optimistic update
        isLikedState = !prevLiked;
        likesVal = Math.max(0, prevCount + (isLikedState ? 1 : -1));
        likeBtn.classList.toggle('is-liked', isLikedState);
        likeBtn.setAttribute('aria-pressed', String(isLikedState));
        likeIcon.textContent = isLikedState ? '♥' : '♡';
        likeCountSpan.textContent = likesVal.toLocaleString();

        const res =
          typeof onToggleLike === 'function'
            ? await onToggleLike({quizId: quiz.id, currentlyLiked: prevLiked, currentLikesCount: prevCount})
            : await toggleQuizLike({quizId: quiz.id, currentlyLiked: prevLiked, currentLikesCount: prevCount});

        likeBusy = false;
        likeBtn.disabled = false;

        if (res?.error) {
          isLikedState = prevLiked;
          likesVal = prevCount;
          showToast(res.error, 'error');
        } else if (res) {
          isLikedState = Boolean(res.liked);
          likesVal = Number(res.likesCount ?? likesVal);
        }

        quiz.likesCount = likesVal;
        likeBtn.classList.toggle('is-liked', isLikedState);
        likeBtn.setAttribute('aria-pressed', String(isLikedState));
        likeBtn.setAttribute('aria-label', isLikedState ? `Unlike ${quiz.title}` : `Like ${quiz.title}`);
        likeIcon.textContent = isLikedState ? '♥' : '♡';
        likeCountSpan.textContent = likesVal.toLocaleString();
      },
    },
    [likeIcon, likeCountSpan],
  );

  const socialRow = el('div', {className: 'quiz-social-row'}, [
    el('div', {className: 'quiz-social-metrics'}, [
      el('span', {className: 'quiz-social-stat', text: `▶ ${playsVal.toLocaleString()} plays`}),
      el('span', {className: 'quiz-social-stat', text: `👥 ${participantsVal.toLocaleString()} participants`}),
    ]),
    likeBtn,
  ]);

  const defaultActions = el('div', {className: 'cluster'}, [
    el('a', {href: `./play.html?quiz=${encodeURIComponent(quiz.id)}`, className: 'btn btn-primary btn-sm', text: 'Self Play'}),
    showHostAction
      ? el('a', {href: `./host.html?quiz=${encodeURIComponent(quiz.id)}`, className: 'btn btn-secondary btn-sm', text: 'Host Live'})
      : null,
  ]);

  return el('article', {className: 'quiz-card'}, [
    coverWrap,
    el('div', {className: 'quiz-card-body'}, [
      metaLine,
      el('h3', {className: 'quiz-card-title', text: quiz.title}),
      el('p', {className: 'quiz-card-desc', text: quiz.description}),
      creatorRow,
      socialRow,
      el('div', {className: 'quiz-card-footer'}, [
        el('span', {className: 'text-muted tabular-nums', style: 'font-size: 0.8125rem;', text: `${Number(quiz.questionCount || 0)} questions`}),
        customActions || defaultActions,
      ]),
    ]),
  ]);
}

export function renderKahootQuestionBanner(questionText) {
  return el('div', {className: 'kahoot-question-banner'}, [
    el('h2', {className: 'kahoot-question-text', text: questionText || ''}),
  ]);
}

export function renderKahootResponseBars({options = [], distribution = null, correctId = ''} = {}) {
  const counts = options.map((opt) => Number((distribution && distribution[opt.id]) || 0));
  const maxCount = Math.max(1, ...counts);

  return el(
    'div',
    {className: 'kahoot-response-bars', 'aria-label': 'Player answer distribution'},
    options.map((opt, idx) => {
      const shapeMeta = TILE_SHAPES[idx % TILE_SHAPES.length];
      const count = counts[idx] || 0;
      const isCorrect = Boolean(correctId && opt.id === correctId);
      const heightPct = count > 0 ? Math.max(22, Math.round((count / maxCount) * 100)) : 14;

      return el(
        'div',
        {className: `kahoot-bar-col${correctId && !isCorrect ? ' is-dimmed' : ''}`},
        [
          el('div', {className: 'kahoot-bar-count'}, [
            isCorrect ? el('span', {'aria-label': 'Correct option', text: '✔'}) : null,
            el('span', {text: String(count)}),
          ]),
          el('div', {className: 'kahoot-bar-track'}, [
            el('div', {
              className: `kahoot-bar-fill bar-${idx % 4}`,
              style: `height: ${heightPct}%;`,
            }),
          ]),
          el('div', {className: `kahoot-bar-base bar-${idx % 4}`, 'aria-hidden': 'true', text: shapeMeta.shape}),
        ],
      );
    }),
  );
}

export function createAnswerTile({index, text, selected = false, state = 'idle', disabled = false, onClick = null}) {
  const meta = TILE_SHAPES[index % TILE_SHAPES.length];
  const classes = ['answer-tile', `tile-${index % 4}`];
  if (selected) classes.push('is-selected');
  if (state === 'correct') classes.push('is-correct');
  if (state === 'wrong') classes.push('is-wrong');
  if (state === 'dimmed') classes.push('is-dimmed');

  const statusTag =
    state === 'correct'
      ? el('span', {className: 'tile-status-tag is-check', 'aria-label': 'Correct answer', text: '✔'})
      : state === 'wrong'
        ? el('span', {className: 'tile-status-tag is-cross', 'aria-label': 'Incorrect answer', text: '✖'})
        : selected && disabled
          ? el('span', {className: 'tile-status-tag', text: 'LOCKED'})
          : null;

  return el(
    'button',
    {
      type: 'button',
      className: classes.join(' '),
      disabled,
      'aria-label': `${meta.label}: ${text}`,
      onClick: disabled ? null : onClick,
    },
    [
      el('span', {className: 'tile-marker', 'aria-hidden': 'true', text: meta.shape}),
      el('span', {className: 'tile-text', text}),
      statusTag,
    ],
  );
}

export function renderLeaderboard(entries, selfPlayerId = '') {
  const sorted = [...entries].sort((a, b) => b.score - a.score);
  return el(
    'ol',
    {className: 'leaderboard-list'},
    sorted.map((entry, idx) =>
      el('li', {className: `leaderboard-row ${entry.id === selfPlayerId ? 'is-self' : ''}`}, [
        el('span', {className: 'font-mono', style: 'font-weight: 700;', text: `#${idx + 1}`}),
        el('div', {className: 'player-chip'}, [
          createAvatarNode({
            src: entry.avatar_url || entry.avatarUrl || '',
            name: entry.nickname,
            size: 'sm',
          }),
          el('div', {}, [
            el('strong', {text: entry.nickname}),
            entry.streak > 1
              ? el('span', {className: 'text-muted', style: 'margin-left: 0.5rem; font-size: 0.8125rem;', text: `· ${entry.streak} streak`})
              : null,
          ]),
        ]),
        el('span', {className: 'font-mono', style: 'font-weight: 700;', text: `${entry.score.toLocaleString()} pts`}),
      ]),
    ),
  );
}

export function renderPodium(entries) {
  const sorted = [...entries].sort((a, b) => b.score - a.score).slice(0, 3);
  const podiumOrder = [
    {rank: 2, entry: sorted[1]},
    {rank: 1, entry: sorted[0]},
    {rank: 3, entry: sorted[2]},
  ];

  return el(
    'div',
    {className: 'podium-grid', 'aria-label': 'Winner podium'},
    podiumOrder.map(({rank, entry}) => {
      if (!entry) {
        return el('div', {className: 'podium-col'});
      }
      return el('div', {className: 'podium-col'}, [
        createAvatarNode({
          src: entry.avatar_url || entry.avatarUrl || '',
          name: entry.nickname,
          size: 'md',
        }),
        el('div', {className: 'podium-name', text: entry.nickname}),
        el('div', {className: 'podium-score', text: `${entry.score.toLocaleString()} pts`}),
        el('div', {className: `podium-pillar rank-${rank}`, text: `#${rank}`}),
      ]);
    }),
  );
}
