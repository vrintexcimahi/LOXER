import {
  queryOne,
  queryAll,
  execute,
  verifyToken,
  recordDailyAnalyticsSnapshot,
} from '../localDb.js';
import crypto from 'node:crypto';
import { buildApplicationStatusNotification } from '../../services/applicationStatusNotification.js';
import {
  parseBearerToken,
  parseJsonBody,
  sendJson,
  verifyAdminRequest,
  getClientIp,
  maskIp,
} from './shared.js';

export async function handleAdminUsers(req, res) {
  const token = parseBearerToken(req);
  if (!token) return sendJson(res, 401, { message: 'Unauthorized' });

  const tokenPayload = verifyToken(token);
  const callerId = tokenPayload?.sub || tokenPayload?.userId;
  if (!callerId) return sendJson(res, 401, { message: 'Unauthorized' });

  const callerMeta = queryOne('SELECT role FROM users_meta WHERE id = ?', [callerId]);
  if (!callerMeta || (callerMeta.role !== 'admin' && callerMeta.role !== 'superadmin')) {
    return sendJson(res, 403, { message: 'Forbidden' });
  }

  const urlObj = new URL(req.url, 'http://localhost');
  const role = urlObj.searchParams.get('role') || 'all';
  const category = urlObj.searchParams.get('category') || '';
  const sort = urlObj.searchParams.get('sort') || 'newest';
  const page = Math.max(1, parseInt(urlObj.searchParams.get('page') || '1', 10) || 1);
  const pageSize = Math.max(1, Math.min(200, parseInt(urlObj.searchParams.get('page_size') || '20', 10) || 20));
  const offset = (page - 1) * pageSize;

  let whereClause = '';
  const params = [];
  if (role !== 'all') {
    whereClause = 'WHERE um.role = ?';
    params.push(role);
  } else if (category === 'internal') {
    whereClause = "WHERE um.role IN ('superadmin', 'admin', 'marketing', 'customer_service')";
  } else if (category === 'user') {
    whereClause = "WHERE um.role IN ('seeker', 'employer', 'jasa', 'freelancer')";
  }

  let orderBy = 'ORDER BY um.created_at DESC';
  if (sort === 'oldest') orderBy = 'ORDER BY um.created_at ASC';
  if (sort === 'email') orderBy = 'ORDER BY um.email ASC';

  const totalRow = queryOne(`SELECT COUNT(*) as count FROM users_meta um ${whereClause}`, params);
  const total = totalRow?.count || 0;

  const internalTotalRow = queryOne(
    `SELECT COUNT(*) as count FROM users_meta WHERE role IN ('superadmin', 'admin', 'marketing', 'customer_service')`
  );
  const userTotalRow = queryOne(
    `SELECT COUNT(*) as count FROM users_meta WHERE role IN ('seeker', 'employer', 'jasa', 'freelancer')`
  );
  const internalTotal = internalTotalRow?.count || 0;
  const userTotal = userTotalRow?.count || 0;

  // Performance AUD-006: Eliminate N+1 queries by joining seeker_profiles and companies in single query
  const users = queryAll(
    `SELECT um.id, um.email, um.role, um.created_at, um.is_banned,
            sp.full_name, c.name as company_name
     FROM users_meta um
     LEFT JOIN seeker_profiles sp ON sp.user_id = um.id
     LEFT JOIN companies c ON c.user_id = um.id
     ${whereClause} ${orderBy} LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  const rows = users.map((u) => ({
    id: u.id,
    email: u.email,
    role: u.role,
    created_at: u.created_at,
    is_banned: Boolean(u.is_banned),
    full_name: u.full_name || undefined,
    company_name: u.company_name || undefined,
  }));

  return sendJson(res, 200, { rows, total, internalTotal, userTotal });
}

export async function handleAdminAuditLog(req, res) {
  const token = parseBearerToken(req);
  if (!token) return sendJson(res, 401, { message: 'Unauthorized' });

  const tokenPayload = verifyToken(token);
  const callerId = tokenPayload?.sub || tokenPayload?.userId;
  if (!callerId) return sendJson(res, 401, { message: 'Unauthorized' });

  const callerMeta = queryOne('SELECT role, email FROM users_meta WHERE id = ?', [callerId]);
  if (!callerMeta || (callerMeta.role !== 'admin' && callerMeta.role !== 'superadmin')) {
    return sendJson(res, 403, { message: 'Forbidden' });
  }

  const body = await parseJsonBody(req);
  if (!body.action || !body.targetType) {
    return sendJson(res, 400, { message: 'action dan targetType wajib diisi.' });
  }

  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  execute(
    'INSERT INTO audit_logs (id, admin_id, admin_email, action, target_type, target_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      callerId,
      callerMeta.email || tokenPayload.email || '',
      body.action,
      body.targetType,
      body.targetId || '',
      body.detail || '',
      createdAt,
    ]
  );

  return sendJson(res, 200, { ok: true });
}

export async function handleApplicationStatusNotification(req, res) {
  try {
    const token = parseBearerToken(req);
    if (!token) return sendJson(res, 401, { message: 'Unauthorized' });

    const tokenPayload = verifyToken(token);
    const callerId = tokenPayload?.sub || tokenPayload?.userId;
    if (!callerId) return sendJson(res, 401, { message: 'Unauthorized' });

    const callerMeta = queryOne('SELECT role FROM users_meta WHERE id = ?', [callerId]);
    if (!callerMeta || !['admin', 'employer', 'superadmin'].includes(callerMeta.role)) {
      return sendJson(res, 403, { message: 'Forbidden' });
    }

    const body = await parseJsonBody(req);
    const applicationId = body.applicationId || '';
    const status = body.status || '';
    if (!applicationId || !status) {
      return sendJson(res, 400, { message: 'applicationId dan status wajib diisi.' });
    }

    const app = queryOne('SELECT * FROM applications WHERE id = ?', [applicationId]);
    if (!app) return sendJson(res, 404, { message: 'Aplikasi tidak ditemukan.' });

    const job = queryOne('SELECT * FROM job_listings WHERE id = ?', [app.job_id]);
    const seeker = queryOne('SELECT * FROM seeker_profiles WHERE id = ?', [app.seeker_id]);
    if (!job || !seeker) return sendJson(res, 404, { message: 'Data lowongan/seeker tidak ditemukan.' });

    // Authorization check for employer: employer must own the job or be company member
    if (callerMeta.role === 'employer') {
      const company = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [job.company_id, callerId]);
      const member = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [job.company_id, callerId]);
      if (!company && !member) {
        return sendJson(res, 403, { message: 'Akses ditolak: Anda bukan pemilik lowongan ini.' });
      }
    }

    const notification = buildApplicationStatusNotification(status, job.title || 'lowongan ini');
    if (!notification) return sendJson(res, 200, { ok: true, skipped: true });

    // Verify recipient user exists in users table to prevent FK constraint failure
    const targetUser = queryOne('SELECT id FROM users WHERE id = ?', [seeker.user_id]);
    if (!targetUser) {
      return sendJson(res, 400, { message: 'Akun user pencari kerja tidak valid.' });
    }

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const metadataStr = JSON.stringify({
      application_id: app.id,
      job_id: job.id,
      status,
    });

    execute(
      'INSERT INTO notifications (id, user_id, type, title, message, metadata, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [
        id,
        seeker.user_id,
        'application_update',
        notification.title,
        notification.message,
        metadataStr,
        0,
        createdAt,
      ]
    );

    return sendJson(res, 200, { ok: true });
  } catch (err) {
    console.error('[handleApplicationStatusNotification error]', err);
    return sendJson(res, 500, { ok: false, message: err.message || 'Internal server error' });
  }
}

export async function handleDeviceRegister(req, res) {
  let deviceId = '';
  try {
    const body = await parseJsonBody(req);
    deviceId = String(body.deviceId || '').trim().slice(0, 128);
    if (!deviceId) {
      return sendJson(res, 400, { error: { message: 'deviceId wajib diisi' } });
    }

    const token = parseBearerToken(req);
    const decoded = verifyToken(token);
    let userId = decoded?.sub || null;
    if (userId) {
      const u = queryOne('SELECT id FROM users WHERE id = ?', [userId]);
      if (!u) userId = null;
    }

    const ip = getClientIp(req);
    const now = new Date().toISOString();

  const deviceType = String(body.deviceType || 'unknown').slice(0, 32);
  const uiProfile = String(body.uiProfile || 'desktop-standard').slice(0, 32);
  const deviceBrand = body.deviceBrand ? String(body.deviceBrand).slice(0, 64) : null;
  const deviceModel = body.deviceModel ? String(body.deviceModel).slice(0, 64) : null;
  const osName = body.osName ? String(body.osName).slice(0, 64) : null;
  const osVersion = body.osVersion ? String(body.osVersion).slice(0, 32) : null;
  const browserName = body.browserName ? String(body.browserName).slice(0, 64) : null;
  const browserVersion = body.browserVersion ? String(body.browserVersion).slice(0, 32) : null;
  const platform = body.platform ? String(body.platform).slice(0, 64) : null;
  const architecture = body.architecture ? String(body.architecture).slice(0, 32) : null;

  const screenWidth = Number(body.screen?.width) || null;
  const screenHeight = Number(body.screen?.height) || null;
  const viewportWidth = Number(body.viewport?.width) || null;
  const viewportHeight = Number(body.viewport?.height) || null;
  const pixelRatio = Number(body.screen?.pixelRatio) || 1;
  const orientation = body.orientation === 'portrait' ? 'portrait' : 'landscape';

  const touch = body.input?.touch ? 1 : 0;
  const maxTouchPoints = Number(body.input?.maxTouchPoints) || 0;
  const pointerType = body.input?.pointer ? String(body.input.pointer).slice(0, 16) : null;
  const hoverSupported = body.input?.hover ? 1 : 0;
  const pwa = body.pwa ? 1 : 0;
  const language = body.language ? String(body.language).slice(0, 32) : null;
  const timezone = body.timezone ? String(body.timezone).slice(0, 64) : null;

  const existing = queryOne('SELECT * FROM user_devices WHERE device_id = ?', [deviceId]);

  if (existing) {
    const nextUserId = userId || existing.user_id;
    // Preserve is_revoked state so unauthenticated re-registration cannot un-revoke a revoked device
    execute(
      `UPDATE user_devices SET
        user_id = ?, device_type = ?, ui_profile = ?, device_brand = ?, device_model = ?,
        os_name = ?, os_version = ?, browser_name = ?, browser_version = ?, platform = ?,
        architecture = ?, screen_width = ?, screen_height = ?, viewport_width = ?, viewport_height = ?,
        pixel_ratio = ?, orientation = ?, touch = ?, max_touch_points = ?, pointer_type = ?,
        hover_supported = ?, pwa = ?, language = ?, timezone = ?, last_ip = ?, last_seen_at = ?,
        updated_at = ?
      WHERE device_id = ?`,
      [
        nextUserId, deviceType, uiProfile, deviceBrand, deviceModel,
        osName, osVersion, browserName, browserVersion, platform,
        architecture, screenWidth, screenHeight, viewportWidth, viewportHeight,
        pixelRatio, orientation, touch, maxTouchPoints, pointerType,
        hoverSupported, pwa, language, timezone, ip, now,
        now, deviceId,
      ]
    );

    if (userId && existing.user_id !== userId) {
      execute(
        `INSERT INTO user_activity_logs (id, user_id, device_id, event_type, ip_address, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          userId,
          deviceId,
          'new_device_login',
          ip,
          JSON.stringify({ browser: browserName, os: osName, uiProfile }),
          now,
        ]
      );
    }
  } else {
    execute(
      `INSERT INTO user_devices (
        id, user_id, device_id, device_type, ui_profile, device_brand, device_model,
        os_name, os_version, browser_name, browser_version, platform, architecture,
        screen_width, screen_height, viewport_width, viewport_height, pixel_ratio,
        orientation, touch, max_touch_points, pointer_type, hover_supported, pwa,
        language, timezone, first_ip, last_ip, first_seen_at, last_seen_at, is_revoked,
        created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, 0,
        ?, ?
      )`,
      [
        crypto.randomUUID(), userId, deviceId, deviceType, uiProfile, deviceBrand, deviceModel,
        osName, osVersion, browserName, browserVersion, platform, architecture,
        screenWidth, screenHeight, viewportWidth, viewportHeight, pixelRatio,
        orientation, touch, maxTouchPoints, pointerType, hoverSupported, pwa,
        language, timezone, ip, ip, now, now,
        now, now,
      ]
    );

    if (userId) {
      execute(
        `INSERT INTO user_activity_logs (id, user_id, device_id, event_type, ip_address, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          userId,
          deviceId,
          'device_registered',
          ip,
          JSON.stringify({ browser: browserName, os: osName, uiProfile }),
          now,
        ]
      );
    }
  }

    return sendJson(res, 200, { ok: true, deviceId });
  } catch (err) {
    console.error('[handleDeviceRegister] Error:', err.message);
    return sendJson(res, 200, { ok: false, error: err.message, deviceId });
  }
}

export async function handleUserDevices(req, res) {
  const token = parseBearerToken(req);
  const decoded = verifyToken(token);
  if (!decoded?.sub) {
    return sendJson(res, 401, { error: { message: 'Unauthorized' } });
  }

  const devices = queryAll(
    'SELECT * FROM user_devices WHERE user_id = ? AND is_revoked = 0 ORDER BY last_seen_at DESC',
    [decoded.sub]
  );

  return sendJson(res, 200, { devices });
}

export async function handleUserDeviceRevoke(req, res) {
  const token = parseBearerToken(req);
  const decoded = verifyToken(token);
  if (!decoded?.sub) {
    return sendJson(res, 401, { error: { message: 'Unauthorized' } });
  }

  const body = await parseJsonBody(req);
  const deviceId = body.deviceId || body.id;
  if (!deviceId) {
    return sendJson(res, 400, { error: { message: 'deviceId wajib diisi' } });
  }

  execute(
    'UPDATE user_devices SET is_revoked = 1, updated_at = ? WHERE (device_id = ? OR id = ?) AND user_id = ?',
    [new Date().toISOString(), deviceId, deviceId, decoded.sub]
  );

  execute(
    'INSERT INTO user_activity_logs (id, user_id, device_id, event_type, created_at) VALUES (?, ?, ?, ?, ?)',
    [crypto.randomUUID(), decoded.sub, deviceId, 'device_revoked', new Date().toISOString()]
  );

  return sendJson(res, 200, { ok: true });
}

export async function handleUserPreferences(req, res) {
  const token = parseBearerToken(req);
  const decoded = verifyToken(token);
  if (!decoded?.sub) {
    return sendJson(res, 401, { error: { message: 'Unauthorized' } });
  }

  if (req.method === 'GET') {
    const pref = queryOne('SELECT * FROM user_preferences WHERE user_id = ?', [decoded.sub]);
    return sendJson(res, 200, { preferences: pref || null });
  }

  if (req.method === 'POST') {
    const body = await parseJsonBody(req);
    const existing = queryOne('SELECT id FROM user_preferences WHERE user_id = ?', [decoded.sub]);
    const now = new Date().toISOString();

    if (existing) {
      execute(
        `UPDATE user_preferences SET
          theme = COALESCE(?, theme),
          language = COALESCE(?, language),
          font_scale = COALESCE(?, font_scale),
          sidebar_state = COALESCE(?, sidebar_state),
          navigation_mode = COALESCE(?, navigation_mode),
          density = COALESCE(?, density),
          preferred_ui_profile = COALESCE(?, preferred_ui_profile),
          updated_at = ?
         WHERE user_id = ?`,
        [
          body.theme ?? null,
          body.language ?? null,
          body.fontScale ?? null,
          body.sidebarState ?? null,
          body.navigationMode ?? null,
          body.density ?? null,
          body.preferredUIProfile ?? null,
          now,
          decoded.sub,
        ]
      );
    } else {
      execute(
        `INSERT INTO user_preferences (
          id, user_id, theme, language, font_scale, sidebar_state, navigation_mode, density, preferred_ui_profile, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          decoded.sub,
          body.theme || 'system',
          body.language || 'id',
          body.fontScale || 1.0,
          body.sidebarState || 'expanded',
          body.navigationMode || 'standard',
          body.density || 'normal',
          body.preferredUIProfile || null,
          now,
          now,
        ]
      );
    }

    const updated = queryOne('SELECT * FROM user_preferences WHERE user_id = ?', [decoded.sub]);
    return sendJson(res, 200, { ok: true, preferences: updated });
  }

  return sendJson(res, 405, { error: { message: 'Method tidak didukung' } });
}

export async function handleAdminUserData(req, res) {
  const token = parseBearerToken(req);
  if (!token) return sendJson(res, 401, { message: 'Unauthorized' });

  const tokenPayload = verifyToken(token);
  const callerId = tokenPayload?.sub || tokenPayload?.userId;
  if (!callerId) return sendJson(res, 401, { message: 'Unauthorized' });

  const callerMeta = queryOne('SELECT role FROM users_meta WHERE id = ?', [callerId]);
  if (!callerMeta || (callerMeta.role !== 'admin' && callerMeta.role !== 'superadmin')) {
    return sendJson(res, 403, { message: 'Forbidden' });
  }

  const urlObj = new URL(req.url, 'http://localhost');
  const search = (urlObj.searchParams.get('search') || '').trim().toLowerCase();
  const role = urlObj.searchParams.get('role') || 'all';
  const status = urlObj.searchParams.get('status') || 'all';
  const device = urlObj.searchParams.get('device') || 'all';
  const os = urlObj.searchParams.get('os') || 'all';
  const browser = urlObj.searchParams.get('browser') || 'all';
  const pwa = urlObj.searchParams.get('pwa') || 'all';
  const activity = urlObj.searchParams.get('activity') || 'all';
  const sort = urlObj.searchParams.get('sort') || 'last_active';
  const sortOrder = (urlObj.searchParams.get('order') || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const page = Math.max(1, parseInt(urlObj.searchParams.get('page') || '1', 10) || 1);
  const pageSize = Math.max(1, Math.min(200, parseInt(urlObj.searchParams.get('page_size') || '20', 10) || 20));
  const offset = (page - 1) * pageSize;

  // Build query
  const conditions = [];
  const params = [];

  if (role !== 'all') {
    conditions.push('um.role = ?');
    params.push(role);
  }

  if (status === 'active') {
    conditions.push('um.is_banned = 0');
  } else if (status === 'banned') {
    conditions.push('um.is_banned = 1');
  }

  if (device !== 'all') {
    conditions.push('ud.device_type = ?');
    params.push(device);
  }

  if (os !== 'all') {
    if (os === 'Other') {
      conditions.push("ud.os_name NOT IN ('Android', 'iOS', 'Windows', 'macOS', 'Linux')");
    } else {
      conditions.push('ud.os_name = ?');
      params.push(os);
    }
  }

  if (browser !== 'all') {
    if (browser === 'Other') {
      conditions.push("ud.browser_name NOT IN ('Chrome', 'Safari', 'Edge', 'Firefox', 'Samsung Internet')");
    } else {
      conditions.push('ud.browser_name = ?');
      params.push(browser);
    }
  }

  if (pwa === 'pwa') {
    conditions.push('ud.pwa = 1');
  } else if (pwa === 'browser') {
    conditions.push('(ud.pwa = 0 OR ud.pwa IS NULL)');
  }

  if (activity === 'online') {
    conditions.push("ud.last_seen_at >= datetime('now', '-5 minutes')");
  } else if (activity === 'today') {
    conditions.push("ud.last_seen_at >= datetime('now', 'start of day')");
  } else if (activity === '7days') {
    conditions.push("ud.last_seen_at >= datetime('now', '-7 days')");
  } else if (activity === '30days') {
    conditions.push("ud.last_seen_at >= datetime('now', '-30 days')");
  } else if (activity === 'inactive') {
    conditions.push("(ud.last_seen_at < datetime('now', '-30 days') OR ud.last_seen_at IS NULL)");
  }

  if (search) {
    conditions.push(`(
      LOWER(um.email) LIKE ? OR
      LOWER(COALESCE(sp.full_name, '')) LIKE ? OR
      LOWER(COALESCE(c.name, '')) LIKE ? OR
      LOWER(um.id) LIKE ? OR
      LOWER(COALESCE(ud.device_id, '')) LIKE ? OR
      LOWER(COALESCE(ud.device_model, '')) LIKE ? OR
      LOWER(COALESCE(ud.browser_name, '')) LIKE ? OR
      LOWER(COALESCE(ud.os_name, '')) LIKE ?
    )`);
    const s = `%${search}%`;
    params.push(s, s, s, s, s, s, s, s);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  let orderSql = 'ORDER BY COALESCE(ud.last_seen_at, um.created_at) DESC';
  if (sort === 'created_at') orderSql = `ORDER BY um.created_at ${sortOrder}`;
  if (sort === 'email') orderSql = `ORDER BY um.email ${sortOrder}`;
  if (sort === 'name') orderSql = `ORDER BY COALESCE(sp.full_name, c.name, um.email) ${sortOrder}`;
  if (sort === 'last_active') orderSql = `ORDER BY COALESCE(ud.last_seen_at, um.created_at) ${sortOrder}`;

  const baseFromSql = `
    FROM users_meta um
    LEFT JOIN seeker_profiles sp ON sp.user_id = um.id
    LEFT JOIN companies c ON c.user_id = um.id
    LEFT JOIN (
      SELECT * FROM user_devices WHERE id IN (
        SELECT id FROM (
          SELECT id, user_id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY last_seen_at DESC) as rn
          FROM user_devices
          WHERE user_id IS NOT NULL
        ) WHERE rn = 1
      )
    ) ud ON ud.user_id = um.id
  `;

  const countRow = queryOne(`SELECT COUNT(*) as total ${baseFromSql} ${whereSql}`, params);
  const total = countRow?.total || 0;

  const rows = queryAll(
    `SELECT
      um.id, um.email, um.role, um.created_at, um.is_banned,
      sp.full_name,
      c.name as company_name,
      ud.device_id, ud.device_type, ud.ui_profile, ud.device_brand, ud.device_model,
      ud.os_name, ud.os_version, ud.browser_name, ud.browser_version,
      ud.screen_width, ud.screen_height, ud.viewport_width, ud.viewport_height,
      ud.pixel_ratio, ud.touch, ud.pwa, ud.timezone, ud.language,
      ud.last_ip, ud.first_ip, ud.first_seen_at, ud.last_seen_at
    ${baseFromSql} ${whereSql} ${orderSql} LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  // Compute summary stats
  const totalUsersRow = queryOne('SELECT COUNT(*) as c FROM users_meta');
  const activeUsersRow = queryOne('SELECT COUNT(*) as c FROM users_meta WHERE is_banned = 0');
  const onlineUsersRow = queryOne(
    "SELECT COUNT(DISTINCT user_id) as c FROM user_devices WHERE last_seen_at >= datetime('now', '-5 minutes') AND user_id IS NOT NULL"
  );
  const mobileUsersRow = queryOne(
    "SELECT COUNT(DISTINCT user_id) as c FROM user_devices WHERE device_type = 'mobile' AND user_id IS NOT NULL"
  );
  const tabletUsersRow = queryOne(
    "SELECT COUNT(DISTINCT user_id) as c FROM user_devices WHERE device_type = 'tablet' AND user_id IS NOT NULL"
  );
  const desktopUsersRow = queryOne(
    "SELECT COUNT(DISTINCT user_id) as c FROM user_devices WHERE device_type IN ('desktop', 'desktop-touch') AND user_id IS NOT NULL"
  );
  const pwaUsersRow = queryOne(
    'SELECT COUNT(DISTINCT user_id) as c FROM user_devices WHERE pwa = 1 AND user_id IS NOT NULL'
  );

  const stats = {
    totalUsers: totalUsersRow?.c || 0,
    activeUsers: activeUsersRow?.c || 0,
    onlineUsers: onlineUsersRow?.c || 0,
    mobileUsers: mobileUsersRow?.c || 0,
    tabletUsers: tabletUsersRow?.c || 0,
    desktopUsers: desktopUsersRow?.c || 0,
    pwaUsers: pwaUsersRow?.c || 0,
  };

  const processedRows = rows.map((r, index) => {
    const isOnline = r.last_seen_at ? new Date(r.last_seen_at).getTime() >= Date.now() - 5 * 60 * 1000 : false;
    return {
      index: offset + index + 1,
      id: r.id,
      email: r.email,
      name: r.full_name || r.company_name || r.email.split('@')[0],
      role: r.role,
      isBanned: Boolean(r.is_banned),
      isOnline,
      deviceId: r.device_id || null,
      deviceType: r.device_type || null,
      uiProfile: r.ui_profile || null,
      deviceModel: r.device_model || (r.device_brand ? `${r.device_brand}` : null),
      os: r.os_name ? `${r.os_name}${r.os_version ? ' ' + r.os_version : ''}` : null,
      browser: r.browser_name ? `${r.browser_name}${r.browser_version ? ' ' + r.browser_version : ''}` : null,
      lastIp: r.last_ip || null,
      maskedIp: maskIp(r.last_ip),
      resolution: r.viewport_width && r.viewport_height ? `${r.viewport_width} × ${r.viewport_height}` : null,
      pwa: Boolean(r.pwa),
      timezone: r.timezone || null,
      lastActive: r.last_seen_at || null,
      createdAt: r.created_at,
    };
  });

  return sendJson(res, 200, { rows: processedRows, total, stats });
}

export async function handleAdminDevices(req, res) {
  const token = parseBearerToken(req);
  if (!token) return sendJson(res, 401, { message: 'Unauthorized' });

  const tokenPayload = verifyToken(token);
  const callerId = tokenPayload?.sub || tokenPayload?.userId;
  if (!callerId) return sendJson(res, 401, { message: 'Unauthorized' });

  const callerMeta = queryOne('SELECT role FROM users_meta WHERE id = ?', [callerId]);
  if (!callerMeta || (callerMeta.role !== 'admin' && callerMeta.role !== 'superadmin')) {
    return sendJson(res, 403, { message: 'Forbidden' });
  }

  const urlObj = new URL(req.url, 'http://localhost');
  const search = (urlObj.searchParams.get('search') || '').trim().toLowerCase();
  const deviceType = urlObj.searchParams.get('device_type') || 'all';
  const page = Math.max(1, parseInt(urlObj.searchParams.get('page') || '1', 10) || 1);
  const pageSize = Math.max(1, Math.min(200, parseInt(urlObj.searchParams.get('page_size') || '20', 10) || 20));
  const offset = (page - 1) * pageSize;

  const conditions = [];
  const params = [];

  if (deviceType !== 'all') {
    conditions.push('ud.device_type = ?');
    params.push(deviceType);
  }

  if (search) {
    conditions.push(`(
      LOWER(ud.device_id) LIKE ? OR
      LOWER(COALESCE(ud.device_model, '')) LIKE ? OR
      LOWER(COALESCE(ud.browser_name, '')) LIKE ? OR
      LOWER(COALESCE(ud.os_name, '')) LIKE ? OR
      LOWER(COALESCE(um.email, '')) LIKE ?
    )`);
    const s = `%${search}%`;
    params.push(s, s, s, s, s);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const fromSql = `
    FROM user_devices ud
    LEFT JOIN users_meta um ON um.id = ud.user_id
    LEFT JOIN seeker_profiles sp ON sp.user_id = ud.user_id
    LEFT JOIN companies c ON c.user_id = ud.user_id
  `;

  const countRow = queryOne(`SELECT COUNT(*) as total ${fromSql} ${whereSql}`, params);
  const total = countRow?.total || 0;

  const rows = queryAll(
    `SELECT
      ud.*,
      um.email as user_email,
      sp.full_name,
      c.name as company_name
     ${fromSql} ${whereSql} ORDER BY ud.last_seen_at DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  const processed = rows.map((r) => ({
    id: r.id,
    deviceId: r.device_id,
    userId: r.user_id,
    userEmail: r.user_email || 'Anonymous',
    userName: r.full_name || r.company_name || r.user_email?.split('@')[0] || 'Tamu',
    deviceType: r.device_type,
    uiProfile: r.ui_profile,
    deviceModel: r.device_model || r.device_brand || '—',
    os: r.os_name ? `${r.os_name}${r.os_version ? ' ' + r.os_version : ''}` : '—',
    browser: r.browser_name ? `${r.browser_name}${r.browser_version ? ' ' + r.browser_version : ''}` : '—',
    resolution: r.viewport_width && r.viewport_height ? `${r.viewport_width} × ${r.viewport_height}` : '—',
    ip: r.last_ip || '—',
    pwa: Boolean(r.pwa),
    isRevoked: Boolean(r.is_revoked),
    isOnline: r.last_seen_at ? new Date(r.last_seen_at).getTime() >= Date.now() - 5 * 60 * 1000 : false,
    firstSeenAt: r.first_seen_at,
    lastSeenAt: r.last_seen_at,
  }));

  return sendJson(res, 200, { rows: processed, total });
}

export async function handleAdminUserDetail(req, res) {
  const token = parseBearerToken(req);
  if (!token) return sendJson(res, 401, { message: 'Unauthorized' });

  const tokenPayload = verifyToken(token);
  const callerId = tokenPayload?.sub || tokenPayload?.userId;
  if (!callerId) return sendJson(res, 401, { message: 'Unauthorized' });

  const callerMeta = queryOne('SELECT role FROM users_meta WHERE id = ?', [callerId]);
  if (!callerMeta || (callerMeta.role !== 'admin' && callerMeta.role !== 'superadmin')) {
    return sendJson(res, 403, { message: 'Forbidden' });
  }

  const urlObj = new URL(req.url, 'http://localhost');
  const userId = urlObj.searchParams.get('id') || '';
  if (!userId) {
    return sendJson(res, 400, { message: 'User ID wajib diisi' });
  }

  const userMeta = queryOne('SELECT * FROM users_meta WHERE id = ?', [userId]);
  if (!userMeta) {
    return sendJson(res, 404, { message: 'User tidak ditemukan' });
  }

  const seeker = queryOne('SELECT * FROM seeker_profiles WHERE user_id = ?', [userId]);
  const company = queryOne('SELECT * FROM companies WHERE user_id = ?', [userId]);
  const devices = queryAll('SELECT * FROM user_devices WHERE user_id = ? ORDER BY last_seen_at DESC', [userId]);
  const activities = queryAll(
    'SELECT * FROM user_activity_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
    [userId]
  );
  const preferences = queryOne('SELECT * FROM user_preferences WHERE user_id = ?', [userId]);

  return sendJson(res, 200, {
    user: {
      id: userMeta.id,
      email: userMeta.email,
      role: userMeta.role,
      isBanned: Boolean(userMeta.is_banned),
      createdAt: userMeta.created_at,
      name: seeker?.full_name || company?.name || userMeta.email.split('@')[0],
      phone: seeker?.phone || '',
      city: seeker?.domicile_city || company?.city || '',
    },
    currentDevice: devices.length > 0 ? devices[0] : null,
    devices,
    activities,
    preferences,
  });
}

export async function handleAdminDeviceRevoke(req, res) {
  const token = parseBearerToken(req);
  if (!token) return sendJson(res, 401, { message: 'Unauthorized' });

  const tokenPayload = verifyToken(token);
  const callerId = tokenPayload?.sub || tokenPayload?.userId;
  if (!callerId) return sendJson(res, 401, { message: 'Unauthorized' });

  const callerMeta = queryOne('SELECT role, email FROM users_meta WHERE id = ?', [callerId]);
  if (!callerMeta || (callerMeta.role !== 'admin' && callerMeta.role !== 'superadmin')) {
    return sendJson(res, 403, { message: 'Forbidden' });
  }

  const body = await parseJsonBody(req);
  const deviceId = body.deviceId || body.id;
  if (!deviceId) {
    return sendJson(res, 400, { message: 'deviceId wajib diisi' });
  }

  execute(
    'UPDATE user_devices SET is_revoked = 1, updated_at = ? WHERE device_id = ? OR id = ?',
    [new Date().toISOString(), deviceId, deviceId]
  );

  execute(
    'INSERT INTO audit_logs (id, admin_id, admin_email, action, target_type, target_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [
      crypto.randomUUID(),
      callerId,
      callerMeta.email || '',
      'revoke_device',
      'device',
      deviceId,
      'Revoked device via Admin Device Center',
      new Date().toISOString(),
    ]
  );

  return sendJson(res, 200, { ok: true });
}

export async function handleGenerateAnalyticsSnapshot(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  try {
    const snapshot = recordDailyAnalyticsSnapshot();
    return sendJson(res, 200, { success: true, snapshot });
  } catch (err) {
    return sendJson(res, 500, { success: false, message: err.message });
  }
}

export async function handleAuditLogsStats(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  try {
    const countRow = queryOne('SELECT count(*) as c FROM audit_logs');
    const oldestRow = queryOne('SELECT created_at FROM audit_logs ORDER BY created_at ASC LIMIT 1');
    const newestRow = queryOne('SELECT created_at FROM audit_logs ORDER BY created_at DESC LIMIT 1');
    return sendJson(res, 200, {
      total: countRow?.c || 0,
      oldestDate: oldestRow?.created_at || null,
      newestDate: newestRow?.created_at || null,
    });
  } catch (err) {
    return sendJson(res, 500, { message: err.message });
  }
}

export async function handleAuditLogsArchive(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }
  const { callerId, callerMeta } = auth;

  try {
    const body = await parseJsonBody(req);
    const retentionDays = Math.max(1, Math.min(3650, parseInt(body.retentionDays || '30', 10) || 30));
    const purgeOnly = Boolean(body.purgeOnly);

    // Fetch rows older than retention days
    const oldRows = queryAll(
      "SELECT * FROM audit_logs WHERE DATE(created_at) < DATE('now', '-' || ? || ' days')",
      [retentionDays]
    );

    // Delete old rows
    execute(
      "DELETE FROM audit_logs WHERE DATE(created_at) < DATE('now', '-' || ? || ' days')",
      [retentionDays]
    );

    // Run vacuum to optimize disk space
    try {
      execute('VACUUM');
    } catch {
      // ignore
    }

    // Log this retention purge
    execute(
      'INSERT INTO audit_logs (id, admin_id, admin_email, action, target_type, target_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [
        crypto.randomUUID(),
        callerId,
        callerMeta.email || '',
        'archive_audit_logs',
        'system',
        'audit_logs',
        `Archived and purged ${oldRows.length} audit logs older than ${retentionDays} days`,
        new Date().toISOString(),
      ]
    );

    return sendJson(res, 200, {
      success: true,
      archivedCount: oldRows.length,
      rows: purgeOnly ? [] : oldRows,
    });
  } catch (err) {
    return sendJson(res, 500, { message: err.message });
  }
}
