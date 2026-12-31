import { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  HTMLAttributes,
  KeyboardEvent,
  MutableRefObject,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react'
import { cssClass } from '../internal/cssClass.ts'
import { cx } from '../internal/cx.ts'
import { getPrefersReducedMotion } from '../motion/usePrefersReducedMotion.ts'
import '../motion/tokens.ts'
import '../theme/accent.ts'
import {
  TAB_ORDER_CHANGE_EVENT,
  applyTabOrder,
  computeDragReorderLayout,
  readTabOrder,
  reorderTabIds,
  resolveDragTargetIndex,
  writeTabOrder,
} from './tab-order.js'
import type { TabRectSnapshot } from './tab-order.js'
import css from './Tabs.module.css'

export interface PageHeaderTabItem {
  id: string
  label: ReactNode
  badge?: ReactNode | number
  disabled?: boolean
}

export type TabsVariant = 'underline' | 'pill'

export interface TabsProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  items: PageHeaderTabItem[]
  activeId: string
  onChange: (id: string) => void
  size?: 'default' | 'sm' // default 32px (pill) / 44px (underline), sm 28px (pill) / 36px (underline)
  variant?: TabsVariant
  className?: string
  reorderable?: boolean
  orderStorageKey?: string
  order?: readonly string[]
  onReorder?: (orderedIds: string[]) => void
  dragHoldMs?: number
}

interface DragGestureState {
  pointerId: number
  id: string
  fromIndex: number
  overIndex: number
  orderIds: string[]
  startX: number
  startY: number
  currentDx: number
  lastTargetLeft: number
  active: boolean
  rects: TabRectSnapshot[]
  gap: number
  minDx: number
  maxDx: number
  timer: ReturnType<typeof setTimeout> | null
  capturedTarget: HTMLButtonElement | null
}

const DEFAULT_DRAG_HOLD_MS = 250
const DRAG_HOLD_TOLERANCE_PX = 6

const TABS_CLASS = cssClass(css.tabs, 'tabs')
const PILL_CLASS = cssClass(css.pill, 'pill')
const UNDERLINE_CLASS = cssClass(css.underline, 'underline')
const SM_CLASS = cssClass(css.sm, 'sm')
const REORDERABLE_CLASS = cssClass(css.reorderable, 'reorderable')
const INDICATOR_CLASS = cssClass(css.indicator, 'indicator')
const TAB_ITEM_CLASS = cssClass(css.tabItem, 'tabItem')
const ACTIVE_CLASS = cssClass(css.active, 'active')
const BADGE_CLASS = cssClass(css.badge, 'badge')
const LABEL_CLASS = cssClass(css.label, 'label')

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

export const Tabs = forwardRef<HTMLDivElement, TabsProps>(function Tabs(
  {
    items,
    activeId,
    onChange,
    size = 'default',
    variant = 'underline',
    className,
    reorderable = false,
    orderStorageKey,
    order,
    onReorder,
    dragHoldMs = DEFAULT_DRAG_HOLD_MS,
    ...rest
  },
  ref,
) {
  const isPill = variant === 'pill'
  const listRef = useRef<HTMLDivElement | null>(null)
  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())

  const [storedOrder, setStoredOrder] = useState<string[] | null>(() =>
    order === undefined && orderStorageKey ? readTabOrder(orderStorageKey) : null,
  )
  const [localOrder, setLocalOrder] = useState<string[] | null>(null)

  useEffect(() => {
    if (order !== undefined || !orderStorageKey) {
      setStoredOrder(null)
      return undefined
    }
    setStoredOrder(readTabOrder(orderStorageKey))
    if (typeof window === 'undefined') return undefined

    const handleCustomChange = (event: Event) => {
      const detail = (event as CustomEvent<{ storageKey?: string; orderIds?: string[] }>).detail
      if (detail?.storageKey === orderStorageKey && Array.isArray(detail.orderIds)) {
        setStoredOrder(detail.orderIds)
      }
    }
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === orderStorageKey) {
        setStoredOrder(readTabOrder(orderStorageKey))
      }
    }
    window.addEventListener(TAB_ORDER_CHANGE_EVENT, handleCustomChange)
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener(TAB_ORDER_CHANGE_EVENT, handleCustomChange)
      window.removeEventListener('storage', handleStorage)
    }
  }, [order, orderStorageKey])

  const effectiveOrder = order !== undefined ? order : (orderStorageKey ? storedOrder : localOrder)
  const orderedItems = useMemo(
    () => (reorderable || order !== undefined || Boolean(orderStorageKey) ? applyTabOrder(items, effectiveOrder) : items),
    [items, effectiveOrder, reorderable, order, orderStorageKey],
  )
  const orderedIds = useMemo(() => orderedItems.map((item) => item.id), [orderedItems])

  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId
  const orderedIdsRef = useRef(orderedIds)
  orderedIdsRef.current = orderedIds
  const isPillRef = useRef(isPill)
  isPillRef.current = isPill
  const orderRef = useRef(order)
  orderRef.current = order
  const orderStorageKeyRef = useRef(orderStorageKey)
  orderStorageKeyRef.current = orderStorageKey
  const onReorderRef = useRef(onReorder)
  onReorderRef.current = onReorder
  const reorderableRef = useRef(reorderable)
  reorderableRef.current = reorderable
  const dragHoldMsRef = useRef(dragHoldMs)
  dragHoldMsRef.current = dragHoldMs

  const gestureRef = useRef<DragGestureState | null>(null)
  const suppressClickRef = useRef(false)
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSettleRef = useRef<{ id: string; offset: number } | null>(null)

  const setListRef = (node: HTMLDivElement | null) => {
    listRef.current = node
    if (typeof ref === 'function') {
      ref(node)
    } else if (ref) {
      ;(ref as MutableRefObject<HTMLDivElement | null>).current = node
    }
  }

  const measureIndicatorAt = useCallback((x: number, w: number) => {
    const list = listRef.current
    if (!list) return
    list.style.setProperty('--ind-x', `${x}px`)
    list.style.setProperty('--ind-w', `${Math.max(0, w)}px`)
  }, [])

  const measureIndicator = useCallback(() => {
    const list = listRef.current
    if (!list) return false
    const btn = buttonRefs.current.get(activeIdRef.current)
    if (!btn) {
      list.removeAttribute('data-indicator')
      return false
    }
    const padX = isPillRef.current
      ? 0
      : Number.parseFloat(getComputedStyle(list).getPropertyValue('--underline-tab-pad-x')) || 4
    const width = btn.offsetWidth
    const x = btn.offsetLeft + padX
    const w = Math.max(0, width - padX * 2)
    if (w <= 0) {
      list.removeAttribute('data-indicator')
      return false
    }
    list.style.setProperty('--ind-x', `${x}px`)
    list.style.setProperty('--ind-w', `${w}px`)
    return true
  }, [])

  useIsomorphicLayoutEffect(() => {
    const list = listRef.current
    if (!list) return

    let rafId = 0
    const measure = () => {
      if (gestureRef.current?.active) return
      if (!measureIndicator()) return
      if (list.getAttribute('data-indicator') !== 'ready') {
        if (typeof requestAnimationFrame === 'function') {
          if (rafId) cancelAnimationFrame(rafId)
          rafId = requestAnimationFrame(() => {
            rafId = 0
            if (listRef.current === list) {
              list.setAttribute('data-indicator', 'ready')
            }
          })
        } else {
          list.setAttribute('data-indicator', 'ready')
        }
      }
    }

    measure()

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => measure())
      observer.observe(list)
      const activeBtn = buttonRefs.current.get(activeId)
      if (activeBtn) observer.observe(activeBtn)
    }

    let cancelled = false
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) measure()
      })
    }

    return () => {
      cancelled = true
      if (rafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
      observer?.disconnect()
    }
  }, [activeId, isPill, size, orderedItems, measureIndicator])

  // Apply post-drop FLIP settle transform once React commits the new tab order.
  useIsomorphicLayoutEffect(() => {
    const settle = pendingSettleRef.current
    if (!settle) return
    pendingSettleRef.current = null
    if (getPrefersReducedMotion()) return
    const dropped = buttonRefs.current.get(settle.id)
    if (!dropped || Math.abs(settle.offset) <= 0.5) return
    if (settleTimerRef.current !== null) {
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
    dropped.style.transition = 'none'
    dropped.style.transform = `translate3d(${settle.offset}px, 0, 0) scale(1.03)`
    dropped.getBoundingClientRect()
    dropped.style.transition = 'transform 180ms var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1))'
    dropped.style.transform = ''
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null
      dropped.style.transition = ''
    }, 200)
  }, [orderedIds])

  const commitOrder = useCallback((nextIds: string[]) => {
    const key = orderStorageKeyRef.current
    if (key) {
      writeTabOrder(key, nextIds)
    }
    if (orderRef.current === undefined) {
      if (key) setStoredOrder(nextIds)
      else setLocalOrder(nextIds)
    }
    onReorderRef.current?.(nextIds)
  }, [])

  const clearDragVisuals = useCallback(() => {
    if (settleTimerRef.current !== null) {
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
    for (const el of buttonRefs.current.values()) {
      el.style.transform = ''
      el.style.transition = ''
      el.removeAttribute('data-drag-pending')
      el.removeAttribute('data-drag-item')
    }
    const list = listRef.current
    if (list) {
      list.removeAttribute('data-dragging')
      list.removeAttribute('data-dragging-active')
    }
  }, [])

  const detachWindowListenersRef = useRef<() => void>(() => {})
  const detachPendingReleaseRef = useRef<() => void>(() => {})

  const releaseCapture = useCallback((gesture: DragGestureState) => {
    const target = gesture.capturedTarget
    if (!target) return
    gesture.capturedTarget = null
    try {
      if (typeof target.hasPointerCapture === 'function' && target.hasPointerCapture(gesture.pointerId)) {
        target.releasePointerCapture(gesture.pointerId)
      }
    } catch {
      // Ignore release errors when the pointer is already lost.
    }
  }, [])

  const clearClickSuppression = useCallback(() => {
    suppressClickRef.current = false
    detachPendingReleaseRef.current()
    if (suppressTimerRef.current !== null) {
      clearTimeout(suppressTimerRef.current)
      suppressTimerRef.current = null
    }
  }, [])

  const scheduleClickSuppression = useCallback(() => {
    suppressClickRef.current = true
    if (suppressTimerRef.current !== null) clearTimeout(suppressTimerRef.current)
    suppressTimerRef.current = setTimeout(() => {
      suppressTimerRef.current = null
      suppressClickRef.current = false
    }, 60)
  }, [])

  const suppressUntilPointerRelease = useCallback((pointerId: number) => {
    clearClickSuppression()
    suppressClickRef.current = true
    if (typeof window === 'undefined') return
    const onRelease = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return
      detachPendingReleaseRef.current()
      scheduleClickSuppression()
    }
    const cleanup = () => {
      window.removeEventListener('pointerup', onRelease, true)
      window.removeEventListener('pointercancel', onRelease, true)
      detachPendingReleaseRef.current = () => {}
    }
    detachPendingReleaseRef.current = cleanup
    window.addEventListener('pointerup', onRelease, true)
    window.addEventListener('pointercancel', onRelease, true)
  }, [clearClickSuppression, scheduleClickSuppression])

  const cancelGesture = useCallback((options?: { suppressClick?: boolean; waitForRelease?: boolean }) => {
    const gesture = gestureRef.current
    if (!gesture) return
    gestureRef.current = null
    if (gesture.timer !== null) {
      clearTimeout(gesture.timer)
      gesture.timer = null
    }
    detachWindowListenersRef.current()
    releaseCapture(gesture)
    clearDragVisuals()
    if (gesture.active) {
      const shouldSuppress = options?.suppressClick !== false
      if (shouldSuppress) {
        if (options?.waitForRelease) suppressUntilPointerRelease(gesture.pointerId)
        else scheduleClickSuppression()
      }
      measureIndicator()
    }
  }, [clearDragVisuals, measureIndicator, releaseCapture, scheduleClickSuppression, suppressUntilPointerRelease])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined

    const handlePointerMove = (event: PointerEvent) => {
      const gesture = gestureRef.current
      if (!gesture || event.pointerId !== gesture.pointerId) return
      const dxRaw = event.clientX - gesture.startX
      const dyRaw = event.clientY - gesture.startY
      if (!gesture.active) {
        if (Math.hypot(dxRaw, dyRaw) > DRAG_HOLD_TOLERANCE_PX) {
          cancelGesture()
        }
        return
      }
      if (event.cancelable) event.preventDefault()
      const dx = Math.max(gesture.minDx, Math.min(gesture.maxDx, dxRaw))
      const nextOver = resolveDragTargetIndex(
        gesture.rects,
        gesture.fromIndex,
        gesture.overIndex,
        dx,
        gesture.gap,
      )
      gesture.overIndex = nextOver
      const layout = computeDragReorderLayout(gesture.rects, gesture.fromIndex, nextOver, gesture.gap)
      gesture.currentDx = dx
      gesture.lastTargetLeft = layout.targetLeft

      for (let i = 0; i < gesture.orderIds.length; i += 1) {
        const itemId = gesture.orderIds[i]
        if (itemId === undefined) continue
        const el = buttonRefs.current.get(itemId)
        if (!el) continue
        if (i === gesture.fromIndex) {
          el.style.transform = `translate3d(${dx}px, 0, 0) scale(1.03)`
        } else {
          el.style.transform = `translate3d(${layout.shifts[i] ?? 0}px, 0, 0)`
        }
      }

      const activeIdx = gesture.orderIds.indexOf(activeIdRef.current)
      const activeRect = activeIdx !== -1 ? gesture.rects[activeIdx] : undefined
      const list = listRef.current
      if (activeRect && list) {
        const padX = isPillRef.current
          ? 0
          : Number.parseFloat(getComputedStyle(list).getPropertyValue('--underline-tab-pad-x')) || 4
        const activeLeft = activeIdx === gesture.fromIndex
          ? activeRect.left + dx
          : activeRect.left + (layout.shifts[activeIdx] ?? 0)
        measureIndicatorAt(activeLeft + padX, activeRect.width - padX * 2)
      }
    }

    const handlePointerUp = (event: PointerEvent) => {
      const gesture = gestureRef.current
      if (!gesture || event.pointerId !== gesture.pointerId) return
      gestureRef.current = null
      if (gesture.timer !== null) {
        clearTimeout(gesture.timer)
        gesture.timer = null
      }
      detachWindowListenersRef.current()
      releaseCapture(gesture)

      if (!gesture.active) {
        buttonRefs.current.get(gesture.id)?.removeAttribute('data-drag-pending')
        return
      }

      scheduleClickSuppression()

      const originRect = gesture.rects[gesture.fromIndex]
      const settleOffset = originRect ? originRect.left + gesture.currentDx - gesture.lastTargetLeft : 0
      const changed = gesture.overIndex !== gesture.fromIndex
      const nextIds = reorderTabIds(gesture.orderIds, gesture.fromIndex, gesture.overIndex)
      clearDragVisuals()
      if (changed) {
        pendingSettleRef.current = { id: gesture.id, offset: settleOffset }
        commitOrder(nextIds)
      } else {
        if (!getPrefersReducedMotion() && Math.abs(settleOffset) > 0.5) {
          const dropped = buttonRefs.current.get(gesture.id)
          if (dropped) {
            if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current)
            dropped.style.transition = 'none'
            dropped.style.transform = `translate3d(${settleOffset}px, 0, 0) scale(1.03)`
            dropped.getBoundingClientRect()
            dropped.style.transition = 'transform 180ms var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1))'
            dropped.style.transform = ''
            settleTimerRef.current = setTimeout(() => {
              settleTimerRef.current = null
              dropped.style.transition = ''
            }, 200)
          }
        }
        measureIndicator()
      }
    }

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && gestureRef.current) {
        event.preventDefault()
        event.stopPropagation()
        cancelGesture({ waitForRelease: true })
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') cancelGesture()
    }

    const blockNative = (event: Event) => {
      if (gestureRef.current?.active) event.preventDefault()
    }

    const handleCancelEvent = () => cancelGesture()
    const detach = () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handleCancelEvent)
      window.removeEventListener('blur', handleCancelEvent)
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('dragstart', blockNative, true)
      window.removeEventListener('contextmenu', blockNative, true)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }

    detachWindowListenersRef.current = () => {
      detach()
    }

    const attach = () => {
      window.addEventListener('pointermove', handlePointerMove, { passive: false })
      window.addEventListener('pointerup', handlePointerUp)
      window.addEventListener('pointercancel', handleCancelEvent)
      window.addEventListener('blur', handleCancelEvent)
      window.addEventListener('keydown', handleKeyDown, true)
      window.addEventListener('dragstart', blockNative, true)
      window.addEventListener('contextmenu', blockNative, true)
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }

    // Store attach handler on ref for startPointerDown to invoke synchronously.
    attachWindowListenersRef.current = attach

    return () => {
      cancelGesture({ suppressClick: false })
      detach()
      clearClickSuppression()
      if (settleTimerRef.current !== null) {
        clearTimeout(settleTimerRef.current)
        settleTimerRef.current = null
      }
    }
  }, [cancelGesture, clearClickSuppression, clearDragVisuals, commitOrder, measureIndicator, measureIndicatorAt, releaseCapture, scheduleClickSuppression])

  const attachWindowListenersRef = useRef<() => void>(() => {})

  useEffect(() => {
    if (!reorderable) cancelGesture()
  }, [reorderable, cancelGesture])

  const handleTabPointerDown = (event: ReactPointerEvent<HTMLButtonElement>, item: PageHeaderTabItem) => {
    clearClickSuppression()
    if (!reorderableRef.current || item.disabled || event.button !== 0 || gestureRef.current) return
    const currentOrderIds = orderedIdsRef.current
    if (currentOrderIds.length <= 1) return
    const fromIndex = currentOrderIds.indexOf(item.id)
    if (fromIndex === -1) return

    const targetBtn = event.currentTarget
    targetBtn.setAttribute('data-drag-pending', 'true')
    const gesture: DragGestureState = {
      pointerId: event.pointerId,
      id: item.id,
      fromIndex,
      overIndex: fromIndex,
      orderIds: currentOrderIds.slice(),
      startX: event.clientX,
      startY: event.clientY,
      currentDx: 0,
      lastTargetLeft: 0,
      active: false,
      rects: [],
      gap: 0,
      minDx: 0,
      maxDx: 0,
      timer: null,
      capturedTarget: null,
    }
    gestureRef.current = gesture
    attachWindowListenersRef.current()

    const holdMs = Math.max(0, Number.isFinite(dragHoldMsRef.current) ? dragHoldMsRef.current : DEFAULT_DRAG_HOLD_MS)
    gesture.timer = setTimeout(() => {
      if (gestureRef.current !== gesture) return
      gesture.timer = null
      const list = listRef.current
      if (!list) {
        cancelGesture()
        return
      }
      const rects: TabRectSnapshot[] = []
      for (const id of gesture.orderIds) {
        const el = buttonRefs.current.get(id)
        if (!el) {
          cancelGesture()
          return
        }
        rects.push({ left: el.offsetLeft, width: el.offsetWidth })
      }
      const firstRect = rects[0]
      const secondRect = rects[1]
      const lastRect = rects[rects.length - 1]
      const fromRect = rects[gesture.fromIndex]
      if (!firstRect || !lastRect || !fromRect) {
        cancelGesture()
        return
      }
      const gap = secondRect
        ? Math.max(0, secondRect.left - (firstRect.left + firstRect.width))
        : 0
      const listRect = list.getBoundingClientRect()
      const parentRect = list.parentElement?.getBoundingClientRect()
      const minLeftInList = parentRect ? Math.max(firstRect.left, parentRect.left - listRect.left) : firstRect.left
      const maxRightInList = parentRect ? Math.min(lastRect.left + lastRect.width, parentRect.right - listRect.left) : lastRect.left + lastRect.width
      const visualExpandX = isPillRef.current ? 0 : Math.ceil(fromRect.width * 0.015) + 2
      gesture.rects = rects
      gesture.gap = gap
      gesture.minDx = (minLeftInList + visualExpandX) - fromRect.left
      gesture.maxDx = Math.max(gesture.minDx, (maxRightInList - visualExpandX) - (fromRect.left + fromRect.width))
      gesture.lastTargetLeft = fromRect.left
      gesture.active = true

      try {
        if (typeof targetBtn.setPointerCapture === 'function') {
          targetBtn.setPointerCapture(gesture.pointerId)
          gesture.capturedTarget = targetBtn
        }
      } catch {
        // Synthetic pointer events in tests may not carry an active pointer id.
      }

      targetBtn.removeAttribute('data-drag-pending')
      targetBtn.setAttribute('data-drag-item', 'true')
      list.setAttribute('data-dragging', 'true')
      if (gesture.id === activeIdRef.current) {
        list.setAttribute('data-dragging-active', 'true')
      }
    }, holdMs)
  }

  const enabledItems = orderedItems.filter((item) => !item.disabled)
  const focusableTabId = enabledItems.some((item) => item.id === activeId)
    ? activeId
    : (enabledItems[0]?.id ?? '')

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentId: string) => {
    if (event.defaultPrevented || event.key === 'Escape') return
    clearClickSuppression()
    if (reorderable && event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const idx = orderedIds.indexOf(currentId)
      const nextIdx = event.key === 'ArrowLeft' ? idx - 1 : idx + 1
      if (idx !== -1 && nextIdx >= 0 && nextIdx < orderedIds.length) {
        event.preventDefault()
        const nextIds = reorderTabIds(orderedIds, idx, nextIdx)
        commitOrder(nextIds)
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => buttonRefs.current.get(currentId)?.focus())
        } else {
          buttonRefs.current.get(currentId)?.focus()
        }
      }
      return
    }

    if (enabledItems.length === 0) return
    const currentIndex = enabledItems.findIndex((item) => item.id === currentId)
    if (currentIndex === -1) return

    let nextIndex = -1
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % enabledItems.length
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + enabledItems.length) % enabledItems.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = enabledItems.length - 1
    } else {
      return
    }

    const target = enabledItems[nextIndex]
    if (!target) return
    event.preventDefault()
    buttonRefs.current.get(target.id)?.focus()
    if (target.id !== activeId) {
      onChange(target.id)
    }
  }

  return (
    <div
      {...rest}
      ref={setListRef}
      role="tablist"
      className={cx(
        TABS_CLASS,
        isPill ? PILL_CLASS : UNDERLINE_CLASS,
        size === 'sm' && SM_CLASS,
        reorderable && REORDERABLE_CLASS,
        className,
      )}
    >
      <span className={INDICATOR_CLASS} aria-hidden="true" />
      {orderedItems.map((item) => {
        const isActive = item.id === activeId
        const isPrimitiveLabel =
          typeof item.label === 'string' || typeof item.label === 'number'
        return (
          <button
            key={item.id}
            ref={(el) => {
              if (el) buttonRefs.current.set(item.id, el)
              else buttonRefs.current.delete(item.id)
            }}
            type="button"
            role="tab"
            data-tab-id={item.id}
            aria-selected={isActive}
            tabIndex={item.disabled ? -1 : item.id === focusableTabId ? 0 : -1}
            disabled={item.disabled}
            className={cx(TAB_ITEM_CLASS, isActive && ACTIVE_CLASS)}
            onPointerDown={(event) => handleTabPointerDown(event, item)}
            onClick={(event) => {
              if (suppressClickRef.current) {
                clearClickSuppression()
                event.preventDefault()
                return
              }
              if (!item.disabled && item.id !== activeId) {
                onChange(item.id)
              }
            }}
            onKeyDown={(event) => handleTabKeyDown(event, item.id)}
          >
            <span
              className={LABEL_CLASS}
              data-label={isPrimitiveLabel ? String(item.label) : undefined}
            >
              {item.label}
            </span>
            {item.badge != null && item.badge !== '' ? (
              <span className={BADGE_CLASS}>{item.badge}</span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
})
