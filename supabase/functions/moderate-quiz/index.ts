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

    // Strict server-side Admin verification
    if (auth.role !== 'admin') {
      return jsonResponse(req, {error: 'Administrator privileges required.'}, 403);
    }

    const rate = await enforceRateLimit(adminClient, `admin:${auth.userId}`, 60, 300);
    if (!rate.allowed) {
      return jsonResponse(req, {error: `Rate limit reached. Wait ${rate.retryAfterSeconds}s.`}, 429);
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse(req, {error: 'Invalid JSON request body.'}, 400);
    }

    const action = typeof body.action === 'string' ? body.action.trim() : '';

    // 1. Platform Overview Stats & Activity
    if (action === 'get_dashboard') {
      const [usersCount, pubQuizzesCount, liveGamesCount, attemptsCount, quizzesRes, categoriesRes, usersRes, reportsRes] =
        await Promise.all([
          adminClient.from('profiles').select('id', {count: 'exact', head: true}),
          adminClient.from('quizzes').select('id', {count: 'exact', head: true}).eq('status', 'published'),
          adminClient.from('live_games').select('id', {count: 'exact', head: true}),
          adminClient.from('quiz_results').select('id', {count: 'exact', head: true}),
          adminClient
            .from('quizzes')
            .select('id, title, status, visibility, language, moderation_note, updated_at, categories(name), profiles(display_name)')
            .order('updated_at', {ascending: false})
            .limit(40),
          adminClient
            .from('categories')
            .select('id, name, slug, description, sort_order, is_active')
            .order('sort_order', {ascending: true})
            .order('name', {ascending: true}),
          adminClient
            .from('profiles')
            .select('id, display_name, role, is_active, preferred_language, created_at')
            .order('created_at', {ascending: false})
            .limit(40),
          adminClient
            .from('reports')
            .select('id, reason, details, status, resolution_note, created_at, quizzes(title), reporter:profiles!reports_reporter_id_fkey(display_name)')
            .order('created_at', {ascending: false})
            .limit(40),
        ]);

      return jsonResponse(req, {
        stats: {
          totalUsers: usersCount.count || 0,
          publishedQuizzes: pubQuizzesCount.count || 0,
          liveGamesHosted: liveGamesCount.count || 0,
          quizAttempts: attemptsCount.count || 0,
        },
        quizzes: quizzesRes.data || [],
        categories: categoriesRes.data || [],
        users: usersRes.data || [],
        reports: reportsRes.data || [],
      });
    }

    // 2. Quiz Moderation: approve | reject | unpublish | delete
    if (['approve', 'reject', 'unpublish', 'delete_quiz'].includes(action)) {
      const quizId = body.quizId;
      if (!isValidUuid(quizId)) {
        return jsonResponse(req, {error: 'Valid quizId is required.'}, 400);
      }

      if (action === 'delete_quiz') {
        const {error} = await adminClient.from('quizzes').delete().eq('id', quizId);
        if (error) return jsonResponse(req, {error: 'Could not delete quiz.'}, 500);
        return jsonResponse(req, {ok: true, deletedQuizId: quizId});
      }

      const nextStatus = action === 'approve' ? 'published' : action === 'reject' ? 'rejected' : 'unpublished';
      const note = typeof body.note === 'string' ? body.note.trim().slice(0, 400) : '';

      const {data, error} = await adminClient
        .from('quizzes')
        .update({status: nextStatus, moderation_note: note})
        .eq('id', quizId)
        .select('id, title, status, moderation_note')
        .single();

      if (error || !data) {
        return jsonResponse(req, {error: 'Could not moderate quiz.'}, 500);
      }
      return jsonResponse(req, {ok: true, quiz: data});
    }

    // 3. Category Management
    if (action === 'create_category') {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const description = typeof body.description === 'string' ? body.description.trim().slice(0, 300) : '';
      if (name.length < 2 || name.length > 60) {
        return jsonResponse(req, {error: 'Category name must be 2–60 characters.'}, 400);
      }
      const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      if (!slug) {
        return jsonResponse(req, {error: 'Category name must include alphanumeric characters for slug.'}, 400);
      }

      const {data, error} = await adminClient
        .from('categories')
        .insert({name, slug, description, is_active: true})
        .select('id, name, slug, is_active')
        .single();

      if (error) {
        return jsonResponse(req, {error: 'Category name or slug already exists.'}, 409);
      }
      return jsonResponse(req, {ok: true, category: data}, 201);
    }

    if (action === 'toggle_category') {
      const categoryId = body.categoryId;
      const isActive = Boolean(body.isActive);
      if (!isValidUuid(categoryId)) {
        return jsonResponse(req, {error: 'Valid categoryId is required.'}, 400);
      }
      const {data, error} = await adminClient
        .from('categories')
        .update({is_active: isActive})
        .eq('id', categoryId)
        .select('id, name, is_active')
        .single();
      if (error || !data) {
        return jsonResponse(req, {error: 'Could not update category.'}, 500);
      }
      return jsonResponse(req, {ok: true, category: data});
    }

    // 4. User Management (Suspend / Reactivate — never allow self-suspension or browser role abuse)
    if (action === 'toggle_user_active') {
      const targetUserId = body.userId;
      const isActive = Boolean(body.isActive);
      if (!isValidUuid(targetUserId)) {
        return jsonResponse(req, {error: 'Valid userId is required.'}, 400);
      }
      if (targetUserId === auth.userId) {
        return jsonResponse(req, {error: 'You cannot suspend your own Admin account.'}, 400);
      }

      const {data, error} = await adminClient
        .from('profiles')
        .update({is_active: isActive})
        .eq('id', targetUserId)
        .select('id, display_name, role, is_active')
        .single();

      if (error || !data) {
        return jsonResponse(req, {error: 'Could not update user account status.'}, 500);
      }
      return jsonResponse(req, {ok: true, user: data});
    }

    // 5. Report Review
    if (action === 'update_report') {
      const reportId = body.reportId;
      const status = typeof body.status === 'string' ? body.status.trim() : '';
      const resolutionNote = typeof body.resolutionNote === 'string' ? body.resolutionNote.trim().slice(0, 500) : '';

      if (!isValidUuid(reportId) || !['reviewing', 'resolved', 'dismissed'].includes(status)) {
        return jsonResponse(req, {error: 'Valid reportId and status are required.'}, 400);
      }

      const {data, error} = await adminClient
        .from('reports')
        .update({status, resolution_note: resolutionNote, reviewed_by: auth.userId})
        .eq('id', reportId)
        .select('id, status, resolution_note')
        .single();

      if (error || !data) {
        return jsonResponse(req, {error: 'Could not update report.'}, 500);
      }
      return jsonResponse(req, {ok: true, report: data});
    }

    return jsonResponse(req, {error: 'Unsupported admin moderation action.'}, 400);
  } catch {
    return jsonResponse(req, {error: 'Unexpected error in admin moderation service.'}, 500);
  }
});
