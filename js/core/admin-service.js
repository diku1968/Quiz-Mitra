import {formatSupabaseError, getSupabaseClient, isSupabaseConfigured} from './supabase-client.js';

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
    return {data: null, error: serverMsg || formatSupabaseError(error, 'Admin operation failed.')};
  }
  if (data?.error) return {data: null, error: String(data.error)};
  return {data, error: null};
}
