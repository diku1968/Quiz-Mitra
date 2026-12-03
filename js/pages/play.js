import {getCurrentProfile, isAuthAvailable, updateProfile} from '../core/auth-service.js';
import {getLanguageLabel} from '../core/config.js';
import {$, clear, el, getQueryParam, safeImageUrl} from '../core/dom.js';
import {
  clearLocalPlayerAvatar,
  compressClientAvatarDataUrl,
  loadLocalPlayerAvatar,
  saveLocalPlayerAvatar,
  uploadProfileAvatar,
} from '../core/image-utils.js';
import {
  fetchPublicQuizForPlay,
  finalizeSelfPlayResults,
  submitContentReport,
  verifySelfPlayAnswer,
} from '../core/selfplay-service.js';
import {fetchUserLikedQuizIds, incrementQuizPlayCount, toggleQuizLike} from '../core/social-service.js';
import {isSupabaseConfigured} from '../core/supabase-client.js';
import {
  createAnswerTile,
  createAvatarNode,
  mountAppShell,
  renderKahootQuestionBanner,
  renderStateBox,
  showToast,
} from '../core/ui.js';
import {findQuizById} from '../data/mock-data.js';

mountAppShell({activePage: 'play'});

const requestedQuizId = getQueryParam('quiz');
const stage = $('#selfplay-stage');

const state = {
  quiz: null,
  questions: [],
  phase: 'loading',
  index: 0,
  selectedId: null,
  lastResponseTimeMs: 0,
  remaining: 0,
  questionStartedAt: 0,
  score: 0,
  timerId: null,
  verifying: false,
  lastFeedback: null,
  submittedAnswers: [],
  reviewItems: [],
  playerUserId: '',
  playerName: 'Player',
  playerAvatarUrl: loadLocalPlayerAvatar(),
  uploadingAvatar: false,
  liked: false,
  likeBusy: false,
  playCounted: false,
};

function stopTimer() {
  if (state.timerId) {
    window.clearInterval(state.timerId);
    state.timerId = null;
  }
}

async function handleClientAvatarFile(file) {
  if (!file || state.uploadingAvatar) return;
  state.uploadingAvatar = true;
  render();

  let res;
  if (state.playerUserId && isAuthAvailable()) {
    res = await uploadProfileAvatar(file, state.playerUserId);
    if (res.url && !res.error) {
      await updateProfile({displayName: state.playerName, avatarUrl: res.url});
    }
  } else {
    res = await compressClientAvatarDataUrl(file);
  }

  state.uploadingAvatar = false;
  if (res.error || !res.url) {
    showToast(res.error || 'Could not upload picture.', 'error');
    render();
    return;
  }

  state.playerAvatarUrl = res.url;
  saveLocalPlayerAvatar(res.url);
  showToast('Player picture updated!', 'success');
  render();
}

async function handleRemoveClientAvatar() {
  state.playerAvatarUrl = '';
  clearLocalPlayerAvatar();
  if (state.playerUserId && isAuthAvailable()) {
    await updateProfile({displayName: state.playerName, avatarUrl: ''});
  }
  showToast('Player picture removed.', 'success');
  render();
}

function renderClientPhotoBar() {
  const fileInput = el('input', {
    type: 'file',
    className: 'file-input-hidden',
    accept: 'image/jpeg,image/png,image/webp',
    onChange: (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) handleClientAvatarFile(file);
    },
  });

  const uploadBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    disabled: state.uploadingAvatar,
    text: state.uploadingAvatar ? 'Uploading...' : state.playerAvatarUrl ? 'Change Picture' : 'Upload Picture',
    onClick: () => fileInput.click(),
  });

  const removeBtn = state.playerAvatarUrl
    ? el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-sm',
        disabled: state.uploadingAvatar,
        text: 'Remove',
        onClick: handleRemoveClientAvatar,
      })
    : null;

  return el('div', {className: 'avatar-upload-bar'}, [
    createAvatarNode({src: state.playerAvatarUrl, name: state.playerName, size: 'md'}),
    el('div', {className: 'stack-sm', style: 'flex: 1; min-width: 180px;'}, [
      el('strong', {text: `Playing as ${state.playerName}`}),
      el('span', {
        className: 'text-muted',
        style: 'font-size: 0.8125rem;',
        text: 'Optional: upload your picture to personalize your player badge.',
      }),
    ]),
    el('div', {className: 'cluster'}, [fileInput, uploadBtn, removeBtn]),
  ]);
}

async function runServerVerification(optionId, responseTimeMs) {
  const q = state.questions[state.index];
  state.verifying = true;
  render();

  const {result, error} = await verifySelfPlayAnswer({
    quizId: state.quiz.id,
    questionId: q.id,
    selectedOptionId: optionId || '',
    responseTimeMs,
  });
  state.verifying = false;

  if (error || !result) {
    showToast(error || 'Could not verify answer right now.', 'error');
    state.phase = 'feedback';
    state.lastFeedback = {
      verificationError: true,
      isCorrect: false,
      correctOptionId: '',
      correctText: '',
      explanation: error || 'Answer verification service could not be reached.',
      earned: 0,
    };
    render();
    return;
  }

  const correctText = q.options.find((o) => o.id === result.correctOptionId)?.text || '';
  const selectedText = q.options.find((o) => o.id === optionId)?.text || 'No answer (time expired)';
  state.score += Number(result.pointsAwarded || 0);
  state.submittedAnswers.push({
    questionId: q.id,
    selectedOptionId: optionId || '',
    responseTimeMs,
  });
  state.lastFeedback = {
    verificationError: false,
    isCorrect: Boolean(result.isCorrect),
    correctOptionId: result.correctOptionId,
    correctText,
    explanation: result.explanation || '',
    earned: Number(result.pointsAwarded || 0),
  };
  state.reviewItems.push({
    questionText: q.text,
    selectedText,
    correctText,
    explanation: result.explanation || '',
    isCorrect: Boolean(result.isCorrect),
    earned: Number(result.pointsAwarded || 0),
  });
  state.phase = 'feedback';
  render();
}

async function submitChoice(optionId) {
  if (state.phase !== 'question' || state.verifying) return;
  stopTimer();
  const q = state.questions[state.index];
  const responseTimeMs = Math.max(0, Date.now() - state.questionStartedAt);
  state.selectedId = optionId;
  state.lastResponseTimeMs = responseTimeMs;

  if (isSupabaseConfigured()) {
    await runServerVerification(optionId, responseTimeMs);
    return;
  }

  // Local mock fallback when Supabase is not configured
  const isCorrect = optionId === q.previewCorrectId;
  const earned = isCorrect ? Math.round(q.points * (0.5 + 0.5 * (state.remaining / q.timerSeconds))) : 0;
  const correctText = q.options.find((o) => o.id === q.previewCorrectId)?.text || '';
  const selectedText = q.options.find((o) => o.id === optionId)?.text || 'No answer (time expired)';
  state.score += earned;
  state.lastFeedback = {
    verificationError: false,
    isCorrect,
    correctOptionId: q.previewCorrectId,
    correctText,
    explanation: q.previewExplanation || '',
    earned,
  };
  state.reviewItems.push({
    questionText: q.text,
    selectedText,
    correctText,
    explanation: q.previewExplanation || '',
    isCorrect,
    earned,
  });
  state.phase = 'feedback';
  render();
}

function startQuestion(idx) {
  state.index = idx;
  state.selectedId = null;
  state.lastResponseTimeMs = 0;
  state.lastFeedback = null;
  state.phase = 'question';
  state.remaining = state.questions[idx].timerSeconds;
  state.questionStartedAt = Date.now();
  render();

  stopTimer();
  state.timerId = window.setInterval(() => {
    state.remaining -= 1;
    if (state.remaining <= 0) {
      state.remaining = 0;
      submitChoice(null);
      return;
    }
    const readout = $('#play-timer-readout');
    const fill = $('#play-timer-fill');
    if (readout) {
      readout.textContent = `${state.remaining}`;
      readout.classList.toggle('is-low', state.remaining <= 5);
    }
    if (fill) {
      fill.style.transform = `scaleX(${Math.max(0, state.remaining / state.questions[state.index].timerSeconds)})`;
      fill.classList.toggle('is-low', state.remaining <= 5);
    }
  }, 1000);
}

async function finishQuiz() {
  if (isSupabaseConfigured()) {
    state.phase = 'saving';
    render();
    const {summary, error} = await finalizeSelfPlayResults({
      quizId: state.quiz.id,
      answers: state.submittedAnswers,
    });

    if (summary && !error) {
      try {
        sessionStorage.setItem('quizmitra_last_result', JSON.stringify(summary));
      } catch {
        // Ignore storage errors.
      }
      window.location.href = `./results.html?mode=self_play&quiz=${encodeURIComponent(state.quiz.id)}`;
      return;
    }
    showToast(error || 'Showing local summary (server result save failed).', 'error');
  }

  const fallbackPayload = {
    mode: 'self_play',
    quizId: state.quiz.id,
    quizTitle: state.quiz.title,
    score: state.score,
    totalQuestions: state.questions.length,
    correctCount: state.reviewItems.filter((a) => a.isCorrect).length,
    savedResultId: null,
    review: state.reviewItems,
  };
  try {
    sessionStorage.setItem('quizmitra_last_result', JSON.stringify(fallbackPayload));
  } catch {
    // Ignore.
  }
  window.location.href = `./results.html?mode=self_play&quiz=${encodeURIComponent(state.quiz.id)}`;
}

function renderReportForm() {
  if (!isSupabaseConfigured()) return null;
  const detailsWrap = el('details', {style: 'margin-top: 0.5rem;'});
  const reasonInput = el('input', {
    type: 'text',
    className: 'input',
    maxlength: '120',
    placeholder: 'e.g. Incorrect option or inappropriate content',
  });
  const submitBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    text: 'Submit Report',
    onClick: async () => {
      const reason = reasonInput.value.trim();
      if (reason.length < 3) {
        showToast('Enter a brief reason (at least 3 characters).', 'error');
        return;
      }
      submitBtn.disabled = true;
      const {error} = await submitContentReport({quizId: state.quiz.id, reason});
      submitBtn.disabled = false;
      if (error) {
        showToast(error, 'error');
        return;
      }
      reasonInput.value = '';
      detailsWrap.open = false;
      showToast('Report submitted for Admin review.', 'success');
    },
  });

  detailsWrap.append(
    el('summary', {className: 'text-muted', style: 'cursor: pointer; font-size: 0.875rem;', text: 'Report an issue with this quiz'}),
    el('div', {className: 'cluster', style: 'margin-top: 0.75rem;'}, [reasonInput, submitBtn]),
  );
  return detailsWrap;
}

function render() {
  if (!stage) return;
  clear(stage);

  if (state.phase === 'loading') {
    stage.appendChild(
      renderStateBox({title: 'Loading quiz...', message: 'Fetching player-safe quiz questions.'}),
    );
    return;
  }

  if (state.phase === 'saving') {
    stage.appendChild(
      renderStateBox({title: 'Calculating final results...', message: 'Verifying score on the server and saving progress.'}),
    );
    return;
  }

  if (state.phase === 'error' || !state.quiz) {
    stage.appendChild(
      renderStateBox({
        title: 'Quiz unavailable',
        message: 'This quiz could not be loaded or may be private.',
        actionLabel: 'Browse Public Quizzes',
        actionHref: './discover.html',
      }),
    );
    return;
  }

  if (state.phase === 'instructions') {
    const playsVal = Number(state.quiz.playsCount ?? state.quiz.playCount ?? 0);
    const participantsVal = Number(state.quiz.participantsCount ?? 0);
    const likesVal = Number(state.quiz.likesCount ?? 0);

    const likeBtn = el(
      'button',
      {
        type: 'button',
        className: `quiz-like-btn${state.liked ? ' is-liked' : ''}`,
        disabled: state.likeBusy,
        'aria-pressed': String(state.liked),
        onClick: async () => {
          if (state.likeBusy) return;
          state.likeBusy = true;
          const prevLiked = state.liked;
          const prevCount = Number(state.quiz.likesCount ?? 0);
          state.liked = !prevLiked;
          state.quiz.likesCount = Math.max(0, prevCount + (state.liked ? 1 : -1));
          render();

          const res = await toggleQuizLike({
            quizId: state.quiz.id,
            currentlyLiked: prevLiked,
            currentLikesCount: prevCount,
          });
          state.likeBusy = false;
          if (res?.error) {
            state.liked = prevLiked;
            state.quiz.likesCount = prevCount;
            showToast(res.error, 'error');
          } else if (res) {
            state.liked = Boolean(res.liked);
            state.quiz.likesCount = Number(res.likesCount ?? state.quiz.likesCount);
          }
          render();
        },
      },
      [
        el('span', {'aria-hidden': 'true', text: state.liked ? '♥' : '♡'}),
        el('span', {text: `${likesVal.toLocaleString()} likes`}),
      ],
    );

    stage.append(
      el('div', {className: 'card stack-lg'}, [
        el('div', {className: 'meta-line'}, [
          el('span', {text: state.quiz.category}),
          el('span', {className: 'meta-sep', text: '·'}),
          el('span', {text: getLanguageLabel(state.quiz.language)}),
          el('span', {className: 'meta-sep', text: '·'}),
          el('span', {className: 'tabular-nums', text: `${state.questions.length} Questions`}),
        ]),
        el('h1', {text: state.quiz.title}),
        el('p', {className: 'text-secondary', text: state.quiz.description}),
        el('div', {className: 'quiz-creator-row'}, [
          createAvatarNode({src: state.quiz.authorAvatar || '', name: state.quiz.author || 'Creator', size: 'sm'}),
          el('span', {text: `Created by ${state.quiz.author || 'Creator'}`}),
        ]),
        el('div', {className: 'quiz-social-row'}, [
          el('div', {className: 'quiz-social-metrics'}, [
            el('span', {className: 'quiz-social-stat', text: `▶ ${playsVal.toLocaleString()} plays`}),
            el('span', {className: 'quiz-social-stat', text: `👥 ${participantsVal.toLocaleString()} participants`}),
          ]),
          likeBtn,
        ]),
        renderClientPhotoBar(),
        el('p', {
          className: 'text-muted',
          style: 'font-size: 0.875rem;',
          text: 'Answer each question before the countdown ends. Faster correct answers award higher speed bonuses. Logged-in users have their final scores saved automatically.',
        }),
        el('div', {className: 'cluster'}, [
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-lg',
            text: 'Start Self Play',
            onClick: () => {
              if (!state.playCounted && state.quiz?.id) {
                state.playCounted = true;
                state.quiz.playsCount = Number(state.quiz.playsCount ?? state.quiz.playCount ?? 0) + 1;
                state.quiz.playCount = state.quiz.playsCount;
                incrementQuizPlayCount(state.quiz.id);
              }
              startQuestion(0);
            },
          }),
          el('a', {href: `./host.html?quiz=${encodeURIComponent(state.quiz.id)}`, className: 'btn btn-secondary btn-lg', text: 'Host Live'}),
          el('a', {href: './discover.html', className: 'btn btn-ghost btn-lg', text: 'Back to Discover'}),
        ]),
        renderReportForm(),
      ]),
    );
    return;
  }

  const q = state.questions[state.index];
  const isFeedback = state.phase === 'feedback';
  const fb = state.lastFeedback;
  const ratio = Math.max(0, state.remaining / q.timerSeconds);
  const safeQImg = safeImageUrl(q.imageUrl);

  const timerCircle = el('div', {
    id: 'play-timer-readout',
    className: `kahoot-timer-circle${state.remaining <= 5 ? ' is-low' : ''}`,
    text: `${state.remaining}`,
  });

  const centerMedia = safeQImg
    ? el('div', {className: 'kahoot-media-box'}, [
        el('img', {
          src: safeQImg,
          alt: `Illustration for question ${state.index + 1}`,
          className: 'kahoot-media-img',
          referrerPolicy: 'no-referrer',
        }),
      ])
    : el('div', {className: 'kahoot-media-box'}, [
        el('div', {className: 'kahoot-media-placeholder'}, [
          el('span', {className: 'kahoot-points-pill', text: `${Number(q.points || 1000).toLocaleString()} PTS`}),
          el('span', {
            className: 'text-secondary',
            style: 'font-size: 0.85rem;',
            text: `Question ${state.index + 1} of ${state.questions.length}`,
          }),
        ]),
      ]);

  const sideScore = el('div', {className: 'kahoot-side-stat'}, [
    el('span', {className: 'kahoot-side-stat-num', text: state.score.toLocaleString()}),
    el('span', {className: 'kahoot-side-stat-label text-secondary', text: 'Score'}),
  ]);

  stage.append(
    el('div', {className: 'card stack-lg'}, [
      el('div', {className: 'between'}, [
        el('div', {className: 'player-chip'}, [
          createAvatarNode({src: state.playerAvatarUrl, name: state.playerName, size: 'xs'}),
          el('span', {className: 'font-mono text-secondary', text: `Question ${state.index + 1} / ${state.questions.length}`}),
        ]),
        el('span', {className: 'font-mono text-secondary', style: 'font-weight: 700;', text: `${q.points} pts`}),
      ]),
      renderKahootQuestionBanner(q.text),
      el('div', {className: 'timer-track'}, [
        el('div', {
          id: 'play-timer-fill',
          className: `timer-fill ${state.remaining <= 5 ? 'is-low' : ''}`,
          style: `transform: scaleX(${ratio});`,
        }),
      ]),
      el('div', {className: 'kahoot-center-stage'}, [timerCircle, centerMedia, sideScore]),
      el(
        'div',
        {className: 'answer-grid'},
        q.options.map((opt, idx) => {
          let tileState = 'idle';
          if (isFeedback && fb && !fb.verificationError) {
            if (opt.id === fb.correctOptionId) tileState = 'correct';
            else if (opt.id === state.selectedId) tileState = 'wrong';
            else tileState = 'dimmed';
          }
          return createAnswerTile({
            index: idx,
            text: opt.text,
            selected: state.selectedId === opt.id,
            disabled: isFeedback || state.verifying,
            state: tileState,
            onClick: () => submitChoice(opt.id),
          });
        }),
      ),
      state.verifying
        ? el('p', {className: 'text-secondary', text: 'Checking answer securely on the server...'})
        : null,
      isFeedback && fb
        ? el('div', {className: 'stack-md'}, [
            el('div', {
              className: `form-alert ${fb.verificationError ? 'is-error' : fb.isCorrect ? 'is-success' : 'is-error'}`,
              text: fb.verificationError
                ? 'Could not verify this answer with the server yet (your selection was NOT marked wrong).'
                : fb.isCorrect
                  ? `Correct! +${fb.earned} points.`
                  : `Incorrect. Correct answer: ${fb.correctText}.`,
            }),
            fb.explanation
              ? el('div', {className: 'explanation-box'}, [
                  el('strong', {text: fb.verificationError ? 'How to fix: ' : 'Explanation: '}),
                  el('span', {text: fb.explanation}),
                ])
              : null,
            el('div', {className: 'cluster'}, [
              fb.verificationError
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-secondary',
                    text: 'Retry Check',
                    onClick: () => runServerVerification(state.selectedId, state.lastResponseTimeMs),
                  })
                : null,
              el('button', {
                type: 'button',
                className: 'btn btn-primary',
                text: state.index + 1 < state.questions.length ? 'Next Question' : 'View Final Results',
                onClick: () => {
                  if (state.index + 1 < state.questions.length) {
                    startQuestion(state.index + 1);
                  } else {
                    finishQuiz();
                  }
                },
              }),
            ]),
          ])
        : null,
    ]),
  );
}

async function initPlay() {
  render();

  if (isAuthAvailable()) {
    const {user, profile} = await getCurrentProfile();
    if (user) {
      state.playerUserId = user.id;
      state.playerName = profile?.display_name || user.email?.split('@')[0] || 'Player';
      if (profile?.avatar_url) {
        state.playerAvatarUrl = profile.avatar_url;
        saveLocalPlayerAvatar(profile.avatar_url);
      }
    }
  }

  if (isSupabaseConfigured() && requestedQuizId) {
    const {quiz, error} = await fetchPublicQuizForPlay(requestedQuizId);
    if (error || !quiz) {
      state.phase = 'error';
      render();
      return;
    }
    state.quiz = quiz;
    state.questions = quiz.questions;
    const likedSet = await fetchUserLikedQuizIds([quiz.id]);
    state.liked = likedSet.has(String(quiz.id));
    state.phase = 'instructions';
    render();
    return;
  }

  const mock = findQuizById(requestedQuizId);
  state.quiz = {...mock};
  state.questions = mock.questions.length > 0 ? mock.questions : findQuizById('qz-solar-101').questions;
  const likedSet = await fetchUserLikedQuizIds([state.quiz.id]);
  state.liked = likedSet.has(String(state.quiz.id));
  state.phase = 'instructions';
  render();
}

window.addEventListener('pagehide', stopTimer);
initPlay();

