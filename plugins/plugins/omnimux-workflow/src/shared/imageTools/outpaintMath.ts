/**
 * Pure outpaint margin math, 7 aspect-ratio presets, 2048px safe-cap canvas
 * sizing, and directional prompt compiler. Zero React dependencies.
 */

export interface OutpaintMargins {
  top: number;    // fraction of original height added above [0..1]
  right: number;  // fraction of original width added right [0..1]
  bottom: number; // fraction of original height added below [0..1]
  left: number;   // fraction of original width added left [0..1]
}

export type OutpaintRatioId =
  | 'original'
  | '1:1'
  | '4:3'
  | '3:4'
  | '16:9'
  | '9:16'
  | '21:9';

export interface OutpaintRatioPreset {
  id: OutpaintRatioId;
  ratio: number | null; // null = original aspect ratio
}

export const OUTPAINT_MAX_MARGIN = 1;
export const DEFAULT_MAX_LONG_EDGE = 2048;

export const OUTPAINT_RATIO_PRESETS: readonly OutpaintRatioPreset[] = Object.freeze([
  { id: 'original', ratio: null },
  { id: '1:1', ratio: 1 },
  { id: '4:3', ratio: 4 / 3 },
  { id: '3:4', ratio: 3 / 4 },
  { id: '16:9', ratio: 16 / 9 },
  { id: '9:16', ratio: 9 / 16 },
  { id: '21:9', ratio: 21 / 9 },
]);

export function createZeroOutpaintMargins(): OutpaintMargins {
  return { top: 0, right: 0, bottom: 0, left: 0 };
}

export function clampOutpaintMargin(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(Math.min(OUTPAINT_MAX_MARGIN, Math.max(0, value)).toFixed(4));
}

export function clampOutpaintMargins(margins: OutpaintMargins): OutpaintMargins {
  return {
    top: clampOutpaintMargin(margins.top),
    right: clampOutpaintMargin(margins.right),
    bottom: clampOutpaintMargin(margins.bottom),
    left: clampOutpaintMargin(margins.left),
  };
}

export function hasOutpaintExpansion(margins: OutpaintMargins): boolean {
  const m = clampOutpaintMargins(margins);
  return m.top > 0 || m.right > 0 || m.bottom > 0 || m.left > 0;
}

/**
 * Compute minimal symmetric margins needed to expand (naturalW x naturalH)
 * to the target aspect ratio without cropping the original image.
 */
export function computeMarginsForRatio(
  naturalW: number,
  naturalH: number,
  presetId: OutpaintRatioId,
): OutpaintMargins {
  if (presetId === 'original' || !Number.isFinite(naturalW) || !Number.isFinite(naturalH) || naturalW <= 0 || naturalH <= 0) {
    return createZeroOutpaintMargins();
  }
  const preset = OUTPAINT_RATIO_PRESETS.find((p) => p.id === presetId);
  if (!preset || preset.ratio === null) return createZeroOutpaintMargins();

  const currentRatio = naturalW / naturalH;
  if (Math.abs(currentRatio - preset.ratio) < 0.005) {
    return createZeroOutpaintMargins();
  }

  if (preset.ratio > currentRatio) {
    // Expand horizontally
    const targetW = naturalH * preset.ratio;
    const extraFraction = (targetW - naturalW) / naturalW;
    const side = clampOutpaintMargin(extraFraction / 2);
    return { top: 0, right: side, bottom: 0, left: side };
  }
  // Expand vertically
  const targetH = naturalW / preset.ratio;
  const extraFraction = (targetH - naturalH) / naturalH;
  const edge = clampOutpaintMargin(extraFraction / 2);
  return { top: edge, right: 0, bottom: edge, left: 0 };
}

export interface OutpaintCanvasLayout {
  canvasWidth: number;
  canvasHeight: number;
  drawX: number;
  drawY: number;
  drawWidth: number;
  drawHeight: number;
  scale: number;
}

/**
 * Compute the final PNG output canvas dimensions and original image paste rect,
 * scaling proportionally when either edge exceeds `maxLongEdge` (default 2048px).
 */
export function computeOutpaintCanvasSize(
  naturalW: number,
  naturalH: number,
  margins: OutpaintMargins,
  maxLongEdge = DEFAULT_MAX_LONG_EDGE,
): OutpaintCanvasLayout {
  const safeW = Math.max(1, Math.round(Number.isFinite(naturalW) ? naturalW : 1));
  const safeH = Math.max(1, Math.round(Number.isFinite(naturalH) ? naturalH : 1));
  const m = clampOutpaintMargins(margins);

  const rawLeft = safeW * m.left;
  const rawTop = safeH * m.top;
  const rawW = safeW * (1 + m.left + m.right);
  const rawH = safeH * (1 + m.top + m.bottom);

  const safeMax = Number.isFinite(maxLongEdge) ? maxLongEdge : DEFAULT_MAX_LONG_EDGE;
  const cap = Math.max(64, Math.round(safeMax));
  const scale = Math.min(1, cap / Math.max(rawW, rawH));

  const canvasWidth = Math.max(1, Math.round(rawW * scale));
  const canvasHeight = Math.max(1, Math.round(rawH * scale));
  const drawWidth = Math.max(1, Math.round(safeW * scale));
  const drawHeight = Math.max(1, Math.round(safeH * scale));
  const drawX = Math.max(0, Math.min(canvasWidth - drawWidth, Math.round(rawLeft * scale)));
  const drawY = Math.max(0, Math.min(canvasHeight - drawHeight, Math.round(rawTop * scale)));

  return {
    canvasWidth,
    canvasHeight,
    drawX,
    drawY,
    drawWidth,
    drawHeight,
    scale,
  };
}

export function formatAspectRatioString(width: number, height: number): string {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return '1:1';
  }
  const ratio = width / height;
  let best = '1:1';
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const preset of OUTPAINT_RATIO_PRESETS) {
    if (preset.ratio === null) continue;
    const diff = Math.abs(preset.ratio - ratio);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = preset.id;
    }
  }
  return best;
}

export function compileOutpaintPrompt(
  margins: OutpaintMargins,
  userPrompt?: string,
): string {
  const m = clampOutpaintMargins(margins);
  const dirs: string[] = [];
  if (m.top > 0) dirs.push(`top (+${Math.round(m.top * 100)}%)`);
  if (m.right > 0) dirs.push(`right (+${Math.round(m.right * 100)}%)`);
  if (m.bottom > 0) dirs.push(`bottom (+${Math.round(m.bottom * 100)}%)`);
  if (m.left > 0) dirs.push(`left (+${Math.round(m.left * 100)}%)`);

  const directionDesc = dirs.length > 0
    ? `expanded empty border regions on the ${dirs.join(', ')}`
    : 'expanded outer border regions';
  const cleanExtra = (userPrompt ?? '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  const extra = cleanExtra ? ` Scene continuation guidance: ${cleanExtra}.` : '';
  return [
    `Outpaint and seamlessly fill the ${directionDesc} surrounding the original image placed inside the frame.`,
    'Extend background scenery, perspective, lighting, shadows, and textures naturally across all boundaries with zero visible seams, checkerboard marks, or abrupt color shifts.',
    'Keep the central original image region faithful in subject identity, composition, sharpness, and color.',
  ].join(' ') + extra;
}
