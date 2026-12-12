/**
 * Headless Chromium CDP frame-stepping renderer for air-gapped code-motion clips.
 *
 * Zero Playwright/Puppeteer dependency: communicates over Node's built-in
 * global `WebSocket`, pairs ephemeral loopback SceneServer + AirgapGuardProxy,
 * and enforces CDP `Fetch.enable` across main and attached child targets.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { ClipDomainError } from '../errors.js'
import { defaultFfmpegPool, openFfmpegPngEncoder, probeRenderedMp4, resolveFfmpegBinAsync } from './ffmpegPipe.js'
import { buildMotionRuntimeScript } from './motionRuntimeScript.js'
import { createAirgapGuardProxy, createSceneServer } from './sandboxServer.js'

const OVERRIDE_ENV_VARS = ['OMNIMUX_CHROME_PATH', 'CHROME_PATH', 'CHROME_BIN']
const PORT_DISCOVERY_TIMEOUT_MS = 15_000
const NAV_TIMEOUT_MS = 20_000
const STEP_TIMEOUT_MS = 6_000
const STOP_GRACE_MS = 1000

const MAC_BINARIES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
]

const LINUX_BINARIES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/opt/google/chrome/chrome',
]

const PATH_COMMANDS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome']

const WINDOWS_RELATIVE = [
  'Google/Chrome/Application/chrome.exe',
  'Google/Chrome Beta/Application/chrome.exe',
  'Chromium/Application/chrome.exe',
  'Microsoft/Edge/Application/msedge.exe',
]

async function listDirSafe(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  } catch (err) {
    if (err?.code !== 'ENOENT') console.warn('[omnimux-clip] readdir warning while locating Chrome:', err?.code ?? err)
    return []
  }
}

function bundleBinaryPaths(base, product, platform) {
  if (platform === 'darwin') {
    const app = product === 'chrome' ? 'Google Chrome for Testing' : 'chrome-headless-shell'
    return [join(base, `${product}-mac-arm64`, `${app}.app`, 'Contents', 'MacOS', app)]
  }
  if (platform === 'win32') {
    return [join(base, `${product}-win64`, product === 'chrome' ? 'chrome.exe' : 'chrome-headless-shell.exe')]
  }
  return [join(base, `${product}-linux64`, product)]
}

async function cacheCandidatesAsync(cacheRoot, platform) {
  const out = []
  const puppeteerRoot = join(cacheRoot, 'puppeteer', 'chrome')
  for (const version of await listDirSafe(puppeteerRoot)) {
    const dir = join(puppeteerRoot, version)
    for (const arch of await listDirSafe(dir)) {
      out.push(...bundleBinaryPaths(join(dir, arch), 'chrome', platform))
      out.push(...bundleBinaryPaths(join(dir, arch), 'chrome-headless-shell', platform))
    }
  }
  const playwrightRoot = join(cacheRoot, 'ms-playwright')
  for (const build of await listDirSafe(playwrightRoot)) {
    if (!build.startsWith('chromium')) continue
    for (const arch of await listDirSafe(join(playwrightRoot, build))) {
      out.push(...bundleBinaryPaths(join(playwrightRoot, build, arch), 'chrome', platform))
      out.push(...bundleBinaryPaths(join(playwrightRoot, build, arch), 'chrome-headless-shell', platform))
    }
  }
  return out
}

/**
 * Locate an installed Chromium-family executable asynchronously.
 * Never downloads binaries and never executes synchronous filesystem scans.
 */
export async function locateChromiumBrowserAsync(env = process.env, deps = {}) {
  const platform = deps.platform ?? process.platform
  const root = deps.homeDir ?? homedir()
  const isFile = deps.isFile ?? (async (candidate) => {
    try {
      return (await stat(candidate)).isFile()
    } catch (err) {
      if (err?.code !== 'ENOENT') console.warn('[omnimux-clip] Chrome probe warning:', err?.code ?? err)
      return false
    }
  })

  const rawCandidates = []
  for (const key of OVERRIDE_ENV_VARS) {
    const value = String(env?.[key] ?? '').trim()
    if (value) rawCandidates.push(value)
  }

  // Respect explicit override variables without falling back silently.
  if (rawCandidates.length > 0) {
    for (const candidate of rawCandidates) {
      if (await isFile(candidate)) return candidate
    }
    return null
  }

  if (platform === 'darwin') {
    rawCandidates.push(...MAC_BINARIES)
    rawCandidates.push(...await cacheCandidatesAsync(join(root, 'Library', 'Caches'), 'darwin'))
    rawCandidates.push(...await cacheCandidatesAsync(join(root, '.cache'), 'darwin'))
  } else if (platform === 'win32') {
    for (const base of [env?.PROGRAMFILES, env?.['PROGRAMFILES(X86)'], env?.LOCALAPPDATA]) {
      const value = String(base ?? '').trim()
      if (!value) continue
      for (const rel of WINDOWS_RELATIVE) rawCandidates.push(join(value, ...rel.split('/')))
    }
  } else {
    rawCandidates.push(...LINUX_BINARIES)
    rawCandidates.push(...await cacheCandidatesAsync(join(root, '.cache'), 'linux'))
  }

  for (const cmd of PATH_COMMANDS) {
    for (const dir of String(env?.PATH ?? '').split(delimiter)) {
      if (dir) rawCandidates.push(join(dir, platform === 'win32' ? `${cmd}.exe` : cmd))
    }
  }

  const seen = new Set()
  for (const candidate of rawCandidates) {
    if (!candidate || seen.has(candidate)) continue
    seen.add(candidate)
    if (await isFile(candidate)) return candidate
  }
  return null
}

/**
 * Build isolated Chromium switches binding traffic strictly to our airgap proxy.
 */
export function buildAirgapBrowserArgs(userDataDir, { proxyUrl, webgl = false, width = 1080, height = 1920 }) {
  const gpuArgs = webgl
    ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--disable-gpu']
  return [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-client-side-phishing-detection',
    '--disable-default-apps',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--mute-audio',
    `--window-size=${width},${height}`,
    `--proxy-server=${proxyUrl}`,
    '--proxy-bypass-list=<-loopback>',
    '--disable-quic',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ...gpuArgs,
    'about:blank',
  ]
}

async function discoverDevToolsEndpoint(userDataDir, { signal, browserChild, budgetMs = PORT_DISCOVERY_TIMEOUT_MS } = {}) {
  const portFile = join(userDataDir, 'DevToolsActivePort')
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline) {
    if (signal?.aborted) {
      throw signal.reason instanceof ClipDomainError
        ? signal.reason
        : new ClipDomainError('motion-canceled', 'Motion rendering canceled.')
    }
    if (browserChild && browserChild.exitCode !== null) {
      throw new ClipDomainError('motion-render-failed', `Headless Chromium exited unexpectedly (code=${browserChild.exitCode}).`)
    }
    try {
      const text = await readFile(portFile, 'utf8')
      const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      const port = Number(lines[0])
      if (Number.isInteger(port) && port > 0 && lines[1]) {
        return { port, wsPath: lines[1] }
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') console.warn('[omnimux-clip] DevToolsActivePort read warning:', err?.code ?? err)
    }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new ClipDomainError('motion-render-timeout', 'Headless Chromium did not report a DevTools debugging port in time.')
}

function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let nextId = 1
  const pending = new Map()
  const listeners = new Map()

  const rejectAllPending = (err) => {
    for (const waiter of pending.values()) waiter.reject(err)
    pending.clear()
  }

  ws.addEventListener('message', (event) => {
    let payload
    try {
      payload = JSON.parse(String(event?.data ?? ''))
    } catch (err) {
      console.warn('[omnimux-clip] Malformed CDP frame:', err?.message ?? err)
      return
    }
    if (payload?.id != null && pending.has(payload.id)) {
      const waiter = pending.get(payload.id)
      pending.delete(payload.id)
      if (payload.error) {
        waiter.reject(new ClipDomainError('motion-render-failed', String(payload.error.message || 'CDP error')))
      } else {
        waiter.resolve(payload.result)
      }
      return
    }
    if (payload?.method) {
      const handlers = listeners.get(payload.method)
      if (!handlers) return
      for (const handler of [...handlers]) {
        try {
          handler(payload)
        } catch (err) {
          console.warn('[omnimux-clip] CDP event listener error:', err?.message ?? err)
        }
      }
    }
  })

  ws.addEventListener('close', () => {
    rejectAllPending(new ClipDomainError('motion-render-failed', 'Headless Chromium DevTools connection closed unexpectedly.'))
  })

  const openPromise = new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true })
    ws.addEventListener('error', (err) => {
      reject(new ClipDomainError('motion-render-failed', `Failed to open Chromium DevTools socket: ${err?.message || 'error'}`))
    }, { once: true })
  })

  return {
    ready: () => openPromise,
    send(method, params = {}, sessionId, timeoutMs = 15_000) {
      const id = nextId++
      const msg = { id, method, params, ...(sessionId ? { sessionId } : {}) }
      return new Promise((resolve, reject) => {
        const timer = timeoutMs > 0
          ? setTimeout(() => {
              pending.delete(id)
              reject(new ClipDomainError('motion-render-timeout', `CDP command ${method} timed out after ${timeoutMs}ms.`))
            }, timeoutMs)
          : null
        pending.set(id, {
          resolve: (val) => {
            if (timer) clearTimeout(timer)
            resolve(val)
          },
          reject: (err) => {
            if (timer) clearTimeout(timer)
            reject(err)
          },
        })
        try {
          ws.send(JSON.stringify(msg))
        } catch (err) {
          if (timer) clearTimeout(timer)
          pending.delete(id)
          reject(new ClipDomainError('motion-render-failed', `Failed to send CDP command ${method}: ${err?.message ?? err}`))
        }
      })
    },
    on(method, handler) {
      if (!listeners.has(method)) listeners.set(method, new Set())
      listeners.get(method).add(handler)
      return () => listeners.get(method)?.delete(handler)
    },
    close() {
      rejectAllPending(new ClipDomainError('motion-canceled', 'CDP client closed.'))
      try {
        ws.close()
      } catch (err) {
        console.warn('[omnimux-clip] CDP WebSocket close warning:', err?.message ?? err)
      }
    },
  }
}

export function isAllowedSceneSubresourceUrl(rawUrl, { scenePort, capabilityToken }) {
  const url = String(rawUrl ?? '').trim()
  if (!url) return false
  if (url === 'about:blank') return true
  const originPrefix = `http://127.0.0.1:${scenePort}/${capabilityToken}/`
  if (url.startsWith(originPrefix) && !url.includes('..') && !/%2e%2e/i.test(url) && !url.includes('\\')) {
    return true
  }
  if (url.startsWith(`blob:http://127.0.0.1:${scenePort}/`)) return true
  if (/^data:image\/(?:png|jpeg|webp);base64,/i.test(url)) return true
  return false
}

function killBrowserChild(child) {
  if (!child || child.exitCode !== null) return
  try {
    child.kill('SIGTERM')
  } catch (err) {
    console.warn('[omnimux-clip] Motion Chromium SIGTERM warning:', err?.message ?? err)
  }
  setTimeout(() => {
    if (child.exitCode === null) {
      try {
        child.kill('SIGKILL')
      } catch (err) {
        console.warn('[omnimux-clip] Motion Chromium SIGKILL warning:', err?.message ?? err)
      }
    }
  }, STOP_GRACE_MS).unref?.()
}

/**
 * Render one validated motion scene in air-gapped headless Chromium -> FFmpeg pipe -> FFprobe.
 */
export async function renderHeadlessMotionClip({
  spec,
  resolvedAssets = [],
  outputMp4Path,
  tmpRoot,
  env = process.env,
  signal = null,
  procs = new Set(),
  chromePath,
  ffmpegBin,
  ffmpegResolver,
  spawnImpl = spawn,
  frameTimeoutMs = STEP_TIMEOUT_MS,
  totalTimeoutMs = 120_000,
}) {
  const binPath = chromePath ?? await locateChromiumBrowserAsync(env)
  if (!binPath) {
    throw new ClipDomainError(
      'motion-chrome-missing',
      'Headless Chromium/Chrome was not found on this machine. Install Google Chrome or set OMNIMUX_CHROME_PATH.',
      { runtimeHint: 'Install Google Chrome or Chromium, or configure OMNIMUX_CHROME_PATH.' },
    )
  }

  const ff = ffmpegBin ?? await resolveFfmpegBinAsync({ ...(env !== process.env ? { env } : {}), ffmpegResolver, signal, procs })
  if (ff.missing) {
    throw new ClipDomainError(
      'motion-ffmpeg-missing',
      'FFmpeg and ffprobe are required to encode motion clips but were not found on this machine.',
      { runtimeHint: ff.installHint || '在 OmniMux 设置的「FFmpeg 路径」配置或安装 FFmpeg / 设置 OMNIMUX_FFMPEG_PATH' },
    )
  }

  const runtimeScript = buildMotionRuntimeScript(spec)
  let sceneServer = null
  let guardProxy = null
  let userDataDir = null
  let browserChild = null
  let cdp = null
  let encoder = null
  let cdpBlockedCount = 0
  let shuttingDownBrowser = false
  let activeLoadReject = null

  const renderAbort = new AbortController()
  const abortError = () => renderAbort.signal.reason instanceof ClipDomainError
    ? renderAbort.signal.reason
    : new ClipDomainError('motion-canceled', 'Motion clip render was canceled.')
  const deadlineTimer = totalTimeoutMs > 0
    ? setTimeout(() => renderAbort.abort(new ClipDomainError('motion-render-timeout', `Motion clip render exceeded ${totalTimeoutMs}ms.`)), totalTimeoutMs)
    : null
  const onParentAbort = () => renderAbort.abort(new ClipDomainError('motion-canceled', 'Motion clip render was canceled.'))
  signal?.addEventListener?.('abort', onParentAbort, { once: true })
  const onRenderAbort = () => {
    activeLoadReject?.(abortError())
    if (cdp) {
      cdp.close()
      cdp = null
    }
    if (!shuttingDownBrowser && browserChild) {
      killBrowserChild(browserChild)
    }
  }
  renderAbort.signal.addEventListener('abort', onRenderAbort, { once: true })

  try {
    sceneServer = await createSceneServer({
      html: spec.html,
      runtimeScript,
      resolvedAssets,
    })
    guardProxy = await createAirgapGuardProxy({
      allowedPort: sceneServer.port,
      capabilityToken: sceneServer.token,
    })

    await mkdir(tmpRoot, { recursive: true, mode: 0o700 })
    userDataDir = await mkdtemp(join(tmpRoot, 'motion-cdp-'))

    const args = buildAirgapBrowserArgs(userDataDir, {
      proxyUrl: guardProxy.proxyUrl,
      webgl: spec.webgl,
      width: spec.width,
      height: spec.height,
    })
    browserChild = spawnImpl(binPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    procs.add(browserChild)
    let browserStderr = ''
    browserChild.stderr?.on('data', (chunk) => {
      browserStderr = (browserStderr + String(chunk)).slice(-1200)
    })
    browserChild.on('error', (err) => {
      renderAbort.abort(new ClipDomainError('motion-render-failed', `Chromium failed to launch: ${err?.message ?? err}`))
    })
    browserChild.on('exit', (code, exitSignal) => {
      if (!shuttingDownBrowser && !renderAbort.signal.aborted) {
        renderAbort.abort(
          new ClipDomainError(
            'motion-render-failed',
            `Headless Chromium exited unexpectedly (code=${code ?? 'null'}, signal=${exitSignal ?? 'none'}): ${browserStderr.slice(-300)}`,
          ),
        )
      }
    })

    const endpoint = await discoverDevToolsEndpoint(userDataDir, { signal: renderAbort.signal, browserChild })
    if (renderAbort.signal.aborted) throw abortError()
    cdp = createCdpClient(`ws://127.0.0.1:${endpoint.port}${endpoint.wsPath}`)
    await cdp.ready()

    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })

    let pageException = null
    cdp.on('Runtime.exceptionThrown', (msg) => {
      const ex = msg?.params?.exceptionDetails
      const text = ex?.exception?.description || ex?.text || 'Uncaught scene exception'
      if (!pageException) pageException = String(text).slice(0, 600)
    })

    cdp.on('Fetch.requestPaused', async (msg) => {
      const reqId = msg?.params?.requestId
      const targetSid = msg?.sessionId || sessionId
      const url = msg?.params?.request?.url
      if (!reqId) return
      const ok = isAllowedSceneSubresourceUrl(url, { scenePort: sceneServer.port, capabilityToken: sceneServer.token })
      try {
        if (ok) {
          await cdp.send('Fetch.continueRequest', { requestId: reqId }, targetSid, 5000)
        } else {
          cdpBlockedCount += 1
          await cdp.send('Fetch.failRequest', { requestId: reqId, errorReason: 'BlockedByClient' }, targetSid, 5000)
        }
      } catch (err) {
        console.warn('[omnimux-clip] CDP Fetch handler warning:', err?.message ?? err)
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
        console.warn('[omnimux-clip] Child target Fetch attach warning:', err?.message ?? err)
      }
    })

    await cdp.send('Page.enable', {}, sessionId)
    await cdp.send('Runtime.enable', {}, sessionId)
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId)
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: spec.width,
      height: spec.height,
      deviceScaleFactor: 1,
      mobile: false,
      screenWidth: spec.width,
      screenHeight: spec.height,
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
    const navTimer = setTimeout(() => loadReject(new ClipDomainError('motion-render-timeout', 'Motion scene navigation timed out.')), NAV_TIMEOUT_MS)

    try {
      if (renderAbort.signal.aborted) throw abortError()
      const nav = await cdp.send('Page.navigate', { url: sceneServer.entryUrl }, sessionId, NAV_TIMEOUT_MS)
      if (nav?.errorText) {
        throw new ClipDomainError('motion-render-failed', `Navigation failed: ${nav.errorText}`)
      }
      await loadPromise
    } finally {
      activeLoadReject = null
      clearTimeout(navTimer)
      offLoad()
    }

    const waitReadyRes = await cdp.send('Runtime.evaluate', {
      expression: `(async () => {
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        const imgs = Array.from(document.images || []);
        await Promise.all(imgs.map((img) => img.complete ? Promise.resolve() : new Promise((r) => {
          img.addEventListener('load', r, { once: true });
          img.addEventListener('error', r, { once: true });
        })));
        if (window.__OMNIMUX_MOTION_ERRORS__ && window.__OMNIMUX_MOTION_ERRORS__.length > 0) {
          throw new Error(window.__OMNIMUX_MOTION_ERRORS__[0]);
        }
        return true;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    }, sessionId, 10_000)

    if (waitReadyRes?.exceptionDetails || pageException) {
      const detail = pageException || waitReadyRes?.exceptionDetails?.exception?.description || waitReadyRes?.exceptionDetails?.text || 'Scene setup threw an exception.'
      throw new ClipDomainError('motion-render-failed', `Motion scene initialization error: ${String(detail).slice(0, 600)}`)
    }

    const midIndex = Math.floor((spec.totalFrames - 1) / 2)
    const endIndex = spec.totalFrames - 1
    const previewBuffers = { start: null, mid: null, end: null }
    let releaseEncodeSlot = null

    try {
      releaseEncodeSlot = await defaultFfmpegPool.acquire({
        lane: 'media',
        signal: renderAbort.signal,
        errorCodes: { canceled: 'motion-canceled', failed: 'motion-render-failed' },
      })
      encoder = openFfmpegPngEncoder({
        bin: ff,
        fps: spec.fps,
        outputPath: outputMp4Path,
        timeoutMs: totalTimeoutMs,
        signal: renderAbort.signal,
        procs,
        spawnImpl,
      })

      for (let frame = 0; frame < spec.totalFrames; frame += 1) {
        if (renderAbort.signal.aborted) {
          throw renderAbort.signal.reason instanceof ClipDomainError
            ? renderAbort.signal.reason
            : new ClipDomainError('motion-canceled', 'Motion rendering canceled.')
        }
        const perStepTimeout = frame === 0 && spec.webgl ? Math.max(frameTimeoutMs, 15_000) : frameTimeoutMs
        const stepRes = await cdp.send('Runtime.evaluate', {
          expression: `window.__OMNIMUX_MOTION__.__step(${frame})`,
          awaitPromise: true,
          returnByValue: true,
        }, sessionId, perStepTimeout)

        if (stepRes?.exceptionDetails || pageException) {
          const msg = pageException || stepRes?.exceptionDetails?.exception?.description || stepRes?.exceptionDetails?.text || 'Frame error'
          throw new ClipDomainError('motion-render-failed', `Motion scene failed at frame ${frame}: ${String(msg).slice(0, 600)}`, { frameIndex: frame })
        }

        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
        }, sessionId, perStepTimeout)
        if (!shot?.data) {
          throw new ClipDomainError('motion-render-failed', `Empty screenshot returned at frame ${frame}.`, { frameIndex: frame })
        }
        const pngBuffer = Buffer.from(shot.data, 'base64')
        if (frame === 0) previewBuffers.start = pngBuffer
        if (frame === midIndex) previewBuffers.mid = pngBuffer
        if (frame === endIndex) previewBuffers.end = pngBuffer
        await encoder.writeFrame(pngBuffer)
      }

      await encoder.finish()
      encoder = null
    } finally {
      if (encoder) {
        await encoder.abort().catch((err) => {
          console.warn('[omnimux-clip] Motion encoder abort cleanup error:', err?.message ?? err)
        })
        encoder = null
      }
      releaseEncodeSlot?.()
      releaseEncodeSlot = null
    }

    const probe = await probeRenderedMp4({
      bin: ff,
      filePath: outputMp4Path,
      expectedWidth: spec.width,
      expectedHeight: spec.height,
      expectedFrames: spec.totalFrames,
      expectedDurationSec: spec.durationSec,
      fps: spec.fps,
      signal: renderAbort.signal,
      procs,
    })

    return {
      probe,
      previewBuffers: {
        start: previewBuffers.start,
        mid: previewBuffers.mid ?? previewBuffers.start,
        end: previewBuffers.end ?? previewBuffers.start,
      },
      blockedRequests: guardProxy.stats.blockedCount + cdpBlockedCount,
      ffmpegVersion: ff.version,
    }
  } finally {
    shuttingDownBrowser = true
    if (deadlineTimer) clearTimeout(deadlineTimer)
    signal?.removeEventListener?.('abort', onParentAbort)
    renderAbort.signal.removeEventListener('abort', onRenderAbort)
    if (encoder) {
      await encoder.abort().catch((err) => {
        console.warn('[omnimux-clip] Motion encoder abort cleanup error:', err?.message ?? err)
      })
    }
    if (cdp) cdp.close()
    if (browserChild) {
      procs.delete(browserChild)
      killBrowserChild(browserChild)
    }
    if (guardProxy) {
      await guardProxy.close().catch((err) => {
        console.warn('[omnimux-clip] Airgap proxy teardown warning:', err?.message ?? err)
      })
    }
    if (sceneServer) {
      await sceneServer.close().catch((err) => {
        console.warn('[omnimux-clip] Scene server teardown warning:', err?.message ?? err)
      })
    }
    if (userDataDir) {
      await rm(userDataDir, { recursive: true, force: true, maxRetries: 3 }).catch((err) => {
        console.warn('[omnimux-clip] Motion temp profile cleanup warning:', err?.message ?? err)
      })
    }
  }
}
