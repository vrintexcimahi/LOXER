import {
  queryOne,
  queryAll,
  execute,
  verifyToken,
  createDatabaseSnapshot,
  createEncryptedDatabaseSnapshot,
  listDatabaseSnapshots,
  getSnapshotFilePath,
  restoreDatabaseSnapshot,
  restoreEncryptedDatabaseSnapshot,
  extendJobListing,
  optimizeLocalDatabase,
} from '../localDb.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { jobSearchCache } from '../../services/resilienceService.js';
import {
  parseBearerToken,
  parseJsonBody,
  sendJson,
  verifyAdminRequest,
} from './shared.js';

export async function handleVoidStaleApplications(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  const body = await parseJsonBody(req);
  const parsedThreshold = parseInt(String(body.days_threshold ?? '30'), 10);
  const daysThreshold = Math.min(3650, Math.max(1, Number.isFinite(parsedThreshold) ? parsedThreshold : 30));
  const dryRun = body.dry_run === true;

  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - daysThreshold);
  const cutoffISO = cutoffDate.toISOString();

  // Cari lamaran yang masih 'applied' atau 'reviewed' dan lebih lama dari threshold
  const staleApps = queryAll(
    `SELECT id, job_id, seeker_id, status, applied_at FROM applications
     WHERE status IN ('applied', 'reviewed')
     AND applied_at < ?
     ORDER BY applied_at ASC`,
    [cutoffISO]
  );

  if (dryRun) {
    return sendJson(res, 200, {
      ok: true,
      dry_run: true,
      days_threshold: daysThreshold,
      cutoff_date: cutoffISO,
      stale_count: staleApps.length,
      stale_ids: staleApps.map((a) => a.id),
    });
  }

  if (staleApps.length === 0) {
    return sendJson(res, 200, { ok: true, voided: 0, message: 'Tidak ada lamaran kadaluarsa.' });
  }

  const now = new Date().toISOString();
  const ids = staleApps.map((a) => a.id);
  const placeholders = ids.map(() => '?').join(', ');

  execute(
    `UPDATE applications SET status = 'expired', updated_at = ? WHERE id IN (${placeholders})`,
    [now, ...ids]
  );

  // Audit log
  try {
    execute(
      `INSERT INTO audit_logs (id, admin_id, admin_email, action, target_type, target_id, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        auth.callerId || 'admin',
        auth.callerMeta?.email || auth.callerEmail || '',
        'void_stale_applications',
        'applications',
        'bulk',
        JSON.stringify({ voided: ids.length, days_threshold: daysThreshold, ids }),
        now,
      ]
    );
  } catch { /* audit log gagal tidak boleh membatalkan operasi utama */ }

  return sendJson(res, 200, {
    ok: true,
    voided: ids.length,
    days_threshold: daysThreshold,
    cutoff_date: cutoffISO,
    voided_ids: ids,
  });
}

// ---------------------------------------------------------------------------
// Database Snapshot Handlers (Superadmin / Admin)
// ---------------------------------------------------------------------------

export async function handleAdminListSnapshots(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  const snapshots = listDatabaseSnapshots();
  return sendJson(res, 200, { ok: true, snapshots });
}

export async function handleAdminCreateSnapshot(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }
  const { callerId, callerMeta } = auth;

  const body = await parseJsonBody(req);
  const label = body.label || 'manual';

  try {
    let snapshot;
    if (body.encrypt === true || body.passphrase) {
      if (!body.passphrase || typeof body.passphrase !== 'string' || body.passphrase.length < 8) {
        return sendJson(res, 400, { message: 'Passphrase enkripsi harus memiliki minimal 8 karakter.' });
      }
      snapshot = createEncryptedDatabaseSnapshot(body.passphrase, label);
    } else {
      snapshot = createDatabaseSnapshot(label);
    }

    try {
      execute(
        `INSERT INTO audit_logs (id, admin_id, admin_email, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          callerId,
          callerMeta?.email || '',
          snapshot.isEncrypted ? 'create_encrypted_database_snapshot' : 'create_database_snapshot',
          'database',
          snapshot.filename,
          JSON.stringify({ sizeBytes: snapshot.sizeBytes, filename: snapshot.filename, isEncrypted: Boolean(snapshot.isEncrypted) }),
          new Date().toISOString(),
        ]
      );
    } catch {
      // audit log failure non-blocking
    }

    return sendJson(res, 200, { ok: true, snapshot });
  } catch (err) {
    return sendJson(res, 500, { message: err.message });
  }
}

export async function handleAdminDownloadSnapshot(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  const urlObj = new URL(req.url, 'http://localhost');
  const filename = urlObj.searchParams.get('file') || '';
  const fullPath = getSnapshotFilePath(filename);

  if (!fullPath) {
    return sendJson(res, 404, { message: 'Berkas snapshot tidak ditemukan atau nama berkas tidak valid.' });
  }

  try {
    const stat = fs.statSync(fullPath);
    const safeFilename = path.basename(fullPath).replace(/["\r\n]/g, '');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/x-sqlite3');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.setHeader('Content-Length', stat.size);
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const stream = fs.createReadStream(fullPath);
    stream.on('error', (streamErr) => {
      console.error('[Snapshot Download Stream Error]:', streamErr.message);
      if (!res.headersSent) {
        sendJson(res, 500, { message: 'Gagal membaca berkas snapshot.' });
      }
    });
    stream.pipe(res);
  } catch (err) {
    return sendJson(res, 404, { message: 'Berkas snapshot tidak dapat diakses atau tidak ditemukan.' });
  }
}

export async function handleAdminRestoreSnapshot(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }
  const { callerId, callerMeta } = auth;

  const body = await parseJsonBody(req);
  const filename = body.filename || '';
  if (!filename) {
    return sendJson(res, 400, { message: 'Nama berkas snapshot wajib diisi.' });
  }

  try {
    let result;
    if (filename.endsWith('.enc.db')) {
      if (!body.passphrase) {
        return sendJson(res, 400, { message: 'Passphrase diperlukan untuk mendekripsi berkas snapshot terenkripsi.' });
      }
      result = restoreEncryptedDatabaseSnapshot(filename, body.passphrase);
    } else {
      result = restoreDatabaseSnapshot(filename);
    }

    try {
      execute(
        `INSERT INTO audit_logs (id, admin_id, admin_email, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          callerId,
          callerMeta?.email || '',
          'restore_database_snapshot',
          'database',
          filename,
          JSON.stringify({ restoredFile: filename }),
          new Date().toISOString(),
        ]
      );
    } catch {
      // audit log non-blocking
    }

    return sendJson(res, 200, { ok: true, message: `Basis data berhasil dipulihkan dari snapshot ${filename}.`, result });
  } catch (err) {
    return sendJson(res, 500, { message: err.message || 'Gagal memulihkan database dari snapshot.' });
  }
}

export async function handleAdminOptimizeDb(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }
  const { callerId, callerMeta } = auth;

  try {
    const stats = optimizeLocalDatabase();

    try {
      execute(
        `INSERT INTO audit_logs (id, admin_id, admin_email, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          callerId,
          callerMeta?.email || '',
          'optimize_database',
          'database',
          'sqlite',
          JSON.stringify(stats),
          new Date().toISOString(),
        ]
      );
    } catch {
      // audit log non-blocking
    }

    return sendJson(res, 200, { ok: true, message: 'Optimasi basis data SQLite dan WAL truncate berhasil.', stats });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: { message: err.message || 'Gagal menjalankan optimasi basis data.' } });
  }
}

// ---------------------------------------------------------------------------
// Employer Job Expiry Extension Handler
// ---------------------------------------------------------------------------
export async function handleExtendJobListing(req, res) {
  const token = parseBearerToken(req);
  if (!token) return sendJson(res, 401, { message: 'Unauthorized' });

  const tokenPayload = verifyToken(token);
  const callerId = tokenPayload?.sub || tokenPayload?.userId;
  if (!callerId) return sendJson(res, 401, { message: 'Unauthorized' });

  const callerMeta = queryOne('SELECT role FROM users_meta WHERE id = ?', [callerId]);
  if (!callerMeta || (callerMeta.role !== 'employer' && callerMeta.role !== 'admin' && callerMeta.role !== 'superadmin')) {
    return sendJson(res, 403, { message: 'Akses ditolak: Hanya employer atau admin yang dapat memperpanjang lowongan.' });
  }

  const body = await parseJsonBody(req);
  const jobId = body.jobId || body.id;
  const parsedDays = parseInt(String(body.days ?? '30'), 10);
  const daysToAdd = Math.min(365, Math.max(1, Number.isFinite(parsedDays) ? parsedDays : 30));

  if (!jobId) {
    return sendJson(res, 400, { message: 'jobId wajib diisi.' });
  }

  // IDOR check: if employer, ensure they own the company of this job
  if (callerMeta.role === 'employer') {
    const job = queryOne('SELECT company_id FROM job_listings WHERE id = ?', [jobId]);
    if (!job) {
      return sendJson(res, 404, { message: 'Lowongan tidak ditemukan.' });
    }
    const company = queryOne('SELECT id FROM companies WHERE id = ? AND user_id = ?', [job.company_id, callerId]);
    if (!company) {
      return sendJson(res, 403, { message: 'IDOR Guard: Anda tidak memiliki wewenang memperpanjang lowongan perusahaan lain.' });
    }
  }

  const success = extendJobListing(jobId, daysToAdd);
  if (!success) {
    return sendJson(res, 404, { message: 'Lowongan tidak ditemukan atau gagal diperpanjang.' });
  }

  // Clear hot cache so the updated expiry is reflected immediately
  try {
    if (jobSearchCache && typeof jobSearchCache.clear === 'function') {
      jobSearchCache.clear();
    }
  } catch {
    // ignore
  }

  const updatedJob = queryOne('SELECT id, title, expires_at, status FROM job_listings WHERE id = ?', [jobId]);
  return sendJson(res, 200, { ok: true, extended: true, job: updatedJob });
}
