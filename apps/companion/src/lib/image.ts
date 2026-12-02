// Client-side image prep: downsize to <= 1600px on the long edge and re-encode as JPEG at 0.85.
// Re-encoding through a canvas drops EXIF/GPS and other metadata.
export const MAX_EDGE = 1600;
export const JPEG_QUALITY = 0.85;

export interface PreparedImage { blob: Blob; url: string; width: number; height: number }

async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      // 'from-image' bakes the EXIF rotation into the pixels before the metadata is dropped.
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch { /* fall through to <img> */ }
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error("We couldn't open that picture. Try a JPEG, PNG or WebP photo.");
  }
  return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
}

export async function prepareImage(file: File): Promise<PreparedImage> {
  if (!/^image\//.test(file.type) && file.type !== '') throw new Error('Please choose a picture file.');
  const d = await decode(file);
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(d.width, d.height));
    const width = Math.max(1, Math.round(d.width * scale));
    const height = Math.max(1, Math.round(d.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error("This browser can't prepare the picture.");
    ctx.fillStyle = '#ffffff'; // flatten transparency for JPEG
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(d.source, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', JPEG_QUALITY));
    if (!blob) throw new Error("We couldn't prepare that picture. Please try another.");
    return { blob, url: URL.createObjectURL(blob), width, height };
  } finally {
    d.close();
  }
}
