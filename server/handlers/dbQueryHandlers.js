import {
  queryOne,
  queryAll,
  execute,
  verifyToken,
} from '../localDb.js';
import crypto from 'node:crypto';
import { dbRateLimiter, jobSearchCache } from '../../services/resilienceService.js';
import { offloadBase64Payload } from '../storageService.js';
import {
  APPLICATION_STATUS_TRANSITIONS,
  parseBearerToken,
  parseJsonBody,
  sendJson,
  isAllowedAdminEmail,
  verifyAdminRequest,
  getClientIp,
} from './shared.js';

function buildWhereClause(filters = []) {
  const conditions = [];
  const params = [];

  for (const filter of filters) {
    const { column, op, value } = filter;

    // Handle PostgREST-style OR conditions: e.g. "role.eq.freelancer,role.eq.seeker" or "(buyer_id.eq.x,seller_id.eq.x)"
    if (op === 'or' && typeof value === 'string') {
      const parts = value.replace(/^\(|\)$/g, '').split(',').map((p) => p.trim()).filter(Boolean);
      const orConditions = [];
      for (const part of parts) {
        const dotIdx1 = part.indexOf('.');
        if (dotIdx1 === -1) continue;
        const col = part.slice(0, dotIdx1);
        const rest = part.slice(dotIdx1 + 1);
        const dotIdx2 = rest.indexOf('.');
        if (dotIdx2 === -1) continue;
        const subOp = rest.slice(0, dotIdx2);
        const val = rest.slice(dotIdx2 + 1);
        if (!/^[a-zA-Z0-9_]+$/.test(col)) continue;
        if (subOp === 'eq' || subOp === 'is') {
          if (val === 'null') {
            orConditions.push(`"${col}" IS NULL`);
          } else {
            orConditions.push(`"${col}" = ?`);
            params.push(val === 'true' ? 1 : val === 'false' ? 0 : val);
          }
        } else if (subOp === 'neq' || subOp === 'not_eq') {
          if (val === 'null') {
            orConditions.push(`"${col}" IS NOT NULL`);
          } else {
            orConditions.push(`"${col}" != ?`);
            params.push(val === 'true' ? 1 : val === 'false' ? 0 : val);
          }
        } else if (subOp === 'like' || subOp === 'ilike') {
          orConditions.push(`"${col}" LIKE ?`);
          params.push(val);
        }
      }
      if (orConditions.length > 0) {
        conditions.push(`(${orConditions.join(' OR ')})`);
      }
      continue;
    }

    if (!column || !/^[a-zA-Z0-9_]+$/.test(column)) continue;

    const normVal = typeof value === 'boolean' ? (value ? 1 : 0) : value;

    if (op === 'eq' || op === 'is') {
      if (normVal === null) {
        conditions.push(`"${column}" IS NULL`);
      } else {
        conditions.push(`"${column}" = ?`);
        params.push(normVal);
      }
    } else if (op === 'in') {
      if (Array.isArray(value) && value.length > 0) {
        const mappedValues = value.map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v));
        const placeholders = mappedValues.map(() => '?').join(', ');
        conditions.push(`"${column}" IN (${placeholders})`);
        params.push(...mappedValues);
      } else {
        conditions.push('1 = 0');
      }
    } else if (op === 'neq' || op === 'not_eq' || op === 'not_is') {
      if (normVal === null) {
        conditions.push(`"${column}" IS NOT NULL`);
      } else {
        conditions.push(`"${column}" != ?`);
        params.push(normVal);
      }
    } else if (op === 'like' || op === 'ilike') {
      conditions.push(`"${column}" LIKE ?`);
      params.push(normVal);
    } else if (op === 'gte') {
      conditions.push(`"${column}" >= ?`);
      params.push(normVal);
    } else if (op === 'lte') {
      conditions.push(`"${column}" <= ?`);
      params.push(normVal);
    } else if (op === 'gt') {
      conditions.push(`"${column}" > ?`);
      params.push(normVal);
    } else if (op === 'lt') {
      conditions.push(`"${column}" < ?`);
      params.push(normVal);
    }
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { whereSql, params };
}

// Expand relations in batch to eliminate N+1 queries
function enrichRowsRelations(table, rows) {
  if (!Array.isArray(rows) || rows.length === 0) return rows;

  if (table === 'job_listings') {
    const companyIds = [...new Set(rows.map((r) => r?.company_id).filter(Boolean))];
    let companyMap = new Map();
    if (companyIds.length > 0) {
      const placeholders = companyIds.map(() => '?').join(', ');
      const companies = queryAll(`SELECT * FROM companies WHERE id IN (${placeholders})`, companyIds);
      companyMap = new Map(companies.map((c) => [c.id, c]));
    }
    for (const row of rows) {
      if (row) {
        row.companies = row.company_id ? companyMap.get(row.company_id) || null : null;
        if (row.companies && row.companies.logo_url && !row.company_logo) {
          row.company_logo = `${row.companies.logo_url.split('?')[0]}?v=clean-v2`;
        }
        if (row.poster_url && typeof row.poster_url === 'string') {
          row.poster_url = `${row.poster_url.split('?')[0]}?v=clean-v2`;
        }
      }
    }
    return rows;
  }

  if (table === 'applications') {
    // 1. Batch load related job_listings & their companies
    const jobIds = [...new Set(rows.map((r) => r?.job_id).filter(Boolean))];
    let jobMap = new Map();
    if (jobIds.length > 0) {
      const placeholders = jobIds.map(() => '?').join(', ');
      const jobs = queryAll(`SELECT * FROM job_listings WHERE id IN (${placeholders})`, jobIds);
      const companyIds = [...new Set(jobs.map((j) => j?.company_id).filter(Boolean))];
      let companyMap = new Map();
      if (companyIds.length > 0) {
        const cPlaceholders = companyIds.map(() => '?').join(', ');
        const companies = queryAll(`SELECT * FROM companies WHERE id IN (${cPlaceholders})`, companyIds);
        companyMap = new Map(companies.map((c) => [c.id, c]));
      }
      for (const job of jobs) {
        if (job) {
          job.companies = job.company_id ? companyMap.get(job.company_id) || null : null;
          if (job.companies && job.companies.logo_url && !job.company_logo) {
            job.company_logo = `${job.companies.logo_url.split('?')[0]}?v=clean-v2`;
          }
          if (job.poster_url && typeof job.poster_url === 'string') {
            job.poster_url = `${job.poster_url.split('?')[0]}?v=clean-v2`;
          }
        }
      }
      jobMap = new Map(jobs.map((j) => [j.id, j]));
    }

    // 2. Batch load related seeker_profiles & their skills + education
    const seekerIds = [...new Set(rows.map((r) => r?.seeker_id).filter(Boolean))];
    let profileMap = new Map();
    if (seekerIds.length > 0) {
      const sPlaceholders = seekerIds.map(() => '?').join(', ');
      const profiles = queryAll(`SELECT * FROM seeker_profiles WHERE id IN (${sPlaceholders})`, seekerIds);
      const profIds = profiles.map((p) => p.id);
      let skillsMap = new Map();
      let eduMap = new Map();

      if (profIds.length > 0) {
        const pPlaceholders = profIds.map(() => '?').join(', ');
        const skills = queryAll(`SELECT * FROM seeker_skills WHERE seeker_id IN (${pPlaceholders})`, profIds);
        for (const s of skills) {
          if (!skillsMap.has(s.seeker_id)) skillsMap.set(s.seeker_id, []);
          skillsMap.get(s.seeker_id).push(s);
        }
        const edus = queryAll(`SELECT school_name, degree, seeker_id FROM seeker_education WHERE seeker_id IN (${pPlaceholders})`, profIds);
        for (const e of edus) {
          if (!eduMap.has(e.seeker_id)) eduMap.set(e.seeker_id, []);
          eduMap.get(e.seeker_id).push(e);
        }
      }

      for (const prof of profiles) {
        if (prof) {
          prof.seeker_skills = skillsMap.get(prof.id) || [];
          prof.seeker_education = eduMap.get(prof.id) || [];
        }
      }
      profileMap = new Map(profiles.map((p) => [p.id, p]));
    }

    // 3. Batch load interview_invitations (latest per application_id)
    const appIds = [...new Set(rows.map((r) => r?.id).filter(Boolean))];
    let invMap = new Map();
    if (appIds.length > 0) {
      const aPlaceholders = appIds.map(() => '?').join(', ');
      const invitations = queryAll(
        `SELECT * FROM interview_invitations WHERE application_id IN (${aPlaceholders}) ORDER BY created_at DESC`,
        appIds
      );
      for (const inv of invitations) {
        if (!invMap.has(inv.application_id)) {
          invMap.set(inv.application_id, inv);
        }
      }
    }

    // Assign mapped relations
    for (const row of rows) {
      if (!row) continue;
      row.job_listings = row.job_id ? jobMap.get(row.job_id) || null : null;
      row.seeker_profiles = row.seeker_id ? profileMap.get(row.seeker_id) || null : null;
      row.interview_invitations = row.id ? invMap.get(row.id) || null : null;
    }
    return rows;
  }

  if (table === 'seeker_profiles') {
    const profIds = [...new Set(rows.map((r) => r?.id).filter(Boolean))];
    let skillsMap = new Map();
    let eduMap = new Map();
    let expMap = new Map();

    if (profIds.length > 0) {
      const pPlaceholders = profIds.map(() => '?').join(', ');
      const skills = queryAll(`SELECT * FROM seeker_skills WHERE seeker_id IN (${pPlaceholders})`, profIds);
      for (const s of skills) {
        if (!skillsMap.has(s.seeker_id)) skillsMap.set(s.seeker_id, []);
        skillsMap.get(s.seeker_id).push(s);
      }
      const edus = queryAll(`SELECT school_name, degree, seeker_id FROM seeker_education WHERE seeker_id IN (${pPlaceholders})`, profIds);
      for (const e of edus) {
        if (!eduMap.has(e.seeker_id)) eduMap.set(e.seeker_id, []);
        eduMap.get(e.seeker_id).push(e);
      }
      const exps = queryAll(`SELECT * FROM seeker_experience WHERE seeker_id IN (${pPlaceholders})`, profIds);
      for (const ex of exps) {
        if (!expMap.has(ex.seeker_id)) expMap.set(ex.seeker_id, []);
        expMap.get(ex.seeker_id).push(ex);
      }
    }

    for (const row of rows) {
      if (!row) continue;
      row.seeker_skills = skillsMap.get(row.id) || [];
      row.seeker_education = eduMap.get(row.id) || [];
      row.seeker_experience = expMap.get(row.id) || [];
    }
    return rows;
  }

  if (table === 'talent_marketplace_posts') {
    const seekerIds = [...new Set(rows.map((r) => r?.seeker_id).filter(Boolean))];
    let profileMap = new Map();
    if (seekerIds.length > 0) {
      const sPlaceholders = seekerIds.map(() => '?').join(', ');
      const profiles = queryAll(`SELECT * FROM seeker_profiles WHERE id IN (${sPlaceholders})`, seekerIds);
      const profIds = profiles.map((p) => p.id);
      let skillsMap = new Map();
      let eduMap = new Map();

      if (profIds.length > 0) {
        const pPlaceholders = profIds.map(() => '?').join(', ');
        const skills = queryAll(`SELECT * FROM seeker_skills WHERE seeker_id IN (${pPlaceholders})`, profIds);
        for (const s of skills) {
          if (!skillsMap.has(s.seeker_id)) skillsMap.set(s.seeker_id, []);
          skillsMap.get(s.seeker_id).push(s);
        }
        const edus = queryAll(`SELECT school_name, degree, seeker_id FROM seeker_education WHERE seeker_id IN (${pPlaceholders})`, profIds);
        for (const e of edus) {
          if (!eduMap.has(e.seeker_id)) eduMap.set(e.seeker_id, []);
          eduMap.get(e.seeker_id).push(e);
        }
      }

      for (const prof of profiles) {
        if (prof) {
          prof.seeker_skills = skillsMap.get(prof.id) || [];
          prof.seeker_education = eduMap.get(prof.id) || [];
        }
      }
      profileMap = new Map(profiles.map((p) => [p.id, p]));
    }

    const candidateUserIds = [...new Set(
      rows.map((r) => r?.user_id).concat(Array.from(profileMap.values()).map((p) => p?.user_id)).filter(Boolean)
    )];
    let verifiedUserSet = new Set();
    if (candidateUserIds.length > 0) {
      try {
        const uPlaceholders = candidateUserIds.map(() => '?').join(', ');
        const verifiedDocs = queryAll(`
          SELECT applicant_user_id, count(DISTINCT document_type) as approved_count
          FROM applicant_documents
          WHERE applicant_user_id IN (${uPlaceholders})
            AND verification_status = 'approved'
            AND deleted_at IS NULL
          GROUP BY applicant_user_id
          HAVING approved_count >= 1
        `, candidateUserIds);
        verifiedUserSet = new Set(verifiedDocs.map((d) => d.applicant_user_id));
      } catch {}
    }

    for (const row of rows) {
      if (!row) continue;
      row.seeker_profiles = row.seeker_id ? profileMap.get(row.seeker_id) || null : null;
      row.bio = row.bio || row.bio_summary || '';
      row.bio_summary = row.bio_summary || row.bio || '';
      row.availability = row.availability || row.availability_status || 'fulltime';
      row.availability_status = row.availability_status || row.availability || 'available';
      if (typeof row.skills === 'string') {
        try {
          row.skills = JSON.parse(row.skills);
        } catch {
          row.skills = [];
        }
      }
      const isUserVerified = (row.user_id && verifiedUserSet.has(row.user_id)) ||
        (row.seeker_profiles?.user_id && verifiedUserSet.has(row.seeker_profiles.user_id));
      row.is_verified = Boolean(isUserVerified || row.is_verified || row.badge === 'TERVERIFIKASI' || row.badge === 'TOP TALENT');
      row.verification_status = row.is_verified ? 'fully_verified' : 'unverified';
      if (row.seeker_profiles) {
        row.seeker_profiles.is_verified = row.is_verified;
        row.seeker_profiles.verification_status = row.verification_status;
      }
    }
    return rows;
  }

  if (table === 'direct_job_offers') {
    const compIds = [...new Set(rows.map((r) => r?.company_id).filter(Boolean))];
    const seekerIds = [...new Set(rows.map((r) => r?.seeker_id).filter(Boolean))];
    let compMap = new Map();
    let profMap = new Map();

    if (compIds.length > 0) {
      const cPlaceholders = compIds.map(() => '?').join(', ');
      const comps = queryAll(`SELECT * FROM companies WHERE id IN (${cPlaceholders})`, compIds);
      compMap = new Map(comps.map((c) => [c.id, c]));
    }
    if (seekerIds.length > 0) {
      const sPlaceholders = seekerIds.map(() => '?').join(', ');
      const profs = queryAll(`SELECT * FROM seeker_profiles WHERE id IN (${sPlaceholders})`, seekerIds);
      profMap = new Map(profs.map((p) => [p.id, p]));
    }

    for (const row of rows) {
      if (!row) continue;
      row.companies = row.company_id ? compMap.get(row.company_id) || null : null;
      row.seeker_profiles = row.seeker_id ? profMap.get(row.seeker_id) || null : null;
    }
    return rows;
  }

  if (table === 'marketplace_products') {
    for (const row of rows) {
      if (!row) continue;
      if (typeof row.images === 'string') {
        try {
          row.images = JSON.parse(row.images);
        } catch {
          row.images = [];
        }
      }
    }
    return rows;
  }

  return rows;
}

export function enrichRowRelations(table, row) {
  if (!row) return row;
  const [enriched] = enrichRowsRelations(table, [row]);
  return enriched;
}


const ALLOWED_DB_TABLES = new Set([
  'users',
  'users_meta',
  'seeker_profiles',
  'seeker_education',
  'seeker_experience',
  'seeker_skills',
  'companies',
  'company_members',
  'job_listings',
  'applications',
  'interview_invitations',
  'notifications',
  'pages',
  'audit_logs',
  'feature_flags',
  'moderation_queue',
  'broadcast_campaigns',
  'ip_blocks',
  'admin_sessions',
  'user_devices',
  'user_preferences',
  'user_activity_logs',
  'web_traffic_logs',
  'analytics_snapshots',
  'talent_marketplace_posts',
  'direct_job_offers',
  'jasa_ads',
  'fb_scraped_posts',
  'marketplace_products',
  'marketplace_transactions',
]);

export async function handleDbQuery(req, res) {
  // Sliding window rate limiter: 600 req/min per IP/user; admins/superadmins are exempted
  const clientIp = getClientIp(req) || '127.0.0.1';
  const token = parseBearerToken(req);
  let callerId = null;
  let isAdminOrSuper = false;
  let callerRole = null;

  // 1. Verify admin privilege using central admin authenticator (supports JWT, local-admin tokens, and admin emails)
  const adminCheck = verifyAdminRequest(req);
  if (adminCheck.ok) {
    isAdminOrSuper = true;
    callerId = adminCheck.callerId;
    callerRole = adminCheck.callerMeta?.role || 'admin';
  } else if (token) {
    const decoded = verifyToken(token);
    if (decoded) {
      const uid = decoded.sub || decoded.userId;
      const callerMeta = uid ? queryOne('SELECT role, email, is_banned FROM users_meta WHERE id = ?', [uid]) : null;
      if (callerMeta?.is_banned) {
        return sendJson(res, 403, { error: { message: 'Akun Anda telah disuspend oleh administrator.' } });
      }
      callerId = uid;
      callerRole = callerMeta?.role || decoded.role || null;
      if (callerRole === 'admin' || callerRole === 'superadmin') {
        isAdminOrSuper = true;
      }
    }
  }

  const rateKey = callerId ? `user:${callerId}` : clientIp;
  const rateCheck = isAdminOrSuper
    ? { allowed: true, remaining: 9999, resetMs: 0, retryAfterSec: 0 }
    : dbRateLimiter.check(rateKey);

  if (!rateCheck.allowed) {
    return sendJson(res, 429, {
      error: {
        message: 'Terlalu banyak permintaan basis data. Batas kuota request tercapai. Silakan coba sesaat lagi.',
        code: 'RATE_LIMIT_EXCEEDED',
        retry_after: rateCheck.retryAfterSec,
      },
    });
  }

  const body = await parseJsonBody(req);
  const { table, action, data, filters = [], order, limit, range, onConflict, count } = body;

  if (!table || !ALLOWED_DB_TABLES.has(table)) {
    return sendJson(res, 400, { error: { message: 'Tabel tidak valid atau tidak terdaftar.' } });
  }

  // Validate onConflict early to prevent SQL injection attempts
  if (onConflict !== undefined && onConflict !== null) {
    const rawConflict = onConflict || 'id';
    const conflictKeys = String(rawConflict).split(',').map((k) => k.trim()).filter(Boolean);
    if (conflictKeys.length === 0 || conflictKeys.some((k) => !/^[a-zA-Z0-9_]+$/.test(k))) {
      return sendJson(res, 400, { error: { message: 'Kolom onConflict tidak valid.' } });
    }
  }

  const isMutation = action === 'insert' || action === 'update' || action === 'delete' || action === 'upsert';

  // Security Guard 1: direct mutation on users table is strictly forbidden via generic query endpoint
  if (table === 'users' && isMutation) {
    return sendJson(res, 403, { error: { message: 'Operasi modifikasi tabel users tidak diizinkan melalui endpoint ini.' } });
  }

  // Security Guard 2: audit_logs are immutable; update and delete are strictly forbidden
  if (table === 'audit_logs' && (action === 'update' || action === 'delete')) {
    return sendJson(res, 403, { error: { message: 'Catatan audit log bersifat permanen dan tidak dapat diubah atau dihapus.' } });
  }

  // audit_logs and admin_sessions select access protection
  if ((table === 'audit_logs' || table === 'admin_sessions') && action === 'select' && !isAdminOrSuper) {
    if (!token) {
      return sendJson(res, 401, { error: { message: `Autentikasi diperlukan untuk mengakses tabel ${table}.` } });
    }
    return sendJson(res, 403, { error: { message: `Akses ditolak: Hanya administrator yang dapat mengakses tabel ${table}.` } });
  }

  // Security Guard 3: administrative and operational tables require admin/superadmin token for mutations
  const ADMIN_ONLY_MUTATION_TABLES = new Set([
    'ip_blocks',
    'admin_sessions',
    'feature_flags',
    'pages',
    'moderation_queue',
    'broadcast_campaigns',
    'analytics_snapshots',
    'fb_scraped_posts',
  ]);
  if (ADMIN_ONLY_MUTATION_TABLES.has(table) && isMutation) {
    if (!isAdminOrSuper) {
      if (!token) {
        return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk memodifikasi tabel sistem.' } });
      }
      return sendJson(res, 403, { error: { message: 'Akses ditolak: Operasi ini memerlukan wewenang administrator.' } });
    }
  }

  // Security Guard 4: users_meta privilege escalation protection
  if (table === 'users_meta' && isMutation) {
    let callerRole = null;
    let callerUserId = null;
    if (token) {
      const decoded = verifyToken(token);
      callerUserId = decoded?.sub || decoded?.userId;
      if (callerUserId) {
        const callerMeta = queryOne('SELECT role FROM users_meta WHERE id = ?', [callerUserId]);
        callerRole = callerMeta?.role;
      }
    }

    const isAdminCaller = callerRole === 'admin' || callerRole === 'superadmin';

    if (!callerUserId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk memodifikasi metadata pengguna.' } });
    }

    if (!isAdminCaller) {
      if (action === 'delete' || action === 'insert' || action === 'upsert') {
        return sendJson(res, 403, { error: { message: 'Hanya administrator yang diizinkan mengelola akun pengguna.' } });
      }

      const payloadData = Array.isArray(data) ? data : [data];
      for (const item of payloadData) {
        if (item && ('role' in item || 'is_banned' in item)) {
          return sendJson(res, 403, { error: { message: 'Perubahan role atau status suspend hanya dapat dilakukan oleh administrator.' } });
        }
      }

      const idFilter = filters.find((f) => f.column === 'id' && f.op === 'eq');
      if (idFilter && idFilter.value !== callerUserId) {
        return sendJson(res, 403, { error: { message: 'Anda hanya dapat memperbarui metadata akun Anda sendiri.' } });
      }

      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Pembaruan metadata akun tanpa filter tidak diizinkan.' } });
      }
      const targetedMeta = queryAll(`SELECT id FROM users_meta ${whereSql}`, params);
      for (const row of targetedMeta) {
        if (row.id !== callerUserId) {
          return sendJson(res, 403, { error: { message: 'Anda hanya dapat memperbarui metadata akun Anda sendiri.' } });
        }
      }
    }
  }

  // Security Guard 5: job_listings IDOR protection for employers
  if (table === 'job_listings' && isMutation) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk memodifikasi lowongan kerja.' } });
    }

    if (!isAdminOrSuper) {
      if (callerRole !== 'employer') {
        return sendJson(res, 403, { error: { message: 'Akses ditolak: Hanya employer atau administrator yang dapat mengelola lowongan kerja.' } });
      }

      if (action === 'insert' || action === 'upsert') {
        const records = Array.isArray(data) ? data : [data];
        for (const item of records) {
          if (!item?.company_id) {
            return sendJson(res, 400, { error: { message: 'company_id wajib diisi untuk data lowongan kerja.' } });
          }
          const company = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [item.company_id, callerId]);
          const member = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [item.company_id, callerId]);
          if (!company && !member) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda hanya dapat membuat lowongan untuk perusahaan Anda sendiri (IDOR guard).' } });
          }
          if (item.id) {
            const existingJob = queryOne('SELECT id, company_id FROM job_listings WHERE id = ?', [item.id]);
            if (existingJob && existingJob.company_id) {
              const ownExisting = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [existingJob.company_id, callerId]);
              const memberExisting = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [existingJob.company_id, callerId]);
              if (!ownExisting && !memberExisting) {
                return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang menimpa lowongan perusahaan lain (IDOR guard).' } });
              }
            }
          }
        }
      }

      if (action === 'update' || action === 'delete') {
        const { whereSql, params } = buildWhereClause(filters);
        if (!whereSql) {
          return sendJson(res, 400, { error: { message: 'Operasi modifikasi lowongan tanpa filter tidak diizinkan.' } });
        }
        const targetedJobs = queryAll(`SELECT id, company_id FROM job_listings ${whereSql}`, params);
        for (const targetJob of targetedJobs) {
          if (targetJob.company_id) {
            const company = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [targetJob.company_id, callerId]);
            const member = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [targetJob.company_id, callerId]);
            if (!company && !member) {
              return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak memiliki wewenang atas lowongan perusahaan lain (IDOR guard).' } });
            }
          }
        }

        if (action === 'update' && data?.company_id) {
          const company = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [data.company_id, callerId]);
          const member = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [data.company_id, callerId]);
          if (!company && !member) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak dapat memindahkan lowongan ke perusahaan lain.' } });
          }
        }
      }
    }
  }

  // Security Guard 6: applications FSM transition & IDOR protection
  if (table === 'applications' && (action === 'insert' || action === 'upsert') && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk mengirim lamaran.' } });
    }
    const records = Array.isArray(data) ? data : [data];
    for (const item of records) {
      if (!item?.seeker_id) {
        return sendJson(res, 400, { error: { message: 'seeker_id wajib diisi untuk lamaran.' } });
      }
      const seeker = queryOne('SELECT id FROM seeker_profiles WHERE id = ? AND user_id = ?', [item.seeker_id, callerId]);
      if (!seeker) {
        return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda hanya dapat melamar menggunakan profil pencari kerja Anda sendiri (IDOR guard).' } });
      }
      if (item.status && item.status !== 'applied') {
        return sendJson(res, 400, {
          error: {
            message: `Status awal lamaran tidak boleh '${item.status}'.`,
            code: 'INVALID_STATUS_TRANSITION',
          },
        });
      }
      if (item.id) {
        const existingApp = queryOne('SELECT id FROM applications WHERE id = ?', [item.id]);
        if (existingApp) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang menimpa data lamaran yang sudah ada (IDOR guard).' } });
        }
      }
    }
  }

  if (table === 'applications' && (action === 'update' || action === 'delete')) {
    if (!callerId && !isAdminOrSuper) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk memperbarui lamaran.' } });
    }

    const { whereSql, params } = buildWhereClause(filters);
    if (!whereSql) {
      return sendJson(res, 400, { error: { message: 'Operasi modifikasi lamaran tanpa filter tidak diizinkan.' } });
    }

    const targetedApps = queryAll(`SELECT id, status, job_id, seeker_id FROM applications ${whereSql}`, params);

    if (action === 'update') {
      // FSM status transition validation
      if (data && data.status && !isAdminOrSuper) {
        const nextStatus = data.status;
        for (const targetApp of targetedApps) {
          const currentStatus = targetApp.status;
          if (currentStatus !== nextStatus) {
            const allowedTransitions = APPLICATION_STATUS_TRANSITIONS[currentStatus];
            if (!allowedTransitions || !allowedTransitions.has(nextStatus)) {
              return sendJson(res, 400, {
                error: {
                  message: `Transisi status dari '${currentStatus}' ke '${nextStatus}' tidak diizinkan oleh sistem seleksi.`,
                  code: 'INVALID_STATUS_TRANSITION',
                },
              });
            }
          }
        }
      }

      // Employer & Seeker IDOR guard on applications update
      if (!isAdminOrSuper) {
        for (const targetApp of targetedApps) {
          if (callerRole === 'employer') {
            const job = queryOne('SELECT company_id FROM job_listings WHERE id = ?', [targetApp.job_id]);
            if (job?.company_id) {
              const company = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [job.company_id, callerId]);
              const member = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [job.company_id, callerId]);
              if (!company && !member) {
                return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda bukan pemilik lowongan dari lamaran ini (IDOR guard).' } });
              }
            }
          } else {
            const seeker = targetApp.seeker_id
              ? queryOne('SELECT user_id FROM seeker_profiles WHERE id = ?', [targetApp.seeker_id])
              : null;
            if (!seeker || seeker.user_id !== callerId) {
              return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang memperbarui lamaran pengguna lain (IDOR guard).' } });
            }
          }
        }
      }
    } else if (action === 'delete' && !isAdminOrSuper) {
      for (const targetApp of targetedApps) {
        const seeker = targetApp.seeker_id
          ? queryOne('SELECT user_id FROM seeker_profiles WHERE id = ?', [targetApp.seeker_id])
          : null;
        const isSeekerOwner = Boolean(seeker && seeker.user_id === callerId);
        let isEmployerOwner = false;
        const job = targetApp.job_id
          ? queryOne('SELECT company_id FROM job_listings WHERE id = ?', [targetApp.job_id])
          : null;
        if (job?.company_id) {
          const company = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [job.company_id, callerId]);
          const member = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [job.company_id, callerId]);
          isEmployerOwner = Boolean(company || member);
        }
        if (!isSeekerOwner && !isEmployerOwner) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang menghapus lamaran ini (IDOR guard).' } });
        }
      }
    }
  }

  // Security Guard 7: companies IDOR protection
  if (table === 'companies' && isMutation && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk memodifikasi profil perusahaan.' } });
    }
    if (action === 'insert' || action === 'upsert') {
      const records = Array.isArray(data) ? data : [data];
      for (const item of records) {
        if (item?.user_id && item.user_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda hanya dapat mendaftarkan perusahaan untuk akun Anda sendiri (IDOR guard).' } });
        }
        if (item && item.id) {
          const existingComp = queryOne('SELECT id, user_id FROM companies WHERE id = ?', [item.id]);
          if (existingComp) {
            const isMember = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [existingComp.id, callerId]);
            if (existingComp.user_id !== callerId && !isMember) {
              return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak memiliki akses ke perusahaan ini (IDOR guard).' } });
            }
          }
        }
      }
    }
    if (action === 'update' || action === 'delete') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Modifikasi perusahaan tanpa filter tidak diizinkan.' } });
      }
      const targetedComps = queryAll(`SELECT id, user_id FROM companies ${whereSql}`, params);
      for (const comp of targetedComps) {
        const isOwner = comp.user_id === callerId;
        const isMember = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [comp.id, callerId]);
        if (!isOwner && !isMember) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak memiliki akses ke perusahaan ini (IDOR guard).' } });
        }
      }
      if (action === 'update' && data?.user_id && data.user_id !== callerId) {
        return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak dapat mengalihkan kepemilikan perusahaan ke user lain.' } });
      }
    }
  }

  // Security Guard 8: seeker_profiles and child tables IDOR protection
  if ((table === 'seeker_profiles' || table === 'seeker_education' || table === 'seeker_experience' || table === 'seeker_skills') && isMutation && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk memodifikasi profil pencari kerja.' } });
    }
    if (table === 'seeker_profiles') {
      if (action === 'insert' || action === 'upsert') {
        const records = Array.isArray(data) ? data : [data];
        for (const item of records) {
          if (item?.user_id && item.user_id !== callerId) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda hanya dapat membuat profil pencari kerja untuk akun Anda sendiri (IDOR guard).' } });
          }
          if (item?.id) {
            const existingProf = queryOne('SELECT id, user_id FROM seeker_profiles WHERE id = ?', [item.id]);
            if (existingProf && existingProf.user_id !== callerId) {
              return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang memodifikasi profil pengguna lain (IDOR guard).' } });
            }
          }
        }
      }
      if (action === 'update' || action === 'delete') {
        const { whereSql, params } = buildWhereClause(filters);
        if (!whereSql) {
          return sendJson(res, 400, { error: { message: 'Modifikasi profil pencari kerja tanpa filter tidak diizinkan.' } });
        }
        const targetedProfiles = queryAll(`SELECT id, user_id FROM seeker_profiles ${whereSql}`, params);
        for (const prof of targetedProfiles) {
          if (prof.user_id !== callerId) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang memodifikasi profil pengguna lain (IDOR guard).' } });
          }
        }
      }
    } else {
      // Child tables: seeker_education, seeker_experience, seeker_skills
      const callerSeeker = queryOne('SELECT id FROM seeker_profiles WHERE user_id = ?', [callerId]);
      if (!callerSeeker) {
        return sendJson(res, 403, { error: { message: 'Profil pencari kerja tidak ditemukan atau Anda tidak berwenang memodifikasi data ini (IDOR guard).' } });
      }
      if (action === 'insert' || action === 'upsert') {
        const records = Array.isArray(data) ? data : [data];
        for (const item of records) {
          if (item?.seeker_id && item.seeker_id !== callerSeeker.id) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda hanya dapat mengelola data profil Anda sendiri (IDOR guard).' } });
          }
          if (item?.id) {
            const existingRow = queryOne(`SELECT id, seeker_id FROM "${table}" WHERE id = ?`, [item.id]);
            if (existingRow && existingRow.seeker_id !== callerSeeker.id) {
              return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang memodifikasi data profil pengguna lain (IDOR guard).' } });
            }
          }
        }
      }
      if (action === 'update' || action === 'delete') {
        const { whereSql, params } = buildWhereClause(filters);
        if (!whereSql) {
          return sendJson(res, 400, { error: { message: 'Modifikasi riwayat pencari kerja tanpa filter tidak diizinkan.' } });
        }
        const targetedRows = queryAll(`SELECT id, seeker_id FROM "${table}" ${whereSql}`, params);
        for (const row of targetedRows) {
          if (row.seeker_id !== callerSeeker.id) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang memodifikasi data profil pengguna lain (IDOR guard).' } });
          }
        }
      }
    }
  }

  // Security Guard 9: interview_invitations IDOR protection
  if (table === 'interview_invitations' && isMutation && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk mengelola undangan interview.' } });
    }
    if (callerRole !== 'employer') {
      return sendJson(res, 403, { error: { message: 'Akses ditolak: Hanya employer atau administrator yang dapat membuat atau mengelola undangan interview.' } });
    }

    if (action === 'insert' || action === 'upsert') {
      const records = Array.isArray(data) ? data : [data];
      for (const item of records) {
        if (!item?.application_id) {
          return sendJson(res, 400, { error: { message: 'application_id wajib diisi untuk undangan interview.' } });
        }
        const app = queryOne('SELECT id, job_id FROM applications WHERE id = ?', [item.application_id]);
        if (!app) {
          return sendJson(res, 404, { error: { message: 'Lamaran tidak ditemukan.' } });
        }
        const job = queryOne('SELECT company_id FROM job_listings WHERE id = ?', [app.job_id]);
        if (job?.company_id) {
          const company = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [job.company_id, callerId]);
          const member = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [job.company_id, callerId]);
          if (!company && !member) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda bukan pemilik lowongan dari lamaran ini (IDOR guard).' } });
          }
        }
      }
    }

    if (action === 'update' || action === 'delete') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Modifikasi undangan interview tanpa filter tidak diizinkan.' } });
      }
      const targetedInvs = queryAll(`SELECT id, application_id FROM interview_invitations ${whereSql}`, params);
      for (const inv of targetedInvs) {
        const app = queryOne('SELECT job_id FROM applications WHERE id = ?', [inv.application_id]);
        if (app?.job_id) {
          const job = queryOne('SELECT company_id FROM job_listings WHERE id = ?', [app.job_id]);
          if (job?.company_id) {
            const company = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [job.company_id, callerId]);
            const member = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [job.company_id, callerId]);
            if (!company && !member) {
              return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak memiliki wewenang atas undangan interview dari perusahaan lain (IDOR guard).' } });
            }
          }
        }
      }
    }
  }

  // Security Guard 10: talent_marketplace_posts IDOR protection
  if (table === 'talent_marketplace_posts' && isMutation && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk memodifikasi postingan marketplace bakat.' } });
    }
    if (action === 'insert' || action === 'upsert') {
      const records = Array.isArray(data) ? data : [data];
      for (const item of records) {
        if (item?.user_id && item.user_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda hanya dapat memposting profil bakat milik Anda sendiri (IDOR guard).' } });
        }
        if (item?.id) {
          const existingPost = queryOne('SELECT id, user_id FROM talent_marketplace_posts WHERE id = ?', [item.id]);
          if (existingPost && existingPost.user_id !== callerId) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang menimpa postingan bakat pengguna lain (IDOR guard).' } });
          }
        }
      }
    }
    if (action === 'update' || action === 'delete') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Modifikasi postingan marketplace tanpa filter tidak diizinkan.' } });
      }
      const targetedPosts = queryAll(`SELECT id, user_id FROM talent_marketplace_posts ${whereSql}`, params);
      for (const post of targetedPosts) {
        if (post.user_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang memodifikasi postingan bakat milik pengguna lain (IDOR guard).' } });
        }
      }
    }
  }

  // Security Guard 11: direct_job_offers IDOR protection
  if (table === 'direct_job_offers' && isMutation && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk mengelola tawaran kerja langsung.' } });
    }
    if (action === 'insert' || action === 'upsert') {
      const records = Array.isArray(data) ? data : [data];
      for (const item of records) {
        if (!item?.company_id) {
          return sendJson(res, 400, { error: { message: 'company_id wajib diisi untuk direct job offer.' } });
        }
        const company = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [item.company_id, callerId]);
        const member = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [item.company_id, callerId]);
        if (!company && !member) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda hanya dapat mengirim penawaran kerja atas nama perusahaan Anda sendiri (IDOR guard).' } });
        }
        if (item.id) {
          const existingOffer = queryOne('SELECT id, company_id FROM direct_job_offers WHERE id = ?', [item.id]);
          if (existingOffer && existingOffer.company_id) {
            const ownExisting = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [existingOffer.company_id, callerId]);
            const memberExisting = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [existingOffer.company_id, callerId]);
            if (!ownExisting && !memberExisting) {
              return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang menimpa penawaran kerja perusahaan lain (IDOR guard).' } });
            }
          }
        }
      }
    }
    if (action === 'update' || action === 'delete') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Modifikasi tawaran kerja langsung tanpa filter tidak diizinkan.' } });
      }
      const targetedOffers = queryAll(`SELECT id, company_id, seeker_id FROM direct_job_offers ${whereSql}`, params);
      for (const offer of targetedOffers) {
        const company = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [offer.company_id, callerId]);
        const member = queryOne('SELECT id FROM company_members WHERE company_id = ? AND user_id = ?', [offer.company_id, callerId]);
        const isEmployerOwner = Boolean(company || member);

        // Seeker recipient check
        const seeker = queryOne('SELECT id FROM seeker_profiles WHERE id = ? AND user_id = ?', [offer.seeker_id, callerId]);
        const isSeekerRecipient = Boolean(seeker);

        if (action === 'delete' && !isEmployerOwner) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Hanya perusahaan pengirim atau administrator yang dapat membatalkan tawaran.' } });
        }
        if (action === 'update') {
          if (!isEmployerOwner && !isSeekerRecipient) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak memiliki akses ke penawaran kerja ini (IDOR guard).' } });
          }
          if (isSeekerRecipient && !isEmployerOwner) {
            // Seeker can only update status (accept/decline)
            const keys = Object.keys(data || {});
            const invalidKeys = keys.filter((k) => k !== 'status' && k !== 'updated_at');
            if (invalidKeys.length > 0) {
              return sendJson(res, 403, { error: { message: 'Pencari kerja hanya dapat mengubah status respon penawaran.' } });
            }
          }
        }
      }
    }
  }

  // Security Guard 12: marketplace_products IDOR protection
  if (table === 'marketplace_products' && isMutation && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk mengelola produk marketplace.' } });
    }
    if (action === 'insert' || action === 'upsert') {
      const records = Array.isArray(data) ? data : [data];
      for (const item of records) {
        if (item?.user_id && item.user_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda hanya dapat memposting produk marketplace milik Anda sendiri (IDOR guard).' } });
        }
        if (item?.id) {
          const existingProd = queryOne('SELECT id, user_id FROM marketplace_products WHERE id = ?', [item.id]);
          if (existingProd && existingProd.user_id !== callerId) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang menimpa produk marketplace milik pengguna lain (IDOR guard).' } });
          }
        }
      }
    }
    if (action === 'update' || action === 'delete') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Modifikasi produk marketplace tanpa filter tidak diizinkan.' } });
      }
      const targetedProds = queryAll(`SELECT id, user_id FROM marketplace_products ${whereSql}`, params);
      for (const prod of targetedProds) {
        if (prod.user_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang memodifikasi produk marketplace milik pengguna lain (IDOR guard).' } });
        }
      }
    }
  }

  // Security Guard 13: jasa_ads IDOR protection
  if (table === 'jasa_ads' && isMutation && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk mengelola iklan jasa.' } });
    }
    if (action === 'insert' || action === 'upsert') {
      const records = Array.isArray(data) ? data : [data];
      for (const item of records) {
        if (item?.user_id && item.user_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda hanya dapat memposting iklan jasa milik Anda sendiri (IDOR guard).' } });
        }
        if (item?.id) {
          const existingAd = queryOne('SELECT id, user_id FROM jasa_ads WHERE id = ?', [item.id]);
          if (existingAd && existingAd.user_id !== callerId) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang menimpa iklan jasa milik pengguna lain (IDOR guard).' } });
          }
        }
      }
    }
    if (action === 'update' || action === 'delete') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Modifikasi iklan jasa tanpa filter tidak diizinkan.' } });
      }
      const targetedAds = queryAll(`SELECT id, user_id FROM jasa_ads ${whereSql}`, params);
      for (const ad of targetedAds) {
        if (ad.user_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang memodifikasi iklan jasa milik pengguna lain (IDOR guard).' } });
        }
      }
    }
  }

  // Security Guard 14: marketplace_transactions IDOR protection
  if (table === 'marketplace_transactions' && isMutation && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk transaksi marketplace.' } });
    }
    if (action === 'insert' || action === 'upsert') {
      const records = Array.isArray(data) ? data : [data];
      for (const item of records) {
        if (item?.buyer_id && item.buyer_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda hanya dapat membuat transaksi atas nama Anda sendiri (IDOR guard).' } });
        }
        if (item?.id) {
          const existingTx = queryOne('SELECT id, buyer_id, seller_id FROM marketplace_transactions WHERE id = ?', [item.id]);
          if (existingTx && existingTx.buyer_id !== callerId && existingTx.seller_id !== callerId) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang menimpa transaksi pengguna lain (IDOR guard).' } });
          }
        }
      }
    }
    if (action === 'update' || action === 'delete') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Modifikasi transaksi tanpa filter tidak diizinkan.' } });
      }
      const targetedTxs = queryAll(`SELECT id, buyer_id, seller_id FROM marketplace_transactions ${whereSql}`, params);
      for (const tx of targetedTxs) {
        if (tx.buyer_id !== callerId && tx.seller_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda bukan partisipan dalam transaksi ini (IDOR guard).' } });
        }
      }
    }
  }

  // Security Guard 15: notifications IDOR protection
  if (table === 'notifications' && isMutation && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk memodifikasi notifikasi.' } });
    }
    if (action === 'insert' || action === 'upsert') {
      const records = Array.isArray(data) ? data : [data];
      for (const item of records) {
        if (item?.id) {
          const existingNotif = queryOne('SELECT id, user_id FROM notifications WHERE id = ?', [item.id]);
          if (existingNotif && existingNotif.user_id !== callerId) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak dapat menimpa notifikasi milik pengguna lain (IDOR guard).' } });
          }
        }
      }
    }
    if (action === 'update' || action === 'delete') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Modifikasi notifikasi tanpa filter tidak diizinkan.' } });
      }
      const targetedNotifs = queryAll(`SELECT id, user_id FROM notifications ${whereSql}`, params);
      for (const n of targetedNotifs) {
        if (n.user_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak dapat memodifikasi notifikasi milik pengguna lain (IDOR guard).' } });
        }
      }
    }
  }

  // Security Guard 16: company_members, user_devices, user_preferences, and telemetry log protection
  if (table === 'company_members' && isMutation && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk mengelola anggota perusahaan.' } });
    }
    if (action === 'insert' || action === 'upsert') {
      const records = Array.isArray(data) ? data : [data];
      for (const item of records) {
        if (!item?.company_id) {
          return sendJson(res, 400, { error: { message: 'company_id wajib diisi.' } });
        }
        const comp = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [item.company_id, callerId]);
        if (!comp) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Hanya pemilik perusahaan yang dapat mengelola anggota tim.' } });
        }
        if (item.id) {
          const existingMember = queryOne('SELECT id, company_id FROM company_members WHERE id = ?', [item.id]);
          if (existingMember) {
            const ownExistingComp = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [existingMember.company_id, callerId]);
            if (!ownExistingComp) {
              return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang menimpa anggota perusahaan lain.' } });
            }
          }
        }
      }
    }
    if (action === 'update' || action === 'delete') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Modifikasi anggota perusahaan tanpa filter tidak diizinkan.' } });
      }
      const rows = queryAll(`SELECT id, company_id FROM company_members ${whereSql}`, params);
      for (const r of rows) {
        const comp = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [r.company_id, callerId]);
        if (!comp) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang memodifikasi anggota perusahaan ini.' } });
        }
      }
    }
  }

  if ((table === 'user_devices' || table === 'user_preferences') && isMutation && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: 'Autentikasi diperlukan untuk memodifikasi preferensi atau perangkat pengguna.' } });
    }
    if (action === 'insert' || action === 'upsert') {
      const records = Array.isArray(data) ? data : [data];
      for (const item of records) {
        if (item?.user_id && item.user_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda hanya dapat mengelola data milik akun Anda sendiri.' } });
        }
        if (item?.id) {
          const existing = queryOne(`SELECT id, user_id FROM "${table}" WHERE id = ?`, [item.id]);
          if (existing && existing.user_id !== callerId) {
            return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang menimpa data pengguna lain.' } });
          }
        }
      }
    }
    if (action === 'update' || action === 'delete') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: `Modifikasi tabel ${table} tanpa filter tidak diizinkan.` } });
      }
      const rows = queryAll(`SELECT id, user_id FROM "${table}" ${whereSql}`, params);
      for (const r of rows) {
        if (r.user_id !== callerId) {
          return sendJson(res, 403, { error: { message: 'Akses ditolak: Anda tidak berwenang memodifikasi data pengguna lain.' } });
        }
      }
    }
  }

  if ((table === 'web_traffic_logs' || table === 'user_activity_logs') && (action === 'update' || action === 'delete') && !isAdminOrSuper) {
    if (!callerId) {
      return sendJson(res, 401, { error: { message: `Autentikasi diperlukan untuk memodifikasi ${table}.` } });
    }
    return sendJson(res, 403, { error: { message: `Akses ditolak: Log ${table} tidak dapat dimodifikasi oleh non-administrator.` } });
  }

  try {
    if (action === 'select') {
      // Security: ensure non-admin users only view their own notifications
      if (table === 'notifications' && !isAdminOrSuper) {
        if (!callerId) {
          return sendJson(res, 200, { data: [], count: 0, error: null });
        }
        const userFilters = filters.filter((f) => f.column === 'user_id');
        if (userFilters.some((f) => f.op !== 'eq' || f.value !== callerId)) {
          return sendJson(res, 200, { data: [], count: 0, error: null });
        }
        if (userFilters.length === 0) {
          filters.push({ column: 'user_id', op: 'eq', value: callerId });
        }
      }

      // In-Memory Query Cache for high-frequency public reads (Saran 5)
      const isPublicCacheableTable =
        table === 'job_listings' ||
        table === 'talent_marketplace_posts' ||
        table === 'companies' ||
        table === 'system_settings';

      const cacheKey = isPublicCacheableTable
        ? `select::${table}::${JSON.stringify({ filters, order, range, limit, count })}`
        : null;

      if (cacheKey && jobSearchCache && typeof jobSearchCache.get === 'function') {
        const cached = jobSearchCache.get(cacheKey);
        if (cached) {
          return sendJson(res, 200, cached);
        }
      }

      const { whereSql, params } = buildWhereClause(filters);
      let orderSql = '';
      if (order && order.column && /^[a-zA-Z0-9_]+$/.test(order.column)) {
        orderSql = `ORDER BY "${order.column}" ${order.ascending ? 'ASC' : 'DESC'}`;
      }

      let paginationSql = '';
      if (range && typeof range.from !== 'undefined' && typeof range.to !== 'undefined') {
        const from = Math.max(0, parseInt(range.from, 10) || 0);
        const to = Math.max(from, parseInt(range.to, 10) || 0);
        const limitCount = Math.max(1, Math.min(1000, to - from + 1));
        paginationSql = `LIMIT ${limitCount} OFFSET ${from}`;
      } else if (limit !== undefined && limit !== null) {
        const cleanLimit = Math.max(1, Math.min(1000, parseInt(limit, 10) || 50));
        paginationSql = `LIMIT ${cleanLimit}`;
      }

      let exactCount = null;
      if (count === 'exact') {
        const countRes = queryOne(`SELECT count(*) as c FROM "${table}" ${whereSql}`, params);
        exactCount = countRes ? countRes.c : 0;
      }

      const querySql = `SELECT * FROM "${table}" ${whereSql} ${orderSql} ${paginationSql}`;
      let rows = queryAll(querySql, params);

      // Expand joins in batch (eliminates N+1 query overhead)
      rows = enrichRowsRelations(table, rows);


      // Security: Never leak password_hash
      if (table === 'users') {
        rows.forEach((r) => {
          if (r && 'password_hash' in r) delete r.password_hash;
        });
      }

      const responsePayload = {
        data: rows,
        count: exactCount !== null ? exactCount : rows.length,
        error: null,
      };

      if (cacheKey && jobSearchCache && typeof jobSearchCache.set === 'function') {
        jobSearchCache.set(cacheKey, responsePayload, 30 * 1000); // 30 detik TTL
      }

      return sendJson(res, 200, responsePayload);
    }

    // Offload media payload if base64 before writing to SQLite
    async function offloadRecordMediaFields(targetTable, recordItem) {
      if (!recordItem || typeof recordItem !== 'object') return recordItem;
      const processedItem = { ...recordItem };

      if (targetTable === 'seeker_profiles' || targetTable === 'talent_marketplace_posts') {
        if (processedItem.photo_url && typeof processedItem.photo_url === 'string' && processedItem.photo_url.startsWith('data:image/')) {
          processedItem.photo_url = await offloadBase64Payload(processedItem.photo_url, 'avatars', 'avatar');
        }
        if (processedItem.resume_url && typeof processedItem.resume_url === 'string' && (processedItem.resume_url.startsWith('data:application/pdf') || processedItem.resume_url.startsWith('data:image/'))) {
          processedItem.resume_url = await offloadBase64Payload(processedItem.resume_url, 'resumes', 'resume');
        }
      }

      if (targetTable === 'companies') {
        if (processedItem.logo_url && typeof processedItem.logo_url === 'string' && processedItem.logo_url.startsWith('data:image/')) {
          processedItem.logo_url = await offloadBase64Payload(processedItem.logo_url, 'logos', 'logo');
        }
      }

      if (targetTable === 'job_listings') {
        if (processedItem.flyer_url && typeof processedItem.flyer_url === 'string' && processedItem.flyer_url.startsWith('data:image/')) {
          processedItem.flyer_url = await offloadBase64Payload(processedItem.flyer_url, 'flyers', 'flyer');
        }
      }

      return processedItem;
    }

    if (action === 'insert') {
      const records = Array.isArray(data) ? data : [data];
      const insertedRows = [];

      for (const item of records) {
        const row = await offloadRecordMediaFields(table, item);
        if (!row.id) row.id = crypto.randomUUID();
        const tablesWithoutCreatedAt = new Set(['applications', 'pages', 'feature_flags', 'admin_sessions']);
        if (!row.created_at && !tablesWithoutCreatedAt.has(table)) {
          row.created_at = new Date().toISOString();
        }
        if (table === 'applications' && !row.applied_at) {
          row.applied_at = new Date().toISOString();
        }
        if (!row.updated_at && (table === 'seeker_profiles' || table === 'companies' || table === 'job_listings' || table === 'applications' || table === 'pages' || table === 'feature_flags' || table === 'user_devices' || table === 'user_preferences')) {
          row.updated_at = new Date().toISOString();
        }

        // Field defaults to guarantee persistence and visibility in catalog queries
        if (table === 'job_listings') {
          if (!row.status) row.status = 'active';
          if (!row.expires_at) {
            const exp = new Date();
            exp.setDate(exp.getDate() + 30);
            row.expires_at = exp.toISOString();
          }
        }
        if (table === 'talent_marketplace_posts') {
          if (row.is_published === undefined || row.is_published === null) row.is_published = 1;
          if (!row.availability_status) row.availability_status = 'available';
          if (row.views_count === undefined || row.views_count === null) row.views_count = 0;
        }

        // Parse object or array JSON fields for SQLite storage
        const processed = {};
        for (const [k, v] of Object.entries(row)) {
          if (v !== null && typeof v === 'object') {
            processed[k] = JSON.stringify(v);
          } else if (typeof v === 'boolean') {
            processed[k] = v ? 1 : 0;
          } else {
            processed[k] = v;
          }
        }

        const keys = Object.keys(processed).filter((k) => /^[a-zA-Z0-9_]+$/.test(k));
        const placeholders = keys.map(() => '?').join(', ');
        const values = keys.map((k) => processed[k]);

        const sql = `INSERT OR REPLACE INTO "${table}" (${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${placeholders})`;
        execute(sql, values);

        const inserted = queryOne(`SELECT * FROM "${table}" WHERE id = ?`, [row.id]);
        insertedRows.push(enrichRowRelations(table, inserted));
      }

      if (table === 'job_listings' || table === 'jasa_ads' || table === 'talent_marketplace_posts' || table === 'companies' || table === 'seeker_profiles') {
        if (jobSearchCache && typeof jobSearchCache.clear === 'function') jobSearchCache.clear();
      }
      const result = Array.isArray(data) ? insertedRows : insertedRows[0];
      return sendJson(res, 200, { data: result, error: null });
    }

    if (action === 'update') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Update tanpa filter tidak diizinkan.' } });
      }

      // Gracefully handle empty updates as successful no-ops (ONLY after all security guards)
      if (!data || Object.keys(data).length === 0) {
        const existingRows = queryAll(`SELECT * FROM "${table}" ${whereSql}`, params);
        return sendJson(res, 200, { data: enrichRowsRelations(table, existingRows), error: null });
      }

      const updateData = await offloadRecordMediaFields(table, data);
      const setPairs = [];
      const setValues = [];

      for (const [k, v] of Object.entries(updateData)) {
        if (!/^[a-zA-Z0-9_]+$/.test(k)) continue;
        setPairs.push(`"${k}" = ?`);
        if (v !== null && typeof v === 'object') {
          setValues.push(JSON.stringify(v));
        } else if (typeof v === 'boolean') {
          setValues.push(v ? 1 : 0);
        } else {
          setValues.push(v);
        }
      }

      if (table === 'seeker_profiles' || table === 'companies' || table === 'job_listings' || table === 'applications' || table === 'pages') {
        if (!data.updated_at) {
          setPairs.push('"updated_at" = ?');
          setValues.push(new Date().toISOString());
        }
      }

      if (setPairs.length === 0) {
        const existingRows = queryAll(`SELECT * FROM "${table}" ${whereSql}`, params);
        return sendJson(res, 200, { data: enrichRowsRelations(table, existingRows), error: null });
      }

      const updateSql = `UPDATE "${table}" SET ${setPairs.join(', ')} ${whereSql}`;
      execute(updateSql, [...setValues, ...params]);

      // Security AUD-003: If user is suspended in users_meta, revoke all active refresh tokens immediately
      if (table === 'users_meta' && data && data.is_banned) {
        const targetUsers = queryAll(`SELECT id FROM users_meta ${whereSql}`, params);
        for (const tu of targetUsers) {
          execute('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?', [tu.id]);
        }
      }

      if (table === 'job_listings' || table === 'jasa_ads' || table === 'talent_marketplace_posts' || table === 'companies' || table === 'seeker_profiles') {
        if (jobSearchCache && typeof jobSearchCache.clear === 'function') jobSearchCache.clear();
      }
      const updatedRows = queryAll(`SELECT * FROM "${table}" ${whereSql}`, params);
      return sendJson(res, 200, { data: enrichRowsRelations(table, updatedRows), error: null });
    }

    if (action === 'delete') {
      const { whereSql, params } = buildWhereClause(filters);
      if (!whereSql) {
        return sendJson(res, 400, { error: { message: 'Delete tanpa filter tidak diizinkan.' } });
      }

      const toDelete = queryAll(`SELECT * FROM "${table}" ${whereSql}`, params);

      // Clean up dependent direct_job_offers references if deleting talent_marketplace_posts
      if (table === 'talent_marketplace_posts') {
        const toDeleteIds = toDelete.map((r) => r.id).filter(Boolean);
        if (toDeleteIds.length > 0) {
          const placeholders = toDeleteIds.map(() => '?').join(', ');
          try {
            execute(`DELETE FROM direct_job_offers WHERE post_id IN (${placeholders})`, toDeleteIds);
          } catch {
            // ignore if cascade already handled
          }
        }
      }

      // Clean up dependent user auth and profile references if deleting users_meta
      if (table === 'users_meta') {
        const toDeleteIds = toDelete.map((r) => r.id).filter(Boolean);
        if (toDeleteIds.length > 0) {
          const placeholders = toDeleteIds.map(() => '?').join(', ');
          try {
            execute(`DELETE FROM users WHERE id IN (${placeholders})`, toDeleteIds);
            execute(`DELETE FROM seeker_profiles WHERE user_id IN (${placeholders})`, toDeleteIds);
            execute(`DELETE FROM companies WHERE user_id IN (${placeholders})`, toDeleteIds);
          } catch {
            // ignore if cascade already handled
          }
        }
      }

      execute(`DELETE FROM "${table}" ${whereSql}`, params);

      if (table === 'job_listings' || table === 'jasa_ads' || table === 'talent_marketplace_posts' || table === 'companies' || table === 'seeker_profiles') {
        if (jobSearchCache && typeof jobSearchCache.clear === 'function') jobSearchCache.clear();
      }
      return sendJson(res, 200, { data: toDelete, error: null });
    }

    if (action === 'upsert') {
      const rawRecord = Array.isArray(data) ? data[0] : data;
      const record = await offloadRecordMediaFields(table, rawRecord);
      const rawConflict = onConflict || 'id';
      const conflictKeys = String(rawConflict).split(',').map((k) => k.trim()).filter(Boolean);

      // Security: Validate conflict keys against identifier injection
      if (conflictKeys.length === 0 || conflictKeys.some((k) => !/^[a-zA-Z0-9_]+$/.test(k))) {
        return sendJson(res, 400, { error: { message: 'Kolom onConflict tidak valid.' } });
      }

      const conflictWhere = conflictKeys.map((k) => `"${k}" = ?`).join(' AND ');
      const conflictValues = conflictKeys.map((k) => record[k]);
      const hasAllConflictValues = conflictValues.every((v) => v !== undefined && v !== null);

      const existing = hasAllConflictValues
        ? queryOne(`SELECT * FROM "${table}" WHERE ${conflictWhere}`, conflictValues)
        : null;

      if (existing) {
        const setPairs = [];
        const setValues = [];
        for (const [k, v] of Object.entries(record)) {
          if (!/^[a-zA-Z0-9_]+$/.test(k)) continue;
          if (conflictKeys.includes(k)) continue;
          setPairs.push(`"${k}" = ?`);
          setValues.push(v !== null && typeof v === 'object' ? JSON.stringify(v) : (typeof v === 'boolean' ? (v ? 1 : 0) : v));
        }
        if (table === 'seeker_profiles' || table === 'companies' || table === 'job_listings' || table === 'applications' || table === 'pages') {
          if (!record.updated_at) {
            setPairs.push('"updated_at" = ?');
            setValues.push(new Date().toISOString());
          }
        }
        if (setPairs.length > 0) {
          const sql = `UPDATE "${table}" SET ${setPairs.join(', ')} WHERE ${conflictWhere}`;
          execute(sql, [...setValues, ...conflictValues]);
        }
      } else {
        const row = { ...record };
        if (!row.id) row.id = crypto.randomUUID();
        const tablesWithoutCreatedAt = new Set(['applications', 'pages', 'feature_flags', 'admin_sessions']);
        if (!row.created_at && !tablesWithoutCreatedAt.has(table)) {
          row.created_at = new Date().toISOString();
        }
        if (table === 'applications' && !row.applied_at) {
          row.applied_at = new Date().toISOString();
        }
        if (!row.updated_at && (table === 'seeker_profiles' || table === 'companies' || table === 'job_listings' || table === 'applications' || table === 'pages' || table === 'feature_flags' || table === 'user_devices' || table === 'user_preferences')) {
          row.updated_at = new Date().toISOString();
        }

        // Field defaults to guarantee persistence and visibility in catalog queries
        if (table === 'job_listings') {
          if (!row.status) row.status = 'active';
          if (!row.expires_at) {
            const exp = new Date();
            exp.setDate(exp.getDate() + 30);
            row.expires_at = exp.toISOString();
          }
        }
        if (table === 'talent_marketplace_posts') {
          if (row.is_published === undefined || row.is_published === null) row.is_published = 1;
          if (!row.availability_status) row.availability_status = 'available';
          if (row.views_count === undefined || row.views_count === null) row.views_count = 0;
        }

        const keys = Object.keys(row).filter((k) => /^[a-zA-Z0-9_]+$/.test(k));
        const placeholders = keys.map(() => '?').join(', ');
        const values = keys.map((k) => (row[k] !== null && typeof row[k] === 'object' ? JSON.stringify(row[k]) : (typeof row[k] === 'boolean' ? (row[k] ? 1 : 0) : row[k])));

        const sql = `INSERT OR REPLACE INTO "${table}" (${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${placeholders})`;
        execute(sql, values);
      }

      if (table === 'job_listings' || table === 'jasa_ads' || table === 'talent_marketplace_posts' || table === 'companies' || table === 'seeker_profiles') {
        if (jobSearchCache && typeof jobSearchCache.clear === 'function') jobSearchCache.clear();
      }
      const resRow = hasAllConflictValues
        ? queryOne(`SELECT * FROM "${table}" WHERE ${conflictWhere}`, conflictValues)
        : (record.id ? queryOne(`SELECT * FROM "${table}" WHERE id = ?`, [record.id]) : null);

      return sendJson(res, 200, { data: enrichRowRelations(table, resRow), error: null });
    }

    return sendJson(res, 400, { error: { message: `Action '${action}' tidak didukung.` } });
  } catch (err) {
    console.error(`[localApiHandler] DB Query Error on table '${table}':`, err.message);
    return sendJson(res, 500, { error: { message: 'Terjadi kesalahan saat memproses permintaan data.' } });
  }
}
