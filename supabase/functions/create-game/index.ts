import {GAME_STATES, generateSecurePin, recordGameEvent} from '../_shared/game-helpers.ts';
import {
  createAdminClient,
  enforceRateLimit,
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

    // Rate limit game creation per host to protect free-tier resources
    const rate = await enforceRateLimit(adminClient, `create_game:${auth.userId}`, 10, 600);
    if (!rate.allowed) {
      return jsonResponse(
        req,
        {error: `Too many live games created recently. Please wait ${rate.retryAfterSeconds}s.`},
        429,
      );
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse(req, {error: 'Invalid JSON request body.'}, 400);
    }

    const quizId = body.quizId;
    if (!isValidUuid(quizId)) {
      return jsonResponse(req, {error: 'A valid published quizId is required.'}, 400);
    }

    const {data: quiz, error: quizErr} = await adminClient
      .from('quizzes')
      .select('id, owner_id, title, visibility, status, question_count')
      .eq('id', quizId)
      .maybeSingle();

    if (quizErr || !quiz) {
      return jsonResponse(req, {error: 'Quiz not found.'}, 404);
    }

    const canHost =
      (quiz.status === 'published' && quiz.visibility === 'public') ||
      (quiz.status === 'published' && quiz.owner_id === auth.userId) ||
      auth.role === 'admin';

    if (!canHost) {
      return jsonResponse(
        req,
        {error: 'You may only host published public quizzes or your own published private quizzes.'},
        403,
      );
    }

    if ((quiz.question_count || 0) < 1) {
      return jsonResponse(req, {error: 'Quiz must contain at least 1 question before hosting.'}, 400);
    }

    // Generate unique 6-digit PIN with active-game collision retries
    let createdGame = null;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const candidatePin = generateSecurePin();
      const {data, error} = await adminClient
        .from('live_games')
        .insert({
          quiz_id: quiz.id,
          host_id: auth.userId,
          pin: candidatePin,
          status: GAME_STATES.WAITING,
          current_question_index: 0,
        })
        .select('id, quiz_id, host_id, pin, status, current_question_index, created_at')
        .single();

      if (!error && data) {
        createdGame = data;
        break;
      }
      // Retry on unique constraint collision (Postgres 23505)
      if (error && error.code !== '23505') {
        return jsonResponse(req, {error: 'Could not create live game session.'}, 500);
      }
    }

    if (!createdGame) {
      return jsonResponse(req, {error: 'Could not allocate a unique 6-digit PIN. Please try again.'}, 503);
    }

    await recordGameEvent(adminClient, createdGame.id, auth.userId, 'GAME_CREATED', {
      quizId: quiz.id,
      pin: createdGame.pin,
    });

    return jsonResponse(
      req,
      {
        game: {
          ...createdGame,
          quizTitle: quiz.title,
          questionCount: quiz.question_count,
        },
      },
      201,
    );
  } catch {
    return jsonResponse(req, {error: 'Unexpected server error while creating live game.'}, 500);
  }
});
