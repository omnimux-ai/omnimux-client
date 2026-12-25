/**
 * Workbench Event Bus.
 * Manages listeners and workbench change notifications.
 */

/** @type {Set<() => void>} */
const listeners = new Set()

/**
 * Emit change event to all registered workbench listeners.
 */
export function notifyWorkbenchChange() {
  for (const listener of listeners) {
    try {
      listener()
    } catch (err) {
      console.error('[omnimux-workbench] listener error:', err)
    }
  }
}

/**
 * Subscribe a callback to workbench state changes.
 * @param {() => void} listener
 * @returns {() => void} unregister function
 */
export function subscribeWorkbench(listener) {
  if (typeof listener !== 'function') return () => {}
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Clear all registered listeners (test-only).
 */
export function resetWorkbenchListeners() {
  listeners.clear()
}
