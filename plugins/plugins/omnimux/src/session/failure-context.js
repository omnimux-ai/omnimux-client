/**
 * Bounded, redacted per-session failure metadata tracker for Hub (`omnimux`).
 *
 * Captures request-level context (`agent/request-finish`) and terminal turn
 * failures (`session/event` with `turn/end` error reason) so the client
 * `TurnFailureRecoveryCard` can present accurate channel-aware actions without
 * guessing from prose error strings.
 *
 * Security invariants:
 * - Only whitelisted scalar metadata is retained; raw HTTP bodies, headers,
 *   cookies, tokens, and local filesystem paths are never stored.
 * - Messages are redacted with {@link redactToolErrorText} and truncated.
 * - Memory is bounded per session and across sessions via LRU eviction, and
 *   cleaned on `session/disposed`.
 */

import { agentIdForSubscriptionProvider } from '../agents/cli-credential-import.js'
import { classifyChannelFailure } from '../errors/channel-classifier.js'
import { classifyQuotaFailure } from '../errors/quota-classifier.js'
import { redactToolErrorText } from './tool-error-log.js'

export const MAX_FAILURE_SESSIONS = 64
export const MAX_FAILURES_PER_SESSION = 8
export const MAX_SAFE_MESSAGE_CHARS = 240
export const MAX_RETRY_AFTER_MS = 600_000

const LOCAL_CLI_PROVIDERS = new Set(['claude-code', 'codex', 'openai-codex', 'gemini-cli'])
const MACHINE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const PRESERVED_DSH_CODES = new Set([
  'ACCOUNT_QUOTA',
  'ACCOUNT_SIGNED_OUT',
  'ACCOUNT_SIGN_IN_REQUIRED',
  'QUOTA',
  'RATE_LIMIT',
  'AUTH',
  'TIMEOUT',
  'TRANSPORT',
  'SERVER',
  'EMPTY_RESPONSE',
  'STREAM_CLOSED',
  'INTERRUPTED',
  'INVALID_TOOL_ARGUMENTS',
  'CONTEXT_LENGTH',
  'CONTEXT_OVERFLOW',
  'CONTEXT_WINDOW_EXCEEDED',
  'ACCOUNT_TOKEN_INVALID',
  'INVALID_CREDENTIAL',
  'MISSING_CREDENTIAL',
  'UNKNOWN_MODEL',
  'MODEL_NOT_FOUND',
  'OVERLOADED',
  'CHANNEL_UNAVAILABLE',
])

const MODEL_NOT_FOUND_CODES = new Set(['MODEL_NOT_FOUND', 'model_not_found', 'UNKNOWN_MODEL'])
const MODEL_NOT_FOUND_TEXT_RE = /\bmodel[_\s-]*not[_\s-]*found\b|\bunknown[\s_-]+model\b|\bmodel\s+["'`]?[\w.:/-]+["'`]?\s+(?:does not exist|not found|is not supported|unavailable)\b|模型不存在|未找到模型|不支持该模型|模型已下架/i

/**
 * Detect deterministic missing/retired-model failures that must not be retried
 * under DSH's default `SERVER` retry policy (since gateways often emit HTTP 503
 * `model_not_found`, which `dsh-llm-pi-ai` folds into `code: 'SERVER'`).
 * @param {unknown} failure
 * @returns {boolean}
 */
export function isModelNotFoundFailure(failure) {
  if (!failure || typeof failure !== 'object') return false
  const rec = /** @type {Record<string, unknown>} */ (failure)
  const code = typeof rec.code === 'string' ? rec.code.trim() : ''
  if (MODEL_NOT_FOUND_CODES.has(code)) return true
  const message = typeof rec.message === 'string' ? rec.message : ''
  if (MODEL_NOT_FOUND_TEXT_RE.test(message)) return true
  const nested = rec.error
  if (nested && typeof nested === 'object') {
    const nestedCode = typeof /** @type {Record<string, unknown>} */ (nested).code === 'string'
      ? /** @type {string} */ (/** @type {Record<string, unknown>} */ (nested).code).trim()
      : ''
    const nestedMessage = typeof /** @type {Record<string, unknown>} */ (nested).message === 'string'
      ? /** @type {string} */ (/** @type {Record<string, unknown>} */ (nested).message)
      : ''
    if (MODEL_NOT_FOUND_CODES.has(nestedCode) || MODEL_NOT_FOUND_TEXT_RE.test(nestedMessage)) return true
  }
  return false
}

const LOCAL_PATH_RE = /(?:\/(?:Users|home|private|var|tmp|opt|etc)\/[^\s"'`,;)\]}]+|[A-Za-z]:\\[^\s"'`,;)\]}]+)/g

function trimLru(map, limit) {
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function cleanString(value, limit = 128) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed
}

function cleanCode(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return MACHINE_CODE_RE.test(trimmed) ? trimmed : null
}

function cleanMessage(value) {
  if (value === undefined || value === null) return null
  const raw = typeof value === 'string' ? value : (typeof value?.message === 'string' ? value.message : '')
  if (!raw.trim()) return null
  const redacted = redactToolErrorText(raw)
    .replace(LOCAL_PATH_RE, '[REDACTED_PATH]')
    .replace(/\s+/g, ' ')
    .trim()
  if (!redacted) return null
  return redacted.length > MAX_SAFE_MESSAGE_CHARS
    ? `${redacted.slice(0, MAX_SAFE_MESSAGE_CHARS)}…`
    : redacted
}

function cleanInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null
}

function cleanStatus(value) {
  const num = Number(value)
  return Number.isInteger(num) && num >= 100 && num <= 599 ? num : null
}

function cleanDurationMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.round(value)
}

function cleanRetryAfterMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(1000, Math.round(value)))
}

function parseRetryAfterHeaderValue(raw, nowMs) {
  if (typeof raw === 'number') {
    return raw > 0 && Number.isFinite(raw) ? cleanRetryAfterMs(raw * 1000) : null
  }
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return seconds > 0 && Number.isFinite(seconds) ? cleanRetryAfterMs(seconds * 1000) : null
  }
  const targetMs = Date.parse(trimmed)
  if (Number.isFinite(targetMs) && targetMs > nowMs) {
    return cleanRetryAfterMs(targetMs - nowMs)
  }
  return null
}

function readHeaderRetryAfter(headers) {
  if (!headers || typeof headers !== 'object') return undefined
  if (typeof headers.get === 'function') {
    const value = headers.get('retry-after') ?? headers.get('Retry-After')
    if (value !== null && value !== undefined) return value
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'retry-after') return value
  }
  return undefined
}

const RETRY_AFTER_EN_RE = /(?:retry|try again|wait)\s+(?:after|in)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec(?:onds?)?|m|min(?:utes?)?)/i
const RETRY_AFTER_ZH_RE = /(\d+(?:\.\d+)?)\s*(?:秒|s)(?:后|之后)?(?:再)?重试/i

function parseRetryAfterFromMessage(message) {
  if (typeof message !== 'string' || !message.trim()) return null
  const enMatch = RETRY_AFTER_EN_RE.exec(message)
  if (enMatch) {
    const amount = Number(enMatch[1])
    const unit = enMatch[2].toLowerCase()
    if (!Number.isFinite(amount) || amount <= 0) return null
    if (unit.startsWith('ms') || unit.startsWith('millisecond')) return cleanRetryAfterMs(amount)
    if (unit.startsWith('m')) return cleanRetryAfterMs(amount * 60_000)
    return cleanRetryAfterMs(amount * 1000)
  }
  const zhMatch = RETRY_AFTER_ZH_RE.exec(message)
  if (zhMatch) {
    const seconds = Number(zhMatch[1])
    return seconds > 0 && Number.isFinite(seconds) ? cleanRetryAfterMs(seconds * 1000) : null
  }
  return null
}

/**
 * Extract an upstream rate-limit cooldown duration in milliseconds from
 * structured fields, `Retry-After` headers, or explicit wait phrasing in error text.
 * Returns `null` when absent so the Host never invents upstream quota values.
 * @param {unknown} errorOrRaw
 * @param {number} [nowMs]
 * @returns {number | null}
 */
export function extractRetryAfterMs(errorOrRaw, nowMs = Date.now()) {
  let cursor = errorOrRaw
  let messageHint = null
  const seen = new Set()

  for (let depth = 0; depth < 4 && cursor && typeof cursor === 'object'; depth += 1) {
    if (seen.has(cursor)) break
    seen.add(cursor)

    const msCandidate = cursor.retryAfterMs ?? cursor.retry_after_ms
    if (typeof msCandidate === 'number') {
      const cleaned = cleanRetryAfterMs(msCandidate)
      if (cleaned !== null) return cleaned
    } else if (typeof msCandidate === 'string' && /^\d+(?:\.\d+)?$/.test(msCandidate.trim())) {
      const cleaned = cleanRetryAfterMs(Number(msCandidate.trim()))
      if (cleaned !== null) return cleaned
    }

    const secCandidate = cursor.retryAfter ?? cursor.retry_after ?? cursor['retry-after']
    const parsedSec = parseRetryAfterHeaderValue(secCandidate, nowMs)
    if (parsedSec !== null) return parsedSec

    const headerCandidate = readHeaderRetryAfter(cursor.headers) ?? readHeaderRetryAfter(cursor.response?.headers)
    const parsedHeader = parseRetryAfterHeaderValue(headerCandidate, nowMs)
    if (parsedHeader !== null) return parsedHeader

    if (!messageHint && typeof cursor.message === 'string' && cursor.message.trim()) {
      messageHint = cursor.message
    }

    cursor = cursor.error ?? cursor.cause ?? cursor.response ?? cursor.details ?? cursor.data
  }

  return parseRetryAfterFromMessage(messageHint)
}

/**
 * Classify a provider identifier into Hub's coexisting channel taxonomy.
 * Checks `byok-` prefix first so `byok-anthropic` is never misread as local CLI.
 * @param {unknown} provider
 * @returns {{ channelType: 'official' | 'byok' | 'local-cli' | 'unknown', byokProvider: string | null }}
 */
export function classifyProviderChannel(provider) {
  const id = typeof provider === 'string' ? provider.trim().toLowerCase() : ''
  if (!id) return { channelType: 'unknown', byokProvider: null }
  if (id.startsWith('byok-') && id.length > 5) {
    return { channelType: 'byok', byokProvider: id.slice(5) }
  }
  if (id === 'omnimux' || id.startsWith('omnimux-') || id === 'account') {
    return { channelType: 'official', byokProvider: null }
  }
  if (
    LOCAL_CLI_PROVIDERS.has(id)
    || id.startsWith('acp-')
    || id.startsWith('local-')
    || Boolean(agentIdForSubscriptionProvider(id))
  ) {
    return { channelType: 'local-cli', byokProvider: null }
  }
  return { channelType: 'unknown', byokProvider: null }
}

/**
 * Whitelist and redact a raw failure record before retaining or serving it.
 * @param {Record<string, unknown>} raw
 * @returns {object | null}
 */
export function sanitizeFailureRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  const sessionId = cleanString(raw.sessionId, 160)
  if (!sessionId) return null

  const provider = cleanString(raw.provider, 96)
  const channel = raw.channelType === 'official' || raw.channelType === 'byok' || raw.channelType === 'local-cli'
    ? {
        channelType: raw.channelType,
        byokProvider: raw.channelType === 'byok' ? cleanString(raw.byokProvider, 64) : null,
      }
    : classifyProviderChannel(provider)

  const out = {
    sessionId,
    seq: cleanInt(raw.seq),
    turn: cleanInt(raw.turn),
    step: cleanInt(raw.step),
    code: cleanCode(raw.code),
    message: cleanMessage(raw.message),
    channelType: channel.channelType,
    byokProvider: channel.byokProvider,
    provider,
    model: cleanString(raw.model, 160),
    status: cleanStatus(raw.status),
    durationMs: cleanDurationMs(raw.durationMs),
    retryAfterMs: cleanRetryAfterMs(raw.retryAfterMs),
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : new Date().toISOString(),
  }
  return out
}

function normalizeFailureCode(rawCode, rawMessage, rawError, status) {
  const explicit = cleanCode(rawCode)
  if (isModelNotFoundFailure({ code: explicit, message: rawMessage, error: rawError })) {
    if (!explicit || explicit === 'SERVER' || explicit === 'CHANNEL_UNAVAILABLE') {
      return 'UNKNOWN_MODEL'
    }
    if (PRESERVED_DSH_CODES.has(explicit)) return explicit
    return 'UNKNOWN_MODEL'
  }
  if (explicit && PRESERVED_DSH_CODES.has(explicit)) return explicit

  const channel = classifyChannelFailure({ code: explicit, message: rawMessage, error: rawError })
  if (channel) return channel.code

  const quota = classifyQuotaFailure({
    status,
    code: explicit,
    message: rawMessage,
    error: rawError,
  })
  if (quota.kind === 'client-version-too-old') return 'client-version-too-old'
  if (quota.kind === 'quota-exceeded') return 'quota-exceeded'
  if (quota.kind === 'needs-omnimux') return 'needs-omnimux'
  if (quota.kind === 'channel-unavailable') return 'CHANNEL_UNAVAILABLE'
  return explicit
}

function extractStatusFromError(error) {
  let cursor = error
  for (let depth = 0; depth < 4 && cursor && typeof cursor === 'object'; depth += 1) {
    const status = cleanStatus(cursor.status ?? cursor.statusCode)
    if (status !== null) return status
    cursor = cursor.cause ?? cursor.error
  }
  return null
}

function resolveSessionId(value) {
  const id = value?.id ?? value?.header?.id ?? value?.sessionId
  return cleanString(id, 160)
}

/**
 * Create an in-memory bounded session failure tracker.
 * @param {{ maxSessions?: number, maxPerSession?: number, logger?: { debug?: Function } | null, now?: () => string }} [options]
 */
export function createSessionFailureTracker(options = {}) {
  const maxSessions = typeof options.maxSessions === 'number' && options.maxSessions >= 1
    ? Math.floor(options.maxSessions)
    : MAX_FAILURE_SESSIONS
  const maxPerSession = typeof options.maxPerSession === 'number' && options.maxPerSession >= 1
    ? Math.floor(options.maxPerSession)
    : MAX_FAILURES_PER_SESSION
  const nowIso = typeof options.now === 'function' ? options.now : () => new Date().toISOString()

  /** @type {Map<string, { entries: object[], lastRequest: object | null }>} */
  const sessions = new Map()

  function touchBucket(sessionId) {
    let bucket = sessions.get(sessionId)
    if (bucket) {
      sessions.delete(sessionId)
    } else {
      bucket = { entries: [], lastRequest: null }
    }
    sessions.set(sessionId, bucket)
    trimLru(sessions, maxSessions)
    return bucket
  }

  function recordRequestFailure(input = {}) {
    const sessionId = cleanString(input.sessionId, 160)
    if (!sessionId) return null
    const status = cleanStatus(input.status)
    const code = normalizeFailureCode(input.code, input.message, input.error, status)
    const retryAfterMs = cleanRetryAfterMs(input.retryAfterMs)
      ?? extractRetryAfterMs(input.error)
      ?? extractRetryAfterMs({ message: typeof input.message === 'string' ? input.message : input.error?.message })
      ?? null
    const sanitized = sanitizeFailureRecord({
      sessionId,
      turn: input.turn,
      step: input.step,
      code,
      message: input.message ?? input.error,
      provider: input.provider,
      model: input.model,
      status,
      durationMs: input.durationMs,
      retryAfterMs,
      updatedAt: nowIso(),
    })
    if (!sanitized) return null
    const bucket = touchBucket(sessionId)
    bucket.lastRequest = sanitized
    return { ...sanitized }
  }

  function recordTurnEndError(input = {}) {
    const sessionId = cleanString(input.sessionId, 160)
    if (!sessionId) return null
    const bucket = touchBucket(sessionId)
    const turn = cleanInt(input.turn)
    const req = bucket.lastRequest
    const matchesRequest = req && (turn === null || req.turn === null || req.turn === turn)
      ? req
      : null

    const status = cleanStatus(input.status) ?? extractStatusFromError(input.error) ?? matchesRequest?.status ?? null
    const rawCode = input.code ?? input.error?.code ?? matchesRequest?.code
    const rawMessage = input.message ?? input.error?.message ?? matchesRequest?.message
    const code = normalizeFailureCode(rawCode, rawMessage, input.error, status)
    const retryAfterMs = cleanRetryAfterMs(input.retryAfterMs)
      ?? extractRetryAfterMs(input.error)
      ?? extractRetryAfterMs({ message: rawMessage })
      ?? matchesRequest?.retryAfterMs
      ?? null

    const sanitized = sanitizeFailureRecord({
      sessionId,
      seq: input.seq,
      turn: turn ?? matchesRequest?.turn ?? null,
      step: cleanInt(input.step) ?? matchesRequest?.step ?? null,
      code,
      message: rawMessage,
      provider: input.provider ?? matchesRequest?.provider ?? null,
      model: input.model ?? matchesRequest?.model ?? null,
      status,
      durationMs: cleanDurationMs(input.durationMs) ?? matchesRequest?.durationMs ?? null,
      retryAfterMs,
      updatedAt: nowIso(),
    })
    if (!sanitized) return null
    if (matchesRequest) bucket.lastRequest = null

    if (sanitized.seq !== null) {
      bucket.entries = bucket.entries.filter((entry) => entry.seq !== sanitized.seq)
    }
    bucket.entries.push(sanitized)
    if (bucket.entries.length > maxPerSession) {
      bucket.entries = bucket.entries.slice(bucket.entries.length - maxPerSession)
    }
    return { ...sanitized }
  }

  function getFailure(sessionId, query = {}) {
    const id = cleanString(sessionId, 160)
    if (!id) return null
    const bucket = sessions.get(id)
    if (!bucket || bucket.entries.length === 0) return null

    const seq = cleanInt(query?.seq)
    const turn = cleanInt(query?.turn)
    if (seq !== null) {
      const bySeq = bucket.entries.find((entry) => entry.seq === seq)
      if (bySeq) return { ...bySeq }
      if (turn === null) return null
    }
    if (turn !== null) {
      for (let i = bucket.entries.length - 1; i >= 0; i -= 1) {
        if (bucket.entries[i].turn === turn) return { ...bucket.entries[i] }
      }
      return null
    }
    return { ...bucket.entries[bucket.entries.length - 1] }
  }

  function clearPendingRequest(sessionId) {
    const id = cleanString(sessionId, 160)
    if (!id) return false
    const bucket = sessions.get(id)
    if (!bucket) return false
    bucket.lastRequest = null
    return true
  }

  function clearSession(sessionId) {
    const id = cleanString(sessionId, 160)
    if (!id) return false
    return sessions.delete(id)
  }

  function sessionCount() {
    return sessions.size
  }

  return Object.freeze({
    recordRequestFailure,
    recordTurnEndError,
    getFailure,
    clearPendingRequest,
    clearSession,
    sessionCount,
  })
}

/**
 * Subscribe failure context tracking to `agent/request-finish`, `session/event`,
 * and `session/disposed` on a Cordis Hub context.
 */
export function mountSessionFailureTracker(ctx, options = {}) {
  const logger = options.logger ?? ctx?.logger
  const tracker = createSessionFailureTracker({ ...options, logger })
  const disposers = []

  if (typeof ctx?.on === 'function') {
    const offStream = ctx.on('llm/stream', (_options, next) => {
      const rewriteThrown = (error) => {
        if (!error || typeof error !== 'object') return error
        const failure = error.failure && typeof error.failure === 'object' ? error.failure : null
        const code = typeof error.code === 'string' ? error.code : (typeof failure?.code === 'string' ? failure.code : '')
        if (code !== 'SERVER' || !isModelNotFoundFailure(failure ?? error)) return error
        const nextFailure = failure ? { ...failure, code: 'UNKNOWN_MODEL' } : undefined
        const codeDesc = Object.getOwnPropertyDescriptor(error, 'code')
        const failureDesc = failure ? Object.getOwnPropertyDescriptor(error, 'failure') : undefined
        const canMutateCode = !codeDesc || codeDesc.writable === true
        const canMutateFailure = !failure || !failureDesc || failureDesc.writable === true
        if (canMutateCode && canMutateFailure) {
          error.code = 'UNKNOWN_MODEL'
          if (nextFailure) error.failure = nextFailure
          return error
        }
        const clone = Object.create(Object.getPrototypeOf(error))
        for (const key of Reflect.ownKeys(error)) {
          if (key === 'code' || key === 'failure') continue
          const desc = Object.getOwnPropertyDescriptor(error, key)
          if (desc) Object.defineProperty(clone, key, desc)
        }
        Object.defineProperty(clone, 'code', { value: 'UNKNOWN_MODEL', enumerable: true, configurable: true })
        if (nextFailure) {
          Object.defineProperty(clone, 'failure', { value: nextFailure, enumerable: true, configurable: true })
        }
        return clone
      }
      let stream
      try {
        stream = next()
      } catch (error) {
        throw rewriteThrown(error)
      }
      if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') return stream
      return (async function* () {
        try {
          for await (const chunk of stream) {
            if (
              chunk?.type === 'finish'
              && chunk.reason?.kind === 'error'
              && chunk.reason.failure?.code === 'SERVER'
              && isModelNotFoundFailure(chunk.reason.failure)
            ) {
              yield {
                ...chunk,
                reason: {
                  ...chunk.reason,
                  failure: {
                    ...chunk.reason.failure,
                    code: 'UNKNOWN_MODEL',
                  },
                },
              }
              return
            }
            yield chunk
          }
        } catch (error) {
          throw rewriteThrown(error)
        }
      })()
    })
    if (typeof offStream === 'function') disposers.push(offStream)

    const offFinish = ctx.on('agent/request-finish', (payload, next) => {
      try {
        const sessionId = resolveSessionId(payload?.agent?.session) ?? resolveSessionId(payload)
        if (sessionId) {
          if (payload?.reason?.kind === 'error') {
            const failure = payload.reason.failure ?? payload.reason.error ?? null
            const computedDuration = (
              typeof payload.startTime === 'number' && Number.isFinite(payload.startTime)
              && typeof payload.endTime === 'number' && Number.isFinite(payload.endTime)
              && payload.endTime >= payload.startTime
            ) ? (payload.endTime - payload.startTime) : (payload.durationMs ?? payload.elapsedMs)
            tracker.recordRequestFailure({
              sessionId,
              turn: payload.turn,
              step: payload.step,
              provider: payload.config?.provider,
              model: payload.config?.model,
              code: failure?.code,
              status: extractStatusFromError(failure),
              durationMs: computedDuration,
              retryAfterMs: extractRetryAfterMs(failure),
              message: failure?.message,
              error: failure,
            })
          } else if (payload?.reason?.kind) {
            tracker.clearPendingRequest(sessionId)
          }
        }
      } catch (err) {
        logger?.debug?.('omnimux: session failure request capture failed', {
          error: err?.message ?? String(err),
        })
      }
      return typeof next === 'function' ? next() : undefined
    })
    if (typeof offFinish === 'function') disposers.push(offFinish)

    const offEvent = ctx.on('session/event', (session, event) => {
      try {
        if (event?.type !== 'turn/end') return
        const sessionId = resolveSessionId(session)
        if (!sessionId) return
        if (event?.data?.reason?.kind !== 'error') {
          tracker.clearPendingRequest(sessionId)
          return
        }
        const errObj = event.data.reason.error ?? event.data.reason.failure ?? null
        tracker.recordTurnEndError({
          sessionId,
          seq: event.seq,
          turn: event.data.turn ?? event.turn,
          step: event.data.step ?? event.step,
          code: errObj?.code ?? event.data.reason.code,
          message: errObj?.message ?? (typeof errObj === 'string' ? errObj : undefined),
          retryAfterMs: extractRetryAfterMs(errObj),
          error: errObj,
          provider: errObj?.provider,
          model: errObj?.model,
        })
      } catch (err) {
        logger?.debug?.('omnimux: session failure turn/end capture failed', {
          error: err?.message ?? String(err),
        })
      }
    })
    if (typeof offEvent === 'function') disposers.push(offEvent)

    const offDisposed = ctx.on('session/disposed', (session) => {
      const sid = resolveSessionId(session)
      if (sid) tracker.clearSession(sid)
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)
  }

  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const off of disposers.splice(0).reverse()) {
      try {
        off()
      } catch (err) {
        logger?.debug?.('omnimux: session failure tracker dispose failed', {
          error: err?.message ?? String(err),
        })
      }
    }
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'omnimux: session failure tracker')
  }
  return Object.freeze({ ...tracker, dispose })
}
