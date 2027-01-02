import {
  CHANNEL_UNAVAILABLE_CODE,
  SAFE_CHANNEL_MESSAGE,
  classifyChannelFailure,
  hasExplicitUserQuotaEvidence,
  hasUpstreamChannelQuotaEvidence,
  parseEmbeddedJson,
} from './channel-classifier.js'

export const QUOTA_EXCEEDED_CODE = 'quota-exceeded'
export const SAFE_QUOTA_MESSAGE = '当前操作需要更多额度，充值后即可继续使用 OmniMux。'
export const CLIENT_VERSION_TOO_OLD_CODE = 'client-version-too-old'

const VERSION_TOO_OLD_CODES = new Set([
  'client-version-too-old',
  'client_version_too_old',
  'cli_version_too_old',
])

function isVersionTooOldCode(value) {
  return typeof value === 'string' && VERSION_TOO_OLD_CODES.has(value.trim().toLowerCase())
}

function extractClientVersionRequirement(value) {
  let matched = false
  let minVersion
  const seen = new Set()
  const walkVer = (node, depth = 0) => {
    if (!node || depth > 6) return
    const cur = parseJson(node)
    if (!cur || typeof cur !== 'object') return
    if (seen.has(cur)) return
    seen.add(cur)
    if (isVersionTooOldCode(cur.code) || isVersionTooOldCode(cur.status) || isVersionTooOldCode(cur.status_code)) {
      matched = true
    }
    const candidateMin = cur.minVersion ?? cur.min_version ?? cur.minimumVersion ?? cur.minimum_version
    if (typeof candidateMin === 'string' && candidateMin.trim() && !minVersion) {
      minVersion = candidateMin.trim()
    }
    for (const key of ['error', 'body', 'data', 'detail', 'details', 'cause']) {
      if (key in cur) walkVer(cur[key], depth + 1)
    }
  }
  walkVer(value)
  return { matched, minVersion }
}

const QUOTA_PATTERNS = [
  /insufficient[\s_-]+(?:user[\s_-]+)?(?:quota|balance|credits?)/i,
  /(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)/i,
  /exceeded[\s_-]+current[\s_-]+quota/i,
  /(?:balance|credits?)[\s_-]+(?:exhausted|depleted)/i,
  /预扣费额度失败/,
]
const AUTH_CODES = new Set(['needs-omnimux'])

function parseJson(value) {
  return typeof value === 'string' ? (parseEmbeddedJson(value) ?? value) : value
}

function walk(value, seen = new Set(), depth = 0) {
  if (depth > 6 || value == null) return []
  value = parseJson(value)
  if (typeof value === 'string') return [value]
  if (typeof value !== 'object') return [String(value)]
  if (seen.has(value)) return []
  seen.add(value)
  const record = /** @type {Record<string, unknown>} */ (value)
  const out = []
  for (const key of ['code', 'error', 'body', 'data', 'message', 'detail', 'details', 'cause', 'type', 'fail_reason', 'failure_reason']) {
    if (key in record) out.push(...walk(record[key], seen, depth + 1))
  }
  return out
}

export function hasQuotaEvidence(value) {
  if (hasExplicitUserQuotaEvidence(value)) return true
  if (hasUpstreamChannelQuotaEvidence(value)) return false
  const parsed = parseJson(value)
  const inspect = (entry, seen = new Set(), depth = 0) => {
    if (entry == null || depth > 6) return false
    const current = parseJson(entry)
    if (typeof current === 'string') return QUOTA_PATTERNS.some((pattern) => pattern.test(current))
    if (typeof current !== 'object') return false
    if (seen.has(current)) return false
    seen.add(current)
    if (current instanceof Error && QUOTA_PATTERNS.some((pattern) => pattern.test(current.message))) return true
    for (const [key, child] of Object.entries(current)) {
      if (key === 'reason' || key === 'prompt') continue
      if ((key === 'code' || key === 'error') && (child === 'QUOTA' || child === 'quota-exceeded' || child === 'insufficient_user_quota')) return true
      if (inspect(child, seen, depth + 1)) return true
    }
    return false
  }
  if (inspect(parsed)) return true
  return walk(parsed).some((part) => QUOTA_PATTERNS.some((pattern) => pattern.test(part)))
}

function safeMessage(value) {
  const parts = walk(value).filter((part) => part && !/(sk-|token|prompt|access_token|api[_ -]?key)/i.test(part))
  return parts.join('; ')
}

function causeStatus(value, seen = new Set(), depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6 || seen.has(value)) return undefined
  seen.add(value)
  return Number(value.status) || causeStatus(value.cause, seen, depth + 1) || causeStatus(value.error, seen, depth + 1)
}

function hasChannelUnavailableError(value, seen = new Set(), depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6 || seen.has(value)) return false
  seen.add(value)
  if (value instanceof Error && /** @type {Error & { code?: unknown }} */ (value).code === CHANNEL_UNAVAILABLE_CODE) {
    return true
  }
  const rec = /** @type {{ cause?: unknown, error?: unknown }} */ (value)
  return hasChannelUnavailableError(rec.cause, seen, depth + 1) || hasChannelUnavailableError(rec.error, seen, depth + 1)
}

export function classifyQuotaFailure({ status, body, data, error, cause, message, reason, code } = {}) {
  const numericStatus = Number(status) || causeStatus(error) || causeStatus(cause) || undefined
  const combined = { status: numericStatus, body, data, error, cause, message, reason, code }
  const versionInfo = extractClientVersionRequirement(combined)
  if (numericStatus === 426 || versionInfo.matched) {
    const versionNote = versionInfo.minVersion ? `（最低要求 ${versionInfo.minVersion}）` : ''
    return {
      kind: CLIENT_VERSION_TOO_OLD_CODE,
      code: CLIENT_VERSION_TOO_OLD_CODE,
      message: `当前 OmniMux 客户端版本过旧${versionNote}，请升级后再试。`,
      ...(versionInfo.minVersion ? { minVersion: versionInfo.minVersion } : {}),
      ...(numericStatus ? { status: numericStatus } : {}),
      retryable: false,
    }
  }
  const explicitUserQuota = hasExplicitUserQuotaEvidence(combined)
  const upstreamChannelQuota = !explicitUserQuota && (
    hasUpstreamChannelQuotaEvidence(combined, { status: numericStatus })
    || hasChannelUnavailableError(combined)
  )
  const quota = !upstreamChannelQuota && (numericStatus === 402 || hasQuotaEvidence(combined))
  const auth = numericStatus === 401
  if (auth) return { kind: 'needs-omnimux', code: 'needs-omnimux', message: '请先登录 OmniMux。', ...(numericStatus ? { status: numericStatus } : {}), retryable: false }
  if (!quota && walk(combined).some((part) => AUTH_CODES.has(part))) return { kind: 'needs-omnimux', code: 'needs-omnimux', message: '请先登录 OmniMux。', ...(numericStatus ? { status: numericStatus } : {}), retryable: false }
  if (quota) return { kind: 'quota-exceeded', code: QUOTA_EXCEEDED_CODE, message: SAFE_QUOTA_MESSAGE, ...(numericStatus ? { status: numericStatus } : {}), retryable: false }
  if (upstreamChannelQuota) {
    return {
      kind: 'channel-unavailable',
      code: CHANNEL_UNAVAILABLE_CODE,
      message: SAFE_CHANNEL_MESSAGE,
      userMessage: SAFE_CHANNEL_MESSAGE,
      retryable: true,
      hideFromPicker: true,
      ...(numericStatus ? { status: numericStatus } : {}),
    }
  }
  const channel = classifyChannelFailure(combined)
  if (channel) return { ...channel, ...(numericStatus ? { status: numericStatus } : {}) }
  return { kind: 'other', code: typeof error?.code === 'string' ? error.code : 'omnimux-request-failed', message: safeMessage(message || error) || '请求失败。', ...(numericStatus ? { status: numericStatus } : {}), retryable: false }
}
