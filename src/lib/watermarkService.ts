/**
 * LOXER Watermark Service
 * Zero-dependency HTML5 Canvas & SVG Watermarking for applicant identity documents (KTP, Ijazah, CV)
 * Protects against identity theft and unauthorized document re-use
 */

function escapeXmlText(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates an encoded SVG data URL representing a diagonal repeating security watermark pattern
 */
export function getWatermarkPatternDataUrl(label = 'HANYA UNTUK VERIFIKASI LOXER'): string {
  const safeLabel = escapeXmlText(label);
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">
      <text x="30" y="100" fill="rgba(14, 165, 233, 0.16)" font-family="system-ui, sans-serif" font-weight="900" font-size="11" transform="rotate(-25 160 100)" text-anchor="middle" letter-spacing="1">
        ${safeLabel}
      </text>
      <text x="30" y="122" fill="rgba(100, 116, 139, 0.14)" font-family="monospace" font-weight="700" font-size="9" transform="rotate(-25 160 100)" text-anchor="middle">
        LOXER SECURE VERIFICATION • SALINAN RESMI
      </text>
    </svg>
  `.trim().replace(/\s+/g, ' ');

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * Stamps an image with high-contrast, permanent diagonal watermarks using HTML5 Canvas,
 * then triggers a client-side file download.
 */
export async function downloadWatermarkedImage({
  imageUrl,
  originalFilename,
  applicantName,
  verificationCode,
}: {
  imageUrl: string;
  originalFilename: string;
  applicantName?: string;
  verificationCode?: string;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Canvas 2D context tidak tersedia.');
        }

        // Draw original document image
        ctx.drawImage(img, 0, 0);

        // Watermark Styling
        const fontSize = Math.max(16, Math.round(canvas.width / 32));
        ctx.font = `900 ${fontSize}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const mainText = 'HANYA UNTUK VERIFIKASI LOXER';
        const dateStr = new Date().toLocaleDateString('id-ID', {
          day: '2-digit',
          month: 'long',
          year: 'numeric',
        });
        const subText = `${applicantName ? applicantName.toUpperCase() + ' • ' : ''}${dateStr}${verificationCode ? ' • REF: ' + verificationCode : ''}`;

        // Repeating diagonal grid pattern
        const stepX = fontSize * 14;
        const stepY = fontSize * 7;
        const diagonalAngle = -28 * (Math.PI / 180);

        ctx.save();
        for (let x = -canvas.width * 0.5; x < canvas.width * 1.5; x += stepX) {
          for (let y = -canvas.height * 0.5; y < canvas.height * 1.5; y += stepY) {
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(diagonalAngle);

            // Subtle dark drop-shadow for contrast on light documents
            ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
            ctx.fillText(mainText, 2, 2);

            // Bright foreground text
            ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
            ctx.fillText(mainText, 0, 0);

            // Subtitle
            ctx.font = `700 ${Math.round(fontSize * 0.52)}px monospace`;
            ctx.fillStyle = 'rgba(14, 165, 233, 0.85)';
            ctx.fillText(subText, 0, fontSize * 0.75);

            ctx.restore();
          }
        }
        ctx.restore();

        // Footer Security Banner
        const bannerHeight = Math.max(30, Math.round(canvas.height * 0.04));
        ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
        ctx.fillRect(0, canvas.height - bannerHeight, canvas.width, bannerHeight);

        ctx.font = `bold ${Math.round(bannerHeight * 0.42)}px sans-serif`;
        ctx.fillStyle = '#38bdf8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          'DILINDUNGI SISTEM VERIFIKASI IDENTITAS LOXER • SALINAN UNTUK TINJAUAN REKRUTMEN SAJA',
          canvas.width / 2,
          canvas.height - bannerHeight / 2
        );

        // Convert to blob and download
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('Gagal mengekspor blob kanvas watermark.'));
              return;
            }
            const blobUrl = URL.createObjectURL(blob);
            const link = document.createElement('a');
            const nameBase = originalFilename.replace(/\.[^/.]+$/, '');
            link.download = `${nameBase}_watermarked_loxer.png`;
            link.href = blobUrl;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
            resolve();
          },
          'image/png',
          0.95
        );
      } catch (err) {
        reject(err);
      }
    };

    img.onerror = () => {
      reject(new Error('Gagal memuat gambar untuk proses watermark.'));
    };

    img.src = imageUrl;
  });
}
