import {CONFIG} from './config.js';
import {formatSupabaseError, getSupabaseClient, isSupabaseConfigured} from './supabase-client.js';

const PLAYER_SESSION_KEY = 'quizmitra_live_player_session';
const TERMINAL_STATES = new Set([CONFIG.GAME_STATES.FINAL_RESULTS, CONFIG.GAME_STATES.CANCELLED]);

export function isTerminalGameState(status) {
  return TERMINAL_STATES.has(status);
}

export function computeRemainingSeconds(deadlineIso) {
  if (!deadlineIso) return 0;
  const diffMs = new Date(deadlineIso).getTime() - Date.now();
  return Math.max(0, Math.ceil(diffMs / 1000));
}

export function sortLeaderboard(players) {
  return [...(players || [])].sort((a, b) => {
    if ((b.score || 0) !== (a.score || 0)) return (b.score || 0) - (a.score || 0);
    return String(a.joined_at || '').localeCompare(String(b.joined_at || ''));
  });
}

export function savePlayerSession(session) {
  try {
    sessionStorage.setItem(PLAYER_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Ignore restricted sessionStorage errors.
  }
}

export function loadPlayerSession() {
  try {
    const raw = sessionStorage.getItem(PLAYER_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearPlayerSession() {
  try {
    sessionStorage.removeItem(PLAYER_SESSION_KEY);
  } catch {
    // Ignore.
  }
}

function generateSixDigitPin() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return String(100000 + (buf[0] % 900000));
    }
  } catch {
    // Fallback below.
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}

function formatLiveDbError(error, fallback) {
  const msg = String(error?.message || '').toLowerCase();
  const code = String(error?.code || '');
  if (
    code === '42501' ||
    msg.includes('row-level security') ||
    msg.includes('could not find the function') ||
    code === '42883' ||
    code === 'PGRST202'
  ) {
    return `${formatSupabaseError(error, fallback)} Run supabase/migrations/202611300005_direct_live_games_rls_and_rpcs.sql in your Supabase SQL Editor to enable direct live multiplayer.`;
  }
  return formatSupabaseError(error, fallback);
}

/**
 * Directly creates a live game room in public.live_games (zero Edge Functions).
 */
export async function createLiveGame(quizId) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};
  if (!quizId) return {data: null, error: 'Please select a quiz to host.'};

  const {
    data: {user},
    error: authErr,
  } = await client.auth.getUser();
  if (authErr || !user) {
    return {data: null, error: 'Please sign in before hosting a live game.'};
  }

  const {data: quiz, error: quizErr} = await client
    .from('quizzes')
    .select('id, title, status, visibility, owner_id, question_count')
    .eq('id', quizId)
    .maybeSingle();

  if (quizErr || !quiz) {
    return {data: null, error: formatSupabaseError(quizErr, 'Selected quiz was not found.')};
  }

  const {count: questionCount, error: countErr} = await client
    .from('questions')
    .select('id', {count: 'exact', head: true})
    .eq('quiz_id', quizId);

  if (countErr) {
    return {data: null, error: formatSupabaseError(countErr, 'Could not verify quiz questions.')};
  }
  const totalQs = Number(questionCount ?? quiz.question_count ?? 0);
  if (totalQs < 1) {
    return {data: null, error: 'Add at least 1 question to this quiz before hosting a live game.'};
  }

  let createdGame = null;
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const pin = generateSixDigitPin();
    const {data: inserted, error: insErr} = await client
      .from('live_games')
      .insert({
        quiz_id: quizId,
        host_id: user.id,
        pin,
        status: CONFIG.GAME_STATES.WAITING,
      })
      .select()
      .single();

    if (!insErr && inserted) {
      createdGame = inserted;
      break;
    }
    lastErr = insErr;
    if (String(insErr?.code || '') !== '23505') {
      break;
    }
  }

  if (!createdGame) {
    return {
      data: null,
      error: formatLiveDbError(lastErr, 'Could not create live game session.'),
    };
  }

  return {
    data: {
      game: {
        ...createdGame,
        quizTitle: quiz.title,
        questionCount: totalQs,
      },
    },
    error: null,
  };
}

/**
 * Joins or reconnects a player to an active live room via direct PostgreSQL RPC (zero Edge Functions).
 */
export async function joinLiveGame({pin, nickname = '', reconnectToken = '', avatarUrl = ''}) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const {data, error} = await client.rpc('live_join_game_rpc', {
    p_pin: String(pin || '').trim(),
    p_nickname: String(nickname || '').trim(),
    p_reconnect_token: String(reconnectToken || '').trim(),
    p_avatar_url: String(avatarUrl || '').trim(),
  });

  if (error || !data) {
    return {data: null, error: formatLiveDbError(error, 'Could not join live game.')};
  }
  return {data, error: null};
}

/**
 * Directly starts question 0 in public.live_games and broadcasts via Supabase Realtime.
 */
export async function startLiveGame(gameId) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const {data: game, error: gameErr} = await client
    .from('live_games')
    .select('*')
    .eq('id', gameId)
    .single();
  if (gameErr || !game) {
    return {data: null, error: formatSupabaseError(gameErr, 'Live game not found.')};
  }

  const question = await fetchQuestionPublicByPosition(game.quiz_id, 0);
  if (!question) {
    return {data: null, error: 'This quiz has no questions to start.'};
  }

  const now = new Date();
  const deadline = new Date(now.getTime() + Number(question.timer_seconds || 20) * 1000);

  const {data: updated, error: updErr} = await client
    .from('live_games')
    .update({
      status: CONFIG.GAME_STATES.ANSWER_SUBMISSION,
      current_question_index: 0,
      question_started_at: now.toISOString(),
      answer_deadline_at: deadline.toISOString(),
      paused_remaining_ms: null,
      revealed_correct_option_id: null,
      revealed_explanation: null,
    })
    .eq('id', gameId)
    .select()
    .single();

  if (updErr || !updated) {
    return {data: null, error: formatLiveDbError(updErr, 'Could not start live game.')};
  }

  const {players} = await fetchLivePlayers(gameId);
  return {data: {game: updated, question, leaderboard: players}, error: null};
}

/**
 * Submits a player's answer directly via PostgreSQL RPC with server-side deadline & scoring.
 */
export async function submitLiveAnswer({gameId, playerId, questionIndex, selectedOptionId, reconnectToken}) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const {data, error} = await client.rpc('live_submit_answer_rpc', {
    p_game_id: gameId,
    p_player_id: playerId,
    p_question_index: Number(questionIndex),
    p_selected_option_id: String(selectedOptionId || ''),
    p_reconnect_token: String(reconnectToken || ''),
  });

  if (error) {
    return {data: null, error: formatLiveDbError(error, 'Could not submit answer.')};
  }
  return {data: data || {accepted: true}, error: null};
}

/**
 * Reveals the current question's correct answer, explanation, and vote distribution via PostgreSQL RPC
 * (with direct owner/admin table fallback if RPC is not installed yet).
 */
export async function revealLiveAnswer(gameId) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const {data: rpcData, error: rpcErr} = await client.rpc('live_reveal_answer_rpc', {
    p_game_id: gameId,
  });

  if (!rpcErr && rpcData) {
    return {data: rpcData, error: null};
  }

  const rpcMsg = String(rpcErr?.message || '').toLowerCase();
  const rpcMissing =
    rpcMsg.includes('could not find the function') ||
    String(rpcErr?.code || '') === '42883' ||
    String(rpcErr?.code || '') === 'PGRST202';

  if (!rpcMissing) {
    return {data: null, error: formatLiveDbError(rpcErr, 'Could not reveal answer.')};
  }

  // Fallback for quiz owner/admin when direct live_games update policy exists
  const {data: game, error: gameErr} = await client.from('live_games').select('*').eq('id', gameId).single();
  if (gameErr || !game) return {data: null, error: formatSupabaseError(gameErr, 'Live game not found.')};

  const question = await fetchQuestionPublicByPosition(game.quiz_id, game.current_question_index);
  let correctId = '';
  let explanation = '';
  if (question?.id) {
    const {data: keyRow} = await client
      .from('quiz_answer_keys')
      .select('correct_option_id, explanation')
      .eq('question_id', question.id)
      .maybeSingle();
    correctId = keyRow?.correct_option_id || '';
    explanation = keyRow?.explanation || '';
  }

  const {data: updated, error: updErr} = await client
    .from('live_games')
    .update({
      status: CONFIG.GAME_STATES.ANSWER_REVEAL,
      paused_remaining_ms: null,
      revealed_correct_option_id: correctId,
      revealed_explanation: explanation,
    })
    .eq('id', gameId)
    .select()
    .single();

  if (updErr || !updated) {
    return {data: null, error: formatLiveDbError(updErr, 'Could not reveal answer.')};
  }

  const {players} = await fetchLivePlayers(gameId);
  return {data: {game: updated, distribution: {}, leaderboard: players}, error: null};
}

/**
 * Advances live game from ANSWER_REVEAL -> LEADERBOARD -> next question (or FINAL_RESULTS).
 */
export async function nextLiveQuestion(gameId, {skip = false} = {}) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const {data: game, error: gameErr} = await client.from('live_games').select('*').eq('id', gameId).single();
  if (gameErr || !game) {
    return {data: null, error: formatSupabaseError(gameErr, 'Live game not found.')};
  }

  // Show Leaderboard after Reveal before advancing to next question
  if (!skip && game.status === CONFIG.GAME_STATES.ANSWER_REVEAL) {
    const {data: lbGame, error: lbErr} = await client
      .from('live_games')
      .update({status: CONFIG.GAME_STATES.LEADERBOARD})
      .eq('id', gameId)
      .select()
      .single();
    if (lbErr || !lbGame) {
      return {data: null, error: formatLiveDbError(lbErr, 'Could not switch to leaderboard.')};
    }
    const {players} = await fetchLivePlayers(gameId);
    return {data: {game: lbGame, leaderboard: players}, error: null};
  }

  const nextIdx = Number(game.current_question_index || 0) + 1;
  const nextQuestion = await fetchQuestionPublicByPosition(game.quiz_id, nextIdx);

  if (!nextQuestion) {
    return endLiveGame(gameId, {finalize: true});
  }

  const now = new Date();
  const deadline = new Date(now.getTime() + Number(nextQuestion.timer_seconds || 20) * 1000);

  const {data: updated, error: updErr} = await client
    .from('live_games')
    .update({
      status: CONFIG.GAME_STATES.ANSWER_SUBMISSION,
      current_question_index: nextIdx,
      question_started_at: now.toISOString(),
      answer_deadline_at: deadline.toISOString(),
      paused_remaining_ms: null,
      revealed_correct_option_id: null,
      revealed_explanation: null,
    })
    .eq('id', gameId)
    .select()
    .single();

  if (updErr || !updated) {
    return {data: null, error: formatLiveDbError(updErr, 'Could not advance to next question.')};
  }

  const {players} = await fetchLivePlayers(gameId);
  return {data: {game: updated, question: nextQuestion, leaderboard: players}, error: null};
}

/**
 * Directly pauses an active live game question timer.
 */
export async function pauseLiveGame(gameId) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const {data: game, error: gameErr} = await client.from('live_games').select('*').eq('id', gameId).single();
  if (gameErr || !game) {
    return {data: null, error: formatSupabaseError(gameErr, 'Live game not found.')};
  }

  const remainingMs = game.answer_deadline_at
    ? Math.max(0, new Date(game.answer_deadline_at).getTime() - Date.now())
    : 0;

  const {data: updated, error: updErr} = await client
    .from('live_games')
    .update({
      status: CONFIG.GAME_STATES.PAUSED,
      paused_remaining_ms: remainingMs,
    })
    .eq('id', gameId)
    .select()
    .single();

  if (updErr || !updated) {
    return {data: null, error: formatLiveDbError(updErr, 'Could not pause live game.')};
  }
  return {data: {game: updated}, error: null};
}

/**
 * Directly resumes a paused live game with its remaining milliseconds restored.
 */
export async function resumeLiveGame(gameId) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const {data: game, error: gameErr} = await client.from('live_games').select('*').eq('id', gameId).single();
  if (gameErr || !game) {
    return {data: null, error: formatSupabaseError(gameErr, 'Live game not found.')};
  }

  const remainingMs = Math.max(1000, Number(game.paused_remaining_ms || 10000));
  const nextDeadline = new Date(Date.now() + remainingMs);

  const {data: updated, error: updErr} = await client
    .from('live_games')
    .update({
      status: CONFIG.GAME_STATES.ANSWER_SUBMISSION,
      answer_deadline_at: nextDeadline.toISOString(),
      paused_remaining_ms: null,
    })
    .eq('id', gameId)
    .select()
    .single();

  if (updErr || !updated) {
    return {data: null, error: formatLiveDbError(updErr, 'Could not resume live game.')};
  }
  return {data: {game: updated}, error: null};
}

/**
 * Directly ends a live game as FINAL_RESULTS or CANCELLED.
 */
export async function endLiveGame(gameId, {finalize = false} = {}) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const targetStatus = finalize ? CONFIG.GAME_STATES.FINAL_RESULTS : CONFIG.GAME_STATES.CANCELLED;
  const {data: updated, error: updErr} = await client
    .from('live_games')
    .update({
      status: targetStatus,
      paused_remaining_ms: null,
      ended_at: new Date().toISOString(),
    })
    .eq('id', gameId)
    .select()
    .single();

  if (updErr || !updated) {
    return {data: null, error: formatLiveDbError(updErr, 'Could not end live game.')};
  }

  const {players} = await fetchLivePlayers(gameId);
  return {data: {game: updated, leaderboard: players}, error: null};
}

/**
 * Directly loads final podium standings from public.live_games + public.game_players (zero Edge Functions).
 */
export async function fetchLiveGameSummary(gameId) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const {data: game, error: gameErr} = await client
    .from('live_games')
    .select('id, pin, status, quiz_id, quizzes(title)')
    .eq('id', gameId)
    .maybeSingle();

  if (gameErr || !game) {
    return {data: null, error: formatSupabaseError(gameErr, 'Live match summary not found.')};
  }

  const {players, error: playersErr} = await fetchLivePlayers(gameId);
  if (playersErr) {
    return {data: null, error: playersErr};
  }

  return {
    data: {
      gameId: game.id,
      pin: game.pin,
      status: game.status,
      quizTitle: game.quizzes?.title || 'Live Quiz',
      leaderboard: sortLeaderboard(players),
    },
    error: null,
  };
}

export async function fetchLivePlayers(gameId) {
  const client = getSupabaseClient();
  if (!client) return {players: [], error: null};
  let {data, error} = await client
    .from('game_players')
    .select('id, nickname, avatar_url, score, correct_count, streak, is_connected, joined_at')
    .eq('game_id', gameId)
    .order('score', {ascending: false})
    .order('joined_at', {ascending: true})
    .limit(50);

  // Graceful fallback if avatar_url migration has not been applied yet
  if (error && String(error.message || '').toLowerCase().includes('avatar_url')) {
    const fallback = await client
      .from('game_players')
      .select('id, nickname, score, correct_count, streak, is_connected, joined_at')
      .eq('game_id', gameId)
      .order('score', {ascending: false})
      .order('joined_at', {ascending: true})
      .limit(50);
    data = fallback.data;
    error = fallback.error;
  }

  if (error) return {players: [], error: formatSupabaseError(error)};
  return {players: data || [], error: null};
}

export async function fetchQuestionPublicByPosition(quizId, position) {
  const client = getSupabaseClient();
  if (!client) return null;
  const {data} = await client
    .from('questions')
    .select('id, position, question_text, image_url, options, timer_seconds, points')
    .eq('quiz_id', quizId)
    .eq('position', position)
    .maybeSingle();
  return data || null;
}

/**
 * Opens ONE usage-conscious Supabase Realtime channel per live game
 * and guarantees cleanup on pagehide, beforeunload, and terminal game states.
 */
export function subscribeToLiveGame({gameId, onGameChange, onPlayersChange, onConnectionChange}) {
  if (!isSupabaseConfigured()) {
    return () => {};
  }
  const client = getSupabaseClient();
  if (!client || !gameId) {
    return () => {};
  }

  let closed = false;
  const channel = client
    .channel(`game:${gameId}`)
    .on(
      'postgres_changes',
      {event: 'UPDATE', schema: 'public', table: 'live_games', filter: `id=eq.${gameId}`},
      (payload) => {
        if (closed) return;
        const row = payload.new;
        if (typeof onGameChange === 'function' && row) {
          onGameChange(row);
        }
        if (row && isTerminalGameState(row.status)) {
          cleanup();
        }
      },
    )
    .on(
      'postgres_changes',
      {event: '*', schema: 'public', table: 'game_players', filter: `game_id=eq.${gameId}`},
      async () => {
        if (closed) return;
        const {players} = await fetchLivePlayers(gameId);
        if (!closed && typeof onPlayersChange === 'function') {
          onPlayersChange(players);
        }
      },
    )
    .subscribe((status) => {
      if (!closed && typeof onConnectionChange === 'function') {
        onConnectionChange(status);
      }
    });

  function cleanup() {
    if (closed) return;
    closed = true;
    window.removeEventListener('pagehide', cleanup);
    window.removeEventListener('beforeunload', cleanup);
    client.removeChannel(channel);
  }

  window.addEventListener('pagehide', cleanup, {once: true});
  window.addEventListener('beforeunload', cleanup, {once: true});
  return cleanup;
}
