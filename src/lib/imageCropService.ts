/**
 * LOXER Image Crop Service
 * Zero-dependency HTML5 Canvas face & document element cropping
 */

export async function cropFaceFromDocumentImage(
  imageUrl: string,
  box: [number, number, number, number] | number[] = [220, 680, 800, 970],
  outputSize = 360
): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      try {
        const [ymin = 220, xmin = 680, ymax = 800, xmax = 970] = box;
        const naturalW = img.naturalWidth || img.width;
        const naturalH = img.naturalHeight || img.height;

        const cropX = Math.max(0, (xmin / 1000) * naturalW);
        const cropY = Math.max(0, (ymin / 1000) * naturalH);
        const cropW = Math.min(naturalW - cropX, Math.max(10, ((xmax - xmin) / 1000) * naturalW));
        const cropH = Math.min(naturalH - cropY, Math.max(10, ((ymax - ymin) / 1000) * naturalH));

        const canvas = document.createElement('canvas');
        canvas.width = outputSize;
        canvas.height = outputSize;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Canvas 2D context tidak tersedia.');
        }

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, outputSize, outputSize);
        ctx.drawImage(img, cropX, cropY, cropW, cropH, 0, 0, outputSize, outputSize);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
        resolve(dataUrl);
      } catch (err) {
        reject(err);
      }
    };

    img.onerror = () => {
      reject(new Error('Gagal memuat gambar untuk crop wajah.'));
    };

    img.src = imageUrl;
  });
}
