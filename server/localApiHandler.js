import {
  getLocalDb,
  queryOne,
  queryAll,
  execute,
  verifyToken,
  revokeRefreshToken,
} from './localDb.js';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ROLE_CAPABILITIES,
  parseBearerToken,
  parseJsonBody,
  sendJson,
  setMiddlewareEnv,
  verifyAdminRequest,
  getClientIp,
  maskIp,
} from './handlers/shared.js';
import {
  handleGetMyDocuments,
  handleUploadMyDocument,
  handleGetMyDocumentDetail,
  handleGetMyDocumentContent,
  handleDeleteMyDocument,
  handleMyDocumentOcr,
  handleSyncMyDocumentProfile,
  handleGetAdminDocumentVerifications,
  handleGetAdminDocumentDetail,
  handleGetAdminDocumentContent,
  handleAdminApproveDocument,
  handleAdminRequestCorrection,
  handleAdminDocumentOcr,
  handleAdminSyncDocumentProfile,
} from './handlers/documentHandlers.js';
import {
  handleSignUp,
  handleSignIn,
  handleRefreshToken,
  handleRevokeToken,
  handleGetUser,
  handleGoogleAuth,
  handleAuthCapabilities,
  handleEnsureDefaultAdmin,
} from './handlers/authHandlers.js';
import {
  handleDbQuery,
} from './handlers/dbQueryHandlers.js';
import {
  handleAdminUsers,
  handleAdminAuditLog,
  handleApplicationStatusNotification,
  handleDeviceRegister,
  handleUserDevices,
  handleUserDeviceRevoke,
  handleUserPreferences,
  handleAdminUserData,
  handleAdminDevices,
  handleAdminUserDetail,
  handleAdminDeviceRevoke,
  handleGenerateAnalyticsSnapshot,
  handleAuditLogsStats,
  handleAuditLogsArchive,
} from './handlers/adminUsersDevicesHandlers.js';
import {
  handleMobileConfig,
  handleMobileDevice,
  handleStaticUploads,
  handleStorageUpload,
  handleStorageStatus,
  handleStorageDelete,
} from './handlers/mobileStorageHandlers.js';
import {
  handleCreateInterviewSession,
  handleGetInterviewSession,
  handleRecordInterviewTurn,
  handleEvaluateInterview,
  handleListInterviewHistory,
  handleInterviewVoiceTts,
  handleInterviewVoiceStt,
  handleInterviewRtcOffer,
  handleInterviewRtcCandidate,
  handleInterviewInterruptHandler,
  handleInterviewAiRespondTurn,
} from './handlers/interviewHandlers.js';
import {
  handleVoidStaleApplications,
  handleAdminListSnapshots,
  handleAdminCreateSnapshot,
  handleAdminDownloadSnapshot,
  handleAdminRestoreSnapshot,
  handleAdminOptimizeDb,
  handleExtendJobListing,
} from './handlers/backupMaintenanceHandlers.js';
import {
  handleAdminSmartJobExtract,
  handleAdminPublishSmartJob,
  handleAdminSmartCvExtract,
  handleAdminPublishSmartCv,
} from './handlers/smartExtractHandlers.js';
import {
  handleGetSystemSettings,
  handleSaveSystemSettings,
  handleGetSystemSettingsHistory,
  handleRollbackSystemSettings,
} from './handlers/systemSettingsHandlers.js';
import {
  handleAdminAiEnhancePhoto,
  handleAdminTalentsAutoArchiveNoPhoto,
  handleAdminTalentsToggleArchive,
  handleAdminTalentsBulkArchive,
  handleAdminTalentsBulkDelete,
  handleAdminTalentsDelete,
} from './handlers/talentHandlers.js';

export { ROLE_CAPABILITIES } from './handlers/shared.js';

async function handleTrafficTrack(req, res) {
  try {
    const ip = String(req.headers['cf-connecting-ip'] || '').trim() || getClientIp(req) || '127.0.0.1';
    const body = await parseJsonBody(req);
    if (!body || typeof body !== 'object') {
      return sendJson(res, 400, { ok: false, message: 'Invalid payload' });
    }

    const visitorId = String(body.visitor_id || body.visitorId || crypto.randomUUID()).slice(0, 100);
    const sessionId = String(body.session_id || body.sessionId || crypto.randomUUID()).slice(0, 100);
    const path = String(body.path || '/').slice(0, 255);
    const pageTitle = body.page_title ? String(body.page_title).slice(0, 255) : null;
    const referrer = body.referrer ? String(body.referrer).slice(0, 500) : null;
    const deviceType = body.device_type ? String(body.device_type).slice(0, 32) : 'desktop';
    const browser = body.browser ? String(body.browser).slice(0, 64) : null;
    const os = body.os ? String(body.os).slice(0, 64) : null;
    const screenRes = body.screen_res ? String(body.screen_res).slice(0, 32) : null;
    const durationSeconds = Math.max(0, parseInt(body.duration_seconds || '0', 10) || 0);
    const isHeartbeat = body.is_heartbeat === true;
    const logId = body.log_id || null;

    // Detect user authentication from token or body
    let userId = null;
    let userEmail = null;
    let userRole = 'guest';

    const token = parseBearerToken(req);
    if (token) {
      const decoded = verifyToken(token);
      if (decoded) {
        userId = decoded.sub || decoded.userId || null;
        userEmail = decoded.email || null;
        userRole = decoded.role || 'seeker';
      }
    }

    const now = new Date().toISOString();

    // If it's a heartbeat update for existing logId + matching visitor_id or active session+path+visitor_id
    if (isHeartbeat && logId) {
      execute(
        `UPDATE web_traffic_logs 
         SET duration_seconds = ?,
             user_id = COALESCE(?, user_id),
             user_email = COALESCE(?, user_email),
             user_role = CASE WHEN ? IS NOT NULL THEN ? ELSE user_role END
         WHERE id = ? AND visitor_id = ?`,
        [durationSeconds, userId, userEmail, userId, userRole, logId, visitorId]
      );
      return sendJson(res, 200, { ok: true, log_id: logId, visitor_id: visitorId, session_id: sessionId });
    }

    if (isHeartbeat && !logId) {
      const recentLog = queryOne(
        `SELECT id FROM web_traffic_logs 
         WHERE session_id = ? AND path = ? AND visitor_id = ? AND created_at >= datetime('now', '-30 minutes')
         ORDER BY created_at DESC LIMIT 1`,
        [sessionId, path, visitorId]
      );
      if (recentLog) {
        execute(
          `UPDATE web_traffic_logs 
           SET duration_seconds = ?,
               user_id = COALESCE(?, user_id),
               user_email = COALESCE(?, user_email),
               user_role = CASE WHEN ? IS NOT NULL THEN ? ELSE user_role END
           WHERE id = ?`,
          [durationSeconds, userId, userEmail, userId, userRole, recentLog.id]
        );
        return sendJson(res, 200, { ok: true, log_id: recentLog.id, visitor_id: visitorId, session_id: sessionId });
      }
    }

    // Otherwise, create a new web_traffic_log row
    const newLogId = crypto.randomUUID();
    const rawCfCity = req.headers['cf-ipcity'] ? String(req.headers['cf-ipcity']) : null;
    let cfCity = rawCfCity;
    if (rawCfCity) {
      try {
        cfCity = decodeURIComponent(rawCfCity);
      } catch {
        cfCity = rawCfCity;
      }
    }
    const cfCountry = req.headers['cf-ipcountry'] ? String(req.headers['cf-ipcountry']) : null;
    const detectedCity = body.city || cfCity || req.headers['x-vercel-ip-city'] || null;
    const detectedCountry = body.country || cfCountry || req.headers['x-vercel-ip-country'] || 'ID';

    const metadata = JSON.stringify({
      utm_source: body.utm_source || null,
      utm_medium: body.utm_medium || null,
      utm_campaign: body.utm_campaign || null,
      is_guest: !userId,
      city: detectedCity,
      country: detectedCountry,
      network: body.network || null,
      language: body.language || null,
      timezone: body.timezone || null,
      pixel_ratio: body.pixel_ratio || null,
    });

    execute(
      `INSERT INTO web_traffic_logs (
        id, visitor_id, session_id, user_id, user_email, user_role,
        path, page_title, referrer, device_type, browser, os,
        screen_res, ip_address, city, duration_seconds, metadata, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newLogId,
        visitorId,
        sessionId,
        userId,
        userEmail,
        userRole,
        path,
        pageTitle,
        referrer,
        deviceType,
        browser,
        os,
        screenRes,
        ip,
        detectedCity,
        durationSeconds,
        metadata,
        now,
      ]
    );

    return sendJson(res, 200, {
      ok: true,
      log_id: newLogId,
      visitor_id: visitorId,
      session_id: sessionId,
    });
  } catch (err) {
    console.error('[handleTrafficTrack Error]:', err.message);
    return sendJson(res, 500, { ok: false, error: err.message });
  }
}

async function handleTrafficStats(req, res) {
  const adminCheck = verifyAdminRequest(req);
  if (!adminCheck.ok) {
    return sendJson(res, adminCheck.status || 401, { message: adminCheck.message || 'Unauthorized' });
  }

  try {
    const urlObj = new URL(req.url, 'http://localhost');
    const filter = urlObj.searchParams.get('filter') || 'all'; // 'all', 'guest', 'registered'
    const search = (urlObj.searchParams.get('search') || '').trim().toLowerCase();
    const page = Math.max(1, parseInt(urlObj.searchParams.get('page') || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(5, parseInt(urlObj.searchParams.get('page_size') || '25', 10) || 25));
    const offset = (page - 1) * pageSize;

    // 1. Core Summary Metrics
    const totalPvRow = queryOne('SELECT COUNT(*) as c FROM web_traffic_logs');
    const totalUvRow = queryOne('SELECT COUNT(DISTINCT visitor_id) as c FROM web_traffic_logs');
    const guestUvRow = queryOne("SELECT COUNT(DISTINCT visitor_id) as c FROM web_traffic_logs WHERE user_role = 'guest' OR user_id IS NULL");
    const registeredUvRow = queryOne("SELECT COUNT(DISTINCT visitor_id) as c FROM web_traffic_logs WHERE user_role != 'guest' AND user_id IS NOT NULL");

    // Online Now (last 5 minutes or active heartbeat within 5 minutes)
    const onlineCond = "(created_at >= datetime('now', '-5 minutes') OR datetime(created_at, '+' || duration_seconds || ' seconds') >= datetime('now', '-5 minutes'))";
    const onlineTotalRow = queryOne(
      `SELECT COUNT(DISTINCT visitor_id) as c FROM web_traffic_logs WHERE ${onlineCond}`
    );
    const onlineGuestsRow = queryOne(
      `SELECT COUNT(DISTINCT visitor_id) as c FROM web_traffic_logs WHERE (user_role = 'guest' OR user_id IS NULL) AND ${onlineCond}`
    );
    const onlineRegisteredRow = queryOne(
      `SELECT COUNT(DISTINCT visitor_id) as c FROM web_traffic_logs WHERE user_role != 'guest' AND user_id IS NOT NULL AND ${onlineCond}`
    );

    // Today Metrics
    const todayPvRow = queryOne("SELECT COUNT(*) as c FROM web_traffic_logs WHERE DATE(created_at) = DATE('now')");
    const todayUvRow = queryOne("SELECT COUNT(DISTINCT visitor_id) as c FROM web_traffic_logs WHERE DATE(created_at) = DATE('now')");
    const todayGuestsRow = queryOne("SELECT COUNT(DISTINCT visitor_id) as c FROM web_traffic_logs WHERE DATE(created_at) = DATE('now') AND (user_role = 'guest' OR user_id IS NULL)");

    // 2. Traffic Growth Trend (Last 14 Days)
    const trendRows = queryAll(`
      SELECT 
        DATE(created_at) as date,
        COUNT(*) as pv,
        COUNT(DISTINCT visitor_id) as uv,
        COUNT(DISTINCT CASE WHEN user_role = 'guest' OR user_id IS NULL THEN visitor_id END) as guest_uv,
        COUNT(DISTINCT CASE WHEN user_role != 'guest' AND user_id IS NOT NULL THEN visitor_id END) as registered_uv
      FROM web_traffic_logs
      WHERE created_at >= datetime('now', '-14 days')
      GROUP BY DATE(created_at)
      ORDER BY date ASC
    `);

    // 3. Top Pages
    const topPages = queryAll(`
      SELECT 
        path,
        MAX(page_title) as title,
        COUNT(*) as views,
        COUNT(DISTINCT visitor_id) as unique_visitors,
        ROUND(AVG(duration_seconds), 1) as avg_duration
      FROM web_traffic_logs
      GROUP BY path
      ORDER BY views DESC
      LIMIT 10
    `);

    // 4. Device Breakdown
    const deviceStats = queryAll(`
      SELECT 
        COALESCE(device_type, 'unknown') as device,
        COUNT(*) as count
      FROM web_traffic_logs
      GROUP BY device_type
      ORDER BY count DESC
    `);

    // 5. Operating System Breakdown
    const osStats = queryAll(`
      SELECT 
        COALESCE(os, 'Lainnya') as os_name,
        COUNT(*) as count
      FROM web_traffic_logs
      GROUP BY os
      ORDER BY count DESC
      LIMIT 6
    `);

    // 6. Browser Breakdown
    const browserStats = queryAll(`
      SELECT 
        COALESCE(browser, 'Lainnya') as browser_name,
        COUNT(*) as count
      FROM web_traffic_logs
      GROUP BY browser
      ORDER BY count DESC
      LIMIT 6
    `);

    // 7. Paginated Visitor Log Table
    const conditions = [];
    const params = [];

    if (filter === 'guest') {
      conditions.push("(user_role = 'guest' OR user_id IS NULL)");
    } else if (filter === 'registered') {
      conditions.push("(user_role != 'guest' AND user_id IS NOT NULL)");
    } else if (filter === 'online') {
      conditions.push("(created_at >= datetime('now', '-5 minutes') OR datetime(created_at, '+' || duration_seconds || ' seconds') >= datetime('now', '-5 minutes'))");
    } else if (filter === 'mobile') {
      conditions.push("device_type = 'mobile'");
    } else if (filter === 'desktop') {
      conditions.push("device_type = 'desktop'");
    }

    if (search) {
      conditions.push(`(
        LOWER(path) LIKE ? OR
        LOWER(COALESCE(page_title, '')) LIKE ? OR
        LOWER(COALESCE(ip_address, '')) LIKE ? OR
        LOWER(COALESCE(city, '')) LIKE ? OR
        LOWER(COALESCE(user_email, '')) LIKE ? OR
        LOWER(COALESCE(visitor_id, '')) LIKE ? OR
        LOWER(COALESCE(session_id, '')) LIKE ? OR
        LOWER(COALESCE(browser, '')) LIKE ? OR
        LOWER(COALESCE(os, '')) LIKE ? OR
        LOWER(COALESCE(referrer, '')) LIKE ?
      )`);
      const s = `%${search.toLowerCase()}%`;
      params.push(s, s, s, s, s, s, s, s, s, s);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRow = queryOne(`SELECT COUNT(*) as total FROM web_traffic_logs ${whereSql}`, params);
    const totalLogs = countRow?.total || 0;

    const logs = queryAll(`
      SELECT
        id, visitor_id, session_id, user_id, user_email, user_role,
        path, page_title, referrer, device_type, browser, os, screen_res,
        ip_address, city, duration_seconds, metadata, created_at,
        CASE WHEN (created_at >= datetime('now', '-5 minutes') OR datetime(created_at, '+' || duration_seconds || ' seconds') >= datetime('now', '-5 minutes')) THEN 1 ELSE 0 END as is_online
      FROM web_traffic_logs
      ${whereSql}
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `, [...params, pageSize, offset]);

    const formattedLogs = logs.map(l => {
      let meta = {};
      try {
        meta = l.metadata ? (typeof l.metadata === 'string' ? JSON.parse(l.metadata) : l.metadata) : {};
      } catch {
        meta = {};
      }
      return {
        id: l.id,
        visitorId: l.visitor_id,
        sessionId: l.session_id,
        userId: l.user_id,
        userEmail: l.user_email,
        userRole: l.user_role || (l.user_id ? 'seeker' : 'guest'),
        isGuest: !l.user_id || l.user_role === 'guest',
        path: l.path,
        pageTitle: l.page_title || l.path,
        referrer: l.referrer,
        deviceType: l.device_type || 'desktop',
        browser: l.browser || '—',
        os: l.os || '—',
        screenRes: l.screen_res || '—',
        ip: l.ip_address,
        maskedIp: maskIp(l.ip_address),
        city: l.city || meta.city || '—',
        country: meta.country || 'ID',
        network: meta.network || '—',
        language: meta.language || '—',
        timezone: meta.timezone || '—',
        pixelRatio: meta.pixel_ratio || '1x',
        durationSeconds: l.duration_seconds || 0,
        metadata: meta,
        createdAt: l.created_at,
        isOnline: Boolean(l.is_online),
      };
    });

    return sendJson(res, 200, {
      stats: {
        totalPv: totalPvRow?.c || 0,
        totalUv: totalUvRow?.c || 0,
        guestUv: guestUvRow?.c || 0,
        registeredUv: registeredUvRow?.c || 0,
        onlineNow: onlineTotalRow?.c || 0,
        onlineGuests: onlineGuestsRow?.c || 0,
        onlineRegistered: onlineRegisteredRow?.c || 0,
        todayPv: todayPvRow?.c || 0,
        todayUv: todayUvRow?.c || 0,
        todayGuests: todayGuestsRow?.c || 0,
      },
      trend: trendRows,
      topPages,
      devices: deviceStats,
      os: osStats,
      browsers: browserStats,
      logs: formattedLogs,
      pagination: {
        total: totalLogs,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(totalLogs / pageSize)),
      },
    });
  } catch (err) {
    console.error('[handleTrafficStats Error]:', err);
    return sendJson(res, 500, { message: err.message || 'Gagal mengambil statistik trafik' });
  }
}

export function createLocalDbMiddleware(env = {}) {
  setMiddlewareEnv(env);
  if (env.VITE_USE_LOCAL_DB) process.env.VITE_USE_LOCAL_DB = env.VITE_USE_LOCAL_DB;
  if (env.ALLOW_LOCAL_ADMIN_BYPASS) process.env.ALLOW_LOCAL_ADMIN_BYPASS = env.ALLOW_LOCAL_ADMIN_BYPASS;
  getLocalDb(); // ensure initialized

  const isLocalMode = env.VITE_USE_LOCAL_DB === 'true' || !env.VITE_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY;

  return async (req, res, next) => {
    try {
      const requestId = req.headers['x-request-id'] || crypto.randomUUID();
      req.requestId = requestId;
      res.requestId = requestId;
      if (!res.headersSent) {
        res.setHeader('X-Request-ID', requestId);
      }

      const url = req.url || '';
      const path = url.split('?')[0];

    // Guard: Block direct HTTP access to database files, backups, or .env
    if (
      path.startsWith('/data/') ||
      path.endsWith('.db') ||
      path.endsWith('.db-wal') ||
      path.endsWith('.db-shm') ||
      path.includes('/.env')
    ) {
      return sendJson(res, 403, { message: 'Akses ditolak.' });
    }

    // Static Uploads & Storage Endpoints
    if (path.startsWith('/uploads/') && (req.method === 'GET' || req.method === 'HEAD')) {
      return handleStaticUploads(req, res);
    }
    if (path === '/api/storage/upload' && req.method === 'POST') {
      return handleStorageUpload(req, res);
    }
    if (path === '/api/storage/status' && req.method === 'GET') {
      return handleStorageStatus(req, res);
    }
    if (path === '/api/storage/file' && req.method === 'DELETE') {
      return handleStorageDelete(req, res);
    }

    // -------------------------------------------------------------------------
    // Applicant Document Verification Endpoints
    // -------------------------------------------------------------------------
    if (path === '/api/me/documents' || path === '/api/local/me/documents') {
      if (req.method === 'GET') return handleGetMyDocuments(req, res);
      if (req.method === 'POST') return handleUploadMyDocument(req, res);
    }
    const myDocMatch = path.match(/^\/api\/(?:local\/)?me\/documents\/([^/]+)(?:\/(content|ocr|sync-profile))?$/);
    if (myDocMatch) {
      const docId = myDocMatch[1];
      const action = myDocMatch[2];
      if (action === 'content' && (req.method === 'GET' || req.method === 'HEAD')) {
        return handleGetMyDocumentContent(req, res, docId);
      }
      if (action === 'ocr' && req.method === 'POST') {
        return handleMyDocumentOcr(req, res, docId);
      }
      if (action === 'sync-profile' && req.method === 'POST') {
        return handleSyncMyDocumentProfile(req, res, docId);
      }
      if (!action && req.method === 'GET') {
        return handleGetMyDocumentDetail(req, res, docId);
      }
      if (!action && req.method === 'DELETE') {
        return handleDeleteMyDocument(req, res, docId);
      }
    }

    // -------------------------------------------------------------------------
    // Administrator Document Verification Endpoints
    // -------------------------------------------------------------------------
    if (path === '/api/admin/document-verifications' || path === '/api/local/admin/document-verifications') {
      if (req.method === 'GET') return handleGetAdminDocumentVerifications(req, res);
    }
    const adminDocMatch = path.match(/^\/api\/(?:local\/)?admin\/document-verifications\/([^/]+)(?:\/(content|approve|request-correction|history|ocr|sync-profile))?$/);
    if (adminDocMatch) {
      const docId = adminDocMatch[1];
      const action = adminDocMatch[2];
      if (action === 'content' && (req.method === 'GET' || req.method === 'HEAD')) {
        return handleGetAdminDocumentContent(req, res, docId);
      }
      if (action === 'ocr' && req.method === 'POST') {
        return handleAdminDocumentOcr(req, res, docId);
      }
      if (action === 'sync-profile' && req.method === 'POST') {
        return handleAdminSyncDocumentProfile(req, res, docId);
      }
      if (action === 'approve' && req.method === 'POST') {
        return handleAdminApproveDocument(req, res, docId);
      }
      if (action === 'request-correction' && req.method === 'POST') {
        return handleAdminRequestCorrection(req, res, docId);
      }
      if (action === 'history' && req.method === 'GET') {
        return handleGetAdminDocumentDetail(req, res, docId);
      }
      if (!action && req.method === 'GET') {
        return handleGetAdminDocumentDetail(req, res, docId);
      }
    }

    // AI Live Video/Voice Interview Endpoints (Supports both /api/local/interview and /api/interview)
    if (path === '/api/local/interview/create-session' || path === '/api/interview/session/create' || path === '/api/interview/create-session') {
      return handleCreateInterviewSession(req, res);
    }
    if (path === '/api/local/interview/session' || path === '/api/interview/session') {
      return handleGetInterviewSession(req, res);
    }
    if (path === '/api/local/interview/record-turn' || path === '/api/interview/record-turn') {
      return handleRecordInterviewTurn(req, res);
    }
    if (path === '/api/local/interview/turn/ai-respond' || path === '/api/interview/turn/ai-respond') {
      return handleInterviewAiRespondTurn(req, res);
    }
    if (path === '/api/local/interview/voice/tts' || path === '/api/interview/voice/tts') {
      return handleInterviewVoiceTts(req, res);
    }
    if (path === '/api/local/interview/voice/stt' || path === '/api/interview/voice/stt') {
      return handleInterviewVoiceStt(req, res);
    }
    if (path === '/api/local/interview/rtc/offer' || path === '/api/interview/rtc/offer') {
      return handleInterviewRtcOffer(req, res);
    }
    if (path === '/api/local/interview/rtc/candidate' || path === '/api/interview/rtc/candidate') {
      return handleInterviewRtcCandidate(req, res);
    }
    if (path === '/api/local/interview/interrupt' || path === '/api/interview/interrupt') {
      return handleInterviewInterruptHandler(req, res);
    }
    if (path === '/api/local/interview/evaluate' || path === '/api/interview/evaluate') {
      return handleEvaluateInterview(req, res);
    }
    if (path === '/api/local/interview/history' || path === '/api/interview/history') {
      return handleListInterviewHistory(req, res);
    }

    // System Settings & Customization (Theme, Assets, Audio, Video)
    if (path === '/api/system/settings') {
      if (req.method === 'GET') return handleGetSystemSettings(req, res);
      if (req.method === 'POST') return handleSaveSystemSettings(req, res);
    }
    if (path === '/api/system/settings/history' && req.method === 'GET') {
      return handleGetSystemSettingsHistory(req, res);
    }
    if (path === '/api/system/settings/rollback' && req.method === 'POST') {
      return handleRollbackSystemSettings(req, res);
    }

    // Real-Time Web Traffic & Visitor Tracking (Public & Admin)
    // Mobile Shell endpoints (Master Prompt Section H & AK)
    if (url.startsWith('/api/mobile/config') && req.method === 'GET') {
      return handleMobileConfig(req, res);
    }
    if (url.startsWith('/api/mobile/device') && req.method === 'POST') {
      return handleMobileDevice(req, res);
    }

    if (url.startsWith('/api/traffic/track') && req.method === 'POST') {
      return handleTrafficTrack(req, res);
    }
    if (url.startsWith('/api/admin/traffic/stats') && req.method === 'GET') {
      return handleTrafficStats(req, res);
    }

    // Core Local API endpoints
    if (url.startsWith('/api/local/auth/signup') && req.method === 'POST') {
      return handleSignUp(req, res);
    }
    if (url.startsWith('/api/local/auth/login') && req.method === 'POST') {
      return handleSignIn(req, res);
    }
    if (url.startsWith('/api/local/auth/refresh') && req.method === 'POST') {
      return handleRefreshToken(req, res);
    }
    if (url.startsWith('/api/local/auth/revoke') && req.method === 'POST') {
      return handleRevokeToken(req, res);
    }
    if (url.startsWith('/api/local/auth/google') && req.method === 'POST') {
      return handleGoogleAuth(req, res);
    }
    if (url.startsWith('/api/local/auth/user') && req.method === 'GET') {
      return handleGetUser(req, res);
    }
    if (url.startsWith('/api/local/auth/logout') && req.method === 'POST') {
      try {
        const body = await parseJsonBody(req);
        if (body?.refresh_token) {
          revokeRefreshToken(body.refresh_token);
        }
      } catch {
        // ignore
      }
      return sendJson(res, 200, { error: null });
    }
    if (url.startsWith('/api/local/db/query') && req.method === 'POST') {
      return handleDbQuery(req, res);
    }

    // Device Intelligence & User endpoints (available in local dev)
    if (url.startsWith('/api/device/register') && req.method === 'POST') {
      return handleDeviceRegister(req, res);
    }
    if (url.startsWith('/api/user/devices/revoke') && req.method === 'POST') {
      return handleUserDeviceRevoke(req, res);
    }
    if (url.startsWith('/api/user/devices') && req.method === 'GET') {
      return handleUserDevices(req, res);
    }
    if (url.startsWith('/api/user/preferences')) {
      return handleUserPreferences(req, res);
    }

    // When running in local mode, route admin and notification endpoints directly to local SQLite
    if (isLocalMode) {
      if (url.startsWith('/api/auth-capabilities') && req.method === 'GET') {
        return handleAuthCapabilities(req, res);
      }
      if (url.startsWith('/api/admin/ensure-default-admin') && req.method === 'POST') {
        return handleEnsureDefaultAdmin(req, res, env);
      }
      if (url.startsWith('/api/admin/users/detail') && req.method === 'GET') {
        return handleAdminUserDetail(req, res);
      }
      if (url.startsWith('/api/admin/users') && req.method === 'GET') {
        return handleAdminUsers(req, res);
      }
      if (url.startsWith('/api/admin/user-data') && req.method === 'GET') {
        return handleAdminUserData(req, res);
      }
      if (url.startsWith('/api/admin/devices/revoke') && req.method === 'POST') {
        return handleAdminDeviceRevoke(req, res);
      }
      if (url.startsWith('/api/admin/devices') && req.method === 'GET') {
        return handleAdminDevices(req, res);
      }
      if (url.startsWith('/api/admin-audit-log') && req.method === 'POST') {
        return handleAdminAuditLog(req, res);
      }
      if (url.startsWith('/api/application-status-notification') && req.method === 'POST') {
        return handleApplicationStatusNotification(req, res);
      }
      if (url.startsWith('/api/admin/analytics-snapshot/generate') && req.method === 'POST') {
        return handleGenerateAnalyticsSnapshot(req, res);
      }
      if (url.startsWith('/api/admin/audit-logs/stats') && req.method === 'GET') {
        return handleAuditLogsStats(req, res);
      }
      if (url.startsWith('/api/admin/audit-logs/archive') && req.method === 'POST') {
        return handleAuditLogsArchive(req, res);
      }
      if (url.startsWith('/api/admin/applications/void-stale') && req.method === 'POST') {
        return handleVoidStaleApplications(req, res);
      }
      if (url.startsWith('/api/admin/backups/snapshots') && req.method === 'GET') {
        return handleAdminListSnapshots(req, res);
      }
      if (url.startsWith('/api/admin/backups/create-snapshot') && req.method === 'POST') {
        return handleAdminCreateSnapshot(req, res);
      }
      if (url.startsWith('/api/admin/backups/download-snapshot') && req.method === 'GET') {
        return handleAdminDownloadSnapshot(req, res);
      }
      if (url.startsWith('/api/admin/backups/restore-snapshot') && req.method === 'POST') {
        return handleAdminRestoreSnapshot(req, res);
      }
      if (url.startsWith('/api/employer/jobs/extend') && req.method === 'POST') {
        return handleExtendJobListing(req, res);
      }
      if (url.startsWith('/api/admin/smart-job-extract') && req.method === 'POST') {
        return handleAdminSmartJobExtract(req, res);
      }
      if (url.startsWith('/api/admin/publish-smart-job') && req.method === 'POST') {
        return handleAdminPublishSmartJob(req, res);
      }
      if (url.startsWith('/api/admin/smart-cv-extract') && req.method === 'POST') {
        return handleAdminSmartCvExtract(req, res);
      }
      if (url.startsWith('/api/admin/publish-smart-cv') && req.method === 'POST') {
        return handleAdminPublishSmartCv(req, res);
      }
      if (url.startsWith('/api/admin/ai-enhance-photo') && req.method === 'POST') {
        return handleAdminAiEnhancePhoto(req, res);
      }
      if (url.startsWith('/api/admin/system/optimize-db') && req.method === 'POST') {
        return handleAdminOptimizeDb(req, res);
      }
      if (url.startsWith('/api/admin/talents/auto-archive-no-photo') && req.method === 'POST') {
        return handleAdminTalentsAutoArchiveNoPhoto(req, res);
      }
      if (url.startsWith('/api/admin/talents/toggle-archive') && req.method === 'POST') {
        return handleAdminTalentsToggleArchive(req, res);
      }
      if (url.startsWith('/api/admin/talents/bulk-archive') && req.method === 'POST') {
        return handleAdminTalentsBulkArchive(req, res);
      }
      if (url.startsWith('/api/admin/talents/bulk-delete') && req.method === 'POST') {
        return handleAdminTalentsBulkDelete(req, res);
      }
      if (url.startsWith('/api/admin/talents/delete') && req.method === 'POST') {
        return handleAdminTalentsDelete(req, res);
      }
    }

    next();
    } catch (err) {
      if (err.statusCode === 413) {
        return sendJson(res, 413, { error: { message: err.message, code: 'PAYLOAD_TOO_LARGE', request_id: req.requestId } });
      }
      console.error(`[localApiHandler][ReqID: ${req.requestId || '-'}] Request error:`, err);
      return sendJson(res, 500, { error: { message: err.message || 'Internal Server Error', request_id: req.requestId } });
    }
  };
}
