import { redactAny, redactLogLine } from '../redact.js'

const LOCAL_FILE_URI_RE = /file:\/\/[^\s"'`<>)\]]+/gi
const UNIX_HOME_PATH_RE = /(?<![A-Za-z0-9_])\/(?:Users|home)\/[^\s"'`<>)\]:,;]+/g
const WIN_USER_PATH_RE = /\b[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/][^\s"'`<>)\]:,;]+/gi
const SK_TOKEN_RE = /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/g
const INLINE_URL_USERINFO_RE = /(\b(?:https?|socks5h?|socks4a?):\/\/)[^/\s@"'`<>]+@/gi
const SENSITIVE_FIELD_NAME_RE =
  /^(?:cookie|set-cookie|apikey|api_key|token|secret|password|passwd|pass|authorization|proxy_pass|session_id|sessionid|dek|ork|private_key|profile_key|cookie_key|org_key|org_root_key|credentials)$/i
const COOKIE_HEADER_RE =
  /\b(cookie|set-cookie)[ \t]*[:=](?![ \t]*(?:["']\[REDACTED\]["'](?:[ \t]*[,}\]]|[ \t]*$)|\[REDACTED\](?:[ \t]*[,}\]]|[ \t]*$)))[^\r\n]+/gi
const AUTH_HEADER_RE =
  /\b(authorization)\s*[:=]\s*["']?(?!\[REDACTED\])(?:(?:bearer|basic|token|digest|hmac)\s+)?[A-Za-z0-9._~+/=-]{6,}["']?/gi
const QUOTED_SECRET_KV_RE =
  /(["']?(?:password|passwd|pass|secret|token|access_token|refresh_token|session_token|lock_token|challenge_token|rotate_url|api[_-]?key|apikey|client_secret|authorization|profile_key|cookie_key|org_root_key|org_key|private_key|proxy_pass|session_id|sessionid|cookie|set-cookie|dek|ork)["']?\s*[:=]\s*)(["'])(?!\[REDACTED\])(?:\\[\s\S]|(?!\2)[^\\])*\2/gi
const UNQUOTED_SECRET_KV_RE =
  /(\b(?:password|passwd|pass|secret|token|access_token|refresh_token|session_token|lock_token|challenge_token|rotate_url|api[_-]?key|apikey|client_secret|authorization|profile_key|cookie_key|org_root_key|org_key|private_key|proxy_pass|session_id|sessionid|cookie|set-cookie|dek|ork)\s*[:=]\s*)(?!\[REDACTED\])[^\s"'`,;)\]}]+/gi

/**
 * Scrub secrets, proxy credentials, and host-local filesystem paths from diagnostic strings.
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeDiagnosticText(raw) {
  if (raw === null || raw === undefined) return ''
  const str = typeof raw === 'string' ? raw : String(raw)
  if (!str) return ''
  let out = str.replace(QUOTED_SECRET_KV_RE, '$1$2[REDACTED]$2')
  out = out.replace(COOKIE_HEADER_RE, '$1=[REDACTED]')
  out = out.replace(AUTH_HEADER_RE, '$1=[REDACTED]')
  out = redactLogLine(out)
  out = out.replace(INLINE_URL_USERINFO_RE, '$1[REDACTED]@')
  out = out.replace(LOCAL_FILE_URI_RE, '<local-path>')
  out = out.replace(WIN_USER_PATH_RE, '<local-path>')
  out = out.replace(UNIX_HOME_PATH_RE, '<local-path>')
  out = out.replace(UNQUOTED_SECRET_KV_RE, '$1[REDACTED]')
  out = out.replace(SK_TOKEN_RE, '[REDACTED]')
  return out
}

function scrubDeep(value) {
  const base = redactAny(value)
  if (typeof base === 'string') return sanitizeDiagnosticText(base)
  if (Array.isArray(base)) return base.map(scrubDeep)
  if (base && typeof base === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(base)) {
      if (v === undefined) continue
      if (SENSITIVE_FIELD_NAME_RE.test(k)) {
        out[k] = '[REDACTED]'
        continue
      }
      if (/(path|file|dir|url|host|endpoint|auth)/i.test(k)) {
        if (typeof v === 'string') {
          out[k] = sanitizeDiagnosticText(v)
          continue
        }
      }
      out[k] = scrubDeep(v)
    }
    return out
  }
  return base
}

/**
 * Build a safe, shareable diagnostic summary without exposing tokens, cookies,
 * proxy credentials, or host filesystem paths.
 */
export function buildRedactedDiagnostics({
  overview = null,
  riskOverview = null,
  accounts = [],
  profilesCount = null,
  proxiesCount = null,
  progressStats = null,
  now = () => Date.now(),
} = {}) {
  const safeAccounts = Array.isArray(accounts) ? accounts : []
  const byPlatform = {}
  const byLoginState = {}
  let agentUsableCount = 0
  for (const acc of safeAccounts) {
    if (!acc || typeof acc !== 'object') continue
    const plat = String(acc.platform || 'unknown')
    const state = String(acc.loginState || 'unknown')
    byPlatform[plat] = (byPlatform[plat] || 0) + 1
    byLoginState[state] = (byLoginState[state] || 0) + 1
    if (acc.agent_usable === true) agentUsableCount += 1
  }

  const cfg = overview?.config && typeof overview.config === 'object' ? overview.config : {}
  const sidecar = overview?.sidecar && typeof overview.sidecar === 'object' ? overview.sidecar : {}
  const agent = overview?.agent && typeof overview.agent === 'object' ? overview.agent : {}
  const core = overview?.core && typeof overview.core === 'object' ? overview.core : {}
  const mcp = overview?.mcp && typeof overview.mcp === 'object' ? overview.mcp : {}
  const risk = riskOverview && typeof riskOverview === 'object' ? riskOverview : {}

  const payload = {
    generatedAt: new Date(now()).toISOString(),
    platform: process.platform,
    arch: process.arch,
    sidecar: {
      running: Boolean(sidecar.running),
      state: sidecar.state || null,
      version: sidecar.version || null,
      lastError: sidecar.lastError ? sanitizeDiagnosticText(sidecar.lastError) : null,
    },
    runtime: {
      agentInstalled: Boolean(agent.installed),
      agentSource: agent.source || null,
      agentProblem: agent.problem ? sanitizeDiagnosticText(agent.problem) : null,
      coreInstalled: Boolean(core.installed),
      coreSource: core.source || null,
      coreProblem: core.problem ? sanitizeDiagnosticText(core.problem) : null,
      mcpState: mcp.state || null,
      mcpLiveToolsCount: Number.isInteger(mcp.liveToolsCount) ? mcp.liveToolsCount : null,
      mcpExpectedToolsCount: Number.isInteger(mcp.expectedToolsCount) ? mcp.expectedToolsCount : null,
    },
    config: {
      autoStartSidecar: Boolean(cfg.autoStartSidecar),
      residentSessions: cfg.residentSessions !== false,
      sessionIdleSeconds: Number(cfg.sessionIdleSeconds ?? 1800) || 1800,
      maxLiveProfiles: Number(cfg.maxLiveProfiles ?? 4) || 4,
      publishUploadTimeoutSeconds: Number(cfg.publishUploadTimeoutSeconds ?? 600) || 600,
      backgroundWindowStrategy: cfg.backgroundWindowStrategy || 'auto',
      hasCustomAgentPath: Boolean(cfg.agentPath),
      hasCustomCorePath: Boolean(cfg.corePath),
      hasCustomGeoipPath: Boolean(cfg.geoipPath),
      teamConfigured: Boolean(overview?.team?.configuredServerUrl || overview?.team?.connected),
    },
    counts: {
      accountsTotal: safeAccounts.length,
      agentUsableAccounts: agentUsableCount,
      byPlatform,
      byLoginState,
      profilesTotal: typeof profilesCount === 'number' ? profilesCount : (overview?.profilesCount ?? null),
      proxiesTotal: typeof proxiesCount === 'number' ? proxiesCount : (overview?.proxiesCount ?? null),
      residentSessionsCount: Number(overview?.residentSessions?.count ?? 0) || 0,
    },
    risk: {
      activePreset: risk.activePreset || 'balanced',
      summary: risk.summary || overview?.riskSummary || {},
      openBreakersCount: Array.isArray(risk.activeBreakers) ? risk.activeBreakers.length : (risk.summary?.openBreakers ?? 0),
    },
    publishSummary: overview?.publishSummary || null,
    progress: progressStats || null,
  }

  return scrubDeep(payload)
}
