import {formatSupabaseError, getSupabaseClient, isSupabaseConfigured} from './supabase-client.js';

async function invokeFn(name, body) {
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase is not configured yet.'};

  const {data, error} = await client.functions.invoke(name, {body});
  if (error) {
    let serverMsg = '';
    try {
      if (error.context && typeof error.context.json === 'function') {
        const errJson = await error.context.json();
        serverMsg = errJson?.error || '';
      }
    } catch {
      // Fall back to standard message.
    }
    return {data: null, error: serverMsg || formatSupabaseError(error, `Request to ${name} failed.`)};
  }
  if (data?.error) return {data: null, error: String(data.error)};
  return {data, error: null};
}

export async function fetchPublicCatalog({search = '', categoryId = 'all', language = 'all', page = 1, pageSize = 6}) {
  const client = getSupabaseClient();
  if (!client) return {quizzes: [], totalCount: 0, error: null};

  const from = Math.max(0, (page - 1) * pageSize);
  const to = from + pageSize - 1;

  let query = client
    .from('quizzes')
    .select(
      'id, title, description, language, cover_image_url, visibility, status, question_count, play_count, updated_at, category_id, categories(name), profiles(display_name)',
      {count: 'exact'},
    )
    .eq('status', 'published')
    .eq('visibility', 'public')
    .order('play_count', {ascending: false})
    .order('created_at', {ascending: false})
    .range(from, to);

  if (categoryId && categoryId !== 'all') {
    query = query.eq('category_id', categoryId);
  }
  if (language && language !== 'all') {
    query = query.eq('language', language);
  }
  const cleanSearch = search.trim().replace(/[%_,()]/g, ' ');
  if (cleanSearch) {
    query = query.or(`title.ilike.%${cleanSearch}%,description.ilike.%${cleanSearch}%`);
  }

  const {data, count, error} = await query;
  if (error) {
    return {quizzes: [], totalCount: 0, error: formatSupabaseError(error, 'Could not load public quizzes.')};
  }

  const quizzes = (data || []).map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description || '',
    category: row.categories?.name || 'General',
    categoryId: row.category_id,
    language: row.language,
    coverImage: row.cover_image_url || '',
    visibility: row.visibility,
    status: row.status,
    author: row.profiles?.display_name || 'Creator',
    questionCount: row.question_count || 0,
    playCount: row.play_count || 0,
    updatedAt: String(row.updated_at || '').slice(0, 10),
  }));

  return {quizzes, totalCount: count ?? quizzes.length, error: null};
}

/**
 * Downloads player-readable quiz and question content ONLY.
 * Answer keys are strictly isolated in quiz_answer_keys and never fetched here.
 */
export async function fetchPublicQuizForPlay(quizId) {
  const client = getSupabaseClient();
  if (!client) return {quiz: null, error: 'Supabase is not configured yet.'};

  const {data: quiz, error: quizErr} = await client
    .from('quizzes')
    .select('id, title, description, language, cover_image_url, visibility, status, question_count, categories(name)')
    .eq('id', quizId)
    .maybeSingle();

  if (quizErr || !quiz) {
    return {quiz: null, error: quizErr ? formatSupabaseError(quizErr) : 'Quiz not found or not accessible.'};
  }

  const {data: questions, error: qErr} = await client
    .from('questions')
    .select('id, position, question_text, image_url, options, timer_seconds, points')
    .eq('quiz_id', quizId)
    .order('position', {ascending: true});

  if (qErr || !questions || questions.length === 0) {
    return {quiz: null, error: qErr ? formatSupabaseError(qErr) : 'This quiz has no playable questions yet.'};
  }

  return {
    quiz: {
      id: quiz.id,
      title: quiz.title,
      description: quiz.description || '',
      category: quiz.categories?.name || 'General',
      language: quiz.language,
      questions: questions.map((q) => ({
        id: q.id,
        position: q.position,
        text: q.question_text,
        imageUrl: q.image_url || '',
        timerSeconds: Number(q.timer_seconds) || 20,
        points: Number(q.points) || 1000,
        options: Array.isArray(q.options) ? q.options : [],
      })),
    },
    error: null,
  };
}

export async function verifySelfPlayAnswer({quizId, questionId, selectedOptionId, responseTimeMs}) {
  if (!isSupabaseConfigured()) {
    return {result: null, error: 'Supabase is not configured.'};
  }
  const cleanMs = Math.max(0, Math.round(responseTimeMs || 0));
  const cleanOption = selectedOptionId || '';

  const {data, error} = await invokeFn('verify-selfplay-answer', {
    quizId,
    questionId,
    selectedOptionId: cleanOption,
    responseTimeMs: cleanMs,
  });
  if (data && !error) {
    return {result: data, error: null};
  }

  // Fallback to server-side PostgreSQL SECURITY DEFINER RPC (keeps quiz_answer_keys strictly isolated)
  const client = getSupabaseClient();
  if (client) {
    const {data: rpcData, error: rpcErr} = await client.rpc('verify_selfplay_answer_rpc', {
      p_quiz_id: quizId,
      p_question_id: questionId,
      p_selected_option_id: cleanOption,
      p_response_time_ms: cleanMs,
    });
    if (!rpcErr && rpcData) {
      return {result: rpcData, error: null};
    }
    if (rpcErr) {
      const lower = String(rpcErr.message || '').toLowerCase();
      if (lower.includes('could not find the function') || lower.includes('verify_selfplay_answer_rpc')) {
        return {
          result: null,
          error:
            'Answer verification service is not deployed yet. Run supabase/migrations/202611300002_rpc_and_player_avatars.sql in your Supabase SQL Editor (or deploy Edge Functions), then try again.',
        };
      }
      return {result: null, error: formatSupabaseError(rpcErr, 'Could not verify answer.')};
    }
  }

  return {result: null, error};
}

export async function finalizeSelfPlayResults({quizId, answers}) {
  if (!isSupabaseConfigured()) {
    return {summary: null, error: 'Supabase is not configured.'};
  }
  const {data, error} = await invokeFn('calculate-results', {
    mode: 'self_play',
    quizId,
    answers,
  });
  if (data && !error) {
    return {summary: data, error: null};
  }

  const client = getSupabaseClient();
  if (client) {
    const {data: rpcData, error: rpcErr} = await client.rpc('finalize_selfplay_results_rpc', {
      p_quiz_id: quizId,
      p_answers: answers || [],
    });
    if (!rpcErr && rpcData) {
      return {summary: rpcData, error: null};
    }
  }

  return {summary: null, error};
}

export async function submitContentReport({quizId, reason, details = ''}) {
  const client = getSupabaseClient();
  if (!client) return {error: 'Supabase is not configured.'};

  const {data: sessionData} = await client.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) {
    return {error: 'Please sign in to submit a report.'};
  }

  const {error} = await client.from('reports').insert({
    reporter_id: userId,
    quiz_id: quizId,
    reason: reason.trim().slice(0, 120),
    details: details.trim().slice(0, 1000),
    status: 'open',
  });

  return {error: error ? formatSupabaseError(error, 'Could not submit report.') : null};
}
