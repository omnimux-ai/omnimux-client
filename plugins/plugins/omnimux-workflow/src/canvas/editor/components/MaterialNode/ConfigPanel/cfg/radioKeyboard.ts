/**
 * Radio group keyboard navigation helper for cfg/ option controls.
 * Supports roving arrow navigation (with column-aligned 2D grid movement and
 * responsive column detection from computed grid tracks), Home/End, skipping
 * disabled or read-only entries, ignoring modifier combos, and keeping DOM focus aligned.
 */

import type { KeyboardEvent } from 'react';

export interface RadioKeyboardItem {
  disabled?: boolean;
  readOnly?: boolean;
}

export interface HandleRadioGroupKeyDownOptions<T> {
  items: ReadonlyArray<T>;
  currentIndex: number;
  columns?: number;
  onSelect: (item: T, index: number) => void;
}

function isNavigable(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as RadioKeyboardItem;
  return !candidate.disabled && !candidate.readOnly;
}

function focusRadioAtIndex(target: HTMLElement, index: number): void {
  const group = target.closest('[role="radiogroup"]');
  if (!group) return;
  const radios = group.querySelectorAll<HTMLElement>('[role="radio"]');
  radios[index]?.focus();
}

function resolveGridColumns(target: HTMLElement, fallbackColumns: number): number {
  const group = target.closest('[role="radiogroup"]');
  if (!group || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return Math.max(1, fallbackColumns);
  }
  const style = window.getComputedStyle(group);
  if (style.display !== 'grid' && style.display !== 'inline-grid') {
    return 1;
  }
  const template = style.gridTemplateColumns.trim();
  if (template && template !== 'none') {
    const repeatMatch = /^repeat\(\s*(\d+)\s*,/i.exec(template);
    if (repeatMatch) {
      const count = Number(repeatMatch[1]);
      if (Number.isInteger(count) && count >= 1) return count;
    }
    if (template.includes('(')) {
      return Math.max(1, fallbackColumns);
    }
    const tracks = template.split(/\s+/).filter((token) => token && token !== '0px');
    if (tracks.length >= 1) return tracks.length;
  }
  return Math.max(1, fallbackColumns);
}

function findNextEnabledLinear<T>(
  items: ReadonlyArray<T>,
  startIndex: number,
  step: 1 | -1,
): number {
  const len = items.length;
  if (len === 0) return -1;
  for (let offset = 1; offset <= len; offset += 1) {
    const idx = ((startIndex + step * offset) % len + len) % len;
    if (isNavigable(items[idx])) return idx;
  }
  return -1;
}

/**
 * Move vertically within the same column (clamping onto the last populated cell
 * of a target row when that row is shorter, never drifting diagonally).
 */
function findNextEnabledVertical<T>(
  items: ReadonlyArray<T>,
  startIndex: number,
  direction: 1 | -1,
  columns: number,
): number {
  const len = items.length;
  if (len === 0) return -1;
  const cols = Math.max(1, columns);
  const totalRows = Math.ceil(len / cols);
  if (totalRows <= 1) return -1;

  const startRow = Math.floor(startIndex / cols);
  const targetCol = startIndex % cols;

  for (let step = 1; step < totalRows; step += 1) {
    const row = ((startRow + direction * step) % totalRows + totalRows) % totalRows;
    const rowStart = row * cols;
    const rowEnd = Math.min(len - 1, rowStart + cols - 1);
    const desired = rowStart + targetCol;
    if (desired > rowEnd) {
      continue;
    }
    if (isNavigable(items[desired])) return desired;
    // If the aligned cell in that row is disabled, check the nearest enabled cell in the same row.
    for (let dist = 1; dist < cols; dist += 1) {
      const left = desired - dist;
      const right = desired + dist;
      if (left >= rowStart && isNavigable(items[left])) return left;
      if (right <= rowEnd && isNavigable(items[right])) return right;
    }
  }
  return -1;
}

function findEdgeEnabled<T>(
  items: ReadonlyArray<T>,
  fromEnd: boolean,
): number {
  if (!fromEnd) {
    return items.findIndex((item) => isNavigable(item));
  }
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (isNavigable(items[i])) return i;
  }
  return -1;
}

export function handleRadioGroupKeyDown<T>(
  event: KeyboardEvent<HTMLElement>,
  { items, currentIndex, columns = 1, onSelect }: HandleRadioGroupKeyDownOptions<T>,
): void {
  if (items.length === 0) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

  let nextIndex = -1;
  const resolvedColumns = resolveGridColumns(event.currentTarget, columns);

  switch (event.key) {
    case 'ArrowRight':
      nextIndex = findNextEnabledLinear(items, currentIndex, 1);
      break;
    case 'ArrowLeft':
      nextIndex = findNextEnabledLinear(items, currentIndex, -1);
      break;
    case 'ArrowDown':
      nextIndex = resolvedColumns > 1
        ? findNextEnabledVertical(items, currentIndex, 1, resolvedColumns)
        : findNextEnabledLinear(items, currentIndex, 1);
      break;
    case 'ArrowUp':
      nextIndex = resolvedColumns > 1
        ? findNextEnabledVertical(items, currentIndex, -1, resolvedColumns)
        : findNextEnabledLinear(items, currentIndex, -1);
      break;
    case 'Home':
      nextIndex = findEdgeEnabled(items, false);
      break;
    case 'End':
      nextIndex = findEdgeEnabled(items, true);
      break;
    default:
      return;
  }

  if (nextIndex === -1 || nextIndex === currentIndex) return;
  event.preventDefault();
  const nextItem = items[nextIndex];
  if (!nextItem) return;
  onSelect(nextItem, nextIndex);
  focusRadioAtIndex(event.currentTarget, nextIndex);
}
