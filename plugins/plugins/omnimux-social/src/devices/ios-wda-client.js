import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { SocialError } from '../errors.js'
import { formatUrlHost, resolvePrivateLanHost, validateDevicePort } from './ios-discovery.js'

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_IMPORT_MEDIA_BYTES = 350 * 1024 * 1024
const MAX_WDA_JSON_BYTES = 4 * 1024 * 1024
const MAX_WDA_SCREENSHOT_JSON_BYTES = 20 * 1024 * 1024

function isPngMagic(buf) {
  return Boolean(buf && buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
}

async function readBoundedText(response, maxBytes = MAX_WDA_JSON_BYTES) {
  const declaredLen = Number(response?.headers?.get?.('content-length'))
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new SocialError('wda-unavailable', `WDA response exceeds ${maxBytes} byte limit`)
  }
  if (response?.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch((err) => {
            void err
          })
          throw new SocialError('wda-unavailable', `WDA response exceeds ${maxBytes} byte limit`)
        }
        chunks.push(Buffer.from(value))
      }
    } finally {
      reader.releaseLock?.()
    }
    return Buffer.concat(chunks, total).toString('utf8')
  }
  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new SocialError('wda-unavailable', `WDA response exceeds ${maxBytes} byte limit`)
  }
  return text
}

function mimeTypeFor(filePath, explicit) {
  if (explicit) return explicit
  const ext = extname(String(filePath || '')).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.heic') return 'image/heic'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.mp4' || ext === '.mov') return 'video/mp4'
  return 'image/jpeg'
}

function isInvalidSessionError(status, detailText) {
  if (status === 404) return true
  return /invalid session|session does not exist|no such driver|sessionid/i.test(String(detailText || ''))
}

export function isLikelyWdaStatus(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
  if (typeof payload.sessionId === 'string' && payload.sessionId.trim().length > 0) return true
  const val = payload.value
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false
  return Boolean(
    val.ready === true ||
      val.state === 'success' ||
      (val.build && typeof val.build === 'object') ||
      (val.os && typeof val.os === 'object'),
  )
}

export function createWdaClient({
  host = '127.0.0.1',
  wdaPort = 8100,
  mjpegPort = 9100,
  fetchImpl = fetch,
  lookupImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  logger,
} = {}) {
  const cleanPort = validateDevicePort(wdaPort, 'wdaPort')
  const cleanMjpegPort = validateDevicePort(mjpegPort, 'mjpegPort')
  let sessionId = null

  async function resolveEndpoints() {
    const { resolvedIp } = await resolvePrivateLanHost(host, { lookupImpl })
    const hostToken = formatUrlHost(resolvedIp)
    return {
      wdaBase: `http://${hostToken}:${cleanPort}`,
      mjpegBase: `http://${hostToken}:${cleanMjpegPort}`,
    }
  }

  async function rawRequest(pathname, options = {}) {
    const { wdaBase } = await resolveEndpoints()
    const targetUrl = `${wdaBase}${pathname}`
    const reqTimeout = Number.isFinite(Number(options.timeoutMs)) ? Number(options.timeoutMs) : timeoutMs
    let response
    try {
      const fetchOpts = { ...options }
      delete fetchOpts.timeoutMs
      delete fetchOpts.maxBytes
      response = await fetchImpl(targetUrl, {
        ...fetchOpts,
        redirect: 'error',
        signal: options.signal ?? AbortSignal.timeout(reqTimeout),
      })
    } catch (err) {
      throw new SocialError(
        'wda-unavailable',
        `WebDriverAgent unavailable (${targetUrl}): ${err instanceof Error ? err.message : String(err)}`,
      )
    }
    return response
  }

  async function requestJson(pathname, options = {}) {
    const maxBytes = Number.isFinite(Number(options.maxBytes)) ? Number(options.maxBytes) : MAX_WDA_JSON_BYTES
    const response = await rawRequest(pathname, options)
    const text = await readBoundedText(response, maxBytes)
    let parsed = null
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch (err) {
        logger?.warn?.('omnimux-social: WDA non-JSON response', { pathname, status: response.status, error: err?.message })
      }
    }
    if (!response.ok) {
      const errMsg = parsed?.value?.message || parsed?.value?.error || text || `HTTP ${response.status}`
      const err = new SocialError('wda-unavailable', `WDA returned ${response.status}: ${errMsg}`, {
        status: response.status,
        pathname,
        rawDetail: text.slice(0, 400),
      })
      err.httpStatus = response.status
      err.rawDetail = text
      throw err
    }
    return parsed || {}
  }

  async function getStatus() {
    const payload = await requestJson('/status', { timeoutMs: Math.min(timeoutMs, 4000) })
    if (typeof payload.sessionId === 'string' && payload.sessionId) {
      sessionId = payload.sessionId
    }
    return payload
  }

  async function ensureSession(forceNew = false) {
    if (sessionId && !forceNew) return sessionId
    const payload = await requestJson('/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capabilities: {} }),
    })
    const created = payload.sessionId || payload.value?.sessionId || null
    if (!created) {
      throw new SocialError('wda-unavailable', 'WDA did not return a valid sessionId')
    }
    sessionId = String(created)
    return sessionId
  }

  async function requestSessionJson(buildPath, options = {}) {
    const sid = await ensureSession(false)
    try {
      return await requestJson(buildPath(sid), options)
    } catch (err) {
      if (isInvalidSessionError(err?.httpStatus, err?.rawDetail || err?.message)) {
        sessionId = null
        const nextSid = await ensureSession(true)
        return await requestJson(buildPath(nextSid), options)
      }
      throw err
    }
  }

  async function getScreenInfo() {
    const payload = await requestJson('/wda/screen')
    const raw = payload?.value && typeof payload.value === 'object' ? payload.value : payload
    const sizeObj = raw?.screenSize && typeof raw.screenSize === 'object' ? raw.screenSize : raw
    const width = Number(raw?.width ?? sizeObj?.width)
    const height = Number(raw?.height ?? sizeObj?.height)
    if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
      return { ...raw, width, height }
    }
    return raw
  }

  async function getScreenshot() {
    const payload = await requestJson('/screenshot', { maxBytes: MAX_WDA_SCREENSHOT_JSON_BYTES })
    if (typeof payload.value !== 'string' || !payload.value) {
      throw new SocialError('wda-unavailable', 'WDA returned an invalid screenshot payload')
    }
    const buf = Buffer.from(payload.value, 'base64')
    if (!isPngMagic(buf)) {
      throw new SocialError('wda-unavailable', 'WDA returned non-PNG screenshot bytes')
    }
    return buf
  }

  async function openMjpegStream(signal) {
    const { mjpegBase } = await resolveEndpoints()
    const connect = new AbortController()
    const timer = setTimeout(() => {
      connect.abort(new SocialError('wda-unavailable', 'WDA MJPEG stream connect timeout'))
    }, Math.min(timeoutMs, 5000))
    const combined = signal ? AbortSignal.any([signal, connect.signal]) : connect.signal
    try {
      const response = await fetchImpl(`${mjpegBase}/`, { redirect: 'error', signal: combined })
      if (!response.ok || !response.body) {
        throw new SocialError('wda-unavailable', `WDA MJPEG stream returned HTTP ${response.status}`)
      }
      const contentType = response.headers?.get?.('content-type') || ''
      if (contentType && !/^multipart\/x-mixed-replace\b/i.test(contentType)) {
        throw new SocialError('wda-unavailable', `Unexpected MJPEG stream Content-Type "${contentType}"`)
      }
      return response
    } catch (err) {
      if (err instanceof SocialError) throw err
      throw new SocialError(
        'wda-unavailable',
        `WDA MJPEG stream unavailable (${mjpegBase}): ${err instanceof Error ? err.message : String(err)}`,
      )
    } finally {
      clearTimeout(timer)
    }
  }

  async function isLocked() {
    const payload = await requestJson('/wda/locked', { timeoutMs: Math.min(timeoutMs, 4000) })
    return Boolean(payload.value)
  }

  async function wake() {
    await requestJson('/wda/wake', { method: 'POST' })
    return { ok: true }
  }

  async function unlock() {
    await requestJson('/wda/unlock', { method: 'POST' })
    return { ok: true }
  }

  async function pressHome() {
    await requestJson('/wda/homescreen', { method: 'POST' })
    return { ok: true }
  }

  async function tap({ x, y }) {
    const px = Math.round(Number(x))
    const py = Math.round(Number(y))
    if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0) {
      throw new SocialError('invalid-input', 'Tap coordinates x and y must be non-negative numbers')
    }
    await requestSessionJson((sid) => `/session/${encodeURIComponent(sid)}/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actions: [
          {
            type: 'pointer',
            id: 'finger1',
            parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: px, y: py, origin: 'viewport' },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 60 },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ],
      }),
    })
    return { ok: true, x: px, y: py }
  }

  async function swipe({ startX, startY, endX, endY, durationMs = 280 }) {
    const sx = Math.round(Number(startX))
    const sy = Math.round(Number(startY))
    const ex = Math.round(Number(endX))
    const ey = Math.round(Number(endY))
    const dur = Math.max(50, Math.min(3000, Math.round(Number(durationMs) || 280)))
    if (![sx, sy, ex, ey].every((n) => Number.isFinite(n) && n >= 0)) {
      throw new SocialError('invalid-input', 'Swipe coordinates must be non-negative numbers')
    }
    await requestSessionJson((sid) => `/session/${encodeURIComponent(sid)}/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actions: [
          {
            type: 'pointer',
            id: 'finger1',
            parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: sx, y: sy, origin: 'viewport' },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerMove', duration: dur, x: ex, y: ey, origin: 'viewport' },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ],
      }),
    })
    return { ok: true, startX: sx, startY: sy, endX: ex, endY: ey, durationMs: dur }
  }

  async function typeText({ text }) {
    const str = String(text ?? '')
    if (!str) throw new SocialError('invalid-input', 'Text is required for typeText')
    await requestSessionJson((sid) => `/session/${encodeURIComponent(sid)}/wda/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: Array.from(str) }),
    })
    return { ok: true, length: str.length }
  }

  async function setPasteboard({ content }) {
    const str = String(content ?? '')
    await requestSessionJson((sid) => `/session/${encodeURIComponent(sid)}/wda/setPasteboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: Buffer.from(str, 'utf8').toString('base64'),
        contentType: 'plaintext',
      }),
    })
    return { ok: true, length: str.length }
  }

  async function launchApp({ bundleId }) {
    const bid = String(bundleId || '').trim()
    if (!bid) throw new SocialError('invalid-input', 'bundleId is required to launch iOS app')
    await requestSessionJson((sid) => `/session/${encodeURIComponent(sid)}/wda/apps/launch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bundleId: bid }),
    })
    return { ok: true, bundleId: bid }
  }

  async function getActiveApp() {
    const payload = await requestJson('/wda/activeAppInfo')
    return payload.value || payload
  }

  async function getPageSource() {
    const payload = await requestJson('/source?format=json')
    return payload.value ?? payload
  }

  async function importMedia({ filePath, fileName, mimeType }) {
    const data = await readFile(filePath)
    if (data.length === 0 || data.length > MAX_IMPORT_MEDIA_BYTES) {
      throw new SocialError('media-invalid', 'Media file is empty or exceeds 350 MiB iOS Photos import limit')
    }
    try {
      const payload = await requestJson('/wda/import-media', {
        method: 'POST',
        timeoutMs: Math.max(timeoutMs, 30_000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: fileName || basename(filePath),
          mimeType: mimeTypeFor(filePath, mimeType),
          data: data.toString('base64'),
        }),
      })
      const val = payload.value || {}
      if (val && typeof val === 'object' && 'error' in val && val.error) {
        throw new SocialError('media-import-unsupported', `iOS Photos refused media import: ${String(val.error)}`)
      }
      const assetCount = Number(val.assetCount ?? 0)
      if (!Number.isFinite(assetCount) || assetCount <= 0) {
        throw new SocialError(
          'media-import-unsupported',
          'Photos did not confirm media import; grant Full Access to WebDriverAgentRunner in iPhone Settings > Photos or import manually.',
        )
      }
      return {
        ok: true,
        localIdentifier: val.localIdentifier || null,
        assetCount,
      }
    } catch (err) {
      if (err instanceof SocialError && err.code === 'media-import-unsupported') throw err
      if (err instanceof SocialError && (err.details?.status === 404 || err.details?.status === 400 || /unknown command|unhandled/i.test(err.message))) {
        throw new SocialError(
          'media-import-unsupported',
          'Current WebDriverAgent build does not expose /wda/import-media; please save the staged media to iPhone Photos manually.',
        )
      }
      throw err
    }
  }

  return {
    getStatus,
    ensureSession,
    getScreenInfo,
    getScreenshot,
    openMjpegStream,
    isLocked,
    wake,
    unlock,
    pressHome,
    tap,
    swipe,
    typeText,
    setPasteboard,
    launchApp,
    getActiveApp,
    getPageSource,
    importMedia,
  }
}
