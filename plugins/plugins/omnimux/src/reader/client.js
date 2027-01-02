import { resolveExplicitOfficialApiKey } from '../auth/api-key.js'
import { classifyQuotaFailure } from '../errors/quota-classifier.js'
import { OmnimuxError, clientVersionTooOldError } from '../errors/omnimux-error.js'
import { readBoundedBody } from '../media/read-bounded-body.js'

export const READER_MODEL = 'jina-reader-v1'
export const READER_GROUP = 'data-reader'
export const READER_UNAVAILABLE_MESSAGE = '网页抓取服务当前暂无可用线路，请稍后重试或改用内置 web_fetch 读取公开网页，勿改用 bash 或脚本绕行。'
export const READER_UNAVAILABLE_REMEDIATION = 'Use the built-in web_fetch tool for public static pages instead of bash/curl/python scripts, or retry omnimux_page_fetch later.'
export const DEFAULT_READER_BASE = 'https://api.omnimux.ai/v1'
export const DEFAULT_READER_TIMEOUT_MS = 15_000
const MAX_READER_RESPONSE_BYTES = 2 * 1024 * 1024
const USER_AGENT = 'OmniMuxHub/0.1.2 (omnimux_page_fetch; +https://omnimux.ai)'

/**
 * Reader 200 is text/plain markdown. `createOfficialClient.withSk` always
 * `response.json()` and cannot be the success path.
 *
 * @param {string | undefined} raw
 */
export function resolveReaderBaseUrl(raw) {
  const base = String(raw || DEFAULT_READER_BASE).replace(/\/+$/, '')
  if (!base) return DEFAULT_READER_BASE
  if (/\/v1$/i.test(base)) return base
  return `${base}/v1`
}

/**
 * @param {{
 *   fetcher?: typeof fetch,
 *   env?: Record<string, string | undefined>,
 *   timeoutMs?: number,
 *   credentials?: { resolve?: (ref: string) => Promise<{ value?: unknown } | undefined> },
 *   resolveApiKey?: (options?: { env?: Record<string, string | undefined>, baseUrl?: string }) => Promise<string | undefined> | string | undefined,
 * }} deps
 * @param {{ url: string }} args
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [exec]
 * @returns {Promise<string>}
 */
export async function postReader(deps, args, exec = {}) {
  const callerSignal = exec?.signal
  if (callerSignal?.aborted) {
    throw new OmnimuxError('omnimux-aborted', 'reader request aborted')
  }
  const timeoutMs = Number.isFinite(exec?.timeoutMs) && Number(exec.timeoutMs) > 0
    ? Number(exec.timeoutMs)
    : (Number.isFinite(deps?.timeoutMs) && Number(deps.timeoutMs) > 0
        ? Number(deps.timeoutMs)
        : DEFAULT_READER_TIMEOUT_MS)

  const env = deps.env ?? process.env
  const base = resolveReaderBaseUrl(env.OMNIMUX_BASE_URL)
  const resolved = typeof deps.resolveApiKey === 'function'
    ? await deps.resolveApiKey({ env, baseUrl: base })
    : await resolveExplicitOfficialApiKey({ env, credentials: deps.credentials })
  if (callerSignal?.aborted) {
    throw new OmnimuxError('omnimux-aborted', 'reader request aborted')
  }
  const key = String(resolved || '').trim()
  if (!key) {
    throw new OmnimuxError('omnimux-unconfigured', 'set OMNIMUX_API_KEY or OMNIMUX_TOKEN')
  }

  const controller = new AbortController()
  let timedOut = false
  const onParentAbort = () => {
    controller.abort(callerSignal.reason)
  }
  if (callerSignal) {
    if (callerSignal.aborted) {
      throw new OmnimuxError('omnimux-aborted', 'reader request aborted')
    }
    callerSignal.addEventListener?.('abort', onParentAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new OmnimuxError('omnimux-timeout', `reader request timed out after ${timeoutMs}ms`, { retryable: true }))
  }, timeoutMs)
  timer.unref?.()

  const fetcher = deps.fetcher ?? fetch
  let response
  let raw
  try {
    response = await fetcher(`${base}/reader`, {
      method: 'POST',
      headers: {
        accept: 'text/plain, application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${key}`,
        'user-agent': USER_AGENT,
        'X-Omnimux-Group': READER_GROUP,
      },
      body: JSON.stringify({ model: READER_MODEL, url: args.url }),
      signal: controller.signal,
    })
    raw = await readBodyText(response)
  } catch (error) {
    if (timedOut) {
      throw new OmnimuxError('omnimux-timeout', `reader request timed out after ${timeoutMs}ms`, { retryable: true })
    }
    if (callerSignal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
      throw new OmnimuxError('omnimux-aborted', 'reader request aborted')
    }
    throw error
  } finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener?.('abort', onParentAbort)
  }
  if (!response.ok) {
    const json = tryJson(raw)
    const detail = pickErrorMessage(json) || pickPlainErrorText(raw)
    const classified = classifyQuotaFailure({
      status: response.status,
      body: json ?? raw,
      message: detail,
    })
    if (classified.kind === 'client-version-too-old') {
      throw clientVersionTooOldError(classified, { status: response.status })
    }
    if (classified.kind === 'needs-omnimux' || classified.kind === 'quota-exceeded' || classified.kind === 'channel-unavailable') {
      const isChannelUnavailable = classified.kind === 'channel-unavailable'
      const message = isChannelUnavailable
        ? READER_UNAVAILABLE_MESSAGE
        : classified.message
      throw new OmnimuxError(classified.code, message, {
        status: response.status,
        retryable: classified.retryable,
        ...(isChannelUnavailable
          ? {
              remediation: READER_UNAVAILABLE_REMEDIATION,
              nextAction: 'web_fetch',
            }
          : {}),
      })
    }
    if (response.status === 403) {
      throw new OmnimuxError(
        'needs-omnimux',
        detail || `official request unauthorized (HTTP ${response.status})`,
        { status: response.status, retryable: false },
      )
    }
    const message = detail || `official request failed (HTTP ${response.status})`
    const code = isInvalidRequest(json, message) ? 'omnimux-invalid-request' : 'omnimux-request-failed'
    throw new OmnimuxError(code, message, { status: response.status })
  }
  if (!String(raw || '').trim()) {
    throw new OmnimuxError('omnimux-invalid-response', 'reader returned empty markdown')
  }
  return raw
}

/**
 * @param {Response} response
 */
async function readBodyText(response) {
  const message = `reader response exceeds ${MAX_READER_RESPONSE_BYTES} bytes`
  try {
    const bytes = await readBoundedBody(response, MAX_READER_RESPONSE_BYTES, { message })
    return new TextDecoder().decode(bytes)
  } catch (error) {
    if (error instanceof Error && error.message === message) {
      throw new OmnimuxError('payload-too-large', message, { status: 413 })
    }
    // HTTP status still classifies responses with no body, such as an empty 401.
    if (response.body === null) return ''
    throw error
  }
}

/**
 * @param {string} raw
 */
function tryJson(raw) {
  const text = String(raw || '').trim()
  if (!text.startsWith('{') && !text.startsWith('[')) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * @param {unknown} json
 * @param {string} message
 */
function isInvalidRequest(json, message) {
  if (!json || typeof json !== 'object') return /invalid/i.test(message)
  const row = /** @type {Record<string, unknown>} */ (json)
  const error = row.error
  if (typeof error === 'string' && /invalid/i.test(error)) return true
  if (error && typeof error === 'object') {
    const inner = /** @type {Record<string, unknown>} */ (error)
    if (/invalid/i.test(String(inner.type || inner.code || inner.message || ''))) return true
  }
  return /invalid/i.test(message)
}

/**
 * @param {unknown} json
 */
function pickErrorMessage(json) {
  if (!json || typeof json !== 'object') return ''
  const row = /** @type {Record<string, unknown>} */ (json)
  const error = row.error
  if (typeof error === 'string' && error.trim()) return error.trim()
  if (error && typeof error === 'object') {
    const inner = /** @type {Record<string, unknown>} */ (error)
    const nested = String(inner.message || inner.type || inner.code || '').trim()
    if (nested) return nested
  }
  const data = row.data && typeof row.data === 'object' ? /** @type {Record<string, unknown>} */ (row.data) : {}
  return String(row.message || data.error || data.message || '').trim()
}

/**
 * @param {string} raw
 */
function pickPlainErrorText(raw) {
  const text = String(raw || '').trim()
  if (!text || text.length > 240 || text.startsWith('<') || text.startsWith('{') || text.startsWith('[')) {
    return ''
  }
  return text
}
