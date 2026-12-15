import { createClient } from '@supabase/supabase-js';

export function getBearerToken(req) {
  const authHeader = req?.headers?.authorization || req?.headers?.Authorization || '';
  return String(authHeader).toLowerCase().startsWith('bearer ')
    ? String(authHeader).slice(7).trim()
    : '';
}

export function isLocalAdminBypassEnabled(env = process.env) {
  if (env.NODE_ENV === 'production') return false;
  return env.ALLOW_LOCAL_ADMIN_BYPASS === 'true';
}

export function isLocalBypassToken(token) {
  return Boolean(
    token &&
      (token.startsWith('local-admin-') ||
        token === 'superadmin-bypass-token' ||
        token === 'vrintex-admin-session-token' ||
        token.includes('admin-vrintex'))
  );
}

/**
 * Verifies an admin request for Supabase-backed endpoints and Vite extract routes.
 * Fails closed when Supabase configuration is absent or token verification fails.
 */
export async function verifySupabaseAdmin(req, env = process.env) {
  const token = getBearerToken(req);
  if (!token) {
    return { error: { status: 401, message: 'Unauthorized: Sesi admin tidak ditemukan.' } };
  }

  if (isLocalAdminBypassEnabled(env) && isLocalBypassToken(token)) {
    return { ok: true, user: { id: 'admin-vrintex-root', email: 'vrintex@loxer.app' } };
  }

  const supabaseUrl = env.VITE_SUPABASE_URL || '';
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !serviceRoleKey) {
    return { error: { status: 500, message: 'Server configuration missing' } };
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userData, error: userError } = await adminClient.auth.getUser(token);
  if (userError || !userData?.user) {
    return { error: { status: 401, message: 'Unauthorized: Token tidak valid.' } };
  }

  let { data: callerMeta, error: callerMetaError } = await adminClient
    .from('users_meta')
    .select('role, email, is_banned')
    .eq('id', userData.user.id)
    .maybeSingle();

  if (callerMetaError && /is_banned/i.test(callerMetaError.message || '')) {
    const fallback = await adminClient
      .from('users_meta')
      .select('role, email')
      .eq('id', userData.user.id)
      .maybeSingle();
    callerMeta = fallback.data;
    callerMetaError = fallback.error;
  }

  if (callerMetaError) {
    return { error: { status: 500, message: callerMetaError.message } };
  }

  if (callerMeta?.is_banned) {
    return {
      error: {
        status: 403,
        message: 'Forbidden: Akun admin telah dinonaktifkan.',
      },
    };
  }

  if (callerMeta?.role !== 'admin' && callerMeta?.role !== 'superadmin') {
    return {
      error: {
        status: 403,
        message: 'Forbidden: Hanya Admin atau Superadmin yang diizinkan mengakses fitur ini.',
      },
    };
  }

  return { ok: true, user: userData.user, meta: callerMeta, adminClient };
}
