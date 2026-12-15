import {
  queryOne,
  execute,
  hashPassword,
  verifyPassword,
  generateToken,
  verifyToken,
  createRefreshToken,
  rotateRefreshToken,
  revokeRefreshToken,
} from '../localDb.js';
import crypto from 'node:crypto';
import { accountLockoutManager } from '../../services/resilienceService.js';
import {
  ROLE_CAPABILITIES,
  LOGIN_ATTEMPTS,
  LOGIN_MAX_ATTEMPTS,
  checkLoginRateLimit,
  resetLoginRateLimit,
  googleAuthRateLimiter,
  parseBearerToken,
  parseJsonBody,
  sendJson,
  isAllowedAdminEmail,
  getClientIp,
} from './shared.js';

export async function handleSignUp(req, res) {
  const body = await parseJsonBody(req);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const metadata = body.options?.data || {};
  let role = String(metadata.role || 'seeker').toLowerCase();
  // Security AUD-001: Whitelist allowed public signup roles to prevent privilege escalation
  if (role !== 'employer' && role !== 'freelancer') {
    role = 'seeker';
  }
  const fullName = metadata.full_name || '';
  const phone = metadata.phone || '';

  if (!email || !password) {
    return sendJson(res, 400, { error: { message: 'Email dan password wajib diisi.' } });
  }

  if (isAllowedAdminEmail(email)) {
    return sendJson(res, 403, { error: { message: 'Email administrator tidak dapat didaftarkan melalui registrasi publik.' } });
  }

  const existing = queryOne('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) {
    return sendJson(res, 400, { error: { message: 'User sudah terdaftar.' } });
  }

  const userId = crypto.randomUUID();
  const passwordHash = hashPassword(password);
  const now = new Date().toISOString();

  execute('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)', [
    userId,
    email,
    passwordHash,
    now,
  ]);

  execute('INSERT INTO users_meta (id, email, role, created_at, is_banned) VALUES (?, ?, ?, ?, 0)', [
    userId,
    email,
    role,
    now,
  ]);

  if (role === 'seeker' || role === 'freelancer') {
    execute(
      'INSERT INTO seeker_profiles (id, user_id, full_name, phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [crypto.randomUUID(), userId, fullName, phone, now, now]
    );
  } else if (role === 'employer') {
    execute(
      'INSERT INTO companies (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [crypto.randomUUID(), userId, fullName || email.split('@')[0], now, now]
    );
  }

  const userObj = {
    id: userId,
    email,
    user_metadata: { role, full_name: fullName, phone },
    created_at: now,
  };

  const accessToken = generateToken({ sub: userId, email, role });
  let refreshToken = null;
  try {
    const rt = createRefreshToken(userId);
    refreshToken = rt.rawToken;
  } catch (err) {
    console.warn('[localAuth] Failed to create refresh token on signup:', err.message);
  }

  return sendJson(res, 200, {
    data: {
      user: userObj,
      session: {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: 'bearer',
        user: userObj,
      },
    },
    error: null,
  });
}

export async function handleSignIn(req, res) {
  const body = await parseJsonBody(req);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');

  if (!email || !password) {
    return sendJson(res, 400, { error: { message: 'Email dan password wajib diisi.' } });
  }

  // Account Lockout check (Adaptive Security)
  const lockoutCheck = accountLockoutManager.isLocked(email);
  if (lockoutCheck.locked) {
    return sendJson(res, 429, {
      error: {
        message: `Akun dikunci sementara karena terlalu banyak percobaan login gagal. Coba lagi dalam ${lockoutCheck.retryAfterSec} detik.`,
        code: 'ACCOUNT_LOCKED',
        retry_after: lockoutCheck.retryAfterSec,
      },
    });
  }

  // Brute-force rate limit check
  const ip = getClientIp(req);
  const rateCheck = checkLoginRateLimit(ip, email);
  if (rateCheck.blocked) {
    return sendJson(res, 429, {
      error: {
        message: `Terlalu banyak percobaan login. Coba lagi dalam ${rateCheck.retryAfterSec} detik.`,
        code: 'RATE_LIMIT_EXCEEDED',
        retry_after: rateCheck.retryAfterSec,
      },
    });
  }

  const explicitBootstrapPassword = process.env.ADMIN_INITIAL_PASSWORD || '';
  let user = queryOne('SELECT * FROM users WHERE email = ?', [email]);
  if (!user && (email === 'vrintex' || email === 'vrintex@loxer.app')) {
    user = queryOne('SELECT * FROM users WHERE email = ? OR email = ?', ['vrintex', 'vrintex@loxer.app']);
  }

  const isSuperAdminBootstrap =
    Boolean(explicitBootstrapPassword) &&
    (email === 'vrintex' || email === 'vrintex@loxer.app') &&
    password === explicitBootstrapPassword &&
    (!user || !user.password_hash);

  if (isSuperAdminBootstrap) {
    const adminId = user?.id || 'admin-vrintex-root';
    const hash = hashPassword(explicitBootstrapPassword);
    execute('INSERT OR REPLACE INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)', [
      adminId,
      'vrintex@loxer.app',
      hash,
      new Date().toISOString(),
    ]);
    execute('INSERT OR REPLACE INTO users_meta (id, email, role, created_at, is_banned) VALUES (?, ?, ?, ?, 0)', [
      adminId,
      'vrintex@loxer.app',
      'superadmin',
      new Date().toISOString(),
    ]);
    user = queryOne('SELECT * FROM users WHERE email = ?', ['vrintex@loxer.app']);
  }

  if (!user || !verifyPassword(password, user.password_hash)) {
    const lockoutState = accountLockoutManager.recordFailure(email);
    // Jangan reset counter saat gagal — counter sudah di-increment oleh checkLoginRateLimit
    return sendJson(res, 400, {
      error: {
        message: 'Email atau password salah.',
        remaining_attempts: Math.min(
          lockoutState.remainingAttempts,
          Math.max(0, LOGIN_MAX_ATTEMPTS - ((LOGIN_ATTEMPTS.get(`${getClientIp(req)}::${email}`)?.count) || 1))
        ),
      },
    });
  }

  // Login berhasil — reset counter & lockout
  resetLoginRateLimit(getClientIp(req), email);
  accountLockoutManager.recordSuccess(email);

  const meta = queryOne('SELECT * FROM users_meta WHERE id = ?', [user.id]);
  if (meta?.is_banned) {
    return sendJson(res, 403, { error: { message: 'Akun Anda telah disuspend oleh administrator.' } });
  }

  const role = meta?.role || 'seeker';
  const userObj = {
    id: user.id,
    email: user.email,
    user_metadata: { role },
    created_at: user.created_at,
  };

  const accessToken = generateToken({ sub: user.id, email: user.email, role });
  let refreshToken = null;
  try {
    const rt = createRefreshToken(user.id);
    refreshToken = rt.rawToken;
  } catch (err) {
    console.warn('[localAuth] Failed to create refresh token on signin:', err.message);
  }

  return sendJson(res, 200, {
    data: {
      user: userObj,
      session: {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: 'bearer',
        user: userObj,
      },
    },
    error: null,
  });
}

export async function handleRefreshToken(req, res) {
  const body = await parseJsonBody(req);
  const refreshToken = String(body.refresh_token || '').trim();

  if (!refreshToken) {
    return sendJson(res, 400, { error: { message: 'refresh_token wajib disertakan.' } });
  }

  const rotated = rotateRefreshToken(refreshToken);
  if (!rotated) {
    return sendJson(res, 401, {
      error: { message: 'Refresh token tidak valid, telah dicabut, atau telah kedaluwarsa.' },
    });
  }

  return sendJson(res, 200, {
    data: {
      access_token: rotated.accessToken,
      refresh_token: rotated.refreshToken,
      token_type: 'bearer',
      expires_at: rotated.expiresAt,
      user: rotated.user,
    },
    error: null,
  });
}

export async function handleRevokeToken(req, res) {
  const body = await parseJsonBody(req);
  const refreshToken = String(body.refresh_token || '').trim();
  if (refreshToken) {
    revokeRefreshToken(refreshToken);
  }
  return sendJson(res, 200, { success: true, error: null });
}

export async function handleGetUser(req, res) {
  const token = parseBearerToken(req);
  const decoded = verifyToken(token);

  if (!decoded) {
    return sendJson(res, 401, { error: { message: 'Token tidak valid atau telah kedaluwarsa.' } });
  }

  const user = queryOne('SELECT id, email, created_at FROM users WHERE id = ?', [decoded.sub]);
  if (!user) {
    return sendJson(res, 404, { error: { message: 'User tidak ditemukan.' } });
  }

  const meta = queryOne('SELECT * FROM users_meta WHERE id = ?', [user.id]);
  if (meta?.is_banned) {
    return sendJson(res, 403, { error: { message: 'Akun Anda telah disuspend oleh administrator.' } });
  }
  const userObj = {
    id: user.id,
    email: user.email,
    user_metadata: { role: meta?.role || 'seeker' },
    created_at: user.created_at,
  };

  return sendJson(res, 200, {
    data: { user: userObj },
    error: null,
  });
}

async function verifyGoogleOAuthToken({ idToken, accessToken }) {
  const expectedClientId = (process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || '').trim();

  if (idToken) {
    const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const info = await res.json();
    const emailVerified = info?.email_verified === true || info?.email_verified === 'true';
    if (!info?.email || !emailVerified) return null;
    if (expectedClientId && info.aud !== expectedClientId) return null;
    return {
      email: String(info.email).trim().toLowerCase(),
      name: String(info.name || '').trim(),
      picture: String(info.picture || '').trim(),
    };
  }

  if (accessToken) {
    const tiRes = await fetch(`https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(accessToken)}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!tiRes.ok) return null;
    const ti = await tiRes.json();
    if (Number(ti?.expires_in) <= 0) return null;
    if (expectedClientId && ti?.aud !== expectedClientId && ti?.azp !== expectedClientId) return null;

    const uiRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!uiRes.ok) return null;
    const ui = await uiRes.json();
    if (!ui?.email || ui?.email_verified === false) return null;
    return {
      email: String(ui.email).trim().toLowerCase(),
      name: String(ui.name || '').trim(),
      picture: String(ui.picture || '').trim(),
    };
  }

  return null;
}

export async function handleGoogleAuth(req, res) {
  const clientIp = getClientIp(req) || '127.0.0.1';
  const rateCheck = googleAuthRateLimiter.check(clientIp);
  if (!rateCheck.allowed) {
    return sendJson(res, 429, {
      error: {
        message: 'Terlalu banyak percobaan autentikasi Google. Batas 30 request per menit tercapai. Silakan coba sesaat lagi.',
        code: 'RATE_LIMIT_EXCEEDED',
        retry_after: rateCheck.retryAfterSec,
      },
    });
  }

  const body = await parseJsonBody(req);
  const idToken = String(body.id_token || body.idToken || body.credential || '').trim();
  const oauthAccessToken = String(body.access_token || body.accessToken || '').trim();
  if (!idToken && !oauthAccessToken) {
    return sendJson(res, 401, { error: { message: 'Token autentikasi Google terverifikasi wajib disertakan.' } });
  }

  let verifiedProfile = null;
  try {
    verifiedProfile = await verifyGoogleOAuthToken({ idToken, accessToken: oauthAccessToken });
  } catch {
    verifiedProfile = null;
  }

  if (!verifiedProfile?.email || !verifiedProfile.email.includes('@')) {
    return sendJson(res, 401, { error: { message: 'Token autentikasi Google tidak valid atau gagal diverifikasi.' } });
  }

  const email = verifiedProfile.email;
  if (isAllowedAdminEmail(email)) {
    return sendJson(res, 403, { error: { message: 'Akun administrator wajib masuk melalui portal login kata sandi.' } });
  }

  const fullName = verifiedProfile.name || String(body.fullName || body.name || '').trim();
  const phone = String(body.phone || '').trim();
  const requestedRole = body.role === 'employer' ? 'employer' : (body.role === 'freelancer' ? 'freelancer' : 'seeker');
  const avatarUrl = verifiedProfile.picture || String(body.avatarUrl || '').trim() || 'https://lh3.googleusercontent.com/a/default-user';

  let user = queryOne('SELECT * FROM users WHERE email = ?', [email]);
  const now = new Date().toISOString();
  let userId;

  if (!user) {
    userId = crypto.randomUUID();
    execute('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)', [
      userId,
      email,
      hashPassword(crypto.randomBytes(16).toString('hex')),
      now,
    ]);

    execute('INSERT INTO users_meta (id, email, role, created_at, is_banned) VALUES (?, ?, ?, ?, 0)', [
      userId,
      email,
      requestedRole,
      now,
    ]);

    const resolvedName = fullName || email.split('@')[0].replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    if (requestedRole === 'seeker' || requestedRole === 'freelancer') {
      execute(
        'INSERT INTO seeker_profiles (id, user_id, full_name, phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), userId, resolvedName, phone, now, now]
      );
    } else if (requestedRole === 'employer') {
      execute(
        'INSERT INTO companies (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        [crypto.randomUUID(), userId, resolvedName, now, now]
      );
    }
  } else {
    userId = user.id;
    const meta = queryOne('SELECT * FROM users_meta WHERE id = ?', [userId]);
    if (meta?.is_banned) {
      return sendJson(res, 403, { error: { message: 'Akun Anda telah disuspend oleh administrator.' } });
    }
    if (meta?.role === 'admin' || meta?.role === 'superadmin') {
      return sendJson(res, 403, { error: { message: 'Akun administrator wajib masuk melalui portal login kata sandi.' } });
    }
  }

  const meta = queryOne('SELECT * FROM users_meta WHERE id = ?', [userId]);
  const userRole = meta?.role || requestedRole;
  const userObj = {
    id: userId,
    email,
    user_metadata: {
      role: userRole,
      full_name: fullName,
      name: fullName,
      phone,
      avatar_url: avatarUrl,
      picture: avatarUrl,
      iss: 'https://accounts.google.com',
    },
    created_at: user ? user.created_at : now,
  };

  const accessToken = generateToken({ sub: userId, email, role: userRole });
  const refreshToken = createRefreshToken(userId);

  return sendJson(res, 200, {
    data: {
      user: userObj,
      session: {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: 'bearer',
        user: userObj,
      },
    },
    error: null,
  });
}

export function handleAuthCapabilities(req, res) {
  sendJson(res, 200, {
    configured: true,
    googleEnabled: true,
    emailAuthEnabled: true,
    phoneAuthEnabled: false,
    emailOtpEnabled: false,
    smsOtpEnabled: false,
    mailerAutoconfirm: true,
    smsProvider: '',
    probes: {
      emailOtp: { enabled: false },
      smsOtp: { enabled: false },
    },
    roleCapabilities: ROLE_CAPABILITIES,
    fetchedAt: new Date().toISOString(),
  });
}

export async function handleEnsureDefaultAdmin(req, res, env = {}) {
  const token = parseBearerToken(req);
  if (!token) return sendJson(res, 401, { message: 'Unauthorized' });

  const tokenPayload = verifyToken(token);
  const callerId = tokenPayload?.sub || tokenPayload?.userId;
  if (!callerId) return sendJson(res, 401, { message: 'Unauthorized' });
  const callerUser = queryOne('SELECT * FROM users WHERE id = ?', [callerId]);
  if (!callerUser) return sendJson(res, 401, { message: 'Unauthorized' });

  const email = (callerUser.email || '').trim().toLowerCase();
  const existingMeta = queryOne('SELECT * FROM users_meta WHERE id = ?', [callerId]);
  const defaultAdminEmail = (
    env.DEFAULT_ADMIN_EMAIL ||
    process.env.DEFAULT_ADMIN_EMAIL ||
    env.VITE_DEFAULT_ADMIN_EMAIL ||
    process.env.VITE_DEFAULT_ADMIN_EMAIL ||
    'admin@loxer.app'
  ).toLowerCase();

  if (existingMeta?.is_banned) {
    return sendJson(res, 403, { message: 'Forbidden: Akun telah disuspend.' });
  }

  if (email !== defaultAdminEmail && existingMeta?.role !== 'admin' && existingMeta?.role !== 'superadmin') {
    return sendJson(res, 403, { message: 'Forbidden' });
  }

  // Only the configured default admin email or an existing superadmin may hold superadmin;
  // regular admins must not self-escalate to superadmin.
  const targetRole =
    email === defaultAdminEmail || existingMeta?.role === 'superadmin' ? 'superadmin' : 'admin';

  if (existingMeta) {
    execute('UPDATE users_meta SET role = ?, email = ? WHERE id = ?', [targetRole, email, callerId]);
  } else {
    execute('INSERT INTO users_meta (id, email, role, created_at, is_banned) VALUES (?, ?, ?, ?, ?)', [
      callerId,
      email,
      targetRole,
      new Date().toISOString(),
      0,
    ]);
  }

  const updated = queryOne('SELECT * FROM users_meta WHERE id = ?', [callerId]);
  return sendJson(res, 200, { ok: true, meta: updated });
}
