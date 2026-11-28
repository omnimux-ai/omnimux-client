/**
 * A counting semaphore used as the ffmpeg concurrency gate.
 *
 * `createSemaphore(max)` → `acquire(fn)`: runs at most `max` callbacks
 * concurrently; the rest queue FIFO. `max < 1` is treated as 1.
 *
 * @param {number} max
 * @returns {(fn: () => Promise<unknown> | unknown) => Promise<unknown>}
 */
export function createSemaphore(max) {
  const limit = Math.max(1, Number(max) || 1)
  let active = 0
  /** @type {Array<{ resolve: () => void, cleanup: () => void }>} */
  const waiters = []
  const pump = () => {
    while (active < limit && waiters.length > 0) {
      const next = waiters.shift()
      active += 1
      next.cleanup()
      next.resolve()
    }
  }
  return function acquire(fn, signal = null) {
    if (signal?.aborted) {
      return Promise.reject(new Error('aborted'))
    }
    if (active >= limit) {
      return new Promise((resolve, reject) => {
        const entry = { resolve, cleanup: () => {} }
        const onAbort = () => {
          const idx = waiters.indexOf(entry)
          if (idx !== -1) waiters.splice(idx, 1)
          entry.cleanup()
          reject(new Error('aborted'))
        }
        if (typeof signal?.addEventListener === 'function') {
          signal.addEventListener('abort', onAbort, { once: true })
          entry.cleanup = () => {
            if (typeof signal.removeEventListener === 'function') {
              signal.removeEventListener('abort', onAbort)
            }
          }
        }
        waiters.push(entry)
        pump()
      }).then(() => runWithSlot(fn, signal))
    }
    active += 1
    return runWithSlot(fn, signal)
  }
  function runWithSlot(fn, signal) {
    return Promise.resolve()
      .then(() => {
        if (signal?.aborted) {
          throw new Error('aborted')
        }
        return fn()
      })
      .finally(() => {
        active -= 1
        pump()
      })
  }
}