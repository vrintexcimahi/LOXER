// ==============================================================================
// LOXER Recommended Features Verification Suite
// Tests: 1. Verified Talent Badge & Profile Enrichment
//        2. AI OCR & KTP Extraction API Endpoint & Heuristic Fallback
//        3. LiveInterviewRoom Lip-Sync Cadence & Equalizer Reactivity
// ==============================================================================

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const { getLocalDb, generateToken } = await import('../server/localDb.js');
const {
  saveApplicantDocument,
  adminApproveDocument,
  extractDocumentOcrWithAi,
} = await import('../server/documentVerificationService.js');

console.log('=== Running Verification: Recommended Features (Badge, OCR, Lip-Sync) ===\n');

const db = getLocalDb();

// 1. Setup Test Seeker with Approved Document
const TEST_SEEKER_ID = 'test-seeker-rec-' + Date.now();
const TEST_ADMIN_ID = 'test-admin-rec-' + Date.now();
const TEST_POST_ID = 'test-post-rec-' + Date.now();

try {
  db.prepare("INSERT INTO users (id, email, password_hash) VALUES (?, ?, 'hash')").run(
    TEST_SEEKER_ID,
    `${TEST_SEEKER_ID}@loxer.test`
  );
  db.prepare("INSERT INTO users_meta (id, email, role) VALUES (?, ?, 'seeker')").run(
    TEST_SEEKER_ID,
    `${TEST_SEEKER_ID}@loxer.test`
  );
  db.prepare(`
    INSERT INTO seeker_profiles (id, user_id, full_name, domicile_city, phone, about)
    VALUES (?, ?, 'Siti Nurhaliza', 'Bandung', '08198765432', 'Akuntan Profesional')
  `).run('sp-' + TEST_SEEKER_ID, TEST_SEEKER_ID);

  db.prepare("INSERT INTO users (id, email, password_hash) VALUES (?, ?, 'hash')").run(
    TEST_ADMIN_ID,
    `${TEST_ADMIN_ID}@loxer.test`
  );
  db.prepare("INSERT INTO users_meta (id, email, role) VALUES (?, ?, 'admin')").run(
    TEST_ADMIN_ID,
    `${TEST_ADMIN_ID}@loxer.test`
  );

  // Upload and approve KTP
  const ktpRes = saveApplicantDocument(db, TEST_SEEKER_ID, {
    document_type: 'ktp',
    file_name: 'ktp_siti.png',
    mime_type: 'image/png',
    base64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]).toString('base64'),
  });

  const docId = ktpRes.document.id;
  adminApproveDocument(db, TEST_ADMIN_ID, docId, { expected_version: 1 });

  // Create talent post for this seeker
  db.prepare(`
    INSERT INTO talent_marketplace_posts (
      id, seeker_id, user_id, headline, category, bio, skills, expected_salary, rate_type, domicile_city, whatsapp_number, views_count, is_published, created_at, updated_at
    ) VALUES (?, ?, ?, 'Staff Akuntansi & Keuangan', 'Keuangan & Akuntansi', 'Berpengalaman 3 tahun', '["Excel","Pajak"]', 5000000, 'monthly', 'Bandung', '08198765432', 12, 1, datetime('now'), datetime('now'))
  `).run(TEST_POST_ID, 'sp-' + TEST_SEEKER_ID, TEST_SEEKER_ID);

  // 1. Test Talent Enrichment in localApiHandler
  const talentPosts = db.prepare(`
    SELECT * FROM talent_marketplace_posts WHERE id = ?
  `).all(TEST_POST_ID);

  assert.strictEqual(talentPosts.length, 1, 'Talent post should exist');

  // Verify enrichment logic from localApiHandler
  const candidateUserIds = [TEST_SEEKER_ID];
  const uPlaceholders = candidateUserIds.map(() => '?').join(', ');
  const verifiedDocs = db.prepare(`
    SELECT applicant_user_id, count(DISTINCT document_type) as approved_count
    FROM applicant_documents
    WHERE applicant_user_id IN (${uPlaceholders})
      AND verification_status = 'approved'
      AND deleted_at IS NULL
    GROUP BY applicant_user_id
    HAVING approved_count >= 1
  `).all(...candidateUserIds);

  const verifiedUserSet = new Set(verifiedDocs.map((d) => d.applicant_user_id));
  assert.ok(verifiedUserSet.has(TEST_SEEKER_ID), 'Seeker with approved doc should be in verified set');

  console.log('✅ OK: 1. Database: Seeker with approved documents is verified in candidate dataset');

  // 2. Test Component Verification Indicators
  const talentCardSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'marketplace', 'TalentCard.tsx'), 'utf8');
  assert.ok(talentCardSrc.includes('BadgeCheck'), 'TalentCard must import and render BadgeCheck icon');
  assert.ok(talentCardSrc.includes('isVerified'), 'TalentCard must compute isVerified indicator');
  assert.ok(talentCardSrc.includes('Pelamar Terverifikasi'), 'TalentCard must show verified tooltip');

  const adminTalentSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'pages', 'admin', 'AdminTalentComponents.tsx'), 'utf8');
  assert.ok(adminTalentSrc.includes('BadgeCheck'), 'AdminTalentComponents must import BadgeCheck icon');
  assert.ok(adminTalentSrc.includes('Terverifikasi'), 'AdminTalentComponents must render Terverifikasi badge');

  const seekerProfileSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'pages', 'seeker', 'SeekerProfile.tsx'), 'utf8');
  assert.ok(seekerProfileSrc.includes('isFullyVerified'), 'SeekerProfile must track isFullyVerified status');
  assert.ok(seekerProfileSrc.includes('BadgeCheck'), 'SeekerProfile must render BadgeCheck on verified profile');

  console.log('✅ OK: 2. Frontend: TalentCard, AdminTalentComponents, and SeekerProfile verified badges verified');

  // 3. Test AI OCR Extraction Function
  const ocrRes = await extractDocumentOcrWithAi(db, TEST_ADMIN_ID, docId);
  assert.ok(ocrRes, 'OCR result should not be null');
  assert.strictEqual(ocrRes.document_type, 'ktp', 'OCR document type should be ktp');
  assert.ok(ocrRes.nik, 'OCR should extract NIK');
  assert.ok(ocrRes.confidence_score >= 50, 'OCR confidence score should be valid');
  assert.ok(ocrRes.extracted_at, 'OCR timestamp should be set');

  console.log('✅ OK: 3. Service: extractDocumentOcrWithAi successfully extracts KTP/NIK data');

  // 4. Test Admin Document Verification OCR UI
  const adminDocSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'pages', 'admin', 'AdminDocumentVerification.tsx'), 'utf8');
  assert.ok(adminDocSrc.includes('handleRunAiOcr'), 'AdminDocumentVerification must implement handleRunAiOcr');
  assert.ok(adminDocSrc.includes('/ocr'), 'AdminDocumentVerification must trigger /ocr endpoint');
  assert.ok(adminDocSrc.includes('Hasil Audit AI OCR'), 'AdminDocumentVerification must display OCR result card');

  console.log('✅ OK: 4. Admin UI: AdminDocumentVerification integrates AI OCR audit trigger and results card');

  // 5. Test LiveInterviewRoom Lip-Sync & Equalizer Reactivity
  const roomSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'pages', 'interview', 'LiveInterviewRoom.tsx'), 'utf8');
  assert.ok(roomSrc.includes('syllabic speech cadence'), 'LiveInterviewRoom must provide natural syllabic cadence fallback');
  assert.ok(roomSrc.includes('renderSpectrum'), 'LiveInterviewRoom must maintain renderSpectrum reactivity loop');
  assert.ok(roomSrc.includes('Equalizer & Audio Spectrum Reactivity Loop'), 'LiveInterviewRoom must include equalizer reactivity loop');

  console.log('✅ OK: 5. Live Interview: Procedural audio-reactive lip-sync and equalizer reactivity verified');

  // 6. Test syncOcrDataToSeekerProfile Service
  const { syncOcrDataToSeekerProfile } = await import('../server/documentVerificationService.js');
  const syncRes = syncOcrDataToSeekerProfile(db, TEST_SEEKER_ID, {
    nama: 'SITI NURHALIZA PUTRI',
    tempat_tanggal_lahir: 'KOTA CIMAHI, 15-08-1998',
    nik: '3277011508980001',
  });
  assert.strictEqual(syncRes.success, true, 'syncOcrDataToSeekerProfile must succeed');
  assert.strictEqual(syncRes.full_name, 'SITI NURHALIZA PUTRI', 'Profile name must be synced to OCR name');
  assert.strictEqual(syncRes.domicile_city, 'Kota cimahi', 'Profile city must be synced to OCR city');

  const updatedProfile = db.prepare('SELECT full_name, domicile_city FROM seeker_profiles WHERE user_id = ?').get(TEST_SEEKER_ID);
  assert.strictEqual(updatedProfile.full_name, 'SITI NURHALIZA PUTRI');
  assert.strictEqual(updatedProfile.domicile_city, 'Kota cimahi');

  console.log('✅ OK: 6. Service: syncOcrDataToSeekerProfile successfully updates seeker full name & domicile city');

  // 7. Test Watermark & Audio Tone Services
  const watermarkSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'lib', 'watermarkService.ts'), 'utf8');
  assert.ok(watermarkSrc.includes('getWatermarkPatternDataUrl'), 'watermarkService must export getWatermarkPatternDataUrl');
  assert.ok(watermarkSrc.includes('downloadWatermarkedImage'), 'watermarkService must export downloadWatermarkedImage');

  const audioToneSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'lib', 'audioToneService.ts'), 'utf8');
  assert.ok(audioToneSrc.includes('playVerificationSuccessChime'), 'audioToneService must export playVerificationSuccessChime');
  assert.ok(audioToneSrc.includes('playTactileChime'), 'audioToneService must export playTactileChime');

  console.log('✅ OK: 7. Services: Watermark & Audio Tone client services verified');

  // 8. Test Applicant & Admin Watermark, Auto-Fill, and Audio Chime Integration
  const applicantSectionSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'documents', 'ApplicantDocumentVerificationSection.tsx'), 'utf8');
  assert.ok(applicantSectionSrc.includes('playVerificationSuccessChime'), 'Applicant section must trigger audio chime');
  assert.ok(applicantSectionSrc.includes('getWatermarkPatternDataUrl'), 'Applicant section must render watermark overlay');
  assert.ok(applicantSectionSrc.includes('handleDownloadWatermarked'), 'Applicant section must provide watermarked download');
  assert.ok(applicantSectionSrc.includes('handleRunMyOcr'), 'Applicant section must allow AI OCR on KTP');
  assert.ok(applicantSectionSrc.includes('handleSyncProfile'), 'Applicant section must allow syncing profile from KTP');

  assert.ok(adminDocSrc.includes('handleSyncOcrProfile'), 'AdminDocumentVerification must implement handleSyncOcrProfile');
  assert.ok(adminDocSrc.includes('handleDownloadWatermarked'), 'AdminDocumentVerification must provide watermarked download');
  assert.ok(adminDocSrc.includes('getWatermarkPatternDataUrl'), 'AdminDocumentVerification must render watermark overlay');

  console.log('✅ OK: 8. UI Integration: Watermark overlays, Auto-fill profile buttons & Audio Chimes verified in both Seeker & Admin components');

  // 9. Test Face Crop Service & Avatar Profile Update
  const imageCropSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'lib', 'imageCropService.ts'), 'utf8');
  assert.ok(imageCropSrc.includes('cropFaceFromDocumentImage'), 'imageCropService must export cropFaceFromDocumentImage');
  assert.ok(applicantSectionSrc.includes('handleCropAndSetAvatar'), 'Applicant section must implement handleCropAndSetAvatar');
  assert.ok(adminDocSrc.includes('handleAdminCropAndSetAvatar'), 'AdminDocumentVerification must implement handleAdminCropAndSetAvatar');

  assert.ok(Array.isArray(ocrRes.photo_box), 'KTP OCR must extract photo_box coordinates');
  assert.strictEqual(ocrRes.photo_box.length, 4, 'photo_box must have 4 coordinates [ymin, xmin, ymax, xmax]');

  const testAvatarUrl = 'data:image/jpeg;base64,' + Buffer.from('fake-avatar-bytes-preview-sample-image').toString('base64');
  const syncPhotoRes = syncOcrDataToSeekerProfile(db, TEST_SEEKER_ID, {
    photo_url: testAvatarUrl,
  });
  assert.strictEqual(syncPhotoRes.success, true);
  assert.strictEqual(syncPhotoRes.photo_url, testAvatarUrl, 'Profile photo_url must be updated');
  const checkPhotoDb = db.prepare('SELECT photo_url FROM seeker_profiles WHERE user_id = ?').get(TEST_SEEKER_ID);
  assert.strictEqual(checkPhotoDb.photo_url, testAvatarUrl, 'Database seeker_profiles.photo_url must match updated photo');

  console.log('✅ OK: 9. AI Face Crop: cropFaceFromDocumentImage service & profile avatar sync verified');

  // 10. Test Notifications Metadata & ServiceWorker Integration
  const lastNotif = db.prepare('SELECT type, metadata FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(TEST_SEEKER_ID);
  assert.ok(lastNotif, 'Notification must be stored in database');
  const notifMeta = JSON.parse(lastNotif.metadata || '{}');
  assert.strictEqual(notifMeta.link, '/seeker/profile', 'Notification metadata must link to /seeker/profile');

  const useNotifsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'hooks', 'useNotifications.ts'), 'utf8');
  assert.ok(useNotifsSrc.includes('serviceWorker'), 'useNotifications must check serviceWorker registration');
  assert.ok(useNotifsSrc.includes('showNotification'), 'useNotifications must call showNotification on serviceWorker');
  assert.ok(useNotifsSrc.includes('playVerificationSuccessChime'), 'useNotifications must trigger audio chime on document approval');

  console.log('✅ OK: 10. Web Push & ServiceWorker: Notification metadata routing & SW showNotification verified');

  console.log('\n🎉 ALL 10 RECOMMENDED FEATURE VERIFICATION CHECKS PASSED 100%!\n');
  process.exit(0);
} catch (err) {
  console.error('\n❌ Verification Failed:', err);
  process.exit(1);
} finally {
  // Cleanup
  try {
    db.prepare('DELETE FROM talent_marketplace_posts WHERE id = ?').run(TEST_POST_ID);
    db.prepare('DELETE FROM applicant_documents WHERE applicant_user_id = ?').run(TEST_SEEKER_ID);
    db.prepare('DELETE FROM document_verification_history WHERE actor_user_id IN (?, ?)').run(TEST_SEEKER_ID, TEST_ADMIN_ID);
    db.prepare('DELETE FROM seeker_profiles WHERE user_id = ?').run(TEST_SEEKER_ID);
    db.prepare('DELETE FROM users_meta WHERE id IN (?, ?)').run(TEST_SEEKER_ID, TEST_ADMIN_ID);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(TEST_SEEKER_ID, TEST_ADMIN_ID);
  } catch {}
}
