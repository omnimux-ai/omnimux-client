/**
 * Shared async disk thumbnail cache for local media preview routes.
 *
 * Uses zero static external imports so bundled `lib/host-kit.js` artifacts stay
 * self-contained (node:* builtins only). Resolves `sharp` dynamically from the
 * host runtime when present, falls back to macOS `/usr/bin/sips`, and returns
 * `null` on unsupported/small/corrupt inputs so callers stream the original file.
 */
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const THUMB_WIDTH_BUCKETS = Object.freeze([160, 256, 384, 512, 768])
export const THUMB_MIN_SOURCE_BYTES = 40 * 1024

const THUMB_MAX_REQUEST_WIDTH = 4096
const THUMB_MAX_INPUT_PIXELS = 64 * 1024 * 1024
const THUMB_WEBP_QUALITY = 78
const THUMB_JPEG_QUALITY = '78'
const SIPS_TIMEOUT_MS = 10_000
const TOUCH_INTERVAL_MS = 60 * 60 * 1000
const PRUNE_MIN_INTERVAL_MS = 30 * 1000
const PRUNE_EVERY_WRITES = 32
const TMP_ORPHAN_MAX_AGE_MS = 10 * 60 * 1000
const CACHE_KEY_VERSION = 'v1'

const THUMBNAILABLE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/avif',
  'image/tiff',
  'image/bmp',
  'image/heic',
  'image/heif',
])

const CACHE_FILE_EXT_RE = /\.(webp|jpg)$/i

function moduleDirOf() {
  try {
    return dirname(fileURLToPath(import.meta.url))
  } catch {
    return process.cwd()
  }
}

/**
 * Parse a `?w=` preview query parameter and quantize upward to the nearest
 * canonical width bucket so disk cache keys stay bounded.
 *
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseThumbWidth(raw) {
  if (raw === null || raw === undefined) return null
  const text = String(raw).trim()
  if (!/^\d+$/.test(text)) return null
  const parsed = Number(text)
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > THUMB_MAX_REQUEST_WIDTH) return null
  const clamped = Math.min(768, Math.max(160, parsed))
  for (const bucket of THUMB_WIDTH_BUCKETS) {
    if (bucket >= clamped) return bucket
  }
  return 768
}

/**
 * Return `true` only for raster still-image MIME types suitable for thumbnailing.
 * Excludes SVG (vector/sandboxed), GIF (animated), video, and audio.
 *
 * @param {unknown} mime
 * @returns {boolean}
 */
export function isThumbnailableImageMime(mime) {
  if (typeof mime !== 'string' || mime.trim() === '') return false
  const base = mime.split(';')[0].trim().toLowerCase()
  return THUMBNAILABLE_IMAGE_MIMES.has(base)
}

function buildSharpPackageName() {
  return ['sh', 'arp'].join('')
}

let sharpLookupDone = false
let cachedSharp = null

function defaultLoadSharp() {
  if (sharpLookupDone) return cachedSharp
  sharpLookupDone = true
  const pkgName = buildSharpPackageName()
  const moduleDir = moduleDirOf()
  const candidates = [
    process.cwd(),
    moduleDir,
    resolve(moduleDir, '..'),
    resolve(moduleDir, '..', '..'),
    resolve(moduleDir, '..', 'omnimux'),
    resolve(moduleDir, '..', '..', 'omnimux'),
  ]
  const resourcesPath = typeof process.resourcesPath === 'string' ? process.resourcesPath : ''
  if (resourcesPath) {
    candidates.push(
      resourcesPath,
      join(resourcesPath, 'app.asar'),
      join(resourcesPath, 'app.asar.unpacked'),
    )
  }
  const req = createRequire(import.meta.url)
  for (const root of candidates) {
    try {
      const resolved = req.resolve(pkgName, { paths: [root] })
      const mod = req(resolved)
      const fn = mod && typeof mod === 'object' && 'default' in mod ? mod.default : mod
      if (typeof fn === 'function') {
        cachedSharp = fn
        return cachedSharp
      }
    } catch {
      // Try next host search root.
    }
  }
  return null
}

async function defaultRunSips({ sourcePath, outputPath, width }) {
  if (process.platform !== 'darwin') return false
  await execFileAsync(
    '/usr/bin/sips',
    ['-Z', String(width), '-s', 'format', 'jpeg', '-s', 'formatOptions', THUMB_JPEG_QUALITY, sourcePath, '--out', outputPath],
    { timeout: SIPS_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 },
  )
  const info = await stat(outputPath)
  return info.isFile() && info.size > 0
}

function makeCacheKey(sourcePath, size, mtimeMs, width) {
  const safeSize = Number.isFinite(size) ? Math.floor(Number(size)) : 0
  const safeMtime = Number.isFinite(mtimeMs) ? Math.floor(Number(mtimeMs)) : 0
  return createHash('sha256')
    .update(`${sourcePath}\0${safeSize}\0${safeMtime}\0w${width}\0${CACHE_KEY_VERSION}`)
    .digest('hex')
    .slice(0, 32)
}

function errMessage(err) {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Create a bounded async LRU disk cache for resized preview thumbnails.
 *
 * @param {{
 *   cacheDir?: string,
 *   maxEntries?: number,
 *   maxBytes?: number,
 *   maxConcurrency?: number,
 *   minSourceBytes?: number,
 *   loadSharp?: () => unknown,
 *   runSips?: (args: { sourcePath: string, outputPath: string, width: number }) => Promise<boolean>,
 *   onWarn?: (message: string, err?: unknown) => void,
 * }} [opts]
 */
export function createMediaThumbnailCache(opts = {}) {
  const cacheDir = typeof opts.cacheDir === 'string' && opts.cacheDir.trim() !== '' ? opts.cacheDir.trim() : ''
  const maxEntries = Number.isFinite(opts.maxEntries) && opts.maxEntries > 0 ? Math.floor(opts.maxEntries) : 512
  const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? Math.floor(opts.maxBytes) : 128 * 1024 * 1024
  const maxConcurrency = Number.isFinite(opts.maxConcurrency) && opts.maxConcurrency > 0 ? Math.floor(opts.maxConcurrency) : 4
  const minSourceBytes = Number.isFinite(opts.minSourceBytes) && opts.minSourceBytes >= 0 ? Math.floor(opts.minSourceBytes) : THUMB_MIN_SOURCE_BYTES
  const resolveSharp = typeof opts.loadSharp === 'function' ? opts.loadSharp : defaultLoadSharp
  const runSips = typeof opts.runSips === 'function' ? opts.runSips : defaultRunSips
  const warn = typeof opts.onWarn === 'function'
    ? opts.onWarn
    : (message, err) => { console.warn('[media-thumbnail]', message, errMessage(err)) }

  /** @type {Map<string, { promise: Promise<object | null>, callers: Set<{ aborted: boolean }>, cancelQueued: (() => void) | null, started: boolean }>} */
  const inFlight = new Map()
  /** @type {Array<{ run: () => void, abort: () => void, cleanup?: () => void }>} */
  const queue = []
  let activeCount = 0
  let cacheDirReady = false
  let writesSincePrune = 0
  let lastPruneAt = 0
  let pruneInFlight = null

  async function ensureCacheDir() {
    if (cacheDirReady) return
    await mkdir(cacheDir, { recursive: true, mode: 0o700 })
    cacheDirReady = true
  }

  function drainQueue() {
    while (activeCount < maxConcurrency && queue.length > 0) {
      const task = queue.shift()
      if (!task) continue
      task.cleanup?.()
      activeCount += 1
      task.run()
    }
  }

  function runWithSlot(fn, flight) {
    return new Promise((resolveTask) => {
      const finish = () => {
        activeCount = Math.max(0, activeCount - 1)
        drainQueue()
      }
      const start = () => {
        flight.started = true
        flight.cancelQueued = null
        Promise.resolve()
          .then(fn)
          .then(resolveTask, (err) => {
            warn('thumbnail worker failed:', err)
            resolveTask(null)
          })
          .finally(finish)
      }
      if (activeCount < maxConcurrency) {
        activeCount += 1
        start()
        return
      }
      const entry = {
        run: start,
        abort: () => {
          const idx = queue.indexOf(entry)
          if (idx >= 0) queue.splice(idx, 1)
          flight.cancelQueued = null
          resolveTask(null)
        },
        cleanup: undefined,
      }
      flight.cancelQueued = () => entry.abort()
      queue.push(entry)
    })
  }

  function waitForCaller(flight, signal) {
    return new Promise((resolveCaller) => {
      const caller = { aborted: false }
      flight.callers.add(caller)
      let settled = false
      const settle = (value) => {
        if (settled) return
        settled = true
        flight.callers.delete(caller)
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort)
        }
        resolveCaller(value)
      }
      const onAbort = () => {
        caller.aborted = true
        settle(null)
        if (!flight.started && flight.callers.size === 0 && typeof flight.cancelQueued === 'function') {
          flight.cancelQueued()
        }
      }
      if (signal?.aborted) {
        onAbort()
        return
      }
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true })
      }
      flight.promise.then(
        (result) => settle(result),
        (err) => {
          warn('thumbnail caller wait failed:', err)
          settle(null)
        },
      )
    })
  }

  async function pruneCacheUnlocked() {
    let names
    try {
      names = await readdir(cacheDir)
    } catch (err) {
      if (err?.code !== 'ENOENT') warn('cache prune readdir failed:', err)
      return
    }
    const entries = []
    let totalBytes = 0
    for (const name of names) {
      const fullPath = join(cacheDir, name)
      if (name.startsWith('.tmp-')) {
        try {
          const info = await stat(fullPath)
          if (info.isFile() && Date.now() - (Number(info.mtimeMs) || 0) > TMP_ORPHAN_MAX_AGE_MS) {
            await rm(fullPath, { force: true }).catch((err) => {
              if (err?.code !== 'ENOENT') warn('cache orphan tmp rm failed:', err)
            })
          }
        } catch (err) {
          if (err?.code !== 'ENOENT') warn('cache orphan tmp stat failed:', err)
        }
        continue
      }
      if (!CACHE_FILE_EXT_RE.test(name)) continue
      try {
        const info = await stat(fullPath)
        if (!info.isFile()) continue
        entries.push({ path: fullPath, size: Number(info.size) || 0, mtimeMs: Number(info.mtimeMs) || 0 })
        totalBytes += Number(info.size) || 0
      } catch (err) {
        if (err?.code !== 'ENOENT') warn('cache prune stat failed:', err)
      }
    }
    if (entries.length <= maxEntries && totalBytes <= maxBytes) return
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
    let remainingCount = entries.length
    for (const entry of entries) {
      if (remainingCount <= maxEntries && totalBytes <= maxBytes) break
      await rm(entry.path, { force: true }).catch((err) => {
        warn('cache prune rm failed:', err)
      })
      remainingCount -= 1
      totalBytes -= entry.size
    }
  }

  function maybeSchedulePrune() {
    writesSincePrune += 1
    const now = Date.now()
    if (pruneInFlight) return
    if (writesSincePrune < PRUNE_EVERY_WRITES && now - lastPruneAt < PRUNE_MIN_INTERVAL_MS) return
    writesSincePrune = 0
    lastPruneAt = now
    pruneInFlight = pruneCacheUnlocked().finally(() => {
      pruneInFlight = null
    })
  }

  async function touchIfStale(filePath, mtimeMs) {
    if (Date.now() - mtimeMs <= TOUCH_INTERVAL_MS) return
    const now = new Date()
    await utimes(filePath, now, now).catch((err) => {
      if (err?.code !== 'ENOENT') warn('cache touch failed:', err)
    })
  }

  async function probeCached(key) {
    const candidates = [
      { path: join(cacheDir, `${key}.webp`), mime: 'image/webp' },
      { path: join(cacheDir, `${key}.jpg`), mime: 'image/jpeg' },
    ]
    for (const candidate of candidates) {
      try {
        const info = await stat(candidate.path)
        if (info.isFile() && info.size > 0) {
          const mtimeMs = Number(info.mtimeMs) || 0
          void touchIfStale(candidate.path, mtimeMs)
          return {
            absolutePath: candidate.path,
            mime: candidate.mime,
            size: Number(info.size) || 0,
            mtimeMs,
            etag: `"${key}"`,
            cached: true,
          }
        }
      } catch (err) {
        if (err?.code !== 'ENOENT') warn('cache probe failed:', err)
      }
    }
    return null
  }

  async function encodeThumbnail({ sourcePath, sourceSize, width, key }) {
    await ensureCacheDir()
    const nonce = `${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
    const sharpFn = await Promise.resolve(resolveSharp())
    if (typeof sharpFn === 'function') {
      const tmpPath = join(cacheDir, `.tmp-${nonce}.webp`)
      const destPath = join(cacheDir, `${key}.webp`)
      try {
        await sharpFn(sourcePath, { limitInputPixels: THUMB_MAX_INPUT_PIXELS, failOn: 'none' })
          .rotate()
          .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: THUMB_WEBP_QUALITY, effort: 2 })
          .toFile(tmpPath)
        const outInfo = await stat(tmpPath)
        const outSize = Number(outInfo.size) || 0
        if (!outInfo.isFile() || outSize === 0 || (Number.isFinite(sourceSize) && sourceSize > 0 && outSize >= sourceSize)) {
          await rm(tmpPath, { force: true }).catch((cleanupErr) => {
            if (cleanupErr?.code !== 'ENOENT') warn('tmp cleanup failed:', cleanupErr)
          })
          return null
        }
        await rename(tmpPath, destPath)
        maybeSchedulePrune()
        return {
          absolutePath: destPath,
          mime: 'image/webp',
          size: outSize,
          mtimeMs: Number(outInfo.mtimeMs) || Date.now(),
          etag: `"${key}"`,
          cached: false,
        }
      } catch (err) {
        await rm(tmpPath, { force: true }).catch((cleanupErr) => {
          if (cleanupErr?.code !== 'ENOENT') warn('tmp cleanup failed:', cleanupErr)
        })
        warn('sharp encode failed:', err)
        return null
      }
    }

    if (process.platform !== 'darwin' && opts.runSips === undefined) return null
    const tmpPath = join(cacheDir, `.tmp-${nonce}.jpg`)
    const destPath = join(cacheDir, `${key}.jpg`)
    try {
      const ok = await runSips({ sourcePath, outputPath: tmpPath, width })
      if (!ok) {
        await rm(tmpPath, { force: true }).catch((cleanupErr) => {
          if (cleanupErr?.code !== 'ENOENT') warn('tmp cleanup failed:', cleanupErr)
        })
        return null
      }
      const outInfo = await stat(tmpPath)
      const outSize = Number(outInfo.size) || 0
      if (!outInfo.isFile() || outSize === 0 || (Number.isFinite(sourceSize) && sourceSize > 0 && outSize >= sourceSize)) {
        await rm(tmpPath, { force: true }).catch((cleanupErr) => {
          if (cleanupErr?.code !== 'ENOENT') warn('tmp cleanup failed:', cleanupErr)
        })
        return null
      }
      await rename(tmpPath, destPath)
      maybeSchedulePrune()
      return {
        absolutePath: destPath,
        mime: 'image/jpeg',
        size: outSize,
        mtimeMs: Number(outInfo.mtimeMs) || Date.now(),
        etag: `"${key}"`,
        cached: false,
      }
    } catch (err) {
      await rm(tmpPath, { force: true }).catch((cleanupErr) => {
        if (cleanupErr?.code !== 'ENOENT') warn('tmp cleanup failed:', cleanupErr)
      })
      warn('sips encode failed:', err)
      return null
    }
  }

  /**
   * Look up or generate a cached thumbnail for a local raster image.
   * Returns `null` when skipped, aborted while queued, unavailable, or failed.
   *
   * @param {{
   *   sourcePath: string,
   *   mime: string,
   *   size?: number,
   *   mtimeMs?: number,
   *   width: number,
   *   signal?: AbortSignal,
   * }} req
   */
  async function getThumbnail(req) {
    if (!cacheDir || !req || typeof req.sourcePath !== 'string' || req.sourcePath === '') return null
    if (!isThumbnailableImageMime(req.mime)) return null
    const width = Number(req.width)
    if (!Number.isFinite(width) || width <= 0) return null
    const sourceSize = Number.isFinite(req.size) ? Number(req.size) : NaN
    if (Number.isFinite(sourceSize) && sourceSize <= minSourceBytes) return null
    if (req.signal?.aborted) return null

    const key = makeCacheKey(req.sourcePath, sourceSize, req.mtimeMs, width)
    const cached = await probeCached(key)
    if (cached) return cached
    if (req.signal?.aborted) return null

    const existing = inFlight.get(key)
    if (existing) return waitForCaller(existing, req.signal)

    const flight = {
      promise: Promise.resolve(null),
      callers: new Set(),
      cancelQueued: null,
      started: false,
    }
    const work = runWithSlot(async () => {
      const hitAfterWait = await probeCached(key)
      if (hitAfterWait) return hitAfterWait
      return encodeThumbnail({ sourcePath: req.sourcePath, sourceSize, width, key })
    }, flight).finally(() => {
      if (inFlight.get(key) === flight) inFlight.delete(key)
    })
    flight.promise = work

    inFlight.set(key, flight)
    return waitForCaller(flight, req.signal)
  }

  return { getThumbnail }
}
