/**
 * Windowless headless `clip_snapshot` renderer backed by OpenReel's native `VideoEngine`
 * inside an air-gapped headless Chromium CDP sandbox.
 *
 * Security invariants match `src/motion/headlessRenderer.js`:
 * - Ephemeral `127.0.0.1:0` server serves ONLY `/<capabilityToken>/*` with strict CSP.
 * - Airgap guard proxy blocks ALL external hosts, CONNECT tunnels, and other loopback ports.
 * - CDP `Fetch.enable` enforces the same URL allowlist on main and attached child targets.
 * - Only visible visual media items needed at requested sample times are materialized, and
 *   all temporary files, browsers, sockets, and servers are torn down in `finally`.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createLoopbackCdpClient,
  waitForDevToolsActivePort,
} from '../../lib/host-kit.js'
import { ClipDomainError } from '../errors.js'
import { resolveAuthorizedMediaFile } from '../media/resolveToolMedia.js'
import { isReferenceId } from '../timeline/nativeProjectFields.js'
import {
  buildAirgapBrowserArgs,
  isAllowedSceneSubresourceUrl,
  locateChromiumBrowserAsync,
} from '../motion/headlessRenderer.js'
import { createAirgapGuardProxy } from '../motion/sandboxServer.js'
import { MAX_SNAPSHOT_FRAMES } from './snapshot.js'

export function computeProjectDuration(project) {
  let maxEnd = 0
  const scoped = (project?.sequences?.length ?? 0) > 1
  const tracks = Array.isArray(project?.timeline?.tracks) ? project.timeline.tracks : []
  const trackIds = new Set(tracks.map((track) => track?.id))
  const clipIds = new Set(tracks.flatMap((track) => (Array.isArray(track?.clips) ? track.clips.map((clip) => clip?.id) : [])))
  const timedEnd = (item) => {
    const startTime = Number.isFinite(item?.startTime) ? item.startTime : 0
    const duration = Number.isFinite(item?.duration) ? item.duration : 0
    return Math.max(0, startTime) + Math.max(0, duration)
  }
  const include = (items, by = 'track') => {
    for (const item of Array.isArray(items) ? items : []) {
      if (scoped) {
        if (by === 'clip' ? !clipIds.has(item?.id ?? '') : item?.trackId !== undefined && !trackIds.has(item.trackId)) {
          continue
        }
      }
      const end = timedEnd(item)
      if (end > maxEnd) maxEnd = end
    }
  }
  for (const track of tracks) include(track?.clips)
  include(project?.textClips)
  include(project?.shapeClips)
  include(project?.svgClips)
  include(project?.stickerClips)
  include(project?.adjustmentLayers)
  include(project?.nestedInstances, 'clip')
  include(project?.motionInstances)
  for (const subtitle of Array.isArray(project?.timeline?.subtitles) ? project.timeline.subtitles : []) {
    const endTime = Number.isFinite(subtitle?.endTime) ? subtitle.endTime : 0
    const clamped = Math.max(0, endTime)
    if (clamped > maxEnd) maxEnd = clamped
  }
  return maxEnd
}

const SNAPSHOT_BUNDLE_PATH = join(dirname(fileURLToPath(import.meta.url)), '../../lib/openreel-headless-snapshot.js')
const PORT_DISCOVERY_TIMEOUT_MS = 15_000
const NAV_TIMEOUT_MS = 20_000
const CAPTURE_TIMEOUT_MS = 45_000
const DEFAULT_TOTAL_TIMEOUT_MS = 55_000
const MAX_SNAPSHOT_PIXELS = 4096 * 4096
const STOP_GRACE_MS = 1000
const PRESERVED_DOMAIN_ERROR_CODES = new Set([
  'motion-expression-denied',
  'PREVIEW_NOT_READY',
  'media_missing',
  'invalid-json',
])

const SNAPSHOT_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self' blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "worker-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

let cachedBundleCode = null

async function loadSnapshotBundleCode() {
  if (cachedBundleCode === null) {
    try {
      cachedBundleCode = await readFile(SNAPSHOT_BUNDLE_PATH, 'utf8')
    } catch (error) {
      throw new ClipDomainError(
        'snapshot-render-failed',
        `Headless snapshot bundle is unavailable (${error?.code ?? 'read-error'}). Run the omnimux-clip build first.`,
      )
    }
  }
  return cachedBundleCode
}

function validateFiniteTime(value, name, maxDuration) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > maxDuration) {
    throw ClipDomainError.invalidJson(`${name} must be a number between 0 and ${Number(maxDuration.toFixed(3))}.`)
  }
  return value
}

/**
 * Compute clamped sample timestamps matching live `native-view.ts` `sampleTimes`.
 * Defaults to `[0]` when neither `times` nor `fromSec`/`toSec` is supplied.
 */
export function computeSnapshotSampleTimes(project, args = {}) {
  const duration = Math.max(0, computeProjectDuration(project))
  const frameRate = Number.isFinite(project?.settings?.frameRate) && project.settings.frameRate > 0
    ? project.settings.frameRate
    : 30
  let requestedTimes
  if (args.times !== undefined) {
    if (args.fromSec !== undefined || args.toSec !== undefined) {
      throw ClipDomainError.invalidJson('Choose explicit frame times or a frame range.')
    }
    if (!Array.isArray(args.times) || args.times.length === 0 || args.times.length > MAX_SNAPSHOT_FRAMES) {
      throw ClipDomainError.invalidJson(`Provide between 1 and ${MAX_SNAPSHOT_FRAMES} frame times.`)
    }
    requestedTimes = args.times.map((t, index) => validateFiniteTime(t, `times[${index}]`, duration))
  } else if (args.fromSec === undefined && args.toSec === undefined) {
    requestedTimes = [0]
  } else {
    const start = validateFiniteTime(args.fromSec, 'fromSec', duration)
    const end = validateFiniteTime(args.toSec, 'toSec', duration)
    if (end <= start) {
      throw ClipDomainError.invalidJson('Provide fromSec < toSec.')
    }
    const count = args.count === undefined ? MAX_SNAPSHOT_FRAMES : args.count
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_SNAPSHOT_FRAMES) {
      throw ClipDomainError.invalidJson(`count must be an integer between 1 and ${MAX_SNAPSHOT_FRAMES}.`)
    }
    requestedTimes = Array.from({ length: count }, (_, index) => start + (end - start) * (index + 0.5) / count)
  }
  // Match live captureNativeFrames: terminal playhead boundary sits just after the final frame.
  const times = requestedTimes.map((requested) => (
    duration > 0 && requested === duration ? Math.max(0, duration - 1 / frameRate) : requested
  ))
  return { times, requestedTimes, durationSec: duration }
}

/**
 * Collect deduplicated visual `mediaId`s referenced on non-hidden tracks overlapping
 * any requested timestamp, recursing into active compound clips with a cycle guard.
 */
export function collectVisibleMediaIdsAtTimes(project, times) {
  const mediaById = new Map((project?.mediaLibrary?.items ?? []).map((item) => [item.id, item]))
  const compoundsById = new Map((project?.compoundClips ?? []).map((compound) => [compound.id, compound]))
  const needed = []
  const seenMedia = new Set()

  function visitTracks(tracks, sampleList, visitedCompounds) {
    for (const track of Array.isArray(tracks) ? tracks : []) {
      if (!track || track.hidden || track.type === 'audio') continue
      for (const clip of Array.isArray(track.clips) ? track.clips : []) {
        if (!clip) continue
        const clipStart = Number(clip.startTime) || 0
        const clipDur = Number(clip.duration) || 0
        const overlapping = sampleList.filter((t) => t >= clipStart && t < clipStart + clipDur)
        if (overlapping.length === 0) continue

        const compoundId = typeof clip.metadata?.compoundClipId === 'string'
          ? clip.metadata.compoundClipId
          : (typeof clip.mediaId === 'string' && clip.mediaId.startsWith('compound:')
              ? clip.mediaId.slice('compound:'.length)
              : null)
        if (compoundId) {
          if (visitedCompounds.has(compoundId)) continue
          const compound = compoundsById.get(compoundId)
          if (compound?.content?.tracks) {
            const nextVisited = new Set(visitedCompounds)
            nextVisited.add(compoundId)
            const speed = Number.isFinite(clip.speed) && Math.abs(clip.speed) > 0 ? Math.abs(clip.speed) : 1
            const inPoint = Number(clip.inPoint) || 0
            const mapped = overlapping.map((t) => inPoint + (t - clipStart) * speed)
            visitTracks(compound.content.tracks, mapped, nextVisited)
          }
          continue
        }
        if (clip.metadata?.motionClip) continue
        const media = mediaById.get(clip.mediaId)
        if (!media) {
          if (typeof clip.mediaId === 'string' && clip.mediaId && !seenMedia.has(clip.mediaId)) {
            seenMedia.add(clip.mediaId)
            needed.push(clip.mediaId)
          }
          continue
        }
        if (media.type === 'audio') continue
        if (!seenMedia.has(media.id)) {
          seenMedia.add(media.id)
          needed.push(media.id)
        }
      }
    }
  }

  visitTracks(project?.timeline?.tracks ?? [], times, new Set())
  return needed
}

function parseSingleByteRange(rangeHeader, totalSize) {
  if (typeof rangeHeader !== 'string' || !rangeHeader.startsWith('bytes=')) return null
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) return { invalid: true }
  const spec = rangeHeader.slice('bytes='.length).trim()
  if (spec.includes(',')) return { invalid: true }
  const match = /^(\d*)-(\d*)$/.exec(spec)
  if (!match) return { invalid: true }
  const startStr = match[1]
  const endStr = match[2]
  if (!startStr && !endStr) return { invalid: true }
  if (!startStr) {
    const suffix = Number(endStr)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true }
    const start = Math.max(0, totalSize - suffix)
    return { start, end: totalSize - 1 }
  }
  const start = Number(startStr)
  const end = endStr ? Number(endStr) : totalSize - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= totalSize || end < start) {
    return { invalid: true }
  }
  return { start, end: Math.min(end, totalSize - 1) }
}

function baseHeaders(contentType, length) {
  return {
    'Content-Type': contentType,
    'Content-Length': String(length),
    'Content-Security-Policy': SNAPSHOT_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store',
  }
}

function trackSockets(server) {
  const sockets = new Set()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  return async () => {
    server.closeIdleConnections?.()
    for (const socket of sockets) {
      try {
        socket.destroy()
      } catch (err) {
        console.warn('[omnimux-clip] Snapshot sandbox socket destroy warning:', err?.message ?? err)
      }
    }
    sockets.clear()
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(() => resolve()))
  }
}

/**
 * Ephemeral single-snapshot loopback server serving only tokenized HTML, JS bundle,
 * JSON payload, and authorized staged media files with byte-range support.
 */
export async function createSnapshotSandboxServer({ bundleCode, payloadJson, mediaFiles = [], token }) {
  const capabilityToken = token ?? randomBytes(24).toString('hex')
  const html = Buffer.from(
    `<!doctype html><html><head><meta charset="utf-8"><script src="/${capabilityToken}/snapshot.js"></script></head><body></body></html>`,
    'utf8',
  )
  const scriptBuf = Buffer.from(bundleCode, 'utf8')
  const payloadBuf = Buffer.from(payloadJson, 'utf8')

  const staticRoutes = new Map([
    [`/${capabilityToken}/`, { body: html, contentType: 'text/html; charset=utf-8' }],
    [`/${capabilityToken}/index.html`, { body: html, contentType: 'text/html; charset=utf-8' }],
    [`/${capabilityToken}/snapshot.js`, { body: scriptBuf, contentType: 'application/javascript; charset=utf-8' }],
    [`/${capabilityToken}/payload.json`, { body: payloadBuf, contentType: 'application/json; charset=utf-8' }],
  ])

  const mediaSizes = []
  for (const entry of mediaFiles) {
    const info = await stat(entry.filePath)
    mediaSizes.push(info.size)
  }
  const mediaRoutes = new Map(
    mediaFiles.map((entry, index) => [
      `/${capabilityToken}/media/${index}`,
      { filePath: entry.filePath, mimeType: entry.mimeType || 'application/octet-stream', size: mediaSizes[index] },
    ]),
  )

  const server = createHttpServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(403, baseHeaders('text/plain; charset=utf-8', 9))
      res.end('Forbidden')
      return
    }
    const rawUrl = String(req.url ?? '')
    if (rawUrl.includes('\\') || rawUrl.includes('..') || /%2e%2e/i.test(rawUrl)) {
      res.writeHead(403, baseHeaders('text/plain; charset=utf-8', 9))
      res.end('Forbidden')
      return
    }
    let pathname = ''
    try {
      pathname = new URL(rawUrl, 'http://127.0.0.1').pathname
    } catch {
      res.writeHead(400, baseHeaders('text/plain; charset=utf-8', 11))
      res.end('Bad Request')
      return
    }
    const staticEntry = staticRoutes.get(pathname)
    if (staticEntry) {
      res.writeHead(200, baseHeaders(staticEntry.contentType, staticEntry.body.length))
      if (method === 'HEAD') res.end()
      else res.end(staticEntry.body)
      return
    }
    const mediaEntry = mediaRoutes.get(pathname)
    if (!mediaEntry) {
      res.writeHead(403, baseHeaders('text/plain; charset=utf-8', 9))
      res.end('Forbidden')
      return
    }
    const rangeHeader = req.headers.range
    if (rangeHeader) {
      const range = parseSingleByteRange(rangeHeader, mediaEntry.size)
      if (!range || range.invalid) {
        res.writeHead(416, {
          ...baseHeaders('text/plain; charset=utf-8', 0),
          'Content-Range': `bytes */${mediaEntry.size}`,
        })
        res.end()
        return
      }
      const chunkLen = range.end - range.start + 1
      res.writeHead(206, {
        ...baseHeaders(mediaEntry.mimeType, chunkLen),
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${range.start}-${range.end}/${mediaEntry.size}`,
      })
      if (method === 'HEAD') {
        res.end()
        return
      }
      const stream = createReadStream(mediaEntry.filePath, { start: range.start, end: range.end })
      res.on('close', () => stream.destroy())
      stream.on('error', () => res.destroy())
      stream.pipe(res)
      return
    }
    res.writeHead(200, {
      ...baseHeaders(mediaEntry.mimeType, mediaEntry.size),
      'Accept-Ranges': 'bytes',
    })
    if (method === 'HEAD') {
      res.end()
      return
    }
    const stream = createReadStream(mediaEntry.filePath)
    res.on('close', () => stream.destroy())
    stream.on('error', () => res.destroy())
    stream.pipe(res)
  })

  const closeSockets = trackSockets(server)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0

  return {
    port,
    token: capabilityToken,
    entryUrl: `http://127.0.0.1:${port}/${capabilityToken}/index.html`,
    payloadUrl: `/${capabilityToken}/payload.json`,
    close: closeSockets,
  }
}

function waitForChildExit(child, timeoutMs = STOP_GRACE_MS + 1000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    timer.unref?.()
    child.once('exit', done)
    child.once('close', done)
  })
}

function killBrowserChild(child) {
  if (!child || child.exitCode !== null) return Promise.resolve()
  const exited = waitForChildExit(child)
  try {
    child.kill('SIGTERM')
  } catch (err) {
    console.warn('[omnimux-clip] Snapshot Chromium SIGTERM warning:', err?.message ?? err)
  }
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL')
      } catch (err) {
        console.warn('[omnimux-clip] Snapshot Chromium SIGKILL warning:', err?.message ?? err)
      }
    }
  }, STOP_GRACE_MS).unref?.()
  return exited
}

function createSnapshotCdpClient(wsUrl) {
  const client = createLoopbackCdpClient(wsUrl, {
    defaultTimeoutMs: 15_000,
    onWarning: (stage, err) => {
      console.warn(`[omnimux-clip] Snapshot CDP ${stage} warning:`, err?.message ?? err)
    },
    createError: (kind, message, detail) => {
      if (kind === 'closed-by-caller') {
        return new ClipDomainError('canceled', 'Headless snapshot capture was canceled.')
      }
      return new ClipDomainError('snapshot-render-failed', String(detail?.protocolMessage || message || 'Snapshot CDP error'))
    },
  })
  return {
    ready: () => client.open(0),
    send: (method, params = {}, sessionId, timeoutMs = 15_000) => client.send(method, params, sessionId, timeoutMs),
    on: client.on,
    close: () => client.close('Snapshot CDP client closed.'),
  }
}

export function sanitizeProjectForBrowser(project) {
  const cloned = structuredClone(project)
  if (Array.isArray(cloned?.mediaLibrary?.items)) {
    for (const item of cloned.mediaLibrary.items) {
      delete item.blob
      delete item.fileHandle
      delete item.nativeSource
      delete item.omnimuxSource
      delete item.sourceRef
      delete item.sourceFile
      delete item.copiedFrom
      delete item.proxy
      delete item.path
      delete item.url
      delete item.originalUrl
    }
  }
  return cloned
}

/**
 * Create the Host-side headless `clip_snapshot` runner for saved projects and shadow drafts.
 */
export function createHeadlessSnapshotRunner({
  store,
  getMediaResolver,
  getWorkflowClip,
  getAssetLibrary,
  getInspirationLibrary,
  getProductsLibrary,
  getMotionService,
  env = process.env,
  chromePath,
  spawnImpl = spawn,
  totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
  rendererOverride,
}) {
  async function captureWithChromium({ project, times, requestedTimes, mediaFiles, signal }) {
    const binPath = chromePath ?? await locateChromiumBrowserAsync(env)
    if (!binPath) {
      throw new ClipDomainError(
        'snapshot-chrome-missing',
        'Headless Chromium/Chrome was not found for windowless clip_snapshot. Install Google Chrome, configure OMNIMUX_CHROME_PATH, or open the Clip editor.',
        { runtimeHint: 'Install Google Chrome or Chromium, set OMNIMUX_CHROME_PATH, or pass autoOpen=true with an open Clip window.' },
      )
    }
    const bundleCode = await loadSnapshotBundleCode()
    const capabilityToken = randomBytes(24).toString('hex')
    const mediaUrls = Object.fromEntries(mediaFiles.map((entry, index) => [entry.mediaId, `/${capabilityToken}/media/${index}`]))
    const payloadJson = JSON.stringify({
      project: sanitizeProjectForBrowser(project),
      mediaUrls,
      times,
      requestedTimes,
    })

    let sandboxServer = null
    let guardProxy = null
    let userDataDir = null
    let browserChild = null
    let cdp = null
    let shuttingDown = false
    let activeLoadReject = null

    const abortController = new AbortController()
    const abortError = () => (abortController.signal.reason instanceof ClipDomainError
      ? abortController.signal.reason
      : new ClipDomainError('canceled', 'Headless snapshot capture was canceled.'))
    const deadlineTimer = totalTimeoutMs > 0
      ? setTimeout(() => {
          abortController.abort(new ClipDomainError('snapshot-render-failed', `Headless snapshot exceeded ${totalTimeoutMs}ms.`))
        }, totalTimeoutMs)
      : null
    deadlineTimer?.unref?.()
    const onParentAbort = () => abortController.abort(new ClipDomainError('canceled', 'Headless snapshot capture was canceled.'))
    signal?.addEventListener?.('abort', onParentAbort, { once: true })
    const onAbort = () => {
      activeLoadReject?.(abortError())
      if (cdp) {
        cdp.close()
        cdp = null
      }
      if (!shuttingDown && browserChild) killBrowserChild(browserChild)
    }
    abortController.signal.addEventListener('abort', onAbort, { once: true })

    try {
      sandboxServer = await createSnapshotSandboxServer({
        bundleCode,
        payloadJson,
        mediaFiles,
        token: capabilityToken,
      })
      guardProxy = await createAirgapGuardProxy({
        allowedPort: sandboxServer.port,
        capabilityToken: sandboxServer.token,
      })
      await mkdir(store.paths.tmpDir, { recursive: true, mode: 0o700 })
      userDataDir = await mkdtemp(join(store.paths.tmpDir, 'snapshot-cdp-'))

      const width = project.settings.width
      const height = project.settings.height
      const args = buildAirgapBrowserArgs(userDataDir, {
        proxyUrl: guardProxy.proxyUrl,
        webgl: false,
        width,
        height,
      })
      browserChild = spawnImpl(binPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
      let stderrTail = ''
      browserChild.stderr?.on('data', (chunk) => {
        stderrTail = (stderrTail + String(chunk)).slice(-1200)
      })
      browserChild.on('error', (err) => {
        abortController.abort(new ClipDomainError('snapshot-render-failed', `Chromium failed to launch: ${err?.message ?? err}`))
      })
      browserChild.on('exit', (code, exitSignal) => {
        if (!shuttingDown && !abortController.signal.aborted) {
          abortController.abort(new ClipDomainError(
            'snapshot-render-failed',
            `Headless Chromium exited unexpectedly (code=${code ?? 'null'}, signal=${exitSignal ?? 'none'}): ${stderrTail.slice(-300)}`,
          ))
        }
      })

      const endpoint = await waitForDevToolsActivePort(join(userDataDir, 'DevToolsActivePort'), {
        budgetMs: PORT_DISCOVERY_TIMEOUT_MS,
        pollMs: 40,
        requireWsPath: true,
        signal: abortController.signal,
        child: browserChild,
        createError: (kind, message) => (kind === 'aborted'
          ? abortError()
          : new ClipDomainError('snapshot-render-failed', message)),
      })
      if (abortController.signal.aborted) throw abortError()

      cdp = createSnapshotCdpClient(`ws://127.0.0.1:${endpoint.port}${endpoint.wsPath}`)
      await cdp.ready()
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })

      let pageException = null
      cdp.on('Runtime.exceptionThrown', (msg) => {
        const ex = msg?.params?.exceptionDetails
        const text = ex?.exception?.description || ex?.text || 'Uncaught snapshot exception'
        if (!pageException) pageException = String(text).slice(0, 600)
      })
      cdp.on('Fetch.requestPaused', async (msg) => {
        const reqId = msg?.params?.requestId
        const targetSid = msg?.sessionId || sessionId
        const url = msg?.params?.request?.url
        if (!reqId) return
        const allowed = isAllowedSceneSubresourceUrl(url, {
          scenePort: sandboxServer.port,
          capabilityToken: sandboxServer.token,
        })
        try {
          if (allowed) {
            await cdp.send('Fetch.continueRequest', { requestId: reqId }, targetSid, 5000)
          } else {
            await cdp.send('Fetch.failRequest', { requestId: reqId, errorReason: 'BlockedByClient' }, targetSid, 5000)
          }
        } catch (err) {
          console.warn('[omnimux-clip] Snapshot CDP Fetch handler warning:', err?.message ?? err)
        }
      })
      cdp.on('Target.attachedToTarget', async (msg) => {
        const childSid = msg?.params?.sessionId
        if (!childSid) return
        try {
          await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, childSid, 5000)
          if (msg?.params?.waitingForDebugger) {
            await cdp.send('Runtime.runIfWaitingForDebugger', {}, childSid, 5000)
          }
        } catch (err) {
          console.warn('[omnimux-clip] Snapshot child target Fetch warning:', err?.message ?? err)
        }
      })

      await cdp.send('Page.enable', {}, sessionId)
      await cdp.send('Runtime.enable', {}, sessionId)
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId)
      await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId)
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
        screenWidth: width,
        screenHeight: height,
      }, sessionId)

      let loadResolve
      let loadReject
      const loadPromise = new Promise((resolve, reject) => {
        loadResolve = resolve
        loadReject = reject
        activeLoadReject = reject
      })
      const offLoad = cdp.on('Page.loadEventFired', (msg) => {
        if (msg?.sessionId === sessionId) loadResolve()
      })
      const navTimer = setTimeout(() => {
        loadReject(new ClipDomainError('snapshot-render-failed', 'Headless snapshot navigation timed out.'))
      }, NAV_TIMEOUT_MS)

      try {
        if (abortController.signal.aborted) throw abortError()
        const nav = await cdp.send('Page.navigate', { url: sandboxServer.entryUrl }, sessionId, NAV_TIMEOUT_MS)
        if (nav?.errorText) {
          throw new ClipDomainError('snapshot-render-failed', `Headless snapshot navigation failed: ${nav.errorText}`)
        }
        await loadPromise
      } finally {
        activeLoadReject = null
        clearTimeout(navTimer)
        offLoad()
      }

      const evalRes = await cdp.send('Runtime.evaluate', {
        expression: `window.__OMNIMUX_SNAPSHOT__.captureFromUrl(${JSON.stringify(sandboxServer.payloadUrl)})`,
        awaitPromise: true,
        returnByValue: true,
      }, sessionId, CAPTURE_TIMEOUT_MS)

      const evalValue = evalRes?.result?.value
      if (evalValue?.error && typeof evalValue.error.code === 'string') {
        const code = PRESERVED_DOMAIN_ERROR_CODES.has(evalValue.error.code) ? evalValue.error.code : 'snapshot-render-failed'
        throw new ClipDomainError(code, String(evalValue.error.message || 'Headless snapshot failed.').slice(0, 600))
      }
      if (evalRes?.exceptionDetails || pageException) {
        const detail = pageException
          || evalRes?.exceptionDetails?.exception?.description
          || evalRes?.exceptionDetails?.text
          || 'Snapshot render threw an exception.'
        throw new ClipDomainError('snapshot-render-failed', `Headless snapshot failed: ${String(detail).slice(0, 600)}`)
      }
      const frames = evalValue?.frames
      if (!Array.isArray(frames) || frames.length !== times.length) {
        throw new ClipDomainError('snapshot-render-failed', 'Headless snapshot returned an incomplete frame list.')
      }
      return frames
    } finally {
      shuttingDown = true
      if (deadlineTimer) clearTimeout(deadlineTimer)
      signal?.removeEventListener?.('abort', onParentAbort)
      abortController.signal.removeEventListener('abort', onAbort)
      if (cdp) {
        cdp.close()
        cdp = null
      }
      if (browserChild) {
        await killBrowserChild(browserChild)
      }
      if (guardProxy) {
        await guardProxy.close().catch((err) => {
          console.warn('[omnimux-clip] Snapshot airgap proxy close warning:', err?.message ?? err)
        })
      }
      if (sandboxServer) {
        await sandboxServer.close().catch((err) => {
          console.warn('[omnimux-clip] Snapshot sandbox server close warning:', err?.message ?? err)
        })
      }
      if (userDataDir) {
        await rm(userDataDir, { recursive: true, force: true }).catch((err) => {
          console.warn('[omnimux-clip] Snapshot temp profile cleanup warning:', err?.message ?? err)
        })
      }
    }
  }

  async function captureHeadlessSnapshot({
    project,
    projectId,
    revision,
    binding,
    draft,
    args,
    sessionId,
    session,
    cwd,
    signal,
  }) {
    const width = project?.settings?.width
    const height = project?.settings?.height
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 2 || height < 2) {
      throw ClipDomainError.previewNotReady('A valid project resolution is required for frame capture')
    }
    if (width * height > MAX_SNAPSHOT_PIXELS) {
      throw ClipDomainError.previewNotReady('Project resolution exceeds the 4096x4096 snapshot limit')
    }
    const { times, requestedTimes } = computeSnapshotSampleTimes(project, args)
    const mediaIds = collectVisibleMediaIdsAtTimes(project, times)
    const mediaById = new Map((project?.mediaLibrary?.items ?? []).map((item) => [item.id, item]))
    const projectAwareStore = {
      ...store,
      load: (id) => (id === projectId ? { projectId, revision, binding, project } : store.load(id)),
    }

    const materialized = []
    try {
      for (const mediaId of mediaIds) {
        const item = mediaById.get(mediaId)
        if (!item || item.isPlaceholder) {
          const safeMediaId = isReferenceId(mediaId) ? mediaId : 'unknown'
          throw ClipDomainError.mediaMissing(
            `Relink the missing frame source in Clip (mediaId=${safeMediaId}). Run clip_diagnostics({ projectId }) for relinkGuidance, then call clip_edit(relink_media).`,
          )
        }
        let resolved
        try {
          resolved = await resolveAuthorizedMediaFile(
            { projectId, mediaId },
            {
              store: projectAwareStore,
              paths: store.paths,
              sessionId,
              session,
              cwd,
              getMediaResolver,
              getWorkflowClip,
              getAssetLibrary,
              getInspirationLibrary,
              getProductsLibrary,
              getMotionService,
              signal,
            },
          )
        } catch (error) {
          if (error instanceof ClipDomainError && ['media_missing', 'media-not-found'].includes(error.code)) {
            const safeMediaId = isReferenceId(mediaId) ? mediaId : 'unknown'
            throw ClipDomainError.mediaMissing(
              `Relink the missing frame source in Clip (mediaId=${safeMediaId}). Run clip_diagnostics({ projectId }) for relinkGuidance, then call clip_edit(relink_media).`,
            )
          }
          throw error
        }
        materialized.push({ mediaId, ...resolved })
      }

      const frames = rendererOverride
        ? await rendererOverride({
            project,
            projectId,
            revision,
            draft,
            times,
            requestedTimes,
            mediaFiles: materialized,
            args,
            signal,
          })
        : await captureWithChromium({
            project,
            times,
            requestedTimes,
            mediaFiles: materialized,
            signal,
          })

      return { revision, frames }
    } finally {
      for (const entry of materialized) {
        await entry.cleanup?.().catch((err) => {
          console.warn('[omnimux-clip] Snapshot media cleanup warning:', err?.message ?? err)
        })
      }
    }
  }

  return { captureHeadlessSnapshot }
}
