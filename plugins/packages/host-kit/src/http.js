/**
 * Canonical HTTP server helpers for host-side plugin dispatchers:
 * host/origin request admission, byte-range parsing, secret-guarded JSON responses,
 * and bounded body/JSON reading.
 */

/**
 * Verify a request came through an authenticated host peer or legacy connection guard.
 *
 * @param {import('node:http').IncomingMessage | { headers?: Record<string, unknown>, method?: string }} req
 * @param {(() => { requestRejection?: (req: any) => number | undefined } | undefined) | undefined} getConnection
 * @param {unknown} [peer]
 * @param {{ onError?: (err: unknown) => void }} [opts]
 * @returns {number | undefined} HTTP error status code if rejected, otherwise `undefined`
 */
export function hostRequestRejection(req, getConnection, peer, opts = {}) {
  if (peer !== undefined && peer !== null && typeof peer === 'object') return undefined
  try {
    const connection = getConnection?.()
    if (typeof connection?.requestRejection !== 'function') return 503
    const raw = connection.requestRejection(req)
    if (raw === undefined) return undefined
    const status = typeof raw === 'number' ? raw : raw?.status
    return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 403
  } catch (err) {
    opts.onError?.(err)
    return 503
  }
}

/**
 * Host authentication plus exact browser-origin admission.
 * Native authenticated clients have no browser headers and pass origin checks.
 *
 * @param {any} req
 * @param {(() => { requestRejection?: (req: any) => number | { status?: number } | undefined } | undefined) | undefined} getConnection
 * @param {unknown} [peer]
 * @param {{ onError?: (err: unknown) => void }} [opts]
 * @returns {number | undefined}
 */
export function requestRejection(req, getConnection, peer, opts = {}) {
  try {
    const headers = req?.headers || {}
    if (headers['sec-fetch-site'] === 'cross-site' || headers['sec-fetch-site'] === 'same-site') return 403
    const source = headers.origin ?? headers.referer
    if (source !== undefined) {
      if (typeof source !== 'string' || !source || source === 'null') return 403
      if (typeof headers.host !== 'string' || !headers.host.trim()) return 403
      const actual = new URL(source)
      const expected = new URL(`${req?.socket?.encrypted ? 'https' : 'http'}://${headers.host.trim()}`)
      if (
        !['http:', 'https:'].includes(actual.protocol)
        || actual.username
        || actual.password
        || actual.origin !== expected.origin
      ) {
        return 403
      }
      if (headers.origin !== undefined && (actual.pathname !== '/' || actual.search || actual.hash)) return 403
    } else if (headers['sec-fetch-site'] !== undefined) {
      // Browser writes must carry an origin or referer; ordinary same-origin GET may omit both.
      const method = String(req?.method || 'GET').toUpperCase()
      if (!['GET', 'HEAD'].includes(method)) return 403
    }
  } catch {
    return 403
  }
  return hostRequestRejection(req, getConnection, peer, opts)
}

/**
 * Parse a single HTTP `Range: bytes=...` header against `totalSize`.
 * When `strict: true`, malformed units or multi-range specs return `{ invalid: true }`;
 * when `strict: false` (default), non-`bytes=` units and multi-range fall back to `null` (200).
 *
 * @param {string | undefined} rangeHeader
 * @param {number} totalSize
 * @param {{ strict?: boolean }} [opts]
 * @returns {{ start: number, end: number } | { invalid: true } | null}
 */
export function parseByteRange(rangeHeader, totalSize, opts = {}) {
  if (typeof rangeHeader !== 'string' || rangeHeader === '') return null
  const strict = opts.strict === true
  const trimmed = rangeHeader.trim()
  if (!/^bytes=/i.test(trimmed)) return strict ? { invalid: true } : null
  const spec = trimmed.slice(6).trim()
  if (spec === '') return { invalid: true }
  if (spec.includes(',')) return strict ? { invalid: true } : null
  const match = /^(\d*)-(\d*)$/.exec(spec)
  if (!match || (match[1] === '' && match[2] === '')) return { invalid: true }
  if (!Number.isFinite(totalSize) || totalSize <= 0) return { invalid: true }
  if (match[1] === '') {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true }
    return { start: Math.max(0, totalSize - suffix), end: totalSize - 1 }
  }
  const start = Number(match[1])
  const rawEnd = match[2] === '' ? totalSize - 1 : Number(match[2])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(rawEnd) || start < 0 || start >= totalSize || rawEnd < start) {
    return { invalid: true }
  }
  return { start, end: Math.min(rawEnd, totalSize - 1) }
}

/**
 * Derive a deterministic ETag for a preview media response stream.
 * Explicit `stream.etag` wins; otherwise combines byte size and mtimeMs.
 *
 * @param {{ etag?: string, size?: number, mtimeMs?: number } | null | undefined} stream
 * @returns {string | null}
 */
export function buildPreviewEtag(stream) {
  if (typeof stream?.etag === 'string' && stream.etag.trim() !== '') {
    return stream.etag.trim()
  }
  if (Number.isFinite(stream?.size) && Number.isFinite(stream?.mtimeMs)) {
    const sizePart = Math.max(0, Math.floor(Number(stream.size))).toString(36)
    const mtimePart = Math.max(0, Math.floor(Number(stream.mtimeMs))).toString(36)
    return `W/"${sizePart}-${mtimePart}"`
  }
  return null
}

function normalizeEtagValue(raw) {
  const trimmed = String(raw ?? '').trim()
  if (trimmed === '') return ''
  return trimmed.startsWith('W/') ? trimmed.slice(2).trim() : trimmed
}

/**
 * Check whether an incoming GET/HEAD preview request matches the current ETag
 * and may answer `304 Not Modified`. Range requests never short-circuit to 304.
 *
 * @param {{ method?: string, headers?: Record<string, string | string[] | undefined> } | null | undefined} req
 * @param {string | null | undefined} etag
 * @returns {boolean}
 */
export function isPreviewNotModified(req, etag) {
  if (typeof etag !== 'string' || etag.trim() === '') return false
  const method = String(req?.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') return false
  const headers = req?.headers
  if (!headers || typeof headers !== 'object') return false
  const rawRange = headers.range
  if (rawRange !== undefined && String(Array.isArray(rawRange) ? rawRange[0] : rawRange).trim() !== '') {
    return false
  }
  const rawMatch = headers['if-none-match']
  if (rawMatch === undefined) return false
  const candidate = Array.isArray(rawMatch) ? rawMatch.join(',') : String(rawMatch)
  if (candidate.trim() === '') return false
  const expected = normalizeEtagValue(etag)
  if (!expected) return false
  for (const part of candidate.split(',')) {
    const token = part.trim()
    if (token === '*') return true
    if (normalizeEtagValue(token) === expected) return true
  }
  return false
}

/**
 * Write a JSON response with optional secret redaction guard, headers, 204 body omission, and Content-Length.
 *
 * @param {import('node:http').ServerResponse | { writeHead: Function, end: Function }} res
 * @param {number} status
 * @param {unknown} body
 * @param {{
 *   headers?: Record<string, string>,
 *   secretGuard?: (serialized: string) => boolean,
 *   secretErrorBody?: unknown,
 *   onSecretBlocked?: (info: { status: number, text: string }) => void,
 *   omitBodyOn204?: boolean,
 *   contentLength?: boolean,
 * }} [opts]
 * @returns {boolean} `true` if sent normally, `false` if blocked by `secretGuard`
 */
export function sendJson(res, status, body, opts = {}) {
  const omitBodyOn204 = opts.omitBodyOn204 === true
  const text = omitBodyOn204 && status === 204 ? '' : JSON.stringify(body)
  if (!(omitBodyOn204 && status === 204) && typeof opts.secretGuard === 'function' && opts.secretGuard(text)) {
    opts.onSecretBlocked?.({ status, text })
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(opts.secretErrorBody ?? { error: 'refused to emit a secret' }))
    return false
  }
  const resHeaders = {
    'Content-Type': 'application/json; charset=utf-8',
    ...(opts.contentLength ? { 'Content-Length': Buffer.byteLength(text) } : {}),
    ...opts.headers,
  }
  res.writeHead(status, resHeaders)
  res.end(text)
  return true
}

/**
 * Typed HTTP body parsing / size-limit error thrown by `readRawBody` and `readJsonBody`.
 */
export class HttpBodyError extends Error {
  /**
   * @param {'payload-too-large' | 'invalid-json'} code
   * @param {string} message
   * @param {number} [limit]
   */
  constructor(code, message, limit) {
    super(message)
    this.name = 'HttpBodyError'
    this.code = code
    if (limit !== undefined) this.limit = limit
  }
}

/**
 * Read a bounded request body stream into a single Buffer.
 *
 * @param {import('node:http').IncomingMessage | AsyncIterable<Buffer | Uint8Array | string>} req
 * @param {{
 *   maxBytes?: number,
 *   checkContentLength?: boolean,
 *   keepOpen?: boolean,
 *   drainOnOverflow?: boolean,
 *   destroyOnOverflow?: boolean,
 * }} [opts]
 * @returns {Promise<Buffer>}
 */
export async function readRawBody(req, opts = {}) {
  const maxBytes = typeof opts.maxBytes === 'number' && opts.maxBytes >= 0 ? opts.maxBytes : 1024 * 1024
  const keepOpen = opts.keepOpen === true
  const drainOnOverflow = opts.drainOnOverflow === true
  const destroyOnOverflow = opts.destroyOnOverflow === true

  if (opts.checkContentLength) {
    const rawHeader = req?.headers?.['content-length']
    const firstHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader
    if (firstHeader !== undefined) {
      const declared = Number(firstHeader)
      if (Number.isFinite(declared) && declared > maxBytes) {
        if (keepOpen) req?.resume?.()
        throw new HttpBodyError('payload-too-large', `request body exceeds ${maxBytes} bytes`, maxBytes)
      }
    }
  }

  const input = keepOpen && typeof req?.iterator === 'function'
    ? req.iterator({ destroyOnReturn: false })
    : req

  const chunks = []
  let total = 0
  let overflow = false
  for await (const chunk of input) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      if (drainOnOverflow) {
        overflow = true
        chunks.length = 0
        continue
      }
      if (destroyOnOverflow) req?.destroy?.()
      else if (keepOpen) req?.resume?.()
      throw new HttpBodyError('payload-too-large', `request body exceeds ${maxBytes} bytes`, maxBytes)
    }
    chunks.push(buf)
  }

  if (overflow) {
    throw new HttpBodyError('payload-too-large', `request body exceeds ${maxBytes} bytes`, maxBytes)
  }

  return Buffer.concat(chunks, total)
}

/**
 * Read and parse a bounded JSON request body.
 *
 * @param {import('node:http').IncomingMessage | AsyncIterable<Buffer | Uint8Array | string>} req
 * @param {{
 *   maxBytes?: number,
 *   checkContentLength?: boolean,
 *   keepOpen?: boolean,
 *   drainOnOverflow?: boolean,
 *   destroyOnOverflow?: boolean,
 *   emptyValue?: unknown,
 *   onInvalidJson?: 'null' | 'throw',
 * }} [opts]
 * @returns {Promise<unknown>}
 */
export async function readJsonBody(req, opts = {}) {
  const raw = await readRawBody(req, opts)
  if (raw.length === 0) {
    return opts.emptyValue !== undefined ? opts.emptyValue : {}
  }
  try {
    return JSON.parse(raw.toString('utf8'))
  } catch (err) {
    if (opts.onInvalidJson === 'throw') {
      const msg = err instanceof Error ? err.message : String(err)
      throw new HttpBodyError('invalid-json', `Malformed JSON request body: ${msg}`)
    }
    return null
  }
}
