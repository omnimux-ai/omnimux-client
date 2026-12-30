import { importDiagnosticCode } from './errors.js'
import { isAllowedPublicPort, isPrivateHost } from './public-host.js'
import { cleanText, cleanTitle, extractMarkdownImages, isNoiseImageUrl, parseHtmlDocument } from './link-html-parser.js'

export const DEFAULT_TIMEOUT_MS = 12000
export const HUB_READER_TIMEOUT_MS = 5000
export const HUB_READER_GRACE_MS = 80
export const LOCAL_HTML_MIN_TEXT_CHARS = 200
export const LOCAL_FALLBACK_GRACE_MS = 2000

const CHALLENGE_SHELL_RE = /\b(?:enable javascript|just a moment|attention required|checking your browser|access denied|verify you are human|robot check|cloudflare)\b/i

export const LINK_IMPORT_FAILURE_REASONS = Object.freeze({
  INVALID_URL: 'invalid-url',
  EMPTY_CONTENT: 'empty-content',
  PROXY_BLOCKED: 'proxy-blocked',
  SITE_BLOCKED: 'site-blocked',
  TIMEOUT: 'timeout',
  NETWORK_UNREACHABLE: 'network-unreachable',
  CLOUD_UNAVAILABLE: 'cloud-unavailable',
})

const SITE_BLOCKED_STATUSES = new Set([401, 403, 429, 451, 503])
export const CLOUD_UNAVAILABLE_CODES = new Set([
  'omnimux-unconfigured',
  'needs-omnimux',
  'official-credential-required',
  'quota-exceeded',
  'channel-unavailable',
])
const NETWORK_ERROR_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'non-public-ip',
  'tls-cert-invalid',
])

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 OmniMuxProducts/0.1'
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'

const MAX_TEXT_CHARS = 512 * 1024
const MAX_TEXT_BYTES = MAX_TEXT_CHARS * 4
const MAX_REDIRECTS = 5

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** Query params that never identify a product page. */
const TRACKING_PARAMS = [
  /^utm_/i,
  /^fbclid$/i,
  /^gclid$/i,
  /^yclid$/i,
  /^msclkid$/i,
  /^igshid$/i,
  /^spm$/i,
  /^scm$/i,
  /^ref_src$/i,
  /^_ga$/i,
  /^mc_(cid|eid)$/i,
]

export class LinkImportError extends Error {
  /**
   * @param {'invalid-url' | 'link-import-failed' | 'link-import-empty' | 'link-import-aborted'} code
   * @param {string} message
   * @param {string | null} [reason]
   */
  constructor(code, message, reason = null) {
    super(message)
    this.name = 'LinkImportError'
    this.code = code
    this.reason = reason ?? (
      code === 'invalid-url'
        ? LINK_IMPORT_FAILURE_REASONS.INVALID_URL
        : code === 'link-import-empty'
          ? LINK_IMPORT_FAILURE_REASONS.EMPTY_CONTENT
          : null
    )
  }
}

/**
 * Classify a low-level fetch or HTTP status failure into a stable diagnostic reason.
 *
 * @param {unknown} error
 * @returns {string | null}
 */
export function classifyFetchFailure(error) {
  if (!error || typeof error !== 'object') return null
  const fields = /** @type {{ code?: unknown, name?: unknown, httpStatus?: unknown, status?: unknown, cause?: unknown }} */ (error)
  const code = typeof fields.code === 'string' ? fields.code : ''
  const causeCode = typeof (/** @type {{ code?: unknown } | null} */ (fields.cause))?.code === 'string'
    ? String((/** @type {{ code?: unknown }} */ (fields.cause)).code)
    : ''
  if (
    code === 'proxy-fake-ip-blocked'
    || code === 'proxy-connect-failed'
    || causeCode === 'proxy-fake-ip-blocked'
    || causeCode === 'proxy-connect-failed'
  ) {
    return LINK_IMPORT_FAILURE_REASONS.PROXY_BLOCKED
  }
  const httpStatus = Number(fields.httpStatus ?? fields.status)
  if (httpStatus === 407) {
    return LINK_IMPORT_FAILURE_REASONS.PROXY_BLOCKED
  }
  if (Number.isInteger(httpStatus) && SITE_BLOCKED_STATUSES.has(httpStatus)) {
    return LINK_IMPORT_FAILURE_REASONS.SITE_BLOCKED
  }
  const name = typeof fields.name === 'string' ? fields.name : ''
  if (
    name === 'TimeoutError'
    || name === 'AbortError'
    || code === 'ETIMEDOUT'
    || code === 'ABORT_ERR'
    || causeCode === 'ETIMEDOUT'
  ) {
    return LINK_IMPORT_FAILURE_REASONS.TIMEOUT
  }
  const isTlsCertCode = (val) => (
    /^CERT_/.test(val)
    || val === 'DEPTH_ZERO_SELF_SIGNED_CERT'
    || val === 'ERR_TLS_CERT_ALTNAME_INVALID'
    || val === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
    || val === 'SELF_SIGNED_CERT_IN_CHAIN'
  )
  if (
    NETWORK_ERROR_CODES.has(code)
    || NETWORK_ERROR_CODES.has(causeCode)
    || isTlsCertCode(code)
    || isTlsCertCode(causeCode)
  ) {
    return LINK_IMPORT_FAILURE_REASONS.NETWORK_UNREACHABLE
  }
  return null
}

/**
 * The legality and private-host guard every fetch target passes: the pasted
 * link, and then each redirect hop in turn.
 *
 * @param {URL} parsed
 * @param {string} subject
 * @throws {LinkImportError} code `invalid-url`
 */
function assertAllowedUrl(parsed, subject) {
  const protocol = parsed.protocol.toLowerCase()
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new LinkImportError('invalid-url', `${subject} is not an http(s) address`)
  }
  if (!parsed.hostname) throw new LinkImportError('invalid-url', `${subject} has no host`)
  if (parsed.username || parsed.password) {
    throw new LinkImportError('invalid-url', `${subject} must not embed credentials`)
  }
  if (isPrivateHost(parsed.hostname)) {
    throw new LinkImportError('invalid-url', `${subject} points at a private host`)
  }
  if (!isAllowedPublicPort(protocol, parsed.port)) {
    throw new LinkImportError('invalid-url', `${subject} must use a standard HTTP(S) port`)
  }
}

/**
 * Normalize a pasted link into the URL this module will fetch.
 *
 * A bare `example.com/p/1` is upgraded to HTTPS, then the hash and tracking
 * parameters are dropped. Embedded credentials, private hosts and
 * nonstandard ports are refused.
 *
 * @param {unknown} raw
 * @returns {string}
 * @throws {LinkImportError} code `invalid-url`
 */
export function normalizeImportUrl(raw) {
  const text = String(raw ?? '').trim()
  if (!text) throw new LinkImportError('invalid-url', 'a page url is required')
  let parsed = null
  try {
    parsed = new URL(text)
  } catch {
    try {
      parsed = new URL(`https://${text}`)
    } catch {
      throw new LinkImportError('invalid-url', 'the page url is not a valid url')
    }
  }
  assertAllowedUrl(parsed, 'the page url')
  parsed.hash = ''
  for (const key of [...parsed.searchParams.keys()]) {
    if (TRACKING_PARAMS.some((pattern) => pattern.test(key))) parsed.searchParams.delete(key)
  }
  const query = parsed.searchParams.toString()
  return `${parsed.origin}${parsed.pathname}${query ? `?${query}` : ''}`
}

/**
 * Resolve one `Location` header and run it through the same guard as the
 * pasted link. A hop into a private network is refused before any socket opens.
 *
 * @param {string} location
 * @param {string} baseUrl
 * @returns {string}
 * @throws {LinkImportError}
 */
function resolveRedirectTarget(location, baseUrl) {
  let parsed = null
  try {
    parsed = new URL(String(location ?? '').trim(), baseUrl)
  } catch {
    throw new LinkImportError('invalid-url', 'the redirect target is not a valid url')
  }
  assertAllowedUrl(parsed, 'the redirect target')
  return parsed.toString()
}

/**
 * @param {AbortSignal | undefined} signal
 */
export function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw new LinkImportError('link-import-aborted', 'product link import aborted')
  }
}

/**
 * @param {typeof fetch} fetcher
 * @param {string} url
 * @param {RequestInit} init
 * @param {number} timeoutMs
 * @param {AbortSignal} [callerSignal]
 * @returns {Promise<Response>}
 */
function withTimeout(fetcher, url, init, timeoutMs, callerSignal) {
  throwIfAborted(callerSignal)
  const timeoutSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined
  let signal = timeoutSignal
  if (callerSignal && timeoutSignal && typeof AbortSignal.any === 'function') {
    signal = AbortSignal.any([timeoutSignal, callerSignal])
  } else if (callerSignal) {
    signal = callerSignal
  }
  return fetcher(url, signal ? { ...init, signal } : init)
}

/**
 * @param {Response} response
 * @returns {Promise<string>}
 */
async function readCapped(response) {
  if (!response?.body?.getReader) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: false })
  let bytesRead = 0
  let out = ''
  let stoppedEarly = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      const remainingBytes = MAX_TEXT_BYTES - bytesRead
      const slice = value.byteLength > remainingBytes ? value.subarray(0, remainingBytes) : value
      bytesRead += slice.byteLength
      out += decoder.decode(slice, { stream: true })
      if (out.length >= MAX_TEXT_CHARS || slice.byteLength < value.byteLength || bytesRead >= MAX_TEXT_BYTES) {
        stoppedEarly = true
        break
      }
    }
    if (!stoppedEarly) out += decoder.decode()
  } finally {
    if (stoppedEarly) await cancelPageBody(reader)
    reader.releaseLock()
  }
  return out.slice(0, MAX_TEXT_CHARS)
}

/** @param {{ cancel: () => Promise<void> } | null | undefined} body */
async function cancelPageBody(body) {
  if (!body) return
  try {
    await body.cancel()
  } catch (error) {
    console.warn('[omnimux-products] page stream cancel failed:', importDiagnosticCode(error) ?? 'page-read-error')
  }
}

/**
 * @param {Response} response
 * @param {string} name
 * @returns {string}
 */
function headerOf(response, name) {
  const headers = response?.headers
  if (!headers) return ''
  if (typeof headers.get === 'function') return String(headers.get(name) ?? '').trim()
  const value = headers[name] ?? headers[name.toLowerCase()]
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Follow the page's own redirect chain, one manually validated hop at a time.
 * Every hop runs through the same legality and private-host guard as the pasted
 * link, so a public URL cannot bounce this local-only route into the machine's
 * network. A transport failure (DNS, reset, timeout) is a read failure and is
 * reported as one, never as an internal error.
 *
 * @param {{ url: string, fetcher: typeof fetch, timeoutMs: number, signal?: AbortSignal }} input
 * @returns {Promise<{ html: string, finalUrl: string }>}
 */
async function fetchPageDocument(input) {
  let target = input.url
  const visited = new Set([target])
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      throwIfAborted(input.signal)
      const response = await withTimeout(input.fetcher, target, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: ACCEPT_HTML, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8', 'user-agent': USER_AGENT },
      }, input.timeoutMs, input.signal)
      const status = Number(response?.status ?? 0)
      if (REDIRECT_STATUSES.has(status)) {
        const location = headerOf(response, 'location')
        await cancelPageBody(response.body)
        throwIfAborted(input.signal)
        if (!location) {
          throw new LinkImportError('link-import-failed', `the page redirected with HTTP ${String(status)} but sent no target`)
        }
        const next = resolveRedirectTarget(location, target)
        if (visited.has(next)) throw new LinkImportError('link-import-failed', 'the page redirected in a loop')
        visited.add(next)
        target = next
        continue
      }
      if (!response.ok) {
        await cancelPageBody(response.body)
        const reason = status === 407
          ? LINK_IMPORT_FAILURE_REASONS.PROXY_BLOCKED
          : (SITE_BLOCKED_STATUSES.has(status) ? LINK_IMPORT_FAILURE_REASONS.SITE_BLOCKED : null)
        throw new LinkImportError('link-import-failed', `the page responded HTTP ${String(status)}`, reason)
      }
      const html = await readCapped(response)
      throwIfAborted(input.signal)
      if (!html.trim()) throw new LinkImportError('link-import-empty', 'the page returned an empty body')
      return { html, finalUrl: target }
    }
  } catch (error) {
    throwIfAborted(input.signal)
    if (error instanceof LinkImportError) throw error
    throw new LinkImportError('link-import-failed', 'the page could not be read', classifyFetchFailure(error))
  }
  throw new LinkImportError('link-import-failed', 'the page redirected too many times')
}

/** @param {unknown} error */
function summarizeHubReadError(error) {
  const code = importDiagnosticCode(error) ?? 'hub-read-error'
  const fields = /** @type {{ status?: unknown, statusCode?: unknown } | null} */ (error)
  const status = fields?.status ?? fields?.statusCode
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
    ? `code=${code} status=${status}`
    : `code=${code}`
}

/**
 * Race an external promise against an AbortSignal so uncancellable seams cannot
 * keep importProductFromUrl pinned after caller cancellation.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal | undefined} signal
 * @param {T} onAbortValue
 * @returns {Promise<T>}
 */
async function raceWithSignal(promise, signal, onAbortValue) {
  const pending = Promise.resolve(promise)
  if (!signal) return pending
  let racedOut = Boolean(signal.aborted)
  if (racedOut) {
    pending.catch((error) => {
      console.warn('[omnimux-products] ignored late hub.pageFetch settlement after abort:', summarizeHubReadError(error))
    })
    return onAbortValue
  }
  let onAbort
  const aborted = new Promise((resolve) => {
    onAbort = () => {
      racedOut = true
      resolve(onAbortValue)
    }
    signal.addEventListener?.('abort', onAbort, { once: true })
  })
  pending.catch((error) => {
    if (racedOut) {
      console.warn('[omnimux-products] ignored late hub.pageFetch settlement after abort:', summarizeHubReadError(error))
    }
  })
  try {
    return await Promise.race([pending, aborted])
  } finally {
    if (onAbort) signal.removeEventListener?.('abort', onAbort)
  }
}

/**
 * Determine whether a locally fetched HTML document already contains enough
 * meaningful content to skip waiting on the slower cloud reader.
 *
 * @param {import('./link-html-parser.js').ParsedPage | null | undefined} page
 * @returns {boolean}
 */
export function hasSufficientLocalHtml(page) {
  if (!page || typeof page !== 'object') return false
  const meta = page.meta && typeof page.meta === 'object' ? page.meta : {}
  const titleCandidate = page.title || meta['og:title']?.[0] || meta['twitter:title']?.[0] || ''
  const title = cleanTitle(titleCandidate)
  if (!title.name) return false
  const text = typeof page.text === 'string' ? page.text.trim() : ''
  const description = String(
    meta['og:description']?.[0] || meta.description?.[0] || meta['twitter:description']?.[0] || '',
  ).trim()
  if (text.length < 400 && CHALLENGE_SHELL_RE.test(`${page.title || ''} ${text}`)) {
    return false
  }
  if (text.length >= LOCAL_HTML_MIN_TEXT_CHARS) return true
  const hasStructured = Array.isArray(page.nodes) && page.nodes.length > 0
  const hasBullets = Array.isArray(page.bullets) && page.bullets.length > 0
  if (hasStructured && (text.length >= 40 || description.length >= 25 || hasBullets)) return true
  if (description.length >= 30 && (hasBullets || text.length >= 80)) return true
  return false
}

/**
 * Link a child AbortController to an optional parent signal and return a cleanup.
 * @param {AbortSignal | undefined} parentSignal
 * @returns {{ controller: AbortController, cleanup: () => void }}
 */
function createLinkedController(parentSignal) {
  const controller = new AbortController()
  const onParentAbort = () => {
    if (!controller.signal.aborted) controller.abort(parentSignal?.reason)
  }
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason)
    } else {
      parentSignal.addEventListener?.('abort', onParentAbort, { once: true })
    }
  }
  return {
    controller,
    cleanup: () => {
      parentSignal?.removeEventListener?.('abort', onParentAbort)
    },
  }
}

/**
 * Wait at most `ms` for `promise` to resolve; if the grace window expires first,
 * invoke `onExpire` and return `fallback`. Late rejections are observed and logged.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {T} fallback
 * @param {() => void} [onExpire]
 * @returns {Promise<T>}
 */
async function waitWithGrace(promise, ms, fallback, onExpire) {
  const pending = Promise.resolve(promise)
  if (!Number.isFinite(ms) || ms <= 0) {
    pending.catch((error) => {
      console.debug('[omnimux-products] late raced read ignored:', summarizeHubReadError(error))
    })
    onExpire?.()
    return fallback
  }
  let expired = false
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      expired = true
      onExpire?.()
      resolve(fallback)
    }, ms)
    timer.unref?.()
  })
  pending.catch((error) => {
    if (expired) {
      console.debug('[omnimux-products] late raced read ignored:', summarizeHubReadError(error))
    }
  })
  try {
    return await Promise.race([pending, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Ask the hub to read the page (OmniMux Jina Reader, markdown out). A missing
 * seam, timeout, or failed read is not an error here: the caller still has its
 * own GET. A local timeout guards against older hubs or stubs that ignore `timeoutMs`.
 *
 * @param {{ hub: Record<string, unknown> | null, url: string, signal?: AbortSignal, timeoutMs?: number }} input
 * @returns {Promise<{ page: { pageContent: string, title: string } | null, errorCode: string | null }>}
 */
async function readViaHub(input) {
  if (input.signal?.aborted || !input.hub || typeof input.hub.pageFetch !== 'function') {
    return { page: null, errorCode: null }
  }
  const timeoutMs = Number.isFinite(input.timeoutMs) && Number(input.timeoutMs) > 0
    ? Number(input.timeoutMs)
    : HUB_READER_TIMEOUT_MS
  const { controller, cleanup } = createLinkedController(input.signal)
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error(`hub.pageFetch timed out after ${timeoutMs}ms`))
  }, timeoutMs)
  timer.unref?.()
  try {
    const answer = await raceWithSignal(
      input.hub.pageFetch(input.url, { signal: controller.signal, timeoutMs }),
      controller.signal,
      null,
    )
    if (input.signal?.aborted) return { page: null, errorCode: null }
    if (timedOut) {
      console.warn('[omnimux-products] hub.pageFetch timed out:', `timeoutMs=${timeoutMs}`)
      return { page: null, errorCode: 'omnimux-timeout' }
    }
    if (!answer) return { page: null, errorCode: null }
    const row = answer && typeof answer === 'object' ? /** @type {Record<string, unknown>} */ (answer) : {}
    const pageContent = typeof row.pageContent === 'string' ? row.pageContent.trim() : ''
    if (!pageContent) return { page: null, errorCode: null }
    return {
      page: { pageContent, title: typeof row.title === 'string' ? row.title.trim() : '' },
      errorCode: null,
    }
  } catch (error) {
    if (input.signal?.aborted) return { page: null, errorCode: null }
    if (timedOut) {
      console.warn('[omnimux-products] hub.pageFetch timed out:', `timeoutMs=${timeoutMs}`)
      return { page: null, errorCode: 'omnimux-timeout' }
    }
    console.warn('[omnimux-products] hub.pageFetch failed:', summarizeHubReadError(error))
    return { page: null, errorCode: importDiagnosticCode(error) ?? 'hub-read-error' }
  } finally {
    clearTimeout(timer)
    cleanup()
  }
}

/**
 * The vertical's own guarded GET. Kept as a promise-returning step so both page
 * reads can run together and fail independently.
 *
 * @param {{ url: string, fetcher: typeof fetch | null, timeoutMs: number, signal?: AbortSignal }} input
 * @returns {Promise<{ html: string, finalUrl: string }>}
 */
async function readPageDocument(input) {
  throwIfAborted(input.signal)
  if (!input.fetcher) throw new LinkImportError('link-import-failed', 'no fetch implementation is available')
  return fetchPageDocument({ url: input.url, fetcher: input.fetcher, timeoutMs: input.timeoutMs, signal: input.signal })
}

/**
 * A page known only as Markdown: no document head, no structured data, just the
 * body text. Name, audience phrasing and promo lines still read out of it.
 *
 * @param {{ pageContent: string, title: string }} hubPage
 * @returns {import('./link-html-parser.js').ParsedPage}
 */
function pageFromMarkdown(hubPage) {
  const text = cleanText(hubPage.pageContent)
  const rawImages = extractMarkdownImages(hubPage.pageContent)
  const images = rawImages.filter((row) => !isNoiseImageUrl(row))
  return {
    title: cleanText(hubPage.title),
    canonical: '',
    meta: {},
    nodes: [],
    images,
    bullets: [],
    text,
  }
}

/**
 * Choose the single most actionable failure reason when both local fetch and
 * the Hub reader failed to produce page content.
 *
 * @param {string | null} fetchReason
 * @param {string | null} hubErrorCode
 * @returns {string | null}
 */
function chooseCombinedFailureReason(fetchReason, hubErrorCode) {
  if (fetchReason === LINK_IMPORT_FAILURE_REASONS.SITE_BLOCKED) return fetchReason
  if (fetchReason === LINK_IMPORT_FAILURE_REASONS.PROXY_BLOCKED) return fetchReason
  if (fetchReason === LINK_IMPORT_FAILURE_REASONS.TIMEOUT) return fetchReason
  if (hubErrorCode && CLOUD_UNAVAILABLE_CODES.has(hubErrorCode)) {
    return LINK_IMPORT_FAILURE_REASONS.CLOUD_UNAVAILABLE
  }
  return fetchReason ?? null
}

/**
 * Merge local parsed HTML with Hub markdown fallback when local HTML was a thin
 * shell (for example an SPA skeleton) that lacked body copy or images.
 *
 * @param {import('./link-html-parser.js').ParsedPage} page
 * @param {{ pageContent: string, title: string } | null} hubPage
 * @returns {import('./link-html-parser.js').ParsedPage}
 */
function mergeThinPageWithHub(page, hubPage) {
  if (!hubPage) return page
  const mdPage = pageFromMarkdown(hubPage)
  const localOk = hasSufficientLocalHtml(page)
  return {
    ...page,
    title: localOk ? (page.title || mdPage.title) : (mdPage.title || page.title),
    images: page.images.length > 0 ? page.images : mdPage.images,
    text: page.text.length >= LOCAL_HTML_MIN_TEXT_CHARS ? page.text : (mdPage.text || page.text),
  }
}

/**
 * Throw the classified failure when neither local fetch nor the Hub reader
 * produced usable page content.
 *
 * @param {unknown} fetchErr
 * @param {string | null} hubErrorCode
 * @returns {never}
 */
function throwCombinedFailure(fetchErr, hubErrorCode) {
  if (fetchErr instanceof LinkImportError) {
    const reason = fetchErr.code === 'invalid-url' || fetchErr.code === 'link-import-empty'
      ? fetchErr.reason
      : chooseCombinedFailureReason(fetchErr.reason, hubErrorCode)
    throw new LinkImportError(fetchErr.code, fetchErr.message, reason)
  }
  if (fetchErr) throw fetchErr
  throw new LinkImportError(
    'link-import-failed',
    'the page could not be read',
    chooseCombinedFailureReason(null, hubErrorCode),
  )
}

/**
 * Read one page local-first with bounded cloud reader fallback: both the
 * guarded GET and the Hub reader start together, but a rich local HTML page
 * proceeds after a short grace window without blocking on a slow cloud reader.
 * Thin SPA shells and challenge pages still await the bounded Hub reader.
 *
 * @param {{
 *   url: string,
 *   fetcher: typeof fetch | null,
 *   timeoutMs: number,
 *   hub: Record<string, unknown> | null,
 *   signal?: AbortSignal,
 *   readerTimeoutMs?: number,
 *   hubGraceMs?: number,
 *   localGraceMs?: number,
 * }} input
 * @returns {Promise<{ page: import('./link-html-parser.js').ParsedPage, markdown: string, title: string, finalUrl: string }>}
 * @throws {LinkImportError} neither read produced a page
 */
export async function readPageSource(input) {
  throwIfAborted(input.signal)
  const url = normalizeImportUrl(input.url)
  const readerTimeoutMs = Number.isFinite(input.readerTimeoutMs) && Number(input.readerTimeoutMs) > 0
    ? Number(input.readerTimeoutMs)
    : HUB_READER_TIMEOUT_MS
  const hubGraceMs = Number.isFinite(input.hubGraceMs) && Number(input.hubGraceMs) >= 0
    ? Number(input.hubGraceMs)
    : HUB_READER_GRACE_MS
  const localGraceMs = Number.isFinite(input.localGraceMs) && Number(input.localGraceMs) >= 0
    ? Number(input.localGraceMs)
    : LOCAL_FALLBACK_GRACE_MS

  const hubLink = createLinkedController(input.signal)
  const fetchLink = createLinkedController(input.signal)
  const hasHubReader = Boolean(input.hub && typeof input.hub.pageFetch === 'function')

  const hubPromise = readViaHub({
    hub: input.hub,
    url,
    signal: hubLink.controller.signal,
    timeoutMs: readerTimeoutMs,
  })
  const fetchPromise = readPageDocument({ ...input, url, signal: fetchLink.controller.signal })

  const hubWrapped = hubPromise.then(
    (value) => ({ source: 'hub', ok: true, value }),
    (reason) => ({ source: 'hub', ok: false, reason }),
  )
  const fetchWrapped = fetchPromise.then(
    (value) => ({ source: 'fetch', ok: true, value }),
    (reason) => ({ source: 'fetch', ok: false, reason }),
  )

  try {
    const first = hasHubReader
      ? await Promise.race([fetchWrapped, hubWrapped])
      : await fetchWrapped
    throwIfAborted(input.signal)

    if (first.source === 'fetch') {
      if (first.ok) {
        const fetched = first.value
        const page = parseHtmlDocument(fetched.html, url)
        if (!hasHubReader) {
          return { page, markdown: '', title: page.title, finalUrl: fetched.finalUrl }
        }
        if (hasSufficientLocalHtml(page)) {
          const hubResult = await waitWithGrace(
            hubPromise,
            hubGraceMs,
            { page: null, errorCode: null },
            () => { hubLink.controller.abort(new Error('local html sufficient')) },
          )
          throwIfAborted(input.signal)
          const hubPage = hubResult?.page ?? null
          return {
            page,
            markdown: hubPage?.pageContent ?? '',
            title: hubPage?.title || page.title,
            finalUrl: fetched.finalUrl,
          }
        }
        const hubResult = await hubPromise
        throwIfAborted(input.signal)
        const hubPage = hubResult?.page ?? null
        const merged = mergeThinPageWithHub(page, hubPage)
        return {
          page: merged,
          markdown: hubPage?.pageContent ?? '',
          title: hubPage?.title || merged.title,
          finalUrl: fetched.finalUrl,
        }
      }

      // Branch B: local GET failed first — wait for bounded Hub reader.
      const hubResult = await hubPromise
      throwIfAborted(input.signal)
      const hubPage = hubResult?.page ?? null
      if (hubPage) {
        const page = pageFromMarkdown(hubPage)
        return { page, markdown: hubPage.pageContent, title: hubPage.title || page.title, finalUrl: url }
      }
      throwCombinedFailure(first.reason, hubResult?.errorCode ?? null)
    }

    // Hub settled first.
    const hubResult = first.ok ? first.value : { page: null, errorCode: null }
    const hubPage = hubResult?.page ?? null
    if (hubPage) {
      // Branch C: allow a bounded window for direct GET to supply exact JSON-LD/meta/images.
      const fetchResult = await waitWithGrace(
        fetchWrapped,
        localGraceMs,
        { source: 'fetch', ok: false, reason: null },
        () => { fetchLink.controller.abort(new Error('hub markdown ready before local html')) },
      )
      throwIfAborted(input.signal)
      if (fetchResult?.ok && fetchResult.value) {
        const fetched = fetchResult.value
        const page = mergeThinPageWithHub(parseHtmlDocument(fetched.html, url), hubPage)
        return {
          page,
          markdown: hubPage.pageContent,
          title: hubPage.title || page.title,
          finalUrl: fetched.finalUrl,
        }
      }
      const page = pageFromMarkdown(hubPage)
      return { page, markdown: hubPage.pageContent, title: hubPage.title || page.title, finalUrl: url }
    }

    // Branch D: Hub returned null — await local GET to completion.
    const fetchResult = await fetchWrapped
    throwIfAborted(input.signal)
    if (fetchResult.ok && fetchResult.value) {
      const fetched = fetchResult.value
      const page = parseHtmlDocument(fetched.html, url)
      return { page, markdown: '', title: page.title, finalUrl: fetched.finalUrl }
    }
    throwCombinedFailure(fetchResult.reason, hubResult?.errorCode ?? null)
  } finally {
    hubLink.controller.abort()
    fetchLink.controller.abort()
    hubLink.cleanup()
    fetchLink.cleanup()
  }
}
