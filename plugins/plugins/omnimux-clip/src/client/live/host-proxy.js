import { CLIP_API_PREFIX } from '../host/projectApi.js'

const CAPABILITIES_TIMEOUT_MS = 8_000
const DEFAULT_PROXY_TIMEOUT_MS = 190_000

const listeners = new Set()
let capabilityPromise = null
let statusSnapshot = {
  status: 'unknown',
  runtimeHint: null,
}

function setStatus(next) {
  const normalized = {
    status: next.status,
    runtimeHint: typeof next.runtimeHint === 'string' && next.runtimeHint.trim() ? next.runtimeHint.trim() : null,
  }
  if (statusSnapshot.status === normalized.status && statusSnapshot.runtimeHint === normalized.runtimeHint) {
    return statusSnapshot
  }
  statusSnapshot = normalized
  for (const listener of [...listeners]) {
    try {
      listener(statusSnapshot)
    } catch (error) {
      console.debug('[Clip] Host proxy listener failed:', error?.message ?? error)
    }
  }
  return statusSnapshot
}

export function getHostProxyStatus() {
  return statusSnapshot
}

export function subscribeHostProxyStatus(listener) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function defaultSameOriginFetch(url, init) {
  const events = globalThis.__omnimuxHubEvents
  const windowId = events?.getWindowId?.()
  if (windowId && typeof events?.windowFetch === 'function') {
    return events.windowFetch(url, init, windowId)
  }
  return fetch(url, init)
}

function combineSignals(signal, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
}

async function readErrorPayload(response) {
  const contentType = response.headers?.get?.('content-type') ?? ''
  if (!contentType.includes('application/json')) return null
  return response.json().catch(() => null)
}

function isAbortError(error, signal) {
  return Boolean(signal?.aborted || error?.name === 'AbortError')
}

/**
 * Probes whether the authenticated Clip Host provides local FFmpeg proxy transcoding.
 * Caches resolved `'available'` and `'ffmpeg-missing'` states; retries on transient offline errors.
 */
export function probeHostProxyCapabilities({ fetcher, force = false } = {}) {
  if (!force && capabilityPromise) return capabilityPromise
  const runFetch = fetcher ?? defaultSameOriginFetch
  const job = Promise.resolve()
    .then(() => runFetch(`${CLIP_API_PREFIX}/media/proxy/capabilities`, {
      method: 'GET',
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(CAPABILITIES_TIMEOUT_MS),
    }))
    .then(async (response) => {
      if (!response.ok) {
        if (!force && capabilityPromise === job) capabilityPromise = null
        setStatus({ status: 'offline', runtimeHint: null })
        return statusSnapshot
      }
      const data = await response.json().catch(() => null)
      if (!data || typeof data.available !== 'boolean') {
        if (!force && capabilityPromise === job) capabilityPromise = null
        setStatus({ status: 'offline', runtimeHint: null })
        return statusSnapshot
      }
      if (data.available) {
        return setStatus({ status: 'available', runtimeHint: null })
      }
      return setStatus({ status: 'ffmpeg-missing', runtimeHint: data.runtimeHint ?? null })
    })
    .catch((error) => {
      if (!force && capabilityPromise === job) capabilityPromise = null
      console.debug('[Clip] Host proxy capability probe unavailable:', error?.code ?? error?.message ?? error)
      setStatus({ status: 'offline', runtimeHint: null })
      return statusSnapshot
    })
  if (!force) capabilityPromise = job
  return job
}

function parseProxySuccessHeaders(response) {
  const width = Number(response.headers?.get?.('x-clip-proxy-width')) || 0
  const height = Number(response.headers?.get?.('x-clip-proxy-height')) || 0
  const cached = response.headers?.get?.('x-clip-proxy-cached') === '1'
  const sha256 = response.headers?.get?.('x-content-sha256') ?? undefined
  return { width, height, cached, sha256 }
}

/**
 * Requests a transcoded H.264 MP4 preview proxy from the Clip Host.
 * Tries the authorized project media route first (zero upload for persisted media),
 * then falls back to raw octet-stream upload when `file` is provided and `!cacheOnly`.
 */
export async function requestHostProxy({
  projectId,
  mediaId,
  file,
  preset = 'medium',
  force = false,
  cacheOnly = false,
  signal,
  timeoutMs = DEFAULT_PROXY_TIMEOUT_MS,
  fetcher,
} = {}) {
  const runFetch = fetcher ?? defaultSameOriginFetch
  const query = new URLSearchParams({ preset })
  if (force) query.set('force', '1')
  if (cacheOnly) query.set('cacheOnly', '1')

  const handleProxyResponse = async (response, allowFallbackToUpload) => {
    if (response.ok) {
      const contentType = String(response.headers?.get?.('content-type') ?? '').toLowerCase()
      const blob = await response.blob()
      if (!contentType.includes('video/mp4') || !blob.size) {
        throw new Error('Preview could not play this proxy. Using the original.')
      }
      setStatus({ status: 'available', runtimeHint: null })
      return {
        status: 'ok',
        blob,
        ...parseProxySuccessHeaders(response),
      }
    }
    const payload = await readErrorPayload(response)
    const code = payload?.code ?? payload?.error?.code ?? payload?.error
    const message = payload?.message ?? payload?.error?.message
    const runtimeHint = payload?.details?.runtimeHint ?? null

    if (response.status === 503 && code === 'ffmpeg-missing') {
      setStatus({ status: 'ffmpeg-missing', runtimeHint })
      return {
        status: 'ffmpeg-missing',
        message: message || 'Local FFmpeg is unavailable. Configure FFmpeg in Settings or install FFmpeg to create proxies.',
        runtimeHint,
      }
    }
    if (
      allowFallbackToUpload
      && (
        (response.status === 404 && ['not-found', 'media-not-found', 'project-not-materialized', 'proxy-not-cached'].includes(code))
        || (response.status === 409 && code === 'media-version-mismatch')
      )
    ) {
      return cacheOnly ? { status: 'not-cached' } : { status: 'try-upload' }
    }
    if (cacheOnly && response.status === 404) {
      return { status: 'not-cached' }
    }
    if (response.status === 401 || response.status === 403 || response.status === 502 || response.status === 504) {
      return { status: 'offline' }
    }
    throw new Error(message || 'Could not create a preview proxy.')
  }

  if (projectId && mediaId) {
    try {
      const response = await runFetch(
        `${CLIP_API_PREFIX}/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}/proxy?${query.toString()}`,
        {
          method: 'POST',
          credentials: 'same-origin',
          mode: 'same-origin',
          redirect: 'error',
          cache: 'no-store',
          signal: combineSignals(signal, timeoutMs),
        },
      )
      const outcome = await handleProxyResponse(response, true)
      if (outcome.status !== 'try-upload') return outcome
    } catch (error) {
      if (isAbortError(error, signal)) throw error
      if (error instanceof TypeError || error?.name === 'TimeoutError') {
        return { status: 'offline' }
      }
      throw error
    }
  }

  if (cacheOnly) return { status: 'not-cached' }
  if (!file) return { status: 'offline' }

  const uploadQuery = new URLSearchParams({ preset })
  if (force) uploadQuery.set('force', '1')
  const fileName = typeof file?.name === 'string' && file.name ? file.name : undefined
  try {
    const response = await runFetch(`${CLIP_API_PREFIX}/media/proxy?${uploadQuery.toString()}`, {
      method: 'POST',
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/octet-stream',
        ...(fileName ? { 'x-clip-media-name': encodeURIComponent(fileName) } : {}),
        ...(file?.type ? { 'x-clip-media-mime': file.type } : {}),
      },
      body: file,
      signal: combineSignals(signal, timeoutMs),
    })
    return await handleProxyResponse(response, false)
  } catch (error) {
    if (isAbortError(error, signal)) throw error
    if (error instanceof TypeError || error?.name === 'TimeoutError') {
      return { status: 'offline' }
    }
    throw error
  }
}

export function resetHostProxyCacheForTest() {
  capabilityPromise = null
  statusSnapshot = { status: 'unknown', runtimeHint: null }
  listeners.clear()
}
