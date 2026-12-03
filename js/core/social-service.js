import {getSupabaseClient, isSupabaseConfigured} from './supabase-client.js';

const VISITOR_KEY_STORAGE = 'quizmitra_visitor_key';
const LOCAL_LIKES_STORAGE = 'quizmitra_liked_quizzes';

export function getVisitorKey() {
  try {
    const existing = localStorage.getItem(VISITOR_KEY_STORAGE);
    if (existing && existing.length >= 8) return existing;
  } catch {
    // Ignore storage errors.
  }

  let generated = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      generated = `v_${crypto.randomUUID().replace(/-/g, '')}`;
    }
  } catch {
    // Fallback below.
  }
  if (!generated) {
    generated = `v_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  }

  try {
    localStorage.setItem(VISITOR_KEY_STORAGE, generated);
  } catch {
    // Ignore storage errors.
  }
  return generated;
}

export function loadLocalLikedQuizIds() {
  try {
    const raw = localStorage.getItem(LOCAL_LIKES_STORAGE);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch {
    return new Set();
  }
}

function saveLocalLikedQuizIds(set) {
  try {
    localStorage.setItem(LOCAL_LIKES_STORAGE, JSON.stringify(Array.from(set)));
  } catch {
    // Ignore storage errors.
  }
}

async function getCurrentAuthUserId(client) {
  try {
    const {data} = await client.auth.getUser();
    return data?.user?.id || null;
  } catch {
    return null;
  }
}

function isMissingColumnErr(error, col) {
  const msg = String(error?.message || '').toLowerCase();
  const code = String(error?.code || '');
  return (
    msg.includes(col.toLowerCase()) &&
    (code === '42703' || code === 'PGRST204' || msg.includes('column') || msg.includes('schema cache'))
  );
}

/**
 * Fetches which quiz IDs the current user (or guest visitor) has liked from public.quiz_likes.
 * Falls back smoothly to localStorage if quiz_likes has not been migrated yet.
 */
export async function fetchUserLikedQuizIds(quizIds = []) {
  const localSet = loadLocalLikedQuizIds();
  if (!isSupabaseConfigured() || !Array.isArray(quizIds) || quizIds.length === 0) {
    return localSet;
  }

  const client = getSupabaseClient();
  if (!client) return localSet;

  const userId = await getCurrentAuthUserId(client);
  const visitorKey = getVisitorKey();

  let query = client.from('quiz_likes').select('quiz_id').in('quiz_id', quizIds);
  if (userId) {
    query = query.eq('user_id', userId);
  } else {
    query = query.is('user_id', null).eq('visitor_key', visitorKey);
  }

  const {data, error} = await query;
  if (error || !Array.isArray(data)) {
    return localSet;
  }

  const remoteSet = new Set(localSet);
  const idSet = new Set(quizIds.map(String));
  // Sync only for the queried slice
  for (const qid of idSet) {
    remoteSet.delete(qid);
  }
  for (const row of data) {
    if (row?.quiz_id) remoteSet.add(String(row.quiz_id));
  }
  saveLocalLikedQuizIds(remoteSet);
  return remoteSet;
}

/**
 * Toggles a quiz like directly in public.quiz_likes and updates quizzes.likes_count.
 * Works directly client-side for GitHub Pages compatibility (zero Edge Functions).
 */
export async function toggleQuizLike({quizId, currentlyLiked = false, currentLikesCount = 0}) {
  const localSet = loadLocalLikedQuizIds();
  const nextLiked = !currentlyLiked;
  const fallbackCount = Math.max(0, Number(currentLikesCount || 0) + (nextLiked ? 1 : -1));

  if (nextLiked) {
    localSet.add(String(quizId));
  } else {
    localSet.delete(String(quizId));
  }
  saveLocalLikedQuizIds(localSet);

  if (!isSupabaseConfigured() || !quizId) {
    return {liked: nextLiked, likesCount: fallbackCount, error: null};
  }

  const client = getSupabaseClient();
  if (!client) {
    return {liked: nextLiked, likesCount: fallbackCount, error: null};
  }

  const userId = await getCurrentAuthUserId(client);
  const visitorKey = getVisitorKey();

  if (nextLiked) {
    const insertPayload = userId
      ? {quiz_id: quizId, user_id: userId, visitor_key: ''}
      : {quiz_id: quizId, user_id: null, visitor_key: visitorKey};

    const {error: insErr} = await client.from('quiz_likes').insert(insertPayload);
    // Ignore 23505 duplicate like (already liked) and missing-table errors gracefully
    if (insErr && String(insErr.code || '') !== '23505') {
      const msg = String(insErr.message || '').toLowerCase();
      const missingTable =
        String(insErr.code || '') === '42P01' ||
        String(insErr.code || '') === 'PGRST205' ||
        msg.includes('could not find the table') ||
        msg.includes('does not exist');
      if (missingTable) {
        return {liked: nextLiked, likesCount: fallbackCount, error: null};
      }
      // Rollback local state on hard failure
      localSet.delete(String(quizId));
      saveLocalLikedQuizIds(localSet);
      return {liked: currentlyLiked, likesCount: Number(currentLikesCount || 0), error: insErr.message};
    }
  } else {
    let delQuery = client.from('quiz_likes').delete().eq('quiz_id', quizId);
    if (userId) {
      delQuery = delQuery.eq('user_id', userId);
    } else {
      delQuery = delQuery.is('user_id', null).eq('visitor_key', visitorKey);
    }
    const {error: delErr} = await delQuery;
    if (delErr) {
      const msg = String(delErr.message || '').toLowerCase();
      const missingTable =
        String(delErr.code || '') === '42P01' ||
        String(delErr.code || '') === 'PGRST205' ||
        msg.includes('could not find the table') ||
        msg.includes('does not exist');
      if (missingTable) {
        return {liked: nextLiked, likesCount: fallbackCount, error: null};
      }
      localSet.add(String(quizId));
      saveLocalLikedQuizIds(localSet);
      return {liked: currentlyLiked, likesCount: Number(currentLikesCount || 0), error: delErr.message};
    }
  }

  // Read authoritative count (updated by trigger or directly updated below)
  const {data: quizRow, error: readErr} = await client
    .from('quizzes')
    .select('likes_count')
    .eq('id', quizId)
    .maybeSingle();

  if (!readErr && quizRow && typeof quizRow.likes_count === 'number') {
    const dbCount = Number(quizRow.likes_count);
    // If no DB trigger synced likes_count yet, explicitly update quizzes.likes_count
    if (dbCount === Number(currentLikesCount || 0)) {
      const {data: updated} = await client
        .from('quizzes')
        .update({likes_count: fallbackCount})
        .eq('id', quizId)
        .select('likes_count')
        .maybeSingle();
      return {
        liked: nextLiked,
        likesCount: typeof updated?.likes_count === 'number' ? Number(updated.likes_count) : fallbackCount,
        error: null,
      };
    }
    return {liked: nextLiked, likesCount: dbCount, error: null};
  }

  return {liked: nextLiked, likesCount: fallbackCount, error: null};
}

/**
 * Directly increments plays_count / play_count on public.quizzes when a host launches
 * a live game or a solo player starts Self Play.
 */
export async function incrementQuizPlayCount(quizId) {
  if (!isSupabaseConfigured() || !quizId) return;
  const client = getSupabaseClient();
  if (!client) return;

  try {
    let {data: row, error} = await client
      .from('quizzes')
      .select('play_count, plays_count')
      .eq('id', quizId)
      .maybeSingle();

    if (error && isMissingColumnErr(error, 'plays_count')) {
      const fallback = await client
        .from('quizzes')
        .select('play_count')
        .eq('id', quizId)
        .maybeSingle();
      if (fallback.error || !fallback.data) return;
      const nextCount = Number(fallback.data.play_count || 0) + 1;
      await client.from('quizzes').update({play_count: nextCount}).eq('id', quizId);
      return;
    }

    if (error || !row) return;
    const current = Math.max(Number(row.play_count || 0), Number(row.plays_count || 0));
    const nextCount = current + 1;
    await client
      .from('quizzes')
      .update({play_count: nextCount, plays_count: nextCount})
      .eq('id', quizId);
  } catch {
    // Non-blocking analytics counter.
  }
}

/**
 * Directly increments participants_count on public.quizzes when a new player joins a live lobby.
 */
export async function incrementQuizParticipantCount(quizId) {
  if (!isSupabaseConfigured() || !quizId) return;
  const client = getSupabaseClient();
  if (!client) return;

  try {
    const {data: row, error} = await client
      .from('quizzes')
      .select('participants_count')
      .eq('id', quizId)
      .maybeSingle();

    if (error || !row) return;
    const nextCount = Number(row.participants_count || 0) + 1;
    await client
      .from('quizzes')
      .update({participants_count: nextCount})
      .eq('id', quizId);
  } catch {
    // Non-blocking analytics counter.
  }
}
