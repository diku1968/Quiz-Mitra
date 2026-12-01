import type {SupabaseClient} from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export const GAME_STATES = {
  WAITING: 'WAITING',
  QUESTION_START: 'QUESTION_START',
  ANSWER_SUBMISSION: 'ANSWER_SUBMISSION',
  ANSWER_LOCKED: 'ANSWER_LOCKED',
  ANSWER_REVEAL: 'ANSWER_REVEAL',
  LEADERBOARD: 'LEADERBOARD',
  NEXT_QUESTION: 'NEXT_QUESTION',
  PAUSED: 'PAUSED',
  CANCELLED: 'CANCELLED',
  FINAL_RESULTS: 'FINAL_RESULTS',
} as const;

export const ANSWER_DEADLINE_GRACE_MS = 1500;

export function generateSecurePin(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  const pinNum = 100000 + (bytes[0] % 900000);
  return String(pinNum);
}

export function generateReconnectToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function normalizeNickname(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function calculateSpeedScore({
  basePoints,
  timerSeconds,
  responseTimeMs,
  isCorrect,
}: {
  basePoints: number;
  timerSeconds: number;
  responseTimeMs: number;
  isCorrect: boolean;
}): number {
  if (!isCorrect) return 0;
  const totalMs = Math.max(1000, timerSeconds * 1000);
  const clampedMs = Math.min(totalMs, Math.max(0, responseTimeMs));
  const speedFraction = 1 - clampedMs / totalMs;
  // Correct answers always earn at least 50% of base points plus up to 50% speed bonus.
  return Math.round(basePoints * (0.5 + 0.5 * speedFraction));
}

export async function fetchPublicQuestionAt(
  adminClient: SupabaseClient,
  quizId: string,
  position: number,
) {
  const {data, error} = await adminClient
    .from('questions')
    .select('id, position, question_text, image_url, options, timer_seconds, points')
    .eq('quiz_id', quizId)
    .eq('position', position)
    .maybeSingle();

  if (error || !data) return null;
  return data;
}

export async function fetchLeaderboard(adminClient: SupabaseClient, gameId: string, limit = 50) {
  const {data, error} = await adminClient
    .from('game_players')
    .select('id, nickname, avatar_url, score, correct_count, streak, is_connected, joined_at')
    .eq('game_id', gameId)
    .order('score', {ascending: false})
    .order('joined_at', {ascending: true})
    .limit(limit);

  if (error && String(error.message || '').toLowerCase().includes('avatar_url')) {
    const fallback = await adminClient
      .from('game_players')
      .select('id, nickname, score, correct_count, streak, is_connected, joined_at')
      .eq('game_id', gameId)
      .order('score', {ascending: false})
      .order('joined_at', {ascending: true})
      .limit(limit);
    return fallback.data || [];
  }

  return data || [];
}

export async function recordGameEvent(
  adminClient: SupabaseClient,
  gameId: string,
  actorUserId: string | null,
  eventType: string,
  payload: Record<string, unknown> = {},
) {
  await adminClient.from('game_events').insert({
    game_id: gameId,
    actor_user_id: actorUserId,
    event_type: eventType,
    payload,
  });
}

export async function persistLiveGameResults(adminClient: SupabaseClient, gameId: string, quizId: string) {
  const {count: totalQuestions} = await adminClient
    .from('questions')
    .select('id', {count: 'exact', head: true})
    .eq('quiz_id', quizId);

  const qCount = Math.max(1, totalQuestions || 1);

  const {data: players} = await adminClient
    .from('game_players')
    .select('id, user_id, score, correct_count')
    .eq('game_id', gameId)
    .not('user_id', 'is', null);

  if (!players || players.length === 0) return;

  // Avoid duplicate live result insertion for the same game
  const {count: existingCount} = await adminClient
    .from('quiz_results')
    .select('id', {count: 'exact', head: true})
    .eq('live_game_id', gameId);

  if ((existingCount || 0) > 0) return;

  const rows = players.map((p) => ({
    quiz_id: quizId,
    user_id: p.user_id,
    live_game_id: gameId,
    mode: 'live',
    total_score: p.score,
    correct_count: p.correct_count,
    total_questions: qCount,
    accuracy_pct: Math.min(100, Number(((p.correct_count / qCount) * 100).toFixed(2))),
  }));

  await adminClient.from('quiz_results').insert(rows);
}
