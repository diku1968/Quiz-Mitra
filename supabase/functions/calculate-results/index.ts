import {calculateSpeedScore, fetchLeaderboard, persistLiveGameResults} from '../_shared/game-helpers.ts';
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
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse(req, {error: 'Invalid JSON request body.'}, 400);
    }

    const mode = body.mode === 'live' ? 'live' : 'self_play';

    // Mode 1: Live Game final results calculation & persistence
    if (mode === 'live') {
      const gameId = body.gameId;
      if (!isValidUuid(gameId)) {
        return jsonResponse(req, {error: 'Valid gameId is required.'}, 400);
      }

      const {data: game, error: gameErr} = await adminClient
        .from('live_games')
        .select('id, quiz_id, host_id, pin, status, quizzes(title)')
        .eq('id', gameId)
        .maybeSingle();

      if (gameErr || !game) {
        return jsonResponse(req, {error: 'Live game not found.'}, 404);
      }

      if (game.status === 'FINAL_RESULTS') {
        await persistLiveGameResults(adminClient, game.id, game.quiz_id);
      }

      const leaderboard = await fetchLeaderboard(adminClient, game.id, 100);
      return jsonResponse(req, {
        mode: 'live',
        gameId: game.id,
        pin: game.pin,
        status: game.status,
        quizTitle: (game.quizzes as {title?: string} | null)?.title || 'Live Quiz',
        podium: leaderboard.slice(0, 3),
        leaderboard,
      });
    }

    // Mode 2: Self Play server-authoritative scoring & optional user result persistence
    const quizId = body.quizId;
    if (!isValidUuid(quizId)) {
      return jsonResponse(req, {error: 'Valid quizId is required.'}, 400);
    }

    const rawAnswers = Array.isArray(body.answers) ? body.answers : [];
    const clientIp = (req.headers.get('x-forwarded-for') || 'anon').split(',')[0].trim().slice(0, 64);
    const rate = await enforceRateLimit(adminClient, `calc_results:${clientIp}`, 40, 300);
    if (!rate.allowed) {
      return jsonResponse(req, {error: `Rate limit reached. Wait ${rate.retryAfterSeconds}s.`}, 429);
    }

    const {data: quiz, error: quizErr} = await adminClient
      .from('quizzes')
      .select('id, owner_id, title, visibility, status, play_count')
      .eq('id', quizId)
      .maybeSingle();

    if (quizErr || !quiz) {
      return jsonResponse(req, {error: 'Quiz not found.'}, 404);
    }

    // Optional authentication: logged-in users have results saved automatically
    let authUserId: string | null = null;
    let authRole: 'user' | 'admin' = 'user';
    if (req.headers.get('authorization')) {
      const {auth} = await requireAuthenticatedUser(req, adminClient);
      if (auth) {
        authUserId = auth.userId;
        authRole = auth.role;
      }
    }

    const isPublicPublished = quiz.status === 'published' && quiz.visibility === 'public';
    if (!isPublicPublished && quiz.owner_id !== authUserId && authRole !== 'admin') {
      return jsonResponse(req, {error: 'Access denied for private or draft quiz.'}, 403);
    }

    const [questionsRes, keysRes] = await Promise.all([
      adminClient
        .from('questions')
        .select('id, position, question_text, options, timer_seconds, points')
        .eq('quiz_id', quizId)
        .order('position', {ascending: true}),
      adminClient
        .from('quiz_answer_keys')
        .select('question_id, correct_option_id, explanation')
        .eq('quiz_id', quizId),
    ]);

    const questions = questionsRes.data || [];
    if (questions.length === 0) {
      return jsonResponse(req, {error: 'Quiz has no questions.'}, 400);
    }

    const keyMap = new Map((keysRes.data || []).map((k) => [k.question_id, k]));
    const answerByQuestionId = new Map<string, {selectedOptionId: string; responseTimeMs: number}>();
    for (const item of rawAnswers) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.questionId === 'string' && !answerByQuestionId.has(rec.questionId)) {
          answerByQuestionId.set(rec.questionId, {
            selectedOptionId: typeof rec.selectedOptionId === 'string' ? rec.selectedOptionId.trim() : '',
            responseTimeMs: Math.max(0, Number(rec.responseTimeMs || 0)),
          });
        }
      }
    }

    let totalScore = 0;
    let correctCount = 0;
    const review = questions.map((q) => {
      const key = keyMap.get(q.id);
      const submitted = answerByQuestionId.get(q.id);
      const options = Array.isArray(q.options) ? (q.options as Array<{id: string; text: string}>) : [];
      const selectedId = submitted?.selectedOptionId || '';
      const isCorrect = Boolean(key && selectedId && selectedId === key.correct_option_id);
      const earned = calculateSpeedScore({
        basePoints: q.points,
        timerSeconds: q.timer_seconds,
        responseTimeMs: submitted?.responseTimeMs ?? q.timer_seconds * 1000,
        isCorrect,
      });

      if (isCorrect) correctCount += 1;
      totalScore += earned;

      return {
        questionId: q.id,
        questionText: q.question_text,
        selectedText: options.find((o) => o.id === selectedId)?.text || 'No answer',
        correctText: options.find((o) => o.id === key?.correct_option_id)?.text || '',
        explanation: key?.explanation || '',
        isCorrect,
        earned,
      };
    });

    const accuracyPct = Number(((correctCount / questions.length) * 100).toFixed(2));
    let savedResultId: string | null = null;

    if (authUserId) {
      const {data: inserted} = await adminClient
        .from('quiz_results')
        .insert({
          quiz_id: quizId,
          user_id: authUserId,
          mode: 'self_play',
          total_score: totalScore,
          correct_count: correctCount,
          total_questions: questions.length,
          accuracy_pct: accuracyPct,
        })
        .select('id')
        .single();
      savedResultId = inserted?.id || null;
    }

    await adminClient
      .from('quizzes')
      .update({play_count: (quiz.play_count || 0) + 1})
      .eq('id', quizId);

    return jsonResponse(req, {
      mode: 'self_play',
      quizId,
      quizTitle: quiz.title,
      score: totalScore,
      correctCount,
      totalQuestions: questions.length,
      accuracyPct,
      savedResultId,
      review,
    });
  } catch {
    return jsonResponse(req, {error: 'Unable to calculate results.'}, 500);
  }
});
