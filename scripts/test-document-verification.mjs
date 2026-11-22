// ==============================================================================
// LOXER Document Verification Test Suite
// Rigorous verification of security, state machine, IDOR, storage & audit trails
// ==============================================================================

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const { getLocalDb } = await import('../server/localDb.js');
const {
  validateDocumentMagicBytes,
  calculateApplicantVerificationSummary,
  getApplicantDocumentsData,
  saveApplicantDocument,
  getAuthorizedDocumentFile,
  deleteApplicantDocument,
  getAdminVerificationQueue,
  getAdminDocumentDetail,
  adminApproveDocument,
  adminRequestCorrection,
  PRIVATE_DOCUMENTS_DIR,
} = await import('../server/documentVerificationService.js');

console.log('🧪 [Test] Starting LOXER Document Verification Test Suite...\n');

const db = getLocalDb();

const TEST_APPLICANT_A = 'test-user-doc-seeker-a-' + Date.now();
const TEST_APPLICANT_B = 'test-user-doc-seeker-b-' + Date.now();
const TEST_ADMIN = 'test-admin-verifier-' + Date.now();

// Setup test users
db.prepare("INSERT OR REPLACE INTO users (id, email, password_hash) VALUES (?, ?, 'hash')").run(
  TEST_APPLICANT_A,
  `${TEST_APPLICANT_A}@loxer.test`
);
db.prepare("INSERT OR REPLACE INTO users_meta (id, email, role) VALUES (?, ?, 'seeker')").run(
  TEST_APPLICANT_A,
  `${TEST_APPLICANT_A}@loxer.test`
);
db.prepare("INSERT OR REPLACE INTO seeker_profiles (id, user_id, full_name, domicile_city, phone) VALUES (?, ?, ?, ?, ?)").run(
  'sp-' + TEST_APPLICANT_A,
  TEST_APPLICANT_A,
  'Kandidat Test A',
  'Cimahi',
  '08123456789'
);

db.prepare("INSERT OR REPLACE INTO users (id, email, password_hash) VALUES (?, ?, 'hash')").run(
  TEST_APPLICANT_B,
  `${TEST_APPLICANT_B}@loxer.test`
);
db.prepare("INSERT OR REPLACE INTO users_meta (id, email, role) VALUES (?, ?, 'seeker')").run(
  TEST_APPLICANT_B,
  `${TEST_APPLICANT_B}@loxer.test`
);

db.prepare("INSERT OR REPLACE INTO users (id, email, password_hash) VALUES (?, ?, 'hash')").run(
  TEST_ADMIN,
  `${TEST_ADMIN}@loxer.test`
);
db.prepare("INSERT OR REPLACE INTO users_meta (id, email, role) VALUES (?, ?, 'admin')").run(
  TEST_ADMIN,
  `${TEST_ADMIN}@loxer.test`
);

// Synthetic sample payloads
const validPdfBuffer = Buffer.from('%PDF-1.4\n%Test PDF document for LOXER verification\n%%EOF');
const validJpgBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const validPngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const maliciousExeBuffer = Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00Fake Exe');

let uploadedDocIdA = null;

try {
  // Test 1: Magic Bytes Validation
  console.log('1️⃣  Testing file signature (magic bytes) validation...');
  assert.strictEqual(validateDocumentMagicBytes(validPdfBuffer, 'application/pdf'), true, 'PDF magic bytes should pass');
  assert.strictEqual(validateDocumentMagicBytes(validJpgBuffer, 'image/jpeg'), true, 'JPEG magic bytes should pass');
  assert.strictEqual(validateDocumentMagicBytes(validPngBuffer, 'image/png'), true, 'PNG magic bytes should pass');
  assert.strictEqual(validateDocumentMagicBytes(maliciousExeBuffer, 'application/pdf'), false, 'Fake PDF should be rejected');
  assert.strictEqual(validateDocumentMagicBytes(Buffer.from('Hello text file'), 'image/jpeg'), false, 'Text file pretending to be JPEG should be rejected');
  console.log('   ✅ Magic bytes validation passed.\n');

  // Test 2: Valid Upload
  console.log('2️⃣  Testing valid document upload (PDF KTP)...');
  const resKtp = saveApplicantDocument(db, TEST_APPLICANT_A, {
    document_type: 'ktp',
    file_name: 'e-ktp_original.pdf',
    mime_type: 'application/pdf',
    base64: validPdfBuffer.toString('base64'),
  });
  assert(resKtp.document.id, 'Document ID should exist');
  assert.strictEqual(resKtp.document.verification_status, 'pending');
  assert.strictEqual(resKtp.document.version_number, 1);
  uploadedDocIdA = resKtp.document.id;

  // Verify file exists on private storage and NOT in public
  const authFileInfo = getAuthorizedDocumentFile(db, uploadedDocIdA, { id: TEST_APPLICANT_A }, false);
  assert(fs.existsSync(authFileInfo.filePath), 'File must exist on disk');
  assert(authFileInfo.filePath.includes('private_documents'), 'File must be in private storage');
  assert(!authFileInfo.filePath.includes('public'), 'File must NOT be in public folder');
  console.log('   ✅ Valid document saved with private VPS storage.\n');

  // Test 3: Rejection of Spoofed MIME / Content
  console.log('3️⃣  Testing rejection of spoofed / invalid files...');
  assert.throws(
    () => {
      saveApplicantDocument(db, TEST_APPLICANT_A, {
        document_type: 'cv',
        file_name: 'malicious.pdf',
        mime_type: 'application/pdf',
        base64: maliciousExeBuffer.toString('base64'),
      });
    },
    /magic bytes/i,
    'Should throw error on spoofed magic bytes'
  );

  assert.throws(
    () => {
      saveApplicantDocument(db, TEST_APPLICANT_A, {
        document_type: 'cv',
        file_name: 'script.sh',
        mime_type: 'application/x-sh',
        base64: Buffer.from('echo hacked').toString('base64'),
      });
    },
    /tidak didukung/i,
    'Should reject unsupported MIME type'
  );
  console.log('   ✅ File safety & spoofing protection verified.\n');

  // Test 4: Rejection of Oversized File
  console.log('4️⃣  Testing oversized file limit...');
  const hugeBuffer = Buffer.alloc(6 * 1024 * 1024); // 6 MB
  hugeBuffer[0] = 0x25; hugeBuffer[1] = 0x50; hugeBuffer[2] = 0x44; hugeBuffer[3] = 0x46; // %PDF
  assert.throws(
    () => {
      saveApplicantDocument(db, TEST_APPLICANT_A, {
        document_type: 'cv',
        file_name: 'huge.pdf',
        mime_type: 'application/pdf',
        base64: hugeBuffer.toString('base64'),
      });
    },
    /melebihi batas/i,
    'Should reject file exceeding 5MB'
  );
  console.log('   ✅ 5MB upload limit enforced.\n');

  // Test 5: IDOR Protection
  console.log('5️⃣  Testing Insecure Direct Object Reference (IDOR) protection...');
  assert.throws(
    () => {
      getAuthorizedDocumentFile(db, uploadedDocIdA, { id: TEST_APPLICANT_B }, false);
    },
    /Akses ditolak/i,
    'Intruder B must not access Applicant A document'
  );

  assert.throws(
    () => {
      deleteApplicantDocument(db, TEST_APPLICANT_B, uploadedDocIdA);
    },
    /Akses ditolak/i,
    'Intruder B must not delete Applicant A document'
  );
  console.log('   ✅ IDOR protection confirmed.\n');

  // Test 6: Admin Queue Listing
  console.log('6️⃣  Testing admin verification queue and overview...');
  const adminQueue = getAdminVerificationQueue(db, { status: 'pending' });
  assert(adminQueue.overview.awaiting_review >= 1, 'Awaiting review counter must be >= 1');
  const foundInQueue = adminQueue.queue.find((q) => q.id === uploadedDocIdA);
  assert(foundInQueue, 'Uploaded document must appear in admin queue');
  assert.strictEqual(foundInQueue.applicant_name, 'Kandidat Test A');
  console.log('   ✅ Admin queue and applicant metadata joined correctly.\n');

  // Test 7: Admin Correction Request (Rejection)
  console.log('7️⃣  Testing admin correction request...');
  assert.throws(
    () => {
      adminRequestCorrection(db, TEST_ADMIN, uploadedDocIdA, { reason: '' });
    },
    /Alasan.*wajib diisi/i,
    'Rejection requires mandatory explanation reason'
  );

  const rejectRes = adminRequestCorrection(db, TEST_ADMIN, uploadedDocIdA, {
    reason: 'KTP terpotong dan tanggal lahir tidak terbaca.',
    expected_version: 1,
  });
  assert.strictEqual(rejectRes.document.verification_status, 'rejected');
  assert.strictEqual(rejectRes.document.rejection_reason, 'KTP terpotong dan tanggal lahir tidak terbaca.');

  const summaryAfterReject = calculateApplicantVerificationSummary(db, TEST_APPLICANT_A);
  assert.strictEqual(summaryAfterReject.overall_status, 'needs_correction');
  console.log('   ✅ Correction request recorded with reason; status marked as needs_correction.\n');

  // Test 8: Replacement Workflow & Version Increment
  console.log('8️⃣  Testing replacement upload & versioning...');
  const replaceRes = saveApplicantDocument(db, TEST_APPLICANT_A, {
    document_type: 'ktp',
    file_name: 'e-ktp_fixed_clear.pdf',
    mime_type: 'application/pdf',
    base64: validPdfBuffer.toString('base64'),
  });
  assert.strictEqual(replaceRes.document.version_number, 2, 'Version must increment to 2');
  assert.strictEqual(replaceRes.document.verification_status, 'pending', 'Status must reset to pending');
  assert.strictEqual(replaceRes.document.rejection_reason, null, 'Rejection reason must be cleared');
  console.log('   ✅ Replacement created version 2 and reset approval status.\n');

  // Test 9: Concurrency Version Guard
  console.log('9️⃣  Testing stale approval prevention (version guard)...');
  assert.throws(
    () => {
      adminApproveDocument(db, TEST_ADMIN, uploadedDocIdA, { expected_version: 1 });
    },
    /Konflik konkurensi/i,
    'Admin approving stale version 1 must throw conflict error'
  );
  console.log('   ✅ Stale version approval prevented.\n');

  // Test 10: Admin Approval & History Audit Log
  console.log('🔟 Testing admin approval and full audit history...');
  const approveRes = adminApproveDocument(db, TEST_ADMIN, uploadedDocIdA, { expected_version: 2 });
  assert.strictEqual(approveRes.document.verification_status, 'approved');

  const history = approveRes.history;
  assert(history.length >= 3, 'History must contain upload, correction, and approve events');
  assert(history.some((h) => h.action === 'upload'));
  assert(history.some((h) => h.action === 'request_correction'));
  assert(history.some((h) => h.action === 'approve'));
  console.log(`   ✅ Complete audit trail preserved (${history.length} events logged).\n`);

  // Test 11: Upload Remaining Required Documents to achieve Fully Verified
  console.log('1️⃣1️⃣ Testing full verification lifecycle...');
  // Upload CV, Photo, Diploma
  const docCv = saveApplicantDocument(db, TEST_APPLICANT_A, {
    document_type: 'cv', file_name: 'cv.pdf', mime_type: 'application/pdf', base64: validPdfBuffer.toString('base64'),
  });
  const docPhoto = saveApplicantDocument(db, TEST_APPLICANT_A, {
    document_type: 'photo', file_name: 'photo.jpg', mime_type: 'image/jpeg', base64: validJpgBuffer.toString('base64'),
  });
  const docDiploma = saveApplicantDocument(db, TEST_APPLICANT_A, {
    document_type: 'diploma', file_name: 'ijazah.pdf', mime_type: 'application/pdf', base64: validPdfBuffer.toString('base64'),
  });

  adminApproveDocument(db, TEST_ADMIN, docCv.document.id);
  adminApproveDocument(db, TEST_ADMIN, docPhoto.document.id);
  adminApproveDocument(db, TEST_ADMIN, docDiploma.document.id);

  const finalSummary = calculateApplicantVerificationSummary(db, TEST_APPLICANT_A);
  assert.strictEqual(finalSummary.total_required, 4);
  assert.strictEqual(finalSummary.required_approved, 4);
  assert.strictEqual(finalSummary.overall_status, 'fully_verified');
  console.log('   ✅ All 4 required documents approved -> overall_status is "fully_verified".\n');

  console.log('==============================================================');
  console.log('🎉 ALL 11 TEST SUITES PASSED FLAWLESSLY!');
  console.log('==============================================================\n');

} finally {
  // Cleanup test database entries
  try {
    const testDocs = db.prepare("SELECT storage_key FROM applicant_documents WHERE applicant_user_id IN (?, ?)").all(TEST_APPLICANT_A, TEST_APPLICANT_B);
    for (const d of testDocs) {
      const p = path.join(PRIVATE_DOCUMENTS_DIR, d.storage_key);
      try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {}
    }
    db.prepare("DELETE FROM applicant_documents WHERE applicant_user_id IN (?, ?)").run(TEST_APPLICANT_A, TEST_APPLICANT_B);
    db.prepare("DELETE FROM seeker_profiles WHERE user_id IN (?, ?)").run(TEST_APPLICANT_A, TEST_APPLICANT_B);
    db.prepare("DELETE FROM users_meta WHERE id IN (?, ?, ?)").run(TEST_APPLICANT_A, TEST_APPLICANT_B, TEST_ADMIN);
    db.prepare("DELETE FROM users WHERE id IN (?, ?, ?)").run(TEST_APPLICANT_A, TEST_APPLICANT_B, TEST_ADMIN);
  } catch (cleanErr) {
    console.warn('Warning during test cleanup:', cleanErr.message);
  }
}
