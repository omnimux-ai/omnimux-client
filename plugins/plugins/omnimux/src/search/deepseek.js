import { OmnimuxError } from '../errors/omnimux-error.js'

const PROVIDER_MODULE = '@deepseek-ai/dsh-web-deepseek-api'
const PROVIDER_ID = 'deepseek-search-api'
const SEARCH_ENDPOINT = 'https://api.deepseek.com/v1/tools/search'
const MAX_QUERY_LENGTH = 512
const DEFAULT_RESULTS = 5
const MAX_RESULTS = 50
const SEARCH_TIMEOUT_MS = 20_000
const CREDENTIAL_GUIDANCE = 'Configure a DeepSeek credential that is valid for the official DeepSeek API.'

function officialAuth(ctx) {
  const deepseekAuth = ctx.get?.('deepseekAuth')
  if (typeof deepseekAuth?.candidates !== 'function') {
    throw new OmnimuxError('needs-provider', 'DeepSeek authentication is unavailable in this runtime.')
  }
  const sources = deepseekAuth.candidates({
    consumer: 'omnimux',
    accepts: ['api-key', 'account'],
    destination: { url: SEARCH_ENDPOINT },
  }).map((candidate) => {
    if ('unresolved' in candidate) return { kind: 'misconfigured', message: CREDENTIAL_GUIDANCE }
    if (candidate.endpoint !== SEARCH_ENDPOINT) {
      throw new OmnimuxError('needs-provider', CREDENTIAL_GUIDANCE)
    }
    return {
      ...candidate,
      async resolve(signal) {
        const authorization = await candidate.resolve(signal)
        if (authorization !== undefined && authorization.endpoint !== SEARCH_ENDPOINT) {
          throw new OmnimuxError('needs-provider', CREDENTIAL_GUIDANCE)
        }
        return authorization
      },
    }
  })
  return { sources, missingCredentialMessage: CREDENTIAL_GUIDANCE }
}

function searchFailure(error, signal, timeout) {
  if (signal?.aborted) return new OmnimuxError('deepseek-search-cancelled', 'DeepSeek search was cancelled.')
  if (timeout.aborted) {
    return new OmnimuxError('deepseek-search-timeout', 'DeepSeek search timed out.', { retryable: true })
  }
  if (error instanceof OmnimuxError) return error
  switch (error?.code) {
    case 'WEB_ABORTED':
      return new OmnimuxError('deepseek-search-cancelled', 'DeepSeek search was cancelled.')
    case 'WEB_PROVIDER_CREDENTIAL_MISSING':
    case 'WEB_PROVIDER_MISCONFIGURED':
      return new OmnimuxError('needs-provider', CREDENTIAL_GUIDANCE)
    default:
      // Upstream error bodies can include request data. Only propagate stable codes.
      return new OmnimuxError('deepseek-search-failed', 'The official DeepSeek Search API did not return a usable response.')
  }
}

function waitForProvider(loading, signal) {
  let onAbort
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
  return Promise.race([loading, aborted]).finally(() => signal.removeEventListener('abort', onAbort))
}

function projectSearchResult(result, maxResults) {
  const sources = []
  for (const source of result.sources.slice(0, maxResults)) {
    const url = typeof source.url === 'string' ? URL.parse(source.url) : null
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue
    sources.push({
      url: url.href,
      ...(source.title ? { title: source.title.slice(0, 300) } : {}),
      ...(source.snippet ? { snippet: source.snippet.slice(0, 600) } : {}),
      ...(source.summary ? { summary: source.summary.slice(0, 2_000) } : {}),
      ...(source.publishedAt ? { publishedAt: source.publishedAt.slice(0, 64) } : {}),
    })
  }
  return { provider: PROVIDER_ID, sources, truncated: result.truncated || result.sources.length > maxResults }
}

/**
 * Use the installed DSH provider without inheriting configurable web routing.
 * The same provider instance owns its rate limit across all callers.
 */
export function mountDeepSeekSearch(ctx) {
  let loading
  async function loadProvider() {
    const loader = ctx.get?.('loader')
    if (typeof loader?.import !== 'function') {
      throw new OmnimuxError('needs-provider', 'The installed DeepSeek Search API provider is unavailable.')
    }
    const module = await loader.import(PROVIDER_MODULE)
    return new module.DeepSeekSearchApiProvider(() => ({
      auth: officialAuth(ctx),
      count: MAX_RESULTS,
      requestsPerSecond: module.DEEPSEEK_SEARCH_REQUESTS_PER_SECOND,
      guidance: {
        subject: 'Search',
        plugin: 'web-deepseek-api',
        custom: false,
        baseURLField: 'searchBaseURL',
        apiKeyEnvField: 'searchApiKeyEnv',
      },
    }))
  }

  const api = Object.freeze({
    async search({ query, maxResults = DEFAULT_RESULTS, signal } = {}) {
      const normalized = typeof query === 'string' ? query.trim() : ''
      if (!normalized || normalized.length > MAX_QUERY_LENGTH) {
        throw new OmnimuxError('invalid-input', 'A short, nonempty search query is required.')
      }
      if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > MAX_RESULTS) {
        throw new OmnimuxError('invalid-input', 'DeepSeek search accepts an integer result limit between 1 and 50.')
      }

      const timeout = AbortSignal.timeout(SEARCH_TIMEOUT_MS)
      const activeSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
      try {
        activeSignal.throwIfAborted()
        loading ??= loadProvider().catch(() => {
          loading = undefined
          throw new OmnimuxError('needs-provider', 'The installed DeepSeek Search API provider could not be loaded.')
        })
        const provider = await waitForProvider(loading, activeSignal)
        activeSignal.throwIfAborted()
        const result = await provider.search({ query: normalized, maxResults }, activeSignal)
        activeSignal.throwIfAborted()
        return projectSearchResult(result, maxResults)
      } catch (error) {
        throw searchFailure(error, signal, timeout)
      }
    },
  })
  ctx.provide?.('deepseekSearch', api)
  return api
}
