/**
 * Pure multi-element marker model, 1..N renumbering, validation, and prompt
 * compiler for the canvas Element Edit tool. Zero React dependencies.
 */

export type ElementMarkShape = 'point' | 'box' | 'brush';
export type ElementMarkAction = 'modify' | 'move';

export interface ElementPoint {
  x: number;
  y: number;
}

export interface ElementEditMark {
  id: string;
  index: number; // 1-based display number synchronized with guide canvas badge
  shape: ElementMarkShape;
  /** Anchor center in normalized [0..1] image space where badge sits. */
  anchor: ElementPoint;
  box?: { x: number; y: number; w: number; h: number };
  points?: ElementPoint[];
  action: ElementMarkAction;
  instruction?: string;
  targetPos?: ElementPoint;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function round4(value: number): number {
  return Number(clamp01(value).toFixed(4));
}

export function renumberElementMarks(marks: readonly ElementEditMark[]): ElementEditMark[] {
  return marks.map((mark, idx) => ({
    ...mark,
    index: idx + 1,
  }));
}

export function createPointElementMark(id: string, pt: ElementPoint, currentCount: number): ElementEditMark {
  return {
    id,
    index: currentCount + 1,
    shape: 'point',
    anchor: { x: round4(pt.x), y: round4(pt.y) },
    action: 'modify',
    instruction: '',
  };
}

export function createBoxElementMark(
  id: string,
  start: ElementPoint,
  end: ElementPoint,
  currentCount: number,
): ElementEditMark | null {
  const x1 = clamp01(Math.min(start.x, end.x));
  const y1 = clamp01(Math.min(start.y, end.y));
  const x2 = clamp01(Math.max(start.x, end.x));
  const y2 = clamp01(Math.max(start.y, end.y));
  const w = x2 - x1;
  const h = y2 - y1;
  if (w < 0.02 || h < 0.02) return null;
  return {
    id,
    index: currentCount + 1,
    shape: 'box',
    anchor: { x: round4(x1 + w / 2), y: round4(y1 + h / 2) },
    box: { x: round4(x1), y: round4(y1), w: round4(w), h: round4(h) },
    action: 'modify',
    instruction: '',
  };
}

export function createBrushElementMark(
  id: string,
  points: readonly ElementPoint[],
  currentCount: number,
): ElementEditMark | null {
  if (points.length === 0) return null;
  const normalized = points.map((p) => ({ x: round4(p.x), y: round4(p.y) }));
  let sx = 0;
  let sy = 0;
  for (const p of normalized) {
    sx += p.x;
    sy += p.y;
  }
  return {
    id,
    index: currentCount + 1,
    shape: 'brush',
    anchor: { x: round4(sx / normalized.length), y: round4(sy / normalized.length) },
    points: normalized,
    action: 'modify',
    instruction: '',
  };
}

export function removeElementMark(
  marks: readonly ElementEditMark[],
  id: string,
): ElementEditMark[] {
  return renumberElementMarks(marks.filter((m) => m.id !== id));
}

export function updateElementMark(
  marks: readonly ElementEditMark[],
  id: string,
  patch: Partial<Pick<ElementEditMark, 'action' | 'instruction' | 'targetPos'>>,
): ElementEditMark[] {
  return marks.map((mark) => {
    if (mark.id !== id) return mark;
    const nextAction = patch.action ?? mark.action;
    const nextInstruction = patch.instruction !== undefined
      ? patch.instruction
      : (nextAction === 'move' && mark.action !== 'move' ? '' : mark.instruction);
    const nextTarget = patch.targetPos !== undefined
      ? { x: round4(patch.targetPos.x), y: round4(patch.targetPos.y) }
      : mark.targetPos;
    return {
      ...mark,
      action: nextAction,
      instruction: nextInstruction,
      targetPos: nextAction === 'move' ? nextTarget : undefined,
    };
  });
}

export function isElementMarkComplete(mark: ElementEditMark): boolean {
  if (mark.action === 'move') {
    return Boolean(
      mark.targetPos
      && Number.isFinite(mark.targetPos.x)
      && Number.isFinite(mark.targetPos.y)
      && Math.hypot(mark.targetPos.x - mark.anchor.x, mark.targetPos.y - mark.anchor.y) >= 0.025,
    );
  }
  return Boolean(mark.instruction && mark.instruction.trim().length > 0);
}

export function listIncompleteMarkIds(marks: readonly ElementEditMark[]): string[] {
  return marks.filter((m) => !isElementMarkComplete(m)).map((m) => m.id);
}

function describePosition(pt: ElementPoint): string {
  const h = pt.x < 0.36 ? 'left' : pt.x > 0.64 ? 'right' : 'center';
  const v = pt.y < 0.36 ? 'upper' : pt.y > 0.64 ? 'lower' : 'middle';
  return `${v}-${h} (${Math.round(pt.x * 100)}%, ${Math.round(pt.y * 100)}%)`;
}

export function compileElementEditPrompt(
  marks: readonly ElementEditMark[],
  useDualRef: boolean,
): string {
  const numbered = renumberElementMarks(marks);
  const lead = useDualRef
    ? 'Reference image 1 is the clean original photo. Reference image 2 marks each target element with numbered circles (1..N), outlines, and directional move arrows.'
    : 'The reference image marks each target element with numbered circles (1..N), outlines, and directional move arrows.';
  const lines = numbered.map((mark) => {
    const loc = describePosition(mark.anchor);
    const cleanNote = (mark.instruction ?? '').replace(/\s+/g, ' ').trim();
    if (mark.action === 'move') {
      if (mark.targetPos) {
        const dest = describePosition(mark.targetPos);
        const extra = cleanNote ? ` Additional note: ${cleanNote}.` : '';
        return `[${mark.index}] Move the marked element at ${loc} along the arrow to ${dest}, reconstructing the vacated background cleanly.${extra}`;
      }
      return `[${mark.index}] Move the marked element at ${loc} along the arrow, reconstructing the vacated background cleanly.`;
    }
    return `[${mark.index}] Modify the marked element at ${loc}: ${cleanNote}.`;
  });
  return [
    lead,
    'Apply ONLY the following numbered edits:',
    ...lines,
    'Remove all numbered badges, dashed outlines, brush strokes, and arrows in the final output. Keep every unmarked element, lighting, identity, camera framing, and style consistent with the original image.',
  ].join(' ');
}
