/**
 * Session-wide singleton reconciler for OmniMux workbench tabs.
 *
 * DSH `ui-sidebar-right` deduplicates page tabs per pane, so splits or floats
 * can hold duplicate copies of a single-page OmniMux tab within one session.
 * This module enforces at most one occurrence per singleton OmniMux kind in the
 * currently mounted session without touching DSH built-in or multi-instance kinds.
 */

import {
  isSessionSingletonKind,
  listNativeOpenTabs,
  mountedSessionId,
} from './host-adapter.js'

export { isSessionSingletonKind }

const SEAT_UNMOUNTED_ERROR_RE = /no session surface is mounted/i
const RETRY_DELAY_MS = 50
const RETRY_MAX_ATTEMPTS = 50

const activeReconciles = new Set()
/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const retryTimers = new Map()

function clearRetryTimer(sessionId) {
  const timer = retryTimers.get(sessionId)
  if (timer !== undefined) {
    clearTimeout(timer)
    retryTimers.delete(sessionId)
  }
}

/**
 * Cancel pending seat-mount reconciliation retry timers.
 * @param {string} [sessionId]
 */
export function clearSessionSingletonRetries(sessionId) {
  if (typeof sessionId === 'string' && sessionId) {
    clearRetryTimer(sessionId.trim())
    return
  }
  for (const timer of retryTimers.values()) clearTimeout(timer)
  retryTimers.clear()
}

/**
 * Close duplicate occurrences of single-page OmniMux tabs in `sessionId`.
 * Prefers keeping the currently active tab when it belongs to the duplicate group,
 * otherwise keeps the first entry in `openTabs`. Schedules bounded retries when
 * DSH throws `no session surface is mounted` prior to React `adopt()`.
 *
 * @param {{
 *   sessionId?: string,
 *   sidebarRight?: {
 *     openTabs?: { getSnapshot?: () => unknown[] },
 *     active?: () => { id?: string, kind?: string } | undefined,
 *     close?: (tabId: string) => void,
 *     mounted?: { getSnapshot?: () => string | undefined },
 *   } | null,
 *   sidebarRightTabs?: { get?: (kind: string) => { id?: string, multiple?: boolean } | undefined } | null,
 *   getSidebarRightTabs?: () => ({ get?: (kind: string) => { id?: string, multiple?: boolean } | undefined } | null | undefined),
 *   _attempt?: number,
 * }} params
 * @returns {number} number of duplicate tabs closed
 */
export function reconcileSessionSingletonTabs({
  sessionId,
  sidebarRight,
  sidebarRightTabs,
  getSidebarRightTabs,
  _attempt = 0,
} = {}) {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!sid || !sidebarRight || typeof sidebarRight.close !== 'function') return 0
  if (mountedSessionId(sidebarRight) !== sid) {
    clearRetryTimer(sid)
    return 0
  }
  if (activeReconciles.has(sid)) return 0

  const resolvedTabs = typeof getSidebarRightTabs === 'function'
    ? (getSidebarRightTabs() ?? sidebarRightTabs)
    : sidebarRightTabs
  const openTabs = listNativeOpenTabs(sid, sidebarRight)
  if (!Array.isArray(openTabs) || openTabs.length < 2) {
    clearRetryTimer(sid)
    return 0
  }

  const byKind = new Map()
  for (const entry of openTabs) {
    if (!entry || typeof entry.kind !== 'string' || !entry.tabId) continue
    let group = byKind.get(entry.kind)
    if (!group) {
      group = []
      byKind.set(entry.kind, group)
    }
    group.push(entry)
  }

  let activeId
  try {
    activeId = typeof sidebarRight.active === 'function' ? sidebarRight.active()?.id : undefined
  } catch (error) {
    console.debug('[omnimux-session-singleton] sidebarRight.active read failed:', error)
    activeId = undefined
  }

  let closed = 0
  let retryForSeat = false
  activeReconciles.add(sid)
  try {
    for (const [kind, entries] of byKind) {
      if (entries.length < 2) continue
      if (!isSessionSingletonKind(kind, resolvedTabs)) continue
      const keepEntry = (activeId && entries.find((entry) => entry.tabId === activeId)) || entries[0]
      for (const entry of entries) {
        if (entry.tabId === keepEntry.tabId) continue
        try {
          sidebarRight.close(entry.tabId)
          closed += 1
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error ?? '')
          if (SEAT_UNMOUNTED_ERROR_RE.test(msg)) {
            retryForSeat = true
            break
          }
          console.debug('[omnimux-session-singleton] failed to close duplicate tab:', kind, entry.tabId, error)
        }
      }
      if (retryForSeat) break
    }
  } finally {
    activeReconciles.delete(sid)
  }

  if (retryForSeat && _attempt < RETRY_MAX_ATTEMPTS && !retryTimers.has(sid)) {
    // DSH mounted.subscribe and SidebarTabInventory fire before adopt(sessionId, store);
    // retry until the session store is adopted so persisted duplicates are still reconciled.
    const timer = setTimeout(() => {
      retryTimers.delete(sid)
      reconcileSessionSingletonTabs({
        sessionId: sid,
        sidebarRight,
        sidebarRightTabs: resolvedTabs,
        getSidebarRightTabs,
        _attempt: _attempt + 1,
      })
    }, RETRY_DELAY_MS)
    retryTimers.set(sid, timer)
  } else if (!retryForSeat) {
    clearRetryTimer(sid)
  }
  return closed
}
