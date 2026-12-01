import {fetchLeaderboard, GAME_STATES, recordGameEvent} from '../_shared/game-helpers.ts';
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
      .select('id, quiz_id, host_id, status, current_question_index')
      .eq('id', gameId)
      .maybeSingle();

    if (gameErr || !game) {
      return jsonResponse(req, {error: 'Live game not found.'}, 404);
    }

    if (game.host_id !== auth.userId && auth.role !== 'admin') {
      return jsonResponse(req, {error: 'Only the host may reveal answers.'}, 403);
    }

    if (
      ![GAME_STATES.ANSWER_SUBMISSION, GAME_STATES.ANSWER_LOCKED, GAME_STATES.PAUSED].includes(
        game.status as typeof GAME_STATES.ANSWER_SUBMISSION,
      )
    ) {
      return jsonResponse(req, {error: `Cannot reveal answer from state ${game.status}.`}, 409);
    }

    const {data: question} = await adminClient
      .from('questions')
      .select('id')
      .eq('quiz_id', game.quiz_id)
      .eq('position', game.current_question_index)
      .maybeSingle();

    if (!question) {
      return jsonResponse(req, {error: 'Question not found for reveal.'}, 404);
    }

    const {data: answerKey} = await adminClient
      .from('quiz_answer_keys')
      .select('correct_option_id, explanation')
      .eq('question_id', question.id)
      .maybeSingle();

    if (!answerKey) {
      return jsonResponse(req, {error: 'Answer key not found for this question.'}, 404);
    }

    const {data: updated, error: updErr} = await adminClient
      .from('live_games')
      .update({
        status: GAME_STATES.ANSWER_REVEAL,
        paused_remaining_ms: null,
        revealed_correct_option_id: answerKey.correct_option_id,
        revealed_explanation: answerKey.explanation || '',
      })
      .eq('id', game.id)
      .select('id, status, current_question_index, revealed_correct_option_id, revealed_explanation')
      .single();

    if (updErr || !updated) {
      return jsonResponse(req, {error: 'Could not update game to ANSWER_REVEAL.'}, 500);
    }

    const {data: submissions} = await adminClient
      .from('game_answers')
      .select('selected_option_id, is_correct')
      .eq('game_id', game.id)
      .eq('question_index', game.current_question_index);

    const distribution: Record<string, number> = {a: 0, b: 0, c: 0, d: 0};
    let correctTotal = 0;
    for (const s of submissions || []) {
      if (s.selected_option_id in distribution) {
        distribution[s.selected_option_id] += 1;
      }
      if (s.is_correct) correctTotal += 1;
    }

    const leaderboard = await fetchLeaderboard(adminClient, game.id, 30);

    await recordGameEvent(adminClient, game.id, auth.userId, 'ANSWER_REVEALED', {
      questionIndex: game.current_question_index,
      submissions: (submissions || []).length,
      correctTotal,
    });

    return jsonResponse(req, {
      game: updated,
      distribution,
      submissionCount: (submissions || []).length,
      correctTotal,
      leaderboard,
    });
  } catch {
    return jsonResponse(req, {error: 'Unexpected error revealing answer.'}, 500);
  }
});
