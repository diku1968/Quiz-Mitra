import {CONFIG} from './config.js';
import {incrementQuizParticipantCount, incrementQuizPlayCount} from './social-service.js';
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
  const serialized = JSON.stringify(session);
  try {
    sessionStorage.setItem(PLAYER_SESSION_KEY, serialized);
  } catch {
    // Ignore restricted sessionStorage errors.
  }
  try {
    localStorage.setItem(PLAYER_SESSION_KEY, serialized);
  } catch {
    // Ignore restricted localStorage errors.
  }
}

export function loadPlayerSession() {
  for (const store of [
    () => (typeof sessionStorage !== 'undefined' ? sessionStorage : null),
    () => (typeof localStorage !== 'undefined' ? localStorage : null),
  ]) {
    try {
      const storage = store();
      const raw = storage?.getItem(PLAYER_SESSION_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // Ignore storage access errors.
    }
  }
  return null;
}

export function clearPlayerSession() {
  try {
    sessionStorage.removeItem(PLAYER_SESSION_KEY);
  } catch {
    // Ignore.
  }
  try {
    localStorage.removeItem(PLAYER_SESSION_KEY);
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

function generateReconnectToken() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().replace(/-/g, '');
    }
  } catch {
    // Fallback below.
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.slice(0, 32);
}

async function sha256Hex(value) {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
      const data = new TextEncoder().encode(String(value));
      const digest = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fallback for non-secure contexts where SubtleCrypto is unavailable.
  }
  return String(value);
}

function isMissingColumnError(error, columnName) {
  const msg = String(error?.message || '').toLowerCase();
  const code = String(error?.code || '');
  return (
    msg.includes(columnName.toLowerCase()) &&
    (code === '42703' || code === 'PGRST204' || msg.includes('column') || msg.includes('schema cache'))
  );
}

function isMissingTableError(error, tableName) {
  const msg = String(error?.message || '').toLowerCase();
  const code = String(error?.code || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes(`could not find the table 'public.${tableName.toLowerCase()}'`) ||
    msg.includes(`relation "public.${tableName.toLowerCase()}" does not exist`)
  );
}

function formatLiveDbError(error, fallback) {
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

  // Increment quiz plays counter (non-blocking)
  incrementQuizPlayCount(quizId).catch(() => {});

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
 * Joins or reconnects a player to an active live room using direct Supabase table queries (zero RPC/Edge Functions).
 */
export async function joinLiveGame({pin, nickname = '', reconnectToken = '', avatarUrl = '', playerId = ''}) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const cleanPin = String(pin || '').replace(/\D/g, '').trim();
  const cleanNick = String(nickname || '').trim();
  const cleanAvatar = String(avatarUrl || '').trim();

  if (!/^\d{6}$/.test(cleanPin)) {
    return {data: null, error: 'Enter a valid 6-digit game PIN.'};
  }

  // 1. Query the active live game directly from public.live_games
  const {data: game, error: gameErr} = await client
    .from('live_games')
    .select('*')
    .eq('pin', cleanPin)
    .not('status', 'in', '("FINAL_RESULTS","ENDED","CANCELLED","ended","cancelled")')
    .order('created_at', {ascending: false})
    .limit(1)
    .maybeSingle();

  if (gameErr || !game) {
    return {data: null, error: 'Invalid PIN or game session not found.'};
  }

  const safeSelectWithAvatar =
    'id, game_id, nickname, avatar_url, score, correct_count, streak, is_connected, joined_at';
  const safeSelectNoAvatar = 'id, game_id, nickname, score, correct_count, streak, is_connected, joined_at';

  let player = null;
  let activeToken = String(reconnectToken || '').trim();

  // 2. Reconnect lookup by existing playerId / participantId when refreshing game-screen.html
  if (playerId) {
    let lookup = await client
      .from('game_players')
      .select(safeSelectWithAvatar)
      .eq('id', playerId)
      .eq('game_id', game.id)
      .maybeSingle();

    if (lookup.error && isMissingColumnError(lookup.error, 'avatar_url')) {
      lookup = await client
        .from('game_players')
        .select(safeSelectNoAvatar)
        .eq('id', playerId)
        .eq('game_id', game.id)
        .maybeSingle();
    } else if (lookup.error && isMissingTableError(lookup.error, 'game_players')) {
      lookup = await client
        .from('live_game_participants')
        .select('*')
        .eq('id', playerId)
        .eq('game_id', game.id)
        .maybeSingle();
    }

    if (!lookup.error && lookup.data) {
      player = lookup.data;
    }
  }

  // 3. New player join via direct table insert
  if (!player) {
    if (cleanNick.length < 2 || cleanNick.length > 24) {
      return {data: null, error: 'Nickname must be between 2 and 24 characters.'};
    }

    const nicknameNormalized = cleanNick.toLowerCase().replace(/\s+/g, ' ');
    if (!activeToken) {
      activeToken = generateReconnectToken();
    }
    const tokenHash = await sha256Hex(activeToken);

    let currentUserId = null;
    try {
      const {data: authData} = await client.auth.getUser();
      currentUserId = authData?.user?.id || null;
    } catch {
      currentUserId = null;
    }

    let insertRes = await client
      .from('game_players')
      .insert({
        game_id: game.id,
        user_id: currentUserId,
        nickname: cleanNick,
        nickname_normalized: nicknameNormalized,
        reconnect_token_hash: tokenHash,
        avatar_url: cleanAvatar || '',
        is_connected: true,
      })
      .select(safeSelectWithAvatar)
      .single();

    if (insertRes.error && isMissingColumnError(insertRes.error, 'avatar_url')) {
      insertRes = await client
        .from('game_players')
        .insert({
          game_id: game.id,
          user_id: currentUserId,
          nickname: cleanNick,
          nickname_normalized: nicknameNormalized,
          reconnect_token_hash: tokenHash,
          is_connected: true,
        })
        .select(safeSelectNoAvatar)
        .single();
    } else if (
      insertRes.error &&
      String(insertRes.error.code || '') === '23503' &&
      currentUserId
    ) {
      insertRes = await client
        .from('game_players')
        .insert({
          game_id: game.id,
          user_id: null,
          nickname: cleanNick,
          nickname_normalized: nicknameNormalized,
          reconnect_token_hash: tokenHash,
          avatar_url: cleanAvatar || '',
          is_connected: true,
        })
        .select(safeSelectWithAvatar)
        .single();
    } else if (insertRes.error && isMissingTableError(insertRes.error, 'game_players')) {
      insertRes = await client
        .from('live_game_participants')
        .insert({
          game_id: game.id,
          nickname: cleanNick,
          avatar_url: cleanAvatar || null,
        })
        .select()
        .single();
    }

    if (insertRes.error || !insertRes.data) {
      if (String(insertRes.error?.code || '') === '23505') {
        return {
          data: null,
          error: 'That nickname is already taken in this room. Please pick another nickname.',
        };
      }
      const detail = insertRes.error?.message || 'Could not add player to lobby.';
      return {data: null, error: `Failed to join lobby: ${detail}`};
    }

    player = insertRes.data;
    // Increment quiz participants counter when a new player joins the lobby (non-blocking)
    if (game.quiz_id) {
      incrementQuizParticipantCount(game.quiz_id).catch(() => {});
    }
  }

  // 4. Hydrate current question (if game already started) & live lobby roster
  let currentQuestion = null;
  if (game.status !== CONFIG.GAME_STATES.WAITING) {
    currentQuestion = await fetchQuestionPublicByPosition(game.quiz_id, Number(game.current_question_index || 0));
  }
  const {players} = await fetchLivePlayers(game.id);

  return {
    data: {
      game: {
        id: game.id,
        pin: game.pin,
        quiz_id: game.quiz_id,
        status: game.status,
        currentQuestionIndex: Number(game.current_question_index || 0),
        answerDeadlineAt: game.answer_deadline_at || null,
        revealedCorrectOptionId:
          game.status === CONFIG.GAME_STATES.ANSWER_REVEAL ? game.revealed_correct_option_id || null : null,
        revealedExplanation:
          game.status === CONFIG.GAME_STATES.ANSWER_REVEAL ? game.revealed_explanation || '' : '',
      },
      player: {
        id: player.id,
        nickname: player.nickname,
        avatar_url: player.avatar_url || cleanAvatar || '',
        score: Number(player.score || 0),
        correct_count: Number(player.correct_count || 0),
        streak: Number(player.streak || 0),
      },
      reconnectToken: activeToken,
      currentQuestion,
      leaderboard: players,
    },
    error: null,
  };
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
 * Submits a player's answer (uses server-side scoring RPC when installed, or falls back to direct game_answers insert).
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

  if (!error) {
    return {data: data || {accepted: true}, error: null};
  }

  const errMsg = String(error?.message || '').toLowerCase();
  const rpcMissing =
    errMsg.includes('could not find the function') ||
    String(error?.code || '') === '42883' ||
    String(error?.code || '') === 'PGRST202';

  if (!rpcMissing) {
    return {data: null, error: formatLiveDbError(error, 'Could not submit answer.')};
  }

  // Direct table fallback when live_submit_answer_rpc is not installed
  const {data: game} = await client
    .from('live_games')
    .select('id, quiz_id, status, question_started_at')
    .eq('id', gameId)
    .maybeSingle();
  if (!game || game.status !== CONFIG.GAME_STATES.ANSWER_SUBMISSION) {
    return {data: null, error: 'Answers are currently locked for this round.'};
  }
  const question = await fetchQuestionPublicByPosition(game.quiz_id, Number(questionIndex));
  if (!question?.id) {
    return {data: null, error: 'Question not found for this round.'};
  }

  const totalMs = Math.max(1000, Number(question.timer_seconds || 20) * 1000);
  const elapsedMs = game.question_started_at
    ? Math.max(0, Math.min(totalMs, Math.round(Date.now() - new Date(game.question_started_at).getTime())))
    : 0;

  const {error: ansErr} = await client.from('game_answers').insert({
    game_id: gameId,
    player_id: playerId,
    question_id: question.id,
    question_index: Number(questionIndex),
    selected_option_id: String(selectedOptionId || '').trim(),
    response_time_ms: elapsedMs,
  });

  if (ansErr) {
    if (String(ansErr.code || '') === '23505') {
      return {data: null, error: 'You have already submitted an answer for this question.'};
    }
    return {data: null, error: formatSupabaseError(ansErr, 'Could not submit answer.')};
  }
  return {data: {accepted: true, questionIndex: Number(questionIndex)}, error: null};
}

function calculateRoundPoints({points = 1000, timerSeconds = 20, responseTimeMs = 0}) {
  const totalMs = Math.max(1000, Number(timerSeconds || 20) * 1000);
  const clampedMs = Math.max(0, Math.min(totalMs, Number(responseTimeMs || 0)));
  const remainingRatio = Math.max(0, Math.min(1, (totalMs - clampedMs) / totalMs));
  return Math.round(Number(points || 1000) * (0.5 + 0.5 * remainingRatio));
}

/**
 * Host-side scoring reconciler: computes real cumulative scores from public.game_answers + quiz_answer_keys
 * and persists updates to public.game_players (works both with and without server RPCs).
 */
async function syncHostScoresAndLeaderboard(client, gameId, quizId) {
  const {players} = await fetchLivePlayers(gameId);
  if (!players.length) return [];

  const [answersRes, questionsRes, keysRes] = await Promise.all([
    client
      .from('game_answers')
      .select('id, player_id, question_id, question_index, selected_option_id, response_time_ms, is_correct, points_awarded')
      .eq('game_id', gameId)
      .order('question_index', {ascending: true}),
    client.from('questions').select('id, position, points, timer_seconds').eq('quiz_id', quizId),
    client.from('quiz_answer_keys').select('question_id, correct_option_id').eq('quiz_id', quizId),
  ]);

  const allAnswers = answersRes.data || [];
  if (!allAnswers.length) {
    return sortLeaderboard(players);
  }

  const questionById = new Map((questionsRes.data || []).map((q) => [q.id, q]));
  const questionByPos = new Map((questionsRes.data || []).map((q) => [Number(q.position), q]));
  const keyByQuestionId = new Map(
    (keysRes.data || []).map((k) => [k.question_id, String(k.correct_option_id || '').trim().toLowerCase()]),
  );

  const statsByPlayer = new Map();
  const answersToUpdate = [];

  for (const ans of allAnswers) {
    const q = questionById.get(ans.question_id) || questionByPos.get(Number(ans.question_index));
    const expectedId = q ? keyByQuestionId.get(q.id) || '' : '';
    const selectedId = String(ans.selected_option_id || '').trim().toLowerCase();

    let isCorrect = Boolean(ans.is_correct);
    let pointsAwarded = Number(ans.points_awarded || 0);

    if (expectedId && !isCorrect && pointsAwarded === 0) {
      isCorrect = selectedId !== '' && selectedId === expectedId;
      pointsAwarded = isCorrect
        ? calculateRoundPoints({
            points: q?.points || 1000,
            timerSeconds: q?.timer_seconds || 20,
            responseTimeMs: ans.response_time_ms || 0,
          })
        : 0;
      if (isCorrect && pointsAwarded > 0) {
        answersToUpdate.push({id: ans.id, is_correct: true, points_awarded: pointsAwarded});
      }
    }

    const prev = statsByPlayer.get(ans.player_id) || {score: 0, correct_count: 0, streak: 0};
    prev.score += pointsAwarded;
    if (isCorrect) {
      prev.correct_count += 1;
      prev.streak += 1;
    } else {
      prev.streak = 0;
    }
    statsByPlayer.set(ans.player_id, prev);
  }

  // Best-effort persist scored answers and player totals (works whenever host UPDATE RLS is enabled)
  if (answersToUpdate.length) {
    await Promise.all(
      answersToUpdate.map((u) =>
        client
          .from('game_answers')
          .update({is_correct: u.is_correct, points_awarded: u.points_awarded})
          .eq('id', u.id),
      ),
    ).catch(() => {});
  }

  const enrichedPlayers = [];
  const playerUpdatePromises = [];

  for (const player of players) {
    const computed = statsByPlayer.get(player.id);
    const storedScore = Number(player.score || 0);
    const finalScore = Math.max(storedScore, computed?.score || 0);
    const finalCorrect = Math.max(Number(player.correct_count || 0), computed?.correct_count || 0);
    const finalStreak = computed ? computed.streak : Number(player.streak || 0);

    if (computed && (finalScore > storedScore || finalCorrect > Number(player.correct_count || 0))) {
      playerUpdatePromises.push(
        client
          .from('game_players')
          .update({
            score: finalScore,
            correct_count: finalCorrect,
            streak: finalStreak,
          })
          .eq('id', player.id),
      );
    }

    enrichedPlayers.push({
      ...player,
      score: finalScore,
      correct_count: finalCorrect,
      streak: finalStreak,
    });
  }

  if (playerUpdatePromises.length) {
    await Promise.all(playerUpdatePromises).catch(() => {});
  }

  return sortLeaderboard(enrichedPlayers);
}

/**
 * Reveals the current question's correct answer, explanation, and vote distribution via PostgreSQL RPC
 * (with direct owner/admin table fallback that computes real votes & scores if RPC is not installed yet).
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

  // Build real vote distribution for this question from public.game_answers
  const {data: roundAnswers} = await client
    .from('game_answers')
    .select('selected_option_id')
    .eq('game_id', gameId)
    .eq('question_index', Number(game.current_question_index || 0));

  const distribution = {};
  for (const row of roundAnswers || []) {
    const optId = String(row.selected_option_id || '').trim();
    if (!optId) continue;
    distribution[optId] = (distribution[optId] || 0) + 1;
  }

  // Reconcile & persist player scores before broadcasting ANSWER_REVEAL so players immediately receive updated scores
  const scoredLeaderboard = await syncHostScoresAndLeaderboard(client, gameId, game.quiz_id);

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

  return {data: {game: updated, distribution, leaderboard: scoredLeaderboard}, error: null};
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
    const leaderboard = await syncHostScoresAndLeaderboard(client, gameId, game.quiz_id);
    return {data: {game: lbGame, leaderboard}, error: null};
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

  const leaderboard = await syncHostScoresAndLeaderboard(client, gameId, game.quiz_id);
  return {data: {game: updated, question: nextQuestion, leaderboard}, error: null};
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

  const leaderboard = await syncHostScoresAndLeaderboard(client, gameId, updated.quiz_id);
  return {data: {game: updated, leaderboard}, error: null};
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
  if (error && isMissingColumnError(error, 'avatar_url')) {
    const fallback = await client
      .from('game_players')
      .select('id, nickname, score, correct_count, streak, is_connected, joined_at')
      .eq('game_id', gameId)
      .order('score', {ascending: false})
      .order('joined_at', {ascending: true})
      .limit(50);
    data = fallback.data;
    error = fallback.error;
  } else if (error && isMissingTableError(error, 'game_players')) {
    const fallback = await client
      .from('live_game_participants')
      .select('id, nickname, avatar_url, score')
      .eq('game_id', gameId)
      .order('score', {ascending: false})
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

  async function notifyPlayersUpdated() {
    if (closed) return;
    const {players} = await fetchLivePlayers(gameId);
    if (!closed && typeof onPlayersChange === 'function') {
      onPlayersChange(players);
    }
  }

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
      {event: 'INSERT', schema: 'public', table: 'game_players', filter: `game_id=eq.${gameId}`},
      notifyPlayersUpdated,
    )
    .on(
      'postgres_changes',
      {event: 'UPDATE', schema: 'public', table: 'game_players', filter: `game_id=eq.${gameId}`},
      notifyPlayersUpdated,
    )
    .on(
      'postgres_changes',
      {event: 'INSERT', schema: 'public', table: 'live_game_participants', filter: `game_id=eq.${gameId}`},
      notifyPlayersUpdated,
    )
    .on(
      'postgres_changes',
      {event: 'UPDATE', schema: 'public', table: 'live_game_participants', filter: `game_id=eq.${gameId}`},
      notifyPlayersUpdated,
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
