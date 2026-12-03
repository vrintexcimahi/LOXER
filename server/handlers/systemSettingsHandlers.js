import {
  queryOne,
  queryAll,
  execute,
} from '../localDb.js';
import crypto from 'node:crypto';
import { jobSearchCache } from '../../services/resilienceService.js';
import {
  parseJsonBody,
  sendJson,
  verifyAdminRequest,
} from './shared.js';

export async function handleGetSystemSettings(req, res) {
  try {
    const row = queryOne("SELECT value, updated_at FROM system_settings WHERE key = 'global_config' LIMIT 1");
    if (!row || !row.value) {
      return sendJson(res, 200, { ok: true, settings: null, message: 'Default configuration active' });
    }
    let parsed = null;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      parsed = null;
    }
    return sendJson(res, 200, { ok: true, settings: parsed, updated_at: row.updated_at });
  } catch (err) {
    console.error('[handleGetSystemSettings Error]:', err);
    return sendJson(res, 500, { ok: false, message: 'Gagal memuat pengaturan sistem.' });
  }
}

export async function handleSaveSystemSettings(req, res) {
  try {
    const adminCheck = verifyAdminRequest(req);
    if (!adminCheck.ok) {
      return sendJson(res, adminCheck.status, { ok: false, message: adminCheck.message });
    }
    const actorId = adminCheck.callerId || 'admin';
    const actorEmail = adminCheck.callerMeta?.email || 'admin@loxer.app';
    const body = await parseJsonBody(req);
    if (!body || typeof body !== 'object') {
      return sendJson(res, 400, { ok: false, message: 'Data konfigurasi tidak valid.' });
    }

    const valueStr = JSON.stringify(body);
    const now = new Date().toISOString();

    // 1. Capture current setting before overwrite for rollback history
    try {
      const prev = queryOne("SELECT value, updated_at FROM system_settings WHERE key = 'global_config' LIMIT 1");
      if (prev && prev.value && prev.value !== valueStr) {
        execute(
          `INSERT INTO system_settings_revisions (id, setting_key, value, change_summary, actor_email, created_at)
           VALUES (?, 'global_config', ?, ?, ?, ?)`,
          [
            crypto.randomUUID(),
            prev.value,
            'Snapshot sebelum pembaruan konfigurasi',
            actorEmail,
            prev.updated_at || now,
          ]
        );
      }
    } catch (e) {
      // non-blocking
    }

    // 2. Persist new settings
    execute(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('global_config', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [valueStr, now]
    );
    if (jobSearchCache && typeof jobSearchCache.clear === 'function') {
      jobSearchCache.clear();
    }

    // 3. Save new revision snapshot
    try {
      execute(
        `INSERT INTO system_settings_revisions (id, setting_key, value, change_summary, actor_email, created_at)
         VALUES (?, 'global_config', ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          valueStr,
          'Pembaruan konfigurasi aktif',
          actorEmail,
          now,
        ]
      );
    } catch {
      // non-blocking
    }

    try {
      execute(
        `INSERT INTO audit_logs (id, admin_id, admin_email, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, 'update_system_settings', 'system_settings', 'global_config', ?, ?)`,
        [
          crypto.randomUUID(),
          actorId,
          actorEmail,
          JSON.stringify({ updated_at: now }),
          now,
        ]
      );
    } catch {
      // non-blocking
    }

    return sendJson(res, 200, {
      ok: true,
      message: 'Pengaturan sistem level-max berhasil disimpan ke database!',
      updated_at: now,
    });
  } catch (err) {
    console.error('[handleSaveSystemSettings Error]:', err);
    return sendJson(res, 500, { ok: false, message: err.message || 'Gagal menyimpan pengaturan sistem.' });
  }
}

export async function handleGetSystemSettingsHistory(req, res) {
  try {
    const adminCheck = verifyAdminRequest(req);
    if (!adminCheck.ok) {
      return sendJson(res, adminCheck.status, { ok: false, message: adminCheck.message });
    }
    const rows = queryAll(
      `SELECT id, setting_key, change_summary, actor_email, created_at, length(value) as payload_size
       FROM system_settings_revisions
       WHERE setting_key = 'global_config'
       ORDER BY created_at DESC
       LIMIT 25`
    );
    return sendJson(res, 200, { ok: true, history: rows || [] });
  } catch (err) {
    console.error('[handleGetSystemSettingsHistory Error]:', err);
    return sendJson(res, 500, { ok: false, message: 'Gagal memuat riwayat revisi konfigurasi.' });
  }
}

export async function handleRollbackSystemSettings(req, res) {
  try {
    const adminCheck = verifyAdminRequest(req);
    if (!adminCheck.ok) {
      return sendJson(res, adminCheck.status, { ok: false, message: adminCheck.message });
    }
    const actorId = adminCheck.callerId || 'admin';
    const actorEmail = adminCheck.callerMeta?.email || 'admin@loxer.app';
    const body = await parseJsonBody(req);
    const revisionId = body?.revision_id;
    if (!revisionId) {
      return sendJson(res, 400, { ok: false, message: 'ID revisi harus disertakan.' });
    }

    const revRow = queryOne(
      "SELECT value, setting_key, created_at FROM system_settings_revisions WHERE id = ? LIMIT 1",
      [revisionId]
    );
    if (!revRow || !revRow.value) {
      return sendJson(res, 404, { ok: false, message: 'Revisi konfigurasi tidak ditemukan.' });
    }

    const now = new Date().toISOString();
    execute(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('global_config', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [revRow.value, now]
    );
    if (jobSearchCache && typeof jobSearchCache.clear === 'function') {
      jobSearchCache.clear();
    }

    // Record rollback action in revisions
    try {
      execute(
        `INSERT INTO system_settings_revisions (id, setting_key, value, change_summary, actor_email, created_at)
         VALUES (?, 'global_config', ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          revRow.value,
          `Rollback ke snapshot tanggal ${revRow.created_at}`,
          actorEmail,
          now,
        ]
      );
    } catch {
      // non-blocking
    }

    // Audit log
    try {
      execute(
        `INSERT INTO audit_logs (id, admin_id, admin_email, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, 'rollback_system_settings', 'system_settings', 'global_config', ?, ?)`,
        [
          crypto.randomUUID(),
          actorId,
          actorEmail,
          JSON.stringify({ restored_from_revision: revisionId, target_date: revRow.created_at }),
          now,
        ]
      );
    } catch {
      // ignore
    }

    let parsed = null;
    try {
      parsed = JSON.parse(revRow.value);
    } catch {
      parsed = null;
    }

    return sendJson(res, 200, {
      ok: true,
      message: `Konfigurasi berhasil dipulihkan ke versi ${new Date(revRow.created_at).toLocaleString('id-ID')}!`,
      settings: parsed,
      updated_at: now,
    });
  } catch (err) {
    console.error('[handleRollbackSystemSettings Error]:', err);
    return sendJson(res, 500, { ok: false, message: err.message || 'Gagal memulihkan versi konfigurasi.' });
  }
}
