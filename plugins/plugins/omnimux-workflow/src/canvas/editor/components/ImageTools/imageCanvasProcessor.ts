/**
 * Pure browser Canvas 2D helpers for lightweight local image operations.
 * Subsequent PRs add grid slice, crop, annotate, mask, element guide, and outpaint composites here.
 */

export interface LoadedImageResult {
  img: HTMLImageElement;
  width: number;
  height: number;
  /** Release the backing object URL after all drawImage/toBlob calls complete. */
  release: () => void;
}

export async function loadImageElement(url: string): Promise<LoadedImageResult> {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) {
    throw new Error(`Failed to fetch image (${response.status})`);
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      URL.revokeObjectURL(objectUrl);
    }
  };
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = objectUrl;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) {
      throw new Error('Image has invalid dimensions');
    }
    return { img, width, height, release };
  } catch (error) {
    release();
    throw error;
  }
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Canvas PNG export failed'));
    }, 'image/png');
  });
}

export async function rotateImage90Blob(
  url: string,
): Promise<{ blob: Blob; width: number; height: number }> {
  const loaded = await loadImageElement(url);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = loaded.height;
    canvas.height = loaded.width;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.translate(loaded.height, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(loaded.img, 0, 0, loaded.width, loaded.height);
    const blob = await canvasToPngBlob(canvas);
    return { blob, width: loaded.height, height: loaded.width };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    loaded.release();
  }
}
