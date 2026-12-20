import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { SocialError } from '../errors.js'
import { formatUrlHost, resolvePrivateLanHost, validateDevicePort } from './ios-discovery.js'

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_IMPORT_MEDIA_BYTES = 350 * 1024 * 1024
const MAX_WDA_JSON_BYTES = 4 * 1024 * 1024
const MAX_WDA_SCREENSHOT_JSON_BYTES = 20 * 1024 * 1024

export const WDA_LOW_LATENCY_SETTINGS = Object.freeze({
  waitForIdleTimeout: 0,
  animationCoolOffTimeout: 0,
  snapshotMaxDepth: 40,
  boundElementsByIndex: true,
  shouldUseCompactResponses: true,
  screenshotQuality: 2,
  includeHittableInPageSource: false,
})

function clampInt(value, min, max, fallback) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.round(num)))
}

function pickInt(min, max, rng = Math.random) {
  if (max <= min) return Math.round(min)
  const r = Number(rng())
  const unit = Number.isFinite(r) ? Math.max(0, Math.min(1, r)) : 0.5
  return Math.round(min + unit * (max - min))
}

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
  lowLatencySettings = WDA_LOW_LATENCY_SETTINGS,
  applyLowLatencyOnSession = true,
  logger,
} = {}) {
  const cleanPort = validateDevicePort(wdaPort, 'wdaPort')
  const cleanMjpegPort = validateDevicePort(mjpegPort, 'mjpegPort')
  let sessionId = null
  let settingsAppliedSessionId = null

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

  async function applyLowLatencySettings(sid, overrideSettings = lowLatencySettings) {
    if (
      !applyLowLatencyOnSession ||
      !overrideSettings ||
      typeof overrideSettings !== 'object' ||
      Array.isArray(overrideSettings) ||
      Object.keys(overrideSettings).length === 0
    ) {
      return { applied: false, skipped: true }
    }
    if (settingsAppliedSessionId === sid) {
      return { applied: true, cached: true }
    }
    try {
      await requestJson(`/session/${encodeURIComponent(sid)}/appium/settings`, {
        method: 'POST',
        timeoutMs: Math.min(timeoutMs, 4000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: overrideSettings }),
      })
      settingsAppliedSessionId = sid
      return { applied: true, settings: overrideSettings }
    } catch (err) {
      // Cache attempt per session so unsupported WDA builds do not pay an extra round trip per action
      settingsAppliedSessionId = sid
      logger?.warn?.('omnimux-social: WDA low-latency settings ignored', {
        sessionId: sid,
        error: err instanceof Error ? err.message : String(err),
      })
      return { applied: false, warning: err instanceof Error ? err.message : String(err) }
    }
  }

  async function ensureSession(forceNew = false) {
    if (sessionId && !forceNew) return sessionId
    settingsAppliedSessionId = null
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
    await applyLowLatencySettings(sessionId, lowLatencySettings)
    return sessionId
  }

  async function requestSessionJson(buildPath, options = {}) {
    const sid = await ensureSession(false)
    if (settingsAppliedSessionId !== sid) {
      await applyLowLatencySettings(sid, lowLatencySettings)
    }
    try {
      return await requestJson(buildPath(sid), options)
    } catch (err) {
      if (isInvalidSessionError(err?.httpStatus, err?.rawDetail || err?.message)) {
        sessionId = null
        settingsAppliedSessionId = null
        const nextSid = await ensureSession(true)
        return await requestJson(buildPath(nextSid), options)
      }
      throw err
    }
  }

  async function updateSettings(settings = WDA_LOW_LATENCY_SETTINGS) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings) || Object.keys(settings).length === 0) {
      throw new SocialError('invalid-input', 'settings must be a non-empty object')
    }
    const payload = await requestSessionJson((sid) => `/session/${encodeURIComponent(sid)}/appium/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings }),
    })
    settingsAppliedSessionId = sessionId
    return { ok: true, settings, value: payload.value ?? null }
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

  async function tapPoints({
    points,
    minGapMs = 110,
    maxGapMs = 210,
    pressMinMs = 45,
    pressMaxMs = 85,
    jitterPx = 2,
    humanize = true,
    rng = Math.random,
  } = {}) {
    if (!Array.isArray(points) || points.length === 0 || points.length > 20) {
      throw new SocialError('invalid-input', 'tapPoints requires between 1 and 20 points')
    }
    const safeMinGap = clampInt(minGapMs, 50, 1000, 110)
    const safeMaxGap = clampInt(maxGapMs, safeMinGap, 1500, Math.max(safeMinGap, 210))
    const safePressMin = clampInt(pressMinMs, 30, 300, 45)
    const safePressMax = clampInt(pressMaxMs, safePressMin, 400, Math.max(safePressMin, 85))
    const safeJitter = humanize ? clampInt(jitterPx, 0, 8, 2) : 0

    const pointerActions = []
    const resolved = []

    for (let i = 0; i < points.length; i += 1) {
      const pt = points[i]
      const rawX = Number(pt?.x)
      const rawY = Number(pt?.y)
      if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || rawX < 0 || rawY < 0) {
        throw new SocialError('invalid-input', `Tap point at index ${i} must have non-negative x and y`)
      }
      let px = Math.round(rawX)
      let py = Math.round(rawY)
      if (safeJitter > 0) {
        px += pickInt(-safeJitter, safeJitter, rng)
        py += pickInt(-safeJitter, safeJitter, rng)
      }
      const b = pt?.bounds
      if (b && Number(b.width) >= 8 && Number(b.height) >= 8) {
        const minX = Math.max(0, Math.round(Number(b.x) + 2))
        const maxX = Math.max(minX, Math.round(Number(b.x) + Number(b.width) - 2))
        const minY = Math.max(0, Math.round(Number(b.y) + 2))
        const maxY = Math.max(minY, Math.round(Number(b.y) + Number(b.height) - 2))
        px = Math.max(minX, Math.min(maxX, px))
        py = Math.max(minY, Math.min(maxY, py))
      } else {
        px = Math.max(0, px)
        py = Math.max(0, py)
      }

      if (i > 0) {
        const gapDuration = pt?.gapMs != null
          ? clampInt(pt.gapMs, 50, 1000, safeMinGap)
          : humanize
            ? pickInt(safeMinGap, safeMaxGap, rng)
            : safeMinGap
        pointerActions.push({ type: 'pause', duration: gapDuration })
      }
      const pressDuration = humanize ? pickInt(safePressMin, safePressMax, rng) : safePressMin
      pointerActions.push({ type: 'pointerMove', duration: 0, x: px, y: py, origin: 'viewport' })
      pointerActions.push({ type: 'pointerDown', button: 0 })
      pointerActions.push({ type: 'pause', duration: pressDuration })
      pointerActions.push({ type: 'pointerUp', button: 0 })
      resolved.push({ x: px, y: py })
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
            actions: pointerActions,
          },
        ],
      }),
    })
    return { ok: true, count: resolved.length, points: resolved }
  }

  async function tap({ x, y }) {
    const res = await tapPoints({ points: [{ x, y }], humanize: false, pressMinMs: 60, pressMaxMs: 60 })
    return { ok: true, x: res.points[0].x, y: res.points[0].y }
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

  async function pressEnter() {
    await requestSessionJson((sid) => `/session/${encodeURIComponent(sid)}/wda/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: ['\n'] }),
    })
    return { ok: true }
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

  async function getBatteryInfo() {
    try {
      const payload = await requestJson('/wda/batteryInfo', { timeoutMs: 3000 })
      const val = payload?.value ?? payload
      const rawLevel = typeof val?.level === 'number' ? val.level : null
      if (rawLevel === null || !Number.isFinite(rawLevel)) return null
      const pct = rawLevel >= 0 && rawLevel <= 1 ? Math.round(rawLevel * 100) : Math.round(rawLevel)
      return {
        level: Math.max(0, Math.min(100, pct)),
        state: typeof val?.state === 'number' ? val.state : null,
      }
    } catch (err) {
      // Optional WDA endpoint: ignore unsupported responses and return null cleanly.
      if (err && typeof err === 'object' && err.name === 'AbortError') return null
      return null
    }
  }

  async function getPageSource(options = {}) {
    const excluded = Array.isArray(options?.excludedAttributes)
      ? options.excludedAttributes.map((attr) => String(attr || '').trim()).filter((attr) => /^[A-Za-z][A-Za-z0-9_]*$/.test(attr))
      : []
    const pathname = excluded.length > 0
      ? `/source?format=json&excluded_attributes=${encodeURIComponent(excluded.join(','))}`
      : '/source?format=json'
    const payload = await requestJson(pathname)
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
    updateSettings,
    getScreenInfo,
    getScreenshot,
    openMjpegStream,
    isLocked,
    wake,
    unlock,
    pressHome,
    tap,
    tapPoints,
    swipe,
    typeText,
    pressEnter,
    setPasteboard,
    launchApp,
    getActiveApp,
    getBatteryInfo,
    getPageSource,
    importMedia,
  }
}
