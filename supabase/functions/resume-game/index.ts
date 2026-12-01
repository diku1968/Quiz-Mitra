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
      .select('id, host_id, status, paused_remaining_ms')
      .eq('id', gameId)
      .maybeSingle();

    if (gameErr || !game) {
      return jsonResponse(req, {error: 'Live game not found.'}, 404);
    }

    if (game.host_id !== auth.userId && auth.role !== 'admin') {
      return jsonResponse(req, {error: 'Only the host may resume this game.'}, 403);
    }

    if (game.status !== GAME_STATES.PAUSED) {
      return jsonResponse(req, {error: 'Game is not paused.'}, 409);
    }

    const remainingMs = Math.max(2000, Number(game.paused_remaining_ms || 10000));
    const newDeadline = new Date(Date.now() + remainingMs);

    const {data: updated, error: updErr} = await adminClient
      .from('live_games')
      .update({
        status: GAME_STATES.ANSWER_SUBMISSION,
        answer_deadline_at: newDeadline.toISOString(),
        paused_remaining_ms: null,
      })
      .eq('id', game.id)
      .select('id, status, answer_deadline_at')
      .single();

    if (updErr || !updated) {
      return jsonResponse(req, {error: 'Could not resume game.'}, 500);
    }

    await recordGameEvent(adminClient, game.id, auth.userId, 'GAME_RESUMED', {remainingMs});
    return jsonResponse(req, {game: updated});
  } catch {
    return jsonResponse(req, {error: 'Unexpected error resuming game.'}, 500);
  }
});
