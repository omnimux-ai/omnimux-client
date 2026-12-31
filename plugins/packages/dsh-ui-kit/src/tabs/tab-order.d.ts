export interface TabRectSnapshot {
  left: number
  width: number
}

export interface DragReorderLayout {
  order: number[]
  slots: number[]
  shifts: number[]
  targetLeft: number
}

export const TAB_ORDER_CHANGE_EVENT: 'omnimux:tab-order-change'

export function normalizeTabOrder(
  savedIds: readonly string[] | null | undefined,
  itemIds: readonly string[],
): string[]

export function applyTabOrder<T extends { id: string }>(
  items: readonly T[],
  orderIds: readonly string[] | null | undefined,
): T[]

export function reorderTabIds(
  ids: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[]

export function readTabOrder(
  storageKey: string | undefined,
  storage?: Pick<Storage, 'getItem'> | null,
): string[] | null

export function writeTabOrder(
  storageKey: string | undefined,
  orderIds: readonly string[],
  storage?: Pick<Storage, 'setItem'> | null,
): boolean

export function resolveInitialTabId(
  storageKey: string | undefined,
  defaultIds: readonly string[],
  fallbackId?: string,
  storage?: Pick<Storage, 'getItem'> | null,
): string

export function computeDragReorderLayout(
  rects: readonly TabRectSnapshot[],
  fromIndex: number,
  overIndex: number,
  gap?: number,
): DragReorderLayout

export function resolveDragTargetIndex(
  rects: readonly TabRectSnapshot[],
  fromIndex: number,
  currentOverIndex: number,
  dragDx: number,
  gap?: number,
): number
