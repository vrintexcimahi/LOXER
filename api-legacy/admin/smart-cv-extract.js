import { extractSmartCv } from '../../services/smartCvExtractorService.js';
import { verifySupabaseAdmin } from '../../services/supabaseAdminAuth.js';

export default async function handler(req, res) {
  if (req.method && req.method !== 'POST') {
    res.status(405).json({ message: 'Method tidak didukung. Gunakan POST.' });
    return;
  }

  const authResult = await verifySupabaseAdmin(req);
  if (authResult.error) {
    res.status(authResult.error.status).json({ message: authResult.error.message });
    return;
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const { imageBase64, cvText, fileName } = body;

    if (!imageBase64 && !cvText) {
      res.status(400).json({ message: 'Harap lampirkan berkas CV (PDF / JPG / PNG) atau masukkan teks ringkasan CV pelamar.' });
      return;
    }

    const extractedCv = await extractSmartCv({ imageBase64, cvText, fileName });
    res.status(200).json({ ok: true, cv: extractedCv });
  } catch (err) {
    console.error('[smart-cv-extract API Error]:', err);
    res.status(500).json({ message: err.message || 'Gagal mengekstrak biodata CV dengan AI Gemini 3.8' });
  }
}
