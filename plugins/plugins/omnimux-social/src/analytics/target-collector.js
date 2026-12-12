import { isIP } from 'node:net'
import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { SUPPORTED_PLATFORMS } from '../constants.js'
import { SocialError } from '../errors.js'
import { ANTI_BOT_CHALLENGE_SELECTOR, detectHumanAuthChallenge, sleep } from '../publish/adapters/common.js'
import { redactLogLine, sanitizeSafeHttpUrl } from '../redact.js'
import { resolveExitKey } from '../risk/controller.js'
import { computeProxySignature, resolveTransport, shouldFallbackToBrowser } from './transport-matrix.js'
import { cleanHandleSegment, parseHumanCount, waitForPageNavigationReady } from './collectors/common.js'
import { parseDouyinPayloads } from './collectors/douyin.js'
import { parseInstagramPayloads } from './collectors/instagram.js'
import { parseTikTokPayloads } from './collectors/tiktok.js'
import { parseXPayloads } from './collectors/x.js'
import { parseXhsPayloads } from './collectors/xhs.js'
import { parseYouTubePayloads } from './collectors/youtube.js'

const TARGET_DATA_PLATFORMS = Object.freeze([
  'tiktok',
  'x',
  'youtube',
  'instagram',
  'douyin',
  'xhs',
])
const TARGET_PLATFORM_SET = new Set(TARGET_DATA_PLATFORMS)
const PLATFORM_SET = new Set(SUPPORTED_PLATFORMS)
const COLLECTOR_PROFILE_TAG = 'omnimux-data-collector'
const COLLECTOR_PROFILE_NAME = 'OmniMux 数据采集'

const PLATFORM_HOST_ALLOWLIST = Object.freeze({
  tiktok: Object.freeze(['tiktok.com']),
  x: Object.freeze(['x.com', 'twitter.com']),
  youtube: Object.freeze(['youtube.com', 'youtu.be']),
  instagram: Object.freeze(['instagram.com']),
  facebook: Object.freeze(['facebook.com', 'fb.watch', 'fb.com']),
  douyin: Object.freeze(['douyin.com', 'iesdouyin.com']),
  xhs: Object.freeze(['xiaohongshu.com', 'xhslink.com']),
  kuaishou: Object.freeze(['kuaishou.com', 'kwai.com']),
  'wechat-channels': Object.freeze(['weixin.qq.com', 'channels.weixin.qq.com']),
  bilibili: Object.freeze(['bilibili.com', 'b23.tv']),
})

const POST_NETWORK_PATTERNS = Object.freeze({
  tiktok: [/\/api\/item\/detail/i, /\/api\/post\/item_list/i, /item\/detail/i],
  x: [/\/graphql\/.*TweetResultByRestId/i, /\/graphql\/.*TweetDetail/i, /\/graphql\/.*UserTweets/i],
  youtube: [/\/youtubei\/v1\/player/i, /\/youtubei\/v1\/next/i, /\/youtubei\/v1\/browse/i],
  instagram: [/\/api\/v1\/media\/.*\/info/i, /\/graphql\/query/i, /\/api\/v1\/feed/i],
  douyin: [/\/aweme\/v1\/web\/aweme\/detail/i, /\/aweme\/v1\/web\/aweme\/post/i],
  xhs: [/\/api\/sns\/web\/v1\/feed/i, /\/api\/sns\/web\/v2\/note/i],
})

const PLATFORM_PAYLOAD_PARSERS = Object.freeze({
  tiktok: parseTikTokPayloads,
  x: parseXPayloads,
  youtube: parseYouTubePayloads,
  instagram: parseInstagramPayloads,
  douyin: parseDouyinPayloads,
  xhs: parseXhsPayloads,
})

function isPrivateOrLoopbackHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase()
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true
  const ipVer = isIP(host)
  if (ipVer === 4) {
    const octets = host.split('.').map(Number)
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n))) return true
    const [a, b] = octets
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }
  if (ipVer === 6) {
    if (host === '::' || host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('::ffff:')) {
      return true
    }
    return false
  }
  return false
}

function hostMatchesDomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`)
}

function normalizePlatform(rawPlatform) {
  const canonical = normalizePlatformId(rawPlatform)
  if (!canonical || !PLATFORM_SET.has(canonical)) {
    throw new SocialError('platform-unsupported', `Unsupported social platform "${rawPlatform}"`)
  }
  return canonical
}

function normalizeTargetPlatform(rawPlatform) {
  const canonical = normalizePlatform(rawPlatform)
  if (!TARGET_PLATFORM_SET.has(canonical)) {
    throw new SocialError('platform-unsupported', `Target data collection is not supported for platform "${canonical}"`)
  }
  return canonical
}

function hasControlChar(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

function assertSafeSegment(raw, label, { stripLeadingAt = false } = {}) {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  const seg = stripLeadingAt ? trimmed.replace(/^@+/, '') : trimmed
  if (!seg) {
    throw new SocialError('invalid-input', `Target ${label} must not be empty`)
  }
  if (/[/\\?#\s]/.test(seg) || seg.includes('..') || hasControlChar(seg)) {
    throw new SocialError('invalid-input', `Target ${label} contains unsafe path or query characters`)
  }
  return seg
}

function resolveValidatedTargetUrl(canonicalPlatform, { profileUrl, handle, externalId }) {
  if (profileUrl !== undefined && profileUrl !== null && String(profileUrl).trim() !== '') {
    return assertPlatformTargetUrl(canonicalPlatform, profileUrl)
  }
  let built = ''
  if (canonicalPlatform === 'douyin') {
    if (!externalId) {
      throw new SocialError('invalid-input', 'Douyin target collection requires profileUrl or externalId')
    }
    built = `https://www.douyin.com/user/${encodeURIComponent(externalId)}`
  } else if (canonicalPlatform === 'xhs') {
    if (!externalId) {
      throw new SocialError('invalid-input', 'Xiaohongshu target collection requires profileUrl or externalId')
    }
    built = `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(externalId)}`
  } else if (canonicalPlatform === 'youtube') {
    if (/^UC[\w-]{22}$/.test(externalId)) {
      built = `https://www.youtube.com/channel/${externalId}/videos`
    } else if (handle || externalId) {
      built = `https://www.youtube.com/@${encodeURIComponent(handle || externalId)}/videos`
    }
  } else if (canonicalPlatform === 'tiktok') {
    const seg = handle || externalId
    if (seg) built = `https://www.tiktok.com/@${encodeURIComponent(seg)}`
  } else if (canonicalPlatform === 'x') {
    const seg = handle || externalId
    if (seg) built = `https://x.com/${encodeURIComponent(seg)}`
  } else if (canonicalPlatform === 'instagram') {
    const seg = handle || externalId
    if (seg) built = `https://www.instagram.com/${encodeURIComponent(seg)}/`
  }
  if (!built) {
    throw new SocialError('invalid-input', `Unable to resolve target profile URL for platform "${canonicalPlatform}"`)
  }
  return assertPlatformTargetUrl(canonicalPlatform, built)
}

function inferPlatformFromUrl(rawUrl) {
  try {
    const host = new URL(String(rawUrl || '').trim()).hostname.toLowerCase()
    for (const [platform, domains] of Object.entries(PLATFORM_HOST_ALLOWLIST)) {
      if (domains.some((d) => hostMatchesDomain(host, d))) return platform
    }
  } catch {
    return ''
  }
  return ''
}

/**
 * Validate a target URL against SSRF rules and the platform's public domain allowlist.
 * @param {string} platform
 * @param {unknown} rawUrl
 * @returns {string}
 */
export function assertPlatformTargetUrl(platform, rawUrl) {
  const canonical = normalizePlatform(platform)
  const text = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!text) {
    throw new SocialError('invalid-input', 'Target URL is required')
  }
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    throw new SocialError('invalid-input', 'Target URL must be a valid http(s) URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SocialError('invalid-input', 'Target URL must use http(s) protocol')
  }
  if (parsed.username || parsed.password) {
    throw new SocialError('invalid-input', 'Target URL must not embed credentials')
  }
  const host = parsed.hostname.toLowerCase()
  if (isPrivateOrLoopbackHost(host)) {
    throw new SocialError('invalid-input', 'Refusing private or loopback target URL')
  }
  const allowed = PLATFORM_HOST_ALLOWLIST[canonical] || []
  if (!allowed.some((domain) => hostMatchesDomain(host, domain))) {
    throw new SocialError('invalid-input', `Target host "${host}" does not match platform "${canonical}"`)
  }
  return parsed.toString()
}

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

function extractPostIdFromUrl(platform, url) {
  try {
    const u = new URL(url)
    const path = u.pathname
    if (platform === 'tiktok' || platform === 'douyin') {
      return path.match(/\/(?:video|photo|note)\/(\d{6,25})/i)?.[1] || ''
    }
    if (platform === 'x') {
      return path.match(/\/status\/(\d{5,25})/i)?.[1] || ''
    }
    if (platform === 'youtube') {
      return u.searchParams.get('v')
        || path.match(/\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,})/i)?.[1]
        || (u.hostname.toLowerCase() === 'youtu.be' ? path.replace(/^\//, '').split('/')[0] : '')
        || ''
    }
    if (platform === 'instagram') {
      return path.match(/\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/i)?.[1] || ''
    }
    if (platform === 'xhs') {
      return path.match(/\/(?:explore|discovery\/item)\/([a-f0-9]{16,32})/i)?.[1] || ''
    }
  } catch {
    return ''
  }
  return ''
}

function accountPriorityScore(acc) {
  const activeRank = acc.status === 'active' ? 0 : 10
  const loginRank = acc.loginState === 'logged_in'
    ? 0
    : acc.loginState === 'unknown' || !acc.loginState
      ? 2
      : 5
  return activeRank + loginRank
}

function formatCarrier(carrier) {
  if (!carrier) return null
  return {
    kind: carrier.kind,
    accountId: carrier.accountId || null,
    profileId: carrier.profileId || null,
    handle: carrier.handle || null,
  }
}

/**
 * Stateless read-only target profile & single-post browser collector for cross-plugin consumption (`omnimuxSocial`),
 * HTTP routes (`/omnimux/social/data/*`), and the `social_data_collect` Agent tool.
 * Never writes target/competitor results into `analyticsStore`.
 */
export function createTargetDataCollector({
  accountsStore,
  driver,
  riskController,
  collectors,
  sessionPool = null,
  directRegistry = null,
  configStore = null,
  logger,
  now = () => Date.now(),
} = {}) {
  const profileLocks = new Map()
  let anonymousProfilePromise = null

  function withProfileLock(profileId, fn) {
    if (sessionPool && typeof sessionPool.withProfileLock === 'function') {
      return sessionPool.withProfileLock(profileId, fn)
    }
    const prev = profileLocks.get(profileId) || Promise.resolve()
    const run = prev.then(fn, fn)
    const cleanup = () => {
      if (profileLocks.get(profileId) === tail) profileLocks.delete(profileId)
    }
    const tail = run.then(cleanup, cleanup)
    profileLocks.set(profileId, tail)
    return run
  }

  async function loadConfigSafe() {
    if (!configStore || typeof configStore.load !== 'function') return {}
    return configStore.load().catch(() => ({}))
  }

  function resolveEffectiveProxy(ctxData, account, profile) {
    const effectiveProxyId = account?.proxyId || profile?.proxy_id || profile?.proxy?.id || null
    return effectiveProxyId
      ? (ctxData?.proxyById?.get(effectiveProxyId) || profile?.proxy || null)
      : (profile?.proxy || null)
  }

  async function ensureRuntimeReady(platform) {
    const status = typeof driver?.getRuntimeStatus === 'function'
      ? await driver.getRuntimeStatus().catch((err) => {
          logger?.warn?.('omnimux-social: target-collector getRuntimeStatus warning', {
            error: err instanceof Error ? err.message : String(err),
          })
          return null
        })
      : null

    if (status) {
      if (status.sidecar?.userStopped === true) {
        return {
          ok: false,
          status: 'runtime_unavailable',
          reasonCode: 'social_runtime_unavailable',
          channel: 'omnimux_social',
          platform,
          message: '社媒运营浏览器已手动停止，请先在「社媒运营」中启动运行环境后重试。',
        }
      }
      if (status.agent?.installed === false || status.core?.installed === false) {
        return {
          ok: false,
          status: 'runtime_unavailable',
          reasonCode: 'social_runtime_unavailable',
          channel: 'omnimux_social',
          platform,
          message: '社媒运营浏览器内核未安装，请先在「社媒运营」完成运行环境安装后重试。',
        }
      }
      if (!status.sidecar?.running) {
        if (typeof driver?.ensureReady !== 'function') {
          return {
            ok: false,
            status: 'runtime_unavailable',
            reasonCode: 'social_runtime_unavailable',
            channel: 'omnimux_social',
            platform,
            message: '社媒运营浏览器运行态未启动，请先在「社媒运营」中启动运行环境后重试。',
          }
        }
        const ensured = await driver.ensureReady({
          autoInstall: false,
          requireCore: true,
          force: false,
        }).catch((err) => {
          logger?.warn?.('omnimux-social: target-collector ensureReady warning', {
            error: err instanceof Error ? err.message : String(err),
          })
          return { ok: false, ready: false, error: err instanceof Error ? err.message : String(err) }
        })
        if (!ensured?.ready) {
          return {
            ok: false,
            status: 'runtime_unavailable',
            reasonCode: 'social_runtime_unavailable',
            channel: 'omnimux_social',
            platform,
            message: '社媒运营浏览器运行态未就绪，请先在「社媒运营」中启动运行环境后重试。',
          }
        }
      }
      return { ok: true }
    }

    if (typeof driver?.isSidecarRunning === 'function' && !driver.isSidecarRunning()) {
      if (typeof driver?.ensureReady === 'function') {
        const ensured = await driver.ensureReady({
          autoInstall: false,
          requireCore: true,
          force: false,
        }).catch((err) => {
          logger?.warn?.('omnimux-social: target-collector ensureReady fallback warning', {
            error: err instanceof Error ? err.message : String(err),
          })
          return { ok: false, ready: false }
        })
        if (ensured?.ready) return { ok: true }
      }
      return {
        ok: false,
        status: 'runtime_unavailable',
        reasonCode: 'social_runtime_unavailable',
        channel: 'omnimux_social',
        platform,
        message: '社媒运营浏览器运行态未就绪，请先在「社媒运营」中启动运行环境后重试。',
      }
    }

    return { ok: true }
  }

  async function loadDriverContext() {
    const [rawProfiles, rawProxies] = await Promise.all([
      typeof driver?.listProfiles === 'function'
        ? driver.listProfiles().catch((err) => {
            logger?.warn?.('omnimux-social: target-collector listProfiles warning', {
              error: err instanceof Error ? err.message : String(err),
            })
            return []
          })
        : [],
      typeof driver?.listProxies === 'function'
        ? driver.listProxies().catch((err) => {
            logger?.warn?.('omnimux-social: target-collector listProxies warning', {
              error: err instanceof Error ? err.message : String(err),
            })
            return []
          })
        : [],
    ])
    const profiles = Array.isArray(rawProfiles)
      ? rawProfiles
      : (Array.isArray(rawProfiles?.profiles) ? rawProfiles.profiles : [])
    const proxies = Array.isArray(rawProxies)
      ? rawProxies
      : (Array.isArray(rawProxies?.proxies) ? rawProxies.proxies : [])
    return {
      profiles,
      proxies,
      profileById: new Map(profiles.filter((p) => p?.id).map((p) => [p.id, p])),
      proxyById: new Map(proxies.filter((p) => p?.id).map((p) => [p.id, p])),
    }
  }

  async function ensureAnonymousProfile(ctxData) {
    const findExisting = (list) => list.find((p) => Array.isArray(p?.tags) && p.tags.includes(COLLECTOR_PROFILE_TAG)) || null
    const existing = findExisting(ctxData.profiles)
    if (existing?.id) return existing
    if (typeof driver?.upsertProfile !== 'function') return null
    if (!anonymousProfilePromise) {
      anonymousProfilePromise = (async () => {
        const refreshed = await loadDriverContext()
        const already = findExisting(refreshed.profiles)
        if (already?.id) return already
        const created = await driver.upsertProfile({
          name: COLLECTOR_PROFILE_NAME,
          tags: [COLLECTOR_PROFILE_TAG],
          allow_no_proxy: true,
        })
        return created?.profile?.id ? created.profile : (created?.id ? created : null)
      })().finally(() => {
        anonymousProfilePromise = null
      })
    }
    return anonymousProfilePromise
  }

  function buildAccountNotUsableResult(platform, acc) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'account-not-usable',
      channel: 'omnimux_social',
      platform,
      message: `账号 ${acc?.handle || acc?.id || 'unknown'} 已关闭「允许 AI 调用」，请先在「社媒运营」中开启后重试。`,
    }
  }

  async function checkExplicitAgentAccountUsable(platform, accountId, caller) {
    if (caller !== 'agent' || !accountId) return null
    let acc = null
    try {
      acc = await accountsStore.getById(accountId)
    } catch (err) {
      if (err instanceof SocialError && err.code === 'not-found') return null
      throw err
    }
    if (acc && acc.agent_usable !== true) {
      return buildAccountNotUsableResult(platform, acc)
    }
    return null
  }

  async function resolveCarrier({ platform, accountId, allowAnonymousProfile = true, caller = 'ui' }) {
    const ctxData = await loadDriverContext()

    const checkAccountRisk = async (accounts) => {
      if (!riskController || typeof riskController.getOverview !== 'function' || accounts.length === 0) {
        return new Map()
      }
      const ov = await riskController.getOverview({
        accounts,
        proxies: ctxData.proxies,
        profiles: ctxData.profiles,
      }).catch((err) => {
        logger?.warn?.('omnimux-social: target-collector riskOverview warning', {
          error: err instanceof Error ? err.message : String(err),
        })
        return null
      })
      return new Map((ov?.accounts || []).map((row) => [row.accountId, row]))
    }

    if (accountId) {
      const acc = await accountsStore.getById(accountId)
      if (caller === 'agent' && acc.agent_usable !== true) {
        return buildAccountNotUsableResult(platform, acc)
      }
      if (acc.status === 'archived') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'account_archived',
          channel: 'omnimux_social',
          platform,
          message: `账号 ${acc.handle || acc.id} 已归档，无法用于采集。`,
        }
      }
      if (!acc.profileId) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'no_profile_bound',
          channel: 'omnimux_social',
          platform,
          message: `账号 ${acc.handle || acc.id} 尚未绑定独立浏览器环境。`,
        }
      }
      const riskMap = await checkAccountRisk([acc])
      const riskRow = riskMap.get(acc.id)
      if (riskRow?.exitBreakerOpen || riskRow?.stage === 'restricted') {
        const profile = ctxData.profileById.get(acc.profileId) || { id: acc.profileId }
        const effectiveProxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
        const proxy = effectiveProxyId ? ctxData.proxyById.get(effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
        const exitKey = resolveExitKey({ account: acc, proxy, profile })
        return {
          ok: false,
          status: 'skipped_risk',
          reasonCode: riskRow.exitBreakerOpen ? 'circuit-open' : 'risk-blocked',
          channel: 'omnimux_social',
          platform,
          message: riskRow.exitBreakerOpen
            ? `社媒运营出口熔断中（${exitKey}），已暂停该账号采集，请稍后重试。`
            : `账号 ${acc.handle} 当前处于风控受限阶段，已暂停采集。`,
        }
      }
      if (acc.loginState === 'needs_login' || acc.loginState === 'expired' || acc.loginState === 'suspended') {
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: 'needs_human_auth',
          channel: 'omnimux_social',
          platform,
          message: '该平台需要登录后采集，请在「社媒运营」中登录对应平台账号或完成验证后重试。',
        }
      }
      const boundProfile = ctxData.profileById.get(acc.profileId) || { id: acc.profileId }
      return {
        ok: true,
        carrier: {
          kind: 'account',
          accountId: acc.id,
          profileId: acc.profileId,
          handle: acc.handle,
          account: acc,
          profile: boundProfile,
          proxy: resolveEffectiveProxy(ctxData, acc, boundProfile),
        },
      }
    }

    const platformAccounts = await accountsStore.list({ platform })
    const agentPermittedAccounts = caller === 'agent'
      ? platformAccounts.filter((acc) => acc && acc.agent_usable === true)
      : platformAccounts
    const candidates = agentPermittedAccounts.filter((acc) => (
      acc && acc.status !== 'archived' && acc.profileId && acc.loginState !== 'suspended'
    ))
    const riskMap = await checkAccountRisk(candidates)
    const unblocked = candidates.filter((acc) => {
      const row = riskMap.get(acc.id)
      return !(row?.exitBreakerOpen || row?.stage === 'restricted')
    })

    if (candidates.length > 0 && unblocked.length === 0) {
      const firstRisk = riskMap.get(candidates[0].id)
      return {
        ok: false,
        status: 'skipped_risk',
        reasonCode: firstRisk?.exitBreakerOpen ? 'circuit-open' : 'risk-blocked',
        channel: 'omnimux_social',
        platform,
        message: '社媒运营风控熔断中，已暂停该平台采集，请稍后重试。',
      }
    }

    const usable = unblocked
      .filter((acc) => acc.loginState !== 'needs_login' && acc.loginState !== 'expired')
      .sort((a, b) => accountPriorityScore(a) - accountPriorityScore(b))

    if (usable.length > 0) {
      const chosen = usable[0]
      const chosenProfile = ctxData.profileById.get(chosen.profileId) || { id: chosen.profileId }
      return {
        ok: true,
        carrier: {
          kind: 'account',
          accountId: chosen.id,
          profileId: chosen.profileId,
          handle: chosen.handle,
          account: chosen,
          profile: chosenProfile,
          proxy: resolveEffectiveProxy(ctxData, chosen, chosenProfile),
        },
      }
    }

    if (allowAnonymousProfile === false) {
      if (
        caller === 'agent' &&
        platformAccounts.some(
          (acc) =>
            acc &&
            acc.agent_usable !== true &&
            acc.status !== 'archived' &&
            acc.profileId &&
            acc.loginState !== 'suspended' &&
            acc.loginState !== 'needs_login' &&
            acc.loginState !== 'expired',
        )
      ) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'account-not-usable',
          channel: 'omnimux_social',
          platform,
          message: '该平台可用账号均已关闭「允许 AI 调用」，请先在「社媒运营」中开启对应账号权限后重试。',
        }
      }
      return {
        ok: false,
        status: 'needs_human_auth',
        reasonCode: 'needs_human_auth',
        channel: 'omnimux_social',
        platform,
        message: '该平台需要登录后采集，请在「社媒运营」中登录对应平台账号或完成验证后重试。',
      }
    }

    const anonProfile = await ensureAnonymousProfile(ctxData).catch((err) => {
      logger?.warn?.('omnimux-social: target-collector ensureAnonymousProfile failed', {
        platform,
        error: err instanceof Error ? err.message : String(err),
      })
      return null
    })
    if (!anonProfile?.id) {
      return {
        ok: false,
        status: 'runtime_unavailable',
        reasonCode: 'social_runtime_unavailable',
        channel: 'omnimux_social',
        platform,
        message: '社媒运营浏览器环境不可用，请先在「社媒运营」创建或启动浏览器环境后重试。',
      }
    }
    return {
      ok: true,
      carrier: {
        kind: 'anonymous_profile',
        accountId: null,
        profileId: anonProfile.id,
        handle: null,
        account: null,
        profile: anonProfile,
        proxy: resolveEffectiveProxy(ctxData, null, anonProfile),
      },
    }
  }

  function getCapabilities() {
    return {
      ok: true,
      channel: 'omnimux_social',
      platforms: [...TARGET_DATA_PLATFORMS],
      supportsTargetProfile: true,
      supportsPost: true,
    }
  }

  function buildProfileSuccessResponse({
    canonicalPlatform,
    publicCarrier,
    safeProfileUrl,
    safeHandle,
    safeLimit,
    outcome,
    collectedAt,
  }) {
    const info = outcome.profileInfo || {}
    const st = outcome.profileStats || {}
    const profile = {
      nickname: typeof info.nickname === 'string' && info.nickname.trim() ? info.nickname.trim() : null,
      handle: typeof info.handle === 'string' && info.handle.trim()
        ? info.handle.trim()
        : (safeHandle ? `@${safeHandle}` : null),
      avatar_url: sanitizeSafeHttpUrl(info.avatarUrl),
      bio: typeof info.bio === 'string' && info.bio.trim() ? info.bio.trim() : null,
      followers: st.followerCount ?? null,
      following: st.followingCount ?? null,
      total_likes: st.totalLikes ?? null,
      posts_count: st.worksCount ?? null,
      external_id_canonical: typeof info.canonicalId === 'string' && info.canonicalId.trim()
        ? info.canonicalId.trim()
        : null,
      profile_url: sanitizeSafeHttpUrl(info.profileUrl) || safeProfileUrl || null,
    }

    const posts = (Array.isArray(outcome.items) ? outcome.items : [])
      .slice(0, safeLimit)
      .map((item) => {
        const id = String(item?.itemId || '').trim()
        if (!id) return null
        const title = typeof item.title === 'string' ? item.title.trim() : ''
        const text = typeof item.text === 'string' && item.text.trim() ? item.text.trim() : title
        const coverUrl = sanitizeSafeHttpUrl(item.coverUrl) || ''
        const videoUrl = sanitizeSafeHttpUrl(item.videoUrl) || null
        const images = Array.isArray(item.images)
          ? item.images.map((u) => sanitizeSafeHttpUrl(u)).filter(Boolean)
          : []
        const type = item.mediaType === 'image'
          ? 'image'
          : item.mediaType === 'text'
            ? 'text'
            : (videoUrl ? 'video' : (images.length > 0 ? 'image' : 'video'))
        return {
          id,
          short_code: typeof item.shortCode === 'string' && item.shortCode ? item.shortCode : id,
          url: sanitizeSafeHttpUrl(item.url) || '',
          title,
          text,
          posted_at: item.publishedAtMs ? new Date(item.publishedAtMs).toISOString() : null,
          type,
          cover_url: coverUrl,
          video_url: videoUrl,
          images,
          duration: typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0 ? item.duration : null,
          ratio: typeof item.ratio === 'number' && Number.isFinite(item.ratio) && item.ratio > 0 ? item.ratio : null,
          stats: {
            views: item.viewCount ?? null,
            likes: item.likeCount ?? null,
            comments: item.commentCount ?? null,
            shares: item.shareCount ?? null,
            saves: item.collectCount ?? null,
          },
        }
      })
      .filter(Boolean)

    return {
      ok: true,
      status: 'ok',
      source: outcome.source || 'local_browser',
      channel: 'omnimux_social',
      platform: canonicalPlatform,
      carrier: publicCarrier,
      profile,
      posts,
      collected_at: collectedAt,
      message: outcome.message || `Collected ${posts.length} posts from ${canonicalPlatform}.`,
    }
  }

  async function collectProfile({
    platform,
    handle,
    externalId,
    profileUrl,
    accountId,
    limit = 20,
    maxScrolls = 2,
    headless = true,
    autoClose = 'pool',
    allowAnonymousProfile = true,
    caller = 'ui',
    cdpSession = undefined,
  } = {}) {
    const canonicalPlatform = normalizeTargetPlatform(platform)
    const rawHandleProvided = handle !== undefined && handle !== null && String(handle).trim() !== ''
    const rawExternalIdProvided = externalId !== undefined && externalId !== null && String(externalId).trim() !== ''
    const safeHandle = rawHandleProvided ? assertSafeSegment(handle, 'handle', { stripLeadingAt: true }) : ''
    const safeExternalId = rawExternalIdProvided ? assertSafeSegment(externalId, 'externalId') : ''
    const hasProfileUrl = profileUrl !== undefined && profileUrl !== null && String(profileUrl).trim() !== ''

    const preBlocked = await checkExplicitAgentAccountUsable(canonicalPlatform, accountId, caller)
    if (preBlocked) return preBlocked

    if (!hasProfileUrl && !safeHandle && !safeExternalId) {
      throw new SocialError('invalid-input', 'At least one of profileUrl, handle, or externalId is required')
    }

    const safeProfileUrl = resolveValidatedTargetUrl(canonicalPlatform, {
      profileUrl,
      handle: safeHandle,
      externalId: safeExternalId,
    })
    const safeLimit = clampInt(limit, 1, 100, 20)
    const target = {
      platform: canonicalPlatform,
      handle: safeHandle,
      externalId: safeExternalId,
      profileUrl: safeProfileUrl,
    }

    if (!cdpSession) {
      const config = await loadConfigSafe()
      const transport = resolveTransport({
        config,
        platform: canonicalPlatform,
        operation: 'target_profile',
        directRegistry,
      })
      if (transport.effectiveMode === 'unavailable') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'direct_http_unavailable',
          channel: 'omnimux_social',
          platform: canonicalPlatform,
          carrier: { kind: 'direct_http', accountId: null, profileId: null, handle: null },
          message: transport.reason || '当前平台采集通道不可用',
          collected_at: new Date(now()).toISOString(),
        }
      }
      const directAdapter = transport.directFirst && directRegistry?.get?.(canonicalPlatform)
      if (directAdapter && typeof directAdapter.collectProfile === 'function') {
        const directCarrier = { kind: 'direct_http', accountId: null, profileId: null, handle: null }
        const directOutcome = await directAdapter.collectProfile({
          target,
          safeProfileUrl,
          limit: safeLimit,
        }).catch((err) => ({
          ok: false,
          status: 'failed',
          reasonCode: err instanceof SocialError ? err.code : 'direct_http_error',
          message: err instanceof Error ? err.message : String(err),
        }))
        if (directOutcome?.ok) {
          return buildProfileSuccessResponse({
            canonicalPlatform,
            publicCarrier: directCarrier,
            safeProfileUrl,
            safeHandle,
            safeLimit,
            outcome: { ...directOutcome, source: directOutcome.source || 'direct_http' },
            collectedAt: new Date(now()).toISOString(),
          })
        }
        if (!shouldFallbackToBrowser(transport, directOutcome) || transport.effectiveMode === 'api') {
          return {
            ok: false,
            status: directOutcome?.status || 'failed',
            reasonCode: directOutcome?.reasonCode || 'no_analytics_payload',
            channel: 'omnimux_social',
            platform: canonicalPlatform,
            carrier: directCarrier,
            message: redactLogLine(String(directOutcome?.message || '目标账号采集失败')),
            collected_at: new Date(now()).toISOString(),
          }
        }
        logger?.debug?.('omnimux-social: direct_http collectProfile compat fallback to resident browser', {
          platform: canonicalPlatform,
          reasonCode: directOutcome?.reasonCode || null,
        })
      }
    }

    const ready = await ensureRuntimeReady(canonicalPlatform)
    if (!ready.ok) return ready

    const carrierRes = await resolveCarrier({
      platform: canonicalPlatform,
      accountId,
      allowAnonymousProfile,
      caller,
    })
    if (!carrierRes.ok) return carrierRes

    const carrier = carrierRes.carrier
    const publicCarrier = formatCarrier(carrier)
    const collector = collectors.get(canonicalPlatform)
    const proxySignature = computeProxySignature({
      account: carrier.account,
      profile: carrier.profile,
      proxy: carrier.proxy,
    })
    const syntheticAccount = carrier.account || {
      id: 'target_collector',
      platform: canonicalPlatform,
      handle: safeHandle || safeExternalId || '',
      profileId: carrier.profileId,
    }

    let outcome
    const runCollect = () => collector.collect({
      driver,
      account: syntheticAccount,
      profile: carrier.profile,
      target,
      headless: headless !== false,
      autoClose,
      sessionPool: !cdpSession ? sessionPool : null,
      proxySignature,
      maxScrolls: clampInt(maxScrolls, 0, 8, 2),
      cdpSession,
      isProfileRunning: Boolean(carrier.profile?.running === true || carrier.profile?.status === 'running'),
      logger,
    })
    try {
      outcome = (sessionPool && !cdpSession)
        ? await runCollect()
        : await withProfileLock(carrier.profileId, runCollect)
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        reasonCode: err instanceof SocialError ? err.code : 'collection_failed',
        channel: 'omnimux_social',
        platform: canonicalPlatform,
        carrier: publicCarrier,
        message: redactLogLine(err instanceof Error ? err.message : String(err)),
        collected_at: new Date(now()).toISOString(),
      }
    }

    const collectedAt = new Date(now()).toISOString()
    if (!outcome?.ok) {
      const reasonCode = outcome?.status === 'needs_human_auth'
        ? 'needs_human_auth'
        : (outcome?.reasonCode || 'no_analytics_payload')
      const message = outcome?.status === 'needs_human_auth'
        ? '该平台需要登录后采集，请在「社媒运营」中登录对应平台账号或完成验证后重试。'
        : redactLogLine(String(outcome?.message || '目标账号采集失败'))
      return {
        ok: false,
        status: outcome?.status || 'failed',
        reasonCode,
        channel: 'omnimux_social',
        platform: canonicalPlatform,
        carrier: publicCarrier,
        message,
        collected_at: collectedAt,
      }
    }

    return buildProfileSuccessResponse({
      canonicalPlatform,
      publicCarrier,
      safeProfileUrl,
      safeHandle,
      safeLimit,
      outcome,
      collectedAt,
    })
  }

  async function runPostCollection({
    canonicalPlatform,
    safeUrl,
    carrier,
    headless = true,
    autoClose = 'pool',
    cdpSession = undefined,
  }) {
    const profileId = carrier.profileId
    const proxySignature = computeProxySignature({
      account: carrier.account,
      profile: carrier.profile,
      proxy: carrier.proxy,
    })
    let urlHint = ''
    try { urlHint = new URL(safeUrl).hostname } catch (err) {
      logger?.debug?.('omnimux-social: collectPost urlHint warning', { safeUrl, error: err?.message })
    }

    const executePostWithCdp = async (cdp, { cdpError = null, launchError = null, previousHref = '' } = {}) => {
      if (!cdp) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: cdpError?.reasonCode || (launchError instanceof SocialError && launchError.code ? launchError.code : 'cdp_unavailable'),
          message: cdpError?.message || (launchError instanceof Error && launchError.message
            ? launchError.message
            : `Isolated CDP session unavailable for ${canonicalPlatform}.`),
        }
      }

      let capture = null
      try {
        const patterns = POST_NETWORK_PATTERNS[canonicalPlatform] || [/\/api\//i, /graphql/i]
        if (typeof cdp.createNetworkCapture === 'function') {
          capture = cdp.createNetworkCapture({ urlPatterns: patterns, maxEntries: 60 })
          await capture.start()
        }
        if (typeof cdp.call === 'function') {
          await cdp.call('Page.navigate', { url: safeUrl }).catch((err) => {
            logger?.warn?.('omnimux-social: collectPost Page.navigate warning', { safeUrl, error: err?.message })
            return null
          })
        }
        const navState = await waitForPageNavigationReady(cdp, {
          timeoutMs: 8_000,
          settleMs: 1_200,
          previousHref,
          targetUrl: safeUrl,
        })
        if (navState.wafDetected) {
          return {
            ok: false,
            status: 'needs_human_auth',
            reasonCode: 'needs_human_auth',
            message: '该平台需要登录后采集，请在「社媒运营」中登录对应平台账号或完成验证后重试。',
          }
        }

        const dom = await cdp.evalMain(`(() => {
          const meta = (prop) => {
            const el = document.querySelector('meta[property="' + prop + '"], meta[name="' + prop + '"]');
            return el ? String(el.getAttribute('content') || '').trim() : '';
          };
          let rehydration = null;
          let ytData = null;
          let ytPlayer = null;
          let renderData = null;
          let initialState = null;
          try {
            const r = document.querySelector('script#__UNIVERSAL_DATA_FOR_REHYDRATION__');
            if (r && r.textContent) rehydration = JSON.parse(r.textContent);
          } catch (err) { void err; }
          try {
            const rd = document.querySelector('script#RENDER_DATA');
            if (rd && rd.textContent) renderData = JSON.parse(decodeURIComponent(rd.textContent));
          } catch (err) { void err; }
          try {
            if (window.__INITIAL_STATE__) initialState = JSON.parse(JSON.stringify(window.__INITIAL_STATE__));
          } catch (err) { void err; }
          try {
            if (window.ytInitialData && typeof window.ytInitialData === 'object') ytData = window.ytInitialData;
            if (window.ytInitialPlayerResponse && typeof window.ytInitialPlayerResponse === 'object') ytPlayer = window.ytInitialPlayerResponse;
          } catch (err) { void err; }
          try {
            for (const sc of document.querySelectorAll('script')) {
              const txt = sc.textContent || '';
              if (!ytData && txt.includes('var ytInitialData =')) {
                const idx = txt.indexOf('var ytInitialData =');
                ytData = JSON.parse(txt.slice(idx + 'var ytInitialData ='.length).trim().replace(/;$/, ''));
              }
              if (!ytPlayer && txt.includes('var ytInitialPlayerResponse =')) {
                const idx = txt.indexOf('var ytInitialPlayerResponse =');
                ytPlayer = JSON.parse(txt.slice(idx + 'var ytInitialPlayerResponse ='.length).trim().replace(/;$/, ''));
              }
            }
          } catch (err) { void err; }
          const videoEl = document.querySelector('video');
          const sourceEl = videoEl ? videoEl.querySelector('source[src]') : null;
          const imgEls = [
            ...document.querySelectorAll(
              'article [data-testid="tweetPhoto"] img[src], .note-slider-img img[src], .swiper-slide img[src], main picture img[src]'
            ),
          ].map((i) => i.getAttribute('src')).filter(Boolean).slice(0, 12);
          const tweetText = document.querySelector('[data-testid="tweetText"]')?.innerText?.trim() || '';
          return {
            url: String(location.href || ''),
            title: String(document.title || ''),
            text: document.body ? String(document.body.innerText || '').slice(0, 4000) : '',
            wafMarker: document.querySelector(${JSON.stringify(ANTI_BOT_CHALLENGE_SELECTOR)}) ? 'anti_bot_waf_challenge' : '',
            ogTitle: meta('og:title') || meta('twitter:title'),
            ogDesc: meta('og:description') || meta('twitter:description') || meta('description'),
            ogImage: meta('og:image') || meta('twitter:image'),
            ogVideo: meta('og:video:secure_url') || meta('og:video') || meta('og:video:url'),
            authorName: meta('author') || meta('og:site_name'),
            videoSrc: videoEl?.getAttribute('src') || sourceEl?.getAttribute('src') || '',
            videoPoster: videoEl?.getAttribute('poster') || '',
            tweetText,
            domImages: imgEls,
            rehydration,
            ytData,
            ytPlayer,
            renderData,
            initialState,
          };
        })()`).catch((err) => {
          logger?.warn?.('omnimux-social: collectPost evalMain warning', { safeUrl, error: err?.message })
          return null
        })

        const challenge = detectHumanAuthChallenge(dom || { url: safeUrl, title: '', text: '' })
        if (challenge.detected) {
          return {
            ok: false,
            status: 'needs_human_auth',
            reasonCode: 'needs_human_auth',
            message: '该平台需要登录后采集，请在「社媒运营」中登录对应平台账号或完成验证后重试。',
          }
        }

        const responses = capture ? await capture.stop() : []
        capture = null
        const parser = PLATFORM_PAYLOAD_PARSERS[canonicalPlatform]
        const ssrPayload = dom?.rehydration || dom?.ytData || dom?.renderData || dom?.initialState || null
        const parsed = typeof parser === 'function'
          ? (canonicalPlatform === 'tiktok' || canonicalPlatform === 'youtube' || canonicalPlatform === 'douyin' || canonicalPlatform === 'xhs'
            ? parser(responses, ssrPayload)
            : parser(responses))
          : { items: [], profileStats: null, profileInfo: null }

        const ytPlayerDetails = dom?.ytPlayer?.videoDetails || null
        const wantedId = extractPostIdFromUrl(canonicalPlatform, safeUrl)
          || (canonicalPlatform === 'youtube' ? String(ytPlayerDetails?.videoId || '').trim() : '')
        const matchedItem = wantedId
          ? ((parsed.items || []).find((it) => String(it.itemId) === wantedId)
            || (canonicalPlatform === 'youtube' ? null : ((parsed.items || [])[0] || null)))
          : ((parsed.items || [])[0] || null)

        const ytDetailsMatch = Boolean(
          canonicalPlatform === 'youtube'
          && ytPlayerDetails
          && (!wantedId || !ytPlayerDetails.videoId || String(ytPlayerDetails.videoId) === wantedId),
        )
        const ytThumbs = ytPlayerDetails?.thumbnail?.thumbnails
        const ytDetailThumb = ytDetailsMatch && Array.isArray(ytThumbs) && ytThumbs.length > 0
          ? sanitizeSafeHttpUrl(ytThumbs[ytThumbs.length - 1]?.url)
          : null
        const title = (ytDetailsMatch ? ytPlayerDetails?.title : null)
          || matchedItem?.title
          || dom?.ogTitle
          || dom?.title
          || ''
        const text = (ytDetailsMatch ? ytPlayerDetails?.shortDescription : null)
          || matchedItem?.text
          || dom?.tweetText
          || dom?.ogDesc
          || title
          || ''
        const coverUrl = ytDetailThumb
          || sanitizeSafeHttpUrl(matchedItem?.coverUrl)
          || sanitizeSafeHttpUrl(dom?.ogImage)
          || sanitizeSafeHttpUrl(dom?.videoPoster)
          || ''
        const videoUrl = sanitizeSafeHttpUrl(matchedItem?.videoUrl)
          || sanitizeSafeHttpUrl(dom?.ogVideo)
          || sanitizeSafeHttpUrl(dom?.videoSrc)
          || null
        const isVideoPost = Boolean(videoUrl) || matchedItem?.mediaType === 'video' || ytDetailsMatch
        const images = []
        if (!isVideoPost) {
          const seenImages = new Set()
          const structuredImages = Array.isArray(matchedItem?.images) ? matchedItem.images : []
          const fallbackImages = structuredImages.length === 0
            ? [...(Array.isArray(dom?.domImages) ? dom.domImages : []), coverUrl]
            : []
          for (const candidate of [...structuredImages, ...fallbackImages]) {
            const safe = sanitizeSafeHttpUrl(candidate)
            if (safe && !seenImages.has(safe)) {
              seenImages.add(safe)
              images.push(safe)
            }
          }
        }
        const duration = (ytDetailsMatch && ytPlayerDetails?.lengthSeconds ? parseHumanCount(ytPlayerDetails.lengthSeconds) : null)
          ?? matchedItem?.duration
          ?? null
        const postedAt = matchedItem?.publishedAtMs ? new Date(matchedItem.publishedAtMs).toISOString() : null
        const type = isVideoPost
          ? 'video'
          : (matchedItem?.mediaType || (images.length > 0 ? 'image' : 'text'))

        if (!title && !text && !coverUrl && !videoUrl && images.length === 0) {
          return {
            ok: false,
            status: 'failed',
            reasonCode: 'no_analytics_payload',
            message: `未能从 ${canonicalPlatform} 帖子页面解析出有效内容。`,
          }
        }

        const info = parsed.profileInfo || {}
        return {
          ok: true,
          status: 'ok',
          source: responses.length > 0 && matchedItem ? 'cdp_network' : (ssrPayload ? 'cdp_ssr' : 'cdp_dom'),
          data: {
            title: String(title || '').trim(),
            text: String(text || '').trim(),
            cover_url: coverUrl,
            video_url: videoUrl,
            images,
            duration: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null,
            posted_at: postedAt,
            type,
            author: {
              name: (ytDetailsMatch ? ytPlayerDetails?.author : null) || info.nickname || dom?.authorName || '',
              handle: info.handle || cleanHandleSegment(info.nickname || '') || '',
              avatar: sanitizeSafeHttpUrl(info.avatarUrl) || '',
            },
            stats: {
              views: (ytDetailsMatch && ytPlayerDetails?.viewCount ? parseHumanCount(ytPlayerDetails.viewCount) : null)
                ?? matchedItem?.viewCount
                ?? null,
              likes: matchedItem?.likeCount ?? null,
              comments: matchedItem?.commentCount ?? null,
              shares: matchedItem?.shareCount ?? null,
              saves: matchedItem?.collectCount ?? null,
            },
          },
        }
      } finally {
        if (capture) {
          await capture.stop().catch((err) => {
            logger?.warn?.('omnimux-social: collectPost capture.stop warning', { error: err?.message })
          })
        }
      }
    }

    if (sessionPool && typeof sessionPool.withSession === 'function' && !cdpSession) {
      return sessionPool.withSession({
        profileId,
        profile: carrier.profile,
        headless: headless !== false,
        autoClose,
        urlHint: urlHint || canonicalPlatform,
        proxySignature,
        purpose: 'target_post',
        isProfileRunning: Boolean(carrier.profile?.running === true || carrier.profile?.status === 'running'),
      }, async (lease) => {
        const outcome = await executePostWithCdp(lease.cdp, {
          cdpError: lease.cdpError,
          previousHref: lease.previousHref,
        })
        lease.markStatus?.(outcome.reasonCode === 'cdp_unavailable' ? 'cdp_error' : outcome.status)
        return outcome
      })
    }

    let cdp = cdpSession
    let ownsCdp = false
    let resultStatus = 'failed'
    let reused = Boolean(carrier.profile?.running === true || carrier.profile?.status === 'running')
    let tempTargetId = null
    let launchError = null

    try {
      if (!cdp) {
        if (typeof driver?.launchProfile === 'function') {
          let launched = null
          try {
            launched = await driver.launchProfile({
              id: profileId,
              cdp: true,
              background: headless !== false,
              reuseIfRunning: true,
            })
          } catch (err) {
            launchError = err
            logger?.warn?.('omnimux-social: collectPost launchProfile warning', {
              profileId,
              error: err instanceof Error ? err.message : String(err),
            })
          }
          if (launched?.reused) reused = true
          if (!launchError && typeof driver?.openCdpPage === 'function') {
            if (reused) {
              const controlCdp = await driver.openCdpPage({
                profileId,
                background: headless !== false,
                urlHint: urlHint || canonicalPlatform,
              }).catch((err) => {
                logger?.warn?.('omnimux-social: collectPost control attach warning', { profileId, error: err?.message })
                return null
              })
              if (controlCdp && typeof controlCdp.callBrowser === 'function') {
                const created = await controlCdp.callBrowser('Target.createTarget', { url: 'about:blank' }).catch((err) => {
                  logger?.warn?.('omnimux-social: collectPost Target.createTarget warning', { profileId, error: err?.message })
                  return null
                })
                if (created?.targetId) {
                  tempTargetId = created.targetId
                  const attached = await driver.openCdpPage({
                    profileId,
                    background: headless !== false,
                    targetId: tempTargetId,
                  }).catch((err) => {
                    logger?.warn?.('omnimux-social: collectPost temp tab attach warning', { profileId, error: err?.message })
                    return null
                  })
                  if (!attached) {
                    await controlCdp.callBrowser('Target.closeTarget', { targetId: tempTargetId }).catch((err) => {
                      logger?.warn?.('omnimux-social: collectPost temp tab cleanup closeTarget warning', { profileId, error: err?.message })
                    })
                    tempTargetId = null
                  }
                  await controlCdp.dispose?.().catch((err) => {
                    logger?.warn?.('omnimux-social: collectPost control dispose warning', { profileId, error: err?.message })
                  })
                  cdp = attached
                } else {
                  cdp = controlCdp
                }
              } else {
                cdp = controlCdp
              }
            } else {
              cdp = await driver.openCdpPage({
                profileId,
                background: headless !== false,
                urlHint: urlHint || canonicalPlatform,
              }).catch((err) => {
                logger?.warn?.('omnimux-social: collectPost openCdpPage warning', { profileId, error: err?.message })
                return null
              })
            }
            ownsCdp = Boolean(cdp)
          }
        } else if (typeof driver?.openCdpPage === 'function') {
          if (typeof driver?.openUrl === 'function') {
            const opened = await driver.openUrl({
              profileId,
              url: safeUrl,
              background: headless !== false,
              cdp: true,
              reuseIfRunning: true,
            }).catch((err) => {
              launchError = err
              logger?.warn?.('omnimux-social: collectPost openUrl warning', { profileId, error: err?.message })
              return null
            })
            if (opened?.reused) reused = true
          }
          cdp = await driver.openCdpPage({
            profileId,
            background: headless !== false,
            urlHint: urlHint || canonicalPlatform,
          }).catch((err) => {
            logger?.warn?.('omnimux-social: collectPost openCdpPage fallback warning', { profileId, error: err?.message })
            return null
          })
          ownsCdp = Boolean(cdp)
        }
      }

      const outcome = await executePostWithCdp(cdp, { launchError })
      resultStatus = outcome.status
      return outcome
    } finally {
      if (ownsCdp && cdp) {
        if (tempTargetId && typeof cdp.callBrowser === 'function') {
          await cdp.callBrowser('Target.closeTarget', { targetId: tempTargetId }).catch((err) => {
            logger?.warn?.('omnimux-social: collectPost Target.closeTarget warning', { error: err?.message })
          })
        }
        await cdp.dispose?.().catch((err) => {
          logger?.warn?.('omnimux-social: collectPost cdp.dispose warning', { error: err?.message })
        })
      }
      if (
        !reused &&
        autoClose !== false &&
        (headless !== false || resultStatus !== 'needs_human_auth') &&
        typeof driver?.stopProfile === 'function'
      ) {
        await driver.stopProfile({ id: profileId }).catch((err) => {
          logger?.warn?.('omnimux-social: collectPost stopProfile warning', { profileId, error: err?.message })
        })
      }
    }
  }

  async function collectPost({
    platform,
    url,
    accountId,
    headless = true,
    autoClose = 'pool',
    allowAnonymousProfile = true,
    caller = 'ui',
    cdpSession = undefined,
  } = {}) {
    const rawPlatform = platform || inferPlatformFromUrl(url)
    const canonicalPlatform = normalizeTargetPlatform(rawPlatform)
    const preBlocked = await checkExplicitAgentAccountUsable(canonicalPlatform, accountId, caller)
    if (preBlocked) return preBlocked

    const safeUrl = assertPlatformTargetUrl(canonicalPlatform, url)

    if (!cdpSession) {
      const config = await loadConfigSafe()
      const transport = resolveTransport({
        config,
        platform: canonicalPlatform,
        operation: 'target_post',
        directRegistry,
      })
      if (transport.effectiveMode === 'unavailable') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'direct_http_unavailable',
          channel: 'omnimux_social',
          platform: canonicalPlatform,
          carrier: { kind: 'direct_http', accountId: null, profileId: null, handle: null },
          message: transport.reason || '当前平台采集通道不可用',
          collected_at: new Date(now()).toISOString(),
        }
      }
      const directAdapter = transport.directFirst && directRegistry?.get?.(canonicalPlatform)
      if (directAdapter && typeof directAdapter.collectPost === 'function') {
        const directCarrier = { kind: 'direct_http', accountId: null, profileId: null, handle: null }
        const directOutcome = await directAdapter.collectPost({ url: safeUrl }).catch((err) => ({
          ok: false,
          status: 'failed',
          reasonCode: err instanceof SocialError ? err.code : 'direct_http_error',
          message: err instanceof Error ? err.message : String(err),
        }))
        const collectedAt = new Date(now()).toISOString()
        if (directOutcome?.ok) {
          return {
            ok: true,
            status: 'ok',
            source: directOutcome.source || 'direct_http',
            channel: 'omnimux_social',
            platform: canonicalPlatform,
            carrier: directCarrier,
            data: directOutcome.data,
            collected_at: collectedAt,
            message: `Collected post data from ${canonicalPlatform}.`,
          }
        }
        if (!shouldFallbackToBrowser(transport, directOutcome) || transport.effectiveMode === 'api') {
          return {
            ok: false,
            status: directOutcome?.status || 'failed',
            reasonCode: directOutcome?.reasonCode || 'no_analytics_payload',
            channel: 'omnimux_social',
            platform: canonicalPlatform,
            carrier: directCarrier,
            message: redactLogLine(String(directOutcome?.message || '帖子采集失败')),
            collected_at: collectedAt,
          }
        }
        logger?.debug?.('omnimux-social: direct_http collectPost compat fallback to resident browser', {
          platform: canonicalPlatform,
          reasonCode: directOutcome?.reasonCode || null,
        })
      }
    }

    const ready = await ensureRuntimeReady(canonicalPlatform)
    if (!ready.ok) return ready

    const carrierRes = await resolveCarrier({
      platform: canonicalPlatform,
      accountId,
      allowAnonymousProfile,
      caller,
    })
    if (!carrierRes.ok) return carrierRes

    const carrier = carrierRes.carrier
    const publicCarrier = formatCarrier(carrier)
    let outcome
    const runPost = () => runPostCollection({
      canonicalPlatform,
      safeUrl,
      carrier,
      headless: headless !== false,
      autoClose,
      cdpSession,
    })
    try {
      outcome = (sessionPool && !cdpSession)
        ? await runPost()
        : await withProfileLock(carrier.profileId, runPost)
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        reasonCode: err instanceof SocialError ? err.code : 'collection_failed',
        channel: 'omnimux_social',
        platform: canonicalPlatform,
        carrier: publicCarrier,
        message: redactLogLine(err instanceof Error ? err.message : String(err)),
        collected_at: new Date(now()).toISOString(),
      }
    }

    const collectedAt = new Date(now()).toISOString()
    if (!outcome?.ok) {
      return {
        ok: false,
        status: outcome?.status || 'failed',
        reasonCode: outcome?.reasonCode || 'no_analytics_payload',
        channel: 'omnimux_social',
        platform: canonicalPlatform,
        carrier: publicCarrier,
        message: redactLogLine(String(outcome?.message || '帖子采集失败')),
        collected_at: collectedAt,
      }
    }

    return {
      ok: true,
      status: 'ok',
      source: outcome.source || 'local_browser',
      channel: 'omnimux_social',
      platform: canonicalPlatform,
      carrier: publicCarrier,
      data: outcome.data,
      collected_at: collectedAt,
      message: `Collected post data from ${canonicalPlatform}.`,
    }
  }

  return {
    getCapabilities,
    collectProfile,
    collectPost,
  }
}
