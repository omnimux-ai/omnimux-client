import { sanitizePlatformVerificationUrl } from '../../accounts/profile-url.js'
import { PLATFORM_LOGIN_URLS, PLATFORM_MANAGE_URLS } from '../../constants.js'
import { SocialError } from '../../errors.js'
import {
  ANTI_BOT_CHALLENGE_SELECTOR,
  detectHumanAuthChallenge,
  sleep,
} from '../../publish/adapters/common.js'
import { sanitizeSafeHttpUrl } from '../../redact.js'

export { sanitizeSafeHttpUrl }

/**
 * Parse localized social counter strings (`1.2万`, `3.4k`, `5.6M`, `1,234`, `10亿`) into integers,
 * or return null when absent/unparseable (never fabricating 0 for missing metrics).
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseHumanCount(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : null
  }
  const s = String(raw ?? '').replace(/,/g, '').trim()
  if (!s || /^[-—–]+$/.test(s)) return null
  const m = s.match(/^([+-]?\d+(?:\.\d+)?)\s*(k|m|b|w|万|萬|亿|億)?(?![a-z])/i) || s.match(/([+-]?\d+(?:\.\d+)?)\s*(k|m|b|w|万|萬|亿|億)?(?![a-z])/i)
  if (!m) return null
  const base = Number(m[1])
  if (!Number.isFinite(base) || base < 0) return null
  const unit = (m[2] || '').toLowerCase()
  const mult = unit === 'k'
    ? 1_000
    : unit === 'w' || unit === '万' || unit === '萬'
      ? 10_000
      : unit === 'm'
        ? 1_000_000
        : unit === '亿' || unit === '億'
          ? 100_000_000
          : unit === 'b'
            ? 1_000_000_000
            : 1
  return Math.round(base * mult)
}

/**
 * Normalize epoch sec/ms or ISO/RFC-2822 strings into epoch milliseconds.
 * @param {unknown} raw
 * @returns {number | null}
 */
export function normalizeTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? Math.trunc(raw) : Math.trunc(raw * 1000)
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim()
    const num = Number(trimmed)
    if (Number.isFinite(num) && num > 0) {
      return num > 1e12 ? Math.trunc(num) : Math.trunc(num * 1000)
    }
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

/**
 * Recursively walk parsed JSON payloads and collect nodes where `predicate(obj)` matches.
 * Guards against circular refs cleanly via WeakSet.
 */
export function walkJsonNodes(root, predicate, out = [], seen = new WeakSet(), depth = 0) {
  if (!root || typeof root !== 'object' || depth > 28) return out
  if (seen.has(root)) return out
  seen.add(root)
  if (Array.isArray(root)) {
    for (const item of root) walkJsonNodes(item, predicate, out, seen, depth + 1)
    return out
  }
  if (predicate(root)) out.push(root)
  for (const val of Object.values(root)) {
    if (val && typeof val === 'object') {
      walkJsonNodes(val, predicate, out, seen, depth + 1)
    }
  }
  return out
}

function hasControlChar(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

export function cleanHandleSegment(handle) {
  const trimmed = String(handle || '').trim().replace(/^@+/, '')
  if (!trimmed) return ''
  if (/[/\\?#\s]/.test(trimmed) || trimmed.includes('..') || hasControlChar(trimmed)) return ''
  return trimmed
}

export function firstFiniteMetric(...candidates) {
  for (const raw of candidates) {
    const parsed = parseHumanCount(raw)
    if (parsed !== null) return parsed
  }
  return null
}

function cleanOptionalPositiveNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return value
}

function cleanOptionalText(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

function cleanOptionalImages(value) {
  if (!Array.isArray(value) || value.length === 0) return null
  const out = []
  const seen = new Set()
  for (const entry of value) {
    const safe = sanitizeSafeHttpUrl(entry)
    if (safe && !seen.has(safe)) {
      seen.add(safe)
      out.push(safe)
    }
  }
  return out.length > 0 ? out : null
}

export function dedupeWorks(items = []) {
  const byId = new Map()
  for (const item of items) {
    if (!item?.itemId) continue
    const prev = byId.get(item.itemId)
    if (!prev) {
      const normalizedImages = cleanOptionalImages(item.images)
      byId.set(item.itemId, {
        ...item,
        ...(typeof item.text === 'string' && item.text.trim() ? { text: item.text.trim() } : {}),
        ...(sanitizeSafeHttpUrl(item.videoUrl) ? { videoUrl: sanitizeSafeHttpUrl(item.videoUrl) } : {}),
        ...(normalizedImages ? { images: normalizedImages } : {}),
        ...(cleanOptionalPositiveNumber(item.duration) != null ? { duration: cleanOptionalPositiveNumber(item.duration) } : {}),
        ...(cleanOptionalPositiveNumber(item.ratio) != null ? { ratio: cleanOptionalPositiveNumber(item.ratio) } : {}),
        ...(cleanOptionalText(item.shortCode) ? { shortCode: cleanOptionalText(item.shortCode) } : {}),
      })
      continue
    }
    const nextText = (typeof item.text === 'string' && item.text.trim()) || (typeof prev.text === 'string' && prev.text.trim()) || ''
    const nextVideoUrl = sanitizeSafeHttpUrl(item.videoUrl) || sanitizeSafeHttpUrl(prev.videoUrl) || null
    const nextImages = cleanOptionalImages(item.images) || cleanOptionalImages(prev.images)
    const nextDuration = cleanOptionalPositiveNumber(item.duration) ?? cleanOptionalPositiveNumber(prev.duration)
    const nextRatio = cleanOptionalPositiveNumber(item.ratio) ?? cleanOptionalPositiveNumber(prev.ratio)
    const nextShortCode = cleanOptionalText(item.shortCode) || cleanOptionalText(prev.shortCode)
    byId.set(item.itemId, {
      ...prev,
      ...item,
      title: item.title || prev.title || '',
      url: item.url || prev.url || null,
      coverUrl: item.coverUrl || prev.coverUrl || null,
      publishedAtMs: item.publishedAtMs ?? prev.publishedAtMs ?? null,
      viewCount: item.viewCount ?? prev.viewCount ?? null,
      likeCount: item.likeCount ?? prev.likeCount ?? null,
      commentCount: item.commentCount ?? prev.commentCount ?? null,
      shareCount: item.shareCount ?? prev.shareCount ?? null,
      collectCount: item.collectCount ?? prev.collectCount ?? null,
      ...(nextText ? { text: nextText } : {}),
      ...(nextVideoUrl ? { videoUrl: nextVideoUrl } : {}),
      ...(nextImages ? { images: nextImages } : {}),
      ...(nextDuration != null ? { duration: nextDuration } : {}),
      ...(nextRatio != null ? { ratio: nextRatio } : {}),
      ...(nextShortCode ? { shortCode: nextShortCode } : {}),
    })
  }
  return [...byId.values()]
}

export function mergeProfileStats(...candidates) {
  const out = {
    followerCount: null,
    followingCount: null,
    totalLikes: null,
    worksCount: null,
  }
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue
    if (out.followerCount == null) out.followerCount = parseHumanCount(c.followerCount)
    if (out.followingCount == null) out.followingCount = parseHumanCount(c.followingCount)
    if (out.totalLikes == null) out.totalLikes = parseHumanCount(c.totalLikes)
    if (out.worksCount == null) out.worksCount = parseHumanCount(c.worksCount)
  }
  return out
}

export function mergeProfileInfo(...candidates) {
  const out = {
    nickname: null,
    handle: null,
    avatarUrl: null,
    bio: null,
    canonicalId: null,
    profileUrl: null,
  }
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue
    if (out.nickname == null) out.nickname = cleanOptionalText(c.nickname)
    if (out.handle == null) out.handle = cleanOptionalText(c.handle)
    if (out.avatarUrl == null) out.avatarUrl = sanitizeSafeHttpUrl(c.avatarUrl)
    if (out.bio == null) out.bio = cleanOptionalText(c.bio)
    if (out.canonicalId == null) out.canonicalId = cleanOptionalText(c.canonicalId)
    if (out.profileUrl == null) out.profileUrl = sanitizeSafeHttpUrl(c.profileUrl)
  }
  return out
}

function urlsSharePathname(leftUrl, rightUrl) {
  try {
    const l = new URL(leftUrl)
    const r = new URL(rightUrl)
    const normPath = (p) => (p.replace(/\/+$/, '') || '/')
    return l.origin === r.origin && normPath(l.pathname) === normPath(r.pathname)
  } catch {
    return String(leftUrl || '').trim() === String(rightUrl || '').trim()
  }
}

/**
 * Poll the isolated document until navigation leaves `about:blank` (and any prior page)
 * and reaches interactive/complete state (or detects a WAF/challenge marker,
 * in which case automation halts immediately without waiting out the challenge).
 */
export async function waitForPageNavigationReady(
  cdp,
  { timeoutMs = 8_000, settleMs = 1_200, pollMs = 250, previousHref = '', targetUrl = '' } = {},
) {
  if (!cdp || typeof cdp.evalMain !== 'function') {
    if (settleMs > 0) await sleep(settleMs)
    return { ready: false, wafDetected: false }
  }
  const probeScript = `(() => ({
    href: String(location.href || ''),
    readyState: String(document.readyState || ''),
    hasBody: Boolean(document.body && document.body.children && document.body.children.length > 0),
    wafMarker: Boolean(document.querySelector(${JSON.stringify(ANTI_BOT_CHALLENGE_SELECTOR)})),
  }))()`
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0)
  const interval = Math.max(20, Number(pollMs) || 250)
  let ready = false

  while (true) {
    let probe
    let evalFailed = false
    try {
      probe = await cdp.evalMain(probeScript)
    } catch {
      evalFailed = true
    }

    if (!evalFailed) {
      if (probe?.wafMarker) {
        return { ready: true, wafDetected: true }
      }
      if (probe && typeof probe.readyState !== 'string') {
        ready = true
        break
      }
      if (probe && !probe.readyState) {
        ready = true
        break
      }
      if (probe) {
        const navigated = Boolean(probe.href && probe.href !== 'about:blank')
        const staleSamePage = Boolean(
          previousHref &&
          previousHref !== 'about:blank' &&
          probe.href === previousHref &&
          targetUrl &&
          !urlsSharePathname(previousHref, targetUrl),
        )
        if (
          navigated &&
          !staleSamePage &&
          (probe.readyState === 'complete' || (probe.readyState === 'interactive' && probe.hasBody))
        ) {
          ready = true
          break
        }
      }
    }
    if (Date.now() >= deadline) break
    await sleep(interval)
  }

  if (settleMs > 0) await sleep(settleMs)
  return { ready, wafDetected: false }
}

async function readPageTextSnapshot(cdp, driver, profileId, targetUrl, logger) {
  if (cdp) {
    try {
      const snap = await cdp.evalMain(`(() => ({
        url: String(location.href || ''),
        title: String(document.title || ''),
        text: document.body ? String(document.body.innerText || '').slice(0, 4000) : '',
        wafMarker: document.querySelector(${JSON.stringify(ANTI_BOT_CHALLENGE_SELECTOR)}) ? 'anti_bot_waf_challenge' : '',
      }))()`)
      if (snap?.url) return snap
    } catch (err) {
      logger?.debug?.('omnimux-social: evalMain page snapshot fallback to driver.readPage', {
        profileId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  if (typeof driver?.readPage === 'function') {
    return driver.readPage({ profileId, url: targetUrl }).catch((err) => {
      logger?.warn?.('omnimux-social: driver.readPage snapshot warning', {
        profileId,
        error: err instanceof Error ? err.message : String(err),
      })
      return { url: '', title: '', text: '' }
    })
  }
  return { url: '', title: '', text: '' }
}

/**
 * Shared CDP isolated-world browser collector template for all 10 platforms:
 * 1. Launches isolated profile (`reuseIfRunning: true, cdp: true`) and opens loopback CDP session;
 *    when reusing an already-running window, attaches to an isolated temp tab so user tabs remain untouched.
 * 2. Arms `Network.enable` capture BEFORE navigating so initial SSR + XHR/GraphQL responses are recorded.
 * 3. Checks `detectHumanAuthChallenge` and never bypasses CAPTCHA/2FA/login gates.
 * 4. Scrolls window to collect paginated payloads, evaluates SSR + DOM fallback in isolated world,
 *    and invokes platform-specific clean-room parsers.
 * 5. Always closes network capture, temp tab (if opened), CDP socket, and cold-started background browser in `finally`.
 */
function jitterBetween([minVal, maxVal]) {
  const lo = Number(minVal)
  const hi = Number(maxVal)
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return 720
  if (hi <= lo) return Math.round(lo)
  return Math.round(lo + Math.random() * (hi - lo))
}

async function readObservableScrollHeight(cdp) {
  if (!cdp || typeof cdp.evalMain !== 'function') return null
  const val = await cdp.evalMain('Number(document.body && document.body.scrollHeight || document.documentElement && document.documentElement.scrollHeight || 0)').catch(() => null)
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null
}

async function readCapturedCount(capture) {
  if (!capture) return null
  if (typeof capture.count === 'function') {
    const n = capture.count()
    return Number.isFinite(n) ? n : null
  }
  if (typeof capture.getCaptured === 'function') {
    const rows = await capture.getCaptured({ settleMs: 0 }).catch(() => null)
    return Array.isArray(rows) ? rows.length : null
  }
  return null
}

const SLOW_NAV_PLATFORMS = new Set(['tiktok', 'youtube', 'instagram', 'x', 'facebook'])

export function resolveAdaptiveNavTimeoutMs({ platform = '', hasProxy = false, explicitMs = undefined, baseMs = 8_000 } = {}) {
  const explicitNum = Number(explicitMs)
  if (explicitMs !== undefined && explicitMs !== null && Number.isFinite(explicitNum) && explicitNum > 0) {
    return explicitNum
  }
  if (hasProxy || SLOW_NAV_PLATFORMS.has(String(platform || '').trim().toLowerCase())) {
    return Math.max(baseMs, 20_000)
  }
  return baseMs
}

function buildOutcomeFromRiskSignal(signal, { platform, fallbackUrl }) {
  const safeVUrl = sanitizePlatformVerificationUrl(platform, signal.verificationUrl || fallbackUrl)
  if (signal.kind === 'rate_limit') {
    return {
      ok: false,
      status: 'failed',
      reasonCode: signal.reasonCode || 'http_429_rate_limit',
      riskCategory: 'risk',
      retryAfterSec: signal.retryAfterSec ?? null,
      verificationUrl: safeVUrl,
      source: 'local_browser',
      profileStats: null,
      profileInfo: null,
      items: [],
      message: `Platform rate limit encountered (${signal.reasonCode || 'http_429'}); halted collection early.`,
    }
  }
  const isAuthExpired = signal.kind === 'auth_expired'
  return {
    ok: false,
    status: 'needs_human_auth',
    reasonCode: signal.reasonCode || (isAuthExpired ? 'http_401_unauthorized' : 'needs_human_auth'),
    riskCategory: isAuthExpired ? 'auth' : 'risk',
    verificationUrl: safeVUrl,
    source: 'local_browser',
    profileStats: null,
    profileInfo: null,
    items: [],
    message: isAuthExpired
      ? 'Platform session expired or unauthorized; re-authenticate in the isolated browser window.'
      : 'Detected platform verification or anti-bot risk signal; automation halted cleanly without attempting any bypass.',
  }
}

export function createPlatformAnalyticsCollector({
  platform,
  urlPatterns = [],
  resolveTargetUrl,
  parseNetworkResponses,
  extractDomAndSsr,
  scrollSteps = 3,
  waitAfterNavMs = 1800,
  navTimeoutMs = undefined,
  navPollMs = 250,
}) {
  return {
    platform,

    async collect({
      driver,
      account,
      profile,
      target = null,
      headless = true,
      autoClose = 'pool',
      maxScrolls = scrollSteps,
      scrollDelayRangeMs = [550, 900],
      scrollDeltaRange = [620, 860],
      cdpSession = undefined,
      sessionPool = null,
      proxySignature = '',
      hasProxy = false,
      blockMedia = true,
      isProfileRunning = undefined,
      navTimeoutMs: collectNavTimeoutMs = navTimeoutMs,
      navPollMs: collectNavPollMs = navPollMs,
      logger = undefined,
    } = {}) {
      const profileId = profile?.id || account?.profileId
      if (!profileId) {
        throw new SocialError('invalid-input', `Account "${account?.handle || account?.id}" has no bound browser profile`)
      }

      const targetUrl = typeof resolveTargetUrl === 'function'
        ? resolveTargetUrl(account, profile, target)
        : (PLATFORM_MANAGE_URLS[platform] || PLATFORM_LOGIN_URLS[platform])
      if (!targetUrl || !sanitizeSafeHttpUrl(targetUrl)) {
        throw new SocialError('invalid-input', `Unable to resolve safe target URL for ${platform}`)
      }

      let urlHint = ''
      try { urlHint = new URL(targetUrl).hostname } catch (err) {
        logger?.debug?.('omnimux-social: collector urlHint parse warning', { targetUrl, error: err?.message })
      }

      const executeWithCdp = async (cdp, { cdpError = null, launchError = null, previousHref = '' } = {}) => {
        if (!cdp) {
          const reasonCode = cdpError?.reasonCode
            || (launchError instanceof SocialError && launchError.code ? launchError.code : 'cdp_unavailable')
          const message = cdpError?.message
            || (launchError instanceof Error && launchError.message
              ? launchError.message
              : `Isolated CDP session unavailable for ${platform}; ensure runtime core is installed and running.`)
          return {
            ok: false,
            status: 'failed',
            reasonCode,
            source: 'local_browser',
            profileStats: null,
            profileInfo: null,
            items: [],
            message,
          }
        }

        let capture = null
        let mediaBlocked = false
        try {
          if (blockMedia !== false && typeof cdp.setBlockedMedia === 'function') {
            mediaBlocked = Boolean(await cdp.setBlockedMedia(true).catch(() => false))
          }
          if (typeof cdp.createNetworkCapture === 'function') {
            capture = cdp.createNetworkCapture({ urlPatterns, maxEntries: 90, platform })
            await capture.start()
          }

          if (typeof cdp.call === 'function') {
            await cdp.call('Page.navigate', { url: targetUrl }).catch((err) => {
              logger?.warn?.('omnimux-social: collector Page.navigate warning', {
                profileId,
                targetUrl,
                error: err instanceof Error ? err.message : String(err),
              })
              return null
            })
          }
          const effectiveNavTimeoutMs = resolveAdaptiveNavTimeoutMs({
            platform,
            hasProxy: Boolean(hasProxy),
            explicitMs: collectNavTimeoutMs,
          })
          const navState = await waitForPageNavigationReady(cdp, {
            timeoutMs: effectiveNavTimeoutMs,
            settleMs: waitAfterNavMs > 0 ? Math.min(waitAfterNavMs, 1_500) : 0,
            pollMs: collectNavPollMs,
            previousHref,
            targetUrl,
          })
          if (navState.wafDetected) {
            return {
              ok: false,
              status: 'needs_human_auth',
              reasonCode: 'needs_human_auth',
              riskCategory: 'risk',
              verificationUrl: sanitizePlatformVerificationUrl(platform, targetUrl),
              source: 'local_browser',
              profileStats: null,
              profileInfo: null,
              items: [],
              message: 'Detected anti-bot or verification gate; automation halted cleanly without attempting any bypass.',
            }
          }

          const earlySignals = capture?.getRiskSignals?.() || []
          if (earlySignals.length > 0) {
            return buildOutcomeFromRiskSignal(earlySignals[0], { platform, fallbackUrl: targetUrl })
          }

          const snap = await readPageTextSnapshot(cdp, driver, profileId, targetUrl, logger)
          const challenge = detectHumanAuthChallenge(snap)
          if (challenge.detected) {
            return {
              ok: false,
              status: 'needs_human_auth',
              reasonCode: 'needs_human_auth',
              riskCategory: 'risk',
              verificationUrl: sanitizePlatformVerificationUrl(platform, challenge.verificationUrl || snap?.url || targetUrl),
              source: 'local_browser',
              profileStats: null,
              profileInfo: null,
              items: [],
              message: challenge.message,
            }
          }

          const steps = Math.max(0, Math.min(8, Number(maxScrolls ?? scrollSteps)))
          if (steps > 0 && typeof cdp.scrollWindow === 'function') {
            let prevHeight = await readObservableScrollHeight(cdp)
            let prevCapCount = await readCapturedCount(capture)
            let zeroGrowthStreak = 0
            for (let i = 0; i < steps; i += 1) {
              const midSignals = capture?.getRiskSignals?.() || []
              if (midSignals.length > 0) {
                return buildOutcomeFromRiskSignal(midSignals[0], { platform, fallbackUrl: snap?.url || targetUrl })
              }
              const deltaY = jitterBetween(scrollDeltaRange)
              const delayMs = jitterBetween(scrollDelayRangeMs)
              await cdp.scrollWindow({ steps: 1, deltaY, delayMs: 0 })
              if (delayMs > 0) await sleep(delayMs)
              const postSignals = capture?.getRiskSignals?.() || []
              if (postSignals.length > 0) {
                return buildOutcomeFromRiskSignal(postSignals[0], { platform, fallbackUrl: snap?.url || targetUrl })
              }
              const nextHeight = await readObservableScrollHeight(cdp)
              const nextCapCount = await readCapturedCount(capture)
              const heightObservable = prevHeight !== null && nextHeight !== null
              const capObservable = prevCapCount !== null && nextCapCount !== null
              if (heightObservable || capObservable) {
                const heightGrew = heightObservable && nextHeight > prevHeight
                const netGrew = capObservable && nextCapCount > prevCapCount
                if (!heightGrew && !netGrew) {
                  zeroGrowthStreak += 1
                  if (zeroGrowthStreak >= 2) break
                } else {
                  zeroGrowthStreak = 0
                }
              }
              if (nextHeight !== null) prevHeight = nextHeight
              if (nextCapCount !== null) prevCapCount = nextCapCount
            }
          } else if (steps > 0) {
            await sleep(500)
          }

          const responses = capture ? await capture.stop() : []
          const finalSignals = capture?.getRiskSignals?.() || []
          capture = null
          if (finalSignals.length > 0) {
            return buildOutcomeFromRiskSignal(finalSignals[0], { platform, fallbackUrl: snap?.url || targetUrl })
          }
          const netParsed = typeof parseNetworkResponses === 'function'
            ? (parseNetworkResponses(responses, { account, target, snap, targetUrl }) || {})
            : {}
          const domSsrParsed = typeof extractDomAndSsr === 'function'
            ? (await extractDomAndSsr({ cdp, account, target, snap, targetUrl, netParsed }) || {})
            : {}

          const mergedItems = dedupeWorks([
            ...(Array.isArray(domSsrParsed.items) ? domSsrParsed.items : []),
            ...(Array.isArray(netParsed.items) ? netParsed.items : []),
          ])
          const mergedStats = mergeProfileStats(netParsed.profileStats, domSsrParsed.profileStats)
          const mergedProfileInfo = mergeProfileInfo(netParsed.profileInfo, domSsrParsed.profileInfo)
          const hasProfileInfo = Boolean(
            mergedProfileInfo.nickname ||
            mergedProfileInfo.bio ||
            mergedProfileInfo.avatarUrl ||
            mergedProfileInfo.canonicalId
          )
          const hasSignal = mergedItems.length > 0
            || mergedStats.followerCount != null
            || mergedStats.worksCount != null
            || mergedStats.totalLikes != null
            || hasProfileInfo

          if (!hasSignal) {
            return {
              ok: false,
              status: 'failed',
              reasonCode: 'no_analytics_payload',
              source: 'local_browser',
              profileStats: mergedStats,
              profileInfo: mergedProfileInfo,
              items: [],
              message: `No works or profile stats captured from ${platform} in isolated browser context.`,
            }
          }

          return {
            ok: true,
            status: 'ok',
            source: netParsed.items?.length ? 'cdp_network' : (domSsrParsed.source || 'cdp_dom_ssr'),
            reasonCode: null,
            profileStats: mergedStats,
            profileInfo: mergedProfileInfo,
            items: mergedItems,
            message: `Collected ${mergedItems.length} works from ${platform}.`,
          }
        } finally {
          if (capture) {
            await capture.stop().catch((err) => {
              logger?.warn?.('omnimux-social: collector capture.stop cleanup warning', {
                error: err instanceof Error ? err.message : String(err),
              })
            })
          }
          if (mediaBlocked && typeof cdp.setBlockedMedia === 'function') {
            await cdp.setBlockedMedia(false).catch((err) => {
              logger?.warn?.('omnimux-social: collector setBlockedMedia(false) cleanup warning', {
                error: err instanceof Error ? err.message : String(err),
              })
            })
          }
        }
      }

      if (sessionPool && typeof sessionPool.withSession === 'function' && !cdpSession) {
        return sessionPool.withSession({
          profileId,
          profile,
          headless: headless !== false,
          autoClose,
          urlHint: urlHint || platform,
          proxySignature,
          purpose: 'analytics',
          isProfileRunning,
        }, async (lease) => {
          const outcome = await executeWithCdp(lease.cdp, {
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
      let reused = Boolean(isProfileRunning ?? (profile?.running === true || profile?.status === 'running'))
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
              logger?.warn?.('omnimux-social: collector launchProfile failed', {
                profileId,
                platform,
                error: err instanceof Error ? err.message : String(err),
              })
            }
            if (launched?.reused) reused = true
            if (!launchError && typeof driver?.openCdpPage === 'function') {
              if (reused) {
                const controlCdp = await driver.openCdpPage({
                  profileId,
                  background: headless !== false,
                  urlHint: urlHint || platform,
                }).catch((err) => {
                  logger?.warn?.('omnimux-social: collector openCdpPage control attach warning', {
                    profileId,
                    error: err instanceof Error ? err.message : String(err),
                  })
                  return null
                })
                if (controlCdp && typeof controlCdp.callBrowser === 'function') {
                  const created = await controlCdp.callBrowser('Target.createTarget', { url: 'about:blank' }).catch((err) => {
                    logger?.warn?.('omnimux-social: collector Target.createTarget warning', {
                      profileId,
                      error: err instanceof Error ? err.message : String(err),
                    })
                    return null
                  })
                  if (created?.targetId) {
                    tempTargetId = created.targetId
                    const attached = await driver.openCdpPage({
                      profileId,
                      background: headless !== false,
                      targetId: tempTargetId,
                    }).catch((err) => {
                      logger?.warn?.('omnimux-social: collector temp tab attach warning', {
                        profileId,
                        targetId: tempTargetId,
                        error: err instanceof Error ? err.message : String(err),
                      })
                      return null
                    })
                    if (!attached) {
                      await controlCdp.callBrowser('Target.closeTarget', { targetId: tempTargetId }).catch((err) => {
                        logger?.warn?.('omnimux-social: collector temp tab cleanup closeTarget warning', {
                          profileId,
                          targetId: tempTargetId,
                          error: err instanceof Error ? err.message : String(err),
                        })
                      })
                      tempTargetId = null
                    }
                    await controlCdp.dispose?.().catch((err) => {
                      logger?.warn?.('omnimux-social: collector controlCdp dispose warning', {
                        profileId,
                        error: err instanceof Error ? err.message : String(err),
                      })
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
                  urlHint: urlHint || platform,
                }).catch((err) => {
                  logger?.warn?.('omnimux-social: collector openCdpPage warning', {
                    profileId,
                    error: err instanceof Error ? err.message : String(err),
                  })
                  return null
                })
              }
              ownsCdp = Boolean(cdp)
            }
          } else {
            if (typeof driver?.openUrl === 'function') {
              const opened = await driver.openUrl({
                profileId,
                url: targetUrl,
                background: headless !== false,
                cdp: true,
                reuseIfRunning: true,
              }).catch((err) => {
                launchError = err
                logger?.warn?.('omnimux-social: collector openUrl warning', {
                  profileId,
                  error: err instanceof Error ? err.message : String(err),
                })
                return null
              })
              if (opened?.reused) reused = true
            }
            if (typeof driver?.openCdpPage === 'function') {
              cdp = await driver.openCdpPage({
                profileId,
                background: headless !== false,
                urlHint: urlHint || platform,
              }).catch((err) => {
                logger?.warn?.('omnimux-social: collector openCdpPage fallback warning', {
                  profileId,
                  error: err instanceof Error ? err.message : String(err),
                })
                return null
              })
              ownsCdp = Boolean(cdp)
            }
          }
        }

        const outcome = await executeWithCdp(cdp, { launchError })
        resultStatus = outcome.status
        return outcome
      } finally {
        if (ownsCdp && cdp) {
          if (tempTargetId && typeof cdp.callBrowser === 'function') {
            await cdp.callBrowser('Target.closeTarget', { targetId: tempTargetId }).catch((err) => {
              logger?.warn?.('omnimux-social: collector Target.closeTarget warning', {
                targetId: tempTargetId,
                error: err instanceof Error ? err.message : String(err),
              })
            })
          }
          await cdp.dispose?.().catch((err) => {
            logger?.warn?.('omnimux-social: collector cdp.dispose warning', {
              error: err instanceof Error ? err.message : String(err),
            })
          })
        }
        if (
          !reused &&
          autoClose !== false &&
          (headless !== false || resultStatus !== 'needs_human_auth') &&
          typeof driver?.stopProfile === 'function'
        ) {
          await driver.stopProfile({ id: profileId }).catch((err) => {
            logger?.warn?.('omnimux-social: collector stopProfile cleanup warning', {
              profileId,
              error: err instanceof Error ? err.message : String(err),
            })
          })
        }
      }
    },
  }
}
