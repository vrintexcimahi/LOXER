import {
  getLocalDb,
} from '../localDb.js';
import fs from 'node:fs';
import {
  getApplicantDocumentsData,
  saveApplicantDocument,
  getAuthorizedDocumentFile,
  deleteApplicantDocument,
  getAdminVerificationQueue,
  getAdminDocumentDetail,
  adminApproveDocument,
  adminRequestCorrection,
  extractDocumentOcrWithAi,
  syncOcrDataToSeekerProfile,
} from '../documentVerificationService.js';
import {
  verifyUserToken,
  parseJsonBody,
  sendJson,
  verifyAdminRequest,
} from './shared.js';

export async function handleGetMyDocuments(req, res) {
  const user = verifyUserToken(req);
  if (!user) {
    return sendJson(res, 401, { message: 'Unauthorized: Sesi pengguna tidak ditemukan.' });
  }
  try {
    const db = getLocalDb();
    const data = getApplicantDocumentsData(db, user.id);
    return sendJson(res, 200, { ok: true, data });
  } catch (err) {
    console.error('[handleGetMyDocuments] Error:', err);
    return sendJson(res, err.status || 500, { message: err.message || 'Gagal memuat dokumen pelamar.' });
  }
}

export async function handleUploadMyDocument(req, res) {
  const user = verifyUserToken(req);
  if (!user) {
    return sendJson(res, 401, { message: 'Unauthorized: Sesi pengguna tidak ditemukan.' });
  }
  try {
    const body = await parseJsonBody(req);
    const db = getLocalDb();
    const result = saveApplicantDocument(db, user.id, body);
    return sendJson(res, 201, {
      ok: true,
      message: 'Dokumen berhasil diunggah.',
      data: result,
    });
  } catch (err) {
    console.error('[handleUploadMyDocument] Error:', err);
    return sendJson(res, err.status || 400, { message: err.message || 'Gagal mengunggah dokumen.' });
  }
}

export async function handleGetMyDocumentDetail(req, res, documentId) {
  const user = verifyUserToken(req);
  if (!user) {
    return sendJson(res, 401, { message: 'Unauthorized: Sesi pengguna tidak ditemukan.' });
  }
  try {
    const db = getLocalDb();
    const doc = db.prepare(`
      SELECT id, document_type, original_filename, mime_type, file_size, version_number,
             verification_status, uploaded_at, reviewed_at, rejection_reason
      FROM applicant_documents
      WHERE id = ? AND applicant_user_id = ? AND deleted_at IS NULL
    `).get(documentId, user.id);
    if (!doc) {
      return sendJson(res, 404, { message: 'Dokumen tidak ditemukan.' });
    }
    return sendJson(res, 200, { ok: true, document: doc });
  } catch (err) {
    return sendJson(res, err.status || 500, { message: err.message || 'Gagal mengambil detail dokumen.' });
  }
}

export async function handleGetMyDocumentContent(req, res, documentId) {
  const user = verifyUserToken(req);
  if (!user) {
    return sendJson(res, 401, { message: 'Unauthorized: Sesi pengguna tidak ditemukan.' });
  }
  try {
    const db = getLocalDb();
    const fileInfo = getAuthorizedDocumentFile(db, documentId, user, false);
    if (!res.headersSent) {
      const safeName = String(fileInfo.originalFilename || 'document').replace(/["\r\n\\]/g, '_');
      res.statusCode = 200;
      res.setHeader('Content-Type', fileInfo.mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
      res.setHeader('Content-Length', fileInfo.fileSize);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
    }
    const stream = fs.createReadStream(fileInfo.filePath);
    stream.on('error', (streamErr) => {
      console.error('[handleGetMyDocumentContent] Stream error:', streamErr);
      if (!res.headersSent) sendJson(res, 500, { message: 'Gagal membaca berkas dokumen.' });
    });
    return stream.pipe(res);
  } catch (err) {
    return sendJson(res, err.status || 500, { message: err.message || 'Gagal memuat berkas dokumen.' });
  }
}

export async function handleDeleteMyDocument(req, res, documentId) {
  const user = verifyUserToken(req);
  if (!user) {
    return sendJson(res, 401, { message: 'Unauthorized: Sesi pengguna tidak ditemukan.' });
  }
  try {
    const db = getLocalDb();
    const updatedSummary = deleteApplicantDocument(db, user.id, documentId);
    return sendJson(res, 200, {
      ok: true,
      message: 'Dokumen berhasil dihapus.',
      summary: updatedSummary,
    });
  } catch (err) {
    return sendJson(res, err.status || 400, { message: err.message || 'Gagal menghapus dokumen.' });
  }
}

export async function handleMyDocumentOcr(req, res, documentId) {
  const user = verifyUserToken(req);
  if (!user) {
    return sendJson(res, 401, { message: 'Unauthorized: Sesi pengguna tidak ditemukan.' });
  }
  try {
    const db = getLocalDb();
    const doc = db.prepare('SELECT id, applicant_user_id FROM applicant_documents WHERE id = ? AND deleted_at IS NULL').get(documentId);
    if (!doc) {
      return sendJson(res, 404, { message: 'Dokumen tidak ditemukan.' });
    }
    if (doc.applicant_user_id !== user.id) {
      return sendJson(res, 403, { message: 'Akses ditolak: Bukan pemilik dokumen.' });
    }
    const result = await extractDocumentOcrWithAi(db, user.id, documentId);
    return sendJson(res, 200, {
      ok: true,
      message: 'Audit AI OCR berhasil.',
      data: result,
    });
  } catch (err) {
    console.error('[handleMyDocumentOcr] Error:', err);
    return sendJson(res, err.status || 500, { message: err.message || 'Gagal mengekstrak OCR dokumen.' });
  }
}

export async function handleSyncMyDocumentProfile(req, res, documentId) {
  const user = verifyUserToken(req);
  if (!user) {
    return sendJson(res, 401, { message: 'Unauthorized: Sesi pengguna tidak ditemukan.' });
  }
  try {
    const body = await parseJsonBody(req);
    const db = getLocalDb();
    const doc = db.prepare('SELECT id, applicant_user_id FROM applicant_documents WHERE id = ? AND deleted_at IS NULL').get(documentId);
    if (!doc) {
      return sendJson(res, 404, { message: 'Dokumen tidak ditemukan.' });
    }
    if (doc.applicant_user_id !== user.id) {
      return sendJson(res, 403, { message: 'Akses ditolak: Bukan pemilik dokumen.' });
    }
    const ocrData = body.ocr_data || body;
    const result = syncOcrDataToSeekerProfile(db, user.id, ocrData);
    return sendJson(res, 200, {
      ok: true,
      message: 'Profil pelamar berhasil diperbarui dari data KTP.',
      data: result,
    });
  } catch (err) {
    console.error('[handleSyncMyDocumentProfile] Error:', err);
    return sendJson(res, err.status || 400, { message: err.message || 'Gagal menyinkronkan profil pelamar.' });
  }
}

export async function handleGetAdminDocumentVerifications(req, res) {
  const adminCheck = verifyAdminRequest(req);
  if (!adminCheck.ok) {
    return sendJson(res, adminCheck.status || 401, { message: adminCheck.message });
  }
  try {
    const requestUrl = new URL(req.url, 'http://localhost');
    const filters = {
      search: requestUrl.searchParams.get('search') || '',
      status: requestUrl.searchParams.get('status') || '',
      category: requestUrl.searchParams.get('category') || '',
      page: parseInt(requestUrl.searchParams.get('page') || '1', 10),
      limit: parseInt(requestUrl.searchParams.get('limit') || '20', 10),
    };
    const db = getLocalDb();
    const result = getAdminVerificationQueue(db, filters);
    return sendJson(res, 200, { ok: true, data: result });
  } catch (err) {
    console.error('[handleGetAdminDocumentVerifications] Error:', err);
    return sendJson(res, err.status || 500, { message: err.message || 'Gagal memuat antrean verifikasi dokumen.' });
  }
}

export async function handleGetAdminDocumentDetail(req, res, documentId) {
  const adminCheck = verifyAdminRequest(req);
  if (!adminCheck.ok) {
    return sendJson(res, adminCheck.status || 401, { message: adminCheck.message });
  }
  try {
    const db = getLocalDb();
    const data = getAdminDocumentDetail(db, documentId);
    return sendJson(res, 200, { ok: true, data });
  } catch (err) {
    return sendJson(res, err.status || 500, { message: err.message || 'Gagal memuat rincian verifikasi dokumen.' });
  }
}

export async function handleGetAdminDocumentContent(req, res, documentId) {
  const adminCheck = verifyAdminRequest(req);
  if (!adminCheck.ok) {
    return sendJson(res, adminCheck.status || 401, { message: adminCheck.message });
  }
  try {
    const db = getLocalDb();
    const fileInfo = getAuthorizedDocumentFile(db, documentId, { id: adminCheck.callerId }, true);
    if (!res.headersSent) {
      const safeName = String(fileInfo.originalFilename || 'document').replace(/["\r\n\\]/g, '_');
      res.statusCode = 200;
      res.setHeader('Content-Type', fileInfo.mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
      res.setHeader('Content-Length', fileInfo.fileSize);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
    }
    const stream = fs.createReadStream(fileInfo.filePath);
    stream.on('error', (streamErr) => {
      console.error('[handleGetAdminDocumentContent] Stream error:', streamErr);
      if (!res.headersSent) sendJson(res, 500, { message: 'Gagal membaca berkas dokumen.' });
    });
    return stream.pipe(res);
  } catch (err) {
    return sendJson(res, err.status || 500, { message: err.message || 'Gagal memuat berkas dokumen admin.' });
  }
}

export async function handleAdminApproveDocument(req, res, documentId) {
  const adminCheck = verifyAdminRequest(req);
  if (!adminCheck.ok) {
    return sendJson(res, adminCheck.status || 401, { message: adminCheck.message });
  }
  try {
    const body = await parseJsonBody(req);
    const db = getLocalDb();
    const result = adminApproveDocument(db, adminCheck.callerId, documentId, body);
    return sendJson(res, 200, {
      ok: true,
      message: 'Dokumen berhasil disetujui resmi.',
      data: result,
    });
  } catch (err) {
    console.error('[handleAdminApproveDocument] Error:', err);
    return sendJson(res, err.status || 400, { message: err.message || 'Gagal menyetujui dokumen.' });
  }
}

export async function handleAdminRequestCorrection(req, res, documentId) {
  const adminCheck = verifyAdminRequest(req);
  if (!adminCheck.ok) {
    return sendJson(res, adminCheck.status || 401, { message: adminCheck.message });
  }
  try {
    const body = await parseJsonBody(req);
    const db = getLocalDb();
    const result = adminRequestCorrection(db, adminCheck.callerId, documentId, body);
    return sendJson(res, 200, {
      ok: true,
      message: 'Permintaan perbaikan berhasil dikirim ke pelamar.',
      data: result,
    });
  } catch (err) {
    console.error('[handleAdminRequestCorrection] Error:', err);
    return sendJson(res, err.status || 400, { message: err.message || 'Gagal mengirim permintaan perbaikan dokumen.' });
  }
}

export async function handleAdminDocumentOcr(req, res, documentId) {
  const adminCheck = verifyAdminRequest(req);
  if (!adminCheck.ok) {
    return sendJson(res, adminCheck.status || 401, { message: adminCheck.message });
  }
  try {
    const db = getLocalDb();
    const result = await extractDocumentOcrWithAi(db, adminCheck.callerId, documentId);
    return sendJson(res, 200, {
      ok: true,
      message: 'Ekstraksi data AI OCR berhasil.',
      data: result,
    });
  } catch (err) {
    console.error('[handleAdminDocumentOcr] Error:', err);
    return sendJson(res, err.status || 500, { message: err.message || 'Gagal mengekstraksi data dokumen via AI OCR.' });
  }
}

export async function handleAdminSyncDocumentProfile(req, res, documentId) {
  const adminCheck = verifyAdminRequest(req);
  if (!adminCheck.ok) {
    return sendJson(res, adminCheck.status || 401, { message: adminCheck.message });
  }
  try {
    const body = await parseJsonBody(req);
    const db = getLocalDb();
    const doc = db.prepare('SELECT id, applicant_user_id FROM applicant_documents WHERE id = ? AND deleted_at IS NULL').get(documentId);
    if (!doc) {
      return sendJson(res, 404, { message: 'Dokumen tidak ditemukan.' });
    }
    const ocrData = body.ocr_data || body;
    const result = syncOcrDataToSeekerProfile(db, doc.applicant_user_id, ocrData);
    return sendJson(res, 200, {
      ok: true,
      message: 'Profil pelamar berhasil disinkronkan dari data KTP oleh admin.',
      data: result,
    });
  } catch (err) {
    console.error('[handleAdminSyncDocumentProfile] Error:', err);
    return sendJson(res, err.status || 400, { message: err.message || 'Gagal menyinkronkan profil pelamar.' });
  }
}
