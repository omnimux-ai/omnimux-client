import { useSyncExternalStore } from 'react'

const RIGHTBAR_OPEN_ATTR = 'data-omnimux-rightbar-open'
const RIGHTBAR_FULLSCREEN_ATTR = 'data-omnimux-rightbar-fullscreen'

/**
 * Returns true when the host workbench rightbar is open in non-fullscreen split mode.
 * @param {Document} [doc]
 * @returns {boolean}
 */
export function readHostNonFullscreenSplit(doc = typeof document !== 'undefined' ? document : undefined) {
  const root = doc?.documentElement
  if (!root || typeof root.getAttribute !== 'function') return false
  return (
    root.getAttribute(RIGHTBAR_OPEN_ATTR) === 'true'
    && root.getAttribute(RIGHTBAR_FULLSCREEN_ATTR) !== 'true'
  )
}

const listeners = new Set()
let observer = null
let cachedValue = false

function handleMutation() {
  const next = readHostNonFullscreenSplit()
  if (next === cachedValue) return
  cachedValue = next
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener) {
  listeners.add(listener)
  if (listeners.size === 1) {
    cachedValue = readHostNonFullscreenSplit()
    const root = typeof document !== 'undefined' ? document.documentElement : null
    if (root && typeof MutationObserver === 'function') {
      observer = new MutationObserver(handleMutation)
      observer.observe(root, {
        attributes: true,
        attributeFilter: [RIGHTBAR_OPEN_ATTR, RIGHTBAR_FULLSCREEN_ATTR],
      })
    }
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && observer) {
      observer.disconnect()
      observer = null
    }
  }
}

function getSnapshot() {
  if (listeners.size === 0) return readHostNonFullscreenSplit()
  return cachedValue
}

function getServerSnapshot() {
  return false
}

/**
 * Subscribes to the host rightbar split vs fullscreen state mirrored on `<html>`.
 * @returns {boolean}
 */
export function useHostNonFullscreenSplit() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
