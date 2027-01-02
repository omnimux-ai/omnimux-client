import { classifyChannelFailure } from './channel-classifier.js'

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

/**
 * Extract structured `details` attached by upstream transport layers along the
 * error/cause chain.
 *
 * @param {unknown} error
 * @returns {Record<string, unknown> | undefined}
 */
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
   * @param {ErrorOptions & {
   *   status?: number,
   *   details?: unknown,
   *   retryable?: boolean,
   *   remediation?: string,
   *   nextAction?: string,
   *   missingPrerequisite?: string,
   * }} [options]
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
    if (typeof options.remediation === 'string' && options.remediation.trim()) {
      this.remediation = options.remediation.trim()
    }
    if (typeof options.nextAction === 'string' && options.nextAction.trim()) {
      this.nextAction = options.nextAction.trim()
    }
    if (typeof options.missingPrerequisite === 'string' && options.missingPrerequisite.trim()) {
      this.missingPrerequisite = options.missingPrerequisite.trim()
    }
  }
}

/**
 * Build the non-retryable `client-version-too-old` error from a
 * `classifyQuotaFailure` result without making `quota-classifier.js` import
 * this module (keeps the classifier browser-clean and cycle-free).
 *
 * @param {{ message?: string, status?: number, minVersion?: string }} classified
 * @param {{ status?: number, details?: Record<string, unknown> }} [options]
 * @returns {OmnimuxError}
 */
export function clientVersionTooOldError(classified, options = {}) {
  const status = typeof options.status === 'number' && Number.isFinite(options.status)
    ? options.status
    : (typeof classified?.status === 'number' && Number.isFinite(classified.status) ? classified.status : undefined)
  const details = {
    ...(options.details && typeof options.details === 'object' ? options.details : {}),
    ...(typeof classified?.minVersion === 'string' && classified.minVersion.trim()
      ? { minVersion: classified.minVersion.trim() }
      : {}),
  }
  return new OmnimuxError(
    'client-version-too-old',
    typeof classified?.message === 'string' && classified.message.trim()
      ? classified.message.trim()
      : '当前 OmniMux 客户端版本过旧，请升级后再试。',
    {
      ...(status !== undefined ? { status } : {}),
      retryable: false,
      ...(Object.keys(details).length > 0 ? { details } : {}),
    },
  )
}

/**
 * Project any thrown error into a self-healing structured tool error envelope
 * without discarding existing error codes, messages, or upstream details.
 *
 * @param {unknown} error
 * @returns {{
 *   ok: false,
 *   error: {
 *     code: string,
 *     message: string,
 *     retryable: boolean,
 *     remediation?: string,
 *     nextAction?: string,
 *     missingPrerequisite?: string,
 *     details?: unknown,
 *   },
 * }}
 */
export function toToolErrorEnvelope(error) {
  const err = /** @type {Record<string, unknown> | null} */ (error && typeof error === 'object' ? error : null)
  const code = typeof err?.code === 'string' && err.code.trim() ? err.code.trim() : 'omnimux-error'
  const message = typeof err?.message === 'string' && err.message.trim()
    ? err.message.trim()
    : (typeof error === 'string' && error.trim() ? error.trim() : 'Unknown error')
  const retryable = typeof err?.retryable === 'boolean' ? err.retryable : false
  const out = { code, message, retryable }
  if (typeof err?.remediation === 'string' && err.remediation.trim()) {
    out.remediation = err.remediation.trim()
  }
  if (typeof err?.nextAction === 'string' && err.nextAction.trim()) {
    out.nextAction = err.nextAction.trim()
  }
  if (typeof err?.missingPrerequisite === 'string' && err.missingPrerequisite.trim()) {
    out.missingPrerequisite = err.missingPrerequisite.trim()
  }
  if (err?.details !== undefined) {
    out.details = err.details
  }
  return { ok: false, error: out }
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
