import { quotaGuard } from 'dsh-ui-kit/quota-request'
import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
export { isQuotaHttpResult, notifyQuota, quotaGuard } from 'dsh-ui-kit/quota-request'

export const SUPPORTED_PROVIDERS = Object.freeze(['tiktok_direct', 'zernio'])
export const DEFAULT_PROVIDER = 'tiktok_direct'

/**
 * Resolve optional social provider parameter, falling back to DEFAULT_PROVIDER.
 * @param {unknown} provider
 * @returns {string}
 */
export function resolveProvider(provider) {
  const raw = typeof provider === 'string' ? provider.trim() : ''
  return raw || DEFAULT_PROVIDER
}

/**
 * Normalize platform aliases (`twitter -> x`, `wechat_channels -> wechat-channels`)
 * and attach explicit transport defaults.
 * @param {Record<string, unknown>} row
 * @param {string} provider
 */
export function normalizeRow(row, provider) {
  const canonical = normalizePlatformId(row.platform)
  return {
    ...row,
    provider: row.provider || provider,
    platform: canonical || row.platform,
    lane: typeof row.lane === 'string' && row.lane ? row.lane : 'api',
  }
}

/**
 * @param {string} path
 * @param {{ method?: string, body?: unknown }} [opts]
 */
export async function accountsRequest(path, opts = {}) {
  const response = await fetch(path, {
    method: opts.method ?? 'GET',
    headers: opts.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  let json = {}
  try {
    json = await response.json()
  } catch {
    json = { error: `HTTP ${String(response.status)}` }
  }
  return { ok: response.ok && json?.success !== false, status: response.ok && json?.success === false ? 502 : response.status, body: json }
}

/**
 * Wrap any `/omnimux/accounts` write so a 401 pops the hub's unified login
 * gate, then replays the original call once the user signs in. If the gate is
 * unavailable (or the user cancels) the original result is returned as-is.
 * The replay bypasses the guard so a still-401 response cannot re-open the
 * gate recursively.
 * @param {(...args: any[]) => Promise<{ ok: boolean, status: number, body: any }>} fn
 * @returns {(...args: any[]) => Promise<{ ok: boolean, status: number, body: any }>}
 */
export function authGuard(fn) {
  return (...args) => {
    const run = async () => {
      const result = await fn(...args)
      if (result.status !== 401) return result
      const gate = typeof window !== 'undefined' ? /** @type {any} */ (window).__omnimuxAuth : undefined
      if (!gate || typeof gate.ensureLogin !== 'function') return result
      return new Promise((resolve, reject) => {
        gate.ensureLogin({
          kind: 'write',
          action: 'accounts',
          onSuccess: () => {
            fn(...args).then(resolve, reject)
          },
          onCancel: () => resolve(result),
        })
      })
    }
    return run()
  }
}

/**
 * Poll for the hub's `window.__omnimuxAuth` global, then invoke `cb(api)` once.
 * Mirrors the `registerWhenReady` pattern in sidebar-entry.js: the hub client
 * is evaluated on its own schedule, so this never assumes load order.
 * @param {(api: any) => void} cb
 * @returns {() => void} disposer
 */
export function whenAuthReady(cb) {
  if (typeof window === 'undefined') return () => {}
  let done = false
  const attempt = () => {
    if (done) return
    const api = window.__omnimuxAuth
    if (!api || typeof api.ensureLogin !== 'function') return
    done = true
    clearInterval(timer)
    cb(api)
  }
  const timer = setInterval(attempt, 500)
  attempt()
  return () => {
    done = true
    clearInterval(timer)
  }
}

/**
 * Fetch social accounts for one official provider (`tiktok_direct` by default).
 * Always passes `{ precheck: false }` so zero-credit users can still view and manage accounts.
 * @param {{ platform?: string, group?: string, provider?: string }} [filters]
 */
export async function listAccounts(filters = {}) {
  const provider = resolveProvider(filters.provider)
  const query = new URLSearchParams({ provider })
  if (filters.platform) query.set('platform', filters.platform)
  if (filters.group) query.set('group', filters.group)
  const suffix = query.toString() ? `?${query}` : ''
  const result = await quotaGuard(
    () => accountsRequest(`/omnimux/accounts${suffix}`),
    { capability: 'accounts' },
    { precheck: false },
  )()
  if (result.ok && Array.isArray(result.body?.accounts)) {
    const accounts = result.body.accounts
      .filter((row) => row?.provider === provider)
      .map((row) => normalizeRow(row, provider))
    return { ...result, body: { ...result.body, accounts } }
  }
  if (result.ok) return { ok: false, status: 502, body: { error: 'invalid account list response' } }
  return result
}

/**
 * Fan out queries across every supported official provider (`tiktok_direct` + `zernio`).
 * Preserves healthy provider rows and surfaces partial failures in `body.provider_errors`.
 * @param {{ platform?: string, group?: string }} [filters]
 */
export async function listAllAccounts(filters = {}) {
  const results = await Promise.all(
    SUPPORTED_PROVIDERS.map((provider) => listAccounts({ ...filters, provider })),
  )
  /** @type {Array<Record<string, unknown>>} */
  const accounts = []
  const seen = new Set()
  /** @type {Array<{ provider: string, status: number, error: string }>} */
  const provider_errors = []
  let succeeded = 0

  results.forEach((result, index) => {
    const provider = SUPPORTED_PROVIDERS[index]
    if (!result.ok) {
      const error = String(
        (result.body && typeof result.body === 'object' && (result.body.error || result.body.message))
        || `HTTP ${String(result.status)}`,
      )
      provider_errors.push({ provider, status: result.status, error })
      return
    }
    succeeded += 1
    for (const row of result.body.accounts) {
      const key = `${String(row.provider)}:${String(row.id)}`
      if (seen.has(key)) continue
      seen.add(key)
      accounts.push(row)
    }
  })

  if (succeeded === 0) {
    const authFail = results.find((r) => r.status === 401 || r.status === 403)
    const fallback = authFail ?? results[0]
    return {
      ok: false,
      status: fallback.status,
      body: {
        ...(fallback.body && typeof fallback.body === 'object' ? fallback.body : { error: 'account list failed' }),
        provider_errors,
      },
    }
  }

  return {
    ok: true,
    status: 200,
    body: {
      accounts,
      ...(provider_errors.length > 0 ? { provider_errors } : {}),
    },
  }
}

/**
 * Fetch current social seat billing summary (`GET /omnimux/accounts/seats`).
 * Uses `{ precheck: false }` so zero-credit users can inspect seat balances/expiry.
 */
export const getSeats = quotaGuard(
  () => accountsRequest('/omnimux/accounts/seats'),
  { capability: 'accounts' },
  { precheck: false },
)

/**
 * Start account OAuth flow (`POST /omnimux/accounts`).
 * @param {string} platform
 * @param {{ provider?: string }} [opts]
 */
export const connectAccount = quotaGuard(
  authGuard((platform, opts = {}) => {
    const provider = resolveProvider(opts?.provider)
    return accountsRequest('/omnimux/accounts', { method: 'POST', body: { platform, provider } })
  }),
  { capability: 'accounts', userInitiated: true },
  { precheck: false },
)

/**
 * Disconnect an account (`DELETE /omnimux/accounts/:id?provider=...`).
 * Always passes `{ precheck: false }` so zero-credit users can free seats via unbind.
 * @param {string} id
 * @param {{ provider?: string }} [opts]
 */
export const disconnectAccount = quotaGuard(
  authGuard((id, opts = {}) => {
    const provider = resolveProvider(opts?.provider)
    return accountsRequest(`/omnimux/accounts/${encodeURIComponent(id)}?provider=${encodeURIComponent(provider)}`, { method: 'DELETE' })
  }),
  { capability: 'accounts', userInitiated: true },
  { precheck: false },
)

/**
 * Updates Host-local account metadata (group / agent_usable).
 * @param {string} id
 * @param {{ group?: string | null, agent_usable?: boolean }} body
 * @param {{ provider?: string }} [opts]
 */
export const patchAccount = quotaGuard(
  authGuard((id, body, opts = {}) => {
    const provider = resolveProvider(opts?.provider)
    return accountsRequest(`/omnimux/accounts/${encodeURIComponent(id)}?provider=${encodeURIComponent(provider)}`, { method: 'PATCH', body })
  }),
  { capability: 'accounts', userInitiated: true },
  { precheck: false },
)

/**
 * Manually renew or activate a seat (+30d, UI-Only route, zero autonomous Agent call).
 * Uses `{ precheck: false }` so client passes through to server 402/409 seat error mapping.
 * @param {string} id
 * @param {{ provider?: string }} [opts]
 */
export const renewAccountSeat = quotaGuard(
  authGuard((id, opts = {}) => {
    const provider = resolveProvider(opts?.provider)
    return accountsRequest(
      `/omnimux/accounts/${encodeURIComponent(id)}/renew?provider=${encodeURIComponent(provider)}`,
      { method: 'POST', body: { provider } },
    )
  }),
  { capability: 'accounts', userInitiated: true },
  { precheck: false },
)
