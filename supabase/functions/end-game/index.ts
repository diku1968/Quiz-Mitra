import {
  fetchLeaderboard,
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
    const finalize = Boolean(body.finalize);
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
      return jsonResponse(req, {error: 'Only the host or an Admin may end this game.'}, 403);
    }

    const targetStatus =
      finalize && game.status !== GAME_STATES.WAITING ? GAME_STATES.FINAL_RESULTS : GAME_STATES.CANCELLED;

    const {data: updated, error: updErr} = await adminClient
      .from('live_games')
      .update({
        status: targetStatus,
        paused_remaining_ms: null,
        ended_at: new Date().toISOString(),
      })
      .eq('id', game.id)
      .select('id, status, ended_at')
      .single();

    if (updErr || !updated) {
      return jsonResponse(req, {error: 'Could not end live game.'}, 500);
    }

    if (targetStatus === GAME_STATES.FINAL_RESULTS) {
      await persistLiveGameResults(adminClient, game.id, game.quiz_id);
    }

    const leaderboard = await fetchLeaderboard(adminClient, game.id, 50);
    await recordGameEvent(adminClient, game.id, auth.userId, 'GAME_ENDED', {status: targetStatus});

    return jsonResponse(req, {
      game: updated,
      podium: leaderboard.slice(0, 3),
      leaderboard,
    });
  } catch {
    return jsonResponse(req, {error: 'Unexpected error ending game.'}, 500);
  }
});
