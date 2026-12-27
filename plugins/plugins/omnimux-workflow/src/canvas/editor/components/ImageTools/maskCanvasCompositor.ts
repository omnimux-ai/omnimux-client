import {
  clamp01,
  type MaskStroke,
} from '../../../../shared/imageTools/maskEditPrompt.ts';
import { canvasToPngBlob, loadImageElement } from './imageCanvasProcessor.ts';

const MAX_MASK_GUIDE_EDGE = 2048;

// Distinct high-contrast overlay color kept solely in Canvas pixel buffers.
export const MASK_GUIDE_COLOR = '#ff00b8';

/**
 * Draw strokes onto an offscreen mask canvas (supporting destination-out eraser)
 * then composite onto the source image capped at 2048px on the long edge.
 */
export async function compositeMaskGuideBlob(
  url: string,
  strokes: readonly MaskStroke[],
  signal?: AbortSignal,
): Promise<{ blob: Blob; width: number; height: number }> {
  const loaded = await loadImageElement(url, signal);
  const scale = Math.min(1, MAX_MASK_GUIDE_EDGE / Math.max(loaded.width, loaded.height));
  const width = Math.max(1, Math.round(loaded.width * scale));
  const height = Math.max(1, Math.round(loaded.height * scale));
  const minEdge = Math.min(width, height);

  const canvas = document.createElement('canvas');
  const maskCanvas = document.createElement('canvas');
  try {
    canvas.width = width;
    canvas.height = height;
    maskCanvas.width = width;
    maskCanvas.height = height;
    const ctx = canvas.getContext('2d');
    const mctx = maskCanvas.getContext('2d');
    if (!ctx || !mctx) throw new Error('Canvas 2D context unavailable');

    for (const stroke of strokes) {
      if (stroke.kind === 'box') {
        mctx.globalCompositeOperation = 'source-over';
        mctx.fillStyle = MASK_GUIDE_COLOR;
        mctx.fillRect(
          clamp01(stroke.x) * width,
          clamp01(stroke.y) * height,
          clamp01(stroke.w) * width,
          clamp01(stroke.h) * height,
        );
        continue;
      }

      if (stroke.points.length === 0) continue;
      const r = Math.max(2, Math.min(0.25, Number.isFinite(stroke.radius) ? stroke.radius : 0.04) * minEdge);
      mctx.globalCompositeOperation = stroke.kind === 'eraser' ? 'destination-out' : 'source-over';
      mctx.strokeStyle = MASK_GUIDE_COLOR;
      mctx.fillStyle = MASK_GUIDE_COLOR;
      mctx.lineWidth = r * 2;
      mctx.lineCap = 'round';
      mctx.lineJoin = 'round';

      if (stroke.points.length === 1) {
        const pt = stroke.points[0]!;
        mctx.beginPath();
        mctx.arc(clamp01(pt.x) * width, clamp01(pt.y) * height, r, 0, Math.PI * 2);
        mctx.fill();
      } else {
        mctx.beginPath();
        stroke.points.forEach((pt, idx) => {
          const px = clamp01(pt.x) * width;
          const py = clamp01(pt.y) * height;
          if (idx === 0) mctx.moveTo(px, py);
          else mctx.lineTo(px, py);
        });
        mctx.stroke();
      }
    }

    ctx.drawImage(loaded.img, 0, 0, width, height);
    ctx.save();
    ctx.globalAlpha = 0.72;
    ctx.drawImage(maskCanvas, 0, 0);
    ctx.restore();

    if (signal?.aborted) {
      const err = new Error('Operation aborted');
      err.name = 'AbortError';
      throw err;
    }
    const blob = await canvasToPngBlob(canvas);
    return { blob, width, height };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    maskCanvas.width = 0;
    maskCanvas.height = 0;
    loaded.release();
  }
}
