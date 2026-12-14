/**
 * Canonical Hub Host HTTP foundation: request admission, header reading,
 * local-origin verification, secret-guarded JSON responses, and bounded JSON bodies.
 */
import {
  HttpBodyError,
  readJsonBody as readBoundedJsonBody,
  sendJson as sendHostKitJson,
} from '../../lib/host-kit.js'
import { AVATAR_SECRET_PATTERN, SECRET_PATTERN } from '../errors/redact.js'
import { assertLocalWrite, isLocalRequest, readOriginHeaders } from './local-origin.js'

export { hostRequestRejection, requestRejection } from '../../lib/host-kit.js'
export { assertLocalWrite, isLocalRequest, readOriginHeaders }
export { AVATAR_SECRET_PATTERN, SECRET_PATTERN }

export const DEFAULT_JSON_BODY_MAX_BYTES = 16 * 1024 * 1024

/**
 * Case-insensitive single header lookup.
 *
 * @param {{ headers?: Record<string, string | string[] | undefined> } | undefined} req
 * @param {string} name
 * @returns {string | undefined}
 */
export function readHeader(req, name) {
  const headers = req?.headers ?? {}
  const value = headers[name] ?? headers[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

/**
 * Send a JSON HTTP response guarded against accidental secret emission.
 *
 * @param {import('node:http').ServerResponse | { writeHead: Function, end: Function, destroyed?: boolean, writableEnded?: boolean }} res
 * @param {number} status
 * @param {unknown} body
 * @param {string | { corsOrigin?: string, headers?: Record<string, string>, secretGuard?: (text: string) => boolean, skipIfEnded?: boolean }} [corsOriginOrOptions]
 * @returns {boolean}
 */
export function sendJson(res, status, body, corsOriginOrOptions = '') {
  const opts = typeof corsOriginOrOptions === 'string'
    ? { corsOrigin: corsOriginOrOptions }
    : (corsOriginOrOptions ?? {})
  if (opts.skipIfEnded && (res?.destroyed || res?.writableEnded)) {
    return false
  }
  const corsOrigin = typeof opts.corsOrigin === 'string' ? opts.corsOrigin : ''
  /** @type {Record<string, string>} */
  const headers = {}
  if (corsOrigin !== '') {
    headers['Access-Control-Allow-Origin'] = corsOrigin
    headers['Access-Control-Allow-Headers'] = '*'
    headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
    headers['Access-Control-Allow-Private-Network'] = 'true'
  }
  if (opts.headers) Object.assign(headers, opts.headers)
  const secretGuard = typeof opts.secretGuard === 'function'
    ? opts.secretGuard
    : (text) => SECRET_PATTERN.test(text)
  return sendHostKitJson(res, status, body, {
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    secretGuard,
  })
}

/**
 * Read and parse a bounded JSON request body, returning `{}` on empty payloads,
 * `null` on invalid JSON, and throwing `code: 'request_too_large'` when oversized.
 *
 * @param {import('node:http').IncomingMessage | AsyncIterable<Buffer | Uint8Array | string>} req
 * @param {number} [maxBytes]
 * @returns {Promise<unknown>}
 */
export async function readJsonBody(req, maxBytes = DEFAULT_JSON_BODY_MAX_BYTES) {
  try {
    return await readBoundedJsonBody(req, { maxBytes, emptyValue: {} })
  } catch (error) {
    if (error instanceof HttpBodyError && error.code === 'payload-too-large') {
      throw Object.assign(new Error('request too large'), { code: 'request_too_large' })
    }
    throw error
  }
}

/**
 * Enforce strict same-origin/local write admission and send `403 { error: 'not-local' }` on failure.
 * @param {import('node:http').IncomingMessage | { headers?: Record<string, string | string[] | undefined>, socket?: { encrypted?: boolean } }} req
 * @param {import('node:http').ServerResponse | { writeHead: Function, end: Function }} res
 * @returns {boolean}
 */
export function requireLocalWrite(req, res) {
  try {
    assertLocalWrite({
      ...readOriginHeaders(req),
      host: req.headers?.host,
      secure: Boolean(req.socket?.encrypted),
    }, { rejectSameSite: true })
    return true
  } catch {
    sendJson(res, 403, { error: 'not-local' })
    return false
  }
}

/**
 * Handle CORS preflight (`OPTIONS` -> 204) and reject unexpected HTTP methods.
 * Returns `true` when a response was already sent.
 * @param {{ method?: string }} req
 * @param {import('node:http').ServerResponse | { writeHead: Function, end: Function }} res
 * @param {string | string[]} expected
 * @param {{ status?: number, error?: string }} [options]
 * @returns {boolean}
 */
export function rejectDisallowedMethod(req, res, expected, { status = 404, error = 'not found' } = {}) {
  const method = (req?.method || 'GET').toUpperCase()
  if (method === 'OPTIONS') {
    sendJson(res, 204, {})
    return true
  }
  const allowed = Array.isArray(expected) ? expected : [expected]
  if (!allowed.includes(method)) {
    sendJson(res, status, { error })
    return true
  }
  return false
}
