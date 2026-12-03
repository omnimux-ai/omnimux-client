import { PLATFORM_LOGIN_URLS, PLATFORM_MANAGE_URLS } from '../../constants.js'
import { SocialError } from '../../errors.js'
import { detectHumanAuthChallenge, sleep } from '../../publish/adapters/common.js'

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
  const m = s.match(/^([+-]?\d+(?:\.\d+)?)\s*(k|m|b|w|万|亿)?(?![a-z])/i) || s.match(/([+-]?\d+(?:\.\d+)?)\s*(k|m|b|w|万|亿)?(?![a-z])/i)
  if (!m) return null
  const base = Number(m[1])
  if (!Number.isFinite(base) || base < 0) return null
  const unit = (m[2] || '').toLowerCase()
  const mult = unit === 'k'
    ? 1_000
    : unit === 'w' || unit === '万'
      ? 10_000
      : unit === 'm'
        ? 1_000_000
        : unit === '亿'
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

export function cleanHandleSegment(handle) {
  return String(handle || '').trim().replace(/^@+/, '')
}

export function firstFiniteMetric(...candidates) {
  for (const raw of candidates) {
    const parsed = parseHumanCount(raw)
    if (parsed !== null) return parsed
  }
  return null
}

export function dedupeWorks(items = []) {
  const byId = new Map()
  for (const item of items) {
    if (!item?.itemId) continue
    const prev = byId.get(item.itemId)
    if (!prev) {
      byId.set(item.itemId, item)
      continue
    }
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

async function readPageTextSnapshot(cdp, driver, profileId, targetUrl) {
  if (cdp) {
    try {
      const snap = await cdp.evalMain(`(() => ({
        url: String(location.href || ''),
        title: String(document.title || ''),
        text: document.body ? String(document.body.innerText || '').slice(0, 4000) : '',
      }))()`)
      if (snap?.url) return snap
    } catch {
      // Fall back to driver IPC snapshot below
    }
  }
  if (typeof driver?.readPage === 'function') {
    return driver.readPage({ profileId, url: targetUrl }).catch(() => ({ url: '', title: '', text: '' }))
  }
  return { url: '', title: '', text: '' }
}

/**
 * Shared CDP isolated-world browser collector template for all 10 platforms:
 * 1. Launches isolated profile (`reuseIfRunning: true, cdp: true`) and opens loopback CDP session.
 * 2. Arms `Network.enable` capture BEFORE navigating so initial SSR + XHR/GraphQL responses are recorded.
 * 3. Checks `detectHumanAuthChallenge` and never bypasses CAPTCHA/2FA/login gates.
 * 4. Scrolls window to collect paginated payloads, evaluates SSR + DOM fallback in isolated world,
 *    and invokes platform-specific clean-room parsers.
 * 5. Always closes network capture, CDP socket, and background browser in `finally`.
 */
export function createPlatformAnalyticsCollector({
  platform,
  urlPatterns = [],
  resolveTargetUrl,
  parseNetworkResponses,
  extractDomAndSsr,
  scrollSteps = 3,
  waitAfterNavMs = 1800,
}) {
  return {
    platform,

    async collect({
      driver,
      account,
      profile,
      headless = true,
      autoClose = true,
      maxScrolls = scrollSteps,
      cdpSession = undefined,
    } = {}) {
      const profileId = profile?.id || account?.profileId
      if (!profileId) {
        throw new SocialError('invalid-input', `Account "${account?.handle || account?.id}" has no bound browser profile`)
      }

      const targetUrl = typeof resolveTargetUrl === 'function'
        ? resolveTargetUrl(account, profile)
        : (PLATFORM_MANAGE_URLS[platform] || PLATFORM_LOGIN_URLS[platform])

      let cdp = cdpSession
      let ownsCdp = false
      let capture = null
      let resultStatus = 'failed'

      try {
        if (!cdp) {
          if (typeof driver?.openUrl === 'function') {
            await driver.openUrl({
              profileId,
              url: targetUrl,
              background: headless !== false,
              cdp: true,
              reuseIfRunning: true,
            }).catch(() => null)
          }
          if (typeof driver?.openCdpPage === 'function') {
            let hint = ''
            try { hint = new URL(targetUrl).hostname } catch {}
            cdp = await driver.openCdpPage({
              profileId,
              background: headless !== false,
              urlHint: hint || platform,
            }).catch(() => null)
            ownsCdp = Boolean(cdp)
          }
        }

        if (!cdp) {
          return {
            ok: false,
            status: 'failed',
            reasonCode: 'cdp_unavailable',
            source: 'local_browser',
            profileStats: null,
            items: [],
            message: `Isolated CDP session unavailable for ${platform}; ensure runtime core is installed and running.`,
          }
        }

        if (typeof cdp.createNetworkCapture === 'function') {
          capture = cdp.createNetworkCapture({ urlPatterns, maxEntries: 90 })
          await capture.start()
        }

        if (typeof cdp.call === 'function') {
          await cdp.call('Page.navigate', { url: targetUrl }).catch(() => null)
        }
        await sleep(waitAfterNavMs)

        const snap = await readPageTextSnapshot(cdp, driver, profileId, targetUrl)
        const challenge = detectHumanAuthChallenge(snap)
        if (challenge.detected) {
          resultStatus = 'needs_human_auth'
          return {
            ok: false,
            status: 'needs_human_auth',
            reasonCode: 'needs_human_auth',
            source: 'local_browser',
            profileStats: null,
            items: [],
            message: challenge.message,
          }
        }

        const steps = Math.max(0, Math.min(8, Number(maxScrolls ?? scrollSteps)))
        if (steps > 0 && typeof cdp.scrollWindow === 'function') {
          await cdp.scrollWindow({ steps, deltaY: 720, delayMs: 650 })
        } else if (steps > 0) {
          await sleep(500)
        }

        const responses = capture ? await capture.stop() : []
        const netParsed = typeof parseNetworkResponses === 'function'
          ? (parseNetworkResponses(responses, { account, snap, targetUrl }) || {})
          : {}
        const domSsrParsed = typeof extractDomAndSsr === 'function'
          ? (await extractDomAndSsr({ cdp, account, snap, targetUrl, netParsed }) || {})
          : {}

        const mergedItems = dedupeWorks([
          ...(Array.isArray(domSsrParsed.items) ? domSsrParsed.items : []),
          ...(Array.isArray(netParsed.items) ? netParsed.items : []),
        ])
        const mergedStats = mergeProfileStats(netParsed.profileStats, domSsrParsed.profileStats)
        const hasSignal = mergedItems.length > 0
          || mergedStats.followerCount != null
          || mergedStats.worksCount != null
          || mergedStats.totalLikes != null

        if (!hasSignal) {
          resultStatus = 'failed'
          return {
            ok: false,
            status: 'failed',
            reasonCode: 'no_analytics_payload',
            source: 'local_browser',
            profileStats: mergedStats,
            items: [],
            message: `No works or profile stats captured from ${platform} in isolated browser context.`,
          }
        }

        resultStatus = 'ok'
        return {
          ok: true,
          status: 'ok',
          source: netParsed.items?.length ? 'cdp_network' : (domSsrParsed.source || 'cdp_dom_ssr'),
          reasonCode: null,
          profileStats: mergedStats,
          items: mergedItems,
          message: `Collected ${mergedItems.length} works from ${platform}.`,
        }
      } finally {
        await capture?.stop?.().catch(() => {})
        if (ownsCdp) {
          await cdp?.dispose?.().catch(() => {})
        }
        if (
          autoClose !== false &&
          (headless !== false || resultStatus !== 'needs_human_auth') &&
          typeof driver?.stopProfile === 'function'
        ) {
          await driver.stopProfile({ id: profileId }).catch(() => {})
        }
      }
    },
  }
}
