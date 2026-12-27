/**
 * Pure normalized mask stroke reducer, bounds summarizer, and prompt compiler
 * shared by both erase and inpaint image tools.
 * Zero React dependencies so unit tests run directly under node --test.
 */

import type { ResolvedImageEditModel } from './types.ts';

export type MaskToolKind = 'brush' | 'box' | 'eraser';
export type MaskEditVariant = 'erase' | 'inpaint';

export interface MaskPoint {
  x: number;
  y: number;
}

export type MaskStroke =
  | {
      id: string;
      kind: 'brush' | 'eraser';
      radius: number; // normalized fraction of min(width, height), e.g. 0.01..0.12
      points: MaskPoint[];
    }
  | {
      id: string;
      kind: 'box';
      x: number;
      y: number;
      w: number;
      h: number;
    };

export interface MaskHistoryState {
  strokes: MaskStroke[];
  redoStack: MaskStroke[];
}

export interface MaskBoundsSummary {
  hasMask: boolean;
  areaFraction: number;
  bounds: { x: number; y: number; w: number; h: number } | null;
  regionLabel: string;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function createEmptyMaskHistory(): MaskHistoryState {
  return { strokes: [], redoStack: [] };
}

export function pushMaskStroke(state: MaskHistoryState, stroke: MaskStroke): MaskHistoryState {
  if (stroke.kind === 'box') {
    if (!(stroke.w >= 0.01) || !(stroke.h >= 0.01)) return state;
  } else if (stroke.points.length === 0) {
    return state;
  }
  return {
    strokes: [...state.strokes, stroke],
    redoStack: [],
  };
}

export function undoMaskStroke(state: MaskHistoryState): MaskHistoryState {
  if (state.strokes.length === 0) return state;
  const last = state.strokes[state.strokes.length - 1]!;
  return {
    strokes: state.strokes.slice(0, -1),
    redoStack: [...state.redoStack, last],
  };
}

export function redoMaskStroke(state: MaskHistoryState): MaskHistoryState {
  if (state.redoStack.length === 0) return state;
  const last = state.redoStack[state.redoStack.length - 1]!;
  return {
    strokes: [...state.strokes, last],
    redoStack: state.redoStack.slice(0, -1),
  };
}

/**
 * Sample a coarse grid to accurately reflect brush, box, AND eraser strokes
 * so erasing a previous stroke drops hasMask back to false when fully cleared.
 */
export function summarizeMaskBounds(
  strokes: readonly MaskStroke[],
  gridSize = 24,
): MaskBoundsSummary {
  const rawGrid = Number.isFinite(gridSize) ? Math.round(gridSize) : 24;
  const n = Math.max(8, Math.min(64, rawGrid));
  const grid = new Uint8Array(n * n);

  for (const stroke of strokes) {
    if (stroke.kind === 'box') {
      const x0 = Math.max(0, Math.floor(clamp01(stroke.x) * n));
      const y0 = Math.max(0, Math.floor(clamp01(stroke.y) * n));
      const x1 = Math.min(n - 1, Math.ceil(clamp01(stroke.x + stroke.w) * n) - 1);
      const y1 = Math.min(n - 1, Math.ceil(clamp01(stroke.y + stroke.h) * n) - 1);
      for (let gy = y0; gy <= y1; gy += 1) {
        for (let gx = x0; gx <= x1; gx += 1) {
          grid[gy * n + gx] = 1;
        }
      }
      continue;
    }

    const r = Math.max(0.01, Math.min(0.25, Number.isFinite(stroke.radius) ? stroke.radius : 0.04));
    const fillValue = stroke.kind === 'eraser' ? 0 : 1;
    const pts = stroke.points;
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[i]!;
      const b = i + 1 < pts.length ? pts[i + 1]! : a;
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.max(1, Math.ceil(dist / (r * 0.45)));
      for (let s = 0; s <= steps; s += 1) {
        const t = steps === 0 ? 0 : s / steps;
        const px = clamp01(a.x + (b.x - a.x) * t);
        const py = clamp01(a.y + (b.y - a.y) * t);
        const minX = Math.max(0, Math.floor((px - r) * n));
        const maxX = Math.min(n - 1, Math.floor((px + r) * n));
        const minY = Math.max(0, Math.floor((py - r) * n));
        const maxY = Math.min(n - 1, Math.floor((py + r) * n));
        for (let gy = minY; gy <= maxY; gy += 1) {
          for (let gx = minX; gx <= maxX; gx += 1) {
            const cx = (gx + 0.5) / n;
            const cy = (gy + 0.5) / n;
            if (Math.hypot(cx - px, cy - py) <= r + 0.35 / n) {
              grid[gy * n + gx] = fillValue;
            }
          }
        }
      }
    }
  }

  let count = 0;
  let minGx = n;
  let minGy = n;
  let maxGx = -1;
  let maxGy = -1;
  for (let gy = 0; gy < n; gy += 1) {
    for (let gx = 0; gx < n; gx += 1) {
      if (grid[gy * n + gx] === 1) {
        count += 1;
        if (gx < minGx) minGx = gx;
        if (gy < minGy) minGy = gy;
        if (gx > maxGx) maxGx = gx;
        if (gy > maxGy) maxGy = gy;
      }
    }
  }

  if (count === 0) {
    return { hasMask: false, areaFraction: 0, bounds: null, regionLabel: 'none' };
  }

  const x = minGx / n;
  const y = minGy / n;
  const w = (maxGx - minGx + 1) / n;
  const h = (maxGy - minGy + 1) / n;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const hPos = cx < 0.36 ? 'left' : cx > 0.64 ? 'right' : 'center';
  const vPos = cy < 0.36 ? 'upper' : cy > 0.64 ? 'lower' : 'middle';
  return {
    hasMask: true,
    areaFraction: Number((count / (n * n)).toFixed(4)),
    bounds: {
      x: Number(x.toFixed(4)),
      y: Number(y.toFixed(4)),
      w: Number(w.toFixed(4)),
      h: Number(h.toFixed(4)),
    },
    regionLabel: `${vPos}-${hPos}`,
  };
}

export type MaskReferenceMode = 'dual' | 'guide_only';

/**
 * Use [source, guide] when the live model supports at least 2 image references
 * (or unbounded null), otherwise send only the high-contrast guide image.
 */
export function selectMaskReferenceMode(model: Pick<ResolvedImageEditModel, 'maxReferences'> | null | undefined): MaskReferenceMode {
  if (!model) return 'guide_only';
  if (model.maxReferences === null || model.maxReferences >= 2) return 'dual';
  return 'guide_only';
}

function formatBoundsDetail(summary: MaskBoundsSummary): string {
  if (!summary.bounds) return '';
  const { x, y, w, h } = summary.bounds;
  const pct = Math.max(1, Math.round(summary.areaFraction * 100));
  return `${summary.regionLabel} area (approx. x=${Math.round(x * 100)}%, y=${Math.round(y * 100)}%, width=${Math.round(w * 100)}%, height=${Math.round(h * 100)}%, ~${pct}% of image)`;
}

export function compileErasePrompt(
  summary: MaskBoundsSummary,
  refMode: MaskReferenceMode,
): string {
  const detail = formatBoundsDetail(summary);
  const refLead = refMode === 'dual'
    ? 'Reference image 1 is the clean original photo. Reference image 2 marks the exact region to remove in bright magenta.'
    : 'The reference image marks the exact region to remove in bright magenta overlay.';
  return [
    refLead,
    detail ? `Completely erase and remove the highlighted object/content inside the ${detail}.` : 'Completely erase and remove the highlighted object/content.',
    'Remove all magenta mask overlay marks in the final output and seamlessly reconstruct the underlying background texture, geometry, shadows, and lighting.',
    'Keep every unmasked region pixel-consistent with the original image without altering subjects, colors, framing, or sharpness outside the mask.',
  ].join(' ');
}

export function compileInpaintPrompt(
  userPrompt: string,
  summary: MaskBoundsSummary,
  refMode: MaskReferenceMode,
): string {
  const cleanUser = userPrompt.trim();
  const detail = formatBoundsDetail(summary);
  const refLead = refMode === 'dual'
    ? 'Reference image 1 is the clean original photo. Reference image 2 marks the exact region to repaint in bright magenta.'
    : 'The reference image marks the exact region to repaint in bright magenta overlay.';
  return [
    refLead,
    detail ? `Only repaint the highlighted ${detail} to become: ${cleanUser}.` : `Only repaint the highlighted region to become: ${cleanUser}.`,
    'Remove all magenta mask overlay marks in the final output and blend lighting, perspective, shadows, and edges naturally with the surrounding scene.',
    'Keep every unmasked region completely unchanged from the original image.',
  ].join(' ');
}
