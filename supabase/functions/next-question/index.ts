import {
  fetchLeaderboard,
  fetchPublicQuestionAt,
  GAME_STATES,
  persistLiveGameResults,
  recordGameEvent,
} from '../_shared/game-helpers.ts';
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
    const skip = Boolean(body.skip);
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
      return jsonResponse(req, {error: 'Only the host may advance this live game.'}, 403);
    }

    if ([GAME_STATES.WAITING, GAME_STATES.FINAL_RESULTS, GAME_STATES.CANCELLED].includes(game.status as typeof GAME_STATES.WAITING)) {
      return jsonResponse(req, {error: `Cannot advance game from state ${game.status}.`}, 409);
    }

    // Step 1: After ANSWER_REVEAL (unless skipping), show LEADERBOARD first
    if (game.status === GAME_STATES.ANSWER_REVEAL && !skip) {
      const {data: lbGame} = await adminClient
        .from('live_games')
        .update({status: GAME_STATES.LEADERBOARD})
        .eq('id', game.id)
        .select('id, status, current_question_index')
        .single();

      const leaderboard = await fetchLeaderboard(adminClient, game.id, 30);
      await recordGameEvent(adminClient, game.id, auth.userId, 'LEADERBOARD_SHOWN', {
        questionIndex: game.current_question_index,
      });

      return jsonResponse(req, {
        game: lbGame,
        leaderboard,
      });
    }

    // Step 2: Advance to next question OR finalize game if last question reached
    const nextIndex = game.current_question_index + 1;
    const nextQuestion = await fetchPublicQuestionAt(adminClient, game.quiz_id, nextIndex);

    if (!nextQuestion) {
      const {data: finished} = await adminClient
        .from('live_games')
        .update({
          status: GAME_STATES.FINAL_RESULTS,
          paused_remaining_ms: null,
          ended_at: new Date().toISOString(),
        })
        .eq('id', game.id)
        .select('id, status, current_question_index, ended_at')
        .single();

      await persistLiveGameResults(adminClient, game.id, game.quiz_id);
      const leaderboard = await fetchLeaderboard(adminClient, game.id, 50);

      await recordGameEvent(adminClient, game.id, auth.userId, 'GAME_FINISHED', {
        totalPlayers: leaderboard.length,
      });

      return jsonResponse(req, {
        game: finished,
        podium: leaderboard.slice(0, 3),
        leaderboard,
      });
    }

    const now = new Date();
    const deadline = new Date(now.getTime() + nextQuestion.timer_seconds * 1000);

    const {data: updated} = await adminClient
      .from('live_games')
      .update({
        status: GAME_STATES.ANSWER_SUBMISSION,
        current_question_index: nextIndex,
        question_started_at: now.toISOString(),
        answer_deadline_at: deadline.toISOString(),
        paused_remaining_ms: null,
        revealed_correct_option_id: null,
        revealed_explanation: null,
      })
      .eq('id', game.id)
      .select('id, status, current_question_index, question_started_at, answer_deadline_at')
      .single();

    await recordGameEvent(adminClient, game.id, auth.userId, skip ? 'QUESTION_SKIPPED' : 'NEXT_QUESTION', {
      questionIndex: nextIndex,
    });

    return jsonResponse(req, {
      game: updated,
      question: nextQuestion,
    });
  } catch {
    return jsonResponse(req, {error: 'Unexpected error advancing question.'}, 500);
  }
});
