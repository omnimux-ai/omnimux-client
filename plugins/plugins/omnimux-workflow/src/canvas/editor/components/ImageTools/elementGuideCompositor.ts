import type { ElementEditMark } from '../../../../shared/imageTools/elementEditModel.ts';
import { renumberElementMarks } from '../../../../shared/imageTools/elementEditModel.ts';
import { canvasToPngBlob, loadImageElement } from './imageCanvasProcessor.ts';

const MAX_GUIDE_EDGE = 2048;

// Distinct high-contrast colors kept solely inside exported guide PNG pixels.
const MODIFY_COLOR = '#6757e7';
const MOVE_COLOR = '#f59e0b';
const BADGE_TEXT_COLOR = '#ffffff';
const MOVE_BADGE_TEXT_COLOR = '#1f2937';

function drawArrow(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  scale: number,
): void {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const headLen = 14 * scale;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();
}

/**
 * Render numbered 1..N element markers, box/brush outlines, and move arrows
 * onto the source image capped at 2048px on the long edge.
 */
export async function compositeElementGuideBlob(
  url: string,
  rawMarks: readonly ElementEditMark[],
  signal?: AbortSignal,
): Promise<{ blob: Blob; width: number; height: number }> {
  const loaded = await loadImageElement(url, signal);
  const scaleFactor = Math.min(1, MAX_GUIDE_EDGE / Math.max(loaded.width, loaded.height));
  const width = Math.max(1, Math.round(loaded.width * scaleFactor));
  const height = Math.max(1, Math.round(loaded.height * scaleFactor));
  const strokeScale = Math.max(1, Math.max(width, height) / 640);
  const marks = renumberElementMarks(rawMarks);

  const canvas = document.createElement('canvas');
  try {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(loaded.img, 0, 0, width, height);

    for (const mark of marks) {
      const color = mark.action === 'move' ? MOVE_COLOR : MODIFY_COLOR;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 3 * strokeScale;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (mark.shape === 'box' && mark.box) {
        ctx.save();
        ctx.setLineDash([8 * strokeScale, 6 * strokeScale]);
        ctx.strokeRect(
          mark.box.x * width,
          mark.box.y * height,
          mark.box.w * width,
          mark.box.h * height,
        );
        ctx.restore();
      } else if (mark.shape === 'brush' && mark.points && mark.points.length >= 2) {
        ctx.beginPath();
        mark.points.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(pt.x * width, pt.y * height);
          else ctx.lineTo(pt.x * width, pt.y * height);
        });
        ctx.stroke();
      }

      const ax = mark.anchor.x * width;
      const ay = mark.anchor.y * height;
      if (mark.action === 'move' && mark.targetPos) {
        drawArrow(ctx, ax, ay, mark.targetPos.x * width, mark.targetPos.y * height, strokeScale);
      }

      const badgeR = 13 * strokeScale;
      ctx.beginPath();
      ctx.arc(ax, ay, badgeR, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2 * strokeScale;
      ctx.strokeStyle = BADGE_TEXT_COLOR;
      ctx.stroke();

      ctx.fillStyle = mark.action === 'move' ? MOVE_BADGE_TEXT_COLOR : BADGE_TEXT_COLOR;
      ctx.font = `700 ${Math.round(13 * strokeScale)}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(mark.index), ax, ay + strokeScale * 0.5);
    }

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
    loaded.release();
  }
}
