import {formatSupabaseError, getSupabaseClient, isSupabaseConfigured} from './supabase-client.js';

export async function fetchAdminDashboardViaRls() {
  if (!isSupabaseConfigured()) {
    return {data: null, error: 'Supabase is not configured yet.'};
  }
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase client is unavailable.'};

  const [usersRes, quizzesRes, categoriesRes, reportsRes, gamesRes, resultsRes] = await Promise.all([
    client.from('profiles').select('id, display_name, role, is_active, created_at').order('created_at', {ascending: false}).limit(100),
    client
      .from('quizzes')
      .select('id, title, status, visibility, language, created_at, profiles:owner_id(display_name), categories:category_id(name)')
      .order('created_at', {ascending: false})
      .limit(100),
    client.from('categories').select('id, name, slug, is_active').order('name', {ascending: true}),
    client
      .from('reports')
      .select('id, reason, status, created_at, quizzes:quiz_id(title), reporter:reporter_id(display_name)')
      .order('created_at', {ascending: false})
      .limit(50),
    client.from('live_games').select('id', {count: 'exact', head: true}),
    client.from('quiz_results').select('id', {count: 'exact', head: true}),
  ]);

  if (quizzesRes.error) {
    return {data: null, error: formatSupabaseError(quizzesRes.error, 'Unable to load admin data.')};
  }

  const quizzes = quizzesRes.data || [];
  const users = usersRes.data || [];
  const categories = categoriesRes.data || [];
  const reports = reportsRes.data || [];
  const publishedCount = quizzes.filter((q) => q.status === 'published').length;

  return {
    data: {
      stats: {
        totalUsers: users.length,
        publishedQuizzes: publishedCount,
        liveGamesHosted: Number(gamesRes.count || 0),
        quizAttempts: Number(resultsRes.count || 0),
      },
      quizzes,
      categories,
      users,
      reports,
      viaRlsFallback: true,
    },
    error: null,
  };
}

export async function callAdminModeration(payload) {
  if (!isSupabaseConfigured()) {
    return {data: null, error: 'Supabase is not configured yet.'};
  }
  const client = getSupabaseClient();
  if (!client) return {data: null, error: 'Supabase client is unavailable.'};

  const {data, error} = await client.functions.invoke('moderate-quiz', {body: payload});
  if (error) {
    let serverMsg = '';
    try {
      if (error.context && typeof error.context.json === 'function') {
        const errJson = await error.context.json();
        serverMsg = errJson?.error || '';
      }
    } catch {
      // Fallback.
    }
    if (payload?.action === 'get_dashboard') {
      const rlsResult = await fetchAdminDashboardViaRls();
      if (!rlsResult.error && rlsResult.data) {
        return rlsResult;
      }
    }
    return {data: null, error: serverMsg || formatSupabaseError(error, 'Admin operation failed.')};
  }
  if (data?.error) return {data: null, error: String(data.error)};
  return {data, error: null};
}
