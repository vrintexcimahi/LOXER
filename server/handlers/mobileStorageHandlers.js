import {
  queryOne,
  execute,
  verifyToken,
} from '../localDb.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { uploadBase64, getStorageStats, deleteFile as deleteStorageFile } from '../storageService.js';
import {
  PUBLIC_UPLOADS_DIR,
  parseBearerToken,
  parseJsonBody,
  sendJson,
  verifyAdminRequest,
  verifyUserToken,
} from './shared.js';

export function handleMobileConfig(req, res) {
  const config = {
    web_url: process.env.VITE_APP_URL || "https://app.loxer.id",
    web_version: "2.7.2",
    maintenance: false,
    maintenance_message: "LOXER sedang melakukan peningkatan sistem untuk stabilitas dan keamanan yang lebih baik. Silakan coba kembali beberapa saat lagi.",
    minimum_android_version: "1.0.0",
    minimum_ios_version: "1.0.0",
    recommended_android_version: "1.2.0",
    recommended_ios_version: "1.2.0",
    force_native_update: false,
    update_url_android: "https://play.google.com/store/apps/details?id=id.web.loxer.app",
    update_url_ios: "https://apps.apple.com/app/id.web.loxer.app",
    allowed_hosts: [
      "app.loxer.id",
      "loxer.id",
      "loxer.web.id",
      "api.loxer.id",
      "dev-app.loxer.id",
      "staging-app.loxer.id",
      "localhost",
      "127.0.0.1"
    ],
    features: {
      biometric_auth: true,
      push_notifications: true,
      child_panel_routing: true,
      native_camera: true,
      file_download: true,
      safe_revalidation: true
    }
  };
  return sendJson(res, 200, config);
}

export async function handleMobileDevice(req, res) {
  try {
    const body = (req.body && typeof req.body === 'object') ? req.body : await parseJsonBody(req);
    const platform = String(body.platform || 'unknown').toLowerCase();
    const deviceId = String(body.device_id || body.deviceId || '').trim().slice(0, 128);
    const pushToken = String(body.push_token || body.pushToken || '').trim();
    const appVersion = String(body.app_version || body.appVersion || '1.0.0').slice(0, 32);
    let userId = null;

    // AUD-021: Verify token if user_id is claimed to prevent device spoofing
    const token = parseBearerToken(req);
    if (token) {
      const decoded = verifyToken(token);
      if (decoded && (decoded.sub || decoded.userId)) {
        const callerId = decoded.sub || decoded.userId;
        const u = queryOne('SELECT id FROM users WHERE id = ?', [callerId]);
        if (u && (!body.user_id || body.user_id === callerId)) {
          userId = callerId;
        }
      }
    }

    if (!deviceId) {
      return sendJson(res, 400, { error: { message: 'device_id wajib diisi' } });
    }

    try {
      const now = new Date().toISOString();
      const ip = req.socket?.remoteAddress || '127.0.0.1';
      const existing = queryOne('SELECT * FROM user_devices WHERE device_id = ?', [deviceId]);

      if (existing) {
        const nextUserId = userId || existing.user_id;
        execute(
          `UPDATE user_devices SET
             user_id = ?, platform = ?, os_version = ?, last_ip = ?, last_seen_at = ?, updated_at = ?
           WHERE device_id = ?`,
          [nextUserId, platform, appVersion, ip, now, now, deviceId]
        );
      } else {
        execute(
          `INSERT INTO user_devices (id, device_id, user_id, platform, os_version, last_ip, first_seen_at, last_seen_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [crypto.randomUUID(), deviceId, userId, platform, appVersion, ip, now, now, now]
        );
      }
    } catch (e) {
      console.warn('[handleMobileDevice] Storage warning:', e.message);
    }

    return sendJson(res, 200, {
      ok: true,
      registered: true,
      device_id: deviceId,
      platform,
      push_token_registered: Boolean(pushToken)
    });
  } catch (err) {
    return sendJson(res, 500, { error: { message: err.message || 'Gagal meregistrasi device' } });
  }
}

// ---------------------------------------------------------------------------
// Storage Endpoints & Static File Serving (Recommendation 4)
// ---------------------------------------------------------------------------
export function handleStaticUploads(req, res) {
  const rawUrl = req.url || '';
  if (rawUrl.includes('..') || rawUrl.includes('%2e') || rawUrl.includes('%2E')) {
    return sendJson(res, 403, { message: 'Akses ditolak.' });
  }

  const urlObj = new URL(req.url, 'http://localhost');
  let pathname = '';
  try {
    pathname = decodeURIComponent(urlObj.pathname);
  } catch {
    return sendJson(res, 400, { message: 'URL berkas tidak valid.' });
  }
  const relativePath = pathname.replace(/^\/uploads\//, '');

  // Guard: prevent directory traversal
  const uploadsRootWithSep = PUBLIC_UPLOADS_DIR.endsWith(path.sep)
    ? PUBLIC_UPLOADS_DIR
    : `${PUBLIC_UPLOADS_DIR}${path.sep}`;
  const safePath = path.resolve(PUBLIC_UPLOADS_DIR, relativePath);
  if (relativePath.includes('\0') || relativePath.includes('..') || !safePath.startsWith(uploadsRootWithSep)) {
    return sendJson(res, 403, { message: 'Akses ditolak.' });
  }

  if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
    return sendJson(res, 404, { message: 'Berkas tidak ditemukan.' });
  }

  const ext = path.extname(safePath).toLowerCase();
  const contentTypes = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.doc': 'application/msword',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.webm': 'video/webm',
    '.mp4': 'video/mp4',
    '.m4a': 'audio/mp4',
  };

  const contentType = contentTypes[ext] || 'application/octet-stream';
  const stat = fs.statSync(safePath);

  const isPoster = pathname.startsWith('/uploads/posters/');

  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', stat.size);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', isPoster ? 'no-cache, no-store, must-revalidate' : 'public, max-age=86400, stale-while-revalidate=604800');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  if (ext === '.svg') {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  }

  if (req.method === 'HEAD') {
    return res.end();
  }

  const stream = fs.createReadStream(safePath);
  stream.on('error', (err) => {
    console.error('[handleStaticUploads Stream Error]:', err.message);
    if (!res.headersSent) {
      sendJson(res, 500, { message: 'Gagal membaca berkas.' });
    }
  });
  stream.pipe(res);
}

export async function handleStorageUpload(req, res) {
  const adminCheck = verifyAdminRequest(req);
  const user = adminCheck.ok ? null : verifyUserToken(req);
  if (!adminCheck.ok && !user) {
    return sendJson(res, 401, { ok: false, message: 'Unauthorized: Autentikasi diperlukan untuk mengunggah berkas.' });
  }

  try {
    const body = await parseJsonBody(req);
    const { file, folder, filenamePrefix } = body || {};
    if (!file || typeof file !== 'string') {
      return sendJson(res, 400, { message: 'Data berkas (Data URI Base64) wajib diisi.' });
    }

    const result = await uploadBase64({
      dataUri: file,
      folder: folder || 'uploads',
      filenamePrefix: filenamePrefix || 'upload',
    });

    return sendJson(res, 200, {
      ok: true,
      message: 'Berkas berhasil diunggah ke media storage.',
      data: result,
    });
  } catch (err) {
    return sendJson(res, 400, { ok: false, message: err.message || 'Gagal mengunggah berkas.' });
  }
}

export function handleStorageStatus(req, res) {
  const stats = getStorageStats();
  return sendJson(res, 200, { ok: true, stats });
}

export async function handleStorageDelete(req, res) {
  const adminCheck = verifyAdminRequest(req);
  if (!adminCheck.ok) {
    return sendJson(res, adminCheck.status || 403, { message: adminCheck.message || 'Forbidden: Hanya administrator yang dapat menghapus berkas storage.' });
  }

  const body = await parseJsonBody(req);
  const fileUrl = body?.url;
  if (!fileUrl) return sendJson(res, 400, { message: 'URL berkas wajib diisi.' });

  const deleted = await deleteStorageFile(fileUrl);
  return sendJson(res, 200, {
    ok: deleted,
    message: deleted ? 'Berkas berhasil dihapus dari storage.' : 'Berkas tidak ditemukan atau gagal dihapus.',
  });
}
