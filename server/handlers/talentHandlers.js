import {
  queryOne,
  queryAll,
  execute,
} from '../localDb.js';
import { jobSearchCache } from '../../services/resilienceService.js';
import {
  parseJsonBody,
  sendJson,
  verifyAdminRequest,
} from './shared.js';
import { enrichRowRelations } from './dbQueryHandlers.js';

export async function handleAdminAiEnhancePhoto(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  try {
    const body = await parseJsonBody(req);
    const {
      imageUrl,
      fullName,
      headline,
      gender,
      mode = 'enhance', // 'enhance' | 'regenerate'
      customPrompt,
    } = body;

    const cleanName = String(fullName || 'Kandidat').trim();
    const cleanHeadline = String(headline || 'Staff Profesional').trim();

    // Determine gender
    let detectedGender = gender;
    if (!detectedGender) {
      const nLower = cleanName.toLowerCase();
      const isFemale = /(siti|nur|wati|yani|aeni|tari|yuli|yusni|meis|seli|indri|saskia|putri|dewi|ayu|lia|wulan|fitri|diah|indah|rahayu|novi|kartika|dian|retno|dwi|lestari|tika|widya|ratna|maya|mega|amelia|fadila|fatimah|aulia|safitri|anisa|annisa|mutiara|bella|shinta|intan|desy|desi|vina|eka|anggi|nadia|naysilla|rizky)/i.test(nLower);
      detectedGender = isFemale ? 'wanita' : 'pria';
    }

    const genderText = detectedGender === 'wanita' ? 'wanita Indonesia' : 'pria Indonesia';

    const SYSTEM_RESTORATION_INSTRUCTION = `You are an image restoration engine, not an image generator.

For every restoration request:
- Treat the supplied image as the absolute visual source.
- Never redesign or reinterpret the subject.
- Never replace the face.
- Never change the person's identity.
- Never change clothing, background, pose, expression, framing, colors or composition.
- Do not beautify.
- Do not create details that cannot reasonably be recovered.
- Only remove blur, noise and compression artifacts and increase resolution.
- Structural similarity and identity preservation are more important than visual perfection.
- When uncertain, preserve the original pixels instead of inventing new content.`;

    const STRICT_UPSCALE_4K_PROMPT_CONFIG = {
      task: "STRICT_IMAGE_RESTORATION_4K",
      mode: "image_to_image_restoration",
      priority: "PRESERVE_ORIGINAL_IMAGE",
      instruction: "Gunakan GAMBAR INPUT sebagai sumber visual absolut. Ini adalah tugas RESTORASI dan UPSCALE, BUKAN generate ulang, BUKAN membuat portrait baru, BUKAN mengganti wajah. Pertahankan orang, identitas, wajah, ekspresi, pose, rambut, pakaian, background, pencahayaan, framing, crop, warna, teks, badge, logo, dan seluruh komposisi gambar asli. Hanya perbaiki blur, noise, ketajaman, detail dan resolusi.",
      identity_preservation: {
        enabled: true,
        strength: "MAXIMUM",
        instruction: "Wajah hasil HARUS tetap orang yang sama persis dengan gambar input. Jangan reinterpretasi wajah. Jangan membuat bentuk mata, hidung, bibir, rahang, alis, telinga atau proporsi baru.",
        preserve: [
          "face geometry",
          "eye shape",
          "eye spacing",
          "eyebrow shape",
          "nose shape",
          "lip shape",
          "jawline",
          "face width",
          "skin tone",
          "hairline",
          "hairstyle",
          "facial expression"
        ]
      },
      scene_preservation: {
        enabled: true,
        strength: "MAXIMUM",
        preserve: [
          "original background",
          "original clothing",
          "original pose",
          "original framing",
          "original camera angle",
          "original crop",
          "original lighting direction",
          "original colors",
          "all UI overlays",
          "all labels",
          "all logos",
          "all badges"
        ],
        instruction: "Jangan mengganti background. Jangan mengganti pakaian. Jangan menambahkan studio, kantor, salon, ruangan, benda, aksesori atau elemen baru."
      },
      restoration: {
        deblur: true,
        denoise: true,
        remove_compression_artifacts: true,
        recover_edges: true,
        recover_hair_detail: true,
        recover_skin_detail: true,
        natural_skin_texture: true,
        correct_minor_exposure: true,
        correct_minor_white_balance: true,
        upscale: "4K",
        sharpening: "natural",
        detail_recovery: "conservative"
      },
      face_restoration: {
        enabled: true,
        method: "conservative",
        beautification: false,
        skin_smoothing: false,
        face_swap: false,
        face_redesign: false,
        instruction: "Perjelas informasi wajah yang memang ada pada gambar input. Jika suatu detail tidak dapat dipastikan dari sumber, jangan mengarang detail baru."
      },
      composition_lock: {
        enabled: true,
        instruction: "Posisi kepala, ukuran wajah, arah pandangan, bahu, rambut, pakaian dan semua objek harus tetap pada koordinat visual yang sama seperti gambar asli."
      },
      background_lock: {
        enabled: true,
        instruction: "Background wajib identik dengan input. Hanya boleh dibersihkan dari blur/noise ringan. Tidak boleh diganti."
      },
      color_lock: {
        enabled: true,
        instruction: "Pertahankan warna dominan gambar asli. Jangan melakukan recolor atau cinematic grading."
      },
      text_and_ui_lock: {
        enabled: true,
        instruction: "Jangan mengubah, menghapus, menambahkan atau menulis ulang teks, label, ikon, badge dan elemen UI yang sudah ada."
      },
      forbidden: [
        "generate a new person",
        "different face",
        "face replacement",
        "face swap",
        "beautification",
        "change expression",
        "change hairstyle",
        "change clothing",
        "change background",
        "change pose",
        "change camera angle",
        "change crop",
        "invent facial details",
        "add makeup",
        "make eyes larger",
        "reshape nose",
        "reshape jaw",
        "smooth plastic skin",
        "professional portrait recreation",
        "studio portrait",
        "cinematic portrait",
        "AI portrait",
        "new environment",
        "additional objects"
      ],
      negative_prompt: "different person, new face, reconstructed identity, face swap, altered facial structure, beauty filter, plastic skin, perfect model face, changed eyes, changed nose, changed lips, changed jawline, changed hairstyle, different clothes, different background, office background, salon background, studio background, cinematic background, portrait recreation, artificial lighting, new objects, different pose, different crop, hallucinated details",
      quality_target: {
        "resolution": "4K",
        "realism": "photographic",
        "identity_similarity": "maximum",
        "structural_similarity": "maximum",
        "visual_change": "minimum"
      },
      final_instruction: "OUTPUT harus terlihat seperti gambar input yang sama persis tetapi diambil dengan kamera yang lebih fokus dan beresolusi tinggi. Jika harus memilih antara membuat gambar lebih cantik atau mempertahankan gambar asli, SELALU pilih mempertahankan gambar asli."
    };

    const strictUpscale4kPromptString = `${SYSTEM_RESTORATION_INSTRUCTION}\n\nSTRICT_RESTORATION_SPECIFICATION:\n${JSON.stringify(STRICT_UPSCALE_4K_PROMPT_CONFIG, null, 2)}`;

    // Imagen API credentials & endpoints (env-only)
    const IMAGEN_API_KEY = (process.env.IMAGEN_API_KEY || '').trim();
    if (!IMAGEN_API_KEY) {
      return sendJson(res, 503, {
        ok: false,
        message: 'Layanan AI Imagen belum dikonfigurasi pada server (set IMAGEN_API_KEY di environment).',
      });
    }
    const PRIMARY_IMAGEN_URL = process.env.IMAGEN_LOCAL_URL || 'http://127.0.0.1:8101';
    const FALLBACK_IMAGEN_URL = (process.env.IMAGEN_PUBLIC_URL || 'https://img.vrintex.web.id').trim();

    async function callImagen(path, payload) {
      const urlsToTry = [PRIMARY_IMAGEN_URL, FALLBACK_IMAGEN_URL];
      let lastError = null;

      for (const baseUrl of urlsToTry) {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 65000);

          const resp = await fetch(`${baseUrl}${path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': IMAGEN_API_KEY,
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
          });
          clearTimeout(timeout);

          if (resp.ok) {
            return await resp.json();
          } else {
            const errText = await resp.text().catch(() => '');
            lastError = new Error(`HTTP ${resp.status}: ${errText.slice(0, 200)}`);
          }
        } catch (netErr) {
          lastError = netErr;
        }
      }
      throw lastError || new Error('Gagal menghubungi service AI Imagen');
    }

    let resultUrl = '';

    // Mode 'enhance' (4K Upscale & Image Restoration - NEVER fallback to text-to-image)
    if (mode === 'enhance') {
      if (!imageUrl) {
        return sendJson(res, 400, {
          ok: false,
          message: 'Foto referensi asli tidak ditemukan untuk proses 4K upscale.',
        });
      }

      const prompt = customPrompt || strictUpscale4kPromptString;

      const respData = await callImagen('/v1/images/generations', {
        prompt,
        image: imageUrl,
        model: 'antigravity/gemini-3.1-flash-image',
        response_format: 'url',
        n: 1,
      });

      if (respData?.data?.[0]?.url) {
        resultUrl = respData.data[0].url;
      }

      if (!resultUrl) {
        throw new Error('AI Imagen tidak menghasilkan URL gambar hasil 4K upscale.');
      }

      return sendJson(res, 200, {
        ok: true,
        photo_url: resultUrl,
        mode: 'enhance',
        message: 'Foto berhasil di-upscale ke 4K Ultra HD!',
      });
    }

    // Mode 'regenerate' (Baru / variasi pas foto studio via text-to-image)
    const prompt = customPrompt ||
      `Pas foto formal studio profesional ultra HD kualitas 4K untuk kandidat pelamar kerja ${genderText} bernama ${cleanName}, profesi ${cleanHeadline}. Berpenampilan rapi, busana kerja formal elegan, wajah Indonesia natural, senyum ramah profesional, pencahayaan studio tajam jernih, latar belakang studio polos formal netral.`;

    const genData = await callImagen('/generate', {
      prompt,
      model: 'antigravity/gemini-3.1-flash-image',
      n: 1,
    });

    if (genData?.images?.[0]) {
      resultUrl = genData.images[0];
    }

    if (!resultUrl) {
      throw new Error('AI Imagen tidak menghasilkan URL gambar baru.');
    }

    return sendJson(res, 200, {
      ok: true,
      photo_url: resultUrl,
      mode: 'regenerate',
      message: 'Foto profil baru berhasil digenerate!',
    });
  } catch (err) {
    console.error('[handleAdminAiEnhancePhoto Error]:', err);
    return sendJson(res, 500, {
      ok: false,
      message: err.message || 'Gagal memproses peningkatan foto dengan AI Imagen',
    });
  }
}

// ---------------------------------------------------------------------------
// Talent Biodata Archive Handlers (Auto-archive candidates without real photos)
// ---------------------------------------------------------------------------
export async function handleAdminTalentsAutoArchiveNoPhoto(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  try {
    const body = await parseJsonBody(req).catch(() => ({}));
    const dryRun = body.dry_run === true;

    // Detect all talents without real photos:
    // Detect all talents without real photos:
    // Empty/null OR avatar / pixar / dicebear / placeholder
    const candidateSql = `
      SELECT id, headline, photo_url, is_published, is_archived
      FROM talent_marketplace_posts
      WHERE (
        photo_url IS NULL 
        OR TRIM(photo_url) = '' 
        OR LOWER(photo_url) LIKE '%avatar%'
        OR LOWER(photo_url) LIKE '%pixar%' 
        OR LOWER(photo_url) LIKE '%dicebear%' 
        OR LOWER(photo_url) LIKE '%placeholder%'
        OR LOWER(photo_url) LIKE '%illustration%'
        OR LOWER(photo_url) LIKE '%cartoon%'
      )
    `;
    const matchingRows = queryAll(candidateSql);

    if (dryRun) {
      return sendJson(res, 200, {
        ok: true,
        dry_run: true,
        total_matching: matchingRows.length,
        already_archived: matchingRows.filter((r) => r.is_archived === 1).length,
        to_archive: matchingRows.filter((r) => r.is_archived !== 1).length,
        candidates: matchingRows,
      });
    }

    const newlyArchivedCount = matchingRows.filter((r) => r.is_archived !== 1).length;
    const now = new Date().toISOString();
    // Update all matching rows to be archived and unpublished
    const updateSql = `
      UPDATE talent_marketplace_posts
      SET is_archived = 1,
          is_published = 0,
          archive_reason = 'Otomatis diarsipkan: Menggunakan profil avatar (bukan pas foto asli)',
          archived_at = ?,
          updated_at = ?
      WHERE (
        photo_url IS NULL 
        OR TRIM(photo_url) = '' 
        OR LOWER(photo_url) LIKE '%avatar%'
        OR LOWER(photo_url) LIKE '%pixar%' 
        OR LOWER(photo_url) LIKE '%dicebear%' 
        OR LOWER(photo_url) LIKE '%placeholder%'
        OR LOWER(photo_url) LIKE '%illustration%'
        OR LOWER(photo_url) LIKE '%cartoon%'
      )
      AND (is_archived IS NULL OR is_archived = 0)
    `;

    execute(updateSql, [now, now]);
    if (jobSearchCache && typeof jobSearchCache.clear === 'function') {
      jobSearchCache.clear();
    }

    const updatedRows = queryAll(
      `SELECT id, headline, is_archived, is_published FROM talent_marketplace_posts WHERE is_archived = 1`
    );

    return sendJson(res, 200, {
      ok: true,
      archived_count: newlyArchivedCount,
      total_matching: matchingRows.length,
      message: `Berhasil mengarsipkan otomatis ${newlyArchivedCount} biodata pelamar yang tidak terdeteksi foto profilnya.`,
      updated_rows: updatedRows,
    });
  } catch (err) {
    console.error('[handleAdminTalentsAutoArchiveNoPhoto Error]:', err);
    return sendJson(res, 500, {
      ok: false,
      message: err.message || 'Gagal memproses arsip otomatis pelamar tanpa foto',
    });
  }
}

export async function handleAdminTalentsToggleArchive(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  try {
    const body = await parseJsonBody(req);
    const { id, is_archived, reason } = body;
    if (!id) {
      return sendJson(res, 400, { message: 'ID talent wajib diisi.' });
    }

    const target = queryOne('SELECT * FROM talent_marketplace_posts WHERE id = ?', [id]);
    if (!target) {
      return sendJson(res, 404, { message: 'Data talent tidak ditemukan.' });
    }

    const now = new Date().toISOString();
    const newArchived = is_archived ? 1 : 0;
    // If archiving: set is_published to 0. If unarchiving: restore is_published to 1
    const newPublished = newArchived === 1 ? 0 : 1;
    const archiveReason = newArchived === 1 ? (reason || 'Diarsipkan oleh Admin') : '';
    const archivedAt = newArchived === 1 ? now : null;

    execute(
      `UPDATE talent_marketplace_posts 
       SET is_archived = ?, is_published = ?, archive_reason = ?, archived_at = ?, updated_at = ?
       WHERE id = ?`,
      [newArchived, newPublished, archiveReason, archivedAt, now, id]
    );
    if (jobSearchCache && typeof jobSearchCache.clear === 'function') {
      jobSearchCache.clear();
    }

    const updated = queryOne('SELECT * FROM talent_marketplace_posts WHERE id = ?', [id]);
    return sendJson(res, 200, {
      ok: true,
      talent: enrichRowRelations('talent_marketplace_posts', updated),
      message: newArchived === 1 ? 'Biodata berhasil diarsipkan.' : 'Biodata berhasil dipulihkan dari arsip.',
    });
  } catch (err) {
    console.error('[handleAdminTalentsToggleArchive Error]:', err);
    return sendJson(res, 500, { ok: false, message: err.message });
  }
}

export async function handleAdminTalentsBulkArchive(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  try {
    const body = await parseJsonBody(req);
    const { ids, is_archived, reason } = body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return sendJson(res, 400, { message: 'Daftar ID talent wajib disertakan.' });
    }

    const now = new Date().toISOString();
    const newArchived = is_archived ? 1 : 0;
    const newPublished = newArchived === 1 ? 0 : 1;
    const archiveReason = newArchived === 1 ? (reason || 'Diarsipkan massal oleh Admin') : '';
    const archivedAt = newArchived === 1 ? now : null;

    const placeholders = ids.map(() => '?').join(', ');
    execute(
      `UPDATE talent_marketplace_posts 
       SET is_archived = ?, is_published = ?, archive_reason = ?, archived_at = ?, updated_at = ?
       WHERE id IN (${placeholders})`,
      [newArchived, newPublished, archiveReason, archivedAt, now, ...ids]
    );
    if (jobSearchCache && typeof jobSearchCache.clear === 'function') {
      jobSearchCache.clear();
    }

    return sendJson(res, 200, {
      ok: true,
      count: ids.length,
      message: `${ids.length} biodata pelamar berhasil ${newArchived === 1 ? 'diarsipkan' : 'dipulihkan'}.`,
    });
  } catch (err) {
    console.error('[handleAdminTalentsBulkArchive Error]:', err);
    return sendJson(res, 500, { ok: false, message: err.message });
  }
}

export async function handleAdminTalentsBulkDelete(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  try {
    const body = await parseJsonBody(req);
    const { ids } = body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return sendJson(res, 400, { message: 'Daftar ID talent wajib disertakan.' });
    }

    const placeholders = ids.map(() => '?').join(', ');
    try {
      execute(`DELETE FROM direct_job_offers WHERE post_id IN (${placeholders})`, ids);
    } catch {
      // ignore
    }

    execute(`DELETE FROM talent_marketplace_posts WHERE id IN (${placeholders})`, ids);

    if (jobSearchCache && typeof jobSearchCache.clear === 'function') {
      jobSearchCache.clear();
    }

    return sendJson(res, 200, {
      ok: true,
      count: ids.length,
      message: `${ids.length} biodata pelamar berhasil dihapus permanen.`,
    });
  } catch (err) {
    console.error('[handleAdminTalentsBulkDelete Error]:', err);
    return sendJson(res, 500, { ok: false, message: err.message });
  }
}

export async function handleAdminTalentsDelete(req, res) {
  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { message: auth.message });
  }

  try {
    const body = await parseJsonBody(req);
    const { id } = body;
    if (!id) {
      return sendJson(res, 400, { message: 'ID talent wajib diisi.' });
    }

    try {
      execute('DELETE FROM direct_job_offers WHERE post_id = ?', [id]);
    } catch {
      // ignore
    }

    execute('DELETE FROM talent_marketplace_posts WHERE id = ?', [id]);

    if (jobSearchCache && typeof jobSearchCache.clear === 'function') {
      jobSearchCache.clear();
    }

    return sendJson(res, 200, {
      ok: true,
      message: 'Biodata pelamar berhasil dihapus permanen.',
    });
  } catch (err) {
    console.error('[handleAdminTalentsDelete Error]:', err);
    return sendJson(res, 500, { ok: false, message: err.message });
  }
}

