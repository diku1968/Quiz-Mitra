import {calculateSpeedScore} from '../_shared/game-helpers.ts';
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
    const clientIp = (req.headers.get('x-forwarded-for') || 'anon').split(',')[0].trim().slice(0, 64);
    const rate = await enforceRateLimit(adminClient, `selfplay_check:${clientIp}`, 120, 300);
    if (!rate.allowed) {
      return jsonResponse(req, {error: `Rate limit reached. Wait ${rate.retryAfterSeconds}s.`}, 429);
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse(req, {error: 'Invalid JSON request body.'}, 400);
    }

    const quizId = body.quizId;
    const questionId = body.questionId;
    const selectedOptionId = typeof body.selectedOptionId === 'string' ? body.selectedOptionId.trim() : '';
    const responseTimeMs = Math.max(0, Number(body.responseTimeMs || 0));

    if (!isValidUuid(quizId) || !isValidUuid(questionId)) {
      return jsonResponse(req, {error: 'Valid quizId and questionId are required.'}, 400);
    }

    const {data: quiz, error: quizErr} = await adminClient
      .from('quizzes')
      .select('id, owner_id, visibility, status')
      .eq('id', quizId)
      .maybeSingle();

    if (quizErr || !quiz) {
      return jsonResponse(req, {error: 'Quiz not found.'}, 404);
    }

    const isPublicPublished = quiz.status === 'published' && quiz.visibility === 'public';
    if (!isPublicPublished) {
      const {auth, errorResponse} = await requireAuthenticatedUser(req, adminClient);
      if (errorResponse || !auth) return errorResponse!;
      if (quiz.owner_id !== auth.userId && auth.role !== 'admin') {
        return jsonResponse(req, {error: 'Access denied for private or draft quiz.'}, 403);
      }
    }

    const [questionRes, keyRes] = await Promise.all([
      adminClient
        .from('questions')
        .select('id, quiz_id, timer_seconds, points')
        .eq('id', questionId)
        .eq('quiz_id', quizId)
        .maybeSingle(),
      adminClient
        .from('quiz_answer_keys')
        .select('correct_option_id, explanation')
        .eq('question_id', questionId)
        .eq('quiz_id', quizId)
        .maybeSingle(),
    ]);

    if (questionRes.error || !questionRes.data || keyRes.error || !keyRes.data) {
      return jsonResponse(req, {error: 'Question or answer key not found.'}, 404);
    }

    const isCorrect = Boolean(selectedOptionId && selectedOptionId === keyRes.data.correct_option_id);
    const pointsAwarded = calculateSpeedScore({
      basePoints: questionRes.data.points,
      timerSeconds: questionRes.data.timer_seconds,
      responseTimeMs,
      isCorrect,
    });

    return jsonResponse(req, {
      questionId,
      isCorrect,
      correctOptionId: keyRes.data.correct_option_id,
      explanation: keyRes.data.explanation || '',
      pointsAwarded,
    });
  } catch {
    return jsonResponse(req, {error: 'Unable to verify self-play answer.'}, 500);
  }
});
