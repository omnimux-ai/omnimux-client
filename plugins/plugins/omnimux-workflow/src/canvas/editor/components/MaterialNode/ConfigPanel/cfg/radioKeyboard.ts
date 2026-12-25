/**
 * Radio group keyboard navigation helper for cfg/ option controls.
 * Supports roving arrow navigation (with optional 2D grid step), Home/End,
 * skipping disabled or read-only entries and keeping DOM focus aligned.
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

function findNextEnabled<T>(
  items: ReadonlyArray<T>,
  startIndex: number,
  step: number,
): number {
  const len = items.length;
  if (len === 0) return -1;
  for (let offset = 1; offset <= len; offset += 1) {
    const idx = ((startIndex + step * offset) % len + len) % len;
    if (isNavigable(items[idx])) return idx;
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

  let nextIndex = -1;
  const colStep = columns > 1 ? columns : 1;

  switch (event.key) {
    case 'ArrowRight':
      nextIndex = findNextEnabled(items, currentIndex, 1);
      break;
    case 'ArrowLeft':
      nextIndex = findNextEnabled(items, currentIndex, -1);
      break;
    case 'ArrowDown':
      nextIndex = findNextEnabled(items, currentIndex, colStep);
      break;
    case 'ArrowUp':
      nextIndex = findNextEnabled(items, currentIndex, -colStep);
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
