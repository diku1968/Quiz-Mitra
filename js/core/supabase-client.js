import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

// Public browser credentials fallback for static GitHub Pages deployments (no build-time env injection).
// Only public anon/publishable keys belong here — NEVER place a service_role or sb_secret_ key in frontend code.
export const DEFAULT_SUPABASE_URL = 'https://osoimvmrzivjkmwplmuv.supabase.co';
export const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_xNCZz-Z1D9oC-cvR3iSXhA_nnzhMEHH';

let cachedClient = null;

function readEnvValue(key) {
  const viteVal = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env[key] : '';
  const winConfig = typeof window !== 'undefined' ? window.__QUIZMITRA_CONFIG__ : null;
  const winVal = winConfig && typeof winConfig[key] === 'string' ? winConfig[key] : '';
  return String(viteVal || winVal || '').trim();
}

export function isPlaceholder(value) {
  if (!value) return true;
  const trimmed = String(value).trim();
  const upper = trimmed.toUpperCase();
  const hasPlaceholderToken =
    upper.includes('YOUR_PROJECT_REF') ||
    upper.includes('YOUR_KEY_HERE') ||
    upper.includes('YOUR_SUPABASE') ||
    upper.includes('ANON_KEY_HERE') ||
    upper.includes('PASTE_YOUR_') ||
    upper.includes('PLACEHOLDER') ||
    upper.includes('MY_');
  if (hasPlaceholderToken) return true;
  if (trimmed.startsWith('sb_publishable_')) {
    return trimmed.length <= 'sb_publishable_'.length;
  }
  return false;
}

function isSecretKeyFormat(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return normalized.startsWith('sb_secret_') || normalized.includes('service_role');
}

function isLocalhostUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export function getSupabaseConfig() {
  const url = readEnvValue('VITE_SUPABASE_URL') || DEFAULT_SUPABASE_URL;
  const publishableKey = readEnvValue('VITE_SUPABASE_PUBLISHABLE_KEY') || DEFAULT_SUPABASE_PUBLISHABLE_KEY;
  const envSiteUrl = readEnvValue('VITE_SITE_URL').replace(/\/$/, '');
  const browserBaseUrl =
    typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? `${window.location.origin.replace(/\/$/, '')}${String(window.location.pathname || '').replace(/\/[^/]*$/, '')}`
      : '';

  // Prevent stale localhost URLs (e.g. localhost:5173) from breaking email confirmation links
  // when running on another local port (e.g. :3000), AI Studio preview, or GitHub Pages subpaths.
  const useBrowserOrigin =
    Boolean(browserBaseUrl) &&
    (!envSiteUrl || isPlaceholder(envSiteUrl) || (isLocalhostUrl(envSiteUrl) && envSiteUrl !== browserBaseUrl));

  const siteUrl = useBrowserOrigin ? browserBaseUrl : envSiteUrl || browserBaseUrl;
  return {url, publishableKey, siteUrl};
}

export function isSupabaseConfigured() {
  const {url, publishableKey} = getSupabaseConfig();
  if (isPlaceholder(url) || isPlaceholder(publishableKey)) {
    return false;
  }
  // Defense-in-depth: never allow a server-side secret key in the browser client.
  if (isSecretKeyFormat(publishableKey)) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export function getSupabaseClient() {
  if (!isSupabaseConfigured()) {
    return null;
  }
  if (!cachedClient) {
    const {url, publishableKey} = getSupabaseConfig();
    cachedClient = createClient(url, publishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
      realtime: {
        params: {
          eventsPerSecond: 5,
        },
      },
    });
  }
  return cachedClient;
}

export async function verifySupabaseConnection() {
  if (!isSupabaseConfigured()) {
    return {
      configured: false,
      connected: false,
      message: 'Supabase public environment variables are not configured yet.',
    };
  }
  const client = getSupabaseClient();
  if (!client) {
    return {configured: false, connected: false, message: 'Supabase client is unavailable.'};
  }
  try {
    const {error} = await client.from('categories').select('id', {count: 'exact', head: true}).limit(1);
    if (error) {
      return {
        configured: true,
        connected: false,
        message: formatSupabaseError(error, 'Could not verify Supabase connection.'),
      };
    }
    return {configured: true, connected: true, message: 'Connected to Supabase.'};
  } catch (err) {
    return {
      configured: true,
      connected: false,
      message: formatSupabaseError(err, 'Could not reach Supabase.'),
    };
  }
}

export function formatSupabaseError(error, fallback = 'Something went wrong. Please try again.') {
  if (!error) return fallback;
  const status = Number(error.status || error.code || 0);
  const rawMessage = String(error.message || '').trim();
  const lower = rawMessage.toLowerCase();

  if (status === 429 || lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'Free-tier request rate limit reached. Please wait a moment and try again.';
  }

  if (
    status === 503 ||
    status === 540 ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('project is paused')
  ) {
    return 'Unable to reach Supabase right now. Free-tier projects may pause after inactivity—check your connection or wake the project in the Supabase dashboard.';
  }

  if (lower.includes('invalid login credentials')) {
    return 'Incorrect email or password. Please check your credentials and try again.';
  }

  if (lower.includes('email not confirmed')) {
    return 'Please confirm your email address using the link sent to your inbox before signing in.';
  }

  if (lower.includes('user already registered')) {
    return 'An account with this email already exists. Try signing in or resetting your password.';
  }

  if (lower.includes('schema cache') || lower.includes('could not find the table') || lower.includes('relation "public.')) {
    return 'Your Supabase database tables have not been created yet. Run supabase/migrations/202611290001_initial_schema.sql and 202611290002_rls_and_storage.sql in your Supabase SQL Editor, then refresh this page.';
  }

  return rawMessage || fallback;
}
