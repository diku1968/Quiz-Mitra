import {createClient, type SupabaseClient} from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export function buildCorsHeaders(req: Request): Record<string, string> {
  const configuredSite = (Deno.env.get('SITE_URL') || '').trim().replace(/\/$/, '');
  const origin = req.headers.get('origin') || '';

  let allowedOrigin = configuredSite || 'http://localhost:3000';
  if (
    origin &&
    (origin === configuredSite ||
      origin.startsWith('http://localhost:') ||
      origin.startsWith('http://127.0.0.1:') ||
      origin.endsWith('.pages.dev') ||
      origin.endsWith('.run.app'))
  ) {
    allowedOrigin = origin;
  }

  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-player-token',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

export function jsonResponse(
  req: Request,
  body: Record<string, unknown>,
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...buildCorsHeaders(req),
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export function handleCorsPreflight(req: Request): Response | null {
  if (req.method === 'OPTIONS') {
    return new Response(null, {status: 204, headers: buildCorsHeaders(req)});
  }
  return null;
}

export function createAdminClient(): SupabaseClient {
  const url = (Deno.env.get('SUPABASE_URL') || '').trim();
  // Prefer new sb_secret_ key stored in Edge Function secret SUPABASE_SECRET_KEY, falling back to legacy platform secret if present.
  const secretKey = (
    Deno.env.get('SUPABASE_SECRET_KEY') ||
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
    ''
  ).trim();

  if (!url || !secretKey) {
    throw new Error('Server Supabase configuration is missing.');
  }

  return createClient(url, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export interface AuthContext {
  userId: string;
  email: string;
  role: 'user' | 'admin';
  displayName: string;
  isActive: boolean;
}

export async function requireAuthenticatedUser(
  req: Request,
  adminClient: SupabaseClient,
): Promise<{auth: AuthContext | null; errorResponse: Response | null}> {
  const authHeader = req.headers.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return {
      auth: null,
      errorResponse: jsonResponse(req, {error: 'Authentication required.'}, 401),
    };
  }

  const token = match[1].trim();
  const {data: userData, error: userErr} = await adminClient.auth.getUser(token);
  if (userErr || !userData?.user) {
    return {
      auth: null,
      errorResponse: jsonResponse(req, {error: 'Invalid or expired session token.'}, 401),
    };
  }

  const {data: profile, error: profileErr} = await adminClient
    .from('profiles')
    .select('id, display_name, role, is_active')
    .eq('id', userData.user.id)
    .maybeSingle();

  if (profileErr || !profile) {
    return {
      auth: null,
      errorResponse: jsonResponse(req, {error: 'User profile not found.'}, 403),
    };
  }

  if (!profile.is_active) {
    return {
      auth: null,
      errorResponse: jsonResponse(req, {error: 'This account is currently suspended.'}, 403),
    };
  }

  return {
    auth: {
      userId: userData.user.id,
      email: userData.user.email || '',
      role: profile.role === 'admin' ? 'admin' : 'user',
      displayName: profile.display_name,
      isActive: profile.is_active,
    },
    errorResponse: null,
  };
}

export async function enforceRateLimit(
  adminClient: SupabaseClient,
  bucketKey: string,
  maxRequests: number,
  windowSeconds: number,
): Promise<{allowed: boolean; retryAfterSeconds: number}> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - windowSeconds * 1000);

  const {data: existing} = await adminClient
    .from('rate_limits')
    .select('bucket_key, window_start, request_count')
    .eq('bucket_key', bucketKey)
    .maybeSingle();

  if (!existing || new Date(existing.window_start) < cutoff) {
    await adminClient.from('rate_limits').upsert(
      {
        bucket_key: bucketKey,
        window_start: now.toISOString(),
        request_count: 1,
      },
      {onConflict: 'bucket_key'},
    );
    return {allowed: true, retryAfterSeconds: 0};
  }

  if (existing.request_count >= maxRequests) {
    const windowEnd = new Date(existing.window_start).getTime() + windowSeconds * 1000;
    const retryAfterSeconds = Math.max(1, Math.ceil((windowEnd - now.getTime()) / 1000));
    return {allowed: false, retryAfterSeconds};
  }

  await adminClient
    .from('rate_limits')
    .update({request_count: existing.request_count + 1})
    .eq('bucket_key', bucketKey);

  return {allowed: true, retryAfterSeconds: 0};
}
