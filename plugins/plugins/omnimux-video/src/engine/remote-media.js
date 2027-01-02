import { lookup as dnsLookup } from 'node:dns/promises'
import { createWriteStream } from 'node:fs'
import { rename, unlink } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Readable } from 'node:stream'
import {
  REDIRECT_STATUSES,
  createPinnedLookup,
  isPrivateHostname,
  isReviewedSocialMediaCdnHost,
  normalizeHostname,
  resolvePublicHost,
} from '../../lib/host-kit.js'
import { VideoError } from '../errors.js'

export const MAX_REMOTE_MEDIA_BYTES = 512 * 1024 * 1024
export const DEFAULT_REMOTE_FETCH_TIMEOUT_MS = 60_000
const MAX_REDIRECTS = 5

const REVIEWED_OFFICIAL_VIDEO_MEDIA_HOSTS = new Set([
  'omnimux.ai',
  'media.aftermark.ai',
  'media.aftermark.workers.dev',
])

function isReviewedVideoMediaProxyHost(hostname) {
  if (typeof hostname !== 'string') return false
  const raw = hostname.toLowerCase()
  if (!raw || /[\s[\]%]/.test(raw) || raw.startsWith('.') || raw.includes('..') || /\.{2,}$/.test(raw)) return false
  const clean = normalizeHostname(raw)
  if (!clean || isIP(clean) !== 0 || isPrivateHostname(clean, { allowPublicIpv6Literal: true })) return false
  return REVIEWED_OFFICIAL_VIDEO_MEDIA_HOSTS.has(clean) || isReviewedSocialMediaCdnHost(clean)
}

export async function assertSafeRemoteMediaUrl(rawUrl, lookup = dnsLookup) {
  try {
    return await resolvePublicHost(rawUrl, {
      lookup,
      allowSyntheticProxy: isReviewedVideoMediaProxyHost,
    })
  } catch (err) {
    if (err?.code === 'disallowed-protocol') {
      throw new VideoError('video-invalid-input', `remote media URL must use http(s): ${rawUrl}`)
    }
    if (err?.code === 'credentials-not-allowed') {
      throw new VideoError('video-invalid-input', 'remote media URL must not contain embedded credentials')
    }
    if (err?.code === 'private-host') {
      if (isIP(err.host || '')) {
        throw new VideoError('video-invalid-input', `remote media target IP is not public: ${err.host}`)
      }
      throw new VideoError('video-invalid-input', `remote media host is not allowed: ${err.host || ''}`)
    }
    if (err?.code === 'dns-lookup-failed') {
      throw new VideoError('video-invalid-input', `remote media host DNS lookup failed: ${err.host}`)
    }
    if (err?.code === 'dns-empty') {
      throw new VideoError('video-invalid-input', `remote media host resolved to no addresses: ${err.host}`)
    }
    if (err?.code === 'non-public-ip') {
      throw new VideoError('video-invalid-input', `remote media host resolved to non-public IP: ${err.host}`)
    }
    throw new VideoError('video-invalid-input', `invalid remote media URL: ${rawUrl}`)
  }
}

function pinnedVideoFetch(target, signal, requestImpl, timeoutMs = DEFAULT_REMOTE_FETCH_TIMEOUT_MS) {
  const request = requestImpl ?? (target.url.protocol === 'https:' ? httpsRequest : httpRequest)
  return new Promise((resolve, reject) => {
    let settled = false
    const ac = new AbortController()
    let timer = null
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      if (signal && onCallerAbort) {
        signal.removeEventListener('abort', onCallerAbort)
      }
    }
    const fail = (err) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }
    const succeed = (resp) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(resp)
    }
    const onCallerAbort = () => {
      ac.abort(signal?.reason ?? new VideoError('video-canceled', `download canceled: ${target.url.href}`))
      fail(new VideoError('video-canceled', `download canceled: ${target.url.href}`))
    }
    if (signal) {
      if (signal.aborted) {
        onCallerAbort()
        return
      }
      signal.addEventListener('abort', onCallerAbort, { once: true })
    }
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        const err = new VideoError('video-timeout', `remote media download timed out after ${timeoutMs}ms: ${target.url.href}`)
        ac.abort(err)
        fail(err)
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
    }

    const pinnedLookup = createPinnedLookup(target.addresses)

    let req
    try {
      req = request(target.url, {
        method: 'GET',
        headers: { 'accept-encoding': 'identity' },
        signal: ac.signal,
        agent: false,
        lookup: pinnedLookup,
        ...(target.url.protocol === 'https:' && isIP(target.host) === 0 ? { servername: target.host } : {}),
      }, (incoming) => {
        try {
          const status = incoming.statusCode ?? 0
          if (!Number.isInteger(status) || status < 200 || status > 599) {
            incoming.resume()
            fail(new VideoError('video-ffmpeg-failed', `unexpected HTTP status ${status} downloading ${target.url.href}`))
            return
          }
          const headers = new Headers()
          for (const [k, v] of Object.entries(incoming.headers || {})) {
            if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v))
          }
          if ([204, 205, 304].includes(status) || REDIRECT_STATUSES.has(status)) {
            incoming.on('error', fail)
            incoming.resume()
            succeed(new Response(null, { status, headers }))
            return
          }
          succeed(new Response(Readable.toWeb(incoming), { status, headers }))
        } catch (err) {
          incoming.destroy?.()
          fail(err instanceof VideoError ? err : new VideoError('video-ffmpeg-failed', String(err?.message ?? err)))
        }
      })
    } catch (err) {
      fail(err instanceof VideoError ? err : new VideoError('video-ffmpeg-failed', String(err?.message ?? err)))
      return
    }
    req.on('error', (err) => {
      fail(err instanceof VideoError ? err : new VideoError('video-ffmpeg-failed', String(err?.message ?? err)))
    })
    req.end()
  })
}

async function writeChunkWithBackpressure(stream, chunk) {
  if (stream.write(chunk)) return
  await new Promise((resolve, reject) => {
    const onDrain = () => {
      stream.off('error', onError)
      resolve()
    }
    const onError = (err) => {
      stream.off('drain', onDrain)
      reject(err)
    }
    stream.once('drain', onDrain)
    stream.once('error', onError)
  })
}

async function streamResponseToFile(resp, destFile, maxBytes, sourceUrl) {
  const declared = Number(resp.headers?.get?.('content-length') || 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await resp.body?.cancel?.().catch(() => {})
    throw new VideoError('video-ffmpeg-failed', `remote media exceeds ${maxBytes} byte limit: ${sourceUrl}`)
  }

  const partFile = `${destFile}.part`
  const ws = createWriteStream(partFile, { mode: 0o600 })
  let streamError = null
  const onWsError = (err) => { streamError = err }
  ws.on('error', onWsError)

  const abortAndCleanup = async () => {
    try { ws.destroy() } catch { /* ignore */ }
    await unlink(partFile).catch(() => {})
  }

  try {
    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader()
      let total = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (streamError) throw streamError
          if (value && value.byteLength > 0) {
            total += value.byteLength
            if (total > maxBytes) {
              await reader.cancel().catch(() => {})
              throw new VideoError('video-ffmpeg-failed', `remote media exceeds ${maxBytes} byte limit: ${sourceUrl}`)
            }
            const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
            await writeChunkWithBackpressure(ws, buf)
          }
        }
      } finally {
        reader.releaseLock()
      }
    } else {
      const buf = Buffer.from(await resp.arrayBuffer())
      if (buf.length > maxBytes) {
        throw new VideoError('video-ffmpeg-failed', `remote media exceeds ${maxBytes} byte limit: ${sourceUrl}`)
      }
      if (buf.length > 0) {
        await writeChunkWithBackpressure(ws, buf)
      }
    }

    if (streamError) throw streamError
    await new Promise((resolve, reject) => {
      ws.once('error', reject)
      ws.end(resolve)
    })
    await rename(partFile, destFile)
    return destFile
  } catch (err) {
    await abortAndCleanup()
    throw err
  }
}

function guessExt(url) {
  try {
    const pathname = new URL(url).pathname
    const m = /\.([a-zA-Z0-9]{1,5})$/.exec(pathname)
    return m ? `.${m[1].toLowerCase()}` : '.dat'
  } catch {
    return '.dat'
  }
}

function safeLabel(label) {
  return String(label || 'input').replace(/[^a-zA-Z0-9._-]/g, '_')
}

function isWindowsDrivePath(value) {
  return /^[a-zA-Z]:[\\/]/.test(value)
}

function hasUriScheme(value) {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)
}

const VIRTUAL_MEDIA_SEATS = [
  { prefixes: ['@inspiration/', '@materials/trending/', 'rival:'], seatKey: 'inspirationLibrary', label: '@inspiration/...' },
  { prefixes: ['@asset/', '@assets/', '@materials/assets/', 'asset:', '@角色/', '@场景/', '@道具/', '@特效素材/', '@素材/', '@风格/', '@风格包/', '@声音/', '@服饰/', '@姿势/', '@配饰/', '@家具/', '@动物/', '@灯光/', '@提示词/', '@知识包/', '@未分类/', '@自定义/'], seatKey: 'assetLibrary', label: '@asset/...' },
  { prefixes: ['@product/', '@products/', '@产品/', '@materials/products/'], seatKey: 'productsLibrary', label: '@product/...' },
]
const LOCAL_AT_PATH_RE = /^@(?:"(\/(?:[^"\r\n\0]+)|~[\\/](?:[^"\r\n\0]+)|[A-Za-z]:[\\/](?:[^"\r\n\0]+))"|(\/(?:[^\s'"`<>\r\n\0]+)|~[\\/](?:[^\s'"`<>\r\n\0]+)|[A-Za-z]:[\\/](?:[^\s'"`<>\r\n\0]+)))$/
const INTERNAL_MEDIA_URL_RE = /^\/(?:omnimux-workflow\/(?:api\/workspaces\/|media\/)|omnimux\/api\/media\/file\?|omnimux\/assets\/library\/preview)/i

function unwrapVideoLocalAtPath(raw) {
  const match = LOCAL_AT_PATH_RE.exec(raw)
  if (!match) return null
  const inner = match[1] ?? match[2] ?? ''
  if (!inner || inner.includes('\0')) return null
  if (inner.startsWith('~/') || inner.startsWith('~\\')) {
    return join(homedir(), inner.slice(2))
  }
  return inner
}

/**
 * Turn an input into a local seekable path: virtual references resolve through
 * Hub `mediaResolver.resolveReference` (or domain seat `resolveManagedMedia` /
 * `resolveLocalVideo`); `@/abs/path` unwraps to a local path; http(s) URLs are
 * downloaded into tmpDir after validating public DNS targets, manual redirects,
 * and byte caps; other URI/FFmpeg protocol schemes are rejected.
 * @param {string} input @param {string} tmpDir @param {string} label
 * @param {{
 *   fetcher?: typeof fetch,
 *   lookup?: typeof dnsLookup,
 *   requestImpl?: typeof httpsRequest,
 *   maxBytes?: number,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   mediaResolver?: { resolveReference?: (ref: string, auth?: object, signal?: AbortSignal) => Promise<any> },
 *   inspirationLibrary?: { resolveManagedMedia?: Function, resolveLocalVideo?: Function },
 *   assetLibrary?: { resolveManagedMedia?: Function, resolveLocalVideo?: Function },
 *   productsLibrary?: { resolveManagedMedia?: Function },
 * }} [opts]
 */
export async function materializeInput(input, tmpDir, label, opts = {}) {
  const s = String(input || '').trim()
  if (!s) {
    throw new VideoError('video-invalid-input', 'media input path or URL must not be empty')
  }
  if (/[\0\r\n]/.test(s)) {
    throw new VideoError('video-invalid-input', 'media input path or URL contains invalid control characters')
  }
  if (s.startsWith('@') || s.startsWith('asset:') || s.startsWith('rival:') || INTERNAL_MEDIA_URL_RE.test(s)) {
    if (typeof opts?.mediaResolver?.resolveReference === 'function') {
      const resolved = await opts.mediaResolver.resolveReference(s, opts.sessionId ? { sessionId: opts.sessionId } : {}, opts.signal)
      if (resolved?.ok && typeof resolved.path === 'string' && isAbsolute(resolved.path)) {
        return resolved.path
      }
      if (resolved?.reason === 'not-managed' && typeof resolved.unwrappedPath === 'string' && isAbsolute(resolved.unwrappedPath)) {
        return resolved.unwrappedPath
      }
      throw new VideoError('video-invalid-input', resolved?.message || `failed to resolve media reference: ${s}`)
    }
    const unwrappedAtPath = unwrapVideoLocalAtPath(s)
    if (unwrappedAtPath !== null) {
      return unwrappedAtPath
    }
    let entry = VIRTUAL_MEDIA_SEATS.find((item) => item.prefixes.some((prefix) => s.startsWith(prefix)))
    if (!entry && s.startsWith('@') && s.includes('/') && typeof opts?.assetLibrary?.listCategories === 'function') {
      const categories = opts.assetLibrary.listCategories()
      if (Array.isArray(categories) && categories.some((cat) => {
        const label = (typeof cat?.name === 'string' && cat.name.trim())
          ? cat.name.trim()
          : (typeof cat?.zh === 'string' ? cat.zh.trim() : '')
        return Boolean(label) && s.startsWith(`@${label}/`)
      })) {
        entry = VIRTUAL_MEDIA_SEATS.find((item) => item.seatKey === 'assetLibrary')
      }
    }
    if (!entry) {
      throw new VideoError(
        'video-invalid-input',
        `unsupported virtual reference: ${s}; video tools accept absolute local paths, http(s) URLs, @inspiration/..., @asset/..., or @product/...`,
      )
    }
    const seat = opts?.[entry.seatKey]
    const resolver = typeof seat?.resolveManagedMedia === 'function'
      ? seat.resolveManagedMedia
      : seat?.resolveLocalVideo
    if (typeof resolver !== 'function') {
      throw new VideoError(
        'video-invalid-input',
        `virtual reference ${entry.label} requires the ${entry.seatKey} service; pass an absolute local path instead`,
      )
    }
    const resolved = await resolver(s)
    if (!resolved?.ok || typeof resolved.path !== 'string' || !isAbsolute(resolved.path)) {
      throw new VideoError('video-invalid-input', resolved?.message || `failed to resolve virtual reference: ${s}`)
    }
    return resolved.path
  }
  if (/^https?:\/\//i.test(s)) {
    const maxBytes = typeof opts.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : MAX_REMOTE_MEDIA_BYTES
    const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_REMOTE_FETCH_TIMEOUT_MS
    const customFetcher = typeof opts.fetcher === 'function' && opts.fetcher !== globalThis.fetch ? opts.fetcher : null
    let current = s
    let finalResp = null
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const target = await assertSafeRemoteMediaUrl(current, opts.lookup)
      const resp = customFetcher
        ? await customFetcher(target.url.href, { redirect: 'manual', ...(opts.signal ? { signal: opts.signal } : {}) })
        : await pinnedVideoFetch(target, opts.signal, opts.requestImpl, timeoutMs)
      if (REDIRECT_STATUSES.has(resp.status)) {
        await resp.body?.cancel?.().catch(() => {})
        const location = resp.headers?.get?.('location')
        if (!location) throw new VideoError('video-ffmpeg-failed', `redirect missing location for ${current}`)
        if (hop >= MAX_REDIRECTS) throw new VideoError('video-ffmpeg-failed', `too many redirects downloading ${s}`)
        try {
          current = new URL(location, target.url).href
        } catch {
          throw new VideoError('video-invalid-input', `invalid redirect target for ${current}`)
        }
        continue
      }
      finalResp = resp
      break
    }
    if (!finalResp || !finalResp.ok) {
      await finalResp?.body?.cancel?.().catch(() => {})
      throw new VideoError('video-ffmpeg-failed', `failed to download ${s}: HTTP ${finalResp?.status ?? 0}`)
    }
    const file = join(tmpDir, `${safeLabel(label)}${guessExt(current)}`)
    return streamResponseToFile(finalResp, file, maxBytes, current)
  }
  if (!isWindowsDrivePath(s) && hasUriScheme(s)) {
    throw new VideoError('video-invalid-input', `unsupported media URI scheme: ${s}`)
  }
  return s
}

/**
 * Resolve any capability media input through `ctx.materialize` (or fallback to
 * `materializeInput` when a capability is invoked directly in isolation).
 *
 * @param {unknown} rawInput
 * @param {string} label
 * @param {{ materialize?: (u: string, l: string) => Promise<string>, tmpDir?: string, signal?: AbortSignal }} [ctx]
 * @returns {Promise<string>}
 */
export async function resolveInputPath(rawInput, label, ctx) {
  const value = String(rawInput ?? '')
  if (typeof ctx?.materialize === 'function') {
    return ctx.materialize(value, label)
  }
  return materializeInput(value, ctx?.tmpDir || tmpdir(), label, { signal: ctx?.signal })
}
