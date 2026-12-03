import {getSupabaseClient, isSupabaseConfigured} from './supabase-client.js';

const GUEST_ID_STORAGE = 'qm_guest_id';
const LOCAL_LIKES_STORAGE = 'quizmitra_liked_quizzes';

export function getGuestId() {
  let guestId = '';
  try {
    guestId = localStorage.getItem(GUEST_ID_STORAGE) || '';
  } catch {
    guestId = '';
  }

  if (!guestId) {
    guestId = `guest_${Math.random().toString(36).substring(2, 9)}`;
    try {
      localStorage.setItem(GUEST_ID_STORAGE, guestId);
    } catch {
      // Ignore storage errors.
    }
  }
  return guestId;
}

export function getVisitorKey() {
  return getGuestId();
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

async function getCurrentAuthUser(client) {
  try {
    const {data} = await client.auth.getUser();
    return data?.user || null;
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

function isInvalidUuidErr(error) {
  const code = String(error?.code || '');
  const msg = String(error?.message || '').toLowerCase();
  return code === '22P02' || msg.includes('invalid input syntax for type uuid');
}

/**
 * Fetches which quiz IDs the current user (or guest browser) has liked from public.quiz_likes.
 * Falls back smoothly to localStorage if quiz_likes has not been migrated yet.
 */
export async function fetchUserLikedQuizIds(quizIds = []) {
  const localSet = loadLocalLikedQuizIds();
  if (!isSupabaseConfigured() || !Array.isArray(quizIds) || quizIds.length === 0) {
    return localSet;
  }

  const client = getSupabaseClient();
  if (!client) return localSet;

  const user = await getCurrentAuthUser(client);
  const guestId = getGuestId();
  const effectiveUserId = user?.id || guestId;

  let {data, error} = await client
    .from('quiz_likes')
    .select('quiz_id')
    .in('quiz_id', quizIds)
    .eq('user_id', effectiveUserId);

  if (error && !user?.id && isInvalidUuidErr(error)) {
    const fallback = await client
      .from('quiz_likes')
      .select('quiz_id')
      .in('quiz_id', quizIds)
      .is('user_id', null)
      .eq('visitor_key', guestId);
    data = fallback.data;
    error = fallback.error;
  }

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

  const user = await getCurrentAuthUser(client);
  const guestId = getGuestId();
  const effectiveUserId = user?.id || guestId;

  if (nextLiked) {
    let {error: insErr} = await client.from('quiz_likes').insert({
      quiz_id: quizId,
      user_id: effectiveUserId,
    });

    // Backward-compatible fallback if database quiz_likes.user_id column is strictly uuid + visitor_key
    if (insErr && !user?.id && isInvalidUuidErr(insErr)) {
      const retry = await client.from('quiz_likes').insert({
        quiz_id: quizId,
        user_id: null,
        visitor_key: guestId,
      });
      insErr = retry.error;
    }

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
    let {error: delErr} = await client
      .from('quiz_likes')
      .delete()
      .eq('quiz_id', quizId)
      .eq('user_id', effectiveUserId);

    if (delErr && !user?.id && isInvalidUuidErr(delErr)) {
      const retry = await client
        .from('quiz_likes')
        .delete()
        .eq('quiz_id', quizId)
        .is('user_id', null)
        .eq('visitor_key', guestId);
      delErr = retry.error;
    }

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
