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
const VIDEO_FRAME_MAX_EDGE = 1280;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const PIN_BADGE_FILL = '#ef4444'; // exempt-ui03: 合成帧标点序号底色
const PIN_BADGE_TEXT = '#ffffff'; // exempt-ui03: 合成帧标点序号文字色
const TIMECODE_BG = 'rgba(15, 17, 21, 0.72)'; // exempt-ui03: 合成帧时间码底色
const TIMECODE_TEXT = '#f9fafb'; // exempt-ui03: 合成帧时间码文字色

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

/**
 * 格式化视频时间码为 MM:SS.d（非法或负数归零，零中点）。
 * @param {number} seconds
 * @returns {string}
 */
export function formatVideoTimecode(seconds) {
  const safe = Number.isFinite(Number(seconds)) && Number(seconds) > 0 ? Number(seconds) : 0;
  const totalTenths = Math.round(safe * 10);
  const tenths = totalTenths % 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const secs = totalSeconds % 60;
  const mins = Math.floor(totalSeconds / 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

/**
 * 在指定 2D context 上绘制序号标点。
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {number} height
 * @param {Array<{ xPercent?: number, yPercent?: number, x?: number, y?: number, index?: number }>} pins
 */
export function renderPinsToContext(ctx, width, height, pins) {
  if (!ctx || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  if (!Array.isArray(pins) || pins.length === 0) return;
  const radius = Math.max(10, Math.round(Math.min(width, height) * 0.024));
  pins.forEach((pin, idx) => {
    const rawX = Number.isFinite(Number(pin?.x)) ? Number(pin.x) : Number(pin?.xPercent) / 100;
    const rawY = Number.isFinite(Number(pin?.y)) ? Number(pin.y) : Number(pin?.yPercent) / 100;
    const x = clamp01(rawX) * width;
    const y = clamp01(rawY) * height;
    const label = String(Number.isFinite(Number(pin?.index)) ? Number(pin.index) : idx + 1);
    ctx.save();
    ctx.fillStyle = PIN_BADGE_FILL;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = PIN_BADGE_TEXT;
    ctx.lineWidth = Math.max(2, Math.round(radius * 0.16));
    ctx.stroke();
    ctx.fillStyle = PIN_BADGE_TEXT;
    ctx.font = `700 ${Math.max(11, Math.round(radius * 1.15))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y + 1);
    ctx.restore();
  });
}

function describePinsHint(pins) {
  if (!Array.isArray(pins) || pins.length === 0) return '';
  const items = pins.map((pin, idx) => {
    const rawX = Number.isFinite(Number(pin?.x)) ? Number(pin.x) : Number(pin?.xPercent) / 100;
    const rawY = Number.isFinite(Number(pin?.y)) ? Number(pin.y) : Number(pin?.yPercent) / 100;
    const num = Number.isFinite(Number(pin?.index)) ? Number(pin.index) : idx + 1;
    const txt = typeof pin?.text === 'string' && pin.text.trim() ? `「${pin.text.trim()}」` : '';
    return `标点${num}(x ${Math.round(clamp01(rawX) * 100)}%, y ${Math.round(clamp01(rawY) * 100)}%)${txt}`;
  });
  return items.join('；');
}

/**
 * 合成当前视频帧 + 矢量标注 + 标点 + 时间码水印。
 * 遇跨域 SecurityError 时显式返回 `{ dataUrl: null, mime: null, tainted: true, fallbackHint }`。
 */
export function compositeAnnotatedVideoFrame(videoEl, strokes = [], pins = [], options = {}) {
  const timecode = formatVideoTimecode(options.timestampSec ?? videoEl?.currentTime ?? 0);
  const strokeHint = describeStrokeBoundsHint(strokes);
  const pinHint = describePinsHint(pins);
  const fallbackParts = [`时间码 ${timecode}`, strokeHint, pinHint].filter(Boolean);
  const fallbackHint = fallbackParts.join(' ');

  if (!videoEl) {
    return { dataUrl: null, mime: null, tainted: false, fallbackHint };
  }
  const naturalWidth = Number(videoEl.videoWidth) || Number(videoEl.width) || 0;
  const naturalHeight = Number(videoEl.videoHeight) || Number(videoEl.height) || 0;
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    return { dataUrl: null, mime: null, tainted: false, fallbackHint };
  }

  const maxEdge = Number(options.maxEdge) || VIDEO_FRAME_MAX_EDGE;
  const maxBytes = Number(options.maxBytes) || DEFAULT_MAX_BYTES;
  const scale = Math.min(1, maxEdge / Math.max(naturalWidth, naturalHeight));
  const targetWidth = Math.max(1, Math.round(naturalWidth * scale));
  const targetHeight = Math.max(1, Math.round(naturalHeight * scale));

  const createCanvas = typeof options.createCanvas === 'function'
    ? options.createCanvas
    : () => (typeof document !== 'undefined' ? document.createElement('canvas') : null);
  const canvas = createCanvas();
  if (!canvas || typeof canvas.getContext !== 'function') {
    return { dataUrl: null, mime: null, tainted: false, fallbackHint };
  }

  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl: null, mime: null, tainted: false, fallbackHint };
  }

  try {
    ctx.drawImage(videoEl, 0, 0, targetWidth, targetHeight);
    renderStrokesToContext(ctx, targetWidth, targetHeight, strokes);
    renderPinsToContext(ctx, targetWidth, targetHeight, pins);

    const fontSize = Math.max(12, Math.round(Math.min(targetWidth, targetHeight) * 0.032));
    const padX = Math.round(fontSize * 0.65);
    const boxW = Math.round(fontSize * 4.8);
    const boxH = Math.round(fontSize * 1.8);
    const boxX = targetWidth - boxW - padX;
    const boxY = padX;
    ctx.save();
    ctx.fillStyle = TIMECODE_BG;
    ctx.fillRect(Math.max(0, boxX), boxY, Math.min(boxW, targetWidth), boxH);
    ctx.fillStyle = TIMECODE_TEXT;
    ctx.font = `600 ${fontSize}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(timecode, Math.max(0, boxX) + Math.min(boxW, targetWidth) / 2, boxY + boxH / 2 + 1);
    ctx.restore();

    let dataUrl = canvas.toDataURL('image/png');
    let mime = 'image/png';
    if (estimateDataUrlBytes(dataUrl) > maxBytes) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.9);
      mime = 'image/jpeg';
    }
    if (estimateDataUrlBytes(dataUrl) > maxBytes) {
      return { dataUrl: null, mime: null, tainted: false, fallbackHint };
    }
    return { dataUrl, mime, tainted: false, fallbackHint: '' };
  } catch (err) {
    const isSecurityErr = err?.name === 'SecurityError' || /tainted|cross-origin/i.test(String(err?.message || ''));
    if (isSecurityErr) {
      console.warn('[annotation-canvas] cross-origin video frame export blocked; falling back to text coordinates');
    } else {
      console.warn('[annotation-canvas] video frame composite failed:', err);
    }
    return { dataUrl: null, mime: null, tainted: isSecurityErr, fallbackHint };
  }
}

/**
 * 将 data URL 转换为浏览器 File 实例（供原生附件口注入）。
 * @param {string} dataUrl
 * @param {string} fileName
 * @returns {File | null}
 */
export function dataUrlToPngFile(dataUrl, fileName = 'annotated-frame.png') {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return null;
  const header = dataUrl.slice(5, commaIdx);
  const mimeMatch = /^([^;]+)/.exec(header);
  const mime = mimeMatch ? mimeMatch[1] : 'image/png';
  const base64 = dataUrl.slice(commaIdx + 1);
  if (typeof atob !== 'function' || typeof File !== 'function') return null;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], fileName, { type: mime });
}

/**
 * 将视频多帧批注或静态图标注格式化为面向大模型的中文修改指令（零中点）。
 */
export function formatMultiframeChatPrompt({
  title = '',
  mediaType = 'image',
  frameNotes = [],
  imageStrokes = [],
  imagePins = [],
  tainted = false,
  noteText = '',
} = {}) {
  const cleanTitle = String(title || (mediaType === 'video' ? '视频' : '图片')).trim();
  const lines = [];

  if (mediaType === 'video') {
    const list = Array.isArray(frameNotes) ? frameNotes : [];
    if (list.length === 0) return '';
    lines.push(`视频多帧批注（${cleanTitle}，共 ${list.length} 帧）：`);
    list.forEach((note, idx) => {
      const tc = note.timecode || formatVideoTimecode(note.timestampSec || 0);
      const comment = typeof note.comment === 'string' && note.comment.trim()
        ? note.comment.trim()
        : '按标注区域调整画面';
      const detailParts = [comment];
      if (note.tainted || !note.snapshotDataUrl) {
        const hint = note.fallbackHint || describeStrokeBoundsHint(note.strokes);
        detailParts.push(hint ? `外链无法截帧，定位信息：${hint}` : '外链无法截帧，按时间码定位');
      } else {
        const pinSummary = describePinsHint(note.pins);
        if (pinSummary) detailParts.push(pinSummary);
      }
      lines.push(`${idx + 1}. [${tc}] ${detailParts.join(' ')}`);
    });
    return lines.join('\n').replace(/\u00b7/g, ' ');
  }

  const hasStrokes = Array.isArray(imageStrokes) && imageStrokes.length > 0;
  const hasPins = Array.isArray(imagePins) && imagePins.length > 0;
  const cleanNote = String(noteText || '').trim();
  if (!hasStrokes && !hasPins && !cleanNote) return '';

  lines.push(`图片批注（${cleanTitle}）：`);
  if (cleanNote) lines.push(cleanNote);
  if (hasPins) lines.push(describePinsHint(imagePins));
  if (hasStrokes && (tainted || !lines.some((line) => line.includes('框选') || line.includes('涂鸦')))) {
    const hint = describeStrokeBoundsHint(imageStrokes);
    if (hint) lines.push(tainted ? `外链无法合图，定位信息：${hint}` : hint);
  }
  return lines.join('\n').replace(/\u00b7/g, ' ');
}
