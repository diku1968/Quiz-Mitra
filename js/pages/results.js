import {$, clear, el, getQueryParam} from '../core/dom.js';
import {fetchLiveGameSummary} from '../core/game-service.js';
import {isSupabaseConfigured} from '../core/supabase-client.js';
import {mountAppShell, renderLeaderboard, renderPodium, renderStateBox} from '../core/ui.js';
import {MOCK_LOBBY_PLAYERS, MOCK_QUIZZES} from '../data/mock-data.js';

const modeParam = getQueryParam('mode') || 'self_play';
const gameIdParam = getQueryParam('game');
mountAppShell({activePage: 'results'});

const root = $('#results-root');

function loadStoredResult() {
  try {
    const raw = sessionStorage.getItem('quizmitra_last_result');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function initResults() {
  if (!root) return;
  clear(root);

  if (modeParam === 'live') {
    let summary = {
      quizTitle: 'Solar System & Space Exploration',
      pin: '482910',
      leaderboard: MOCK_LOBBY_PLAYERS,
    };

    if (isSupabaseConfigured() && gameIdParam) {
      root.appendChild(renderStateBox({title: 'Loading final podium...', message: 'Fetching official live match standings.'}));
      const {data, error} = await fetchLiveGameSummary(gameIdParam);
      clear(root);
      if (error || !data) {
        root.appendChild(
          renderStateBox({
            title: 'Match summary unavailable',
            message: error || 'Could not load final live standings.',
            actionLabel: 'Join Another Game',
            actionHref: './join.html',
          }),
        );
        return;
      }
      summary = data;
    }

    root.append(
      el('div', {className: 'card stack-lg'}, [
        el('div', {className: 'between'}, [
          el('div', {className: 'stack-sm'}, [
            el('h1', {text: 'Live Game Results'}),
            el('p', {className: 'text-secondary', text: `${summary.quizTitle} · PIN ${summary.pin}`}),
          ]),
          el('div', {className: 'cluster'}, [
            el('a', {href: './join.html', className: 'btn btn-primary', text: 'Join Another Game'}),
            el('a', {href: './discover.html', className: 'btn btn-secondary', text: 'Discover Quizzes'}),
          ]),
        ]),
        renderPodium(summary.leaderboard || []),
        renderLeaderboard(summary.leaderboard || []),
      ]),
    );
    return;
  }

  const stored = loadStoredResult();
  const fallbackQuiz = MOCK_QUIZZES[0];
  const data = stored || {
    quizId: fallbackQuiz.id,
    quizTitle: fallbackQuiz.title,
    score: 2850,
    correctCount: 3,
    totalQuestions: 4,
    savedResultId: null,
    review: fallbackQuiz.questions.map((q, idx) => ({
      questionText: q.text,
      selectedText: q.options[idx === 2 ? 0 : q.options.findIndex((o) => o.id === q.previewCorrectId)].text,
      correctText: q.options.find((o) => o.id === q.previewCorrectId)?.text || '',
      explanation: q.previewExplanation,
      isCorrect: idx !== 2,
      earned: idx !== 2 ? q.points : 0,
    })),
  };

  const accuracy =
    typeof data.accuracyPct === 'number'
      ? Math.round(data.accuracyPct)
      : data.totalQuestions > 0
        ? Math.round((data.correctCount / data.totalQuestions) * 100)
        : 0;

  root.append(
    el('div', {className: 'stack-lg'}, [
      el('div', {className: 'card stack-md'}, [
        el('div', {className: 'between'}, [
          el('div', {className: 'stack-sm'}, [
            el('h1', {text: data.quizTitle}),
            el('p', {
              className: 'text-secondary',
              text: data.savedResultId
                ? 'Self-Play Summary · Score saved to your Dhiren Pathak Present Quiz Mitra history.'
                : 'Self-Play Summary · Sign in to save future scores to your dashboard.',
            }),
          ]),
          el('div', {className: 'cluster'}, [
            el('a', {href: `./play.html?quiz=${encodeURIComponent(data.quizId)}`, className: 'btn btn-primary', text: 'Retry Quiz'}),
            el('a', {href: './discover.html', className: 'btn btn-secondary', text: 'More Quizzes'}),
          ]),
        ]),
        el('div', {className: 'grid-3'}, [
          el('div', {className: 'kpi-card'}, [
            el('span', {className: 'kpi-value', text: Number(data.score || 0).toLocaleString()}),
            el('span', {className: 'kpi-label', text: 'Final Score'}),
          ]),
          el('div', {className: 'kpi-card'}, [
            el('span', {className: 'kpi-value', text: `${accuracy}%`}),
            el('span', {className: 'kpi-label', text: 'Accuracy'}),
          ]),
          el('div', {className: 'kpi-card'}, [
            el('span', {className: 'kpi-value', text: `${data.correctCount} / ${data.totalQuestions}`}),
            el('span', {className: 'kpi-label', text: 'Correct Answers'}),
          ]),
        ]),
      ]),
      el('section', {className: 'stack-md'}, [
        el('h2', {text: 'Question Review'}),
        ...(data.review || []).map((item, idx) =>
          el('article', {className: 'review-item'}, [
            el('div', {className: 'between'}, [
              el('strong', {text: `Q${idx + 1}. ${item.questionText}`}),
              el('span', {
                className: `review-verdict ${item.isCorrect ? 'is-correct' : 'is-wrong'}`,
                text: item.isCorrect ? `CORRECT · +${item.earned}` : 'INCORRECT · 0',
              }),
            ]),
            el('p', {className: 'text-secondary', text: `Your answer: ${item.selectedText} · Correct answer: ${item.correctText}`}),
            item.explanation ? el('p', {className: 'text-muted', text: item.explanation}) : null,
          ]),
        ),
      ]),
    ]),
  );
}

initResults();
