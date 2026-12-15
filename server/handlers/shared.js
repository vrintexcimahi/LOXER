import {
  queryOne,
  execute,
  verifyTokenLenient,
} from '../localDb.js';
import fs from 'node:fs';
import path from 'node:path';
import { SlidingWindowRateLimiter } from '../../services/resilienceService.js';

export const PUBLIC_UPLOADS_DIR = path.resolve(process.cwd(), 'public', 'uploads');

export const ROLE_CAPABILITIES = {
  seeker: { canApply: true, canBrowse: true, canPostJob: false, canReviewApplicants: false, canOfferServices: false, canAccessAdmin: false, canAccessGodMode: false },
  employer: { canApply: false, canBrowse: true, canPostJob: true, canReviewApplicants: true, canOfferServices: false, canAccessAdmin: false, canAccessGodMode: false },
  freelancer: { canApply: true, canBrowse: true, canPostJob: false, canReviewApplicants: false, canOfferServices: true, canAccessAdmin: false, canAccessGodMode: false },
  admin: { canApply: false, canBrowse: true, canPostJob: true, canReviewApplicants: true, canOfferServices: false, canAccessAdmin: true, canAccessGodMode: false },
  superadmin: { canApply: false, canBrowse: true, canPostJob: true, canReviewApplicants: true, canOfferServices: false, canAccessAdmin: true, canAccessGodMode: true },
};

export const LOGIN_ATTEMPTS = new Map(); // key: `${ip}::${email}` → { count, firstAt }
export const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 menit

export function checkLoginRateLimit(ip, email) {
  const key = `${ip}::${email.toLowerCase()}`;
  const now = Date.now();
  const entry = LOGIN_ATTEMPTS.get(key);
  if (!entry || now - entry.firstAt > LOGIN_WINDOW_MS) {
    LOGIN_ATTEMPTS.set(key, { count: 1, firstAt: now });
    return { blocked: false, remaining: LOGIN_MAX_ATTEMPTS - 1 };
  }
  entry.count += 1;
  const remaining = Math.max(0, LOGIN_MAX_ATTEMPTS - entry.count);
  if (entry.count > LOGIN_MAX_ATTEMPTS) {
    const retryAfterSec = Math.ceil((entry.firstAt + LOGIN_WINDOW_MS - now) / 1000);
    return { blocked: true, remaining: 0, retryAfterSec };
  }
  return { blocked: false, remaining };
}

export function resetLoginRateLimit(ip, email) {
  LOGIN_ATTEMPTS.delete(`${ip}::${email.toLowerCase()}`);
}

// Self-clean setiap 30 menit agar Map tidak menggelembung
const loginCleanTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of LOGIN_ATTEMPTS.entries()) {
    if (now - entry.firstAt > LOGIN_WINDOW_MS) LOGIN_ATTEMPTS.delete(key);
  }
}, 30 * 60 * 1000);
if (loginCleanTimer && loginCleanTimer.unref) loginCleanTimer.unref();

export const googleAuthRateLimiter = new SlidingWindowRateLimiter(30, 60 * 1000);

export const APPLICATION_STATUS_TRANSITIONS = {
  applied: new Set(['reviewed', 'shortlisted', 'interview_scheduled', 'rejected', 'expired']),
  reviewed: new Set(['shortlisted', 'interview_scheduled', 'rejected', 'expired']),
  shortlisted: new Set(['interview_scheduled', 'hired', 'rejected', 'expired']),
  interview_scheduled: new Set(['hired', 'rejected', 'expired']),
  rejected: new Set(['reviewed', 'shortlisted']), // can be reconsidered, cannot jump directly to hired
  expired: new Set(['applied', 'reviewed']),
  hired: new Set(['rejected']), // can only be cancelled
};

export function parseBearerToken(req) {
  const authHeader = req.headers['authorization'] || req.headers['Authorization'] || '';
  return authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
}

export function verifyUserToken(req) {
  try {
    const token = parseBearerToken(req);
    if (!token) return null;
    const decoded = verifyTokenLenient(token, 7 * 24 * 3600);
    if (decoded && (decoded.sub || decoded.id)) {
      const uid = decoded.sub || decoded.id;
      const meta = queryOne('SELECT role, is_banned FROM users_meta WHERE id = ?', [uid]);
      if (meta?.is_banned) {
        return null;
      }
      return {
        id: uid,
        email: decoded.email || '',
        role: meta?.role || decoded.role || 'seeker',
        user_metadata: decoded.user_metadata || {},
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function parseJsonBody(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let receivedBytes = 0;
    const chunks = [];
    let isTooLarge = false;

    req.on('data', (chunk) => {
      if (isTooLarge) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      receivedBytes += buf.length;
      if (receivedBytes > maxBytes) {
        isTooLarge = true;
        try { req.pause(); } catch {}
        const err = new Error(`Payload Too Large: Ukuran payload melebihi batas maksimal ${Math.round(maxBytes / (1024 * 1024))}MB.`);
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (isTooLarge) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

export function sendJson(res, statusCode, payload) {
  if (!res.headersSent) {
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (res.requestId && !res.getHeader('X-Request-ID')) {
      res.setHeader('X-Request-ID', res.requestId);
    }
  }
  res.end(JSON.stringify(payload));
}

export function isAllowedAdminEmail(email) {
  if (!email || typeof email !== 'string') return false;
  const norm = email.replace(/\\r|\\n|\r|\n/g, '').trim().toLowerCase();
  const defaultAdmin = (
    process.env.DEFAULT_ADMIN_EMAIL ||
    process.env.VITE_DEFAULT_ADMIN_EMAIL ||
    'vrintex'
  ).toLowerCase();
  return (
    norm === defaultAdmin ||
    norm === 'vrintex' ||
    norm === 'vrintex@loxer.app' ||
    norm === 'admin@loxer.app'
  );
}

let activeMiddlewareEnv = {};
export function setMiddlewareEnv(env = {}) {
  activeMiddlewareEnv = env || {};
}
export function getMiddlewareEnv() {
  return activeMiddlewareEnv;
}

export function verifyAdminRequest(req) {
  const token = parseBearerToken(req);
  if (!token) {
    return { ok: false, status: 401, message: 'Unauthorized: Sesi admin tidak ditemukan.' };
  }

  // 1. Support local admin bypass tokens ONLY outside production when not explicitly disabled,
  //    or in production ONLY when ALLOW_LOCAL_ADMIN_BYPASS === 'true' is explicitly configured.
  const explicitBypassEnv =
    process.env.ALLOW_LOCAL_ADMIN_BYPASS ?? activeMiddlewareEnv.ALLOW_LOCAL_ADMIN_BYPASS;
  const isProduction = process.env.NODE_ENV === 'production';
  const dbFileExists = fs.existsSync(path.resolve(process.cwd(), 'data', 'loxer.db'));
  const isLocalDb =
    process.env.VITE_USE_LOCAL_DB === 'true' ||
    process.env.USE_LOCAL_DB === 'true' ||
    activeMiddlewareEnv.VITE_USE_LOCAL_DB === 'true' ||
    dbFileExists;
  const allowLocalBypass =
    explicitBypassEnv === 'false'
      ? false
      : explicitBypassEnv === 'true'
        ? true
        : !isProduction && (isLocalDb || !process.env.NODE_ENV);

  if (
    allowLocalBypass &&
    (token.startsWith('local-admin-') ||
      token.startsWith('local-sim-token-admin') ||
      token === 'superadmin-bypass-token' ||
      token === 'preview-token' ||
      token.startsWith('preview-admin') ||
      token === 'vrintex-admin-session-token' ||
      token.includes('admin-vrintex') ||
      token.includes('vrintex-admin'))
  ) {
    const adminUser = queryOne(
      "SELECT um.id, um.email, um.role FROM users_meta um JOIN users u ON um.id = u.id WHERE um.role IN ('admin', 'superadmin') LIMIT 1"
    ) || queryOne(
      "SELECT id, email, role FROM users_meta WHERE role IN ('admin', 'superadmin') LIMIT 1"
    ) || queryOne(
      "SELECT id, email, 'admin' as role FROM users WHERE email IN ('vrintex', 'vrintex@loxer.app', 'admin@loxer.app') LIMIT 1"
    ) || {
      id: 'admin-vrintex-root',
      email: 'vrintex@loxer.app',
      role: 'superadmin',
    };
    return { ok: true, callerId: adminUser.id, callerMeta: adminUser, callerEmail: adminUser.email };
  }

  // 2. Cryptographic JWT verification with 7-day grace period for authentic server-signed admin tokens
  const tokenPayload = verifyTokenLenient(token, 7 * 24 * 3600);
  if (!tokenPayload) {
    return { ok: false, status: 401, message: 'Unauthorized: Token tidak valid atau sesi telah kedaluwarsa.' };
  }

  const callerId = tokenPayload.sub || tokenPayload.userId;
  const tokenEmail = (tokenPayload.email || '').trim().toLowerCase();
  const tokenRole = (tokenPayload.role || '').toLowerCase();

  // 2. Direct role check in verified JWT
  if (tokenRole === 'admin' || tokenRole === 'superadmin') {
    const callerMeta = callerId ? queryOne('SELECT role, email, is_banned FROM users_meta WHERE id = ?', [callerId]) : null;
    if (callerMeta?.is_banned) {
      return { ok: false, status: 403, message: 'Forbidden: Akun administrator telah disuspend.' };
    }
    if (callerMeta && callerMeta.role !== 'admin' && callerMeta.role !== 'superadmin' && !isAllowedAdminEmail(tokenEmail)) {
      return { ok: false, status: 403, message: 'Forbidden: Hak akses administrator telah dicabut.' };
    }
    return {
      ok: true,
      callerId: callerId || 'admin-vrintex-root',
      callerMeta: callerMeta || { role: tokenRole, email: tokenEmail || 'vrintex@loxer.app' },
      callerEmail: tokenEmail || callerMeta?.email || 'vrintex@loxer.app',
    };
  }

  // 3. Direct email check in verified JWT (exact configured admin emails only)
  if (isAllowedAdminEmail(tokenEmail)) {
    if (callerId) {
      const existing = queryOne('SELECT role, is_banned FROM users_meta WHERE id = ?', [callerId]);
      if (existing?.is_banned) {
        return { ok: false, status: 403, message: 'Forbidden: Akun administrator telah disuspend.' };
      }
      if (!existing) {
        try {
          execute('INSERT OR REPLACE INTO users_meta (id, email, role, created_at, is_banned) VALUES (?, ?, ?, ?, 0)', [
            callerId,
            tokenEmail,
            'admin',
            new Date().toISOString(),
          ]);
        } catch {
          // ignore
        }
      } else if (existing.role !== 'admin' && existing.role !== 'superadmin') {
        try {
          execute("UPDATE users_meta SET role = 'admin' WHERE id = ?", [callerId]);
        } catch {
          // ignore
        }
      }
    }
    return {
      ok: true,
      callerId: callerId || 'admin-vrintex-root',
      callerMeta: { role: 'superadmin', email: tokenEmail },
      callerEmail: tokenEmail,
    };
  }

  // 4. Database check by callerId
  if (callerId) {
    const callerMeta = queryOne('SELECT role, email, is_banned FROM users_meta WHERE id = ?', [callerId]);
    if (callerMeta?.is_banned) {
      return { ok: false, status: 403, message: 'Forbidden: Akun administrator telah disuspend.' };
    }
    if (callerMeta && (callerMeta.role === 'admin' || callerMeta.role === 'superadmin')) {
      return { ok: true, callerId, callerMeta, callerEmail: callerMeta.email || tokenEmail };
    }

    if (callerMeta && isAllowedAdminEmail(callerMeta.email)) {
      try {
        execute("UPDATE users_meta SET role = 'admin' WHERE id = ?", [callerId]);
      } catch {
        // ignore
      }
      return { ok: true, callerId, callerMeta: { role: 'admin', email: callerMeta.email }, callerEmail: callerMeta.email };
    }
  }

  // 5. Database check by token email
  if (tokenEmail) {
    const metaByEmail = queryOne('SELECT id, role, email, is_banned FROM users_meta WHERE LOWER(email) = ?', [tokenEmail]);
    if (metaByEmail?.is_banned) {
      return { ok: false, status: 403, message: 'Forbidden: Akun administrator telah disuspend.' };
    }
    if (metaByEmail && (metaByEmail.role === 'admin' || metaByEmail.role === 'superadmin')) {
      return { ok: true, callerId: metaByEmail.id, callerMeta: metaByEmail, callerEmail: metaByEmail.email };
    }
  }

  return { ok: false, status: 403, message: 'Forbidden: Hanya Admin atau Superadmin yang diizinkan.' };
}

export function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (cfIp) return String(cfIp).trim();

  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    const list = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    return String(list).split(',')[0].trim();
  }

  const realIp = req.headers['x-real-ip'];
  if (realIp) return String(realIp).trim();

  const socketIp = req.socket?.remoteAddress || '';
  if (socketIp === '::1' || socketIp === '::ffff:127.0.0.1') {
    return '127.0.0.1';
  }
  return socketIp;
}

export function maskIp(ip) {
  if (!ip || ip === '—') return '—';
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.xxx.xxx`;
  }
  if (ip.includes(':')) {
    const parts = ip.split(':');
    return `${parts.slice(0, 2).join(':')}:xxxx:xxxx`;
  }
  return ip;
}
