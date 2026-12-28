import {
  computeOutpaintCanvasSize,
  type OutpaintMargins,
} from '../../../../shared/imageTools/outpaintMath.ts';
import { canvasToPngBlob, loadImageElement } from './imageCanvasProcessor.ts';

/**
 * Render the source image positioned inside a transparent expanded PNG canvas
 * capped at `maxLongEdge` (default 2048px) so laptops stay responsive.
 */
export async function compositeOutpaintCanvasBlob(
  url: string,
  margins: OutpaintMargins,
  maxLongEdge = 2048,
  signal?: AbortSignal,
): Promise<{ blob: Blob; width: number; height: number }> {
  const loaded = await loadImageElement(url, signal);
  let canvas: HTMLCanvasElement | null = null;
  try {
    if (signal?.aborted) {
      const err = new Error('Operation aborted');
      err.name = 'AbortError';
      throw err;
    }
    const layout = computeOutpaintCanvasSize(loaded.width, loaded.height, margins, maxLongEdge);
    canvas = document.createElement('canvas');
    canvas.width = layout.canvasWidth;
    canvas.height = layout.canvasHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.clearRect(0, 0, layout.canvasWidth, layout.canvasHeight);
    ctx.drawImage(
      loaded.img,
      layout.drawX,
      layout.drawY,
      layout.drawWidth,
      layout.drawHeight,
    );
    if (signal?.aborted) {
      const err = new Error('Operation aborted');
      err.name = 'AbortError';
      throw err;
    }
    const blob = await canvasToPngBlob(canvas);
    if (signal?.aborted) {
      const err = new Error('Operation aborted');
      err.name = 'AbortError';
      throw err;
    }
    return { blob, width: layout.canvasWidth, height: layout.canvasHeight };
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    loaded.release();
  }
}
