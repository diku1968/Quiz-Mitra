import {fetchPublicQuestionAt, GAME_STATES, recordGameEvent} from '../_shared/game-helpers.ts';
import {
  createAdminClient,
  handleCorsPreflight,
  jsonResponse,
  requireAuthenticatedUser,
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
    const {auth, errorResponse} = await requireAuthenticatedUser(req, adminClient);
    if (errorResponse || !auth) return errorResponse!;

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse(req, {error: 'Invalid JSON request body.'}, 400);
    }

    const gameId = body.gameId;
    if (!isValidUuid(gameId)) {
      return jsonResponse(req, {error: 'Valid gameId is required.'}, 400);
    }

    const {data: game, error: gameErr} = await adminClient
      .from('live_games')
      .select('id, quiz_id, host_id, status')
      .eq('id', gameId)
      .maybeSingle();

    if (gameErr || !game) {
      return jsonResponse(req, {error: 'Live game not found.'}, 404);
    }

    if (game.host_id !== auth.userId && auth.role !== 'admin') {
      return jsonResponse(req, {error: 'Only the host may start this live game.'}, 403);
    }

    if (game.status !== GAME_STATES.WAITING) {
      return jsonResponse(req, {error: `Cannot start a game in state ${game.status}.`}, 409);
    }

    const firstQuestion = await fetchPublicQuestionAt(adminClient, game.quiz_id, 0);
    if (!firstQuestion) {
      return jsonResponse(req, {error: 'Quiz has no questions to start.'}, 400);
    }

    const now = new Date();
    const deadline = new Date(now.getTime() + firstQuestion.timer_seconds * 1000);

    const {data: updated, error: updErr} = await adminClient
      .from('live_games')
      .update({
        status: GAME_STATES.ANSWER_SUBMISSION,
        current_question_index: 0,
        question_started_at: now.toISOString(),
        answer_deadline_at: deadline.toISOString(),
        paused_remaining_ms: null,
        revealed_correct_option_id: null,
        revealed_explanation: null,
      })
      .eq('id', game.id)
      .select('id, status, current_question_index, question_started_at, answer_deadline_at')
      .single();

    if (updErr || !updated) {
      return jsonResponse(req, {error: 'Could not start live game.'}, 500);
    }

    await recordGameEvent(adminClient, game.id, auth.userId, 'GAME_STARTED', {
      questionIndex: 0,
    });

    return jsonResponse(req, {
      game: updated,
      question: firstQuestion,
    });
  } catch {
    return jsonResponse(req, {error: 'Unexpected server error starting game.'}, 500);
  }
});
