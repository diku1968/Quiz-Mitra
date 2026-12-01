import {
  createAdminClient,
  enforceRateLimit,
  handleCorsPreflight,
  jsonResponse,
  requireAuthenticatedUser,
} from '../_shared/supabase.ts';
import {validateQuizPayload} from '../_shared/validation.ts';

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

    const rate = await enforceRateLimit(adminClient, `create_quiz:${auth.userId}`, 20, 300);
    if (!rate.allowed) {
      return jsonResponse(
        req,
        {error: `Too many quiz saves. Please wait ${rate.retryAfterSeconds}s and try again.`},
        429,
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return jsonResponse(req, {error: 'Invalid JSON request body.'}, 400);
    }

    const {data: payload, errors} = validateQuizPayload(rawBody);
    if (!payload || errors.length > 0) {
      return jsonResponse(req, {error: errors[0] || 'Validation failed.', details: errors}, 400);
    }

    // Verify category exists if supplied
    if (payload.category_id) {
      const {data: cat} = await adminClient
        .from('categories')
        .select('id')
        .eq('id', payload.category_id)
        .eq('is_active', true)
        .maybeSingle();
      if (!cat) {
        return jsonResponse(req, {error: 'Selected category does not exist or is inactive.'}, 400);
      }
    }

    let quizId = payload.quizId;

    if (quizId) {
      // Editing an existing quiz: strictly enforce Owner or Admin permission
      const {data: existing, error: fetchErr} = await adminClient
        .from('quizzes')
        .select('id, owner_id, status')
        .eq('id', quizId)
        .maybeSingle();

      if (fetchErr || !existing) {
        return jsonResponse(req, {error: 'Quiz not found.'}, 404);
      }

      if (existing.owner_id !== auth.userId && auth.role !== 'admin') {
        return jsonResponse(req, {error: 'Only the quiz owner or an Admin may edit this quiz.'}, 403);
      }

      const nextStatus =
        existing.status === 'rejected' && auth.role !== 'admin' ? 'draft' : payload.status;

      const {error: updateErr} = await adminClient
        .from('quizzes')
        .update({
          title: payload.title,
          description: payload.description,
          category_id: payload.category_id,
          language: payload.language,
          cover_image_url: payload.cover_image_url,
          visibility: payload.visibility,
          status: nextStatus,
        })
        .eq('id', quizId);

      if (updateErr) {
        return jsonResponse(req, {error: 'Could not update quiz metadata.'}, 500);
      }

      // Replace questions (cascades previous answer keys cleanly)
      const {error: delErr} = await adminClient.from('questions').delete().eq('quiz_id', quizId);
      if (delErr) {
        return jsonResponse(req, {error: 'Could not update quiz questions.'}, 500);
      }
    } else {
      const {data: created, error: createErr} = await adminClient
        .from('quizzes')
        .insert({
          owner_id: auth.userId,
          title: payload.title,
          description: payload.description,
          category_id: payload.category_id,
          language: payload.language,
          cover_image_url: payload.cover_image_url,
          visibility: payload.visibility,
          status: payload.status,
        })
        .select('id')
        .single();

      if (createErr || !created) {
        return jsonResponse(req, {error: 'Could not create quiz.'}, 500);
      }
      quizId = created.id;
    }

    // Insert player-readable questions ONLY (zero answer keys in questions table)
    const questionRows = payload.questions.map((q) => ({
      quiz_id: quizId,
      position: q.position,
      question_text: q.question_text,
      image_url: q.image_url,
      options: q.options,
      timer_seconds: q.timer_seconds,
      points: q.points,
    }));

    const {data: insertedQuestions, error: qErr} = await adminClient
      .from('questions')
      .insert(questionRows)
      .select('id, position')
      .order('position', {ascending: true});

    if (qErr || !insertedQuestions || insertedQuestions.length !== payload.questions.length) {
      return jsonResponse(req, {error: 'Could not store quiz questions.'}, 500);
    }

    // Store correct answers & explanations strictly in isolated quiz_answer_keys table
    const keyRows = insertedQuestions.map((row) => {
      const source = payload.questions[row.position];
      return {
        question_id: row.id,
        quiz_id: quizId,
        correct_option_id: source.correct_option_id,
        explanation: source.explanation,
      };
    });

    const {error: keyErr} = await adminClient.from('quiz_answer_keys').insert(keyRows);
    if (keyErr) {
      return jsonResponse(req, {error: 'Could not store isolated answer keys.'}, 500);
    }

    return jsonResponse(
      req,
      {
        quiz: {
          id: quizId,
          title: payload.title,
          status: payload.status,
          visibility: payload.visibility,
          question_count: insertedQuestions.length,
        },
      },
      payload.quizId ? 200 : 201,
    );
  } catch {
    return jsonResponse(req, {error: 'Unexpected server error while saving quiz.'}, 500);
  }
});
