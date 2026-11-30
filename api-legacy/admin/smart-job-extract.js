import { extractSmartJobAd } from '../../services/smartJobExtractorService.js';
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
    const { imageBase64, postUrl, postText } = body;

    if (!imageBase64 && !postUrl && !postText) {
      res.status(400).json({ message: 'Harap lampirkan gambar poster loker atau masukkan link postingan Facebook / teks info loker.' });
      return;
    }

    const extractedJob = await extractSmartJobAd({ imageBase64, postUrl, postText });
    res.status(200).json({ ok: true, job: extractedJob });
  } catch (err) {
    console.error('[smart-job-extract API Error]:', err);
    res.status(500).json({ message: err.message || 'Gagal mengekstrak iklan loker dengan AI Gemini 3.8' });
  }
}
