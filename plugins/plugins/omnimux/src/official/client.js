import { officialClientHeaders } from '../client-version.js'
import { resolveExplicitOfficialApiKey } from '../auth/api-key.js'
import { DEFAULT_SITE, resolveSiteBaseUrl } from '../auth/omnimux-auth.js'
import { OmnimuxError, clientVersionTooOldError } from '../errors/omnimux-error.js'
import { classifyQuotaFailure } from '../errors/quota-classifier.js'
import {
  SOCIAL_SEAT_CONFLICT_CODES,
  SOCIAL_SEAT_QUOTA_CODE,
  extractSocialSeatDetails,
} from './provider.js'

/**
 * Two credentials, two origins, for official-only callers: the site PAT lane and
 * the gateway-key (`sk-`) lane. Never returns PAT or sk- to callers.
 * @param {{
 *   fetcher?: typeof fetch,
 *   siteBaseUrl: string,
 *   apiBaseUrl?: string,
 *   resolveApiKey: (options?: { baseUrl?: string }) => Promise<string | undefined> | string | undefined,
 *   resolveAccess: () => Promise<{ token: string, userId?: string | number }>,
 * }} deps
 */
export function createOfficialClient(deps) {
  const fetcher = deps.fetcher ?? fetch
  const siteBaseUrl = String(deps.siteBaseUrl || '').replace(/\/+$/, '')
  const apiBaseUrl = String(deps.apiBaseUrl || 'https://api.omnimux.ai').replace(/\/+$/, '')

  /**
   * @param {string} base
   * @param {string} path
   * @param {{ method?: string, headers?: Record<string, string>, body?: unknown, signal?: AbortSignal }} [opts]
   * @param {() => void} [beforeSend] Trusted synchronous authorization check.
   */
  async function request(base, path, opts = {}, beforeSend) {
    const method = opts.method || 'GET'
    // A FormData body is multipart: it must reach fetch untouched, and the
    // boundary header belongs to fetch alone.
    const multipart = typeof FormData !== 'undefined' && opts.body instanceof FormData
    const init = {
      method,
      ...(opts.signal ? { signal: opts.signal } : {}),
      headers: {
        accept: 'application/json',
        ...officialClientHeaders(),
        ...(opts.body !== undefined && !multipart ? { 'content-type': 'application/json' } : {}),
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : multipart ? opts.body : JSON.stringify(opts.body),
    }
    beforeSend?.()
    const response = await fetcher(`${base}${path}`, init)
    let json = null
    try {
      json = await response.json()
    } catch {
      json = {}
    }
    assertPublic(json)
    if (!response.ok) {
      if (['invalid-provider', 'account-provider-mismatch', 'post-provider-mismatch'].includes(json?.code)) {
        throw new OmnimuxError(json.code, pickErrorMessage(json) || json.code, { status: response.status })
      }
      if (SOCIAL_SEAT_CONFLICT_CODES.includes(json?.code)) {
        throw new OmnimuxError(json.code, pickErrorMessage(json) || json.code, {
          status: response.status,
          details: extractSocialSeatDetails(json),
        })
      }
      if (json?.code === SOCIAL_SEAT_QUOTA_CODE) {
        throw new OmnimuxError(
          'quota-exceeded',
          pickErrorMessage(json) || '当前操作需要更多额度，充值后即可继续使用 OmniMux。',
          {
            status: response.status || 402,
            details: { kind: 'quota-exceeded', ...extractSocialSeatDetails(json) },
          },
        )
      }
      const classification = classifyQuotaFailure({ status: response.status, body: json })
      if (classification.kind === 'client-version-too-old') {
        throw clientVersionTooOldError(classification, { status: response.status })
      }
      if (classification.kind === 'needs-omnimux') {
        throw new OmnimuxError('needs-omnimux', classification.message, { status: response.status })
      }
      if (classification.kind === 'quota-exceeded') {
        throw new OmnimuxError('quota-exceeded', classification.message, { status: response.status, details: classification })
      }
      if (classification.kind === 'channel-unavailable') {
        throw new OmnimuxError(classification.code, classification.message, { status: response.status, retryable: classification.retryable })
      }
      const rawMessage = pickErrorMessage(json)
      if (response.status === 405) {
        const baseMessage = rawMessage || 'Method Not Allowed'
        const message = /\bHTTP\s+405\b/i.test(baseMessage) ? baseMessage : `${baseMessage} (HTTP 405)`
        throw new OmnimuxError('omnimux-request-failed', message, {
          status: 405,
          retryable: false,
          remediation: 'The server route rejected the HTTP method (HTTP 405). Do not retry with modified arguments or switch to shell commands; report this server route method mismatch.',
        })
      }
      const message = rawMessage || `official request failed (HTTP ${response.status})`
      throw new OmnimuxError('omnimux-request-failed', message, { status: response.status })
    }
    return json
  }

  async function gatewayKeyHeader(targetBaseUrl) {
    const key = await deps.resolveApiKey(targetBaseUrl ? { baseUrl: targetBaseUrl } : undefined)
    if (!key || !String(key).trim()) {
      throw new OmnimuxError('omnimux-unconfigured', 'set OMNIMUX_API_KEY or OMNIMUX_TOKEN')
    }
    return { authorization: `Bearer ${String(key).trim()}` }
  }

  async function withSk(path, opts = {}) {
    return request(apiBaseUrl, path, {
      ...opts,
      headers: { ...(await gatewayKeyHeader(apiBaseUrl)), ...opts.headers },
    })
  }

  /**
   * Gateway-key request against the SITE origin.
   *
   * The site's `TokenOrUserAuth` middleware — file upload, inspiration publish —
   * accepts the `sk-` gateway key, and those routes live on the site base rather
   * than the API base. Same key resolution, same error mapping as `withSk`.
   * @param {string} path
   * @param {{ method?: string, headers?: Record<string, string>, body?: unknown, signal?: AbortSignal }} [opts]
   */
  async function withSkSite(path, opts = {}) {
    return request(siteBaseUrl, path, {
      ...opts,
      headers: { ...(await gatewayKeyHeader(siteBaseUrl)), ...opts.headers },
    })
  }

  /** @param {string} path @param {object} [opts] @param {() => void} [beforeSend] */
  async function withPat(path, opts = {}, beforeSend) {
    const access = await deps.resolveAccess()
    if (!access?.token) {
      throw new OmnimuxError('needs-omnimux', 'sign in to OmniMux or set OMNIMUX_ACCESS_TOKEN')
    }
    /** @type {Record<string, string>} */
    const headers = { authorization: `Bearer ${access.token}` }
    if (access.userId != null && String(access.userId)) {
      headers['New-Api-User'] = String(access.userId)
    }
    return request(siteBaseUrl, path, {
      ...opts,
      headers: { ...headers, ...opts.headers },
    }, beforeSend)
  }

  /**
   * PAT request that returns the raw Response (for media streams). Never
   * JSON-parses the body. 401/403 still throw needs-omnimux so the Host
   * surface can open the login gate.
   * @param {string} path
   * @param {{ method?: string, headers?: Record<string, string>, body?: unknown, signal?: AbortSignal }} [opts]
   */
  async function withPatRaw(path, opts = {}) {
    const access = await deps.resolveAccess()
    if (!access?.token) {
      throw new OmnimuxError('needs-omnimux', 'sign in to OmniMux or set OMNIMUX_ACCESS_TOKEN')
    }
    /** @type {Record<string, string>} */
    const headers = { authorization: `Bearer ${access.token}` }
    if (access.userId != null && String(access.userId)) {
      headers['New-Api-User'] = String(access.userId)
    }
    const method = opts.method || 'GET'
    const hasJsonBody = opts.body !== undefined
    const response = await fetcher(`${siteBaseUrl}${path}`, {
      method,
      redirect: 'manual',
      ...(opts.signal ? { signal: opts.signal } : {}),
      headers: {
        ...officialClientHeaders(),
        ...headers,
        ...(hasJsonBody ? { 'content-type': 'application/json' } : {}),
        ...opts.headers,
      },
      ...(hasJsonBody ? { body: JSON.stringify(opts.body) } : {}),
    })
    if (response.status === 426) {
      const body = typeof response.text === 'function'
        ? await response.text().catch((err) => {
          console.debug?.('[omnimux] failed to read HTTP 426 response body:', err instanceof Error ? err.message : String(err))
          return ''
        })
        : ''
      const classification = classifyQuotaFailure({ status: 426, body })
      throw clientVersionTooOldError(classification, { status: 426 })
    }
    if (response.status === 402) {
      throw new OmnimuxError('quota-exceeded', '当前操作需要更多额度，充值后即可继续使用 OmniMux。')
    }
    if (response.status === 401 || response.status === 403) {
      throw new OmnimuxError('needs-omnimux', response.status === 401
        ? '登录已失效，请重新登录 OmniMux'
        : '账号授权不足，请重新登录并确认操作权限', { status: response.status })
    }
    return response
  }

  return { siteBaseUrl, withSk, withSkSite, withPat, withPatRaw }
}

/**
 * Construct the canonical Hub official client with default gateway API key
 * resolution (`env` -> `credentials`) and PAT access checks.
 *
 * @param {{
 *   fetcher?: typeof fetch,
 *   siteBaseUrl?: string,
 *   apiBaseUrl?: string,
 *   env?: Record<string, string | undefined>,
 *   credentials?: { resolve?: (ref: string) => Promise<{ value?: unknown } | undefined> },
 *   resolveApiKey?: (options?: { baseUrl?: string }) => Promise<string | undefined> | string | undefined,
 *   identity?: { require?: Function },
 *   store?: { resolve?: () => Promise<string | undefined> },
 * }} [deps]
 */
export function createHubOfficialClient(deps = {}) {
  const env = deps.env ?? process.env
  const siteBaseUrl = resolveSiteBaseUrl(deps.siteBaseUrl || env.OMNIMUX_SITE_URL || DEFAULT_SITE)
  const apiBaseUrl = (deps.apiBaseUrl || env.OMNIMUX_BASE_URL || 'https://api.omnimux.ai/v1').replace(/\/v1\/?$/, '')
  const resolveApiKey = typeof deps.resolveApiKey === 'function'
    ? deps.resolveApiKey
    : () => resolveExplicitOfficialApiKey({ env, credentials: deps.credentials })
  return createOfficialClient({
    fetcher: deps.fetcher,
    siteBaseUrl,
    apiBaseUrl,
    resolveApiKey,
    async resolveAccess() {
      if (!deps.identity || typeof deps.identity.require !== 'function') {
        throw new OmnimuxError('needs-omnimux', 'sign in to OmniMux or set OMNIMUX_ACCESS_TOKEN')
      }
      const profile = await deps.identity.require()
      const token = await deps.store?.resolve?.()
      if (!token) {
        throw new OmnimuxError('needs-omnimux', 'sign in to OmniMux or set OMNIMUX_ACCESS_TOKEN')
      }
      return { token, userId: profile.id }
    },
  })
}

/**
 * @param {unknown} json
 */
export function assertPublic(json) {
  const text = JSON.stringify(json)
  if (/access_token|"sk-/.test(text)) {
    throw new OmnimuxError('omnimux-invalid-response', 'refused to emit a secret')
  }
}

/**
 * @param {unknown} json
 */
function pickErrorMessage(json) {
  if (!json || typeof json !== 'object') return ''
  const row = /** @type {Record<string, unknown>} */ (json)
  const data = row.data && typeof row.data === 'object' ? /** @type {Record<string, unknown>} */ (row.data) : {}
  for (const errVal of [row.error, row.message, row.detail, data.error, data.message, data.detail]) {
    if (!errVal || Array.isArray(errVal)) continue
    if (typeof errVal === 'object') {
      const errObj = /** @type {Record<string, unknown>} */ (errVal)
      for (const candidate of [errObj.message, errObj.code, errObj.type]) {
        if (candidate == null || typeof candidate === 'object') continue
        const trimmed = String(candidate).trim()
        if (trimmed) return trimmed
      }
      if (Object.keys(errObj).length > 0) return JSON.stringify(errObj)
      continue
    }
    const text = String(errVal).trim()
    if (text) return text
  }
  return ''
}
