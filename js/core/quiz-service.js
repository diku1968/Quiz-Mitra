import {partitionQuestionsAndAnswerKeys, validateQuizInput} from './quiz-validation.js';
import {formatSupabaseError, getSupabaseClient, isSupabaseConfigured} from './supabase-client.js';

function isEdgeFunctionUnreachable(errorText) {
  const lower = String(errorText || '').toLowerCase();
  return (
    lower.includes('failed to send a request to the edge function') ||
    lower.includes('failed to fetch') ||
    lower.includes('edge function') ||
    lower.includes('not found') ||
    lower.includes('404')
  );
}

async function invokeEdgeFunction(name, payload) {
  const client = getSupabaseClient();
  if (!client) {
    return {data: null, error: 'Supabase project credentials are not configured yet.', unreachable: false};
  }

  const {data, error} = await client.functions.invoke(name, {
    body: payload,
  });

  if (error) {
    let serverMsg = '';
    try {
      if (error.context && typeof error.context.json === 'function') {
        const errJson = await error.context.json();
        serverMsg = errJson?.error || '';
      }
    } catch {
      // Fall back to standard formatter.
    }
    const formatted = serverMsg || formatSupabaseError(error, `Request to ${name} failed.`);
    return {
      data: null,
      error: formatted,
      unreachable: !serverMsg && isEdgeFunctionUnreachable(error?.message || formatted),
    };
  }

  if (data && data.error) {
    return {data: null, error: String(data.error), unreachable: false};
  }

  return {data, error: null, unreachable: false};
}

export async function fetchCategories() {
  const client = getSupabaseClient();
  if (!client) return {categories: [], error: null};

  const {data, error} = await client
    .from('categories')
    .select('id, name, slug, description')
    .eq('is_active', true)
    .order('sort_order', {ascending: true})
    .order('name', {ascending: true});

  if (error) {
    return {categories: [], error: formatSupabaseError(error, 'Could not load categories.')};
  }
  return {categories: data || [], error: null};
}

export async function fetchOwnedQuizzes({
  userId,
  scopeAll = false,
  filter = 'all',
  page = 1,
  pageSize = 6,
}) {
  const client = getSupabaseClient();
  if (!client) return {quizzes: [], totalCount: 0, error: null};

  const from = Math.max(0, (page - 1) * pageSize);
  const to = from + pageSize - 1;

  let query = client
    .from('quizzes')
    .select(
      'id, owner_id, title, description, language, cover_image_url, visibility, status, question_count, play_count, updated_at, categories(name), profiles(display_name)',
      {count: 'exact'},
    )
    .order('updated_at', {ascending: false})
    .range(from, to);

  if (!scopeAll) {
    query = query.eq('owner_id', userId);
  }
  if (filter === 'published') query = query.eq('status', 'published');
  if (filter === 'draft') query = query.eq('status', 'draft');
  if (filter === 'private') query = query.eq('visibility', 'private');

  const {data, count, error} = await query;
  if (error) {
    return {quizzes: [], totalCount: 0, error: formatSupabaseError(error, 'Could not load quizzes.')};
  }

  const mapped = (data || []).map((row) => ({
    id: row.id,
    ownerId: row.owner_id,
    title: row.title,
    description: row.description || '',
    category: row.categories?.name || 'General',
    language: row.language,
    coverImage: row.cover_image_url || '',
    visibility: row.visibility,
    status: row.status,
    author: row.profiles?.display_name || 'Creator',
    questionCount: row.question_count || 0,
    playCount: row.play_count || 0,
    updatedAt: String(row.updated_at || '').slice(0, 10),
  }));

  return {quizzes: mapped, totalCount: count ?? mapped.length, error: null};
}

export async function fetchQuizForEditor(quizId) {
  const client = getSupabaseClient();
  if (!client) {
    return {quiz: null, error: 'Supabase is not configured.'};
  }

  const {data: quiz, error: quizErr} = await client
    .from('quizzes')
    .select('id, owner_id, category_id, title, description, language, cover_image_url, visibility, status')
    .eq('id', quizId)
    .maybeSingle();

  if (quizErr || !quiz) {
    return {quiz: null, error: quizErr ? formatSupabaseError(quizErr) : 'Quiz not found or access denied.'};
  }

  const [questionsRes, keysRes] = await Promise.all([
    client
      .from('questions')
      .select('id, position, question_text, image_url, options, timer_seconds, points')
      .eq('quiz_id', quizId)
      .order('position', {ascending: true}),
    client
      .from('quiz_answer_keys')
      .select('question_id, correct_option_id, explanation')
      .eq('quiz_id', quizId),
  ]);

  if (questionsRes.error || keysRes.error) {
    return {
      quiz: null,
      error: formatSupabaseError(questionsRes.error || keysRes.error, 'Could not load quiz questions.'),
    };
  }

  const keyByQuestionId = new Map((keysRes.data || []).map((k) => [k.question_id, k]));
  const questions = (questionsRes.data || []).map((q) => {
    const key = keyByQuestionId.get(q.id);
    const options = Array.isArray(q.options) ? q.options : [];
    const correctIndex = Math.max(
      0,
      options.findIndex((o) => o?.id === key?.correct_option_id),
    );
    return {
      id: q.id,
      text: q.question_text,
      imageUrl: q.image_url || '',
      timerSeconds: Number(q.timer_seconds) || 20,
      points: Number(q.points) || 1000,
      explanation: key?.explanation || '',
      correctIndex,
      options: options.map((o) => String(o?.text || '')),
    };
  });

  return {
    quiz: {
      ...quiz,
      questions,
    },
    error: null,
  };
}

async function saveQuizViaRls(payload) {
  const client = getSupabaseClient();
  if (!client) {
    return {quiz: null, error: 'Supabase is not configured yet.'};
  }

  const {data: sessionData} = await client.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) {
    return {quiz: null, error: 'Please sign in before saving a quiz.'};
  }

  const normalizedPayload = {
    ...payload,
    visibility: payload?.visibility === 'private' ? 'private' : 'public',
  };
  const check = validateQuizInput(normalizedPayload);
  if (!check.valid) {
    return {quiz: null, error: check.errors[0] || 'Please fix quiz validation errors.'};
  }

  const {publicQuestions, answerKeys} = partitionQuestionsAndAnswerKeys(normalizedPayload.questions);
  const targetStatus = normalizedPayload.status === 'published' ? 'published' : 'draft';
  let quizId = normalizedPayload.quizId || '';

  if (quizId) {
    const {error: updateErr} = await client
      .from('quizzes')
      .update({
        title: String(payload.title || '').trim(),
        description: String(payload.description || '').trim(),
        category_id: payload.category_id || null,
        language: payload.language,
        cover_image_url: payload.cover_image_url || null,
        visibility: normalizedPayload.visibility,
        status: targetStatus,
      })
      .eq('id', quizId);

    if (updateErr) {
      return {quiz: null, error: formatSupabaseError(updateErr, 'Could not update quiz metadata.')};
    }

    const {error: delErr} = await client.from('questions').delete().eq('quiz_id', quizId);
    if (delErr) {
      return {quiz: null, error: formatSupabaseError(delErr, 'Could not update quiz questions.')};
    }
  } else {
    const {data: created, error: createErr} = await client
      .from('quizzes')
      .insert({
        owner_id: userId,
        title: String(payload.title || '').trim(),
        description: String(payload.description || '').trim(),
        category_id: payload.category_id || null,
        language: payload.language,
        cover_image_url: payload.cover_image_url || null,
        visibility: normalizedPayload.visibility,
        status: targetStatus,
      })
      .select('id')
      .single();

    if (createErr || !created) {
      return {quiz: null, error: formatSupabaseError(createErr, 'Could not create quiz.')};
    }
    quizId = created.id;
  }

  const questionRows = publicQuestions.map((q) => ({
    quiz_id: quizId,
    position: q.position,
    question_text: q.question_text,
    image_url: q.image_url,
    options: q.options,
    timer_seconds: q.timer_seconds,
    points: q.points,
  }));

  const {data: insertedQuestions, error: qErr} = await client
    .from('questions')
    .insert(questionRows)
    .select('id, position')
    .order('position', {ascending: true});

  if (qErr || !insertedQuestions || insertedQuestions.length !== publicQuestions.length) {
    return {quiz: null, error: formatSupabaseError(qErr, 'Could not save quiz questions.')};
  }

  const keyByPos = new Map(answerKeys.map((k) => [k.position, k]));
  const keyRows = insertedQuestions.map((row) => {
    const k = keyByPos.get(row.position);
    return {
      question_id: row.id,
      quiz_id: quizId,
      correct_option_id: k.correct_option_id,
      explanation: k.explanation,
    };
  });

  const {error: keyErr} = await client.from('quiz_answer_keys').insert(keyRows);
  if (keyErr) {
    return {quiz: null, error: formatSupabaseError(keyErr, 'Could not save isolated answer keys.')};
  }

  return {
    quiz: {
      id: quizId,
      title: String(payload.title || '').trim(),
      status: targetStatus,
      visibility: normalizedPayload.visibility,
      question_count: insertedQuestions.length,
    },
    error: null,
  };
}

async function setQuizStatusViaRls(quizId, action) {
  const client = getSupabaseClient();
  if (!client) return {quiz: null, error: 'Supabase is not configured yet.'};

  const nextStatus = action === 'publish' ? 'published' : action === 'unpublish' ? 'unpublished' : 'draft';

  if (action === 'publish') {
    const [qRes, kRes] = await Promise.all([
      client.from('questions').select('id').eq('quiz_id', quizId),
      client.from('quiz_answer_keys').select('question_id').eq('quiz_id', quizId),
    ]);
    if (qRes.error || !qRes.data || qRes.data.length < 1) {
      return {quiz: null, error: 'Cannot publish a quiz with zero questions.'};
    }
    if (kRes.error || !kRes.data || kRes.data.length !== qRes.data.length) {
      return {quiz: null, error: 'Every question must have a valid answer key before publishing.'};
    }
  }

  const {data: updated, error} = await client
    .from('quizzes')
    .update({status: nextStatus})
    .eq('id', quizId)
    .select('id, title, status, visibility')
    .single();

  if (error || !updated) {
    return {quiz: null, error: formatSupabaseError(error, 'Could not update quiz status.')};
  }
  return {quiz: updated, error: null};
}

export async function saveQuiz(payload) {
  if (!isSupabaseConfigured()) {
    return {quiz: null, error: 'Supabase is not configured yet.'};
  }
  const normalizedPayload = {
    ...payload,
    visibility: payload?.visibility === 'private' ? 'private' : 'public',
  };
  const {data, error, unreachable} = await invokeEdgeFunction('create-quiz', normalizedPayload);
  if (data?.quiz && !error) {
    return {quiz: data.quiz, error: null};
  }
  if (unreachable) {
    return saveQuizViaRls(normalizedPayload);
  }
  return {quiz: null, error};
}

export async function setQuizStatus(quizId, action = 'publish') {
  if (!isSupabaseConfigured()) {
    return {quiz: null, error: 'Supabase is not configured yet.'};
  }
  const {data, error, unreachable} = await invokeEdgeFunction('publish-quiz', {quizId, action});
  if (data?.quiz && !error) {
    return {quiz: data.quiz, error: null};
  }
  if (unreachable) {
    return setQuizStatusViaRls(quizId, action);
  }
  return {quiz: null, error};
}

export async function deleteQuiz(quizId) {
  const client = getSupabaseClient();
  if (!client) {
    return {error: 'Supabase is not configured yet.'};
  }
  const {error} = await client.from('quizzes').delete().eq('id', quizId);
  return {error: error ? formatSupabaseError(error, 'Could not delete quiz.') : null};
}
