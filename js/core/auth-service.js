import {CONFIG} from './config.js';
import {formatSupabaseError, getSupabaseClient, getSupabaseConfig, isSupabaseConfigured} from './supabase-client.js';

export function isSuperAdminEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return false;
  return (CONFIG.SUPERADMIN_EMAILS || []).some((allowed) => String(allowed).trim().toLowerCase() === normalized);
}

export function isAdminUser(user, profile) {
  return profile?.role === 'admin' || isSuperAdminEmail(user?.email);
}

export function isAuthAvailable() {
  return isSupabaseConfigured();
}

export async function getSession() {
  const client = getSupabaseClient();
  if (!client) return {session: null, error: null};
  const {data, error} = await client.auth.getSession();
  return {
    session: data?.session || null,
    error: error ? formatSupabaseError(error, 'Could not restore session.') : null,
  };
}

export async function completeAuthRedirectFromUrl() {
  const client = getSupabaseClient();
  if (!client || typeof window === 'undefined') {
    return {session: null, confirmedNeedsSignIn: false, error: null};
  }

  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const urlError = params.get('error_description') || params.get('error');

  if (urlError) {
    return {session: null, confirmedNeedsSignIn: false, error: formatSupabaseError({message: urlError})};
  }

  if (!code) {
    return {session: null, confirmedNeedsSignIn: false, error: null};
  }

  const cleanUrl = () => {
    try {
      const next = new URL(window.location.href);
      next.searchParams.delete('code');
      next.searchParams.delete('type');
      window.history.replaceState({}, document.title, `${next.pathname}${next.search}${next.hash}`);
    } catch {
      // Ignore history restrictions.
    }
  };

  // First check whether Supabase's detectSessionInUrl already completed the PKCE exchange.
  const existing = await client.auth.getSession();
  if (existing.data?.session) {
    cleanUrl();
    return {session: existing.data.session, confirmedNeedsSignIn: false, error: null};
  }

  const {data, error} = await client.auth.exchangeCodeForSession(code);
  cleanUrl();

  if (error) {
    const msg = String(error.message || '').toLowerCase();
    // If user opened the confirmation email in a different browser/tab, PKCE verifier won't exist
    // even though the email address is now verified on Supabase.
    if (msg.includes('code verifier') || msg.includes('pkce') || msg.includes('invalid flow state')) {
      return {session: null, confirmedNeedsSignIn: true, error: null};
    }
    return {session: null, confirmedNeedsSignIn: false, error: formatSupabaseError(error, 'Could not complete email verification.')};
  }

  return {session: data?.session || null, confirmedNeedsSignIn: false, error: null};
}

export async function getCurrentProfile() {
  const client = getSupabaseClient();
  if (!client) return {user: null, profile: null, error: null};

  const {data: sessionData, error: sessionErr} = await client.auth.getSession();
  if (sessionErr) {
    return {user: null, profile: null, error: formatSupabaseError(sessionErr)};
  }
  const user = sessionData?.session?.user || null;
  if (!user) {
    return {user: null, profile: null, error: null};
  }

  const {data: profile, error: profileErr} = await client
    .from('profiles')
    .select('id, display_name, avatar_url, preferred_language, role, is_active, created_at')
    .eq('id', user.id)
    .maybeSingle();

  const isSuper = isSuperAdminEmail(user?.email);
  if (profileErr) {
    if (isSuper) {
      return {
        user,
        profile: {
          id: user.id,
          display_name: user.user_metadata?.display_name || user.email?.split('@')[0] || 'Admin',
          avatar_url: '',
          preferred_language: user.user_metadata?.preferred_language || 'en',
          role: 'admin',
          is_active: true,
          isSuperAdmin: true,
        },
        error: null,
      };
    }
    return {user, profile: null, error: formatSupabaseError(profileErr, 'Could not load your profile.')};
  }

  const normalizedProfile = profile
    ? isSuper
      ? {...profile, role: 'admin', isSuperAdmin: true}
      : profile
    : isSuper
      ? {
          id: user.id,
          display_name: user.user_metadata?.display_name || user.email?.split('@')[0] || 'Admin',
          avatar_url: '',
          preferred_language: user.user_metadata?.preferred_language || 'en',
          role: 'admin',
          is_active: true,
          isSuperAdmin: true,
        }
      : null;

  return {user, profile: normalizedProfile, error: null};
}

export async function signUp({email, password, displayName, preferredLanguage = 'en'}) {
  const client = getSupabaseClient();
  if (!client) {
    return {data: null, error: 'Supabase project credentials are not configured yet.'};
  }
  const {siteUrl} = getSupabaseConfig();
  const {data, error} = await client.auth.signUp({
    email: email.trim(),
    password,
    options: {
      emailRedirectTo: `${siteUrl.replace(/\/$/, '')}/dashboard.html`,
      data: {
        display_name: displayName.trim(),
        preferred_language: ['en', 'hi', 'gu'].includes(preferredLanguage) ? preferredLanguage : 'en',
      },
    },
  });

  if (error) {
    return {data: null, error: formatSupabaseError(error, 'Unable to create account.')};
  }
  return {data, error: null};
}

export async function signIn({email, password}) {
  const client = getSupabaseClient();
  if (!client) {
    return {data: null, error: 'Supabase project credentials are not configured yet.'};
  }
  const {data, error} = await client.auth.signInWithPassword({
    email: email.trim(),
    password,
  });

  if (error) {
    return {data: null, error: formatSupabaseError(error, 'Unable to sign in.')};
  }
  return {data, error: null};
}

export async function signOut() {
  const client = getSupabaseClient();
  if (!client) return {error: null};
  const {error} = await client.auth.signOut();
  return {error: error ? formatSupabaseError(error, 'Unable to sign out.') : null};
}

export async function requestPasswordReset(email) {
  const client = getSupabaseClient();
  if (!client) {
    return {error: 'Supabase project credentials are not configured yet.'};
  }
  const {siteUrl} = getSupabaseConfig();
  const {error} = await client.auth.resetPasswordForEmail(email.trim(), {
    redirectTo: `${siteUrl.replace(/\/$/, '')}/login.html?mode=recovery`,
  });
  return {error: error ? formatSupabaseError(error, 'Unable to send password reset email.') : null};
}

export async function updatePassword(newPassword) {
  const client = getSupabaseClient();
  if (!client) {
    return {error: 'Supabase project credentials are not configured yet.'};
  }
  const {error} = await client.auth.updateUser({password: newPassword});
  return {error: error ? formatSupabaseError(error, 'Unable to update password.') : null};
}

export async function updateProfile({displayName, preferredLanguage, avatarUrl} = {}) {
  const client = getSupabaseClient();
  if (!client) {
    return {profile: null, error: 'Supabase project credentials are not configured yet.'};
  }
  const {data: sessionData} = await client.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) {
    return {profile: null, error: 'Please sign in to update your profile.'};
  }

  // Only safe user-editable columns are ever sent; DB trigger & RLS block role changes.
  const payload = {};
  if (typeof displayName === 'string' && displayName.trim().length >= 2) {
    payload.display_name = displayName.trim();
  }
  if (typeof preferredLanguage === 'string' && ['en', 'hi', 'gu'].includes(preferredLanguage)) {
    payload.preferred_language = preferredLanguage;
  }
  if (avatarUrl !== undefined) {
    payload.avatar_url = avatarUrl || null;
  }

  const {data, error} = await client
    .from('profiles')
    .update(payload)
    .eq('id', userId)
    .select('id, display_name, avatar_url, preferred_language, role, is_active')
    .single();

  if (error) {
    return {profile: null, error: formatSupabaseError(error, 'Unable to save profile changes.')};
  }
  return {profile: data, error: null};
}

export function subscribeAuthState(callback) {
  const client = getSupabaseClient();
  if (!client) {
    return () => {};
  }
  const {data} = client.auth.onAuthStateChange((event, session) => {
    callback(event, session);
  });
  return () => {
    data?.subscription?.unsubscribe();
  };
}
