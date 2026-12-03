import {
  queryOne,
  execute,
  hashPassword,
} from '../localDb.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { jobSearchCache } from '../../services/resilienceService.js';
import {
  parseJsonBody,
  sendJson,
  verifyAdminRequest,
} from './shared.js';

export async function handleAdminSmartJobExtract(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  try {
    const body = await parseJsonBody(req);
    const { imageBase64, postUrl, postText } = body;

    if (!imageBase64 && !postUrl && !postText) {
      return sendJson(res, 400, { message: 'Harap sertakan poster loker atau link postingan FB / teks lowongan.' });
    }

    const { extractSmartJobAd } = await import('../../services/smartJobExtractorService.js');
    const job = await extractSmartJobAd({ imageBase64, postUrl, postText });
    return sendJson(res, 200, { ok: true, job });
  } catch (err) {
    console.error('[handleAdminSmartJobExtract Error]:', err);
    return sendJson(res, 500, { message: err.message || 'Gagal mengekstrak iklan loker' });
  }
}

// ---------------------------------------------------------------------------
// Admin Publish Smart Job Handler
// ---------------------------------------------------------------------------
export async function handleAdminPublishSmartJob(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }
  const { callerId, callerMeta } = auth;

  try {
    const body = await parseJsonBody(req);
    const {
      title,
      company_name,
      category,
      location_city,
      job_type,
      salary_min,
      salary_max,
      description,
      requirements,
      benefits,
      quota,
      application_url,
      poster_url,
      contact_phone,
    } = body;

    const { sanitizeApplicationUrl } = await import('../../services/smartJobExtractorService.js');
    const safeAppUrl = sanitizeApplicationUrl(application_url);

    if (!title || !company_name) {
      return sendJson(res, 400, { message: 'Judul posisi dan nama perusahaan wajib diisi.' });
    }

    if (!poster_url || !String(poster_url).trim()) {
      return sendJson(res, 400, { message: 'Poster lowongan wajib disertakan sebelum dipublikasikan.' });
    }

    const cleanCompName = String(company_name).trim();
    const slug = cleanCompName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `comp-${Date.now()}`;
    const COMPANIES_DEST_DIR = path.resolve('public/uploads/companies');
    if (!fs.existsSync(COMPANIES_DEST_DIR)) {
      fs.mkdirSync(COMPANIES_DEST_DIR, { recursive: true });
    }
    const logoFileName = `${slug}.png`;
    const destLogoPath = path.join(COMPANIES_DEST_DIR, logoFileName);
    let extractedLogoUrl = null;

    let finalPosterUrl = poster_url || '';
    if (finalPosterUrl.startsWith('data:image/') || (finalPosterUrl.length > 500 && !finalPosterUrl.startsWith('/uploads/'))) {
      try {
        const { execFile } = await import('node:child_process');
        const { promisify } = await import('node:util');
        const execFileAsync = promisify(execFile);
        const POSTERS_DEST_DIR = path.resolve('public/uploads/posters');
        if (!fs.existsSync(POSTERS_DEST_DIR)) {
          fs.mkdirSync(POSTERS_DEST_DIR, { recursive: true });
        }
        const b64Data = finalPosterUrl.replace(/^data:image\/\w+;base64,/, '');
        const imgBuf = Buffer.from(b64Data, 'base64');
        const filename = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.jpg`;
        const destPath = path.join(POSTERS_DEST_DIR, filename);
        fs.writeFileSync(destPath, imgBuf);

        // Run precision contact & QR code censor and extract company logo via non-shell execFile
        try {
          const pyArgs = ['scripts/censor_single_poster.py', destPath, '--save-logo', destLogoPath];
          if (Array.isArray(body.contact_boxes) && body.contact_boxes.length > 0) {
            pyArgs.push('--boxes', JSON.stringify(body.contact_boxes));
          }
          if (
            Array.isArray(body.logo_box) &&
            body.logo_box.length === 4 &&
            body.logo_box.every((n) => Number.isFinite(Number(n)))
          ) {
            pyArgs.push('--logo-box', JSON.stringify(body.logo_box.map(Number)));
          }
          await execFileAsync('python', pyArgs, { timeout: 25000, windowsHide: true });
          if (fs.existsSync(destLogoPath)) {
            extractedLogoUrl = `/uploads/companies/${logoFileName}`;
          }
        } catch (errCensor) {
          console.warn('[handleAdminPublishSmartJob] Warning saat censor poster & crop logo:', errCensor.message);
        }

        finalPosterUrl = `/uploads/posters/${filename}`;
      } catch (errSave) {
        console.warn('[handleAdminPublishSmartJob] Gagal menyimpan file poster:', errSave.message);
      }
    }

    let company = queryOne('SELECT id, name, logo_url FROM companies WHERE LOWER(name) = LOWER(?)', [cleanCompName]);

    const now = new Date().toISOString();

    if (!company) {
      // Ensure company user_id exists in users table to prevent FOREIGN KEY constraint failed
      let companyUserId = callerId;
      const userExists = companyUserId ? queryOne('SELECT id FROM users WHERE id = ?', [companyUserId]) : null;
      if (!userExists) {
        const validAdmin = queryOne(
          "SELECT um.id FROM users_meta um JOIN users u ON um.id = u.id WHERE um.role IN ('admin', 'superadmin') LIMIT 1"
        ) || queryOne(
          "SELECT id FROM users WHERE email IN ('vrintex', 'vrintex@loxer.app', 'admin@loxer.app') LIMIT 1"
        ) || queryOne(
          "SELECT id FROM users LIMIT 1"
        );

        if (validAdmin) {
          companyUserId = validAdmin.id;
        } else {
          companyUserId = companyUserId || 'admin-vrintex-root';
          const userEmail = callerMeta?.email || 'vrintex@loxer.app';
          const dummyHash = hashPassword(crypto.randomBytes(24).toString('hex'));
          try {
            execute(
              'INSERT OR IGNORE INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)',
              [companyUserId, userEmail, dummyHash, now]
            );
            execute(
              "INSERT OR IGNORE INTO users_meta (id, email, role, created_at, is_banned) VALUES (?, ?, 'superadmin', ?, 0)",
              [companyUserId, userEmail, now]
            );
          } catch {
            // ignore
          }
        }
      }

      const companyId = crypto.randomUUID();
      execute(
        `INSERT INTO companies (id, user_id, name, industry, city, description, website, logo_url, verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          companyId,
          companyUserId,
          cleanCompName,
          category || 'Teknik & Rekayasa',
          location_city || 'Bandung / Cimahi',
          `Perusahaan mitra LOXER: ${cleanCompName}`,
          safeAppUrl || '',
          extractedLogoUrl || '',
          now,
          now,
        ]
      );
      company = { id: companyId, name: cleanCompName, logo_url: extractedLogoUrl || '' };
    } else if (extractedLogoUrl) {
      // Global logic: Authentic logo extracted from poster always updates company profile photo
      execute('UPDATE companies SET logo_url = ?, updated_at = ? WHERE id = ?', [extractedLogoUrl, now, company.id]);
      company.logo_url = extractedLogoUrl;
    }

    const jobId = crypto.randomUUID();
    const expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() + 30);
    const expiresAt = expiryDate.toISOString();

    let finalRequirements = (requirements || '').trim();
    if (benefits && !finalRequirements.toLowerCase().includes('benefit')) {
      finalRequirements += `\n\nBenefit & Fasilitas:\n${benefits}`;
    }
    if (contact_phone && !finalRequirements.includes(contact_phone)) {
      finalRequirements += `\n\nKontak Rekruter: ${contact_phone}`;
    }
    if (safeAppUrl && !finalRequirements.includes(safeAppUrl)) {
      finalRequirements += `\n\nLink Pendaftaran: ${safeAppUrl}`;
    }

    execute(
      `INSERT INTO job_listings (
        id, company_id, title, category, location_city, job_type,
        salary_min, salary_max, description, requirements, benefits,
        application_url, poster_url, quota, status, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      [
        jobId,
        company.id,
        String(title).trim(),
        category || 'Teknik & Rekayasa',
        location_city || 'Bandung / Cimahi',
        job_type || 'full-time',
        parseInt(salary_min || '0', 10) || 0,
        parseInt(salary_max || '0', 10) || 0,
        description || '',
        finalRequirements,
        benefits || '',
        safeAppUrl || '',
        finalPosterUrl || '',
        parseInt(quota || '1', 10) || 1,
        expiresAt,
        now,
        now,
      ]
    );

    try {
      execute(
        `INSERT INTO audit_logs (id, admin_id, admin_email, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, 'smart_add_job_ai', 'job_listings', ?, ?, ?)`,
        [
          crypto.randomUUID(),
          callerId,
          callerMeta?.email || '',
          jobId,
          JSON.stringify({ title, company_name: cleanCompName, model: 'ag/gemini-3.8-flash-high' }),
          now,
        ]
      );
    } catch {
      // non-blocking
    }

    try {
      if (jobSearchCache && typeof jobSearchCache.clear === 'function') {
        jobSearchCache.clear();
      }
    } catch {
      // non-blocking
    }

    return sendJson(res, 200, {
      ok: true,
      message: 'Iklan lowongan kerja berhasil dipublikasikan ke LOXER!',
      job_id: jobId,
      company_id: company.id,
    });
  } catch (err) {
    console.error('[handleAdminPublishSmartJob Error]:', err);
    return sendJson(res, 500, { message: err.message || 'Gagal mempublikasikan iklan loker' });
  }
}

// ---------------------------------------------------------------------------
// Admin Smart CV Extract Handler (Gemini 3.8 AI Multimodal CV Parser)
// ---------------------------------------------------------------------------
export async function handleAdminSmartCvExtract(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  try {
    const body = await parseJsonBody(req);
    const { imageBase64, cvText, fileName } = body;

    if (!imageBase64 && !cvText) {
      return sendJson(res, 400, { message: 'Harap sertakan berkas CV (PDF/JPG/PNG) atau teks biodata.' });
    }

    const { extractSmartCv } = await import('../../services/smartCvExtractorService.js');
    const cv = await extractSmartCv({ imageBase64, cvText, fileName });
    return sendJson(res, 200, { ok: true, cv });
  } catch (err) {
    console.error('[handleAdminSmartCvExtract Error]:', err);
    return sendJson(res, 500, { message: err.message || 'Gagal mengekstrak biodata CV dengan AI' });
  }
}

// ---------------------------------------------------------------------------
// Admin Publish Smart CV Handler
// ---------------------------------------------------------------------------
export async function handleAdminPublishSmartCv(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }
  const { callerId, callerMeta } = auth;

  try {
    const body = await parseJsonBody(req);
    const {
      full_name,
      headline,
      category,
      availability,
      experience_years,
      expected_salary,
      rate_type,
      domicile_city,
      whatsapp_number,
      email,
      bio,
      skills,
      photo_url,
      portfolio_url,
      badge,
      educations,
      experiences,
    } = body;

    if (!full_name || !headline) {
      return sendJson(res, 400, { message: 'Nama lengkap dan headline posisi wajib diisi.' });
    }

    if (!photo_url || String(photo_url).trim() === '') {
      return sendJson(res, 400, { message: 'Postingan wajib ada pas foto pekerja! Silakan upload pas foto terlebih dahulu.' });
    }

    const cleanName = String(full_name).trim();
    const now = new Date().toISOString();
    const finalPhotoUrl = String(photo_url).trim();

    // 2. Candidate Deduplication (Mencari profil seeker non-user berdasarkan nama dan normalisasi nomor HP)
    const rawPhone = String(whatsapp_number || '').trim();
    const phoneDigits = rawPhone.replace(/\D/g, '');
    const normPhone = phoneDigits.startsWith('62')
      ? '0' + phoneDigits.slice(2)
      : phoneDigits.startsWith('0')
      ? phoneDigits
      : phoneDigits.length >= 8
      ? '0' + phoneDigits
      : '';
    const altPhone62 = normPhone ? '62' + normPhone.slice(1) : '';

    let seeker = null;
    if (normPhone && normPhone.length >= 8) {
      seeker = queryOne(
        `SELECT id, user_id FROM seeker_profiles 
         WHERE user_id IS NULL AND (
           phone = ? OR phone = ? OR phone = ? OR phone = ?
         )`,
        [rawPhone, normPhone, altPhone62, '+' + altPhone62]
      );
    }
    if (!seeker && cleanName) {
      seeker = queryOne(
        'SELECT id, user_id FROM seeker_profiles WHERE user_id IS NULL AND LOWER(TRIM(full_name)) = LOWER(?)',
        [cleanName]
      );
    }

    // Kebijakan LOXER: Fitur Smart Add CV HANYA menerbitkan profil & postingan ke Bursa Talent LOXER.
    // TIDAK otomatis menambahkan akun user baru ke tabel users atau users_meta.
    // Data user terdaftar murni khusus untuk pengguna yang mendaftar mandiri / manual.
    const userIdToUse = null;

    let seekerIdToUse = seeker ? seeker.id : null;
    if (!seekerIdToUse) {
      seekerIdToUse = crypto.randomUUID();
      execute(
        `INSERT INTO seeker_profiles (id, user_id, full_name, photo_url, domicile_city, about, phone, expected_salary_min, expected_salary_max, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          seekerIdToUse,
          userIdToUse,
          cleanName,
          finalPhotoUrl,
          domicile_city || 'Cimahi / Bandung',
          bio || '',
          whatsapp_number || '',
          parseInt(expected_salary || '0', 10) || 0,
          Math.round((parseInt(expected_salary || '0', 10) || 0) * 1.3),
          now,
          now,
        ]
      );
    } else {
      execute(
        `UPDATE seeker_profiles
         SET full_name = COALESCE(NULLIF(?, ''), full_name),
             user_id = ?,
             photo_url = COALESCE(NULLIF(?, ''), photo_url),
             domicile_city = COALESCE(NULLIF(?, ''), domicile_city),
             about = COALESCE(NULLIF(?, ''), about),
             phone = COALESCE(NULLIF(?, ''), phone),
             updated_at = ?
         WHERE id = ?`,
        [cleanName, userIdToUse, finalPhotoUrl, domicile_city || '', bio || '', whatsapp_number || '', now, seekerIdToUse]
      );
    }

    // 3. Prevent duplicate talent_marketplace_posts
    let availabilityStatus = 'available';
    const availLower = String(availability || '').toLowerCase();
    if (availLower.includes('busy') || availLower.includes('sibuk')) {
      availabilityStatus = 'busy';
    } else if (availLower.includes('not') || availLower.includes('tidak')) {
      availabilityStatus = 'not_looking';
    } else {
      availabilityStatus = 'available';
    }

    const skillsJson = Array.isArray(skills) ? JSON.stringify(skills) : JSON.stringify([skills || 'Keahlian']);

    // Check if talent post already exists for this seeker
    const existingTalentPost = queryOne(
      `SELECT id, headline, photo_url, portfolio_url FROM talent_marketplace_posts
       WHERE seeker_id = ?
       ORDER BY created_at DESC LIMIT 1`,
      [seekerIdToUse]
    );

    // Auto-archive check: jika foto kosong atau avatar pixar placeholder, simpan ke arsip
    const isMissingPhoto = !finalPhotoUrl || 
      finalPhotoUrl.trim() === '' || 
      finalPhotoUrl.includes('pixar_') || 
      finalPhotoUrl.includes('placeholder') || 
      finalPhotoUrl.includes('dicebear');

    const shouldArchive = isMissingPhoto;
    const isPublishedVal = shouldArchive ? 0 : 1;
    const isArchivedVal = shouldArchive ? 1 : 0;
    const archiveReasonVal = shouldArchive ? 'Otomatis diarsipkan: Pas foto tidak terdeteksi di berkas CV' : '';
    const archivedAtVal = shouldArchive ? now : null;

    let talentPostId;
    let isUpdated = false;

    if (existingTalentPost) {
      // UPDATE EXISTING POST INSTEAD OF DUPLICATING!
      talentPostId = existingTalentPost.id;
      isUpdated = true;
      execute(
        `UPDATE talent_marketplace_posts SET
           user_id = ?,
           headline = ?,
           category = ?,
           bio = ?,
           bio_summary = ?,
           skills = ?,
           experience_years = ?,
           availability = ?,
           availability_status = ?,
           expected_salary = ?,
           rate_type = ?,
           domicile_city = ?,
           whatsapp_number = ?,
           portfolio_url = COALESCE(NULLIF(?, ''), portfolio_url),
           badge = ?,
           photo_url = COALESCE(NULLIF(?, ''), photo_url),
           is_published = ?,
           is_archived = ?,
           archive_reason = ?,
           archived_at = ?,
           updated_at = ?
         WHERE id = ?`,
        [
          userIdToUse,
          headline.trim(),
          category || 'Umum & Jasa',
          bio || '',
          bio ? bio.slice(0, 200) : '',
          skillsJson,
          parseInt(experience_years || '0', 10) || 0,
          availability || 'full-time',
          availabilityStatus,
          parseInt(expected_salary || '0', 10) || 0,
          rate_type || 'monthly',
          domicile_city || 'Cimahi / Bandung',
          whatsapp_number || '',
          portfolio_url || '',
          badge || 'SIAP KERJA',
          finalPhotoUrl,
          isPublishedVal,
          isArchivedVal,
          archiveReasonVal,
          archivedAtVal,
          now,
          talentPostId,
        ]
      );
    } else {
      // INSERT NEW TALENT POST
      talentPostId = crypto.randomUUID();
      execute(
        `INSERT INTO talent_marketplace_posts (
          id, seeker_id, user_id, headline, category, bio, bio_summary, skills, experience_years,
          availability, availability_status, expected_salary, rate_type, domicile_city, whatsapp_number,
          portfolio_url, badge, photo_url, views_count, is_published, is_archived, archive_reason, archived_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
        [
          talentPostId,
          seekerIdToUse,
          userIdToUse,
          headline.trim(),
          category || 'Umum & Jasa',
          bio || '',
          bio ? bio.slice(0, 200) : '',
          skillsJson,
          parseInt(experience_years || '0', 10) || 0,
          availability || 'full-time',
          availabilityStatus,
          parseInt(expected_salary || '0', 10) || 0,
          rate_type || 'monthly',
          domicile_city || 'Cimahi / Bandung',
          whatsapp_number || '',
          portfolio_url || '',
          badge || 'SIAP KERJA',
          finalPhotoUrl,
          isPublishedVal,
          isArchivedVal,
          archiveReasonVal,
          archivedAtVal,
          now,
          now,
        ]
      );
    }

    try {
      execute(
        `INSERT INTO audit_logs (id, admin_id, admin_email, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, 'smart_add_cv_ai', 'talent_marketplace_posts', ?, ?, ?)`,
        [
          crypto.randomUUID(),
          callerId,
          callerMeta.email || 'admin@loxer.local',
          talentPostId,
          JSON.stringify({ name: cleanName, headline: headline.trim(), category, city: domicile_city, is_archived: isArchivedVal }),
          now,
        ]
      );
    } catch {
      // non-blocking
    }

    try {
      if (jobSearchCache && typeof jobSearchCache.clear === 'function') {
        jobSearchCache.clear();
      }
    } catch {
      // non-blocking
    }

    return sendJson(res, 200, {
      ok: true,
      is_archived: isArchivedVal,
      message: shouldArchive
        ? `Biodata pelamar ${cleanName} otomatis disimpan ke Pusat Arsip (Pas foto profil belum terdeteksi). Anda dapat me-regenerate foto profil AI di Katalog Pelamar.`
        : isUpdated
        ? `Data kandidat ${cleanName} sudah terdaftar, berhasil diperbarui tanpa duplikasi!`
        : `Biodata pelamar kerja ${cleanName} berhasil diterbitkan ke Bursa Talent LOXER!`,
      talent_id: talentPostId,
      seeker_id: seekerIdToUse,
      post_id: talentPostId,
      updated: isUpdated,
    });
  } catch (err) {
    console.error('[handleAdminPublishSmartCv Error]:', err);
    return sendJson(res, 500, { message: err.message || 'Gagal menerbitkan biodata pelamar' });
  }
}
