/**
 * Pure safe-triangle aiming controller for multi-column cascading menus.
 * Keeps diagonal travel from parent columns into child columns free of
 * accidental sibling switches while preserving 0ms vertical browsing.
 */

export const AIM_BUFFER_Y = 12;
export const AIM_APEX_OFFSET_X = 2;
export const AIM_DWELL_MS = 220;
export const AIM_HISTORY_SIZE = 6;
export const AIM_MAX_SAMPLE_AGE_MS = 350;
export const AIM_VERTICAL_BREAK_PX = 6;

function cross(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/**
 * Inclusive same-side half-plane test supporting both windings and edges.
 * @param {{ x: number, y: number }} p
 * @param {{ x: number, y: number }} a
 * @param {{ x: number, y: number }} b
 * @param {{ x: number, y: number }} c
 */
export function isPointInTriangle(p, a, b, c) {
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
 * Returns true only when moving rightward from `anchor` into the buffered
 * triangle aimed at `targetRect`'s left edge.
 */
export function isMovingTowardSubmenu(anchor, current, targetRect, bufferY = AIM_BUFFER_Y) {
  if (!targetRect || targetRect.right <= targetRect.left || targetRect.bottom <= targetRect.top) {
    return false;
  }
  if (current.x >= targetRect.left || anchor.x >= targetRect.left) {
    return false;
  }
  if (current.x <= anchor.x) {
    return false;
  }
  const apex = { x: anchor.x - AIM_APEX_OFFSET_X, y: anchor.y };
  const topCorner = { x: targetRect.left, y: targetRect.top - bufferY };
  const bottomCorner = { x: targetRect.left, y: targetRect.bottom + bufferY };
  return isPointInTriangle(current, apex, topCorner, bottomCorner);
}

/**
 * Stateful per-column safe-triangle controller.
 */
export function createCascadeAimController(options = {}) {
  const dwellMs = options.dwellMs ?? AIM_DWELL_MS;
  const bufferY = options.bufferY ?? AIM_BUFFER_Y;
  const maxSampleAgeMs = options.maxSampleAgeMs ?? AIM_MAX_SAMPLE_AGE_MS;
  const scheduleFn = options.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancelFn = options.cancel ?? ((handle) => clearTimeout(handle));
  const nowFn = options.now ?? (() => Date.now());

  const history = [];
  const pending = {};
  let verticalOnlyDy = 0;

  const clearTimer = (column) => {
    const entry = pending[column];
    if (!entry) return;
    if (entry.timer !== undefined && entry.timer !== null) cancelFn(entry.timer);
    delete pending[column];
  };

  const cancel = (column) => {
    if (column) {
      clearTimer(column);
      return;
    }
    clearTimer('brand');
    clearTimer('model');
  };

  const commitPending = (column) => {
    const entry = pending[column];
    if (!entry) return;
    clearTimer(column);
    entry.commit();
  };

  const armPending = (column, entry) => {
    clearTimer(column);
    const timer = scheduleFn(() => {
      if (pending[column]?.id !== entry.id) return;
      commitPending(column);
    }, dwellMs);
    pending[column] = { ...entry, timer };
  };

  const findAnchor = (current, ts) => {
    for (let i = 0; i < history.length; i += 1) {
      const sample = history[i];
      if (sample.t !== undefined && ts - sample.t > maxSampleAgeMs) continue;
      if (sample.x !== current.x || sample.y !== current.y) return sample;
    }
    return null;
  };

  const recordPointer = (x, y) => {
    const ts = nowFn();
    const prev = history.at(-1);
    const current = { x, y, t: ts };
    if (prev && current.x > prev.x) {
      verticalOnlyDy = 0;
    } else if (prev) {
      verticalOnlyDy += Math.abs(current.y - prev.y);
    }
    if (verticalOnlyDy >= AIM_VERTICAL_BREAK_PX) {
      history.length = 0;
      history.push(current);
      commitPending('brand');
      commitPending('model');
      return;
    }
    history.push(current);
    while (history.length > AIM_HISTORY_SIZE) history.shift();

    for (const column of ['brand', 'model']) {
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

  const requestHover = (column, id, targetRect, commit) => {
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
    if (targetRect && current && anchor && isMovingTowardSubmenu(anchor, current, targetRect, bufferY)) {
      armPending(column, { id, anchor, targetRect, commit });
      return 'deferred';
    }
    clearTimer(column);
    commit();
    return 'committed';
  };

  const reset = () => {
    cancel();
    history.length = 0;
    verticalOnlyDy = 0;
  };

  const hasPending = (column) => (
    column ? Boolean(pending[column]) : Boolean(pending.brand || pending.model)
  );

  return { recordPointer, requestHover, cancel, reset, hasPending };
}
