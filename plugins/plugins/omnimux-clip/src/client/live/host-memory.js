import { setMediaMemoryBudgetFromSystemMemory } from '../openreel/core/device/media-memory-budget.ts'
import { requestClip } from './persistence.js'

let hydratedPromise = null
let hydratedSystemMemoryBytes = null

/**
 * Fetches host physical RAM once from Clip Host `/health` and feeds it into the
 * media memory budget and memory governor. Keeps the default fallback on offline
 * or malformed responses without throwing unhandled rejections.
 */
export function hydrateHostSystemMemory({
  request = requestClip,
  apply = setMediaMemoryBudgetFromSystemMemory,
  force = false,
} = {}) {
  if (!force && hydratedPromise) return hydratedPromise
  const job = Promise.resolve()
    .then(() => request('/health'))
    .then((res) => {
      const bytes = res?.systemMemoryBytes
      if (typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0) {
        hydratedSystemMemoryBytes = bytes
        apply(bytes)
        return { applied: true, systemMemoryBytes: bytes }
      }
      if (!force && hydratedPromise === job) hydratedPromise = null
      return { applied: false, systemMemoryBytes: null }
    })
    .catch((error) => {
      if (!force && hydratedPromise === job) hydratedPromise = null
      console.debug('[Clip] Host memory probe unavailable:', error?.code ?? error?.message ?? error)
      return { applied: false, systemMemoryBytes: null }
    })
  if (!force) hydratedPromise = job
  return job
}

export function getHydratedSystemMemoryBytes() {
  return hydratedSystemMemoryBytes
}

export function resetHostSystemMemoryCacheForTest() {
  hydratedPromise = null
  hydratedSystemMemoryBytes = null
}
