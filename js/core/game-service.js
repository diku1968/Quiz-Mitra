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

async function invokeGameFn(name, body, extraHeaders = {}) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const {data, error} = await client.functions.invoke(name, {
    body,
    headers: extraHeaders,
  });

  if (error) {
    let serverMsg = '';
    try {
      if (error.context && typeof error.context.json === 'function') {
        const errJson = await error.context.json();
        serverMsg = errJson?.error || '';
      }
    } catch {
      // Fallback.
    }
    return {data: null, error: serverMsg || formatSupabaseError(error, `Game action ${name} failed.`)};
  }
  if (data?.error) return {data: null, error: String(data.error)};
  return {data, error: null};
}

export const createLiveGame = (quizId) => invokeGameFn('create-game', {quizId});

export const joinLiveGame = ({pin, nickname = '', reconnectToken = '', avatarUrl = ''}) =>
  invokeGameFn('join-game', {pin, nickname, reconnectToken, avatarUrl});

export const startLiveGame = (gameId) => invokeGameFn('start-game', {gameId});

export const submitLiveAnswer = ({gameId, playerId, questionIndex, selectedOptionId, reconnectToken}) =>
  invokeGameFn(
    'submit-answer',
    {gameId, playerId, questionIndex, selectedOptionId},
    {'x-player-token': reconnectToken},
  );

export const revealLiveAnswer = (gameId) => invokeGameFn('reveal-answer', {gameId});

export const nextLiveQuestion = (gameId, {skip = false} = {}) =>
  invokeGameFn('next-question', {gameId, skip});

export const pauseLiveGame = (gameId) => invokeGameFn('pause-game', {gameId});

export const resumeLiveGame = (gameId) => invokeGameFn('resume-game', {gameId});

export const endLiveGame = (gameId, {finalize = false} = {}) =>
  invokeGameFn('end-game', {gameId, finalize});

export const fetchLiveGameSummary = (gameId) =>
  invokeGameFn('calculate-results', {mode: 'live', gameId});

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
