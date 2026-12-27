/**
 * Pure immutable vector annotation model & undo/redo history reducer.
 * Zero React/DOM/canvas dependencies so unit tests run directly under node --test.
 */

export type AnnotateTool = 'brush' | 'rect' | 'text';

export interface NormalizedPoint {
  x: number;
  y: number;
}

export interface BrushAnnotation {
  id: string;
  type: 'brush';
  color: string;
  strokeWidth: number;
  points: NormalizedPoint[];
}

export interface RectAnnotation {
  id: string;
  type: 'rect';
  color: string;
  strokeWidth: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextAnnotation {
  id: string;
  type: 'text';
  color: string;
  strokeWidth: number;
  x: number;
  y: number;
  text: string;
}

export type AnnotationItem = BrushAnnotation | RectAnnotation | TextAnnotation;

export interface AnnotationHistoryState {
  items: AnnotationItem[];
  redoStack: AnnotationItem[];
}

export const ANNOTATE_FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';

export const ANNOTATE_COLORS: readonly { id: string; hex: string; inputBg: string; labelKey: string }[] = Object.freeze([
  { id: 'red', hex: '#ef4444', inputBg: '#18181b', labelKey: 'imgTool.annotate.colorRed' },
  { id: 'amber', hex: '#f59e0b', inputBg: '#18181b', labelKey: 'imgTool.annotate.colorAmber' },
  { id: 'green', hex: '#22c55e', inputBg: '#18181b', labelKey: 'imgTool.annotate.colorGreen' },
  { id: 'blue', hex: '#3b82f6', inputBg: '#18181b', labelKey: 'imgTool.annotate.colorBlue' },
  { id: 'white', hex: '#ffffff', inputBg: '#18181b', labelKey: 'imgTool.annotate.colorWhite' },
  { id: 'ink', hex: '#18181b', inputBg: '#ffffff', labelKey: 'imgTool.annotate.colorInk' },
]);

export const MAX_ANNOTATE_TEXT_LEN = 120;
export const MIN_ANNOTATE_STROKE_WIDTH = 2;
export const MAX_ANNOTATE_STROKE_WIDTH = 18;
export const DEFAULT_ANNOTATE_STROKE_WIDTH = 5;

export function createInitialAnnotationState(): AnnotationHistoryState {
  return { items: [], redoStack: [] };
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function clampStrokeWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ANNOTATE_STROKE_WIDTH;
  return Math.min(MAX_ANNOTATE_STROKE_WIDTH, Math.max(MIN_ANNOTATE_STROKE_WIDTH, Math.round(value)));
}

export function sanitizeAnnotationItem(item: AnnotationItem): AnnotationItem | null {
  const strokeWidth = clampStrokeWidth(item.strokeWidth);
  const color = typeof item.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.color)
    ? item.color
    : ANNOTATE_COLORS[0]!.hex;

  if (item.type === 'brush') {
    const pts = item.points
      .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
      .map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) }));
    if (pts.length < 2) return null;
    let moved = false;
    for (let i = 1; i < pts.length; i += 1) {
      if (Math.hypot(pts[i]!.x - pts[0]!.x, pts[i]!.y - pts[0]!.y) > 0.002) {
        moved = true;
        break;
      }
    }
    if (!moved) return null;
    return { ...item, color, strokeWidth, points: pts };
  }

  if (item.type === 'rect') {
    const x = clamp01(item.x);
    const y = clamp01(item.y);
    const width = Math.min(1 - x, Math.max(0, Number.isFinite(item.width) ? item.width : 0));
    const height = Math.min(1 - y, Math.max(0, Number.isFinite(item.height) ? item.height : 0));
    if (width < 0.01 || height < 0.01) return null;
    return { ...item, color, strokeWidth, x, y, width, height };
  }

  const trimmed = item.text.trim().slice(0, MAX_ANNOTATE_TEXT_LEN);
  if (!trimmed) return null;
  return {
    ...item,
    color,
    strokeWidth,
    x: clamp01(item.x),
    y: clamp01(item.y),
    text: trimmed,
  };
}

export function pushAnnotation(
  state: AnnotationHistoryState,
  candidate: AnnotationItem,
): AnnotationHistoryState {
  const clean = sanitizeAnnotationItem(candidate);
  if (!clean) return state;
  return {
    items: [...state.items, clean],
    redoStack: [],
  };
}

export function undoAnnotation(state: AnnotationHistoryState): AnnotationHistoryState {
  if (state.items.length === 0) return state;
  const nextItems = state.items.slice(0, -1);
  const removed = state.items[state.items.length - 1]!;
  return {
    items: nextItems,
    redoStack: [...state.redoStack, removed],
  };
}

export function redoAnnotation(state: AnnotationHistoryState): AnnotationHistoryState {
  if (state.redoStack.length === 0) return state;
  const restored = state.redoStack[state.redoStack.length - 1]!;
  return {
    items: [...state.items, restored],
    redoStack: state.redoStack.slice(0, -1),
  };
}

export function clearAnnotations(): AnnotationHistoryState {
  return createInitialAnnotationState();
}
