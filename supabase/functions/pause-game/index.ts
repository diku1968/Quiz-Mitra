import {GAME_STATES, recordGameEvent} from '../_shared/game-helpers.ts';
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
      .select('id, host_id, status, answer_deadline_at')
      .eq('id', gameId)
      .maybeSingle();

    if (gameErr || !game) {
      return jsonResponse(req, {error: 'Live game not found.'}, 404);
    }

    if (game.host_id !== auth.userId && auth.role !== 'admin') {
      return jsonResponse(req, {error: 'Only the host may pause this game.'}, 403);
    }

    if (game.status !== GAME_STATES.ANSWER_SUBMISSION) {
      return jsonResponse(req, {error: 'Only an active question can be paused.'}, 409);
    }

    const deadlineMs = game.answer_deadline_at ? new Date(game.answer_deadline_at).getTime() : Date.now();
    const remainingMs = Math.max(1000, deadlineMs - Date.now());

    const {data: updated, error: updErr} = await adminClient
      .from('live_games')
      .update({
        status: GAME_STATES.PAUSED,
        paused_remaining_ms: remainingMs,
      })
      .eq('id', game.id)
      .select('id, status, paused_remaining_ms')
      .single();

    if (updErr || !updated) {
      return jsonResponse(req, {error: 'Could not pause game.'}, 500);
    }

    await recordGameEvent(adminClient, game.id, auth.userId, 'GAME_PAUSED', {remainingMs});
    return jsonResponse(req, {game: updated});
  } catch {
    return jsonResponse(req, {error: 'Unexpected error pausing game.'}, 500);
  }
});
