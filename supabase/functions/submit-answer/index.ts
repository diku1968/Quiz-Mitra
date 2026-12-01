import {
  ANSWER_DEADLINE_GRACE_MS,
  calculateSpeedScore,
  GAME_STATES,
  sha256Hex,
} from '../_shared/game-helpers.ts';
import {
  createAdminClient,
  enforceRateLimit,
  handleCorsPreflight,
  jsonResponse,
} from '../_shared/supabase.ts';
import {isValidUuid} from '../_shared/validation.ts';

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== 'POST') {
    return jsonResponse(req, {error: 'Method not allowed.'}, 405);
  }

  try {
    const adminClient = createAdminClient();

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse(req, {error: 'Invalid JSON request body.'}, 400);
    }

    const gameId = body.gameId;
    const playerId = body.playerId;
    const questionIndex = Number(body.questionIndex);
    const selectedOptionId = typeof body.selectedOptionId === 'string' ? body.selectedOptionId.trim() : '';
    const reconnectToken =
      (req.headers.get('x-player-token') || (typeof body.reconnectToken === 'string' ? body.reconnectToken : '')).trim();

    if (!isValidUuid(gameId) || !isValidUuid(playerId)) {
      return jsonResponse(req, {error: 'Valid gameId and playerId are required.'}, 400);
    }
    if (!Number.isInteger(questionIndex) || questionIndex < 0) {
      return jsonResponse(req, {error: 'Valid questionIndex is required.'}, 400);
    }
    if (!/^[a-d]$/.test(selectedOptionId)) {
      return jsonResponse(req, {error: 'Valid selectedOptionId (a–d) is required.'}, 400);
    }
    if (!reconnectToken) {
      return jsonResponse(req, {error: 'Player verification token is required.'}, 401);
    }

    const rate = await enforceRateLimit(adminClient, `submit_ans:${playerId}`, 30, 60);
    if (!rate.allowed) {
      return jsonResponse(req, {error: 'Too many submissions. Please slow down.'}, 429);
    }

    // Verify player belongs to game and reconnect token matches SHA-256 hash
    const tokenHash = await sha256Hex(reconnectToken);
    const {data: player, error: playerErr} = await adminClient
      .from('game_players')
      .select('id, game_id, score, correct_count, streak')
      .eq('id', playerId)
      .eq('game_id', gameId)
      .eq('reconnect_token_hash', tokenHash)
      .maybeSingle();

    if (playerErr || !player) {
      return jsonResponse(req, {error: 'Unauthorized player session.'}, 403);
    }

    const {data: game, error: gameErr} = await adminClient
      .from('live_games')
      .select('id, quiz_id, status, current_question_index, question_started_at, answer_deadline_at')
      .eq('id', gameId)
      .maybeSingle();

    if (gameErr || !game) {
      return jsonResponse(req, {error: 'Live game not found.'}, 404);
    }

    if (game.status !== GAME_STATES.ANSWER_SUBMISSION) {
      return jsonResponse(req, {error: 'Answers are currently locked for this question.'}, 409);
    }

    if (game.current_question_index !== questionIndex) {
      return jsonResponse(req, {error: 'Question index does not match the active question.'}, 409);
    }

    const nowMs = Date.now();
    const deadlineMs = game.answer_deadline_at ? new Date(game.answer_deadline_at).getTime() : 0;
    if (!deadlineMs || nowMs > deadlineMs + ANSWER_DEADLINE_GRACE_MS) {
      return jsonResponse(req, {error: 'Time expired. Answer deadline has passed.'}, 409);
    }

    const startedMs = game.question_started_at ? new Date(game.question_started_at).getTime() : nowMs;
    const responseTimeMs = Math.max(0, nowMs - startedMs);

    // Fetch active question and isolated answer key strictly on server
    const {data: question} = await adminClient
      .from('questions')
      .select('id, options, timer_seconds, points')
      .eq('quiz_id', game.quiz_id)
      .eq('position', questionIndex)
      .maybeSingle();

    if (!question) {
      return jsonResponse(req, {error: 'Active question not found.'}, 404);
    }

    const validOptionIds = new Set(
      (Array.isArray(question.options) ? question.options : []).map((o: {id?: string}) => o?.id),
    );
    if (!validOptionIds.has(selectedOptionId)) {
      return jsonResponse(req, {error: 'Selected option is not valid for this question.'}, 400);
    }

    const {data: answerKey} = await adminClient
      .from('quiz_answer_keys')
      .select('correct_option_id')
      .eq('question_id', question.id)
      .maybeSingle();

    const isCorrect = Boolean(answerKey && selectedOptionId === answerKey.correct_option_id);
    const pointsAwarded = calculateSpeedScore({
      basePoints: question.points,
      timerSeconds: question.timer_seconds,
      responseTimeMs,
      isCorrect,
    });

    // Unique constraint (game_id, player_id, question_index) guarantees single submission & prevents double scoring
    const {error: insertErr} = await adminClient.from('game_answers').insert({
      game_id: game.id,
      player_id: player.id,
      question_id: question.id,
      question_index: questionIndex,
      selected_option_id: selectedOptionId,
      is_correct: isCorrect,
      response_time_ms: responseTimeMs,
      points_awarded: pointsAwarded,
    });

    if (insertErr) {
      if (insertErr.code === '23505') {
        return jsonResponse(req, {error: 'You have already submitted an answer for this question.'}, 409);
      }
      return jsonResponse(req, {error: 'Could not record answer submission.'}, 500);
    }

    const nextScore = (player.score || 0) + pointsAwarded;
    const nextCorrect = (player.correct_count || 0) + (isCorrect ? 1 : 0);
    const nextStreak = isCorrect ? (player.streak || 0) + 1 : 0;

    await adminClient
      .from('game_players')
      .update({
        score: nextScore,
        correct_count: nextCorrect,
        streak: nextStreak,
        is_connected: true,
        last_seen_at: new Date().toISOString(),
      })
      .eq('id', player.id);

    // CRITICAL: Never expose isCorrect or correct_option_id before ANSWER_REVEAL!
    return jsonResponse(req, {
      accepted: true,
      locked: true,
      questionIndex,
      selectedOptionId,
    });
  } catch {
    return jsonResponse(req, {error: 'Unexpected error submitting answer.'}, 500);
  }
});
