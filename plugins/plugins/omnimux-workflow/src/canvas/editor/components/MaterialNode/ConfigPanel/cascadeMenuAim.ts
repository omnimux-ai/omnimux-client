/**
 * Pure safe-triangle aiming controller for multi-column cascading menus.
 *
 * When a pointer moves diagonally rightward from a parent row toward the child
 * column, transient `mouseenter` events on intermediate sibling rows are
 * deferred while the pointer remains inside the triangle spanned by the motion
 * anchor and the child column's left edge (with vertical buffer). Vertical
 * browsing and leftward movement commit immediately with zero delay.
 */

export const AIM_BUFFER_Y = 12;
export const AIM_APEX_OFFSET_X = 2;
export const AIM_DWELL_MS = 220;
export const AIM_HISTORY_SIZE = 6;
export const AIM_MAX_SAMPLE_AGE_MS = 350;
export const AIM_VERTICAL_BREAK_PX = 6;

export type CascadeAimColumn = 'brand' | 'model';

export interface Point {
  x: number;
  y: number;
  t?: number;
}

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CascadeAimControllerOptions {
  dwellMs?: number;
  bufferY?: number;
  maxSampleAgeMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  now?: () => number;
}

interface PendingHover {
  id: string;
  anchor: Point;
  targetRect: RectLike;
  commit: () => void;
  timer: unknown;
}

function cross(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/**
 * Inclusive same-side half-plane test. Handles both clockwise and
 * counter-clockwise winding as well as collinear boundary points safely.
 */
export function isPointInTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const area = Math.abs(cross(a, b, c));
  if (area === 0) {
    const minX = Math.min(a.x, b.x, c.x);
    const maxX = Math.max(a.x, b.x, c.x);
    const minY = Math.min(a.y, b.y, c.y);
    const maxY = Math.max(a.y, b.y, c.y);
    const refEnd = (a.x !== b.x || a.y !== b.y) ? b : c;
    return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY
      && Math.abs(cross(a, refEnd, p)) === 0;
  }
  const d1 = cross(p, a, b);
  const d2 = cross(p, b, c);
  const d3 = cross(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/**
 * Returns true only when the pointer is actively moving rightward from `anchor`
 * into the buffered aiming triangle aimed at `targetRect`'s left edge.
 */
export function isMovingTowardSubmenu(
  anchor: Point,
  current: Point,
  targetRect: RectLike,
  bufferY: number = AIM_BUFFER_Y,
): boolean {
  if (targetRect.right <= targetRect.left || targetRect.bottom <= targetRect.top) {
    return false;
  }
  if (current.x >= targetRect.left || anchor.x >= targetRect.left) {
    return false;
  }
  if (current.x <= anchor.x) {
    return false;
  }
  const apex: Point = { x: anchor.x - AIM_APEX_OFFSET_X, y: anchor.y };
  const topCorner: Point = { x: targetRect.left, y: targetRect.top - bufferY };
  const bottomCorner: Point = { x: targetRect.left, y: targetRect.bottom + bufferY };
  return isPointInTriangle(current, apex, topCorner, bottomCorner);
}

export interface CascadeAimController {
  recordPointer: (x: number, y: number) => void;
  requestHover: (
    column: CascadeAimColumn,
    id: string,
    targetRect: RectLike | null,
    commit: () => void,
  ) => 'committed' | 'deferred';
  cancel: (column?: CascadeAimColumn) => void;
  reset: () => void;
  hasPending: (column?: CascadeAimColumn) => boolean;
}

export function createCascadeAimController(
  options: CascadeAimControllerOptions = {},
): CascadeAimController {
  const dwellMs = options.dwellMs ?? AIM_DWELL_MS;
  const bufferY = options.bufferY ?? AIM_BUFFER_Y;
  const maxSampleAgeMs = options.maxSampleAgeMs ?? AIM_MAX_SAMPLE_AGE_MS;
  const scheduleFn = options.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancelFn = options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const nowFn = options.now ?? (() => Date.now());

  const history: Point[] = [];
  const pending: Partial<Record<CascadeAimColumn, PendingHover>> = {};
  let verticalOnlyDy = 0;

  const clearTimer = (column: CascadeAimColumn): void => {
    const entry = pending[column];
    if (!entry) return;
    if (entry.timer !== undefined && entry.timer !== null) {
      cancelFn(entry.timer);
    }
    delete pending[column];
  };

  const cancel = (column?: CascadeAimColumn): void => {
    if (column) {
      clearTimer(column);
      return;
    }
    clearTimer('brand');
    clearTimer('model');
  };

  const commitPending = (column: CascadeAimColumn): void => {
    const entry = pending[column];
    if (!entry) return;
    clearTimer(column);
    entry.commit();
  };

  const armPending = (column: CascadeAimColumn, entry: Omit<PendingHover, 'timer'>): void => {
    clearTimer(column);
    const timer = scheduleFn(() => {
      if (pending[column]?.id !== entry.id) return;
      commitPending(column);
    }, dwellMs);
    pending[column] = { ...entry, timer };
  };

  const findAnchor = (current: Point, ts: number): Point | null => {
    for (const sample of history) {
      if (sample.t !== undefined && ts - sample.t > maxSampleAgeMs) continue;
      if (sample.x !== current.x || sample.y !== current.y) {
        return sample;
      }
    }
    return null;
  };

  const recordPointer = (x: number, y: number): void => {
    const ts = nowFn();
    const prev = history.at(-1);
    const current: Point = { x, y, t: ts };
    if (prev && current.x > prev.x) {
      verticalOnlyDy = 0;
    } else if (prev) {
      verticalOnlyDy += Math.abs(current.y - prev.y);
    }
    if (verticalOnlyDy >= AIM_VERTICAL_BREAK_PX) {
      // Sustained non-rightward vertical travel means sibling browsing, not diagonal aiming.
      history.length = 0;
      history.push(current);
      commitPending('brand');
      commitPending('model');
      return;
    }
    history.push(current);
    while (history.length > AIM_HISTORY_SIZE) {
      history.shift();
    }

    for (const column of ['brand', 'model'] as const) {
      const entry = pending[column];
      if (!entry) continue;
      if (isMovingTowardSubmenu(entry.anchor, current, entry.targetRect, bufferY)) {
        armPending(column, {
          id: entry.id,
          anchor: entry.anchor,
          targetRect: entry.targetRect,
          commit: entry.commit,
        });
      } else {
        commitPending(column);
      }
    }
  };

  const requestHover = (
    column: CascadeAimColumn,
    id: string,
    targetRect: RectLike | null,
    commit: () => void,
  ): 'committed' | 'deferred' => {
    const ts = nowFn();
    const current = history.at(-1);
    const existing = pending[column];
    const preservedAnchor = (
      existing
      && targetRect
      && current
      && isMovingTowardSubmenu(existing.anchor, current, targetRect, bufferY)
    ) ? existing.anchor : null;
    const anchor = preservedAnchor ?? (current ? findAnchor(current, ts) : null);
    if (
      targetRect
      && current
      && anchor
      && isMovingTowardSubmenu(anchor, current, targetRect, bufferY)
    ) {
      armPending(column, {
        id,
        anchor,
        targetRect,
        commit,
      });
      return 'deferred';
    }
    clearTimer(column);
    commit();
    return 'committed';
  };

  const reset = (): void => {
    cancel();
    history.length = 0;
    verticalOnlyDy = 0;
  };

  const hasPending = (column?: CascadeAimColumn): boolean => (
    column ? Boolean(pending[column]) : Boolean(pending.brand || pending.model)
  );

  return {
    recordPointer,
    requestHover,
    cancel,
    reset,
    hasPending,
  };
}
