export const CHANNEL_UNAVAILABLE_CODE = 'CHANNEL_UNAVAILABLE'
export const SAFE_CHANNEL_MESSAGE = '该模型当前不可用，请换一个试试'

const CHANNEL_PATTERNS = [
  /无可用渠道/,
  /可用渠道不存在/,
  /get_channel_failed/i,
  /\(distributor\)/,
  /分组\s+\S+\s+下模型/,
]

/**
 * A routing plan may still succeed on its *next* group when the current group is
 * empty, forbidden for this key, or does not serve the requested model. These
 * wordings never justify blind retries on an unplanned request, so they stay out
 * of `CHANNEL_PATTERNS` and are only consulted by callers that hold a plan.
 */
const GROUP_SWITCH_PATTERNS = [
  ...CHANNEL_PATTERNS,
  /无权访问.*分组/,
  /model[_\s-]*not[_\s-]*found/i,
]

const ERROR_FIELDS = ['code', 'error', 'body', 'data', 'message', 'detail', 'details', 'cause', 'type', 'fail_reason', 'failure_reason']

const EXPLICIT_USER_QUOTA_CODES = new Set(['QUOTA', 'quota-exceeded', 'insufficient_user_quota'])
const EXPLICIT_USER_QUOTA_TEXT_RE = /预扣费额度失败|用户额度不足|insufficient[\s_-]+user[\s_-]+(?:quota|balance|credits?)/i

const GATEWAY_OR_GENERIC_ERROR_TYPES = new Set([
  'new_api_error',
  'one_api_error',
  'rix_api_error',
  'omnimux_error',
  'invalid_request_error',
  'authentication_error',
  'permission_error',
  'rate_limit_error',
  'billing_error',
  'quota_error',
  'insufficient_quota_error',
  'insufficient_balance_error',
  'payment_required_error',
  'user_quota_error',
  'quota_exceeded_error',
  'api_error',
  'server_error',
  'tokens_error',
  'token_error',
  'internal_error',
  'internal_server_error',
  'service_unavailable_error',
  'bad_request_error',
  'not_found_error',
  'timeout_error',
  'validation_error',
  'conflict_error',
  'unknown_error',
])

const NON_VENDOR_TYPE_FRAGMENT_RE = /(?:^|[_-])(?:user|wallet|credits?|quota|balance|account|billing|payment|omnimux|new[_-]?api|one[_-]?api|rix[_-]?api|file[_-]?download|invalid|auth|authentication|permission|rate[_-]?limit|request|server|internal|timeout|conflict|not[_-]?found|bad[_-]?request|service[_-]?unavailable|validation|unknown|tokens?|moderation|policy|content|safety|media)(?:[_-]|$)/i

const UPSTREAM_CHANNEL_ORIGIN_CODES = new Set([
  'upstream_error',
  'channel_error',
  'provider_error',
  'vendor_error',
  'bad_response_status_code',
  'do_request_failed',
  'channel_quota_exceeded',
  'upstream_quota_exceeded',
  'upstream_insufficient_balance',
  'provider_insufficient_balance',
  'accountoverdueerror',
  'arrearage',
])

const GENERIC_BALANCE_OR_QUOTA_RE = /insufficient[\s_-]+(?:quota|balance|credits?)|(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)|exceeded[\s_-]+current[\s_-]+quota|(?:balance|credits?)[\s_-]+(?:exhausted|depleted)|(?:arrears|arrearage|accountoverdueerror|欠费|余额不足|额度不足|额度耗尽)/i
const UPSTREAM_ORIGIN_TEXT_RE = /\[token_id=\d+\]|bad response status code\s+\d+|\b(?:AccountOverdueError|Arrearage)\b|(?:(?:upstream|provider|vendor|channel|relay)[\s:_-]+|(?:上游|渠道)[\s:_-]*).*?(?:insufficient[\s_-]+(?:quota|balance|credits?)|(?:quota|balance|credits?)[\s_-]+(?:exceeded|exhausted|depleted)|欠费|余额不足|额度不足|额度耗尽)/i

/**
 * Extract an embedded JSON object or array from a diagnostic string, tolerating
 * leading prefixes (e.g. `[omnimux:ADAPTER_FAILED] ...: {...}`, `[402] {...}`)
 * and trailing diagnostic suffixes (e.g. `{...} (request id: 123)`).
 * @param {unknown} value
 * @returns {unknown}
 */
export function parseEmbeddedJson(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  if (text[0] === '{' || text[0] === '[') {
    try { return JSON.parse(text) } catch { /* scan embedded object candidates below */ }
  }
  let attempts = 0
  let start = text.indexOf('{')
  while (start !== -1 && attempts < 16) {
    attempts += 1
    let depth = 0
    let inString = false
    let escaped = false
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i]
      if (inString) {
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === '"') {
          inString = false
        }
        continue
      }
      if (ch === '"') {
        inString = true
      } else if (ch === '{') {
        depth += 1
      } else if (ch === '}') {
        depth -= 1
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1))
          } catch {
            break
          }
        }
      }
    }
    start = text.indexOf('{', start + 1)
  }
  return null
}

function isUpstreamVendorErrorType(value) {
  if (typeof value !== 'string') return false
  const normalized = value.trim().toLowerCase()
  if (!normalized || GATEWAY_OR_GENERIC_ERROR_TYPES.has(normalized)) return false
  if (/^(?:upstream|provider|vendor|channel|relay|shell_api)(?:[._-].+)?$/.test(normalized)) return true
  if (!/^[a-z0-9][a-z0-9_-]*_error$/.test(normalized)) return false
  return !NON_VENDOR_TYPE_FRAGMENT_RE.test(normalized)
}

function extractStatus(value, seen = new Set(), depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6 || seen.has(value)) return undefined
  seen.add(value)
  const rec = /** @type {{ status?: unknown, cause?: unknown, error?: unknown }} */ (value)
  return Number(rec.status) || extractStatus(rec.cause, seen, depth + 1) || extractStatus(rec.error, seen, depth + 1)
}

function collectQuotaOriginSignals(value) {
  const signals = { explicitUserQuota: false, upstreamOrigin: false, balanceOrQuota: false }
  const seen = new Set()

  function inspect(entry, depth = 0) {
    if (entry == null || depth > 8) return
    if (typeof entry === 'string') {
      if (EXPLICIT_USER_QUOTA_CODES.has(entry.trim())) signals.explicitUserQuota = true
      if (EXPLICIT_USER_QUOTA_TEXT_RE.test(entry)) signals.explicitUserQuota = true
      if (UPSTREAM_ORIGIN_TEXT_RE.test(entry)) signals.upstreamOrigin = true
      if (GENERIC_BALANCE_OR_QUOTA_RE.test(entry)) signals.balanceOrQuota = true
      const parsed = parseEmbeddedJson(entry)
      if (parsed) inspect(parsed, depth + 1)
      return
    }
    if (typeof entry !== 'object' || seen.has(entry)) return
    seen.add(entry)
    if (Array.isArray(entry)) {
      for (const item of entry) inspect(item, depth + 1)
      return
    }
    if (entry instanceof Error) {
      if (EXPLICIT_USER_QUOTA_TEXT_RE.test(entry.message)) signals.explicitUserQuota = true
      if (UPSTREAM_ORIGIN_TEXT_RE.test(entry.message)) signals.upstreamOrigin = true
      if (GENERIC_BALANCE_OR_QUOTA_RE.test(entry.message)) signals.balanceOrQuota = true
    }
    const rec = /** @type {Record<string, unknown>} */ (entry)
    if (isUpstreamVendorErrorType(rec.type)) signals.upstreamOrigin = true
    if (typeof rec.code === 'string') {
      const code = rec.code.trim()
      if (EXPLICIT_USER_QUOTA_CODES.has(code)) signals.explicitUserQuota = true
      if (UPSTREAM_CHANNEL_ORIGIN_CODES.has(code.toLowerCase())) signals.upstreamOrigin = true
    }
    for (const key of ERROR_FIELDS) {
      if (!(key in rec)) continue
      const child = rec[key]
      if ((key === 'code' || key === 'error') && typeof child === 'string') {
        if (EXPLICIT_USER_QUOTA_CODES.has(child.trim())) signals.explicitUserQuota = true
      }
      inspect(child, depth + 1)
    }
  }

  inspect(value)
  return signals
}

/**
 * Whether an error carries explicit OmniMux user quota markers (which must
 * never be downgraded to upstream channel unavailability).
 * @param {unknown} value
 * @returns {boolean}
 */
export function hasExplicitUserQuotaEvidence(value) {
  return collectQuotaOriginSignals(value).explicitUserQuota
}

/**
 * Whether an error represents an upstream provider channel's own balance /
 * quota exhaustion rather than the signed-in OmniMux user's account balance.
 * @param {unknown} value
 * @param {{ status?: number }} [options]
 * @returns {boolean}
 */
export function hasUpstreamChannelQuotaEvidence(value, { status } = {}) {
  const signals = collectQuotaOriginSignals(value)
  if (signals.explicitUserQuota || !signals.upstreamOrigin) return false
  const effectiveStatus = Number(status) || extractStatus(value) || undefined
  return effectiveStatus === 402 || signals.balanceOrQuota
}

/**
 * Walk an error envelope for wording evidence. Never infers routing failure from
 * HTTP status alone.
 * @param {unknown} value
 * @param {RegExp[]} patterns
 * @param {Set<unknown>} [seen]
 * @param {number} [depth]
 * @returns {boolean}
 */
function matchesEvidence(value, patterns, seen = new Set(), depth = 0) {
  if (value == null || depth > 8) return false
  if (typeof value === 'string') {
    if (value === CHANNEL_UNAVAILABLE_CODE || patterns.some((pattern) => pattern.test(value))) return true
    const parsed = parseEmbeddedJson(value)
    return parsed ? matchesEvidence(parsed, patterns, seen, depth + 1) : false
  }
  if (typeof value !== 'object' || seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) return value.some((entry) => matchesEvidence(entry, patterns, seen, depth + 1))
  return ERROR_FIELDS.some((key) => matchesEvidence(value[key], patterns, seen, depth + 1))
}

/**
 * Inspect only error envelopes for an empty-channel-set or upstream channel
 * balance exhaustion failure.
 * @param {unknown} value
 * @returns {boolean}
 */
export function hasChannelEvidence(value) {
  return matchesEvidence(value, CHANNEL_PATTERNS) || hasUpstreamChannelQuotaEvidence(value)
}

/**
 * Evidence that another channel group of a routing plan may still serve the
 * request: empty channel set, upstream channel balance exhaustion, a group this
 * key cannot access, or a model this group does not serve. Still never inferred
 * from HTTP status alone.
 * @param {unknown} value
 * @returns {boolean}
 */
export function hasGroupFailoverEvidence(value) {
  return matchesEvidence(value, GROUP_SWITCH_PATTERNS) || hasUpstreamChannelQuotaEvidence(value)
}

/**
 * Classify a gateway routing empty-set without retaining raw provider diagnostics.
 * @param {unknown} failure
 * @returns {{ kind: 'channel-unavailable', code: string, message: string, userMessage: string, retryable: boolean, hideFromPicker: boolean } | null}
 */
export function classifyChannelFailure(failure) {
  if (!hasChannelEvidence(failure)) return null
  return {
    kind: 'channel-unavailable',
    code: CHANNEL_UNAVAILABLE_CODE,
    message: SAFE_CHANNEL_MESSAGE,
    userMessage: SAFE_CHANNEL_MESSAGE,
    retryable: true,
    hideFromPicker: true,
  }
}
