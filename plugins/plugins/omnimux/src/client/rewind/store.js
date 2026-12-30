/**
 * Lightweight client singleton store and navigation helper for session rewind.
 */

export const REWIND_STORE_KEY = Symbol.for('omnimux.sessionRewind.store')
export const SESSION_CANVAS_OVERRIDE_PREFIX = 'omnimux:session-canvas-override:'

/**
 * Create a fresh rewind dialog state store.
 */
export function createRewindStore() {
  let state = { request: null }
  const listeners = new Set()

  function notify() {
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        console.warn('[SessionRewindStore] listener error:', error)
      }
    }
  }

  return {
    getSnapshot() {
      return state
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    open({ sessionId, messageId }) {
      const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
      const mid = typeof messageId === 'string' ? messageId.trim() : ''
      if (!sid || !mid) return
      state = { request: { sessionId: sid, messageId: mid } }
      notify()
    },
    close() {
      if (!state.request) return
      state = { request: null }
      notify()
    },
  }
}

export function getGlobalRewindStore() {
  if (!globalThis[REWIND_STORE_KEY]) {
    globalThis[REWIND_STORE_KEY] = createRewindStore()
  }
  return globalThis[REWIND_STORE_KEY]
}

/**
 * Navigate to the rewound child session, carry over any restored canvas mapping,
 * and queue the original user text back into the child session composer.
 *
 * @param {{
 *   childSessionId: string,
 *   returnedText?: string,
 *   inheritedWorkspaceId?: string,
 *   openSession?: (sessionId: string) => unknown,
 *   storage?: { setItem: (k: string, v: string) => void } | null,
 *   sessionPrefill?: { queueSessionPrefill?: Function } | null,
 * }} params
 */
export function navigateToRewoundSession({
  childSessionId,
  returnedText = '',
  inheritedWorkspaceId,
  openSession,
  storage = typeof window !== 'undefined' ? window.localStorage : null,
  sessionPrefill = typeof window !== 'undefined' ? window.__omnimuxSessionPrefill : null,
}) {
  const targetId = typeof childSessionId === 'string' ? childSessionId.trim() : ''
  if (!targetId) return

  if (inheritedWorkspaceId && storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(`${SESSION_CANVAS_OVERRIDE_PREFIX}${targetId}`, String(inheritedWorkspaceId))
    } catch (error) {
      console.debug('[SessionRewind] canvas override persist skipped:', error)
    }
  }

  const prompt = typeof returnedText === 'string' ? returnedText : ''
  if (prompt && typeof sessionPrefill?.queueSessionPrefill === 'function') {
    void Promise.resolve(sessionPrefill.queueSessionPrefill({
      targetSessionId: targetId,
      prompt,
      mode: 'replace',
      attach: () => ({ ok: true }),
    })).catch((error) => {
      console.debug('[SessionRewind] session prefill skipped:', error)
    })
  }

  if (typeof openSession === 'function') {
    void openSession(targetId)
  }
}
