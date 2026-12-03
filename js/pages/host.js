import {getCurrentProfile, isAuthAvailable} from '../core/auth-service.js';
import {CONFIG} from '../core/config.js';
import {$, clear, el, getQueryParam, safeImageUrl} from '../core/dom.js';
import {
  computeRemainingSeconds,
  createLiveGame,
  endLiveGame,
  fetchLivePlayers,
  nextLiveQuestion,
  pauseLiveGame,
  resumeLiveGame,
  revealLiveAnswer,
  startLiveGame,
  subscribeToLiveGame,
} from '../core/game-service.js';
import {fetchOwnedQuizzes} from '../core/quiz-service.js';
import {fetchPublicCatalog} from '../core/selfplay-service.js';
import {
  createAnswerTile,
  createAvatarNode,
  mountAppShell,
  renderKahootQuestionBanner,
  renderKahootResponseBars,
  renderLeaderboard,
  renderPodium,
  renderStateBox,
  showToast,
} from '../core/ui.js';
import {findQuizById, MOCK_LOBBY_PLAYERS} from '../data/mock-data.js';

mountAppShell({activePage: 'host', arenaMode: true});

const S = CONFIG.GAME_STATES;
const requestedQuizId = getQueryParam('quiz');

const stageEl = $('#host-stage');
const statusEl = $('#host-status-label');
const quizTitleEl = $('#host-quiz-title');
const playerCountEl = $('#host-player-count');
const rosterEl = $('#host-roster');

const btnStart = $('#ctrl-start');
const btnPause = $('#ctrl-pause');
const btnResume = $('#ctrl-resume');
const btnReveal = $('#ctrl-reveal');
const btnNext = $('#ctrl-next');
const btnSkip = $('#ctrl-skip');
const btnEnd = $('#ctrl-end');

const liveMode = isAuthAvailable();

const hostState = {
  gameId: null,
  pin: '482910',
  quizId: requestedQuizId || null,
  quizTitle: 'Host Live Session',
  questionCount: 0,
  status: S.WAITING,
  questionIndex: 0,
  currentQuestion: null,
  answerDeadlineAt: null,
  revealedCorrectId: null,
  revealedExplanation: '',
  distribution: null,
  remainingSeconds: 20,
  timerId: null,
  unsubscribeRealtime: null,
  players: liveMode ? [] : [...MOCK_LOBBY_PLAYERS],
  mockQuiz: findQuizById(requestedQuizId),
  busy: false,
};

function stopTimer() {
  if (hostState.timerId) {
    window.clearInterval(hostState.timerId);
    hostState.timerId = null;
  }
}

function cleanupRealtime() {
  if (typeof hostState.unsubscribeRealtime === 'function') {
    hostState.unsubscribeRealtime();
    hostState.unsubscribeRealtime = null;
  }
}

function buildJoinUrl(pin) {
  try {
    return new URL(`./join.html?pin=${encodeURIComponent(pin)}`, window.location.href).toString();
  } catch {
    return `./join.html?pin=${encodeURIComponent(pin)}`;
  }
}

async function renderQrCanvas(canvas, joinUrl, fallbackEl) {
  try {
    const mod = await import(/* @vite-ignore */ 'https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm');
    const qr = mod?.toCanvas ? mod : mod?.default || mod;
    if (typeof qr?.toCanvas !== 'function') {
      throw new Error('QR renderer unavailable');
    }
    await qr.toCanvas(canvas, joinUrl, {
      width: 184,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });
    if (fallbackEl) fallbackEl.classList.add('hidden');
  } catch {
    canvas.classList.add('hidden');
    if (fallbackEl) {
      fallbackEl.textContent = 'QR preview offline — share the 6-digit PIN or Join Link.';
      fallbackEl.classList.remove('hidden');
    }
  }
}

function startCountdownLoop() {
  stopTimer();
  hostState.timerId = window.setInterval(() => {
    if (hostState.status !== S.ANSWER_SUBMISSION) {
      stopTimer();
      return;
    }
    if (liveMode && hostState.answerDeadlineAt) {
      hostState.remainingSeconds = computeRemainingSeconds(hostState.answerDeadlineAt);
    } else {
      hostState.remainingSeconds = Math.max(0, hostState.remainingSeconds - 1);
    }

    const totalSec = hostState.currentQuestion?.timer_seconds || hostState.currentQuestion?.timerSeconds || 20;
    const readout = $('#host-timer-readout');
    const fill = $('#host-timer-fill');
    if (readout) {
      readout.textContent = String(hostState.remainingSeconds);
      readout.classList.toggle('is-low', hostState.remainingSeconds <= 5);
    }
    if (fill) {
      fill.style.transform = `scaleX(${Math.max(0, hostState.remainingSeconds / totalSec)})`;
      fill.classList.toggle('is-low', hostState.remainingSeconds <= 5);
    }

    if (hostState.remainingSeconds <= 0) {
      stopTimer();
      if (!liveMode) {
        hostState.status = S.ANSWER_LOCKED;
        renderStage();
      } else {
        handleHostAction('reveal');
      }
    }
  }, 500);
}

function mergeHostPlayers(incoming = []) {
  const prevById = new Map(hostState.players.map((p) => [p.id, p]));
  const merged = (incoming || []).map((p) => {
    const prev = prevById.get(p.id);
    return {
      ...p,
      score: Math.max(Number(p.score || 0), Number(prev?.score || 0)),
      correct_count: Math.max(Number(p.correct_count || 0), Number(prev?.correct_count || 0)),
    };
  });
  return merged.sort((a, b) => {
    const diff = Number(b.score || 0) - Number(a.score || 0);
    if (diff !== 0) return diff;
    return String(a.joined_at || '').localeCompare(String(b.joined_at || ''));
  });
}

function renderRoster() {
  if (playerCountEl) {
    playerCountEl.textContent = `${hostState.players.length} players joined`;
  }
  if (!rosterEl) return;
  clear(rosterEl);
  if (hostState.players.length === 0) {
    rosterEl.appendChild(el('li', {className: 'text-on-dark-muted', text: 'Waiting for players to join with PIN...'}));
    return;
  }
  const sorted = [...hostState.players].sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
  for (const player of sorted) {
    const score = Number(player.score || 0);
    rosterEl.appendChild(
      el('li', {className: 'player-tile roster-item between'}, [
        el('span', {className: 'player-chip'}, [
          createAvatarNode({
            src: player.avatar_url || player.avatarUrl || '',
            name: player.nickname,
            size: 'xs',
          }),
          el('span', {text: player.nickname}),
        ]),
        el('span', {
          className: `badge roster-score-badge font-mono${score > 0 ? ' is-scored' : ''}`,
          text: `${score.toLocaleString()} pts`,
        }),
      ]),
    );
  }
}

function syncButtons() {
  const st = hostState.status;
  const noGame = liveMode && !hostState.gameId;
  const disabledAll = hostState.busy || noGame;
  if (btnStart) btnStart.disabled = disabledAll || st !== S.WAITING;
  if (btnPause) btnPause.disabled = disabledAll || st !== S.ANSWER_SUBMISSION;
  if (btnResume) btnResume.disabled = disabledAll || st !== S.PAUSED;
  if (btnReveal) btnReveal.disabled = disabledAll || !(st === S.ANSWER_SUBMISSION || st === S.ANSWER_LOCKED);
  if (btnNext) btnNext.disabled = disabledAll || !(st === S.ANSWER_REVEAL || st === S.LEADERBOARD);
  if (btnSkip) btnSkip.disabled = disabledAll || st === S.WAITING || st === S.FINAL_RESULTS || st === S.CANCELLED;
  if (btnEnd) btnEnd.disabled = disabledAll || st === S.FINAL_RESULTS || st === S.CANCELLED;
}

function renderStage() {
  if (!stageEl) return;
  clear(stageEl);
  if (statusEl) statusEl.textContent = hostState.status;
  if (quizTitleEl) quizTitleEl.textContent = hostState.quizTitle;
  syncButtons();
  renderRoster();

  if (hostState.status === S.WAITING) {
    const joinUrl = buildJoinUrl(hostState.pin);
    const qrCanvas = el('canvas', {
      className: 'host-qr-canvas',
      width: '184',
      height: '184',
      role: 'img',
      'aria-label': `QR code to join live game PIN ${hostState.pin}`,
    });
    const qrFallback = el('p', {className: 'text-muted hidden', style: 'font-size: 0.8rem;', text: ''});

    const copyBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      text: 'Copy Join Link',
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(joinUrl);
          showToast('Join link copied! Share it with players.', 'success');
        } catch {
          showToast(`Share PIN ${hostState.pin} or link: ${joinUrl}`);
        }
      },
    });

    stageEl.append(
      el('div', {className: 'host-lobby-join-grid'}, [
        el('div', {className: 'stack-md', style: 'align-items: center; text-align: center;'}, [
          el('p', {className: 'text-on-dark-muted', text: 'Enter this 6-digit PIN at Join Game or scan the QR code'}),
          el('div', {className: 'pin-display', text: hostState.pin}),
          el('div', {className: 'cluster', style: 'justify-content: center;'}, [
            copyBtn,
            el('a', {
              href: `./join.html?pin=${encodeURIComponent(hostState.pin)}`,
              className: 'btn btn-ghost btn-sm',
              text: 'Open Join Page',
            }),
          ]),
          el('p', {
            className: 'text-on-dark-muted',
            text: liveMode
              ? 'Live Realtime lobby active. Click Start once players have joined.'
              : 'Preview lobby — live PINs and Realtime rooms are active when Supabase is connected.',
          }),
        ]),
        el('div', {className: 'host-qr-card'}, [
          qrCanvas,
          qrFallback,
          el('strong', {className: 'host-qr-caption', text: 'Scan QR to Join'}),
          el('span', {className: 'host-qr-sub', text: `Auto-fills PIN ${hostState.pin}`}),
        ]),
      ]),
    );

    renderQrCanvas(qrCanvas, joinUrl, qrFallback);
    return;
  }

  if (hostState.status === S.FINAL_RESULTS) {
    stageEl.append(
      el('div', {className: 'stack-lg'}, [
        el('h2', {style: 'text-align: center;', text: 'Final Results & Winner Podium'}),
        renderPodium(hostState.players),
        renderLeaderboard(hostState.players),
        el('div', {className: 'cluster', style: 'justify-content: center;'}, [
          el('a', {
            href: hostState.gameId
              ? `./results.html?mode=live&game=${encodeURIComponent(hostState.gameId)}`
              : './results.html?mode=live',
            className: 'btn btn-primary',
            text: 'Open Shareable Results Page',
          }),
          el('a', {href: './dashboard.html', className: 'btn btn-secondary', text: 'Back to Dashboard'}),
        ]),
      ]),
    );
    return;
  }

  if (hostState.status === S.CANCELLED) {
    stageEl.append(
      el('div', {className: 'stack-md', style: 'text-align: center; padding-block: 2rem;'}, [
        el('h2', {text: 'Game Cancelled'}),
        el('p', {className: 'text-on-dark-muted', text: 'This live session has been closed and Realtime channels disconnected.'}),
        el('a', {href: './my-quizzes.html', className: 'btn btn-primary', text: 'Choose Another Quiz'}),
      ]),
    );
    return;
  }

  if (hostState.status === S.LEADERBOARD) {
    stageEl.append(
      el('div', {className: 'stack-md'}, [
        el('h2', {text: `Leaderboard after Question ${hostState.questionIndex + 1}`}),
        renderLeaderboard(hostState.players),
      ]),
    );
    return;
  }

  const q = hostState.currentQuestion;
  if (!q) {
    stageEl.appendChild(renderStateBox({title: 'Loading question...', message: 'Syncing live question state.'}));
    return;
  }

  const totalSec = q.timer_seconds || q.timerSeconds || 20;
  const isRevealed = hostState.status === S.ANSWER_REVEAL;
  const correctId = liveMode ? hostState.revealedCorrectId : q.previewCorrectId;
  const explanation = liveMode ? hostState.revealedExplanation : q.previewExplanation;
  const ratio = Math.max(0, hostState.remainingSeconds / totalSec);
  const safeQImg = safeImageUrl(q.image_url || q.imageUrl || '');
  const totalVotes = hostState.distribution
    ? Object.values(hostState.distribution).reduce((sum, n) => sum + Number(n || 0), 0)
    : 0;

  const timerCircle = el('div', {
    id: 'host-timer-readout',
    className: `kahoot-timer-circle${hostState.status === S.PAUSED ? ' is-paused' : hostState.remainingSeconds <= 5 ? ' is-low' : ''}`,
    text: hostState.status === S.PAUSED ? 'PAUSED' : `${hostState.remainingSeconds}`,
  });

  const centerMedia = safeQImg
    ? el('div', {className: 'kahoot-media-box'}, [
        el('img', {
          src: safeQImg,
          alt: `Question ${hostState.questionIndex + 1} visual`,
          className: 'kahoot-media-img',
          referrerPolicy: 'no-referrer',
        }),
      ])
    : el('div', {className: 'kahoot-media-box'}, [
        el('div', {className: 'kahoot-media-placeholder'}, [
          el('span', {className: 'kahoot-points-pill', text: `${Number(q.points || 1000).toLocaleString()} PTS`}),
          el('span', {
            className: 'text-on-dark-muted',
            style: 'font-size: 0.85rem;',
            text: isRevealed
              ? 'Answer revealed — review votes below'
              : `Question ${hostState.questionIndex + 1} of ${hostState.questionCount || '?'}`,
          }),
        ]),
      ]);

  const sideStat = el('div', {className: 'kahoot-side-stat'}, [
    el('span', {
      className: 'kahoot-side-stat-num',
      text: isRevealed ? String(totalVotes) : String(hostState.players.length),
    }),
    el('span', {
      className: 'kahoot-side-stat-label text-on-dark-muted',
      text: isRevealed ? 'Answers' : 'Players',
    }),
  ]);

  stageEl.append(
    el('div', {className: 'stack-lg'}, [
      el('div', {className: 'between'}, [
        el('span', {
          className: 'font-mono text-on-dark-muted',
          text: `Question ${hostState.questionIndex + 1} of ${hostState.questionCount || '?'} · ${q.points} pts`,
        }),
        el('span', {className: 'font-mono text-on-dark-muted', text: `PIN ${hostState.pin}`}),
      ]),
      renderKahootQuestionBanner(q.question_text || q.text),
      el('div', {className: 'timer-track'}, [
        el('div', {
          id: 'host-timer-fill',
          className: `timer-fill ${hostState.remainingSeconds <= 5 ? 'is-low' : ''}`,
          style: `transform: scaleX(${ratio});`,
        }),
      ]),
      el('div', {className: 'kahoot-center-stage'}, [timerCircle, centerMedia, sideStat]),
      isRevealed
        ? renderKahootResponseBars({
            options: q.options || [],
            distribution: hostState.distribution,
            correctId,
          })
        : null,
      el(
        'div',
        {className: 'answer-grid'},
        (q.options || []).map((opt, idx) =>
          createAnswerTile({
            index: idx,
            text: opt.text,
            disabled: true,
            state: isRevealed ? (opt.id === correctId ? 'correct' : 'dimmed') : 'idle',
          }),
        ),
      ),
      isRevealed && explanation
        ? el('div', {className: 'explanation-box'}, [
            el('strong', {text: 'Answer Explanation: '}),
            el('span', {text: explanation}),
          ])
        : null,
    ]),
  );
}

async function handleHostAction(action) {
  if (!liveMode) {
    // Local preview fallback
    const mq = hostState.mockQuiz;
    if (action === 'start') {
      hostState.questionIndex = 0;
      hostState.currentQuestion = mq.questions[0];
      hostState.remainingSeconds = mq.questions[0].timerSeconds;
      hostState.status = S.ANSWER_SUBMISSION;
      renderStage();
      startCountdownLoop();
    } else if (action === 'pause') {
      hostState.status = S.PAUSED;
      stopTimer();
      renderStage();
    } else if (action === 'resume') {
      hostState.status = S.ANSWER_SUBMISSION;
      renderStage();
      startCountdownLoop();
    } else if (action === 'reveal') {
      stopTimer();
      hostState.status = S.ANSWER_REVEAL;
      renderStage();
    } else if (action === 'next' || action === 'skip') {
      stopTimer();
      if (action === 'next' && hostState.status === S.ANSWER_REVEAL) {
        hostState.status = S.LEADERBOARD;
        renderStage();
        return;
      }
      if (hostState.questionIndex + 1 < mq.questions.length) {
        hostState.questionIndex += 1;
        hostState.currentQuestion = mq.questions[hostState.questionIndex];
        hostState.remainingSeconds = hostState.currentQuestion.timerSeconds;
        hostState.status = S.ANSWER_SUBMISSION;
        renderStage();
        startCountdownLoop();
      } else {
        hostState.status = S.FINAL_RESULTS;
        renderStage();
      }
    } else if (action === 'end') {
      stopTimer();
      hostState.status = S.CANCELLED;
      renderStage();
    }
    return;
  }

  if (!hostState.gameId || hostState.busy) return;
  hostState.busy = true;
  syncButtons();

  let res;
  if (action === 'start') res = await startLiveGame(hostState.gameId);
  else if (action === 'pause') res = await pauseLiveGame(hostState.gameId);
  else if (action === 'resume') res = await resumeLiveGame(hostState.gameId);
  else if (action === 'reveal') res = await revealLiveAnswer(hostState.gameId);
  else if (action === 'next') res = await nextLiveQuestion(hostState.gameId, {skip: false});
  else if (action === 'skip') res = await nextLiveQuestion(hostState.gameId, {skip: true});
  else if (action === 'end') res = await endLiveGame(hostState.gameId, {finalize: false});

  hostState.busy = false;
  if (!res || res.error || !res.data) {
    showToast(res?.error || 'Action failed.', 'error');
    syncButtons();
    return;
  }

  const {game, question, leaderboard, distribution} = res.data;
  if (game) {
    hostState.status = game.status;
    if (typeof game.current_question_index === 'number') {
      hostState.questionIndex = game.current_question_index;
    }
    if (game.answer_deadline_at) {
      hostState.answerDeadlineAt = game.answer_deadline_at;
      hostState.remainingSeconds = computeRemainingSeconds(game.answer_deadline_at);
    }
    hostState.revealedCorrectId = game.revealed_correct_option_id || null;
    hostState.revealedExplanation = game.revealed_explanation || '';
  }
  if (question) {
    hostState.currentQuestion = question;
  }
  if (Array.isArray(leaderboard)) {
    hostState.players = mergeHostPlayers(leaderboard);
  }
  if (action === 'reveal' || action === 'next' || action === 'skip' || action === 'end') {
    const {players: latestParticipants} = await fetchLivePlayers(hostState.gameId);
    if (Array.isArray(latestParticipants) && latestParticipants.length > 0) {
      hostState.players = mergeHostPlayers(latestParticipants);
    }
  }
  hostState.distribution = distribution || null;

  if (hostState.status === S.ANSWER_SUBMISSION) {
    startCountdownLoop();
  } else {
    stopTimer();
  }

  if (hostState.status === S.FINAL_RESULTS || hostState.status === S.CANCELLED) {
    cleanupRealtime();
  }

  renderStage();
}

btnStart?.addEventListener('click', () => handleHostAction('start'));
btnPause?.addEventListener('click', () => handleHostAction('pause'));
btnResume?.addEventListener('click', () => handleHostAction('resume'));
btnReveal?.addEventListener('click', () => handleHostAction('reveal'));
btnNext?.addEventListener('click', () => handleHostAction('next'));
btnSkip?.addEventListener('click', () => handleHostAction('skip'));
btnEnd?.addEventListener('click', () => handleHostAction('end'));

async function createAndAttachLiveGame(quizId) {
  if (!stageEl) return;
  clear(stageEl);
  stageEl.appendChild(renderStateBox({title: 'Creating live room...', message: 'Allocating a unique 6-digit game PIN on the server.'}));

  const {data, error} = await createLiveGame(quizId);
  if (error || !data?.game) {
    clear(stageEl);
    stageEl.appendChild(
      renderStateBox({
        title: 'Could not create live game',
        message: error || 'Please choose a published quiz.',
        actionLabel: 'Back to My Quizzes',
        actionHref: './my-quizzes.html',
      }),
    );
    return;
  }

  hostState.gameId = data.game.id;
  hostState.pin = data.game.pin;
  hostState.quizId = data.game.quiz_id;
  hostState.quizTitle = data.game.quizTitle || 'Live Quiz';
  hostState.questionCount = data.game.questionCount || 0;
  hostState.status = data.game.status;

  const {players} = await fetchLivePlayers(hostState.gameId);
  hostState.players = players;

  hostState.unsubscribeRealtime = subscribeToLiveGame({
    gameId: hostState.gameId,
    onPlayersChange: (updatedPlayers) => {
      hostState.players = mergeHostPlayers(updatedPlayers);
      renderRoster();
      if (hostState.status === S.LEADERBOARD || hostState.status === S.FINAL_RESULTS) {
        renderStage();
      }
    },
    onConnectionChange: (connStatus) => {
      if (connStatus === 'CHANNEL_ERROR' || connStatus === 'TIMED_OUT') {
        showToast('Live connection interrupted. Attempting to reconnect...', 'error');
      }
    },
  });

  renderStage();
}

async function initHost() {
  if (!liveMode) {
    hostState.quizTitle = hostState.mockQuiz.title;
    hostState.questionCount = hostState.mockQuiz.questions.length;
    hostState.currentQuestion = hostState.mockQuiz.questions[0];
    renderStage();
    return;
  }

  const {user, error} = await getCurrentProfile();
  if (error) {
    stageEl?.appendChild(renderStateBox({title: 'Auth error', message: error}));
    return;
  }
  if (!user) {
    window.location.href = './login.html';
    return;
  }

  if (requestedQuizId) {
    await createAndAttachLiveGame(requestedQuizId);
    return;
  }

  // No quizId supplied: show quick quiz picker of published quizzes
  const [mineRes, pubRes] = await Promise.all([
    fetchOwnedQuizzes({userId: user.id, filter: 'published', page: 1, pageSize: 12}),
    fetchPublicCatalog({page: 1, pageSize: 12}),
  ]);

  const combined = new Map();
  for (const q of [...mineRes.quizzes, ...pubRes.quizzes]) {
    if (!combined.has(q.id)) combined.set(q.id, q);
  }
  const choices = Array.from(combined.values());

  if (!stageEl) return;
  clear(stageEl);
  syncButtons();
  renderRoster();

  if (choices.length === 0) {
    stageEl.appendChild(
      renderStateBox({
        title: 'No published quizzes available',
        message: 'Publish a quiz first before hosting a live multiplayer game.',
        actionLabel: 'Create a Quiz',
        actionHref: './create-quiz.html',
      }),
    );
    return;
  }

  stageEl.append(
    el('div', {className: 'stack-md'}, [
      el('h2', {text: 'Select a Published Quiz to Host'}),
      el(
        'div',
        {className: 'stack-sm'},
        choices.map((q) =>
          el('div', {className: 'between', style: 'padding: 0.75rem 1rem; border: 1px solid var(--border-arena); border-radius: 10px;'}, [
            el('div', {}, [
              el('strong', {text: q.title}),
              el('div', {className: 'text-on-dark-muted', style: 'font-size: 0.85rem;', text: `${q.category} · ${q.questionCount} Qs`}),
            ]),
            el('button', {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              text: 'Host Live',
              onClick: () => createAndAttachLiveGame(q.id),
            }),
          ]),
        ),
      ),
    ]),
  );
}

window.addEventListener('pagehide', () => {
  stopTimer();
  cleanupRealtime();
});

initHost();
