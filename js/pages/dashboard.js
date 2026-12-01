import {completeAuthRedirectFromUrl, getCurrentProfile, isAuthAvailable, updateProfile} from '../core/auth-service.js';
import {$, clear, el} from '../core/dom.js';
import {
  clearLocalPlayerAvatar,
  compressClientAvatarDataUrl,
  loadLocalPlayerAvatar,
  saveLocalPlayerAvatar,
  uploadProfileAvatar,
} from '../core/image-utils.js';
import {formatSupabaseError, getSupabaseClient} from '../core/supabase-client.js';
import {createAvatarNode, mountAppShell, showToast} from '../core/ui.js';
import {MOCK_DASHBOARD_RESULTS, MOCK_HOSTED_GAMES} from '../data/mock-data.js';

mountAppShell({activePage: 'dashboard'});

const resultsBody = $('#recent-results-body');
const hostedBody = $('#hosted-games-body');
const winnersGrid = $('#multiplayer-winners-grid');
const noticeEl = document.querySelector('.form-alert.is-info');
const kpiValues = document.querySelectorAll('.kpi-value');
const avatarPreviewEl = $('#dashboard-avatar-preview');
const avatarInput = $('#dashboard-avatar-input');
const avatarRemoveBtn = $('#dashboard-avatar-remove');
const userNameEl = $('#dashboard-user-name');
const avatarHintEl = $('#dashboard-avatar-hint');

let currentUserId = '';
let currentDisplayName = 'Player';
let currentAvatarUrl = loadLocalPlayerAvatar();

function renderDashboardAvatar() {
  if (avatarPreviewEl) {
    clear(avatarPreviewEl);
    avatarPreviewEl.appendChild(createAvatarNode({src: currentAvatarUrl, name: currentDisplayName, size: 'lg'}));
  }
  if (userNameEl) {
    userNameEl.textContent = currentDisplayName;
  }
  if (avatarRemoveBtn) {
    avatarRemoveBtn.classList.toggle('hidden', !currentAvatarUrl);
  }
}

avatarInput?.addEventListener('change', async () => {
  const file = avatarInput.files?.[0];
  avatarInput.value = '';
  if (!file) return;

  if (avatarHintEl) avatarHintEl.textContent = 'Compressing and uploading your picture...';
  let result;
  if (isAuthAvailable() && currentUserId) {
    result = await uploadProfileAvatar(file, currentUserId);
  } else {
    result = await compressClientAvatarDataUrl(file);
  }

  if (result.error || !result.url) {
    showToast(result.error || 'Could not upload picture.', 'error');
    if (avatarHintEl) avatarHintEl.textContent = result.error || 'Upload failed. Please try a JPEG, PNG, or WebP file.';
    return;
  }

  currentAvatarUrl = result.url;
  saveLocalPlayerAvatar(currentAvatarUrl);
  renderDashboardAvatar();

  if (isAuthAvailable() && currentUserId) {
    const {error} = await updateProfile({avatarUrl: currentAvatarUrl});
    if (error) {
      showToast(error, 'error');
      if (avatarHintEl) avatarHintEl.textContent = 'Saved locally, but could not update Supabase profile.';
      return;
    }
  }

  if (avatarHintEl) {
    avatarHintEl.textContent = 'Picture updated! It will appear on your dashboard, profile, and games.';
  }
  showToast('Profile picture updated!', 'success');
});

avatarRemoveBtn?.addEventListener('click', async () => {
  currentAvatarUrl = '';
  clearLocalPlayerAvatar();
  renderDashboardAvatar();
  if (isAuthAvailable() && currentUserId) {
    const {error} = await updateProfile({avatarUrl: null});
    if (error) {
      showToast(error, 'error');
      return;
    }
  }
  if (avatarHintEl) avatarHintEl.textContent = 'Picture removed. Upload a new one anytime.';
  showToast('Picture removed.', 'success');
});

function renderMultiplayerWinners(winners) {
  if (!winnersGrid) return;
  clear(winnersGrid);

  if (!winners || winners.length === 0) {
    winnersGrid.appendChild(
      el('div', {className: 'card stack-sm', style: 'grid-column: 1 / -1;'}, [
        el('strong', {text: 'No multiplayer winners yet'}),
        el('p', {
          className: 'text-secondary',
          text: 'Finish a live multiplayer game to showcase the winner’s name and points right here on your dashboard.',
        }),
      ]),
    );
    return;
  }

  for (const item of winners) {
    const resultsHref = item.id && !String(item.id).startsWith('mock-')
      ? `./results.html?mode=live&game=${encodeURIComponent(item.id)}`
      : './results.html?mode=live';

    winnersGrid.appendChild(
      el('article', {className: 'winner-card'}, [
        el('div', {className: 'winner-card-top'}, [
          el('span', {className: 'winner-rank-tag', text: 'Winner #1'}),
          el('span', {className: 'winner-points', text: `${Number(item.winnerScore || 0).toLocaleString()} pts`}),
        ]),
        el('div', {className: 'player-chip'}, [
          createAvatarNode({
            src: item.winnerAvatar || '',
            name: item.winnerName || 'Winner',
            size: 'sm',
          }),
          el('div', {}, [
            el('strong', {text: item.winnerName || 'No players'}),
            el('div', {className: 'winner-meta', text: item.quizTitle}),
          ]),
        ]),
        el('div', {className: 'between', style: 'font-size: 0.8125rem;'}, [
          el('span', {className: 'font-mono text-muted', text: `PIN ${item.pin} · ${item.players} players · ${item.date}`}),
          el('a', {href: resultsHref, className: 'btn btn-ghost btn-sm', text: 'Podium'}),
        ]),
      ]),
    );
  }
}

function renderRows(results, hosted, winners = []) {
  renderMultiplayerWinners(winners);

  if (resultsBody) {
    clear(resultsBody);
    if (results.length === 0) {
      resultsBody.appendChild(
        el('tr', {}, [
          el('td', {colspan: '5', className: 'text-muted', text: 'No quiz results recorded yet. Play a public quiz to see your progress.'}),
        ]),
      );
    } else {
      for (const row of results) {
        resultsBody.appendChild(
          el('tr', {}, [
            el('td', {text: row.quizTitle}),
            el('td', {text: row.mode}),
            el('td', {className: 'font-mono', text: Number(row.score || 0).toLocaleString()}),
            el('td', {className: 'font-mono', text: row.accuracy}),
            el('td', {className: 'font-mono text-muted', text: row.date}),
          ]),
        );
      }
    }
  }

  if (hostedBody) {
    clear(hostedBody);
    if (hosted.length === 0) {
      hostedBody.appendChild(
        el('tr', {}, [
          el('td', {colspan: '7', className: 'text-muted', text: 'You have not hosted any live games yet.'}),
        ]),
      );
    } else {
      for (const game of hosted) {
        const winnerCell = game.winnerName
          ? el('td', {}, [
              el('div', {className: 'player-chip'}, [
                createAvatarNode({src: game.winnerAvatar || '', name: game.winnerName, size: 'xs'}),
                el('strong', {text: game.winnerName}),
              ]),
            ])
          : el('td', {className: 'text-muted', text: '—'});

        const pointsCell = game.winnerName
          ? el('td', {className: 'font-mono', style: 'font-weight: 700;', text: `${Number(game.winnerScore || 0).toLocaleString()} pts`})
          : el('td', {className: 'font-mono text-muted', text: '—'});

        hostedBody.appendChild(
          el('tr', {}, [
            el('td', {className: 'font-mono', text: game.pin}),
            el('td', {text: game.quizTitle}),
            winnerCell,
            pointsCell,
            el('td', {className: 'font-mono', text: String(game.players)}),
            el('td', {text: game.status}),
            el('td', {className: 'font-mono text-muted', text: game.date}),
          ]),
        );
      }
    }
  }
}

async function fetchPlayersByGameIds(client, gameIds) {
  const byGame = new Map();
  if (!gameIds || gameIds.length === 0) return byGame;

  let res = await client
    .from('game_players')
    .select('game_id, nickname, score, joined_at, avatar_url')
    .in('game_id', gameIds)
    .order('score', {ascending: false})
    .order('joined_at', {ascending: true});

  if (res.error && String(res.error.message || '').toLowerCase().includes('avatar_url')) {
    res = await client
      .from('game_players')
      .select('game_id, nickname, score, joined_at')
      .in('game_id', gameIds)
      .order('score', {ascending: false})
      .order('joined_at', {ascending: true});
  }

  if (res.error || !Array.isArray(res.data)) return byGame;

  for (const player of res.data) {
    const list = byGame.get(player.game_id) || [];
    list.push(player);
    byGame.set(player.game_id, list);
  }
  return byGame;
}

async function initDashboard() {
  renderDashboardAvatar();

  if (!isAuthAvailable()) {
    if (noticeEl) {
      noticeEl.textContent = 'Preview mode active. Connect Supabase to load live account stats.';
    }
    renderRows(MOCK_DASHBOARD_RESULTS, MOCK_HOSTED_GAMES, MOCK_HOSTED_GAMES);
    return;
  }

  for (const kpi of kpiValues) {
    kpi.textContent = '—';
  }

  const callbackResult = await completeAuthRedirectFromUrl();
  if (callbackResult.confirmedNeedsSignIn) {
    window.location.href = './login.html?confirmed=1';
    return;
  }
  if (callbackResult.error) {
    if (noticeEl) {
      noticeEl.className = 'form-alert is-error';
      noticeEl.textContent = callbackResult.error;
    }
    return;
  }

  const {user, profile, error} = await getCurrentProfile();
  if (error) {
    if (noticeEl) {
      noticeEl.className = 'form-alert is-error';
      noticeEl.textContent = error;
    }
    return;
  }
  if (!user) {
    window.location.href = './login.html';
    return;
  }

  currentUserId = user.id;
  currentDisplayName = profile?.display_name || user.email || 'Player';
  if (profile?.avatar_url) {
    currentAvatarUrl = profile.avatar_url;
    saveLocalPlayerAvatar(currentAvatarUrl);
  }
  renderDashboardAvatar();

  if (noticeEl) {
    noticeEl.textContent = `Signed in as ${currentDisplayName} (${profile?.role || 'user'}).`;
  }

  const client = getSupabaseClient();
  if (!client) return;

  const [quizCountRes, resultsRes, hostedGamesRes, recentFinishedRes] = await Promise.all([
    client.from('quizzes').select('id', {count: 'exact', head: true}).eq('owner_id', user.id),
    client
      .from('quiz_results')
      .select('mode, total_score, accuracy_pct, completed_at, quizzes(title)')
      .eq('user_id', user.id)
      .order('completed_at', {ascending: false})
      .limit(10),
    client
      .from('live_games')
      .select('id, pin, status, created_at, quizzes(title)')
      .eq('host_id', user.id)
      .order('created_at', {ascending: false})
      .limit(10),
    client
      .from('live_games')
      .select('id, pin, status, created_at, quizzes(title)')
      .eq('status', 'FINAL_RESULTS')
      .order('created_at', {ascending: false})
      .limit(6),
  ]);

  if (resultsRes.error || hostedGamesRes.error) {
    if (noticeEl) {
      noticeEl.className = 'form-alert is-error';
      noticeEl.textContent = formatSupabaseError(resultsRes.error || hostedGamesRes.error, 'Could not load dashboard activity.');
    }
    renderRows([], [], []);
    return;
  }

  const hostedRaw = hostedGamesRes.data || [];
  const finishedRaw = recentFinishedRes.error ? [] : recentFinishedRes.data || [];
  const uniqueGameIds = Array.from(new Set([...hostedRaw.map((g) => g.id), ...finishedRaw.map((g) => g.id)]));
  const playersByGame = await fetchPlayersByGameIds(client, uniqueGameIds);

  const mapGameRow = (g) => {
    const players = playersByGame.get(g.id) || [];
    const winner = players[0] || null;
    return {
      id: g.id,
      pin: g.pin,
      quizTitle: g.quizzes?.title || 'Live Quiz',
      winnerName: winner?.nickname || '',
      winnerScore: winner ? Number(winner.score || 0) : 0,
      winnerAvatar: winner?.avatar_url || '',
      players: players.length,
      status: g.status,
      date: String(g.created_at || '').slice(0, 10),
    };
  };

  const mappedResults = (resultsRes.data || []).map((r) => ({
    quizTitle: r.quizzes?.title || 'Quiz',
    mode: r.mode === 'live' ? 'Live Game' : 'Self Play',
    score: r.total_score,
    accuracy: `${Math.round(Number(r.accuracy_pct || 0))}%`,
    date: String(r.completed_at || '').slice(0, 10),
  }));

  const mappedGames = hostedRaw.map(mapGameRow);
  const mappedWinners = finishedRaw.map(mapGameRow).filter((g) => g.winnerName);

  const avgAccuracy =
    mappedResults.length > 0
      ? Math.round(
          (resultsRes.data || []).reduce((sum, item) => sum + Number(item.accuracy_pct || 0), 0) / mappedResults.length,
        )
      : 0;
  const bestScore = mappedResults.reduce((max, item) => Math.max(max, Number(item.score || 0)), 0);

  if (kpiValues.length >= 4) {
    kpiValues[0].textContent = String(quizCountRes.count ?? 0);
    kpiValues[1].textContent = String(mappedGames.length);
    kpiValues[2].textContent = `${avgAccuracy}%`;
    kpiValues[3].textContent = bestScore.toLocaleString();
  }

  renderRows(mappedResults, mappedGames, mappedWinners);
}

initDashboard();

