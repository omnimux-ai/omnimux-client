/**
 * 全屏预览 Canvas 标注矢量模型与合成工具。
 * 所有坐标均归一化到 [0, 1]，确保缩放/平移/窗口变化时笔画严格贴合原图。
 */

export const ANNOTATION_COLORS = Object.freeze([
  { id: 'red', label: '红', cssVar: '--dsw-alias-state-error-primary', value: '#ef4444' }, // exempt-ui03: 画笔标注墨色（像素渲染入合成图）
  { id: 'blue', label: '蓝', cssVar: '--dsw-alias-state-business-primary', value: '#2563eb' }, // exempt-ui03: 画笔标注墨色（像素渲染入合成图）
  { id: 'amber', label: '黄', cssVar: '--dsw-alias-state-warn-primary', value: '#f59e0b' }, // exempt-ui03: 画笔标注墨色（像素渲染入合成图）
]);

const DEFAULT_MAX_EDGE = 2048;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function normalizeStrokePoint(point) {
  return {
    x: clamp01(Number(point?.x)),
    y: clamp01(Number(point?.y)),
  };
}

/**
 * 在指定 2D context 上按目标宽高重放归一化笔画。
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {number} height
 * @param {Array<{ kind: 'freehand' | 'rect', color?: string, strokeWidth?: number, points: Array<{ x: number, y: number }> }>} strokes
 */
export function renderStrokesToContext(ctx, width, height, strokes) {
  if (!ctx || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  if (!Array.isArray(strokes) || strokes.length === 0) return;

  const baseScale = Math.max(1, Math.min(width, height) / 480);

  for (const stroke of strokes) {
    const points = Array.isArray(stroke?.points) ? stroke.points : [];
    if (points.length === 0) continue;
    const strokeWidth = Math.max(2, (Number(stroke.strokeWidth) || 3) * baseScale);
    ctx.save();
    ctx.strokeStyle = typeof stroke.color === 'string' && stroke.color ? stroke.color : ANNOTATION_COLORS[0].value;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (stroke.kind === 'rect' && points.length >= 2) {
      const start = normalizeStrokePoint(points[0]);
      const end = normalizeStrokePoint(points[points.length - 1]);
      const x = Math.min(start.x, end.x) * width;
      const y = Math.min(start.y, end.y) * height;
      const w = Math.abs(end.x - start.x) * width;
      const h = Math.abs(end.y - start.y) * height;
      if (w >= 1 || h >= 1) {
        ctx.strokeRect(x, y, w, h);
      }
    } else if (points.length === 1) {
      const pt = normalizeStrokePoint(points[0]);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.arc(pt.x * width, pt.y * height, strokeWidth * 0.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      points.forEach((raw, idx) => {
        const pt = normalizeStrokePoint(raw);
        if (idx === 0) ctx.moveTo(pt.x * width, pt.y * height);
        else ctx.lineTo(pt.x * width, pt.y * height);
      });
      ctx.stroke();
    }
    ctx.restore();
  }
}

/**
 * 将所有笔画包围盒汇总为归一化坐标提示文本（跨域污点画布无法导出像素时作显式降级）。
 *
 * @param {Array<{ kind?: string, points?: Array<{ x: number, y: number }> }>} strokes
 * @returns {string}
 */
export function describeStrokeBoundsHint(strokes) {
  if (!Array.isArray(strokes) || strokes.length === 0) return '';
  const regions = [];
  for (const [idx, stroke] of strokes.entries()) {
    const points = Array.isArray(stroke?.points) ? stroke.points : [];
    if (points.length === 0) continue;
    let minX = 1;
    let minY = 1;
    let maxX = 0;
    let maxY = 0;
    for (const raw of points) {
      const pt = normalizeStrokePoint(raw);
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    const kindLabel = stroke.kind === 'rect' ? '框选' : '涂鸦';
    regions.push(
      `标注${idx + 1}(${kindLabel}: x ${Math.round(minX * 100)}%-${Math.round(maxX * 100)}%, y ${Math.round(minY * 100)}%-${Math.round(maxY * 100)}%)`,
    );
  }
  if (regions.length === 0) return '';
  return `[画面标注区域 ${regions.join('；')}]`;
}

function estimateDataUrlBytes(dataUrl) {
  if (typeof dataUrl !== 'string') return 0;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return dataUrl.length;
  const base64 = dataUrl.slice(commaIdx + 1);
  return Math.floor((base64.length * 3) / 4);
}

/**
 * 将原图与矢量标注合成输出 Data URL（超体积自动降级 JPEG 0.9）；
 * 遇跨域 SecurityError 污点画布时显式返回 `{ dataUrl: null, fallbackHint, tainted: true }`。
 *
 * @param {HTMLImageElement | null} imgEl
 * @param {Array<object>} strokes
 * @param {{ maxEdge?: number, maxBytes?: number, createCanvas?: () => HTMLCanvasElement }} [options]
 * @returns {{ dataUrl: string | null, mime: string | null, fallbackHint: string, tainted: boolean }}
 */
export function compositeAnnotatedImage(imgEl, strokes, options = {}) {
  const fallbackHint = describeStrokeBoundsHint(strokes);
  if (!imgEl || !Array.isArray(strokes) || strokes.length === 0) {
    return { dataUrl: null, mime: null, fallbackHint: '', tainted: false };
  }

  const naturalWidth = Number(imgEl.naturalWidth) || Number(imgEl.width) || 0;
  const naturalHeight = Number(imgEl.naturalHeight) || Number(imgEl.height) || 0;
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    return { dataUrl: null, mime: null, fallbackHint, tainted: false };
  }

  const maxEdge = Number(options.maxEdge) || DEFAULT_MAX_EDGE;
  const maxBytes = Number(options.maxBytes) || DEFAULT_MAX_BYTES;
  const scale = Math.min(1, maxEdge / Math.max(naturalWidth, naturalHeight));
  const targetWidth = Math.max(1, Math.round(naturalWidth * scale));
  const targetHeight = Math.max(1, Math.round(naturalHeight * scale));

  const createCanvas = typeof options.createCanvas === 'function'
    ? options.createCanvas
    : () => (typeof document !== 'undefined' ? document.createElement('canvas') : null);
  const canvas = createCanvas();
  if (!canvas || typeof canvas.getContext !== 'function') {
    return { dataUrl: null, mime: null, fallbackHint, tainted: false };
  }

  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl: null, mime: null, fallbackHint, tainted: false };
  }

  try {
    ctx.drawImage(imgEl, 0, 0, targetWidth, targetHeight);
    renderStrokesToContext(ctx, targetWidth, targetHeight, strokes);
    let dataUrl = canvas.toDataURL('image/png');
    let mime = 'image/png';
    if (estimateDataUrlBytes(dataUrl) > maxBytes) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.9);
      mime = 'image/jpeg';
    }
    if (estimateDataUrlBytes(dataUrl) > maxBytes) {
      return { dataUrl: null, mime: null, fallbackHint, tainted: false };
    }
    return { dataUrl, mime, fallbackHint: '', tainted: false };
  } catch (err) {
    const isSecurityErr = err?.name === 'SecurityError' || /tainted|cross-origin/i.test(String(err?.message || ''));
    return { dataUrl: null, mime: null, fallbackHint, tainted: isSecurityErr };
  }
}
