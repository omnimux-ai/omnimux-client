import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { Readable, Transform, pipeline as pipeStreams } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createBrotliDecompress, createUnzip } from 'node:zlib'
import { assertDownloadableUrl, isRedirectStatus, resolveRedirectUrl } from './url-policy.js'

/** Hard ceiling for one media download. */
export const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024

/** Hard wall-clock budget for one media download. */
export const DOWNLOAD_TIMEOUT_MS = 60_000

/** Redirect hops followed before a download is abandoned. */
const MAX_REDIRECTS = 5

/** Bytes read from the head of a response to recognise a non-media payload. */
const MEDIA_SNIFF_BYTES = 512

/**
 * Body prefixes that mean "this is a document, not a media stream": an HTML
 * challenge page or an XML error document served with a 200. CDNs answer a
 * blocked download this way, so a status check alone is not enough.
 */
const NON_MEDIA_BODY_RE = /^\s*(?:<!doctype\s|<html[\s>]|<\?xml[\s?]|<head[\s>]|<body[\s>]|<Error[\s>]|<\?php)/i

/**
 * Detect extension from URL or mime type.
 * @param {string} url
 * @param {string} [defaultExt]
 */
export function detectExt(url, defaultExt = '.mp4') {
  try {
    const pathname = new URL(url).pathname
    const ext = extname(pathname).toLowerCase()
    if (['.mp4', '.mov', '.webm', '.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
      return ext
    }
  } catch {
    // fallback
  }
  return defaultExt
}

/**
 * Image extensions an `<img>` can actually decode. HEIC is deliberately absent:
 * Safari renders it, the Chromium shell this app runs in does not, so a HEIC
 * cover can only ever produce a broken image.
 */
export const RENDERABLE_IMAGE_EXTS = new Set(['.jpg', '.png', '.webp', '.gif', '.avif'])

/** ISO-BMFF brands that name a HEIF/HEIC still image rather than a video track. */
const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'])

/**
 * Extension implied by a payload's own leading bytes.
 *
 * `detectExt` above reads the *URL*, which is a guess: a CDN link with no
 * suffix, a signed query and a `~tplv-` template path names nothing, and the
 * caller's default then decides the stored name. A cover stored under a name its
 * bytes do not match is not cosmetic — the media route derives `Content-Type`
 * from the extension, so the wrong name also serves the wrong type, and the
 * browser refuses the image.
 *
 * The returned value is `< 8` bytes of evidence, so an unknown payload answers
 * `''` and the caller keeps whatever name it already had.
 * @param {Buffer | Uint8Array} head leading bytes of the payload
 * @returns {'.jpg' | '.png' | '.webp' | '.gif' | '.avif' | '.heic' | '.mp4' | '.webm' | ''}
 */
export function detectExtFromBytes(head) {
  const buf = Buffer.isBuffer(head) ? head : Buffer.from(head || [])
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg'
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return '.png'
  }
  if (buf.length >= 4 && buf.subarray(0, 4).toString('latin1') === 'GIF8') return '.gif'
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return '.webp'
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return '.webm'
  if (buf.length >= 12 && buf.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('latin1').toLowerCase()
    if (brand === 'avif' || brand === 'avis') return '.avif'
    if (HEIF_BRANDS.has(brand)) return '.heic'
    return '.mp4'
  }
  return ''
}

/** Leading bytes of a saved file, or an empty buffer when it cannot be read. */
function readHead(filePath, length = 16) {
  try {
    return readFileSync(filePath).subarray(0, length)
  } catch {
    return Buffer.alloc(0)
  }
}

/**
 * Rename a downloaded file so its extension matches its own bytes.
 *
 * Only a *known* payload renames anything: an unrecognised one keeps the name
 * the downloader gave it, so this can never strand a usable file under a name
 * that says nothing about it. A rename failure is not fatal — the file is still
 * on disk and the caller decides what it is worth.
 * @param {string} filePath
 * @returns {string} the path the file now lives at
 */
export function alignMediaExtension(filePath) {
  const detected = detectExtFromBytes(readHead(filePath))
  if (!detected) return filePath
  const current = extname(filePath).toLowerCase()
  // `.jpeg` and `.jpg` are the same bytes; renaming would only churn the name.
  if (current === detected || (detected === '.jpg' && current === '.jpeg')) return filePath
  const next = `${filePath.slice(0, filePath.length - current.length)}${detected}`
  try {
    renameSync(filePath, next)
    return next
  } catch {
    return filePath
  }
}

/**
 * Whether a saved file is *known* not to be a raster image a browser can render.
 *
 * Only a positive identification counts. The alternative rule — "keep it only
 * when the bytes are recognised as an image" — would drop covers served in any
 * format this sniffer does not name, so an unrecognised payload keeps the
 * pre-existing behaviour instead. The case this exists for is unambiguous:
 * TikTok answers the poster request with an ISO-BMFF HEIC still, which no
 * Chromium `<img>` can decode, and which used to be stored under a `.mp4` name
 * and republished as a `video/mp4` cover.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isKnownUnrenderableCover(filePath) {
  const detected = detectExtFromBytes(readHead(filePath))
  if (!detected) return false
  return !RENDERABLE_IMAGE_EXTS.has(detected)
}

function formatMegabytes(bytes) {
  return `${Math.round(bytes / (1024 * 1024))}MB`
}

function removeQuietly(filePath) {
  if (!existsSync(filePath)) return
  try {
    unlinkSync(filePath)
  } catch {
    // A leftover temp file must never mask the download error.
  }
}

function createAbortError(message = 'This operation was aborted', cause) {
  const err = new Error(message)
  err.name = 'AbortError'
  err.code = 'ABORT_ERR'
  if (cause) err.cause = cause
  return err
}

/**
 * Whether a declared content type can only belong to a document. Only `text/html`
 * is refused: media CDNs publish `application/octet-stream`, `binary/octet-stream`
 * and occasionally a wrong or missing type, so anything that is not unambiguously
 * a web page is left to the byte sniff below.
 * @param {unknown} contentType
 * @returns {boolean}
 */
function isHtmlContentType(contentType) {
  const type = typeof contentType === 'string' ? contentType.trim().toLowerCase() : ''
  return type.startsWith('text/html') || type.startsWith('application/xhtml')
}

/**
 * Whether the URL names an HLS manifest.
 * @param {string} url
 * @returns {boolean}
 */
function isManifestUrl(url) {
  try {
    return /\.m3u8$/i.test(new URL(url).pathname)
  } catch {
    return /\.m3u8(\?|#|$)/i.test(url)
  }
}

/**
 * @param {unknown} contentType
 * @returns {boolean}
 */
function isManifestContentType(contentType) {
  const type = typeof contentType === 'string' ? contentType.trim().toLowerCase() : ''
  return type.includes('mpegurl')
}

/**
 * @param {string} url
 * @returns {Error}
 */
function manifestResponseError(url) {
  return new Error(`下载目标不是可播放的视频文件，而是 HLS/m3u8 播放列表，已中止 (${url})`)
}

/**
 * Sniff the head of a body for a document prefix.
 * @param {Buffer} buffer
 * @returns {boolean} true when the payload is a document rather than media
 */
function looksLikeDocument(buffer) {
  if (buffer.length === 0) return false
  return NON_MEDIA_BODY_RE.test(buffer.toString('latin1', 0, Math.min(buffer.length, MEDIA_SNIFF_BYTES)))
}

/**
 * @param {string} url
 * @returns {Error}
 */
function documentResponseError(url) {
  return new Error(`下载目标返回的不是媒体内容（HTML/XML 挑战页或错误页），已中止 (${url})`)
}

/**
 * Fetch a URL, validating the target and every redirect hop before it is
 * contacted. `redirect: 'manual'` keeps the runtime from following a hop into a
 * private address that the first check would have refused.
 *
 * The host check is repeated per hop rather than once up front: a redirect can
 * point at a name that was never validated, and the resolution of an already
 * checked name is not stable, so a single up-front lookup would not cover the
 * address actually contacted.
 *
 * `deps.headers` is an already-sanitized request-header object supplied by the
 * capture route (Referer / UA / Cookie). It is the only way a download carries
 * headers; without it the request init is exactly what it always was, including
 * on every redirect hop.
 * @param {typeof fetch} fetcher
 * @param {string} url
 * @param {AbortSignal} signal
 * @param {{ resolver?: Function, allowSyntheticProxyForHostname?: (host: string) => boolean, requestImpl?: Function, headers?: Record<string, string> }} deps
 * @returns {Promise<{ response: Response, url: string }>}
 */
const SENSITIVE_REDIRECT_HEADERS = new Set([
  'cookie',
  'cookie2',
  'authorization',
  'proxy-authorization',
  'x-api-key',
])

/**
 * Strip authentication/cookie headers when following a cross-origin redirect.
 * @param {Record<string, string> | undefined} headers
 * @returns {Record<string, string> | undefined}
 */
export function stripCrossOriginHeaders(headers) {
  if (!headers || typeof headers !== 'object') return undefined
  /** @type {Record<string, string>} */
  const kept = {}
  let count = 0
  for (const [key, value] of Object.entries(headers)) {
    if (SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase())) continue
    kept[key] = value
    count += 1
  }
  return count > 0 ? kept : undefined
}

/**
 * Single-hop HTTP(S) transport pinning the exact DNS IP addresses already validated
 * by `assertDownloadableUrl`, eliminating the DNS rebinding TOCTOU window.
 * @param {string} targetUrl
 * @param {{ signal?: AbortSignal, headers?: Record<string, string>, maxDecodedBytes?: number }} init
 * @param {Array<{ address: string, family: 4 | 6 }>} pinnedAddresses
 * @param {typeof httpsRequest | typeof httpRequest} [requestImpl]
 * @returns {Promise<Response>}
 */
export function pinnedMediaFetch(targetUrl, init, pinnedAddresses, requestImpl) {
  if (!Array.isArray(pinnedAddresses) || pinnedAddresses.length === 0) {
    return Promise.reject(new Error('缺少已验证的目标 IP 地址'))
  }
  const signal = init?.signal
  if (signal?.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
  }
  const parsed = new URL(targetUrl)
  const request = requestImpl ?? (parsed.protocol === 'https:' ? httpsRequest : httpRequest)
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '')
  return new Promise((resolve, reject) => {
    let settled = false
    let activeRes
    let activeBody
    const pinnedLookup = (_hostname, opts, cb) => {
      const callback = typeof opts === 'function' ? opts : cb
      if (typeof callback !== 'function') return
      const all = typeof opts === 'object' && opts !== null && opts.all === true
      if (all) {
        callback(null, pinnedAddresses.map((entry) => ({ address: entry.address, family: entry.family })))
        return
      }
      const requestedFamily = typeof opts === 'object' && opts !== null ? opts.family : undefined
      const picked = requestedFamily === 4 || requestedFamily === 6
        ? pinnedAddresses.find((entry) => entry.family === requestedFamily)
        : pinnedAddresses[0]
      if (!picked) {
        callback(Object.assign(new Error('Pinned address family mismatch'), { code: 'ENOTFOUND' }))
        return
      }
      callback(null, picked.address, picked.family)
    }
    const headers = {}
    if (init?.headers && typeof init.headers === 'object') {
      for (const [key, value] of Object.entries(init.headers)) {
        if (key.toLowerCase() === 'accept-encoding') continue
        headers[key] = value
      }
    }
    headers['accept-encoding'] = 'identity'
    let req
    let destroyOnAssign = false
    const onAbort = () => {
      const err = signal?.reason instanceof Error ? signal.reason : new Error('Aborted')
      if (activeBody) activeBody.destroy?.(err)
      else activeRes?.destroy?.(err)
      req?.destroy?.(err)
      if (!settled) {
        settled = true
        reject(err)
      }
    }
    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort)
      }
    }
    req = request(parsed, {
      method: 'GET',
      headers,
      signal,
      agent: false,
      lookup: pinnedLookup,
      ...(parsed.protocol === 'https:' && isIP(cleanHost) === 0 ? { servername: cleanHost } : {}),
    }, (incoming) => {
      if (settled) {
        incoming.on('error', () => {})
        incoming.resume()
        return
      }
      settled = true
      activeRes = incoming
      let body = incoming
      try {
        const status = incoming.statusCode ?? 500
        if (!Number.isInteger(status) || status < 200 || status > 599) {
          throw new Error(`Invalid HTTP response status: ${String(incoming.statusCode)}`)
        }
        const resHeaders = new Headers()
        for (const [key, value] of Object.entries(incoming.headers)) {
          if (value !== undefined) resHeaders.set(key, Array.isArray(value) ? value.join(', ') : String(value))
        }
        if ([204, 205, 304].includes(status) || isRedirectStatus(status)) {
          cleanup()
          incoming.on?.('error', () => {})
          if (typeof incoming.destroy === 'function') incoming.destroy()
          else incoming.resume?.()
          if (req) req.destroy?.()
          else destroyOnAssign = true
          resolve(new Response(null, { status, headers: resHeaders }))
          return
        }
        const encoding = resHeaders.get('content-encoding')?.toLowerCase()
        if (encoding === 'gzip' || encoding === 'deflate' || encoding === 'br') {
          const maxDecodedBytes = init?.maxDecodedBytes ?? MAX_DOWNLOAD_BYTES
          const options = { maxOutputLength: Math.max(1, Math.floor(maxDecodedBytes)) }
          const decoder = encoding === 'br' ? createBrotliDecompress(options) : createUnzip(options)
          // maxOutputLength is not enforced by zlib when decoding a stream.
          body = createByteLimiter(maxDecodedBytes, targetUrl)
          pipeStreams(incoming, decoder, body, (error) => {
            if (error && !req?.destroyed) req?.destroy?.()
            cleanup()
          })
          resHeaders.delete('content-length')
          resHeaders.delete('content-encoding')
        }
        activeBody = body
        body.once?.('end', cleanup)
        body.once?.('close', cleanup)
        body.once?.('error', cleanup)
        const stream = body === incoming ? Readable.toWeb(incoming) : Readable.toWeb(body, {
          strategy: { highWaterMark: body.readableHighWaterMark, size: chunk => chunk.byteLength },
        })
        resolve(new Response(stream, { status, headers: resHeaders }))
      } catch (error) {
        cleanup()
        incoming.on?.('error', () => {})
        if (body !== incoming) body.destroy?.()
        incoming.destroy?.()
        if (req) req.destroy?.()
        else destroyOnAssign = true
        reject(error)
      }
    })
    if (destroyOnAssign) {
      req.destroy?.()
    } else if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }
    req.on('error', (err) => {
      cleanup()
      if (!settled) {
        settled = true
        reject(err)
      }
    })
    req.end()
  })
}

async function fetchValidated(fetcher, url, signal, deps = {}) {
  let current = url
  let activeHeaders = deps.headers ? { ...deps.headers } : undefined
  const initialOrigin = (() => {
    try { return new URL(url).origin } catch { return '' }
  })()
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (signal?.aborted) throw createAbortError()
    const resolvedAddresses = await assertDownloadableUrl(current, deps)
    if (signal?.aborted) throw createAbortError()
    const init = { redirect: 'manual', signal }
    if (activeHeaders) init.headers = activeHeaders
    const useInjectedFetcher = typeof fetcher === 'function' && fetcher !== globalThis.fetch
    const response = useInjectedFetcher
      ? await fetcher(current, init)
      : await pinnedMediaFetch(current, { ...init, maxDecodedBytes: deps.maxDecodedBytes }, resolvedAddresses, deps.requestImpl)
    if (!isRedirectStatus(response.status)) return { response, url: current }
    await response.body?.cancel?.().catch(() => {})
    const location = resolveRedirectUrl(response.headers?.get?.('location'), current)
    if (!location) return { response, url: current }
    if (hop === MAX_REDIRECTS) {
      throw new Error(`媒体下载重定向次数超过 ${MAX_REDIRECTS} 次，已中止`)
    }
    try {
      const nextOrigin = new URL(location).origin
      if (nextOrigin !== initialOrigin) {
        activeHeaders = stripCrossOriginHeaders(activeHeaders)
      }
    } catch {
      activeHeaders = stripCrossOriginHeaders(activeHeaders)
    }
    current = location
  }
  throw new Error('媒体下载重定向异常，已中止')
}

/** Abort the response body once more than `maxBytes` have streamed through. */
function createByteLimiter(maxBytes, url) {
  let seen = 0
  return new Transform({
    transform(chunk, _encoding, callback) {
      seen += chunk.length
      if (seen > maxBytes) {
        callback(new Error(`媒体文件超过大小上限 ${formatMegabytes(maxBytes)}，已中止下载 (${url})`))
        return
      }
      callback(null, chunk)
    },
  })
}

/**
 * Reject a stream whose *first* chunk is a document prefix, before any of it
 * reaches the temp file. The sniff window is bounded by `MEDIA_SNIFF_BYTES`, so at
 * most one small chunk is held back and the byte ceiling and the timeout keep
 * working exactly as before.
 * @param {string} url
 * @returns {Transform}
 */
function createMediaSniff(url) {
  let sniffed = false
  let head = Buffer.alloc(0)
  return new Transform({
    transform(chunk, _encoding, callback) {
      if (sniffed) {
        callback(null, chunk)
        return
      }
      head = Buffer.concat([head, Buffer.from(chunk)])
      if (head.length < MEDIA_SNIFF_BYTES) {
        callback()
        return
      }
      sniffed = true
      if (looksLikeDocument(head)) {
        callback(documentResponseError(url))
        return
      }
      callback(null, head)
    },
    flush(callback) {
      if (sniffed) {
        callback()
        return
      }
      sniffed = true
      callback(looksLikeDocument(head) ? documentResponseError(url) : null, head)
    },
  })
}

/**
 * Reject an obviously non-media response before anything is written: the header
 * must not declare an HTML document or an HLS manifest, and the body must not
 * open with a document marker. A 200 that carries a challenge page would
 * otherwise be stored as a playable-looking `insp_*.mp4`.
 *
 * A manifest is refused for a different reason: it is a valid media *playlist*,
 * but saving it as a media file produces a player that can never render a frame.
 * Callers turn this into the degraded import instead of persisting it.
 * @param {Response} response
 * @param {string} url
 * @returns {void}
 */
function assertMediaResponse(response, url) {
  if (isManifestUrl(url) || isManifestContentType(response.headers?.get?.('content-type'))) {
    throw manifestResponseError(url)
  }
  if (isHtmlContentType(response.headers?.get?.('content-type'))) {
    throw new Error(`下载目标返回的不是媒体内容 (content-type: text/html)，已中止 (${url})`)
  }
}

async function writeBody(response, tempPath, maxBytes, url, signal) {
  if (signal?.aborted) throw createAbortError()
  const declared = Number(response.headers?.get?.('content-length') || 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`媒体文件超过大小上限 ${formatMegabytes(maxBytes)}，已中止下载 (${url})`)
  }
  assertMediaResponse(response, url)
  if (response.body && typeof response.body.getReader === 'function') {
    const nodeStream = Readable.fromWeb(/** @type {any} */ (response.body))
    await pipeline(
      nodeStream,
      createMediaSniff(url),
      createByteLimiter(maxBytes, url),
      createWriteStream(tempPath),
      ...(signal ? [{ signal }] : []),
    )
    return
  }
  if (typeof response.arrayBuffer === 'function') {
    if (signal?.aborted) throw createAbortError()
    const buffer = Buffer.from(await response.arrayBuffer())
    if (signal?.aborted) throw createAbortError()
    if (buffer.length > maxBytes) {
      throw new Error(`媒体文件超过大小上限 ${formatMegabytes(maxBytes)}，已中止下载 (${url})`)
    }
    if (looksLikeDocument(buffer)) throw documentResponseError(url)
    writeFileSync(tempPath, buffer)
    return
  }
  throw new Error('Unsupported response body for media download')
}

async function runTimedMediaTransfer(sourceUrl, destDir, opts, obtainResponse) {
  if (!existsSync(destDir)) mkdirSync(destDir, { recursive: true })
  const ext = opts.ext || detectExt(sourceUrl, '.mp4')
  const prefix = opts.prefix || 'insp_'
  const maxBytes = opts.maxBytes ?? MAX_DOWNLOAD_BYTES
  const timeoutMs = opts.timeoutMs ?? DOWNLOAD_TIMEOUT_MS
  const filename = `${prefix}${randomUUID().slice(0, 8)}${ext}`
  const targetPath = join(destDir, filename)
  const tempPath = `${targetPath}.${randomUUID().slice(0, 4)}.tmp`

  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signals = [opts.signal, timeoutSignal].filter(Boolean)
  const combinedSignal = signals.length === 1 ? signals[0] : AbortSignal.any(signals)

  try {
    if (opts.signal?.aborted) throw createAbortError()
    if (timeoutSignal.aborted) {
      const timeoutErr = new Error(`Download timed out after ${timeoutMs}ms`)
      timeoutErr.name = 'TimeoutError'
      timeoutErr.code = 'ETIMEDOUT'
      throw timeoutErr
    }
    const { response, finalUrl } = await obtainResponse(combinedSignal, maxBytes)
    if (!response.ok) {
      await response.body?.cancel?.().catch((err) => {
        console.debug?.('[omnimux-inspiration] error body cancel:', err?.message || err)
      })
      throw new Error(`Failed to download media: HTTP ${response.status} from ${finalUrl}`)
    }
    await writeBody(response, tempPath, maxBytes, finalUrl, combinedSignal)
    if (opts.signal?.aborted) throw createAbortError()
    if (timeoutSignal.aborted) {
      const timeoutErr = new Error(`Download timed out after ${timeoutMs}ms`)
      timeoutErr.name = 'TimeoutError'
      timeoutErr.code = 'ETIMEDOUT'
      throw timeoutErr
    }
    renameSync(tempPath, targetPath)
    return targetPath
  } catch (err) {
    removeQuietly(tempPath)
    if (opts.signal?.aborted) {
      throw (err?.name === 'AbortError' || err?.code === 'ABORT_ERR')
        ? err
        : createAbortError('This operation was aborted', err)
    }
    if (timeoutSignal.aborted || err?.name === 'TimeoutError') {
      const detail = err?.message ? `: ${err.message}` : ''
      const timeoutErr = new Error(`Download timed out after ${timeoutMs}ms${detail}`)
      timeoutErr.name = 'TimeoutError'
      timeoutErr.code = 'ETIMEDOUT'
      if (err) timeoutErr.cause = err
      throw timeoutErr
    }
    throw err
  }
}

/**
 * Save an already-fetched HTTP Response safely into `destDir` with size limits,
 * magic-byte/document sniffing, timeout enforcement, and atomic rename.
 * @param {Response} response
 * @param {string} sourceUrl
 * @param {string} destDir
 * @param {{ prefix?: string, ext?: string, maxBytes?: number, timeoutMs?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<string>}
 */
export async function saveMediaResponse(response, sourceUrl, destDir, opts = {}) {
  const extSource = typeof sourceUrl === 'string' && sourceUrl.startsWith('/')
    ? `https://omnimux.invalid${sourceUrl}`
    : sourceUrl
  return runTimedMediaTransfer(extSource, destDir, opts, async () => ({
    response,
    finalUrl: sourceUrl,
  }))
}

/**
 * Download a remote URL into a target local destination safely.
 *
 * The target must be a public http(s) URL whose host resolves only to public
 * addresses, every redirect hop is re-validated, the response must look like
 * media, the transfer is bounded by a wall-clock timeout and a byte ceiling, and
 * no partial file is left behind on any failure.
 * @param {string} url
 * @param {string} destDir
 * @param {{
 *   prefix?: string,
 *   ext?: string,
 *   fetcher?: typeof fetch,
 *   maxBytes?: number,
 *   timeoutMs?: number,
 *   resolver?: Function,
 *   allowSyntheticProxyForHostname?: (host: string) => boolean,
 *   requestImpl?: Function,
 *   signal?: AbortSignal,
 *   headers?: Record<string, string>,
 * }} [opts] `resolver` overrides the DNS lookup used by the target check;
 * `allowSyntheticProxyForHostname` optionally exempts `198.18.0.0/15` proxy
 * fake-IP answers for reviewed public hostnames; `headers` is an
 * already-sanitized request-header set (capture route only)
 * @returns {Promise<string>} absolute path of saved file
 */
export async function downloadMedia(url, destDir, opts = {}) {
  const fetcher = opts.fetcher
  return runTimedMediaTransfer(url, destDir, opts, async (combinedSignal, maxBytes) => {
    const deps = { maxDecodedBytes: maxBytes }
    if (opts.resolver) deps.resolver = opts.resolver
    if (opts.requestImpl) deps.requestImpl = opts.requestImpl
    if (typeof opts.allowSyntheticProxyForHostname === 'function') {
      deps.allowSyntheticProxyForHostname = opts.allowSyntheticProxyForHostname
    }
    // 只透传调用方已清洗的 header；未提供时请求参数与旧行为完全一致。
    if (opts.headers && typeof opts.headers === 'object') deps.headers = opts.headers
    const { response, url: finalUrl } = await fetchValidated(
      fetcher,
      url,
      combinedSignal,
      deps,
    )
    return { response, finalUrl }
  })
}
