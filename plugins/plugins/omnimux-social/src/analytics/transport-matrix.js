import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { SUPPORTED_PLATFORMS } from '../constants.js'
import { resolveExitKey } from '../risk/controller.js'

export const COLLECTION_OPERATIONS = Object.freeze([
  'analytics_sync',
  'target_profile',
  'target_post',
])

export const VALID_TRANSPORT_MODES = new Set(['api', 'hybrid', 'browser', 'unavailable'])

const NON_FALLBACK_REASON_CODES = new Set([
  'needs_human_auth',
  'skipped_risk',
  'risk-blocked',
  'circuit-open',
  'invalid-input',
  'platform-unsupported',
  'insecure-endpoint',
])

const NON_FALLBACK_STATUSES = new Set([
  'needs_human_auth',
  'skipped_risk',
])

const TARGET_SUPPORTED_PLATFORMS = new Set([
  'tiktok',
  'x',
  'youtube',
  'instagram',
  'douyin',
  'xhs',
])

/**
 * Single source of truth for per-platform collection transport capabilities.
 */
export const TRANSPORT_SPECS = Object.freeze(
  SUPPORTED_PLATFORMS.flatMap((platform) => {
    const isYouTube = platform === 'youtube'
    const rows = [
      {
        platform,
        operation: 'analytics_sync',
        label: '本账号数据同步',
        defaultMode: 'browser',
        builtInApi: false,
        browser: true,
        hybridOrder: 'api_first',
      },
    ]
    if (TARGET_SUPPORTED_PLATFORMS.has(platform)) {
      rows.push(
        {
          platform,
          operation: 'target_profile',
          label: '目标主页采集',
          defaultMode: isYouTube ? 'hybrid' : 'browser',
          builtInApi: isYouTube,
          browser: true,
          hybridOrder: 'api_first',
        },
        {
          platform,
          operation: 'target_post',
          label: '单帖公开详情采集',
          defaultMode: isYouTube ? 'hybrid' : 'browser',
          builtInApi: isYouTube,
          browser: true,
          hybridOrder: 'api_first',
        },
      )
    }
    return rows
  }),
)

function normalizeOperation(operation) {
  const op = String(operation || 'target_profile').trim().toLowerCase()
  if (op === 'sync' || op === 'analytics') return 'analytics_sync'
  if (op === 'profile' || op === 'collect_profile') return 'target_profile'
  if (op === 'post' || op === 'collect_post') return 'target_post'
  return op
}

export function findTransportSpec(platform, operation) {
  const canonical = normalizePlatformId(platform)
  const op = normalizeOperation(operation)
  return TRANSPORT_SPECS.find((row) => row.platform === canonical && row.operation === op) || null
}

/**
 * Resolve effective transport mode (`api` / `hybrid` / `browser` / `unavailable`)
 * for a platform and operation, accounting for user overrides and direct adapters.
 */
export function resolveTransport({
  config = {},
  platform,
  operation = 'target_profile',
  directRegistry = null,
  hasDirectAdapter = undefined,
} = {}) {
  const canonical = normalizePlatformId(platform)
  const op = normalizeOperation(operation)
  const spec = findTransportSpec(canonical, op)
  if (!spec) {
    return {
      platform: canonical || String(platform || ''),
      operation: op,
      configuredMode: 'unavailable',
      effectiveMode: 'unavailable',
      apiSupported: false,
      browserSupported: false,
      hybridOrder: 'api_first',
      fallback: 'none',
      opensBrowser: false,
      directFirst: false,
      reason: 'Unsupported platform or operation',
    }
  }

  const adapterRegistered = typeof hasDirectAdapter === 'boolean'
    ? hasDirectAdapter
    : Boolean(directRegistry && typeof directRegistry.has === 'function' && directRegistry.has(canonical, op))

  const apiSupported = Boolean(spec.builtInApi || adapterRegistered)
  const browserSupported = Boolean(spec.browser)

  const overrides = config?.collectionTransportModes && typeof config.collectionTransportModes === 'object'
    ? config.collectionTransportModes
    : {}
  const overrideKey = `${canonical}:${op}`
  const rawOverride = overrides[overrideKey] ?? overrides[canonical]
  let configuredMode = typeof rawOverride === 'string' && VALID_TRANSPORT_MODES.has(rawOverride.trim().toLowerCase())
    ? rawOverride.trim().toLowerCase()
    : (adapterRegistered && !spec.builtInApi ? 'hybrid' : spec.defaultMode)

  let effectiveMode = configuredMode
  let reason = ''
  if (configuredMode === 'hybrid') {
    if (apiSupported && browserSupported) {
      effectiveMode = 'hybrid'
    } else if (apiSupported) {
      effectiveMode = 'api'
    } else if (browserSupported) {
      effectiveMode = 'browser'
      reason = 'Direct HTTP adapter not registered; using resident browser runtime'
    } else {
      effectiveMode = 'unavailable'
    }
  } else if (configuredMode === 'api' && !apiSupported) {
    effectiveMode = 'unavailable'
    reason = 'No direct HTTP adapter available for API-only mode'
  } else if (configuredMode === 'browser' && !browserSupported) {
    effectiveMode = 'unavailable'
  }

  const fallback = effectiveMode === 'hybrid' ? 'browser_on_compat_failure' : 'none'
  const directFirst = effectiveMode === 'api' || (effectiveMode === 'hybrid' && spec.hybridOrder === 'api_first')
  const opensBrowser = effectiveMode === 'browser' || effectiveMode === 'hybrid'

  return {
    platform: canonical,
    operation: op,
    label: spec.label,
    configuredMode,
    effectiveMode,
    apiSupported,
    browserSupported,
    hybridOrder: spec.hybridOrder,
    fallback,
    opensBrowser,
    directFirst,
    reason,
  }
}

/**
 * Determine whether a failed direct HTTP outcome may fall back to the browser
 * under `hybrid` mode. Risk circuit-breakers and auth/WAF walls MUST halt
 * cleanly instead of surfacing browser popups.
 */
export function shouldFallbackToBrowser(transport, outcome) {
  if (!transport || transport.effectiveMode !== 'hybrid') return false
  if (!outcome) return true
  if (outcome.ok === true) return false
  if (NON_FALLBACK_STATUSES.has(outcome.status)) return false
  if (outcome.reasonCode && NON_FALLBACK_REASON_CODES.has(outcome.reasonCode)) return false
  return true
}

export function computeProxySignature({ account = null, profile = null, proxy = null } = {}) {
  const effectiveProxy = proxy || (profile?.proxy && typeof profile.proxy === 'object' ? profile.proxy : null)
  const proxyId = String(account?.proxyId || profile?.proxy_id || effectiveProxy?.id || '').trim()
  const host = String(effectiveProxy?.host || '').trim()
  const port = effectiveProxy?.port != null ? String(effectiveProxy.port).trim() : ''
  const exitIp = String(
    effectiveProxy?.last_ip ||
    effectiveProxy?.last_exit_ip ||
    effectiveProxy?.lastCheck?.ip ||
    '',
  ).trim()
  if (!proxyId && !host && !exitIp) return 'direct:local'
  return `px:${proxyId}|${host}:${port}|ip:${exitIp}`
}

/**
 * Build a redacted transport capability matrix and per-account isolation summary.
 * Never includes credentials, cookies, tokens, or proxy passwords.
 */
export function buildTransportMatrix({
  config = {},
  accounts = [],
  profiles = [],
  proxies = [],
  directRegistry = null,
} = {}) {
  const profileById = new Map((Array.isArray(profiles) ? profiles : []).filter((p) => p?.id).map((p) => [p.id, p]))
  const proxyById = new Map((Array.isArray(proxies) ? proxies : []).filter((p) => p?.id).map((p) => [p.id, p]))

  const rows = TRANSPORT_SPECS.map((spec) => resolveTransport({
    config,
    platform: spec.platform,
    operation: spec.operation,
    directRegistry,
  }))

  const activeAccounts = (Array.isArray(accounts) ? accounts : []).filter((a) => a && a.status !== 'archived')
  const profileCounts = new Map()
  const exitKeyCounts = new Map()
  const resolved = activeAccounts.map((acc) => {
    const profile = acc.profileId ? (profileById.get(acc.profileId) || { id: acc.profileId }) : null
    const effProxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
    const proxy = effProxyId ? (proxyById.get(effProxyId) || profile?.proxy || null) : (profile?.proxy || null)
    const exitKey = resolveExitKey({ account: acc, proxy, profile })
    if (acc.profileId) profileCounts.set(acc.profileId, (profileCounts.get(acc.profileId) || 0) + 1)
    exitKeyCounts.set(exitKey, (exitKeyCounts.get(exitKey) || 0) + 1)
    return { acc, exitKey }
  })

  const accountIsolation = resolved.map(({ acc, exitKey }) => {
    const profileIsolated = Boolean(acc.profileId && profileCounts.get(acc.profileId) === 1)
    const networkIsolated = Boolean(exitKey !== 'direct:local' && exitKeyCounts.get(exitKey) === 1)
    const credentialIsolated = acc.loginState === 'logged_in'
    const warnings = []
    if (!profileIsolated) warnings.push('浏览器环境缺失或与其他账号共用')
    if (!networkIsolated) warnings.push(exitKey === 'direct:local' ? '未绑定独立代理出口' : '多个账号共享同一代理出口')
    return {
      accountId: acc.id,
      platform: acc.platform,
      handle: acc.handle || '',
      loginState: acc.loginState || 'unknown',
      exitKey,
      profileIsolated,
      networkIsolated,
      credentialIsolated,
      warnings,
    }
  })

  return {
    ok: true,
    residentConfig: {
      residentSessions: config?.residentSessions !== false,
      sessionIdleSeconds: Number.isFinite(Number(config?.sessionIdleSeconds)) ? Number(config.sessionIdleSeconds) : 1800,
      maxLiveProfiles: Number.isFinite(Number(config?.maxLiveProfiles)) ? Number(config.maxLiveProfiles) : 4,
      backgroundWindowStrategy: String(config?.backgroundWindowStrategy || 'auto'),
    },
    rows,
    accounts: accountIsolation,
  }
}
