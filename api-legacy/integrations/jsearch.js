import { apiRateLimiter } from '../../services/resilienceService.js';

function getClientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (Array.isArray(forwarded) && forwarded[0]) return String(forwarded[0]).split(',')[0].trim();
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim();
  return req.socket?.remoteAddress || '127.0.0.1';
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ message: 'Method tidak didukung. Gunakan GET.' });
    return;
  }

  const rateCheck = apiRateLimiter.check(getClientIp(req));
  if (!rateCheck.allowed) {
    res.status(429).json({
      message: 'Terlalu banyak permintaan pencarian lowongan. Silakan coba sesaat lagi.',
      code: 'RATE_LIMIT_EXCEEDED',
      retry_after: rateCheck.retryAfterSec,
    });
    return;
  }

  const apiKey = process.env.RAPIDAPI_KEY;
  if (!apiKey) {
    res.status(400).json({
      message: 'RAPIDAPI_KEY belum dikonfigurasi di environment server.',
      configured: false,
    });
    return;
  }

  try {
    const rawQuery = req.query?.query || req.query?.keywords || 'developer in Indonesia';
    const query = String(Array.isArray(rawQuery) ? rawQuery[0] : rawQuery).trim().slice(0, 200) || 'developer in Indonesia';
    const parsedPage = parseInt(String(req.query?.page || '1'), 10);
    const page = Number.isFinite(parsedPage) ? Math.max(1, Math.min(20, parsedPage)) : 1;
    const url = `https://jsearch.p.rapidapi.com/search?query=${encodeURIComponent(query)}&page=${page}`;

    const response = await fetch(url, {
      headers: {
        'X-RapidAPI-Key': apiKey,
        'X-RapidAPI-Host': 'jsearch.p.rapidapi.com',
      },
    });

    if (!response.ok) {
      res.status(response.status).json({ message: `RapidAPI error: ${response.statusText}` });
      return;
    }

    const data = await response.json();
    res.status(200).json(data);
  } catch (error) {
    res.status(500).json({ message: error.message || 'Gagal memuat data dari JSearch' });
  }
}
