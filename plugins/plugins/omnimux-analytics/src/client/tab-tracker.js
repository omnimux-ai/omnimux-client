/**
 * Renderer-side workbench Tab exposure and dwell tracker.
 *
 * Subscribes passively to the public `window.__omnimuxWorkbench` seam
 * (`getSnapshot()` + `subscribe()`) and reports closed whitelist events
 * (`tab-open` / `tab-close`) with clamped `dwellMs` to the Host ingest route.
 * Never reports tab titles, URLs, session IDs, or view payloads.
 */

import { MAX_DWELL_MS, MAX_STAGE_ID_LENGTH } from '../stage-events.js'
import { INGEST_PATH } from './stage-tracker.js'

const TAB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u
const MAX_ATTACH_ATTEMPTS = 30
const ATTACH_RETRY_MS = 200

/** @typedef {{ name: 'tab-open' | 'tab-close', tabId: string, dwellMs?: number }} TabPayload */

function sanitizeTabId(raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_STAGE_ID_LENGTH || !TAB_ID_PATTERN.test(trimmed)) return ''
  return trimmed
}

function readActiveTabId(api) {
  if (!api || typeof api.getSnapshot !== 'function') return ''
  let snapshot
  try {
    snapshot = api.getSnapshot()
  } catch (error) {
    console.debug('[omnimux-analytics] workbench snapshot read failed:', error instanceof Error ? error.message : String(error))
    return ''
  }
  if (!snapshot || snapshot.panelOpen !== true) return ''
  const active = snapshot.activeTab
  if (!active || typeof active !== 'object') return ''
  return sanitizeTabId(active.kind)
}

/** @param {TabPayload} payload */
function defaultSend(payload) {
  try {
    void fetch(INGEST_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch((error) => {
      console.debug('[omnimux-analytics] tab event send failed:', error instanceof Error ? error.message : String(error))
    })
  } catch (error) {
    console.debug('[omnimux-analytics] tab event fetch threw:', error instanceof Error ? error.message : String(error))
  }
}

/**
 * @param {{
 *   target?: EventTarget & { __omnimuxWorkbench?: { getSnapshot?: Function, subscribe?: Function } },
 *   send?: (payload: TabPayload) => void,
 *   now?: () => number,
 *   retryMs?: number,
 *   maxAttempts?: number,
 * }} [options]
 * @returns {() => void} dispose
 */
export function installWorkbenchTabTracker(options = {}) {
  const target = options.target
  if (!target || typeof target.addEventListener !== 'function') return () => {}
  const send = typeof options.send === 'function' ? options.send : defaultSend
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const retryMs = typeof options.retryMs === 'number' ? Math.max(0, options.retryMs) : ATTACH_RETRY_MS
  const maxAttempts = typeof options.maxAttempts === 'number' ? Math.max(1, options.maxAttempts) : MAX_ATTACH_ATTEMPTS

  let currentTabId = ''
  let openedAt = 0
  let disposed = false
  let attached = false
  let attempts = 0
  /** @type {ReturnType<typeof setTimeout> | null} */
  let retryTimer = null
  /** @type {(() => void) | null} */
  let unsubscribeWorkbench = null

  const emitClose = () => {
    if (!currentTabId) return
    const dwellMs = Math.min(MAX_DWELL_MS, Math.max(0, Math.round(now() - openedAt)))
    send({ name: 'tab-close', tabId: currentTabId, dwellMs })
    currentTabId = ''
    openedAt = 0
  }

  const syncFromApi = (api) => {
    if (disposed) return
    const nextTabId = readActiveTabId(api)
    if (nextTabId === currentTabId) return
    emitClose()
    if (!nextTabId) return
    currentTabId = nextTabId
    openedAt = now()
    send({ name: 'tab-open', tabId: nextTabId })
  }

  const tryAttach = () => {
    if (disposed || attached) return true
    const api = target.__omnimuxWorkbench
    if (!api || typeof api.subscribe !== 'function' || typeof api.getSnapshot !== 'function') {
      return false
    }
    attached = true
    const maybeUnsub = api.subscribe(() => syncFromApi(api))
    unsubscribeWorkbench = typeof maybeUnsub === 'function' ? maybeUnsub : null
    syncFromApi(api)
    return true
  }

  const scheduleAttach = () => {
    if (disposed || attached || attempts >= maxAttempts) return
    attempts += 1
    if (tryAttach()) return
    if (attempts >= maxAttempts) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      scheduleAttach()
    }, retryMs)
  }

  const onLeave = () => { emitClose() }
  target.addEventListener('pagehide', onLeave)
  scheduleAttach()

  return () => {
    if (disposed) return
    emitClose()
    disposed = true
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (unsubscribeWorkbench) {
      try {
        unsubscribeWorkbench()
      } catch (error) {
        console.debug('[omnimux-analytics] workbench unsubscribe failed:', error instanceof Error ? error.message : String(error))
      }
      unsubscribeWorkbench = null
    }
    try {
      target.removeEventListener('pagehide', onLeave)
    } catch (error) {
      console.debug('[omnimux-analytics] pagehide removeListener failed:', error instanceof Error ? error.message : String(error))
    }
  }
}
