import {CONFIG} from '../core/config.js';
import {$, clear, el, getQueryParam, safeImageUrl} from '../core/dom.js';
import {
  clearPlayerSession,
  computeRemainingSeconds,
  fetchLivePlayers,
  fetchQuestionPublicByPosition,
  isTerminalGameState,
  joinLiveGame,
  loadPlayerSession,
  savePlayerSession,
  submitLiveAnswer,
  subscribeToLiveGame,
} from '../core/game-service.js';
import {loadLocalPlayerAvatar} from '../core/image-utils.js';
import {isSupabaseConfigured} from '../core/supabase-client.js';
import {
  createAnswerTile,
  createAvatarNode,
  mountAppShell,
  renderKahootQuestionBanner,
  renderLeaderboard,
  renderPodium,
  renderStateBox,
  showToast,
} from '../core/ui.js';
import {MOCK_LOBBY_PLAYERS, MOCK_QUIZZES} from '../data/mock-data.js';

mountAppShell({activePage: 'game-screen', arenaMode: true});

const S = CONFIG.GAME_STATES;
const liveMode = isSupabaseConfigured();

const stage = $('#player-arena-stage');
const pinLabel = $('#player-pin-label');
const nickLabel = $('#player-nick-label');
const stateSelect = $('#player-state-preview');

const sampleQuestion = MOCK_QUIZZES[0].questions[0];

const playerState = {
  gameId: getQueryParam('game') || '',
  pin: (getQueryParam('pin') || '482910').replace(/\D/g, '').slice(0, 6) || '482910',
  playerId: '',
  nickname: (getQueryParam('nickname') || 'GuestPlayer').slice(0, 24),
  avatarUrl: loadLocalPlayerAvatar(),
  reconnectToken: '',
  quizId: '',
  quizTitle: 'Live Quiz',
  status: S.WAITING,
  questionIndex: 0,
  currentQuestion: liveMode ? null : sampleQuestion,
  answerDeadlineAt: null,
  remainingSeconds: 0,
  selectedId: null,
  submittedQuestionIndex: -1,
  scoredQuestionIndex: -1,
  answeredAtMs: 0,
  questionStartedAtMs: 0,
  revealedCorrectId: null,
  revealedExplanation: '',
  score: liveMode ? 0 : 1850,
  lastRoundEarned: 0,
  leaderboard: liveMode ? [] : [...MOCK_LOBBY_PLAYERS],
  timerId: null,
  unsubRealtime: null,
};

function stopTimer() {
  if (playerState.timerId) {
    window.clearInterval(playerState.timerId);
    playerState.timerId = null;
  }
}

function cleanupRealtime() {
  if (typeof playerState.unsubRealtime === 'function') {
    playerState.unsubRealtime();
    playerState.unsubRealtime = null;
  }
}

function startCountdown() {
  stopTimer();
  if (!playerState.answerDeadlineAt) return;
  playerState.remainingSeconds = computeRemainingSeconds(playerState.answerDeadlineAt);
  playerState.timerId = window.setInterval(() => {
    if (playerState.status !== S.ANSWER_SUBMISSION) {
      stopTimer();
      return;
    }
    playerState.remainingSeconds = computeRemainingSeconds(playerState.answerDeadlineAt);
    const readout = $('#player-timer-readout');
    if (readout) readout.textContent = `${playerState.remainingSeconds}s`;
    if (playerState.remainingSeconds <= 0) {
      stopTimer();
      if (playerState.submittedQuestionIndex !== playerState.questionIndex) {
        playerState.status = S.ANSWER_LOCKED;
        render();
      }
    }
  }, 500);
}

async function handleAnswerClick(optionId) {
  if (playerState.submittedQuestionIndex === playerState.questionIndex) return;
  if (playerState.status !== S.ANSWER_SUBMISSION) return;

  playerState.selectedId = optionId;
  playerState.submittedQuestionIndex = playerState.questionIndex;
  playerState.answeredAtMs = Date.now();

  if (!liveMode) {
    playerState.status = S.ANSWER_LOCKED;
    if (stateSelect) stateSelect.value = S.ANSWER_LOCKED;
    render();
    return;
  }

  render();
  const {error} = await submitLiveAnswer({
    gameId: playerState.gameId,
    playerId: playerState.playerId,
    questionIndex: playerState.questionIndex,
    selectedOptionId: optionId,
    reconnectToken: playerState.reconnectToken,
  });

  if (error) {
    showToast(error, 'error');
  } else {
    showToast('Answer locked!', 'success');
  }
  render();
}

function render() {
  if (pinLabel) pinLabel.textContent = `PIN ${playerState.pin}`;
  if (nickLabel) {
    clear(nickLabel);
    nickLabel.className = 'player-chip';
    nickLabel.append(
      createAvatarNode({src: playerState.avatarUrl, name: playerState.nickname, size: 'xs'}),
      el('span', {text: playerState.nickname}),
    );
  }
  if (!stage) return;
  clear(stage);

  if (playerState.status === S.WAITING) {
    stage.append(
      el('div', {className: 'arena-card stack-md', style: 'text-align: center; align-items: center;'}, [
        createAvatarNode({src: playerState.avatarUrl, name: playerState.nickname, size: 'lg'}),
        el('h1', {text: `You’re in, ${playerState.nickname}!`}),
        el('p', {className: 'text-on-dark-muted', text: 'Waiting for the host to start the game. Keep this screen open.'}),
      ]),
    );
    return;
  }

  if (playerState.status === S.PAUSED) {
    stage.append(
      el('div', {className: 'arena-card stack-md', style: 'text-align: center;'}, [
        el('h2', {text: 'Game Paused by Host'}),
        el('p', {className: 'text-on-dark-muted', text: 'Submission will reopen automatically when the host resumes.'}),
      ]),
    );
    return;
  }

  if (playerState.status === S.CANCELLED) {
    stage.append(
      el('div', {className: 'arena-card stack-md', style: 'text-align: center;'}, [
        el('h2', {text: 'Game Ended by Host'}),
        el('p', {className: 'text-on-dark-muted', text: 'This live session has ended.'}),
        el('a', {href: './join.html', className: 'btn btn-primary', text: 'Join Another Game'}),
      ]),
    );
    return;
  }

  if (playerState.status === S.LEADERBOARD) {
    const entries = liveMode
      ? playerState.leaderboard
      : [...MOCK_LOBBY_PLAYERS, {id: 'self', nickname: playerState.nickname, avatarUrl: playerState.avatarUrl, score: playerState.score, streak: 2}];
    stage.append(
      el('div', {className: 'arena-card stack-md'}, [
        el('h2', {text: 'Live Leaderboard'}),
        renderLeaderboard(entries, liveMode ? playerState.playerId : 'self'),
      ]),
    );
    return;
  }

  if (playerState.status === S.FINAL_RESULTS) {
    const entries = liveMode
      ? playerState.leaderboard
      : [...MOCK_LOBBY_PLAYERS, {id: 'self', nickname: playerState.nickname, avatarUrl: playerState.avatarUrl, score: playerState.score, streak: 2}];
    stage.append(
      el('div', {className: 'arena-card stack-lg'}, [
        el('h2', {style: 'text-align: center;', text: 'Final Podium'}),
        renderPodium(entries),
        el('div', {className: 'cluster', style: 'justify-content: center;'}, [
          el('a', {
            href: playerState.gameId
              ? `./results.html?mode=live&game=${encodeURIComponent(playerState.gameId)}`
              : './results.html?mode=live',
            className: 'btn btn-primary',
            text: 'Full Match Summary',
          }),
          el('a', {href: './join.html', className: 'btn btn-secondary', text: 'Join Another Game'}),
        ]),
      ]),
    );
    return;
  }

  const q = playerState.currentQuestion;
  if (!q) {
    stage.appendChild(renderStateBox({title: 'Syncing question...', message: 'Waiting for next question payload.'}));
    return;
  }

  const alreadySubmitted = playerState.submittedQuestionIndex === playerState.questionIndex;
  const isLocked = playerState.status === S.ANSWER_LOCKED || alreadySubmitted;
  const isRevealed = playerState.status === S.ANSWER_REVEAL;
  const correctId = liveMode ? playerState.revealedCorrectId : q.previewCorrectId;
  const explanation = liveMode ? playerState.revealedExplanation : q.previewExplanation;
  const safeQImg = safeImageUrl(q.image_url || q.imageUrl || '');

  stage.append(
    el('div', {className: 'arena-card stack-lg'}, [
      el('div', {className: 'between'}, [
        el('span', {className: 'font-mono text-on-dark-muted', text: `Q${playerState.questionIndex + 1} · ${playerState.status}`}),
        el('div', {className: 'cluster'}, [
          el('span', {id: 'player-score-readout', className: 'font-mono', style: 'font-weight: 700; color: #fde68a;', text: `Score: ${playerState.score.toLocaleString()}`}),
          playerState.status === S.ANSWER_SUBMISSION && liveMode
            ? el('span', {id: 'player-timer-readout', className: 'font-mono', style: 'font-weight: 700;', text: `${playerState.remainingSeconds}s`})
            : null,
        ]),
      ]),
      renderKahootQuestionBanner(q.question_text || q.text),
      safeQImg
        ? el('div', {className: 'kahoot-media-box', style: 'margin-inline: auto;'}, [
            el('img', {
              src: safeQImg,
              alt: `Question ${playerState.questionIndex + 1} visual`,
              className: 'kahoot-media-img',
              referrerPolicy: 'no-referrer',
            }),
          ])
        : null,
      el(
        'div',
        {className: 'answer-grid'},
        (q.options || []).map((opt, idx) => {
          let tileState = 'idle';
          if (isRevealed) {
            if (opt.id === correctId) tileState = 'correct';
            else if (opt.id === playerState.selectedId) tileState = 'wrong';
            else tileState = 'dimmed';
          }
          return createAnswerTile({
            index: idx,
            text: opt.text,
            selected: playerState.selectedId === opt.id,
            disabled: isLocked || isRevealed,
            state: tileState,
            onClick: () => handleAnswerClick(opt.id),
          });
        }),
      ),
      isLocked && !isRevealed
        ? el('p', {
            className: 'text-on-dark-muted',
            style: 'text-align: center;',
            text: 'Answer locked on the server. Waiting for host reveal...',
          })
        : null,
      isRevealed
        ? el('div', {className: 'stack-sm'}, [
            el('div', {
              className: `form-alert ${playerState.selectedId === correctId ? 'is-success' : 'is-error'}`,
              text:
                playerState.selectedId === correctId
                  ? playerState.lastRoundEarned > 0
                    ? `Correct answer! +${playerState.lastRoundEarned.toLocaleString()} pts (Total: ${playerState.score.toLocaleString()} pts)`
                    : `Correct answer! Total score: ${playerState.score.toLocaleString()} pts.`
                  : 'Round revealed. Watch the leaderboard for updated standings.',
            }),
            explanation
              ? el('div', {className: 'explanation-box'}, [
                  el('strong', {text: 'Explanation: '}),
                  el('span', {text: explanation}),
                ])
              : null,
          ])
        : null,
    ]),
  );
}

stateSelect?.addEventListener('change', (event) => {
  if (liveMode) return;
  playerState.status = event.target.value;
  if (playerState.status === S.ANSWER_SUBMISSION) {
    playerState.selectedId = null;
    playerState.submittedQuestionIndex = -1;
  }
  render();
});

async function initPlayerArena() {
  if (!liveMode) {
    render();
    return;
  }

  if (stateSelect) stateSelect.classList.add('hidden');

  const saved = loadPlayerSession();
  const savedPlayerId = saved?.playerId || saved?.participantId || '';
  if (!saved || !saved.pin || !savedPlayerId) {
    if (stage) {
      clear(stage);
      stage.appendChild(
        renderStateBox({
          title: 'No active player session',
          message: 'Enter a 6-digit PIN and nickname to join a live game.',
          actionLabel: 'Join Live Game',
          actionHref: './join.html',
        }),
      );
    }
    return;
  }

  // Reconnect / hydrate live state directly from Supabase tables
  const {data, error} = await joinLiveGame({
    pin: saved.pin,
    nickname: saved.nickname,
    playerId: savedPlayerId,
    reconnectToken: saved.reconnectToken || '',
    avatarUrl: saved.avatarUrl || loadLocalPlayerAvatar(),
  });

  if (error || !data?.game || !data?.player) {
    clearPlayerSession();
    if (stage) {
      clear(stage);
      stage.appendChild(
        renderStateBox({
          title: 'Could not reconnect to live game',
          message: error || 'The game may have already ended.',
          actionLabel: 'Join Another Game',
          actionHref: './join.html',
        }),
      );
    }
    return;
  }

  playerState.gameId = data.game.id;
  playerState.pin = data.game.pin;
  playerState.playerId = data.player.id;
  playerState.nickname = data.player.nickname;
  playerState.avatarUrl = data.player.avatar_url || saved.avatarUrl || loadLocalPlayerAvatar();
  playerState.reconnectToken = data.reconnectToken || saved.reconnectToken || '';
  playerState.score = data.player.score || 0;
  playerState.status = data.game.status;
  playerState.questionIndex = data.game.currentQuestionIndex || 0;
  playerState.answerDeadlineAt = data.game.answerDeadlineAt || null;
  playerState.revealedCorrectId = data.game.revealedCorrectOptionId || null;
  playerState.revealedExplanation = data.game.revealedExplanation || '';
  playerState.currentQuestion = data.currentQuestion || null;
  playerState.leaderboard = data.leaderboard || [];

  savePlayerSession({
    gameId: playerState.gameId,
    pin: playerState.pin,
    participantId: playerState.playerId,
    playerId: playerState.playerId,
    nickname: playerState.nickname,
    avatarUrl: playerState.avatarUrl,
    reconnectToken: playerState.reconnectToken,
  });

  playerState.unsubRealtime = subscribeToLiveGame({
    gameId: playerState.gameId,
    onGameChange: async (row) => {
      const prevIdx = playerState.questionIndex;
      playerState.status = row.status;
      playerState.questionIndex = row.current_question_index || 0;
      playerState.answerDeadlineAt = row.answer_deadline_at || null;
      playerState.revealedCorrectId = row.status === S.ANSWER_REVEAL ? row.revealed_correct_option_id : null;
      playerState.revealedExplanation = row.status === S.ANSWER_REVEAL ? row.revealed_explanation || '' : '';

      if (row.quiz_id) playerState.quizId = row.quiz_id;

      if (playerState.questionIndex !== prevIdx || (row.status === S.ANSWER_SUBMISSION && !playerState.currentQuestion)) {
        playerState.selectedId = null;
        playerState.submittedQuestionIndex = -1;
        playerState.answeredAtMs = 0;
        playerState.lastRoundEarned = 0;
        playerState.questionStartedAtMs = row.question_started_at ? new Date(row.question_started_at).getTime() : Date.now();
        if (row.quiz_id) {
          playerState.currentQuestion = await fetchQuestionPublicByPosition(row.quiz_id, playerState.questionIndex);
        }
      } else if (row.status === S.ANSWER_SUBMISSION && row.question_started_at) {
        playerState.questionStartedAtMs = new Date(row.question_started_at).getTime();
      }

      if (row.status === S.ANSWER_SUBMISSION) {
        startCountdown();
      } else {
        stopTimer();
      }

      if (row.status === S.ANSWER_REVEAL || row.status === S.LEADERBOARD || row.status === S.FINAL_RESULTS) {
        const {players} = await fetchLivePlayers(playerState.gameId);
        const me = players.find((p) => p.id === playerState.playerId);
        const serverScore = Number(me?.score || 0);

        if (serverScore > playerState.score) {
          playerState.lastRoundEarned = serverScore - playerState.score;
          playerState.score = serverScore;
          playerState.scoredQuestionIndex = playerState.questionIndex;
        } else if (
          row.status === S.ANSWER_REVEAL &&
          playerState.scoredQuestionIndex !== playerState.questionIndex &&
          playerState.submittedQuestionIndex === playerState.questionIndex &&
          playerState.selectedId &&
          playerState.revealedCorrectId &&
          String(playerState.selectedId).trim().toLowerCase() === String(playerState.revealedCorrectId).trim().toLowerCase()
        ) {
          const totalMs = Math.max(1000, Number(playerState.currentQuestion?.timer_seconds || 20) * 1000);
          const elapsedMs = playerState.questionStartedAtMs
            ? Math.max(0, Math.min(totalMs, (playerState.answeredAtMs || Date.now()) - playerState.questionStartedAtMs))
            : 0;
          const remainingRatio = Math.max(0, Math.min(1, (totalMs - elapsedMs) / totalMs));
          const earned = Math.round(Number(playerState.currentQuestion?.points || 1000) * (0.5 + 0.5 * remainingRatio));
          playerState.lastRoundEarned = earned;
          playerState.score += earned;
          playerState.scoredQuestionIndex = playerState.questionIndex;
        }

        playerState.leaderboard = players.map((p) =>
          p.id === playerState.playerId ? {...p, score: Math.max(Number(p.score || 0), playerState.score)} : p,
        );
      }

      if (isTerminalGameState(row.status)) {
        clearPlayerSession();
        cleanupRealtime();
      }
      render();
    },
    onPlayersChange: (players) => {
      const me = players.find((p) => p.id === playerState.playerId);
      if (me && Number(me.score || 0) > playerState.score) {
        playerState.score = Number(me.score || 0);
      }
      playerState.leaderboard = players.map((p) =>
        p.id === playerState.playerId ? {...p, score: Math.max(Number(p.score || 0), playerState.score)} : p,
      );
      if (
        playerState.status === S.ANSWER_REVEAL ||
        playerState.status === S.LEADERBOARD ||
        playerState.status === S.FINAL_RESULTS
      ) {
        render();
      }
    },
    onConnectionChange: (connStatus) => {
      if (connStatus === 'CHANNEL_ERROR' || connStatus === 'TIMED_OUT') {
        showToast('Connection interrupted. Refreshing this tab will reconnect your session.', 'error');
      }
    },
  });

  if (playerState.status === S.ANSWER_SUBMISSION) {
    startCountdown();
  }
  render();
}

window.addEventListener('pagehide', () => {
  stopTimer();
  cleanupRealtime();
});

initPlayerArena();
