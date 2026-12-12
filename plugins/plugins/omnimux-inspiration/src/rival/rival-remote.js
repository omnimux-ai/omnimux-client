/**
 * The module's only outbound path.
 *
 * Cost contract: one refresh cycle calls the cloud exactly twice — `user` once
 * and `posts` once — and this module is where that becomes enforceable rather
 * than aspirational. It deliberately does NOT go through the import pipeline's
 * `createSocialFetcher`, which carries a free public fallback: a fallback that
 * fires makes the number of outbound requests depend on runtime conditions, and
 * this module's whole budget story ("2 calls per account per cycle") relies on
 * that number being fixed.
 *
 * A `createCostGuard` wraps the tool so the *third* call in one cycle throws
 * instead of quietly spending more quota, and the same counter the guard uses is
 * reported back to the caller (`calls_used`) so the budget ledger and the guard
 * are two independent records of the same fact.
 *
 * Error classification: `needs-omnimux` / `quota-exceeded` are the hub's own
 * gates and are re-thrown as codes the HTTP layer forwards verbatim; anything
 * else is a cloud failure. The hub's code travels on `err.code` for an
 * `OmnimuxError` and sometimes only inside the message, so both are inspected.
 */

import { mapRivalPosts, mapRivalUser, isEmptyPayload, isNoContentSentinel, isPlainObject, isEmptyValue, asNumber, asText, normalizeRivalPost, pickCoverUrl } from './rival-parsers.js'
import {
  CLOUD_CAPABILITY_POSTS,
  CLOUD_CAPABILITY_USER,
  CLOUD_RIVAL_PLATFORMS,
  LIMIT_CALLS_PER_ACCOUNT_CYCLE,
  RIVAL_ERROR_CODES,
  RIVAL_PLATFORMS,
} from './constants.js'

/** Tool name of the hub's social-data seam. */
export const SOCIAL_DATA_TOOL = 'omnimux_social_data'

/** Message the module raises when the seam is missing. */
export const TOOL_MISSING_MESSAGE = 'OmniMux 社媒解析工具 (omnimux_social_data) 未就绪，请检查 omnimux 插件是否加载'

/** Whether a thrown value is one of the hub's own account/quota gates. */
const HUB_GATE_CODES = new Set([RIVAL_ERROR_CODES.NEEDS_OMNIMUX, RIVAL_ERROR_CODES.QUOTA_EXCEEDED, 'omnimux-unconfigured'])

/**
 * Explicit business failures can accompany an otherwise successful tool call.
 * Inspect only the bounded envelope layers the mappers unwrap, never post rows
 * or arbitrary nested data, and never include upstream text in our message.
 * @param {unknown} value
 * @returns {boolean}
 */
function hasPayloadFailure(value) {
  if (!isPlainObject(value)) return false
  const hasError = value.error !== false && value.error !== 0 && !isEmptyValue(value.error)
  const failedStatus = [value.code, value.status, value.status_code].some((status) => {
    const code = asNumber(status)
    if (code !== null && (code < 0 || code >= 400)) return true
    return typeof status === 'string'
      && (/^(?:error|failed|failure|denied|forbidden|unauthorized)$/i.test(status.trim()) || HUB_GATE_CODES.has(status))
  })
  return value.success === false || value.ok === false || hasError || failedStatus
}

/** @param {unknown} value @param {number} [depth] */
function findPayloadFailure(value, depth = 0) {
  if (!isPlainObject(value)) return null
  if (hasPayloadFailure(value)) return value
  if (depth >= 3) return null
  for (const key of ['data', 'result', 'user', 'channel', 'author']) {
    const failure = findPayloadFailure(value[key], depth + 1)
    if (failure) return failure
  }
  return null
}

/** Inspect only the three fixed containers added for the TikTok user answer. */
function findTikTokUserFailure(data) {
  const wrapper = isPlainObject(data) ? data.userInfo : null
  if (!isPlainObject(wrapper)) return null
  return [wrapper, wrapper.user, wrapper.stats].find((layer) => hasPayloadFailure(layer) || hasTikTokUserCodeFailure(layer)) || null
}

/** The new TikTok containers allow only 0/2xx finite numeric business codes. */
function hasTikTokUserCodeFailure(value) {
  if (!isPlainObject(value)) return false
  if (value.status === false) return true
  return [value.code, value.status, value.status_code].some((status) => {
    const text = typeof status === 'string' ? status.trim() : ''
    const numeric = typeof status === 'number' ? status
      : (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : NaN)
    return Number.isFinite(numeric) && numeric !== 0 && (numeric < 200 || numeric >= 300)
  })
}

export class RivalRemoteError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ callsUsed?: number, cause?: unknown }} [meta]
   */
  constructor(code, message, meta = {}) {
    super(message)
    this.name = 'RivalRemoteError'
    this.code = code
    this.calls_used = typeof meta.callsUsed === 'number' ? meta.callsUsed : 0
    this.cause = meta.cause
  }
}

/**
 * Classify a thrown cloud error into one of the module's codes.
 *
 * The hub signals these as `err.code`, as a `{ code }` field inside the error
 * object, or only in a message such as `[quota-exceeded] ...`; all three are
 * read, because misclassifying the account gate as a generic cloud failure would
 * burn the retry budget on a request that can never succeed.
 * @param {unknown} err
 * @returns {string}
 */
export function classifyRemoteError(err) {
  const candidates = []
  if (err && typeof err === 'object') {
    const record = /** @type {Record<string, any>} */ (err)
    if (typeof record.code === 'string') candidates.push(record.code)
    if (typeof record.error === 'string') candidates.push(record.error)
    if (record.body && typeof record.body === 'object' && typeof record.body.error === 'string') {
      candidates.push(record.body.error)
    }
    if (typeof record.status === 'number') {
      if (record.status === 401) candidates.push(RIVAL_ERROR_CODES.NEEDS_OMNIMUX)
      if (record.status === 402) candidates.push(RIVAL_ERROR_CODES.QUOTA_EXCEEDED)
    }
    if (typeof record.message === 'string') candidates.push(record.message)
    if (typeof record.detail === 'string') candidates.push(record.detail)
  } else if (typeof err === 'string') {
    candidates.push(err)
  }
  for (const candidate of candidates) {
    const text = String(candidate)
    if (text.includes(RIVAL_ERROR_CODES.QUOTA_EXCEEDED)) return RIVAL_ERROR_CODES.QUOTA_EXCEEDED
    if (text.includes(RIVAL_ERROR_CODES.NEEDS_OMNIMUX) || text.includes('请先登录 OmniMux') || text.includes('需要登录 OmniMux')) {
      return RIVAL_ERROR_CODES.NEEDS_OMNIMUX
    }
    if (text.includes(TOOL_MISSING_MESSAGE) || text.includes(`${SOCIAL_DATA_TOOL} 未就绪`)) {
      return RIVAL_ERROR_CODES.CLOUD_ERROR
    }
  }
  return RIVAL_ERROR_CODES.CLOUD_ERROR
}

/**
 * Wrap one refresh cycle's cloud calls in a hard counter.
 *
 * @param {{ limit?: number, onViolation?: (info: { calls: number }) => void }} [opts]
 * @returns {{ wrap: (execute: (args: Record<string, any>) => Promise<any>) => (args: Record<string, any>) => Promise<any>, calls: () => number, reset: () => void }}
 */
export function createCostGuard(opts = {}) {
  const limit = typeof opts.limit === 'number' ? opts.limit : LIMIT_CALLS_PER_ACCOUNT_CYCLE
  let calls = 0
  return {
    wrap(execute) {
      return async (args) => {
        calls += 1
        if (calls > limit) {
          if (typeof opts.onViolation === 'function') opts.onViolation({ calls })
          throw new RivalRemoteError(
            RIVAL_ERROR_CODES.CLOUD_ERROR,
            `COST CONTRACT VIOLATION: 单账号单次刷新最多 ${limit} 次云端调用，已发出第 ${calls} 次`,
            { callsUsed: calls },
          )
        }
        return execute(args)
      }
    },
    calls: () => calls,
    reset() {
      calls = 0
    },
  }
}

function toSocialPlatformSlug(platform) {
  const slug = typeof platform === 'string' ? platform.trim().toLowerCase() : ''
  if (slug === 'xiaohongshu') return 'xhs'
  if (slug === 'twitter') return 'x'
  return slug
}

function mapSocialFailure(res, err) {
  const candidates = [
    res?.status,
    res?.reasonCode,
    res?.code,
    err?.reasonCode,
    err?.code,
  ]
  for (const raw of candidates) {
    const code = typeof raw === 'string' ? raw.trim() : ''
    if (!code) continue
    if (code === 'needs_human_auth' || code === 'needs-human-auth') return RIVAL_ERROR_CODES.SOCIAL_NEEDS_AUTH
    if (
      code === 'runtime_unavailable'
      || code === 'social_runtime_unavailable'
      || code === 'cdp_unavailable'
      || code === 'runtime-unavailable'
      || code === 'core-not-installed'
      || code === 'agent-not-installed'
      || code.startsWith('sidecar-')
    ) {
      return RIVAL_ERROR_CODES.SOCIAL_RUNTIME_UNAVAILABLE
    }
    if (code === 'skipped_risk' || code === 'circuit-open' || code === 'risk-blocked') {
      return RIVAL_ERROR_CODES.SOCIAL_RISK_BLOCKED
    }
    if (code === 'platform-unsupported') return RIVAL_ERROR_CODES.PLATFORM_UNSUPPORTED
    if (code === 'no_analytics_payload') return RIVAL_ERROR_CODES.NO_CONTENT
  }
  return RIVAL_ERROR_CODES.CLOUD_ERROR
}

function normalizeSocialPostRow(row, platform) {
  if (!isPlainObject(row)) return null
  const flatRow = {
    ...row,
    ...(isPlainObject(row.stats) ? row.stats : {}),
  }
  const normalized = normalizeRivalPost(flatRow, { platform })
  if (!normalized) return null
  delete normalized.field_probe
  if (Array.isArray(row.images)) {
    const images = row.images.map((u) => pickCoverUrl({ cover_url: u })).filter(Boolean)
    if (images.length > 0) normalized.images = images
  }
  return normalized
}

/**
 * @param {{ resolveSocialData?: () => { fetch?: (args: Record<string, any>, exec?: { signal?: AbortSignal }) => Promise<any> } | undefined, resolveSocialOps?: () => { collectProfile?: Function, getDataCollectionCapabilities?: Function } | undefined, now?: () => number, limitCallsPerCycle?: number, logger?: { warn?: Function } }} [opts]
 */
export function createRivalRemote(opts = {}) {
  const resolveSocialData = typeof opts.resolveSocialData === 'function' ? opts.resolveSocialData : () => undefined
  const resolveSocialOps = typeof opts.resolveSocialOps === 'function' ? opts.resolveSocialOps : () => undefined
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now()
  const limit = typeof opts.limitCallsPerCycle === 'number' ? opts.limitCallsPerCycle : LIMIT_CALLS_PER_ACCOUNT_CYCLE

  function resolveActiveSocialOps() {
    const svc = resolveSocialOps()
    return svc && typeof svc.collectProfile === 'function' ? svc : undefined
  }

  function isLocalSocialActive() {
    return Boolean(resolveActiveSocialOps())
  }

  function supportsPlatform(platform) {
    const slug = typeof platform === 'string' ? platform.trim().toLowerCase() : ''
    if (!slug) return false
    const socialOps = resolveActiveSocialOps()
    if (!socialOps) return CLOUD_RIVAL_PLATFORMS.includes(slug)
    if (typeof socialOps.getDataCollectionCapabilities === 'function') {
      let caps = null
      try {
        caps = socialOps.getDataCollectionCapabilities()
      } catch (err) {
        opts.logger?.warn?.('omnimux-inspiration: rival-remote capabilities warning', {
          error: err instanceof Error ? err.message : String(err),
        })
        caps = null
      }
      if (caps && typeof caps.then !== 'function' && Array.isArray(caps.platforms)) {
        const socialSlug = toSocialPlatformSlug(slug)
        return caps.platforms.includes(slug) || caps.platforms.includes(socialSlug)
      }
    }
    return RIVAL_PLATFORMS.includes(slug)
  }

  function supportedPlatforms() {
    return RIVAL_PLATFORMS.filter((platform) => supportsPlatform(platform))
  }

  function collectionSource() {
    return isLocalSocialActive() ? 'omnimux-social' : 'cloud'
  }

  /**
   * Resolve the hub seam, or throw the actionable "tool not ready" error.
   */
  function resolveSeam() {
    const seam = resolveSocialData()
    if (!seam || typeof seam.fetch !== 'function') {
      throw new RivalRemoteError(RIVAL_ERROR_CODES.CLOUD_ERROR, TOOL_MISSING_MESSAGE)
    }
    return seam
  }

  return {
    /** @type {string} */
    toolName: SOCIAL_DATA_TOOL,
    isLocalSocialActive,
    supportsPlatform,
    supportedPlatforms,
    collectionSource,

    /**
     * Create the per-cycle budget of cloud calls. The caller owns its lifetime:
     * one guard per account per refresh, never shared across accounts.
     */
    createCycle(cycleOpts = {}) {
      const socialOps = resolveActiveSocialOps()
      if (socialOps) {
        const cycleAccount = isPlainObject(cycleOpts.account) ? cycleOpts.account : null
        let sharedPromise = null
        const loadOnce = ({ platform, value, handle, profileUrl }) => {
          if (!sharedPromise) {
            sharedPromise = (async () => {
              let res
              try {
                res = await socialOps.collectProfile({
                  platform: toSocialPlatformSlug(platform),
                  handle: asText(handle) || asText(cycleAccount?.handle) || undefined,
                  externalId: asText(value) || asText(cycleAccount?.external_id) || undefined,
                  profileUrl: asText(profileUrl) || asText(cycleAccount?.profile_url) || undefined,
                  limit: 20,
                  maxScrolls: 2,
                  headless: true,
                  autoClose: 'pool',
                })
              } catch (err) {
                throw new RivalRemoteError(
                  mapSocialFailure(null, err),
                  err instanceof Error && err.message ? err.message : '社媒运营浏览器采集失败',
                  { callsUsed: 0, cause: err },
                )
              }
              if (!res || res.ok !== true) {
                throw new RivalRemoteError(
                  mapSocialFailure(res, null),
                  asText(res?.message) || '社媒运营浏览器采集失败',
                  { callsUsed: 0 },
                )
              }
              return res
            })()
          }
          return sharedPromise
        }
        return {
          calls: () => 0,
          async fetchUser({ platform, value, handle, profileUrl }) {
            const res = await loadOnce({ platform, value, handle, profileUrl })
            const rawProfile = isPlainObject(res.profile) ? res.profile : {}
            const profile = {
              nickname: asText(rawProfile.nickname),
              avatar_url: pickCoverUrl({ cover_url: rawProfile.avatar_url }),
              bio: asText(rawProfile.bio),
              followers: asNumber(rawProfile.followers),
              posts_count: asNumber(rawProfile.posts_count),
              external_id_canonical: asText(rawProfile.external_id_canonical) || null,
            }
            const hasProfileData = [profile.nickname, profile.avatar_url, profile.bio, profile.external_id_canonical]
              .some(Boolean)
              || profile.followers !== null
              || profile.posts_count !== null
            const hasPosts = Array.isArray(res.posts) && res.posts.length > 0
            if (!hasProfileData && !hasPosts) {
              return {
                status: 'empty',
                profile: null,
                field_probe: {},
                raw: { platform, source: res.source || 'omnimux_social' },
              }
            }
            return {
              status: 'ok',
              profile,
              field_probe: { source: res.source || 'omnimux_social' },
            }
          },
          async fetchPosts({ platform, value, handle, profileUrl }) {
            const res = await loadOnce({ platform, value, handle, profileUrl })
            const rawPosts = Array.isArray(res.posts) ? res.posts : []
            const rows = rawPosts.map((row) => normalizeSocialPostRow(row, platform)).filter(Boolean)
            return {
              status: 'ok',
              rows,
              field_probe: { source: res.source || 'omnimux_social' },
            }
          },
        }
      }

      const guard = createCostGuard({
        limit,
        onViolation: cycleOpts.onViolation,
      })
      const seam = resolveSeam()
      const execute = guard.wrap((args) => seam.fetch(args))
      return {
        calls: guard.calls,
        /**
         * `user` call — 1 of the 2.
         * @param {{ platform: string, value: string }} args
         */
        async fetchUser({ platform, value }) {
          const raw = await execute({ platform, capability: CLOUD_CAPABILITY_USER, id: value })
          const failure = findPayloadFailure(raw)
            || (platform === 'tiktok' ? findTikTokUserFailure(raw?.data) : null)
          if (failure) {
            throw new RivalRemoteError(classifyRemoteError(failure), '云端返回账号资料采集失败，请稍后重试', { callsUsed: guard.calls() })
          }
          const data = raw && typeof raw === 'object' ? raw.data : undefined
          if (isEmptyPayload(data)) {
            return {
              status: 'empty',
              profile: null,
              field_probe: {},
              raw: { platform, capability: CLOUD_CAPABILITY_USER, model: raw?.model, field: raw?.field, value: raw?.value },
            }
          }
          const mapped = mapRivalUser(data, { platform })
          if (!mapped.recognized) {
            throw new RivalRemoteError(RIVAL_ERROR_CODES.CLOUD_ERROR, '云端账号资料格式无法识别，请稍后重试', { callsUsed: guard.calls() })
          }
          return { status: 'ok', profile: mapped.profile, field_probe: mapped.field_probe }
        },
        /**
         * `posts` call — 2 of the 2.
         *
         * The posts answer is the one place where "the cloud has nothing" and
         * "the account has nothing" arrive in the same shape, and they must not
         * be collapsed: an empty *list* is a successful refresh with no new rows
         * (the account may simply be new), while the sentinel is the cloud
         * reporting no content at all. Only the second is a `no-content`
         * failure — treating the first as one would back off, then terminal-error
         * a perfectly healthy new account. See `isNoContentSentinel`.
         * @param {{ platform: string, value: string }} args
         */
        async fetchPosts({ platform, value }) {
          const raw = await execute({ platform, capability: CLOUD_CAPABILITY_POSTS, id: value })
          const failure = findPayloadFailure(raw)
          if (failure) {
            throw new RivalRemoteError(classifyRemoteError(failure), '云端返回作品采集失败，请稍后重试', { callsUsed: guard.calls() })
          }
          const data = raw && typeof raw === 'object' ? raw.data : undefined
          if (data == null || isNoContentSentinel(data)) {
            return {
              status: 'no-content',
              rows: [],
              field_probe: {},
              raw: { platform, capability: CLOUD_CAPABILITY_POSTS, model: raw?.model, field: raw?.field, value: raw?.value },
            }
          }
          const mapped = mapRivalPosts(data, { platform })
          if (!mapped.recognized) {
            throw new RivalRemoteError(RIVAL_ERROR_CODES.CLOUD_ERROR, '云端作品数据格式无法识别，请稍后重试', { callsUsed: guard.calls() })
          }
          if (mapped.source_count > 0 && mapped.rows.length === 0) {
            throw new RivalRemoteError(RIVAL_ERROR_CODES.CLOUD_ERROR, '云端作品列表未包含有效作品，请稍后重试', { callsUsed: guard.calls() })
          }
          return { status: 'ok', rows: mapped.rows, field_probe: mapped.field_probe }
        },
      }
    },

    /** Exposed for tests and for the `field_probe` provenance note. */
    classifyError: classifyRemoteError,
    now,
  }
}

/**
 * Whether an error means the module must stop refreshing this account until the
 * user acts (the unverified-identity terminal state).
 * @param {unknown} err
 * @returns {boolean}
 */
export function isIdentityUnverified(err) {
  if (err instanceof RivalRemoteError) return err.code === RIVAL_ERROR_CODES.IDENTITY_UNVERIFIED
  const code = err && typeof err === 'object' ? /** @type {any} */ (err).code : undefined
  return code === RIVAL_ERROR_CODES.IDENTITY_UNVERIFIED
}
