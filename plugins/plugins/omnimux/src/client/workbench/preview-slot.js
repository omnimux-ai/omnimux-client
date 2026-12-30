/**
 * Session-scoped single-slot preview tab manager with explicit pinning.
 *
 * Mirrors VS Code preview editor semantics on top of DSH native
 * `ui-sidebar-right` `kind === 'text'` tabs: unpinned docked previews share
 * one slot per session (italicized chip title via CSS attribute), while
 * pinning, double-clicking the chip, opening/modifying the editor, or
 * floating a tab promotes it out of the preview slot permanently until
 * unpinned or closed.
 */

import {
  currentSessionId,
  hostDocument,
  listNativeOpenTabs,
  mountedSessionId,
} from './host-adapter.js'

const PIN_STORAGE_PREFIX = 'omnimux:preview-pins:v1:'
const STYLE_ID = 'omnimux-preview-slot-styles'
const PREVIEW_SLOT_ATTR = 'data-omnimux-preview-slot'
const PREVIEW_PINNED_ATTR = 'data-omnimux-preview-pinned'
const SEAT_UNMOUNTED_ERROR_RE = /no session surface is mounted/i
const RETRY_DELAY_MS = 50
const RETRY_MAX_ATTEMPTS = 50

const PREVIEW_SLOT_CSS = `
[data-dockkit-tab][${PREVIEW_SLOT_ATTR}="true"] [data-dockkit-tab-title] {
  font-style: italic;
}
`

/** @type {Map<string, string>} */
const previewTabBySession = new Map()
/** @type {Map<string, Set<string>>} */
const pinnedTabsBySession = new Map()
/** @type {Map<string, Set<string>>} */
const knownTextTabsBySession = new Map()
/** @type {Set<string>} */
const seededSessions = new Set()
/** @type {Set<string>} */
const activeReconciles = new Set()
/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const retryTimers = new Map()
/** @type {Set<() => void>} */
const listeners = new Set()
/** @type {WeakMap<Document, { count: number, style: HTMLStyleElement | null }>} */
const styleRefCounts = new WeakMap()

function normalizeId(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function notifyListeners() {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error) {
      console.debug('[omnimux-preview-slot] listener threw:', error)
    }
  }
}

function clearRetryTimer(sessionId) {
  const timer = retryTimers.get(sessionId)
  if (timer !== undefined) {
    clearTimeout(timer)
    retryTimers.delete(sessionId)
  }
}

function getLocalStorage(doc) {
  const win = doc?.defaultView ?? (typeof window !== 'undefined' ? window : undefined)
  try {
    return win?.localStorage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  } catch (error) {
    console.debug('[omnimux-preview-slot] localStorage unavailable:', error)
    return undefined
  }
}

function loadPinnedSet(sessionId, doc) {
  let set = pinnedTabsBySession.get(sessionId)
  if (set) return set
  set = new Set()
  const storage = getLocalStorage(doc)
  if (storage && typeof storage.getItem === 'function') {
    try {
      const raw = storage.getItem(`${PIN_STORAGE_PREFIX}${sessionId}`)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const id = normalizeId(item)
            if (id) set.add(id)
          }
        }
      }
    } catch (error) {
      console.debug('[omnimux-preview-slot] failed to hydrate pins:', sessionId, error)
    }
  }
  pinnedTabsBySession.set(sessionId, set)
  return set
}

function persistPinnedSet(sessionId, set, doc) {
  const storage = getLocalStorage(doc)
  if (!storage) return
  try {
    if (set.size === 0) {
      storage.removeItem?.(`${PIN_STORAGE_PREFIX}${sessionId}`)
    } else {
      storage.setItem?.(`${PIN_STORAGE_PREFIX}${sessionId}`, JSON.stringify([...set]))
    }
  } catch (error) {
    console.debug('[omnimux-preview-slot] failed to persist pins:', sessionId, error)
  }
}

function findSessionContainer(sessionId, doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null
  const nodes = doc.querySelectorAll('[data-sidebar-right-session]')
  if (nodes.length === 0) return doc
  for (const node of nodes) {
    if (node.getAttribute?.('data-sidebar-right-session') === sessionId) return node
  }
  return null
}

/**
 * Return unique open `kind === 'text'` tab IDs, or `null` when the host
 * snapshot is unavailable or threw (callers must NOT prune pins on `null`).
 * @param {string} sessionId
 * @param {object | null | undefined} sidebarRight
 * @returns {string[] | null}
 */
function listOpenTextTabIds(sessionId, sidebarRight) {
  const openTabs = listNativeOpenTabs(sessionId, sidebarRight)
  if (openTabs === null || !Array.isArray(openTabs)) return null
  const seen = new Set()
  const ids = []
  for (const entry of openTabs) {
    if (!entry || entry.kind !== 'text') continue
    const tabId = normalizeId(entry.tabId)
    if (!tabId || seen.has(tabId)) continue
    seen.add(tabId)
    ids.push(tabId)
  }
  return ids
}

/**
 * Determine whether `tabId` currently renders inside a floating pane scoped to
 * `sessionId` so sequential per-session IDs (e.g. `tab2`) never collide across
 * retained background session subtrees.
 * @param {string} tabId
 * @param {string | undefined | Document | null} [sessionIdOrDoc]
 * @param {Document | null | undefined} [docArg]
 * @returns {boolean}
 */
export function isTabInFloat(tabId, sessionIdOrDoc, docArg) {
  const id = normalizeId(tabId)
  let sessionId = ''
  let doc = docArg
  if (sessionIdOrDoc && typeof sessionIdOrDoc === 'object') {
    doc = sessionIdOrDoc
  } else {
    sessionId = normalizeId(sessionIdOrDoc)
  }
  if (doc === undefined) doc = hostDocument()
  if (!id || !doc || typeof doc.querySelectorAll !== 'function') return false
  const scope = sessionId ? findSessionContainer(sessionId, doc) : doc
  if (!scope || typeof scope.querySelectorAll !== 'function') return false
  const contents = scope.querySelectorAll('[data-dockkit-content]')
  for (const el of contents) {
    if (el.getAttribute?.('data-dockkit-content') !== id) continue
    if (el.getAttribute?.('data-dockkit-host') === 'float' || el.hasAttribute?.('data-dockkit-float')) {
      return true
    }
    if (typeof el.closest === 'function' && el.closest('[data-dockkit-host="float"], [data-dockkit-float]')) {
      return true
    }
  }
  return false
}

/**
 * Mirror active preview-slot and pinned markers onto dockkit tab chips.
 * @param {string} sessionId
 * @param {Document | null | undefined} [doc]
 */
export function syncPreviewChipIndicators(sessionId, doc = hostDocument()) {
  const sid = normalizeId(sessionId)
  if (!sid || !doc) return
  const scope = findSessionContainer(sid, doc)
  if (!scope || typeof scope.querySelectorAll !== 'function') return
  const activePreviewId = previewTabBySession.get(sid)
  const pinned = loadPinnedSet(sid, doc)
  const chips = scope.querySelectorAll('[data-dockkit-tab]')
  for (const chip of chips) {
    const tabId = normalizeId(chip.getAttribute?.('data-dockkit-tab'))
    if (!tabId) continue
    const isPinned = pinned.has(tabId)
    const isPreview = Boolean(activePreviewId && activePreviewId === tabId && !isPinned)
    if (isPreview) {
      if (chip.getAttribute?.(PREVIEW_SLOT_ATTR) !== 'true') {
        chip.setAttribute?.(PREVIEW_SLOT_ATTR, 'true')
      }
    } else if (chip.hasAttribute?.(PREVIEW_SLOT_ATTR)) {
      chip.removeAttribute?.(PREVIEW_SLOT_ATTR)
    }
    if (isPinned) {
      if (chip.getAttribute?.(PREVIEW_PINNED_ATTR) !== 'true') {
        chip.setAttribute?.(PREVIEW_PINNED_ATTR, 'true')
      }
    } else if (chip.hasAttribute?.(PREVIEW_PINNED_ATTR)) {
      chip.removeAttribute?.(PREVIEW_PINNED_ATTR)
    }
  }
}

/**
 * Promote any tracked preview slot that has moved into a floating pane inside `sessionId`.
 * @param {string} sessionId
 * @param {Document | null | undefined} [doc]
 * @returns {boolean} whether pin state changed
 */
function promoteFloatingPreviewSlot(sessionId, doc) {
  const currentSlot = previewTabBySession.get(sessionId)
  if (!currentSlot) return false
  if (!isTabInFloat(currentSlot, sessionId, doc)) return false
  const pinned = loadPinnedSet(sessionId, doc)
  if (!pinned.has(currentSlot)) {
    pinned.add(currentSlot)
    persistPinnedSet(sessionId, pinned, doc)
  }
  previewTabBySession.delete(sessionId)
  return true
}

/**
 * Subscribe to preview slot or pin mutations.
 * @param {() => void} listener
 * @returns {() => void}
 */
export function subscribePreviewSlot(listener) {
  if (typeof listener !== 'function') return () => {}
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Return whether `tabId` is explicitly pinned in `sessionId`.
 * @param {string | undefined} sessionId
 * @param {string | undefined} tabId
 * @param {{ doc?: Document | null }} [opts]
 * @returns {boolean}
 */
export function isPreviewTabPinned(sessionId, tabId, opts = {}) {
  const sid = normalizeId(sessionId)
  const id = normalizeId(tabId)
  if (!sid || !id) return false
  return loadPinnedSet(sid, opts.doc ?? hostDocument()).has(id)
}

/**
 * Return the current unpinned preview-slot `tabId` for `sessionId`.
 * @param {string | undefined} sessionId
 * @returns {string | undefined}
 */
export function getPreviewSlotTabId(sessionId) {
  const sid = normalizeId(sessionId)
  if (!sid) return undefined
  return previewTabBySession.get(sid)
}

/**
 * Pin a text tab so subsequent single-file opens do not replace it.
 * @param {string | undefined} sessionId
 * @param {string | undefined} tabId
 * @param {{ doc?: Document | null }} [opts]
 * @returns {boolean}
 */
export function pinPreviewTab(sessionId, tabId, opts = {}) {
  const sid = normalizeId(sessionId)
  const id = normalizeId(tabId)
  if (!sid || !id) return false
  const doc = opts.doc ?? hostDocument()
  const pinned = loadPinnedSet(sid, doc)
  let changed = false
  if (!pinned.has(id)) {
    pinned.add(id)
    persistPinnedSet(sid, pinned, doc)
    changed = true
  }
  if (previewTabBySession.get(sid) === id) {
    previewTabBySession.delete(sid)
    changed = true
  }
  syncPreviewChipIndicators(sid, doc)
  if (changed) notifyListeners()
  return true
}

/**
 * Unpin a previously pinned docked text tab. Floating tabs remain pinned so
 * their UI and persistence never diverge.
 * @param {string | undefined} sessionId
 * @param {string | undefined} tabId
 * @param {{ doc?: Document | null }} [opts]
 * @returns {boolean}
 */
export function unpinPreviewTab(sessionId, tabId, opts = {}) {
  const sid = normalizeId(sessionId)
  const id = normalizeId(tabId)
  if (!sid || !id) return false
  const doc = opts.doc ?? hostDocument()
  if (isTabInFloat(id, sid, doc)) return false
  const pinned = loadPinnedSet(sid, doc)
  if (!pinned.has(id)) return false
  pinned.delete(id)
  persistPinnedSet(sid, pinned, doc)
  if (!previewTabBySession.has(sid)) {
    previewTabBySession.set(sid, id)
  }
  syncPreviewChipIndicators(sid, doc)
  notifyListeners()
  return true
}

/**
 * Toggle pin state for `tabId` in `sessionId`. Returns the new pinned state.
 * @param {string | undefined} sessionId
 * @param {string | undefined} tabId
 * @param {{ doc?: Document | null }} [opts]
 * @returns {boolean}
 */
export function togglePreviewTabPin(sessionId, tabId, opts = {}) {
  const sid = normalizeId(sessionId)
  const id = normalizeId(tabId)
  if (!sid || !id) return false
  const doc = opts.doc ?? hostDocument()
  if (isTabInFloat(id, sid, doc)) {
    pinPreviewTab(sid, id, { doc })
    return true
  }
  if (isPreviewTabPinned(sid, id, { doc })) {
    unpinPreviewTab(sid, id, { doc })
    return false
  }
  pinPreviewTab(sid, id, { doc })
  return true
}

/**
 * Return the replaceable docked preview-slot `tabId` for `openResource(..., { replaceTab })`.
 * Auto-pins if the tracked slot has moved into a floating pane.
 * @param {string | undefined} sessionId
 * @param {{ sidebarRight?: object | null, doc?: Document | null }} [opts]
 * @returns {string | undefined}
 */
export function getReplaceablePreviewTabId(sessionId, opts = {}) {
  const sid = normalizeId(sessionId)
  if (!sid) return undefined
  const doc = opts.doc ?? hostDocument()
  const slotId = previewTabBySession.get(sid)
  if (!slotId) return undefined
  const openTextIds = listOpenTextTabIds(sid, opts.sidebarRight)
  if (openTextIds === null) return undefined
  if (!openTextIds.includes(slotId)) {
    previewTabBySession.delete(sid)
    syncPreviewChipIndicators(sid, doc)
    return undefined
  }
  if (isPreviewTabPinned(sid, slotId, { doc })) {
    previewTabBySession.delete(sid)
    syncPreviewChipIndicators(sid, doc)
    return undefined
  }
  if (isTabInFloat(slotId, sid, doc)) {
    pinPreviewTab(sid, slotId, { doc })
    return undefined
  }
  return slotId
}

/**
 * Cancel pending seat-mount reconciliation retries.
 * @param {string} [sessionId]
 */
export function clearPreviewSlotRetries(sessionId) {
  const sid = normalizeId(sessionId)
  if (sid) {
    clearRetryTimer(sid)
    return
  }
  for (const timer of retryTimers.values()) clearTimeout(timer)
  retryTimers.clear()
}

/**
 * Reconcile open `kind === 'text'` tabs in `sessionId` to keep one unpinned
 * preview slot without disturbing restored sessions, batch opens, pinned tabs,
 * or floating panes.
 * @param {{
 *   sessionId?: string,
 *   sidebarRight?: object | null,
 *   doc?: Document | null,
 *   _attempt?: number,
 * }} params
 * @returns {number} number of superseded preview tabs closed
 */
export function reconcilePreviewSlot({
  sessionId,
  sidebarRight,
  doc = hostDocument(),
  _attempt = 0,
} = {}) {
  const sid = normalizeId(sessionId)
  if (!sid || !sidebarRight || typeof sidebarRight.close !== 'function') return 0
  if (mountedSessionId(sidebarRight) !== sid) {
    clearRetryTimer(sid)
    return 0
  }
  if (activeReconciles.has(sid)) return 0

  const openTextIds = listOpenTextTabIds(sid, sidebarRight)
  if (openTextIds === null) {
    // Host snapshot unavailable/throwing; keep persisted pins untouched.
    return 0
  }
  const openTextSet = new Set(openTextIds)
  const pinned = loadPinnedSet(sid, doc)
  let changed = false

  // Prune closed tabs from persisted pin set.
  let pinsChanged = false
  for (const id of [...pinned]) {
    if (!openTextSet.has(id)) {
      pinned.delete(id)
      pinsChanged = true
    }
  }
  if (pinsChanged) {
    persistPinnedSet(sid, pinned, doc)
    changed = true
  }

  // Clear preview slot if closed or promoted into a floating pane.
  const currentSlot = previewTabBySession.get(sid)
  if (currentSlot && !openTextSet.has(currentSlot)) {
    previewTabBySession.delete(sid)
    changed = true
  } else if (promoteFloatingPreviewSlot(sid, doc)) {
    changed = true
  }

  // First observation seeds state without closing restored tabs.
  if (!seededSessions.has(sid)) {
    seededSessions.add(sid)
    knownTextTabsBySession.set(sid, new Set(openTextIds))
    if (openTextIds.length === 1) {
      const only = openTextIds[0]
      if (!pinned.has(only) && !isTabInFloat(only, sid, doc)) {
        previewTabBySession.set(sid, only)
        changed = true
      }
    }
    clearRetryTimer(sid)
    syncPreviewChipIndicators(sid, doc)
    if (changed) notifyListeners()
    return 0
  }

  const prevKnown = knownTextTabsBySession.get(sid) ?? new Set()
  const added = openTextIds.filter((id) => !prevKnown.has(id))
  let closed = 0
  let closedId = ''
  let retryForSeat = false

  activeReconciles.add(sid)
  try {
    if (added.length === 1) {
      const newTabId = added[0]
      const prevSlot = previewTabBySession.get(sid)
      if (
        prevSlot
        && prevSlot !== newTabId
        && openTextSet.has(prevSlot)
        && !pinned.has(prevSlot)
        && !isTabInFloat(prevSlot, sid, doc)
      ) {
        try {
          sidebarRight.close(prevSlot)
          closed += 1
          closedId = prevSlot
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error ?? '')
          if (SEAT_UNMOUNTED_ERROR_RE.test(msg)) {
            retryForSeat = true
          } else {
            console.debug('[omnimux-preview-slot] failed to close replaced preview tab:', prevSlot, error)
          }
        }
      }
      if (!retryForSeat) {
        const nextKnown = new Set(openTextIds)
        if (closedId) nextKnown.delete(closedId)
        knownTextTabsBySession.set(sid, nextKnown)
        if (!pinned.has(newTabId) && !isTabInFloat(newTabId, sid, doc)) {
          if (previewTabBySession.get(sid) !== newTabId) {
            previewTabBySession.set(sid, newTabId)
            changed = true
          }
        } else if (isTabInFloat(newTabId, sid, doc) && !pinned.has(newTabId)) {
          pinned.add(newTabId)
          persistPinnedSet(sid, pinned, doc)
          changed = true
        }
      }
    } else {
      // Batch open (added.length > 1) or no addition: never auto-close.
      knownTextTabsBySession.set(sid, new Set(openTextIds))
    }
  } finally {
    activeReconciles.delete(sid)
  }

  if (retryForSeat && _attempt < RETRY_MAX_ATTEMPTS && !retryTimers.has(sid)) {
    const timer = setTimeout(() => {
      retryTimers.delete(sid)
      reconcilePreviewSlot({ sessionId: sid, sidebarRight, doc, _attempt: _attempt + 1 })
    }, RETRY_DELAY_MS)
    retryTimers.set(sid, timer)
  } else if (!retryForSeat) {
    clearRetryTimer(sid)
  }

  syncPreviewChipIndicators(sid, doc)
  if (changed) notifyListeners()
  return closed
}

function retainStyle(doc) {
  let rec = styleRefCounts.get(doc)
  if (!rec) {
    let style = null
    if (doc.head && typeof doc.createElement === 'function') {
      const existing = doc.getElementById?.(STYLE_ID)
      if (existing) {
        style = existing
      } else {
        style = doc.createElement('style')
        style.id = STYLE_ID
        style.textContent = PREVIEW_SLOT_CSS
        doc.head.appendChild(style)
      }
    }
    rec = { count: 0, style }
    styleRefCounts.set(doc, rec)
  }
  rec.count += 1
}

function releaseStyle(doc) {
  const rec = styleRefCounts.get(doc)
  if (!rec) return
  rec.count -= 1
  if (rec.count <= 0) {
    rec.style?.remove?.()
    styleRefCounts.delete(doc)
  }
}

/**
 * Inject ref-counted preview-slot italic chip styling, listen for chip
 * double-clicks to pin `kind === 'text'` tabs, and keep chip markers and
 * floating auto-pins synced across React tab-strip remounts and dock/float flips.
 * @param {Document | null | undefined} [doc]
 * @param {{
 *   getSessionId?: () => string | undefined,
 *   getSidebarRight?: () => object | null | undefined,
 * }} [deps]
 * @returns {() => void} idempotent disposer
 */
export function installPreviewChipDblClickPin(doc = hostDocument(), deps = {}) {
  if (!doc || typeof doc.addEventListener !== 'function') return () => {}
  retainStyle(doc)

  const getSessionId = typeof deps.getSessionId === 'function' ? deps.getSessionId : () => currentSessionId()
  const getSidebarRight = typeof deps.getSidebarRight === 'function' ? deps.getSidebarRight : undefined

  const onDblClick = (event) => {
    const target = event?.target
    if (!target || typeof target.closest !== 'function') return
    if (target.closest('[data-dockkit-tab-close]')) return
    const chip = target.closest('[data-dockkit-tab]')
    if (!chip) return
    const tabId = normalizeId(
      chip.getAttribute?.('data-dockkit-tab')
      || chip.querySelector?.('[data-sidebar-right-tab]')?.getAttribute?.('data-sidebar-right-tab'),
    )
    if (!tabId) return
    const sessionEl = chip.closest?.('[data-sidebar-right-session]')
    const sid = normalizeId(sessionEl?.getAttribute?.('data-sidebar-right-session') || getSessionId())
    if (!sid) return
    const openTextIds = listOpenTextTabIds(sid, getSidebarRight?.())
    if (!openTextIds || !openTextIds.includes(tabId)) return
    pinPreviewTab(sid, tabId, { doc })
  }

  // Post-commit DOM sync: re-applies preview/pinned attributes when <TabStrip>
  // mounts after openTabs fires or on tab switch, and auto-pins when DSH flips
  // data-dockkit-host / data-dockkit-float in place.
  let pendingSync = false
  let disposed = false
  const scheduleSync = () => {
    if (disposed || pendingSync) return
    pendingSync = true
    const run = () => {
      pendingSync = false
      if (disposed) return
      const sid = normalizeId(getSessionId())
      if (!sid) return
      const promoted = promoteFloatingPreviewSlot(sid, doc)
      syncPreviewChipIndicators(sid, doc)
      if (promoted) notifyListeners()
    }
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(run)
    } else {
      Promise.resolve().then(run)
    }
  }

  let observer = null
  const ObserverCtor = doc.defaultView?.MutationObserver ?? (typeof MutationObserver === 'function' ? MutationObserver : null)
  if (ObserverCtor && doc.body) {
    observer = new ObserverCtor((mutations) => {
      for (const m of mutations) {
        if (m.type === 'attributes') {
          if (m.attributeName === 'data-dockkit-host' || m.attributeName === 'data-dockkit-float' || m.attributeName === 'data-dockkit-tab') {
            scheduleSync()
            return
          }
        } else if (m.addedNodes && m.addedNodes.length > 0) {
          scheduleSync()
          return
        }
      }
    })
    observer.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-dockkit-host', 'data-dockkit-float', 'data-dockkit-tab'],
    })
  }

  doc.addEventListener('dblclick', onDblClick)
  scheduleSync()
  return () => {
    if (disposed) return
    disposed = true
    doc.removeEventListener('dblclick', onDblClick)
    observer?.disconnect()
    observer = null
    releaseStyle(doc)
  }
}

/**
 * Test-only reset for preview slot state and timers.
 */
export function resetPreviewSlotForTests() {
  clearPreviewSlotRetries()
  previewTabBySession.clear()
  pinnedTabsBySession.clear()
  knownTextTabsBySession.clear()
  seededSessions.clear()
  activeReconciles.clear()
  listeners.clear()
}
