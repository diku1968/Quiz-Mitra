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

    const rate = await enforceRateLimit(adminClient, `publish_quiz:${auth.userId}`, 30, 300);
    if (!rate.allowed) {
      return jsonResponse(
        req,
        {error: `Too many publish requests. Try again in ${rate.retryAfterSeconds}s.`},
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
    const action = typeof body.action === 'string' ? body.action.trim() : 'publish';
    if (!isValidUuid(quizId)) {
      return jsonResponse(req, {error: 'A valid quizId is required.'}, 400);
    }
    if (!['publish', 'unpublish', 'draft'].includes(action)) {
      return jsonResponse(req, {error: 'Action must be publish, unpublish, or draft.'}, 400);
    }

    const {data: quiz, error: quizErr} = await adminClient
      .from('quizzes')
      .select('id, owner_id, status, title')
      .eq('id', quizId)
      .maybeSingle();

    if (quizErr || !quiz) {
      return jsonResponse(req, {error: 'Quiz not found.'}, 404);
    }

    if (quiz.owner_id !== auth.userId && auth.role !== 'admin') {
      return jsonResponse(req, {error: 'Only the quiz owner or an Admin may publish this quiz.'}, 403);
    }

    if (quiz.status === 'rejected' && action === 'publish' && auth.role !== 'admin') {
      return jsonResponse(
        req,
        {error: 'This quiz was rejected by moderation. Edit the quiz as a draft before republishing.'},
        403,
      );
    }

    if (action === 'publish') {
      const {data: questions, error: qErr} = await adminClient
        .from('questions')
        .select('id, options')
        .eq('quiz_id', quizId);

      if (qErr || !questions || questions.length < 1) {
        return jsonResponse(req, {error: 'Cannot publish a quiz with zero questions.'}, 400);
      }

      const {data: answerKeys, error: kErr} = await adminClient
        .from('quiz_answer_keys')
        .select('question_id, correct_option_id')
        .eq('quiz_id', quizId);

      if (kErr || !answerKeys || answerKeys.length !== questions.length) {
        return jsonResponse(
          req,
          {error: 'Every question must have a valid answer key before publishing.'},
          400,
        );
      }

      const keyMap = new Map(answerKeys.map((k) => [k.question_id, k.correct_option_id]));
      for (const q of questions) {
        const options = Array.isArray(q.options) ? q.options : [];
        const validIds = new Set(options.map((o: {id?: string}) => o?.id));
        const correctId = keyMap.get(q.id);
        if (!correctId || !validIds.has(correctId)) {
          return jsonResponse(
            req,
            {error: 'One or more questions have an invalid correct answer reference.'},
            400,
          );
        }
      }
    }

    const nextStatus = action === 'publish' ? 'published' : action === 'unpublish' ? 'unpublished' : 'draft';

    const {data: updated, error: updErr} = await adminClient
      .from('quizzes')
      .update({status: nextStatus})
      .eq('id', quizId)
      .select('id, title, status, visibility')
      .single();

    if (updErr || !updated) {
      return jsonResponse(req, {error: 'Could not update quiz publication state.'}, 500);
    }

    return jsonResponse(req, {quiz: updated}, 200);
  } catch {
    return jsonResponse(req, {error: 'Unexpected server error while updating quiz status.'}, 500);
  }
});
