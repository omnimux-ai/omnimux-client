import {
  ANNOTATE_FONT_FAMILY,
  sanitizeAnnotationItem,
  type AnnotationItem,
} from '../../../../shared/imageTools/annotateModel.ts';

/**
 * Pure browser Canvas 2D helpers for lightweight local image operations.
 * Subsequent PRs add crop, mask, element guide, and outpaint composites here.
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

export interface GridSliceBlobItem {
  row: number;
  col: number;
  width: number;
  height: number;
  blob: Blob;
}

export async function sliceImageToGridBlobs(
  url: string,
  computeRects: (width: number, height: number) => Array<{
    row: number;
    col: number;
    x: number;
    y: number;
    width: number;
    height: number;
  }>,
): Promise<{ width: number; height: number; slices: GridSliceBlobItem[] }> {
  const loaded = await loadImageElement(url);
  const canvas = document.createElement('canvas');
  try {
    const rects = computeRects(loaded.width, loaded.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    const slices: GridSliceBlobItem[] = [];
    for (const rect of rects) {
      canvas.width = rect.width;
      canvas.height = rect.height;
      ctx.clearRect(0, 0, rect.width, rect.height);
      ctx.drawImage(
        loaded.img,
        rect.x,
        rect.y,
        rect.width,
        rect.height,
        0,
        0,
        rect.width,
        rect.height,
      );
      const blob = await canvasToPngBlob(canvas);
      slices.push({ row: rect.row, col: rect.col, width: rect.width, height: rect.height, blob });
    }
    return { width: loaded.width, height: loaded.height, slices };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    loaded.release();
  }
}

export async function cropImageToBlob(
  url: string,
  toPixels: (naturalWidth: number, naturalHeight: number) => {
    x: number;
    y: number;
    width: number;
    height: number;
  },
): Promise<{ blob: Blob; width: number; height: number }> {
  const loaded = await loadImageElement(url);
  const canvas = document.createElement('canvas');
  try {
    const px = toPixels(loaded.width, loaded.height);
    canvas.width = px.width;
    canvas.height = px.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(loaded.img, px.x, px.y, px.width, px.height, 0, 0, px.width, px.height);
    const blob = await canvasToPngBlob(canvas);
    return { blob, width: px.width, height: px.height };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    loaded.release();
  }
}

export async function compositeAnnotationsToBlob(
  url: string,
  items: readonly AnnotationItem[],
): Promise<{ blob: Blob; width: number; height: number }> {
  const loaded = await loadImageElement(url);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = loaded.width;
    canvas.height = loaded.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(loaded.img, 0, 0, loaded.width, loaded.height);
    const scale = Math.max(1, Math.max(loaded.width, loaded.height) / 600);
    for (const rawItem of items) {
      const item = sanitizeAnnotationItem(rawItem);
      if (!item) continue;
      ctx.strokeStyle = item.color;
      ctx.fillStyle = item.color;
      ctx.lineWidth = item.strokeWidth * scale;
      ctx.lineCap = 'round';
      if (item.type === 'brush' && item.points.length >= 2) {
        ctx.lineJoin = 'round';
        ctx.beginPath();
        item.points.forEach((p, idx) => {
          const px = p.x * loaded.width;
          const py = p.y * loaded.height;
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      } else if (item.type === 'rect') {
        ctx.lineJoin = 'miter';
        ctx.strokeRect(
          item.x * loaded.width,
          item.y * loaded.height,
          item.width * loaded.width,
          item.height * loaded.height,
        );
      } else if (item.type === 'text') {
        ctx.textBaseline = 'top';
        ctx.font = `600 ${Math.round(Math.max(16, item.strokeWidth * 4.5 * scale))}px ${ANNOTATE_FONT_FAMILY}`;
        ctx.fillText(item.text, item.x * loaded.width, item.y * loaded.height);
      }
    }
    const blob = await canvasToPngBlob(canvas);
    return { blob, width: loaded.width, height: loaded.height };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    loaded.release();
  }
}
