import { isPrivateHost } from './public-host.js'
import { cleanText, extractMarkdownImages, isNoiseImageUrl, parseHtmlDocument } from './link-html-parser.js'

export const DEFAULT_TIMEOUT_MS = 12000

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

const SAFE_READ_ERROR_NAMES = new Set([
  'AbortError',
  'TimeoutError',
  'TypeError',
  'RangeError',
  'LinkImportError',
  'OmnimuxError',
])

export class LinkImportError extends Error {
  /**
   * @param {'invalid-url' | 'link-import-failed' | 'link-import-empty' | 'link-import-aborted'} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message)
    this.name = 'LinkImportError'
    this.code = code
  }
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
}

/**
 * Normalize a pasted link into the URL this module will fetch.
 *
 * A bare `example.com/p/1` is upgraded to https, then the hash, the tracking
 * params and any embedded credentials are dropped. Loopback / private hosts are
 * refused so this local-only route cannot be pointed at the machine's own
 * network.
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
  if (!response) return ''
  if (response.body && typeof response.body.getReader === 'function') {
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
        if (remainingBytes <= 0) {
          stoppedEarly = true
          break
        }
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
      if (stoppedEarly) {
        try {
          await reader.cancel()
        } catch (err) {
          console.warn('[omnimux-products] capped text stream cancel failed:', err?.code || err?.name || 'error')
        }
      }
      reader.releaseLock()
    }
    return out.length > MAX_TEXT_CHARS ? out.slice(0, MAX_TEXT_CHARS) : out
  }
  if (typeof response.text !== 'function') return ''
  const value = String((await response.text()) ?? '')
  return value.length > MAX_TEXT_CHARS ? value.slice(0, MAX_TEXT_CHARS) : value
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
        await response.body?.cancel().catch((error) => {
          console.warn('[omnimux-products] redirect body cancel failed:', messageOf(error))
        })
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
        throw new LinkImportError('link-import-failed', `the page responded HTTP ${String(status)}`)
      }
      const html = await readCapped(response)
      throwIfAborted(input.signal)
      if (!html.trim()) throw new LinkImportError('link-import-empty', 'the page returned an empty body')
      return { html, finalUrl: target }
    }
  } catch (error) {
    throwIfAborted(input.signal)
    if (error instanceof LinkImportError) throw error
    throw new LinkImportError('link-import-failed', `the page could not be read: ${messageOf(error)}`)
  }
  throw new LinkImportError('link-import-failed', 'the page redirected too many times')
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  if (error instanceof Error) return error.message
  return String(error ?? 'unknown error')
}

/**
 * Redact untrusted error messages (which may echo upstream bodies or URLs) into
 * an allowlisted failure code and HTTP status for diagnostics logging.
 * @param {unknown} error
 */
function summarizeHubReadError(error) {
  const errObj = error && typeof error === 'object' ? /** @type {{ code?: unknown, name?: unknown, status?: unknown, statusCode?: unknown }} */ (error) : null
  const rawCode = typeof errObj?.code === 'string' && /^[a-z0-9][a-z0-9._-]{0,47}$/i.test(errObj.code.trim())
    ? errObj.code.trim()
    : null
  const rawName = typeof errObj?.name === 'string' && SAFE_READ_ERROR_NAMES.has(errObj.name)
    ? errObj.name
    : null
  const code = rawCode || rawName || 'hub-read-error'
  const rawStatus = Number(errObj?.status ?? errObj?.statusCode)
  const status = Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599 ? rawStatus : null
  return status !== null ? `code=${code} status=${status}` : `code=${code}`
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
 * Ask the hub to read the page (OmniMux Jina Reader, markdown out). A missing
 * seam or a failed read is not an error here: the caller still has its own GET.
 *
 * @param {{ hub: Record<string, unknown> | null, url: string, signal?: AbortSignal }} input
 * @returns {Promise<{ pageContent: string, title: string } | null>}
 */
async function readViaHub(input) {
  if (input.signal?.aborted || !input.hub || typeof input.hub.pageFetch !== 'function') return null
  try {
    const answer = await raceWithSignal(
      input.signal ? input.hub.pageFetch(input.url, { signal: input.signal }) : input.hub.pageFetch(input.url),
      input.signal,
      null,
    )
    if (input.signal?.aborted || !answer) return null
    const row = answer && typeof answer === 'object' ? /** @type {Record<string, unknown>} */ (answer) : {}
    const pageContent = typeof row.pageContent === 'string' ? row.pageContent.trim() : ''
    if (!pageContent) return null
    return { pageContent, title: typeof row.title === 'string' ? row.title.trim() : '' }
  } catch (error) {
    if (input.signal?.aborted) return null
    console.warn('[omnimux-products] hub.pageFetch failed:', summarizeHubReadError(error))
    return null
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
 * Read one page both ways at once: the hub returns clean Markdown for the model,
 * the guarded GET keeps structured extraction exact. Either read may fail alone;
 * the draft is assembled from whatever came back.
 *
 * @param {{ url: string, fetcher: typeof fetch | null, timeoutMs: number, hub: Record<string, unknown> | null, signal?: AbortSignal }} input
 * @returns {Promise<{ page: import('./link-html-parser.js').ParsedPage, markdown: string, title: string, finalUrl: string }>}
 * @throws {LinkImportError} neither read produced a page
 */
export async function readPageSource(input) {
  const [hubSettled, fetchSettled] = await Promise.allSettled([
    readViaHub({ hub: input.hub, url: input.url, signal: input.signal }),
    readPageDocument(input),
  ])
  throwIfAborted(input.signal)
  const hubPage = hubSettled.status === 'fulfilled' ? hubSettled.value : null
  const fetched = fetchSettled.status === 'fulfilled' ? fetchSettled.value : null

  if (fetched) {
    const page = parseHtmlDocument(fetched.html, input.url)
    return {
      page,
      markdown: hubPage?.pageContent ?? '',
      title: hubPage?.title || page.title,
      finalUrl: fetched.finalUrl,
    }
  }
  if (hubPage) {
    const page = pageFromMarkdown(hubPage)
    return { page, markdown: hubPage.pageContent, title: hubPage.title || page.title, finalUrl: input.url }
  }
  if (fetchSettled.status === 'rejected') throw fetchSettled.reason
  throw new LinkImportError('link-import-failed', 'the page could not be read')
}
