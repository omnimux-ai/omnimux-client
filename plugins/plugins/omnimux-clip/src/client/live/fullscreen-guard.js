/**
 * Per-document fullscreen transition guard for active Clip editor seats.
 *
 * macOS native fullscreen Space transitions briefly set `document.visibilityState`
 * to `'hidden'` and fire `visibilitychange`. Without preserving ownership across
 * enter, active hold, and exit transitions, `editor-session` freezes and hides
 * the editor DOM, causing Chromium to exit fullscreen immediately.
 */

export const DEFAULT_FULLSCREEN_TRANSITION_GRACE_MS = 2000

const trackers = new WeakMap()

function getOrCreateTracker(doc) {
  let state = trackers.get(doc)
  if (!state) {
    state = {
      pendingKind: null,
      pendingTarget: null,
      pendingTimer: null,
      holdingEntryId: null,
      exitGraceEntryId: null,
      exitGraceTarget: null,
      sawHiddenDuringExit: false,
      exitTimer: null,
      listeners: new Set(),
    }
    trackers.set(doc, state)
  }
  return state
}

function clearPending(state) {
  if (state.pendingTimer) {
    clearTimeout(state.pendingTimer)
    state.pendingTimer = null
  }
  state.pendingKind = null
  state.pendingTarget = null
}

function clearExitGrace(state) {
  if (state.exitTimer) {
    clearTimeout(state.exitTimer)
    state.exitTimer = null
  }
  state.exitGraceEntryId = null
  state.exitGraceTarget = null
  state.sawHiddenDuringExit = false
}

function notifyListeners(state) {
  for (const listener of [...state.listeners]) {
    listener()
  }
}

function armTimer(ms, onExpire) {
  const timer = setTimeout(onExpire, ms)
  timer?.unref?.()
  return timer
}

function openExitGrace(doc, state, { entryId = null, target = null, graceMs = DEFAULT_FULLSCREEN_TRANSITION_GRACE_MS }) {
  if (entryId) state.exitGraceEntryId = entryId
  if (target) state.exitGraceTarget = target
  if (doc?.visibilityState === 'hidden') {
    state.sawHiddenDuringExit = true
  }
  if (!state.exitTimer) {
    state.exitTimer = armTimer(graceMs, () => {
      clearExitGrace(state)
      notifyListeners(state)
    })
  }
}

/**
 * Subscribe to guard expirations or aborted enter/exit requests for a document.
 *
 * @param {Document | null | undefined} doc
 * @param {() => void} listener
 * @returns {() => void}
 */
export function subscribeClipFullscreenGuard(doc, listener) {
  if (!doc || typeof doc !== 'object' || typeof listener !== 'function') {
    return () => {}
  }
  const state = getOrCreateTracker(doc)
  state.listeners.add(listener)
  return () => {
    state.listeners.delete(listener)
    if (state.listeners.size === 0) {
      disposeClipFullscreenGuard(doc)
    }
  }
}

/**
 * Clear pending timers and remove tracker state for a document.
 *
 * @param {Document | null | undefined} doc
 */
export function disposeClipFullscreenGuard(doc) {
  if (!doc || typeof doc !== 'object') return
  const state = trackers.get(doc)
  if (!state) return
  clearPending(state)
  clearExitGrace(state)
  state.holdingEntryId = null
  state.listeners.clear()
  trackers.delete(doc)
}

/**
 * Record the start of a Clip-initiated fullscreen enter or exit request.
 *
 * @param {'enter' | 'exit'} kind
 * @param {Element | null | undefined} target
 * @param {{ graceMs?: number }} [options]
 * @returns {(succeeded: boolean) => void}
 */
export function beginClipFullscreenTransition(
  kind,
  target,
  { graceMs = DEFAULT_FULLSCREEN_TRANSITION_GRACE_MS } = {},
) {
  const doc = target?.ownerDocument
  if (!doc || typeof doc !== 'object') return () => {}
  const state = getOrCreateTracker(doc)

  if (kind === 'enter') {
    clearPending(state)
    state.pendingKind = 'enter'
    state.pendingTarget = target
    state.pendingTimer = armTimer(graceMs, () => {
      clearPending(state)
      notifyListeners(state)
    })
    return (succeeded) => {
      if (state.pendingKind !== 'enter' || state.pendingTarget !== target) return
      if (!succeeded) {
        clearPending(state)
        notifyListeners(state)
        return
      }
      if (doc.fullscreenElement) {
        clearPending(state)
      }
    }
  }

  if (kind === 'exit') {
    openExitGrace(doc, state, { target, graceMs })
    return (succeeded) => {
      if (!succeeded && state.exitGraceTarget === target && doc.fullscreenElement) {
        clearExitGrace(state)
        notifyListeners(state)
      }
    }
  }

  return () => {}
}

/**
 * Reconcile fullscreen ownership and exit-grace lifecycle against live document state.
 *
 * @param {Document | null | undefined} doc
 * @param {{ findOwnerEntryId?: (node: Element) => string | null, graceMs?: number }} [options]
 */
export function syncClipFullscreenState(
  doc,
  { findOwnerEntryId, hasEntryId, graceMs = DEFAULT_FULLSCREEN_TRANSITION_GRACE_MS } = {},
) {
  if (!doc || typeof doc !== 'object') return
  const state = trackers.get(doc)
  const fsEl = doc.fullscreenElement ?? null
  const ownerEntryId = fsEl && typeof findOwnerEntryId === 'function' ? findOwnerEntryId(fsEl) : null

  if (!state && !ownerEntryId) return
  const tracker = state ?? getOrCreateTracker(doc)

  if (ownerEntryId) {
    tracker.holdingEntryId = ownerEntryId
    clearPending(tracker)
    clearExitGrace(tracker)
    return
  }

  if (tracker.holdingEntryId && (!fsEl || !hasEntryId || hasEntryId(tracker.holdingEntryId))) {
    const previousOwnerId = tracker.holdingEntryId
    tracker.holdingEntryId = null
    if (!fsEl) {
      openExitGrace(doc, tracker, { entryId: previousOwnerId, graceMs })
    }
  }

  if (tracker.exitGraceEntryId || tracker.exitGraceTarget) {
    if (doc.visibilityState === 'hidden') {
      tracker.sawHiddenDuringExit = true
    } else if (doc.visibilityState === 'visible' && tracker.sawHiddenDuringExit) {
      clearExitGrace(tracker)
    }
  }
}

/**
 * Return true when a matched Clip editor entry should stay active while the
 * document is temporarily hidden by a fullscreen Space transition.
 *
 * @param {Document | null | undefined} doc
 * @param {{ id?: string, containsNode?: (node: Node) => boolean } | null | undefined} entry
 * @returns {boolean}
 */
export function isClipEntryFullscreenPreserved(doc, entry) {
  if (!doc || typeof doc !== 'object' || !entry) return false
  const fsEl = doc.fullscreenElement ?? null
  if (fsEl && entry.containsNode?.(fsEl)) return true
  const state = trackers.get(doc)
  if (!state) return false
  if (state.pendingKind === 'enter' && state.pendingTarget && entry.containsNode?.(state.pendingTarget)) {
    return true
  }
  if (state.exitGraceEntryId || state.exitGraceTarget) {
    if (state.exitGraceEntryId && state.exitGraceEntryId === entry.id) return true
    if (state.exitGraceTarget && entry.containsNode?.(state.exitGraceTarget)) return true
  }
  return false
}
