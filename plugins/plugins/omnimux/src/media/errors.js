import { classifyChannelFailure } from '../errors/channel-classifier.js'

/**
 * Extract structured `details` attached by upstream transport layers along the
 * error/cause chain without introducing extra file dependencies (kept self-
 * contained so isolated fixture tests that copy only `errors.js` still run).
 *
 * @param {unknown} error
 * @returns {Record<string, unknown> | undefined}
 */
const RAW_TRANSPORT_DETAIL_KEYS = new Set(['body', 'rawBody', 'response', 'headers', 'request'])

function sanitizeAttachedDetails(rawDetails) {
  const clean = {}
  for (const [key, value] of Object.entries(rawDetails)) {
    if (RAW_TRANSPORT_DETAIL_KEYS.has(key)) continue
    if (key === 'code' && (value === 'ADAPTER_FAILED' || value === 'adapter-failed')) continue
    clean[key] = value
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

function pickAttachedDetails(error) {
  let current = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    const rec = /** @type {{ details?: unknown, cause?: unknown }} */ (current)
    if (rec.details && typeof rec.details === 'object' && !Array.isArray(rec.details)) {
      return sanitizeAttachedDetails(/** @type {Record<string, unknown>} */ (rec.details))
    }
    current = rec.cause
  }
  return undefined
}

export class OmnimuxError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {ErrorOptions & { status?: number, details?: unknown, retryable?: boolean }} [options]
   */
  constructor(code, message, options = {}) {
    super(message, options)
    this.name = 'OmnimuxError'
    this.code = code
    if (typeof options.status === 'number') this.status = options.status
    if (options.details !== undefined) this.details = options.details
    // Pure data (#1382): states whether repeating the request could plausibly
    // change the answer. It never retries anything by itself — the poll loop is
    // the only retry authority.
    if (options.retryable !== undefined) this.retryable = options.retryable
  }
}

/**
 * runtime-kit wraps HTTP failures as `ADAPTER_FAILED` and hides the
 * provider message on `error.cause`. Classify the entire envelope before
 * returning it so routing diagnostics cannot reach canvas / tool errors.
 *
 * @param {unknown} error
 * @returns {unknown}
 */
export function unwrapAdapterError(error) {
  const upstreamDetail = pickAttachedDetails(error)
  const channel = classifyChannelFailure(error)
  if (channel) {
    return new OmnimuxError(
      channel.code,
      channel.message,
      upstreamDetail ? { details: upstreamDetail } : undefined,
    )
  }
  if (!error || typeof error !== 'object') return error
  const coded = /** @type {{ code?: unknown, message?: unknown, cause?: unknown }} */ (error)
  if (coded.code !== 'ADAPTER_FAILED') {
    return error
  }
  // #2975: a domain error thrown inside the adapter fetcher (the
  // credential-type rejection) must keep its own code — flattening it into
  // ADAPTER_FAILED loses the guidance the canvas is supposed to show. The
  // runtime nests it one level deeper (ADAPTER_FAILED → HTTP adapter error →
  // domain error), so look through one wrapper. Only OmnimuxError penetrates;
  // runtime-kit's own typed failures keep ADAPTER_FAILED.
  const nested = coded.cause && typeof coded.cause === 'object' ? /** @type {{ cause?: unknown }} */ (coded.cause).cause : undefined
  for (const candidate of [coded.cause, nested]) {
    if (candidate instanceof OmnimuxError && candidate.code !== 'ADAPTER_FAILED') {
      if (upstreamDetail && candidate.details === undefined) {
        candidate.details = upstreamDetail
      }
      return candidate
    }
  }
  const detail = collectCauseMessages(coded.cause)
  const base = typeof coded.message === 'string' && coded.message.trim()
    ? coded.message.trim()
    : 'Adapter failed'
  const message = detail && !base.includes(detail) ? `${base}: ${detail}` : base
  if (error instanceof OmnimuxError && error.message === message) {
    if (upstreamDetail && error.details === undefined) error.details = upstreamDetail
    return error
  }
  return new OmnimuxError('ADAPTER_FAILED', message, {
    ...(error instanceof Error ? { cause: error } : {}),
    ...(upstreamDetail ? { details: upstreamDetail } : {}),
  })
}

/**
 * @param {unknown} cause
 * @returns {string}
 */
function collectCauseMessages(cause) {
  /** @type {string[]} */
  const parts = []
  const seen = new Set()
  let current = cause
  for (let depth = 0; depth < 6 && current; depth += 1) {
    if (seen.has(current)) break
    seen.add(current)
    if (current instanceof Error) {
      const text = current.message.trim()
      if (text && !parts.includes(text)) parts.push(text)
      current = current.cause
      continue
    }
    const text = String(current).trim()
    if (text && !parts.includes(text)) parts.push(text)
    break
  }
  return parts.join(': ')
}
