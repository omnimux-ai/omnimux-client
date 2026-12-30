import { createElement, useCallback, useEffect, useRef, useState } from 'react'
import {
  BOTS_HIDDEN_ATTR,
  BOTS_HIDDEN_STORAGE_KEY,
  BOTS_RESTORE_ATTR,
  BOTS_VISIBILITY_EVENT,
} from '../projects-collapse.js'

export { BOTS_HIDDEN_STORAGE_KEY, BOTS_VISIBILITY_EVENT }
export const SIDEBAR_BOTS_HEIGHT_STORAGE_KEY = 'omnimux:sidebar:bots-height'
export const SIDEBAR_BOTS_MIN_HEIGHT = 88
export const SIDEBAR_PROJECTS_MIN_LIST_HEIGHT = 120
export const SIDEBAR_BOTS_KEYBOARD_STEP = 8
const DEFAULT_PROJECTS_HEADER_HEIGHT = 36

export function readPersistedBotsHidden(win = typeof window !== 'undefined' ? window : undefined) {
  try {
    return win?.localStorage?.getItem(BOTS_HIDDEN_STORAGE_KEY) === '1'
  } catch (error) {
    console.debug?.('[omnimux:sidebar-split] readPersistedBotsHidden failed', error)
    return false
  }
}

export function writePersistedBotsHidden(win, hidden) {
  const next = Boolean(hidden)
  try {
    const storage = win?.localStorage
    if (storage) {
      if (next) storage.setItem(BOTS_HIDDEN_STORAGE_KEY, '1')
      else storage.removeItem(BOTS_HIDDEN_STORAGE_KEY)
    }
  } catch (error) {
    console.debug?.('[omnimux:sidebar-split] writePersistedBotsHidden failed', error)
  }
  try {
    if (typeof win?.dispatchEvent === 'function' && typeof win?.CustomEvent === 'function') {
      win.dispatchEvent(new win.CustomEvent(BOTS_VISIBILITY_EVENT, { detail: { hidden: next } }))
    }
  } catch (error) {
    console.debug?.('[omnimux:sidebar-split] dispatch BOTS_VISIBILITY_EVENT failed', error)
  }
}

/**
 * Clamp the custom Bots pane height inside `[88px, splitHeight - projectsHeaderHeight - 120px]`
 * so expanded Projects always keep a usable list height.
 */
export function clampBotsSplitHeight(rawHeight, splitHeight, projectsHeaderHeight = DEFAULT_PROJECTS_HEADER_HEIGHT) {
  const numeric = Number(rawHeight)
  if (!Number.isFinite(numeric)) return SIDEBAR_BOTS_MIN_HEIGHT
  if (!Number.isFinite(splitHeight) || splitHeight <= 0) {
    return Math.max(SIDEBAR_BOTS_MIN_HEIGHT, Math.round(numeric))
  }
  const headerHeight = Number.isFinite(projectsHeaderHeight) && projectsHeaderHeight > 0
    ? projectsHeaderHeight
    : DEFAULT_PROJECTS_HEADER_HEIGHT
  const maxHeight = Math.max(
    SIDEBAR_BOTS_MIN_HEIGHT,
    Math.floor(splitHeight - headerHeight - SIDEBAR_PROJECTS_MIN_LIST_HEIGHT),
  )
  return Math.max(SIDEBAR_BOTS_MIN_HEIGHT, Math.min(maxHeight, Math.round(numeric)))
}

export function readPersistedBotsHeight(win = typeof window !== 'undefined' ? window : undefined) {
  try {
    const raw = win?.localStorage?.getItem(SIDEBAR_BOTS_HEIGHT_STORAGE_KEY)
    if (raw === null || raw === undefined || raw === '') return null
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed <= 0) return null
    return Math.round(parsed)
  } catch (error) {
    console.debug?.('[omnimux:sidebar-split] readPersistedBotsHeight failed', error)
    return null
  }
}

export function writePersistedBotsHeight(win, height) {
  try {
    const storage = win?.localStorage
    if (!storage) return
    if (height === null || height === undefined) {
      storage.removeItem(SIDEBAR_BOTS_HEIGHT_STORAGE_KEY)
      return
    }
    const numeric = Number(height)
    if (!Number.isFinite(numeric) || numeric <= 0) return
    storage.setItem(SIDEBAR_BOTS_HEIGHT_STORAGE_KEY, String(Math.round(numeric)))
  } catch (error) {
    console.debug?.('[omnimux:sidebar-split] writePersistedBotsHeight failed', error)
  }
}

function measureProjectsHeaderHeight(projectsPaneEl) {
  const header = projectsPaneEl?.querySelector?.('[data-sidebar-workspace-header]')
  const h = header?.getBoundingClientRect?.().height
  return Number.isFinite(h) && h > 0 ? h : DEFAULT_PROJECTS_HEADER_HEIGHT
}

function measureSplitHeight(splitEl) {
  const h = splitEl?.getBoundingClientRect?.().height
  return Number.isFinite(h) && h > 0 ? h : 0
}

export function SidebarBotsProjectsSplit({
  botsSlot,
  projectsSlot,
  resizeLabel,
  resizeTooltip,
  restoreBotsLabel = 'Show Bots',
}) {
  const splitRef = useRef(null)
  const botsPaneRef = useRef(null)
  const projectsPaneRef = useRef(null)
  const dragCleanupRef = useRef(null)

  const [customHeight, setCustomHeight] = useState(() => readPersistedBotsHeight())
  const [botsHidden, setBotsHidden] = useState(() => readPersistedBotsHidden())
  const [dragging, setDragging] = useState(false)
  const [splitMetrics, setSplitMetrics] = useState({
    splitHeight: 0,
    projectsHeaderHeight: DEFAULT_PROJECTS_HEADER_HEIGHT,
  })

  useEffect(() => {
    const win = splitRef.current?.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : undefined)
    if (!win?.addEventListener) return undefined
    const onVisibility = event => {
      const detail = event?.detail
      if (typeof detail?.hidden === 'boolean') setBotsHidden(detail.hidden)
      else setBotsHidden(readPersistedBotsHidden(win))
    }
    const onStorage = event => {
      if (event?.key === null || event?.key === BOTS_HIDDEN_STORAGE_KEY) {
        setBotsHidden(readPersistedBotsHidden(win))
      }
    }
    win.addEventListener(BOTS_VISIBILITY_EVENT, onVisibility)
    win.addEventListener('storage', onStorage)
    return () => {
      win.removeEventListener(BOTS_VISIBILITY_EVENT, onVisibility)
      win.removeEventListener('storage', onStorage)
    }
  }, [])

  useEffect(() => {
    const splitEl = splitRef.current
    if (!splitEl) return undefined
    const syncMetrics = () => {
      setSplitMetrics({
        splitHeight: measureSplitHeight(splitEl),
        projectsHeaderHeight: measureProjectsHeaderHeight(projectsPaneRef.current),
      })
    }
    syncMetrics()
    const Observer = typeof ResizeObserver === 'function' ? ResizeObserver : undefined
    if (!Observer) return undefined
    const observer = new Observer(syncMetrics)
    observer.observe(splitEl)
    return () => observer.disconnect()
  }, [])

  useEffect(() => () => {
    dragCleanupRef.current?.()
    dragCleanupRef.current = null
  }, [])

  const effectiveHeight = customHeight === null
    ? null
    : clampBotsSplitHeight(customHeight, splitMetrics.splitHeight, splitMetrics.projectsHeaderHeight)

  const maxHeight = splitMetrics.splitHeight > 0
    ? clampBotsSplitHeight(Number.MAX_SAFE_INTEGER, splitMetrics.splitHeight, splitMetrics.projectsHeaderHeight)
    : undefined

  const handleReset = useCallback(() => {
    setCustomHeight(null)
    writePersistedBotsHeight(typeof window !== 'undefined' ? window : undefined, null)
  }, [])

  const handleMouseDown = useCallback(event => {
    if (event.button !== 0) return
    const splitEl = splitRef.current
    const botsPaneEl = botsPaneRef.current
    if (!splitEl || !botsPaneEl) return
    event.preventDefault()

    const doc = splitEl.ownerDocument ?? document
    const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : undefined)
    const startY = event.clientY
    const measuredBotsHeight = botsPaneEl.getBoundingClientRect().height
    const liveSplitHeight = measureSplitHeight(splitEl) || splitMetrics.splitHeight
    const liveHeaderHeight = measureProjectsHeaderHeight(projectsPaneRef.current)
    let latestHeight = clampBotsSplitHeight(measuredBotsHeight, liveSplitHeight, liveHeaderHeight)

    setSplitMetrics({ splitHeight: liveSplitHeight, projectsHeaderHeight: liveHeaderHeight })
    setDragging(true)

    const finishDrag = () => {
      doc.removeEventListener('mousemove', onMouseMove)
      doc.removeEventListener('mouseup', onMouseUp)
      win?.removeEventListener?.('blur', onMouseUp)
      dragCleanupRef.current = null
    }
    const onMouseMove = moveEvent => {
      latestHeight = clampBotsSplitHeight(
        measuredBotsHeight + (moveEvent.clientY - startY),
        measureSplitHeight(splitEl) || liveSplitHeight,
        measureProjectsHeaderHeight(projectsPaneRef.current),
      )
      setCustomHeight(latestHeight)
    }
    const onMouseUp = () => {
      finishDrag()
      setDragging(false)
      setCustomHeight(latestHeight)
      writePersistedBotsHeight(win, latestHeight)
    }

    dragCleanupRef.current?.()
    dragCleanupRef.current = finishDrag
    doc.addEventListener('mousemove', onMouseMove)
    doc.addEventListener('mouseup', onMouseUp)
    win?.addEventListener?.('blur', onMouseUp)
  }, [splitMetrics.splitHeight])

  const handleKeyDown = useCallback(event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home') return
    event.preventDefault()
    const win = splitRef.current?.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : undefined)
    if (event.key === 'Home') {
      handleReset()
      return
    }
    const delta = event.key === 'ArrowDown' ? SIDEBAR_BOTS_KEYBOARD_STEP : -SIDEBAR_BOTS_KEYBOARD_STEP
    const current = effectiveHeight
      ?? botsPaneRef.current?.getBoundingClientRect?.().height
      ?? SIDEBAR_BOTS_MIN_HEIGHT
    const liveSplitHeight = measureSplitHeight(splitRef.current) || splitMetrics.splitHeight
    const liveHeaderHeight = measureProjectsHeaderHeight(projectsPaneRef.current)
    const next = clampBotsSplitHeight(current + delta, liveSplitHeight, liveHeaderHeight)
    setSplitMetrics({ splitHeight: liveSplitHeight, projectsHeaderHeight: liveHeaderHeight })
    setCustomHeight(next)
    writePersistedBotsHeight(win, next)
  }, [effectiveHeight, handleReset, splitMetrics.splitHeight])

  const handleRestoreBots = useCallback(() => {
    const win = splitRef.current?.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : undefined)
    setBotsHidden(false)
    writePersistedBotsHidden(win, false)
  }, [])

  return createElement('div', {
    ref: splitRef,
    className: 'omx-sidebar-split',
    'data-omnimux-split-custom': effectiveHeight !== null ? '1' : '0',
    ...(botsHidden ? { [BOTS_HIDDEN_ATTR]: 'true' } : {}),
    style: effectiveHeight !== null ? { '--omnimux-sidebar-bots-height': `${effectiveHeight}px` } : undefined,
  },
    createElement('div', { ref: botsPaneRef, className: 'omx-sidebar-bots-pane' }, botsSlot),
    createElement('div', {
      className: 'omx-sidebar-split-handle',
      role: 'separator',
      tabIndex: 0,
      'aria-orientation': 'horizontal',
      'aria-label': resizeLabel,
      title: resizeTooltip,
      'aria-valuemin': SIDEBAR_BOTS_MIN_HEIGHT,
      ...(maxHeight !== undefined ? { 'aria-valuemax': maxHeight } : {}),
      ...(effectiveHeight !== null ? { 'aria-valuenow': effectiveHeight } : {}),
      'data-dragging': dragging ? 'true' : undefined,
      onMouseDown: handleMouseDown,
      onDoubleClick: handleReset,
      onKeyDown: handleKeyDown,
    }),
    createElement('div', { ref: projectsPaneRef, className: 'omx-sidebar-projects-pane' }, projectsSlot),
    botsHidden && createElement('div', { className: 'omx-sidebar-bots-restore-bar' },
      /* exempt-ui01: compact sidebar restore button matches native workspace row geometry with dsw tokens */
      createElement('button', {
        type: 'button',
        className: 'omx-sidebar-bots-restore-btn',
        [BOTS_RESTORE_ATTR]: '1',
        onClick: handleRestoreBots,
      }, restoreBotsLabel),
    ),
  )
}
