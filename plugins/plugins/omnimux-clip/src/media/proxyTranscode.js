/**
 * Async Host-side local FFmpeg proxy transcoding service with bounded LRU disk cache.
 * Zero sync file I/O on the Host main thread; restricts FFmpeg input protocols to `file,pipe`,
 * deduplicates concurrent jobs by `(sourceSha256, preset)`, and only cancels a shared encode
 * when every waiting caller has aborted.
 */
import { createHash, randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ClipDomainError } from '../errors.js'
import { FFMPEG_PROTOCOL_WHITELIST, resolveFfmpegBinAsync, runControlled } from '../motion/ffmpegPipe.js'
import { sniffMime } from './clipVault.js'
import { probeMediaStreams } from './contactSheet.js'

const SHA256_RE = /^[a-f0-9]{64}$/
const PROXY_CACHE_FILE_RE = /^([a-f0-9]{64})-(low|medium|high)\.mp4$/
const DEFAULT_MAX_CACHE_BYTES = 2 * 1024 * 1024 * 1024
const DEFAULT_MAX_CACHE_ENTRIES = 128
const DEFAULT_TIMEOUT_MS = 180_000
const STREAM_CHUNK_BYTES = 256 * 1024
const NOFOLLOW_READ = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
const NOFOLLOW_WRITE_EXCL = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0)

export const PROXY_PRESET_SPECS = Object.freeze({
  low: Object.freeze({
    maxLong: 960,
    maxShort: 540,
    ffmpegPreset: 'ultrafast',
    crf: 30,
    audioBitrate: 96,
  }),
  medium: Object.freeze({
    maxLong: 1280,
    maxShort: 720,
    ffmpegPreset: 'veryfast',
    crf: 26,
    audioBitrate: 128,
  }),
  high: Object.freeze({
    maxLong: 1920,
    maxShort: 1080,
    ffmpegPreset: 'fast',
    crf: 23,
    audioBitrate: 192,
  }),
})

export const PROXY_PRESET_IDS = Object.freeze(['low', 'medium', 'high'])

export function normalizeProxyPreset(raw) {
  if (raw === undefined || raw === null || raw === '') return 'medium'
  if (typeof raw === 'string' && Object.hasOwn(PROXY_PRESET_SPECS, raw)) return raw
  throw ClipDomainError.invalidJson(`Invalid proxy preset: ${String(raw)}. Expected low, medium, or high.`)
}

function assertSha256(value) {
  if (typeof value !== 'string' || !SHA256_RE.test(value)) {
    throw ClipDomainError.invalidJson('A 64-character lowercase SHA-256 source digest is required.')
  }
  return value
}

/**
 * Orientation-aware downscale without upscaling; outputs even H.264-compatible dimensions.
 */
export function computeProxyDimensions(width, height, preset = 'medium') {
  const safePreset = normalizeProxyPreset(preset)
  const spec = PROXY_PRESET_SPECS[safePreset]
  const w = Number(width)
  const h = Number(height)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new ClipDomainError('unsupported-media', 'Source video dimensions are invalid.')
  }
  const isPortrait = h > w
  const maxW = isPortrait ? spec.maxShort : spec.maxLong
  const maxH = isPortrait ? spec.maxLong : spec.maxShort
  const scale = Math.min(1, maxW / w, maxH / h)
  return {
    width: Math.max(2, Math.floor((w * scale) / 2) * 2),
    height: Math.max(2, Math.floor((h * scale) / 2) * 2),
  }
}

export async function probeProxyCapabilities({ bin, signal, runChild } = {}) {
  const resolved = bin ?? await resolveFfmpegBinAsync({ signal, runChild })
  if (!resolved || resolved.missing) {
    return {
      available: false,
      presets: [...PROXY_PRESET_IDS],
      reason: 'ffmpeg-missing',
      ...(typeof resolved?.installHint === 'string' && resolved.installHint ? { runtimeHint: resolved.installHint } : {}),
    }
  }
  return {
    available: true,
    presets: [...PROXY_PRESET_IDS],
  }
}

async function ensureSafeDir(dirPath) {
  await mkdir(dirPath, { recursive: true, mode: 0o700 })
  const info = await lstat(dirPath)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw ClipDomainError.pathDenied('Proxy cache directory must be a regular directory.')
  }
  return realpath(dirPath)
}

function assertInsideRoot(realRoot, candidate) {
  const root = resolve(realRoot)
  const target = resolve(candidate)
  if (target !== root && !target.startsWith(root + sep)) {
    throw ClipDomainError.pathDenied('Proxy cache path escapes the managed proxy directory.')
  }
  return target
}

async function verifyRegularCacheFile(realRoot, filePath) {
  assertInsideRoot(realRoot, filePath)
  const linkInfo = await lstat(filePath)
  if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) {
    throw ClipDomainError.pathDenied('Proxy cache entry must be a regular file.')
  }
  const realFile = await realpath(filePath)
  assertInsideRoot(realRoot, realFile)
  return { realFile, info: linkInfo }
}

async function hashFileAsync(filePath, signal) {
  const hash = createHash('sha256')
  const fh = await open(filePath, NOFOLLOW_READ)
  let stream
  const onAbort = () => stream?.destroy(ClipDomainError.canceled('Proxy verification was canceled.'))
  try {
    const info = await fh.stat()
    if (!info.isFile()) {
      throw ClipDomainError.pathDenied('Proxy cache entry must be a regular file.')
    }
    stream = fh.createReadStream({ highWaterMark: STREAM_CHUNK_BYTES, autoClose: false })
    signal?.addEventListener?.('abort', onAbort, { once: true })
    for await (const chunk of stream) {
      signal?.throwIfAborted?.()
      hash.update(chunk)
    }
  } finally {
    signal?.removeEventListener?.('abort', onAbort)
    stream?.destroy()
    await fh.close()
  }
  return hash.digest('hex')
}

async function readHeadBytes(filePath, maxBytes = 512) {
  const fh = await open(filePath, NOFOLLOW_READ)
  try {
    const info = await fh.stat()
    if (!info.isFile()) {
      throw ClipDomainError.pathDenied('Proxy cache entry must be a regular file.')
    }
    const buf = Buffer.allocUnsafe(maxBytes)
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    await fh.close()
  }
}

async function readJsonFileNoFollow(filePath) {
  const fh = await open(filePath, NOFOLLOW_READ)
  try {
    const info = await fh.stat()
    if (!info.isFile()) {
      throw ClipDomainError.pathDenied('Proxy cache metadata must be a regular file.')
    }
    return JSON.parse(await fh.readFile('utf8'))
  } finally {
    await fh.close()
  }
}

async function moveFileAtomic(src, dest, realRoot) {
  assertInsideRoot(realRoot, dest)
  try {
    await rename(src, dest)
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
    const destTmp = join(realRoot, `.proxy-${randomUUID()}.tmp`)
    let srcFh
    let destFh
    try {
      srcFh = await open(src, NOFOLLOW_READ)
      const srcInfo = await srcFh.stat()
      if (!srcInfo.isFile()) {
        throw ClipDomainError.pathDenied('Proxy temp output must be a regular file.')
      }
      destFh = await open(destTmp, NOFOLLOW_WRITE_EXCL, 0o600)
      await pipeline(
        srcFh.createReadStream({ highWaterMark: STREAM_CHUNK_BYTES, autoClose: false }),
        destFh.createWriteStream({ autoClose: false }),
      )
      await srcFh.close()
      srcFh = null
      await destFh.close()
      destFh = null
      await rename(destTmp, dest)
      await rm(src, { force: true })
    } catch (copyError) {
      await srcFh?.close().catch(() => undefined)
      await destFh?.close().catch(() => undefined)
      await rm(destTmp, { force: true }).catch(() => undefined)
      throw copyError
    }
  }
}

function makeRangeOpener(realRoot, filePath, expectedSize, activeReaders) {
  const readerKey = resolve(filePath)
  return async function* openRange(start, end, signal) {
    activeReaders.set(readerKey, (activeReaders.get(readerKey) ?? 0) + 1)
    let fh
    let stream
    const onAbort = () => stream?.destroy(ClipDomainError.canceled('Proxy stream was canceled.'))
    try {
      signal?.throwIfAborted?.()
      const { realFile } = await verifyRegularCacheFile(realRoot, filePath)
      signal?.throwIfAborted?.()
      fh = await open(realFile, NOFOLLOW_READ)
      const opened = await fh.stat()
      if (!opened.isFile() || opened.size !== expectedSize) {
        throw new ClipDomainError('media-changed', 'Cached proxy file changed before streaming.')
      }
      if (expectedSize === 0 || start > end) return
      stream = fh.createReadStream({
        start,
        end,
        highWaterMark: STREAM_CHUNK_BYTES,
        autoClose: false,
      })
      signal?.addEventListener?.('abort', onAbort, { once: true })
      for await (const chunk of stream) {
        if (signal?.aborted) break
        yield chunk
      }
    } finally {
      signal?.removeEventListener?.('abort', onAbort)
      stream?.destroy()
      await fh?.close().catch(() => undefined)
      const nextCount = (activeReaders.get(readerKey) ?? 1) - 1
      if (nextCount <= 0) activeReaders.delete(readerKey)
      else activeReaders.set(readerKey, nextCount)
    }
  }
}

function waitForSignalAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(ClipDomainError.canceled('Proxy transcode was canceled.'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(ClipDomainError.canceled('Proxy transcode was canceled.'))
    signal.addEventListener?.('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener?.('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener?.('abort', onAbort)
        reject(error)
      },
    )
  })
}

function waitForJob(job, signal) {
  job.waiters += 1
  if (!signal) {
    return job.promise.finally(() => {
      job.waiters = Math.max(0, job.waiters - 1)
    })
  }
  if (signal.aborted) {
    job.waiters = Math.max(0, job.waiters - 1)
    if (job.waiters === 0) job.controller.abort()
    return Promise.reject(ClipDomainError.canceled('Proxy transcode was canceled.'))
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const release = () => {
      if (settled) return
      settled = true
      signal.removeEventListener?.('abort', onAbort)
      job.waiters = Math.max(0, job.waiters - 1)
    }
    const onAbort = () => {
      release()
      if (job.waiters === 0) job.controller.abort()
      reject(ClipDomainError.canceled('Proxy transcode was canceled.'))
    }
    signal.addEventListener?.('abort', onAbort, { once: true })
    job.promise.then(
      (result) => {
        if (settled) return
        release()
        resolve(result)
      },
      (error) => {
        if (settled) return
        release()
        reject(error)
      },
    )
  })
}

export function createProxyTranscodeService({
  paths,
  maxCacheBytes = DEFAULT_MAX_CACHE_BYTES,
  maxCacheEntries = DEFAULT_MAX_CACHE_ENTRIES,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  bin,
  runChild,
} = {}) {
  const proxiesDir = paths.proxiesDir ?? join(paths.dir, 'proxies')
  const tmpDir = paths.tmpDir ?? join(paths.dir, 'tmp')
  const inFlight = new Map()
  const activeControllers = new Set()
  const activeReaders = new Map()

  const cachePathsInRoot = (root, sourceSha256, preset) => {
    const base = `${sourceSha256}-${preset}`
    return {
      mp4Path: join(root, `${base}.mp4`),
      metaPath: join(root, `${base}.meta.json`),
    }
  }

  async function pruneProxyCache({ keepFile } = {}) {
    let realRoot
    try {
      realRoot = await ensureSafeDir(proxiesDir)
    } catch {
      return
    }
    const entries = await readdir(realRoot, { withFileTypes: true })
    const videos = []
    for (const entry of entries) {
      const match = entry.name.match(PROXY_CACHE_FILE_RE)
      if (!match) continue
      const mp4Path = join(realRoot, entry.name)
      const metaPath = join(realRoot, entry.name.replace(/\.mp4$/, '.meta.json'))
      try {
        const info = await lstat(mp4Path)
        if (info.isSymbolicLink() || !info.isFile()) continue
        const metaInfo = await lstat(metaPath).catch(() => null)
        const metaMtime = metaInfo && !metaInfo.isSymbolicLink() && metaInfo.isFile() ? metaInfo.mtimeMs : 0
        videos.push({
          mp4Path,
          metaPath,
          size: info.size,
          mtimeMs: Math.max(info.mtimeMs, metaMtime),
          protected: Boolean(
            (keepFile && resolve(mp4Path) === resolve(keepFile))
            || (activeReaders.get(resolve(mp4Path)) ?? 0) > 0,
          ),
        })
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          console.warn('[omnimux-clip] Proxy cache stat skipped:', err?.code ?? err?.message)
        }
      }
    }
    let totalBytes = videos.reduce((sum, item) => sum + item.size, 0)
    let count = videos.length
    const evictable = videos.filter((item) => !item.protected).sort((a, b) => a.mtimeMs - b.mtimeMs)
    for (const item of evictable) {
      if (totalBytes <= maxCacheBytes && count <= maxCacheEntries) break
      await rm(item.mp4Path, { force: true }).catch(() => undefined)
      await rm(item.metaPath, { force: true }).catch(() => undefined)
      totalBytes -= item.size
      count -= 1
    }
  }

  async function readCachedProxy({ sourceSha256, preset = 'medium', signal } = {}) {
    const cleanSha = assertSha256(sourceSha256)
    const cleanPreset = normalizeProxyPreset(preset)
    signal?.throwIfAborted?.()
    let realRoot
    try {
      realRoot = await ensureSafeDir(proxiesDir)
    } catch (error) {
      if (error instanceof ClipDomainError) throw error
      return null
    }
    const { mp4Path, metaPath } = cachePathsInRoot(realRoot, cleanSha, cleanPreset)
    let verifiedMp4
    let verifiedMeta
    try {
      verifiedMp4 = await verifyRegularCacheFile(realRoot, mp4Path)
      verifiedMeta = await verifyRegularCacheFile(realRoot, metaPath)
    } catch (error) {
      if (error instanceof ClipDomainError && error.code === 'path-denied') throw error
      if (error?.code !== 'ENOENT') {
        console.warn('[omnimux-clip] Proxy cache metadata check failed:', error?.code ?? error?.message)
      }
      return null
    }
    if (verifiedMp4.info.size <= 0) return null
    let meta
    try {
      meta = await readJsonFileNoFollow(verifiedMeta.realFile)
    } catch (error) {
      if (error instanceof ClipDomainError && error.code === 'path-denied') throw error
      if (error?.code !== 'ENOENT') {
        console.warn('[omnimux-clip] Proxy cache metadata read failed:', error?.code ?? error?.message)
      }
      return null
    }
    if (
      meta?.sourceSha256 !== cleanSha
      || meta?.preset !== cleanPreset
      || meta?.size !== verifiedMp4.info.size
      || Math.abs(Number(meta?.mtimeMs) - verifiedMp4.info.mtimeMs) > 1
      || !SHA256_RE.test(meta?.proxySha256 ?? '')
    ) {
      return null
    }
    // Touch only the metadata file's mtime for LRU recency so the MP4's mtimeMs stays
    // immutable and concurrent cache hits never observe a transient metadata mismatch.
    const now = new Date()
    await utimes(verifiedMeta.realFile, now, now).catch(() => undefined)
    return {
      filePath: verifiedMp4.realFile,
      size: verifiedMp4.info.size,
      proxySha256: meta.proxySha256,
      sourceSha256: cleanSha,
      preset: cleanPreset,
      width: Number(meta.width) || 0,
      height: Number(meta.height) || 0,
      ...(Number.isFinite(Number(meta.duration)) ? { duration: Number(meta.duration) } : {}),
      ...(Number.isFinite(Number(meta.frameRate)) ? { frameRate: Number(meta.frameRate) } : {}),
      codec: 'h264',
      cached: true,
      openRange: makeRangeOpener(realRoot, verifiedMp4.realFile, verifiedMp4.info.size, activeReaders),
    }
  }

  async function runEncode({ sourcePath, cleanSha, cleanPreset, overrideBin, overrideRunChild, sharedSignal }) {
    sharedSignal?.throwIfAborted?.()
    const effectiveRunChild = overrideRunChild ?? runChild
    const realRoot = await ensureSafeDir(proxiesDir)
    await ensureSafeDir(tmpDir)
    const resolvedBin = overrideBin ?? bin ?? await resolveFfmpegBinAsync({ signal: sharedSignal, runChild: effectiveRunChild })
    if (!resolvedBin || resolvedBin.missing) {
      throw new ClipDomainError(
        'ffmpeg-missing',
        'Local FFmpeg is unavailable to generate preview proxies.',
        resolvedBin?.installHint ? { runtimeHint: resolvedBin.installHint } : undefined,
      )
    }
    let probe
    try {
      probe = await probeMediaStreams({
        bin: resolvedBin,
        filePath: sourcePath,
        signal: sharedSignal,
        runChild: effectiveRunChild,
      })
    } catch (error) {
      if (sharedSignal?.aborted || error?.code === 'canceled') {
        throw ClipDomainError.canceled('Proxy transcode was canceled.')
      }
      if (error?.code === 'ffmpeg-missing') {
        throw new ClipDomainError(
          'ffmpeg-missing',
          'Local FFmpeg is unavailable to generate preview proxies.',
          resolvedBin?.installHint ? { runtimeHint: resolvedBin.installHint } : undefined,
        )
      }
      console.warn('[omnimux-clip] Proxy probe failed:', error?.code ?? error?.message ?? error)
      throw new ClipDomainError('proxy-transcode-failed', 'Could not inspect the source video for preview proxy transcoding.')
    }
    if (probe.kind !== 'video' || !probe.width || !probe.height) {
      throw new ClipDomainError('unsupported-media', 'Only video files can generate preview proxies.')
    }
    const { width: outW, height: outH } = computeProxyDimensions(probe.width, probe.height, cleanPreset)
    const spec = PROXY_PRESET_SPECS[cleanPreset]
    const tempOutPath = join(tmpDir, `proxy-${randomUUID()}.mp4`)
    const metaTmpPath = join(realRoot, `.meta-${randomUUID()}.tmp`)
    const { mp4Path, metaPath } = cachePathsInRoot(realRoot, cleanSha, cleanPreset)
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
      '-i', sourcePath,
      '-map', '0:v:0',
      ...(probe.hasAudio ? ['-map', '0:a:0?'] : ['-an']),
      '-vf', `scale=${outW}:${outH}:flags=fast_bilinear,format=yuv420p`,
      '-c:v', 'libx264',
      '-preset', spec.ffmpegPreset,
      '-crf', String(spec.crf),
      '-g', '30',
      '-keyint_min', '15',
      '-sc_threshold', '0',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      ...(probe.hasAudio ? ['-c:a', 'aac', '-b:a', `${spec.audioBitrate}k`, '-ac', '2', '-ar', '48000'] : []),
      tempOutPath,
    ]

    try {
      try {
        await runControlled({
          cmd: resolvedBin.ffmpeg,
          args,
          timeoutMs,
          signal: sharedSignal,
          runChild: effectiveRunChild,
          errorCodes: {
            canceled: 'canceled',
            timeout: 'proxy-transcode-timeout',
            failed: 'proxy-transcode-failed',
          },
          lane: 'media',
        })
      } catch (error) {
        if (sharedSignal?.aborted || error?.code === 'canceled') {
          throw ClipDomainError.canceled('Proxy transcode was canceled.')
        }
        if (error?.code === 'proxy-transcode-timeout') {
          console.warn('[omnimux-clip] Proxy transcode timed out:', error?.code)
          throw new ClipDomainError('proxy-transcode-timeout', 'Preview proxy transcoding timed out.')
        }
        console.warn('[omnimux-clip] Proxy transcode failed:', error?.code ?? error?.message ?? error)
        throw new ClipDomainError('proxy-transcode-failed', 'Local FFmpeg could not transcode this video into a preview proxy.')
      }
      const outStat = await stat(tempOutPath)
      if (!outStat.isFile() || outStat.size <= 0) {
        throw new ClipDomainError('proxy-transcode-failed', 'FFmpeg produced an empty proxy file.')
      }
      const head = await readHeadBytes(tempOutPath, 512)
      if (sniffMime(head) !== 'video/mp4') {
        throw new ClipDomainError('proxy-transcode-failed', 'FFmpeg output is not a valid MP4 video.')
      }
      const proxySha256 = await hashFileAsync(tempOutPath, sharedSignal)
      assertInsideRoot(realRoot, mp4Path)
      assertInsideRoot(realRoot, metaPath)
      await moveFileAtomic(tempOutPath, mp4Path, realRoot)
      const finalInfo = await stat(mp4Path)
      const meta = {
        sourceSha256: cleanSha,
        proxySha256,
        preset: cleanPreset,
        size: finalInfo.size,
        mtimeMs: finalInfo.mtimeMs,
        width: outW,
        height: outH,
        ...(probe.durationSec !== undefined ? { duration: probe.durationSec } : {}),
        ...(probe.fps !== undefined ? { frameRate: probe.fps } : {}),
        codec: 'h264',
        createdAt: Date.now(),
      }
      await writeFile(metaTmpPath, JSON.stringify(meta), { mode: 0o600, flag: 'wx' })
      await rename(metaTmpPath, metaPath)
      await pruneProxyCache({ keepFile: mp4Path })
      const realMp4 = await realpath(mp4Path)
      return {
        filePath: realMp4,
        size: finalInfo.size,
        proxySha256,
        sourceSha256: cleanSha,
        preset: cleanPreset,
        width: outW,
        height: outH,
        ...(probe.durationSec !== undefined ? { duration: probe.durationSec } : {}),
        ...(probe.fps !== undefined ? { frameRate: probe.fps } : {}),
        codec: 'h264',
        cached: false,
        openRange: makeRangeOpener(realRoot, realMp4, finalInfo.size, activeReaders),
      }
    } finally {
      await rm(tempOutPath, { force: true }).catch(() => undefined)
      await rm(metaTmpPath, { force: true }).catch(() => undefined)
    }
  }

  async function transcodeProxy({
    sourcePath,
    sourceSha256,
    preset = 'medium',
    force = false,
    cacheOnly = false,
    signal,
    bin: overrideBin,
    runChild: overrideRunChild,
  } = {}) {
    const cleanSha = assertSha256(sourceSha256)
    const cleanPreset = normalizeProxyPreset(preset)
    signal?.throwIfAborted?.()
    if (!force) {
      const cached = await readCachedProxy({ sourceSha256: cleanSha, preset: cleanPreset, signal })
      if (cached) return cached
    }
    if (cacheOnly) {
      throw new ClipDomainError('proxy-not-cached', 'No cached preview proxy exists for this media.')
    }
    if (typeof sourcePath !== 'string' || !sourcePath.trim()) {
      throw ClipDomainError.invalidJson('A source video path is required for proxy transcoding.')
    }

    const key = `${cleanSha}:${cleanPreset}`
    if (force) {
      // Serialize replacement encodes per key so two FFmpeg children never race on identical cache paths.
      while (inFlight.has(key)) {
        const existing = inFlight.get(key)
        existing.controller.abort()
        await waitForSignalAbort(existing.promise.catch(() => undefined), signal)
      }
    }
    signal?.throwIfAborted?.()
    let job = inFlight.get(key)
    if (!job) {
      const controller = new AbortController()
      activeControllers.add(controller)
      const promise = runEncode({
        sourcePath,
        cleanSha,
        cleanPreset,
        overrideBin,
        overrideRunChild,
        sharedSignal: controller.signal,
      })
      job = { waiters: 0, controller, promise }
      const tracked = job
      inFlight.set(key, tracked)
      const clearTracked = () => {
        activeControllers.delete(controller)
        if (inFlight.get(key) === tracked) inFlight.delete(key)
      }
      // Handle both outcomes with .then(onFulfilled, onRejected) so aborting all waiters
      // never creates an unobserved rejected promise (unlike bare `promise.finally(...)`).
      promise.then(clearTracked, clearTracked)
    }
    const result = await waitForJob(job, signal)
    return {
      ...result,
      cached: result.cached,
    }
  }

  function dispose() {
    for (const controller of activeControllers) {
      controller.abort()
    }
    activeControllers.clear()
    inFlight.clear()
  }

  return {
    proxiesDir,
    readCachedProxy,
    transcodeProxy,
    dispose,
  }
}
