import {
  fetchLeaderboard,
  fetchPublicQuestionAt,
  GAME_STATES,
  generateReconnectToken,
  normalizeNickname,
  recordGameEvent,
  sha256Hex,
} from '../_shared/game-helpers.ts';
import {
  createAdminClient,
  enforceRateLimit,
  handleCorsPreflight,
  jsonResponse,
  requireAuthenticatedUser,
} from '../_shared/supabase.ts';

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== 'POST') {
    return jsonResponse(req, {error: 'Method not allowed.'}, 405);
  }

  try {
    const adminClient = createAdminClient();
    const clientIp = (req.headers.get('x-forwarded-for') || 'anon').split(',')[0].trim().slice(0, 64);
    const rate = await enforceRateLimit(adminClient, `join_game:${clientIp}`, 30, 300);
    if (!rate.allowed) {
      return jsonResponse(
        req,
        {error: `Too many join attempts. Please wait ${rate.retryAfterSeconds}s.`},
        429,
      );
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse(req, {error: 'Invalid JSON request body.'}, 400);
    }

    const pin = typeof body.pin === 'string' ? body.pin.replace(/\D/g, '') : '';
    const rawNickname = typeof body.nickname === 'string' ? body.nickname.trim() : '';
    const reconnectToken = typeof body.reconnectToken === 'string' ? body.reconnectToken.trim() : '';
    const rawAvatar = typeof body.avatarUrl === 'string' ? body.avatarUrl.trim() : '';
    const safeAvatarUrl =
      rawAvatar &&
      ((rawAvatar.startsWith('https://') && rawAvatar.length <= 2048) ||
        (rawAvatar.length <= 80000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(rawAvatar)))
        ? rawAvatar
        : null;

    if (!/^\d{6}$/.test(pin)) {
      return jsonResponse(req, {error: 'Enter a valid 6-digit numeric game PIN.'}, 400);
    }

    const {data: game, error: gameErr} = await adminClient
      .from('live_games')
      .select(
        'id, quiz_id, pin, status, current_question_index, question_started_at, answer_deadline_at, revealed_correct_option_id, revealed_explanation, max_players, quizzes(title, question_count)',
      )
      .eq('pin', pin)
      .not('status', 'in', `(${GAME_STATES.FINAL_RESULTS},${GAME_STATES.CANCELLED})`)
      .maybeSingle();

    if (gameErr || !game) {
      return jsonResponse(req, {error: 'No active game found for that PIN. The game may have ended.'}, 404);
    }

    // Reconnection path for an existing player refreshing/reopening the tab
    if (reconnectToken) {
      const tokenHash = await sha256Hex(reconnectToken);
      const {data: existingPlayer} = await adminClient
        .from('game_players')
        .select('id, nickname, score, correct_count, streak')
        .eq('game_id', game.id)
        .eq('reconnect_token_hash', tokenHash)
        .maybeSingle();

      if (existingPlayer) {
        await adminClient
          .from('game_players')
          .update({is_connected: true, last_seen_at: new Date().toISOString()})
          .eq('id', existingPlayer.id);

        const currentQuestion =
          game.status !== GAME_STATES.WAITING
            ? await fetchPublicQuestionAt(adminClient, game.quiz_id, game.current_question_index)
            : null;
        const leaderboard = await fetchLeaderboard(adminClient, game.id, 30);

        return jsonResponse(req, {
          reconnected: true,
          player: existingPlayer,
          reconnectToken,
          game: {
            id: game.id,
            pin: game.pin,
            status: game.status,
            quizTitle: (game.quizzes as {title?: string} | null)?.title || 'Live Quiz',
            questionCount: (game.quizzes as {question_count?: number} | null)?.question_count || 0,
            currentQuestionIndex: game.current_question_index,
            answerDeadlineAt: game.answer_deadline_at,
            revealedCorrectOptionId:
              game.status === GAME_STATES.ANSWER_REVEAL ? game.revealed_correct_option_id : null,
            revealedExplanation:
              game.status === GAME_STATES.ANSWER_REVEAL ? game.revealed_explanation : null,
          },
          currentQuestion,
          leaderboard,
        });
      }
    }

    // New player join requires WAITING state and valid unique nickname
    if (game.status !== GAME_STATES.WAITING) {
      return jsonResponse(req, {error: 'This live game has already started and is no longer accepting new players.'}, 409);
    }

    if (rawNickname.length < 2 || rawNickname.length > 24) {
      return jsonResponse(req, {error: 'Nickname must be between 2 and 24 characters.'}, 400);
    }

    const {count: playerCount} = await adminClient
      .from('game_players')
      .select('id', {count: 'exact', head: true})
      .eq('game_id', game.id);

    if ((playerCount || 0) >= (game.max_players || 50)) {
      return jsonResponse(req, {error: 'This game room has reached its player capacity.'}, 409);
    }

    let userId: string | null = null;
    if (req.headers.get('authorization')) {
      const {auth} = await requireAuthenticatedUser(req, adminClient);
      if (auth) userId = auth.userId;
    }

    const nicknameNormalized = normalizeNickname(rawNickname);
    const freshToken = generateReconnectToken();
    const tokenHash = await sha256Hex(freshToken);

    let {data: player, error: joinErr} = await adminClient
      .from('game_players')
      .insert({
        game_id: game.id,
        user_id: userId,
        nickname: rawNickname,
        nickname_normalized: nicknameNormalized,
        reconnect_token_hash: tokenHash,
        avatar_url: safeAvatarUrl,
        is_connected: true,
      })
      .select('id, nickname, avatar_url, score, correct_count, streak')
      .single();

    if (joinErr && String(joinErr.message || '').toLowerCase().includes('avatar_url')) {
      const retry = await adminClient
        .from('game_players')
        .insert({
          game_id: game.id,
          user_id: userId,
          nickname: rawNickname,
          nickname_normalized: nicknameNormalized,
          reconnect_token_hash: tokenHash,
          is_connected: true,
        })
        .select('id, nickname, score, correct_count, streak')
        .single();
      player = retry.data ? {...retry.data, avatar_url: null} : null;
      joinErr = retry.error;
    }

    if (joinErr) {
      if (joinErr.code === '23505') {
        return jsonResponse(req, {error: 'That nickname is already taken in this game. Choose another nickname.'}, 409);
      }
      return jsonResponse(req, {error: 'Could not join game lobby.'}, 500);
    }

    await recordGameEvent(adminClient, game.id, userId, 'PLAYER_JOINED', {
      playerId: player.id,
      nickname: player.nickname,
    });

    return jsonResponse(
      req,
      {
        reconnected: false,
        player,
        reconnectToken: freshToken,
        game: {
          id: game.id,
          pin: game.pin,
          status: game.status,
          quizTitle: (game.quizzes as {title?: string} | null)?.title || 'Live Quiz',
          questionCount: (game.quizzes as {question_count?: number} | null)?.question_count || 0,
          currentQuestionIndex: game.current_question_index,
          answerDeadlineAt: game.answer_deadline_at,
          revealedCorrectOptionId: null,
          revealedExplanation: null,
        },
        currentQuestion: null,
      },
      201,
    );
  } catch {
    return jsonResponse(req, {error: 'Unexpected server error while joining game.'}, 500);
  }
});
