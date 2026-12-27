import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import {
  REDIRECT_STATUSES,
  atomicWriteFile,
  createPinnedLookup,
  isTikTokShopCdnHost,
  resolvePublicHost,
} from '../lib/host-kit.js'
import { SelectionError } from './errors.js'
import { resolveWithin, safePathSegment } from './paths.js'

export const MAX_COVER_BYTES = 10 * 1024 * 1024
export const COVER_TIMEOUT_MS = 15_000
export const MAX_COVER_REDIRECTS = 5

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * Inspect raw bytes and return the detected safe raster image MIME type and
 * canonical extension, or null for SVG, HTML, XML, or unknown content.
 */
export function detectRasterImageType(header) {
  if (!Buffer.isBuffer(header) || header.length < 4) return null
  if (header.length >= PNG_SIG.length && header.subarray(0, PNG_SIG.length).equals(PNG_SIG)) {
    return { mime: 'image/png', ext: '.png' }
  }
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' }
  }
  if (
    header.length >= 12
    && header.subarray(0, 4).toString('ascii') === 'RIFF'
    && header.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: '.webp' }
  }
  if (header.length >= 6) {
    const tag = header.subarray(0, 6).toString('ascii')
    if (tag === 'GIF87a' || tag === 'GIF89a') {
      return { mime: 'image/gif', ext: '.gif' }
    }
  }
  return null
}

function defaultRequestImpl(protocol, options, callback) {
  const mod = protocol === 'https:' ? https : http
  return mod.request(options, callback)
}

function readResponseBytes(res, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(res.headers?.['content-length'])
    if (Number.isFinite(declared) && declared > maxBytes) {
      res.destroy()
      reject(new SelectionError('payload-too-large', `Cover image exceeds ${maxBytes} bytes`))
      return
    }
    const chunks = []
    let total = 0
    let done = false
    const fail = (err) => {
      if (done) return
      done = true
      res.destroy()
      reject(err)
    }
    res.on('data', (chunk) => {
      if (done) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.length
      if (total > maxBytes) {
        fail(new SelectionError('payload-too-large', `Cover image exceeds ${maxBytes} bytes`))
        return
      }
      chunks.push(buf)
    })
    res.once('end', () => {
      if (done) return
      done = true
      resolve(Buffer.concat(chunks, total))
    })
    res.once('error', fail)
  })
}

function requestOnce({ target, timeoutMs, requestImpl }) {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (err, res) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (err) reject(err)
      else resolve(res)
    }
    const port = target.url.port ? Number(target.url.port) : (target.url.protocol === 'https:' ? 443 : 80)
    const options = {
      protocol: target.url.protocol,
      hostname: target.host,
      port,
      path: `${target.url.pathname}${target.url.search}`,
      method: 'GET',
      agent: false,
      lookup: createPinnedLookup(target.addresses),
      ...(target.url.protocol === 'https:' && isIP(target.host) === 0 ? { servername: target.host } : {}),
      headers: {
        'User-Agent': 'OmniMux-TikTok-Selection/0.1',
        Accept: 'image/png,image/jpeg,image/webp,image/gif,*/*;q=0.1',
      },
      timeout: timeoutMs,
    }
    let req
    const timer = setTimeout(() => {
      const err = new SelectionError('upstream-failed', `Cover download timed out after ${timeoutMs}ms`)
      req?.destroy?.(err)
      finish(err)
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    try {
      req = requestImpl(target.url.protocol, options, (res) => finish(null, res))
    } catch (err) {
      finish(err)
      return
    }
    req.once('timeout', () => {
      const err = new SelectionError('upstream-failed', `Cover download timed out after ${timeoutMs}ms`)
      req.destroy(err)
      finish(err)
    })
    req.once('error', (err) => finish(err))
    req.end()
  })
}

/**
 * Download a remote product cover safely with SSRF DNS pinning on every hop,
 * manual redirect enforcement, strict byte cap, timeout, and magic-byte raster
 * verification (rejecting SVG, HTML, and unknown content).
 */
export async function fetchVerifiedCoverBuffer(rawUrl, opts = {}) {
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : COVER_TIMEOUT_MS
  const maxBytes = Number.isFinite(opts.maxBytes) ? opts.maxBytes : MAX_COVER_BYTES
  const maxRedirects = Number.isFinite(opts.maxRedirects) ? opts.maxRedirects : MAX_COVER_REDIRECTS
  const requestImpl = typeof opts.requestImpl === 'function' ? opts.requestImpl : defaultRequestImpl
  const lookup = opts.lookup

  let currentUrl = String(rawUrl || '').trim()
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const target = await resolvePublicHost(currentUrl, {
      enforceStandardPort: true,
      allowSyntheticProxy: isTikTokShopCdnHost,
      ...(lookup ? { lookup } : {}),
    })

    const res = await requestOnce({ target, timeoutMs, requestImpl })
    const status = Number(res.statusCode || 0)

    if (REDIRECT_STATUSES.has(status)) {
      const location = Array.isArray(res.headers?.location) ? res.headers.location[0] : res.headers?.location
      res.resume?.()
      if (!location || typeof location !== 'string') {
        throw new SelectionError('upstream-failed', `Cover redirect (${status}) missing Location header`)
      }
      if (hop >= maxRedirects) {
        throw new SelectionError('upstream-failed', `Cover exceeded max redirects (${maxRedirects})`)
      }
      try {
        currentUrl = new URL(location, target.url.toString()).toString()
      } catch {
        throw new SelectionError('upstream-failed', 'Cover redirect Location is not a valid URL')
      }
      continue
    }

    if (status < 200 || status >= 300) {
      res.resume?.()
      throw new SelectionError('upstream-failed', `Cover download failed with HTTP ${status}`)
    }

    const buffer = await readResponseBytes(res, maxBytes)
    const detected = detectRasterImageType(buffer)
    if (!detected) {
      throw new SelectionError('unsupported-media-type', 'Cover response is not a supported raster image')
    }
    return { buffer, mime: detected.mime, ext: detected.ext, finalUrl: currentUrl }
  }
  throw new SelectionError('upstream-failed', `Cover exceeded max redirects (${maxRedirects})`)
}

/**
 * Create a non-blocking cover localizer bound to the selection store.
 */
export function createCoverLocalizer({
  store,
  logger,
  requestImpl,
  lookup,
  timeoutMs = COVER_TIMEOUT_MS,
  maxBytes = MAX_COVER_BYTES,
  maxRedirects = MAX_COVER_REDIRECTS,
  concurrency = 4,
}) {
  const inFlightIds = new Set()
  const queue = []
  let activeCount = 0
  let idleWaiters = []

  function notifyIdleIfDone() {
    if (activeCount === 0 && queue.length === 0 && idleWaiters.length > 0) {
      const waiters = idleWaiters
      idleWaiters = []
      for (const resolve of waiters) resolve()
    }
  }

  async function localizeItemCover(item) {
    if (!item || !item.id) return { ok: false, error: 'missing-item' }
    const remoteUrl = String(item.coverUrl || '').trim()
    if (!/^https?:\/\//i.test(remoteUrl)) {
      return { ok: false, skipped: true, reason: 'no-remote-cover' }
    }
    try {
      const { buffer, ext } = await fetchVerifiedCoverBuffer(remoteUrl, {
        requestImpl,
        lookup,
        timeoutMs,
        maxBytes,
        maxRedirects,
      })
      const safeDir = resolveWithin(
        store.paths.assetsDir,
        safePathSegment(item.productId, safePathSegment(item.id, 'product')),
      )
      const dest = resolveWithin(safeDir, `cover${ext}`)
      await atomicWriteFile(dest, buffer, { fsync: false })
      const current = store.getLibraryItem(item.id)
      if (!current) {
        return { ok: false, skipped: true, reason: 'removed' }
      }
      store.updateLibraryItem(item.id, {
        localCoverPath: dest,
        coverStatus: 'ready',
        coverError: '',
      })
      return { ok: true, localCoverPath: dest, coverStatus: 'ready' }
    } catch (err) {
      const message = err?.message || 'Cover localization failed'
      logger?.warn?.('omnimux-tiktok-selection: cover localization failed', {
        itemId: item.id,
        productId: item.productId,
        code: err?.code,
        error: message,
      })
      const current = store.getLibraryItem(item.id)
      if (current) {
        store.updateLibraryItem(item.id, {
          coverStatus: 'failed',
          coverError: message,
        })
      }
      return { ok: false, coverStatus: 'failed', code: err?.code || 'upstream-failed', error: message }
    }
  }

  function pump() {
    while (activeCount < concurrency && queue.length > 0) {
      const item = queue.shift()
      activeCount += 1
      void localizeItemCover(item)
        .finally(() => {
          inFlightIds.delete(item.id)
          activeCount -= 1
          pump()
          notifyIdleIfDone()
        })
    }
  }

  function scheduleLocalize(items) {
    if (!Array.isArray(items) || items.length === 0) return 0
    let scheduled = 0
    for (const item of items) {
      if (!item || !item.id || inFlightIds.has(item.id)) continue
      if (item.localCoverPath && item.coverStatus === 'ready') continue
      if (!/^https?:\/\//i.test(String(item.coverUrl || '').trim())) continue
      inFlightIds.add(item.id)
      queue.push(item)
      scheduled += 1
    }
    if (scheduled > 0) pump()
    return scheduled
  }

  function backfillMissingCovers() {
    const items = store.listLibrary({})
    const missing = items.filter((item) => {
      const hasRemote = /^https?:\/\//i.test(String(item.coverUrl || '').trim())
      return hasRemote && (!item.localCoverPath || item.coverStatus !== 'ready')
    })
    return scheduleLocalize(missing)
  }

  function waitForIdle() {
    if (activeCount === 0 && queue.length === 0) return Promise.resolve()
    return new Promise((resolve) => {
      idleWaiters.push(resolve)
    })
  }

  return {
    localizeItemCover,
    scheduleLocalize,
    backfillMissingCovers,
    waitForIdle,
  }
}
