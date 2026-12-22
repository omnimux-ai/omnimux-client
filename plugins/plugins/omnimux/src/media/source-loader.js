import { lookup as dnsLookup } from 'node:dns/promises'
import { readFile, stat } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { basename, isAbsolute } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  REDIRECT_STATUSES,
  createPinnedLookup,
  isPrivateHostname,
  normalizeHostname,
  resolvePublicHost,
} from '../../lib/host-kit.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { readBoundedBody } from './read-bounded-body.js'

const DEFAULT_MAX_REDIRECTS = 5
const LOCAL_PROXY_PREFIXES = [
  '/omnimux-viewer/asset?',
  '/api/local-file?',
  '/omnimux-workflow/api/local-file?',
]
const LOOPBACK_ORIGIN_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i

/**
 * Unwrap viewer/local-file asset proxy URLs (`/omnimux-viewer/asset?p=...`,
 * `/api/local-file?path=...`, `/omnimux-workflow/api/local-file?path=...`, and loopback origin
 * forms) into their underlying filesystem path. Returns trimmed input unchanged otherwise.
 * @param {unknown} source
 */
export function unwrapLocalAssetUrl(source) {
  if (typeof source !== 'string') return source
  const trimmed = source.trim()
  if (!trimmed) return trimmed
  const isRelativeProxy = LOCAL_PROXY_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
  if (!isRelativeProxy && !LOOPBACK_ORIGIN_RE.test(trimmed)) {
    return trimmed
  }
  try {
    const parsed = new URL(trimmed, 'http://localhost')
    if (parsed.pathname === '/omnimux-viewer/asset') {
      const encoded = parsed.searchParams.get('p')
      if (encoded) return Buffer.from(encoded, 'base64url').toString('utf8')
    } else if (
      parsed.pathname === '/api/local-file' ||
      parsed.pathname === '/omnimux-workflow/api/local-file'
    ) {
      const pathParam = parsed.searchParams.get('path')
      if (pathParam) return pathParam
    }
  } catch {}
  return trimmed
}

/**
 * Classify public external HTTP(S) URLs without DNS or network probes. Rejects credentials,
 * loopback/private/link-local/metadata hostnames, and single-label internal hostnames.
 * @param {unknown} url
 * @returns {boolean}
 */
export function isPublicMediaUrl(url) {
  if (typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!/^https?:\/\//i.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    if (isPrivateHostname(parsed.hostname)) return false
    const host = normalizeHostname(parsed.hostname)
    return isIP(host) !== 0 || host.includes('.')
  } catch {
    return false
  }
}

/**
 * Sniff image MIME types from magic bytes (PNG, JPEG, WebP, GIF, BMP, TIFF, HEIC/HEIF).
 * Scans ISO-BMFF `ftyp` compatible brand list up to byte 40 to match `text/image.js`.
 * @param {Uint8Array | Buffer | null | undefined} bytes
 * @returns {'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'image/bmp' | 'image/tiff' | 'image/heic' | 'image/heif' | undefined}
 */
export function detectImageMagic(bytes) {
  if (!bytes || typeof bytes.length !== 'number') return undefined
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif'
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp'
  }
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
  ) {
    return 'image/tiff'
  }
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brands = []
    for (let offset = 8; offset + 4 <= Math.min(bytes.length, 40); offset += 4) {
      brands.push(
        String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]).toLowerCase(),
      )
    }
    if (brands.some((brand) => brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx')) {
      return 'image/heic'
    }
    if (brands.some((brand) => brand === 'heif' || brand === 'mif1' || brand === 'msf1')) {
      return 'image/heif'
    }
  }
  return undefined
}

/**
 * Decode a `data:` URI into raw bytes and its declared MIME string (lowercased).
 * @param {string} uri
 * @param {{
 *   label?: string,
 *   requireBase64?: boolean,
 *   allowEmptyMediaType?: boolean,
 *   rejectEmpty?: boolean,
 *   maxBytes?: number,
 *   asBuffer?: boolean,
 *   stripBase64Whitespace?: boolean,
 *   emptyMessage?: string,
 *   nonBase64Message?: string,
 * }} [opts]
 */
export function decodeMediaDataUri(uri, opts = {}) {
  const {
    label = 'media',
    requireBase64 = false,
    allowEmptyMediaType = true,
    rejectEmpty = true,
    maxBytes,
    asBuffer = true,
    stripBase64Whitespace = true,
    emptyMessage,
    nonBase64Message,
  } = opts
  if (typeof uri !== 'string') {
    throw new OmnimuxError('omnimux-invalid-request', `${label} data URI is malformed`)
  }
  const trimmed = uri.trim()
  const comma = trimmed.indexOf(',')
  if (!trimmed.toLowerCase().startsWith('data:') || comma === -1) {
    throw new OmnimuxError(
      'omnimux-invalid-request',
      requireBase64 ? (nonBase64Message ?? `${label} data URI must be base64`) : `${label} data URI is malformed`,
    )
  }

  const meta = trimmed.slice(5, comma)
  const payload = trimmed.slice(comma + 1)
  const parts = meta.split(';').map((part) => part.trim())
  const declaredRaw = parts[0] && parts[0].toLowerCase() !== 'base64' ? parts[0].toLowerCase() : ''
  const declared = declaredRaw || undefined
  const isBase64 =
    parts.slice(1).some((part) => part.toLowerCase() === 'base64') ||
    (parts.length === 1 && parts[0]?.toLowerCase() === 'base64')
  if (!allowEmptyMediaType && !declared) {
    throw new OmnimuxError('omnimux-invalid-request', `${label} data URI is malformed`)
  }
  if (requireBase64 && !isBase64) {
    throw new OmnimuxError('omnimux-invalid-request', nonBase64Message ?? `${label} data URI must be base64`)
  }

  let buf
  try {
    const rawPayload = isBase64 && stripBase64Whitespace ? payload.replace(/\s+/g, '') : payload
    buf = Buffer.from(rawPayload, isBase64 ? 'base64' : 'utf8')
  } catch {
    throw new OmnimuxError('omnimux-invalid-request', `${label} data URI is malformed`)
  }

  if (rejectEmpty && (!payload || buf.byteLength === 0)) {
    throw new OmnimuxError('omnimux-invalid-request', emptyMessage ?? `${label} data URI has no content`)
  }
  if (typeof maxBytes === 'number' && maxBytes > 0 && buf.byteLength > maxBytes) {
    throw new OmnimuxError('omnimux-invalid-request', `${label} exceeds ${maxBytes} bytes`)
  }
  const data = asBuffer ? buf : Uint8Array.from(buf)
  return { data, mediaType: declared }
}

/**
 * Read a local media file (`file://` URI or absolute path) with stat size pre-check,
 * optional IO error wrapping, and normalized `OmnimuxError` mapping.
 * @param {string} source
 * @param {{
 *   label?: string,
 *   maxBytes?: number,
 *   signal?: AbortSignal,
 *   asBuffer?: boolean,
 *   includePathInAbsoluteError?: boolean,
 *   wrapIoErrors?: boolean,
 * }} [opts]
 */
export async function readLocalMediaFile(source, opts = {}) {
  const {
    label = 'media',
    maxBytes,
    signal,
    asBuffer = true,
    includePathInAbsoluteError = false,
    wrapIoErrors = false,
  } = opts
  const raw = typeof source === 'string' ? source.trim() : ''
  if (!raw) {
    throw new OmnimuxError('omnimux-invalid-request', `${label} is empty`)
  }
  if (signal?.aborted) {
    throw new OmnimuxError('omnimux-aborted', `${label} read aborted`)
  }

  let filePath = raw
  if (/^file:\/\//i.test(raw)) {
    try {
      filePath = fileURLToPath(raw)
    } catch (err) {
      throw new OmnimuxError('omnimux-invalid-request', `invalid ${label} file URL: ${raw}`, { cause: err })
    }
  }
  if (!isAbsolute(filePath)) {
    throw new OmnimuxError(
      'omnimux-invalid-request',
      includePathInAbsoluteError ? `${label} path must be absolute: ${filePath}` : `${label} path must be absolute`,
    )
  }

  let info
  try {
    info = await stat(filePath)
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new OmnimuxError(
        'omnimux-invalid-request',
        wrapIoErrors ? `${label} file is not readable: ${filePath}` : `${label} file not found: ${filePath}`,
        { cause: err },
      )
    }
    if (wrapIoErrors) {
      throw new OmnimuxError('omnimux-invalid-request', `${label} file is not readable: ${filePath}`, { cause: err })
    }
    throw err
  }
  if (!info.isFile()) {
    throw new OmnimuxError(
      'omnimux-invalid-request',
      wrapIoErrors ? `${label} file is not readable: ${filePath}` : `${label} path is not a regular file: ${filePath}`,
    )
  }
  if (typeof maxBytes === 'number' && maxBytes > 0 && info.size > maxBytes) {
    throw new OmnimuxError('omnimux-invalid-request', `${label} exceeds ${maxBytes} bytes`)
  }

  let buf
  try {
    buf = await readFile(filePath, signal ? { signal } : undefined)
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      throw new OmnimuxError('omnimux-aborted', `${label} read aborted`, { cause: err })
    }
    if (err?.code === 'ENOENT') {
      throw new OmnimuxError(
        'omnimux-invalid-request',
        wrapIoErrors ? `${label} file is not readable: ${filePath}` : `${label} file not found: ${filePath}`,
        { cause: err },
      )
    }
    if (wrapIoErrors) {
      throw new OmnimuxError('omnimux-invalid-request', `${label} file is not readable: ${filePath}`, { cause: err })
    }
    throw err
  }

  if (typeof maxBytes === 'number' && maxBytes > 0 && buf.byteLength > maxBytes) {
    throw new OmnimuxError('omnimux-invalid-request', `${label} exceeds ${maxBytes} bytes`)
  }
  const data = asBuffer ? buf : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  return {
    data,
    filePath,
    name: basename(filePath) || label,
    sizeBytes: buf.byteLength,
  }
}

const REVIEWED_OFFICIAL_MEDIA_PROXY_HOSTS = new Set([
  'omnimux.ai',
  'media.aftermark.ai',
  'media.aftermark.workers.dev',
  'lf3-static.bytednsdoc.com',
])

function isReviewedOfficialMediaProxyHost(hostname) {
  if (typeof hostname !== 'string') return false
  const raw = hostname.toLowerCase()
  if (!raw || /[\s[\]%]/.test(raw) || raw.startsWith('.') || raw.includes('..') || /\.{2,}$/.test(raw)) return false
  const clean = normalizeHostname(raw)
  if (!clean || isIP(clean) !== 0 || isPrivateHostname(clean, { allowPublicIpv6Literal: true })) return false
  return REVIEWED_OFFICIAL_MEDIA_PROXY_HOSTS.has(clean) || clean.endsWith('.omnimux.ai')
}

async function resolveSafeTarget(rawUrl, lookup = dnsLookup, { label, errorCode }) {
  try {
    return await resolvePublicHost(rawUrl, {
      lookup,
      requireDotInHostname: true,
      allowSyntheticProxy: isReviewedOfficialMediaProxyHost,
    })
  } catch (err) {
    if (err?.code === 'dns-lookup-failed') {
      throw new OmnimuxError(errorCode, `${label} host DNS resolution failed: ${err.host || rawUrl}`, { cause: err })
    }
    if (err?.code === 'dns-empty') {
      throw new OmnimuxError(errorCode, `${label} host resolved to no addresses: ${err.host || rawUrl}`, { cause: err })
    }
    if (err?.code === 'non-public-ip') {
      throw new OmnimuxError('omnimux-invalid-request', `${label} host resolved to non-public IP: ${err.host || rawUrl}`, { cause: err })
    }
    throw new OmnimuxError('omnimux-invalid-request', `${label} URL target is not a public http(s) host: ${rawUrl}`, { cause: err })
  }
}

function pinnedNodeRequest({
  target,
  method,
  headers,
  signal,
  requestImpl,
  label,
  errorCode,
  formatNetworkError,
}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new OmnimuxError('omnimux-aborted', `${label} fetch aborted`))
      return
    }
    const transport = requestImpl ?? (target.url.protocol === 'https:' ? httpsRequest : httpRequest)
    const pinnedLookup = createPinnedLookup(target.addresses)
    let settled = false
    let req
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
    }
    const finishError = (err) => {
      if (settled) return
      settled = true
      cleanup()
      if (err instanceof OmnimuxError) {
        reject(err)
        return
      }
      if (err?.name === 'AbortError' || signal?.aborted) {
        reject(new OmnimuxError('omnimux-aborted', `${label} fetch aborted`, { cause: err }))
        return
      }
      const msg = formatNetworkError
        ? formatNetworkError(err)
        : (err instanceof Error ? err.message : String(err))
      reject(new OmnimuxError(errorCode, msg, { cause: err }))
    }
    const onAbort = () => {
      const abortErr = new OmnimuxError('omnimux-aborted', `${label} fetch aborted`)
      req?.destroy?.(abortErr)
      finishError(abortErr)
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      req = transport(
        target.url,
        {
          method,
          headers: { ...headers, 'accept-encoding': 'identity' },
          signal,
          agent: false,
          lookup: pinnedLookup,
          ...(target.url.protocol === 'https:' && isIP(target.host) === 0 ? { servername: target.host } : {}),
        },
        (incoming) => {
          if (settled) {
            incoming?.destroy?.()
            return
          }
          try {
            const status = incoming?.statusCode ?? 500
            if (!Number.isInteger(status) || status < 200 || status > 599) {
              incoming?.resume?.()
              finishError(new OmnimuxError(errorCode, `${label} server returned invalid HTTP status: ${status}`))
              return
            }
            const resHeaders = new Headers()
            for (const [k, v] of Object.entries(incoming.headers ?? {})) {
              if (v !== undefined) resHeaders.set(k, Array.isArray(v) ? v.join(', ') : String(v))
            }
            const hasNullBody =
              method === 'HEAD' ||
              status === 204 ||
              status === 205 ||
              status === 304 ||
              REDIRECT_STATUSES.has(status)
            if (hasNullBody) {
              incoming?.on?.('error', finishError)
              incoming?.resume?.()
              settled = true
              cleanup()
              resolve(new Response(null, { status, headers: resHeaders }))
              return
            }
            const webBody = Readable.toWeb(incoming)
            settled = true
            cleanup()
            resolve(new Response(webBody, { status, headers: resHeaders }))
          } catch (err) {
            incoming?.destroy?.()
            req?.destroy?.()
            finishError(err)
          }
        },
      )
    } catch (err) {
      finishError(err)
      return
    }
    req?.on?.('error', finishError)
    req?.end?.()
  })
}

/**
 * Perform an HTTP/HTTPS request (`GET`, `HEAD`, etc.) against a public URL with SSRF checks,
 * hop-by-hop redirect re-validation, and DNS IP pinning (ignoring `globalThis.fetch` so DNS pinning
 * cannot be bypassed by ambient fetch). Custom `fetcher` doubles (excluding `globalThis.fetch`)
 * remain supported for deterministic unit tests.
 * @param {string} url
 * @param {{
 *   method?: string,
 *   label?: string,
 *   fetcher?: typeof fetch,
 *   lookup?: typeof dnsLookup,
 *   requestImpl?: Function,
 *   signal?: AbortSignal,
 *   maxRedirects?: number,
 *   resolveHeaders?: (parsedUrl: URL) => Record<string, string> | undefined,
 *   errorCode?: string,
 *   formatNetworkError?: (err: unknown) => string,
 * }} [opts]
 */
export async function fetchPublicRemoteResponse(url, opts = {}) {
  const {
    method = 'GET',
    label = 'media',
    fetcher,
    lookup,
    requestImpl,
    signal,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    resolveHeaders,
    errorCode = 'omnimux-invalid-request',
    formatNetworkError,
  } = opts

  const trimmed = typeof url === 'string' ? url.trim() : ''
  if (!isPublicMediaUrl(trimmed)) {
    throw new OmnimuxError('omnimux-invalid-request', `${label} URL target is not a public http(s) host: ${url}`)
  }

  let current = new URL(trimmed).href
  const useInjectedFetcher = typeof fetcher === 'function' && fetcher !== globalThis.fetch && !requestImpl

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    let target
    if (useInjectedFetcher && !lookup) {
      if (!isPublicMediaUrl(current)) {
        throw new OmnimuxError('omnimux-invalid-request', `${label} URL target is not a public http(s) host: ${current}`)
      }
      const parsed = new URL(current)
      target = { url: parsed, host: parsed.hostname, addresses: [] }
    } else {
      target = await resolveSafeTarget(current, lookup, { label, errorCode })
    }

    if (signal?.aborted) {
      throw new OmnimuxError('omnimux-aborted', `${label} fetch aborted`)
    }

    const rawHeaders = typeof resolveHeaders === 'function' ? resolveHeaders(target.url) : undefined
    const headers = {}
    if (rawHeaders && typeof rawHeaders === 'object') {
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (v !== undefined) headers[k] = v
      }
    }

    let response
    if (useInjectedFetcher) {
      try {
        response = await fetcher(target.url.href, {
          method,
          headers,
          redirect: 'manual',
          ...(signal ? { signal } : {}),
        })
      } catch (err) {
        if (err instanceof OmnimuxError) throw err
        if (err?.name === 'AbortError' || signal?.aborted) {
          throw new OmnimuxError('omnimux-aborted', `${label} fetch aborted`, { cause: err })
        }
        const msg = formatNetworkError
          ? formatNetworkError(err)
          : `failed to fetch ${label}: ${err instanceof Error ? err.message : String(err)}`
        throw new OmnimuxError(errorCode, msg, { cause: err })
      }
      if (!response) {
        throw new OmnimuxError(errorCode, `${label} fetch returned no response`)
      }
      if (typeof response.status === 'number' && (response.status < 200 || response.status > 599)) {
        throw new OmnimuxError(errorCode, `${label} server returned invalid HTTP status: ${response.status}`)
      }
    } else {
      response = await pinnedNodeRequest({
        target,
        method,
        headers,
        signal,
        requestImpl,
        label,
        errorCode,
        formatNetworkError,
      })
    }

    if (typeof response.status === 'number' && REDIRECT_STATUSES.has(response.status)) {
      await response.body?.cancel?.().catch(() => {})
      const location = response.headers?.get?.('location')
      if (!location) {
        throw new OmnimuxError(errorCode, `${label} redirect missing location`, { status: response.status })
      }
      if (hop >= maxRedirects) {
        throw new OmnimuxError(errorCode, `${label} download exceeded redirect limit`)
      }
      try {
        current = new URL(location, target.url).href
      } catch {
        throw new OmnimuxError('omnimux-invalid-request', `${label} redirect target is invalid`)
      }
      continue
    }

    return { response, url: current }
  }

  throw new OmnimuxError(errorCode, `${label} download exceeded redirect limit`)
}

/**
 * Fetch remote media bytes safely over public HTTP(S) with SSRF/redirect/DNS-pinning guards
 * and bounded body reading.
 * @param {string} url
 * @param {{
 *   maxBytes: number,
 *   label?: string,
 *   fetcher?: typeof fetch,
 *   lookup?: typeof dnsLookup,
 *   requestImpl?: Function,
 *   signal?: AbortSignal,
 *   maxRedirects?: number,
 *   resolveHeaders?: (parsedUrl: URL) => Record<string, string> | undefined,
 *   errorCode?: string,
 *   asBuffer?: boolean,
 *   formatNetworkError?: (err: unknown) => string,
 *   formatHttpError?: (status: number) => string,
 *   formatBodyError?: (err: unknown) => string,
 *   overflowMessage?: string,
 * }} opts
 */
export async function fetchPublicRemoteMedia(url, opts) {
  const {
    maxBytes,
    signal,
    label = 'media',
    errorCode = 'omnimux-invalid-request',
    asBuffer = true,
    formatHttpError,
    formatBodyError,
    overflowMessage,
    ...requestOpts
  } = opts

  const { response, url: finalUrl } = await fetchPublicRemoteResponse(url, {
    ...requestOpts,
    method: 'GET',
    signal,
    label,
    errorCode,
  })

  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {})
    const msg = formatHttpError
      ? formatHttpError(response.status)
      : `${label} URL returned HTTP ${response.status}`
    throw new OmnimuxError(errorCode, msg, { status: response.status })
  }

  let rawBytes
  try {
    if (response.body?.getReader) {
      rawBytes = await readBoundedBody(response, maxBytes, {
        signal,
        message: overflowMessage ?? `${label} exceeds ${maxBytes} bytes`,
      })
    } else if (typeof response.arrayBuffer === 'function') {
      const buf = new Uint8Array(await response.arrayBuffer())
      if (Number.isSafeInteger(maxBytes) && maxBytes > 0 && buf.byteLength > maxBytes) {
        throw new Error(overflowMessage ?? `${label} exceeds ${maxBytes} bytes`)
      }
      rawBytes = buf
    } else {
      throw new Error('media response has no readable body')
    }
  } catch (err) {
    if (err instanceof OmnimuxError) throw err
    if (err?.name === 'AbortError' || signal?.aborted) {
      throw new OmnimuxError('omnimux-aborted', `${label} fetch aborted`, { cause: err })
    }
    const msg = formatBodyError ? formatBodyError(err) : (err instanceof Error ? err.message : String(err))
    throw new OmnimuxError(errorCode, msg, { cause: err })
  }

  const contentType = typeof response.headers?.get === 'function'
    ? String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() || undefined
    : undefined
  const data = asBuffer
    ? Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength)
    : rawBytes
  const name = basename(new URL(finalUrl).pathname) || label
  return { data, contentType, url: finalUrl, name, headers: response.headers }
}
