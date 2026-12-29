import { urlMatchesDomains } from 'dsh-ui-kit/social-platforms'
import { resolveAdaptiveNavTimeoutMs, waitForPageNavigationReady } from '../analytics/collectors/common.js'
import { PLATFORM_MANAGE_URLS } from '../constants.js'
import { PLATFORM_LOGIN_SPECS } from './login-flow.js'
import {
  PROBE_BACKOFF_MS,
  createProbeStateStore,
  probeFailureBackoff,
  resetLoginProbeBackoff,
} from './probe-state.js'

export { createProbeStateStore, resetLoginProbeBackoff }

const LOGIN_GATE_RE = /\/(?:login|signin|i\/flow\/login|accounts\/login|servicelogin|challenge|verify|checkpoint|passport)\b/i
const TIKTOK_ABOUT_RE = /^https?:\/\/(?:www\.)?tiktok\.com\/about(?:[/?#]|$)/i
const GEO_BLOCKED_TEXT_RE = /(?:not available in your (?:country|region)|service is unavailable in your region|app isn'?t available in your country|当前地区暂不支持|所在地区不可用|地区限制)/i
const AUTH_TEXT_RE = /(?:verify you are human|two-factor verification|security verification|扫码登录|安全验证|滑块验证)/i

async function recordProbeFailure(accountId, currentMs, { lastError = '', lastExitKey = null, probeStateStore = null, logger = null } = {}) {
  if (!accountId) return null
  const prev = probeFailureBackoff.get(accountId)
  const failures = (prev?.failures || 0) + 1
  const delay = PROBE_BACKOFF_MS[Math.min(failures - 1, PROBE_BACKOFF_MS.length - 1)]
  const retryAfterMs = currentMs + delay
  probeFailureBackoff.set(accountId, { failures, retryAfterMs, lastError, lastExitKey })
  if (probeStateStore && typeof probeStateStore.recordFailure === 'function') {
    await probeStateStore
      .recordFailure(accountId, { failures, retryAfterMs, lastError, lastExitKey, nowMs: currentMs })
      .catch((err) => {
        logger?.warn?.('omnimux-social: probe state persist warning', {
          error: err instanceof Error ? err.message : String(err),
        })
      })
  }
  return retryAfterMs
}

async function clearAccountBackoff(accountId, probeStateStore, logger = null) {
  if (!accountId) return
  probeFailureBackoff.delete(accountId)
  if (probeStateStore && typeof probeStateStore.clear === 'function') {
    await probeStateStore.clear(accountId).catch((err) => {
      logger?.warn?.('omnimux-social: probe state clear warning', {
        error: err instanceof Error ? err.message : String(err),
      })
    })
  }
}

function hasPlatformAuthCookie(platform, cookies = []) {
  const authCookies = PLATFORM_LOGIN_SPECS[platform]?.authCookies || []
  if (!Array.isArray(cookies) || cookies.length === 0 || authCookies.length === 0) return false
  const names = new Set(
    cookies
      .filter((c) => c && c.name && String(c.value || '').trim())
      .map((c) => String(c.name)),
  )
  return authCookies.some((name) => names.has(name))
}

function evaluateProbeSignals({ account, pageUrl = '', pageText = '', cookies = [], requireCookieOnEmpty = false, probedAt }) {
  if (GEO_BLOCKED_TEXT_RE.test(pageText)) {
    return {
      loginState: account.loginState === 'logged_in' ? 'logged_in' : (account.loginState || 'unknown'),
      regionBlocked: true,
      probedAt,
      reason: '当前代理出口地区受限，未误判为登录失效；请切换代理地区后重试',
    }
  }
  if (LOGIN_GATE_RE.test(pageUrl) || AUTH_TEXT_RE.test(pageText)) {
    return {
      loginState: 'needs_login',
      probedAt,
      reason: '检测到登录或人机验证页，请在浏览窗内手动完成验证与登录',
    }
  }
  if (account.platform === 'tiktok' && TIKTOK_ABOUT_RE.test(pageUrl)) {
    return {
      loginState: 'needs_login',
      probedAt,
      reason: 'TikTok 跳转至 /about 访客介绍页，当前登录态已失效，请重新登录',
    }
  }
  if (hasPlatformAuthCookie(account.platform, cookies)) {
    return {
      loginState: 'logged_in',
      probedAt,
      reason: `容器内 ${account.platform} 鉴权 Cookie 有效`,
    }
  }
  if (requireCookieOnEmpty) {
    return {
      loginState: 'needs_login',
      probedAt,
      reason: `未检测到 ${account.platform} 有效登录 Cookie，请重新登录`,
    }
  }
  return {
    loginState: 'logged_in',
    probedAt,
    reason: `容器内 ${account.platform} 会话活跃`,
  }
}

/**
 * Read-only session/login probe through the isolated browser driver.
 * Never bypasses CAPTCHA/2FA or mutates credentials.
 */
export async function probeAccountLogin({
  account,
  driver,
  sessionPool = null,
  probeStateStore = null,
  exitKey = null,
  silentProbe = false,
  force = false,
  navTimeoutMs = undefined,
  navPollMs = 150,
  navSettleMs = 300,
  now = () => new Date().toISOString(),
  nowMs = () => Date.now(),
  logger,
} = {}) {
  const probedAt = now()
  const currentMs = Number(nowMs())
  if (!account.profileId) {
    await clearAccountBackoff(account.id, probeStateStore, logger)
    return {
      loginState: 'needs_login',
      probedAt,
      reason: '未绑定独立指纹容器，需先绑定容器并在真实窗口登录',
    }
  }

  const storedBackoff = probeStateStore && typeof probeStateStore.get === 'function'
    ? await probeStateStore.get(account.id).catch(() => null)
    : null
  const activeBackoff = storedBackoff || probeFailureBackoff.get(account.id) || null
  if (activeBackoff && exitKey && activeBackoff.lastExitKey && activeBackoff.lastExitKey !== exitKey) {
    await clearAccountBackoff(account.id, probeStateStore, logger)
  } else {
    if (storedBackoff && !probeFailureBackoff.has(account.id)) {
      probeFailureBackoff.set(account.id, {
        failures: storedBackoff.failures || 1,
        retryAfterMs: storedBackoff.retryAfterMs || 0,
        lastError: storedBackoff.lastError || '',
        lastExitKey: storedBackoff.lastExitKey || null,
      })
    }
    if (!force && account?.id) {
      const backoff = probeFailureBackoff.get(account.id)
      if (backoff && currentMs < backoff.retryAfterMs) {
        return {
          loginState: account.loginState === 'logged_in' ? 'logged_in' : (account.loginState || 'unknown'),
          probedAt,
          backedOff: true,
          retryAfterMs: backoff.retryAfterMs,
          reason: `探活处于指数退避冷却中，请 ${Math.ceil((backoff.retryAfterMs - currentMs) / 1000)} 秒后重试`,
        }
      }
    }
  }

  const effectiveNavTimeoutMs = resolveAdaptiveNavTimeoutMs({
    platform: account.platform,
    hasProxy: Boolean(account.proxyId || exitKey),
    explicitMs: navTimeoutMs,
  })

  const runtime = await driver.getRuntimeStatus()
  if (!runtime?.sidecar?.running) {
    return {
      loginState: account.loginState || 'unknown',
      probedAt,
      reason: '浏览器 Sidecar 未运行，已保留当前登录状态',
    }
  }

  try {
    const { profiles } = await driver.listProfiles()
    const profile = profiles.find((p) => p.id === account.profileId)
    if (!profile) {
      await clearAccountBackoff(account.id, probeStateStore, logger)
      return {
        loginState: 'needs_login',
        probedAt,
        reason: `绑定容器 ${account.profileId} 不存在`,
      }
    }
    const isRunning = profile.running === true || profile.status === 'running'
    const hosts = PLATFORM_LOGIN_SPECS[account.platform]?.hosts || []

    if (!isRunning) {
      if (silentProbe === true && sessionPool && typeof sessionPool.withSession === 'function') {
        const homeUrl = PLATFORM_MANAGE_URLS[account.platform] || (hosts[0] ? `https://${hosts[0]}/` : '')
        const outcome = await sessionPool.withSession(
          {
            profileId: profile.id,
            profile,
            headless: true,
            autoClose: 'pool',
            urlHint: hosts[0] || account.platform,
            purpose: 'login_probe',
            isProfileRunning: false,
          },
          async (lease) => {
            if (!lease?.cdp) {
              throw new Error(lease?.cdpError?.message || 'CDP session unavailable during silent probe')
            }
            let mainDocStatus = 0
            const offDocStatus = typeof lease.cdp.onEvent === 'function'
              ? lease.cdp.onEvent('Network.responseReceived', (params) => {
                  if (params?.type === 'Document') {
                    const st = Number(params?.response?.status || 0)
                    if (st > 0) mainDocStatus = st
                  }
                })
              : null
            try {
              if (homeUrl && typeof lease.cdp.call === 'function') {
                await lease.cdp.call('Page.navigate', { url: homeUrl })
                await waitForPageNavigationReady(lease.cdp, {
                  timeoutMs: effectiveNavTimeoutMs,
                  settleMs: navSettleMs,
                  pollMs: navPollMs,
                  previousHref: lease.previousHref || '',
                  targetUrl: homeUrl,
                }).catch(() => null)
              }
              if (mainDocStatus === 429 || mainDocStatus >= 500) {
                const retryAfterMs = await recordProbeFailure(account.id, currentMs, {
                  lastError: `http_${mainDocStatus}`,
                  lastExitKey: exitKey,
                  probeStateStore,
                  logger,
                })
                lease.markStatus?.('failed')
                return {
                  loginState: account.loginState === 'logged_in' ? 'logged_in' : 'unknown',
                  probedAt,
                  backoffApplied: true,
                  retryAfterMs,
                  httpStatus: mainDocStatus,
                  reason: `平台临时响应 HTTP ${mainDocStatus}，已保留原登录态并进入退避冷却`,
                }
              }
              if (mainDocStatus === 401) {
                lease.markStatus?.('needs_login')
                return {
                  loginState: 'needs_login',
                  probedAt,
                  httpStatus: 401,
                  reason: '平台返回 HTTP 401 未授权，请重新登录',
                }
              }
              const pageState = typeof lease.cdp.evalMain === 'function'
                ? await lease.cdp.evalMain('({ url: String(location.href || ""), text: String(document.body && document.body.innerText || "").slice(0, 1200) })').catch(() => null)
                : null
              const cookies = typeof lease.cdp.getCookies === 'function'
                ? await lease.cdp.getCookies(homeUrl ? [homeUrl] : []).catch(() => [])
                : []
              const res = evaluateProbeSignals({
                account,
                pageUrl: String(pageState?.url || homeUrl || ''),
                pageText: String(pageState?.text || ''),
                cookies,
                requireCookieOnEmpty: typeof lease.cdp.getCookies === 'function',
                probedAt,
              })
              lease.markStatus?.(res.regionBlocked ? 'failed' : (res.loginState === 'logged_in' ? 'ok' : res.loginState))
              return res
            } finally {
              offDocStatus?.()
            }
          },
        )
        if (outcome?.regionBlocked) {
          await recordProbeFailure(account.id, currentMs, {
            lastError: 'region_blocked',
            lastExitKey: exitKey,
            probeStateStore,
            logger,
          })
        } else if (!outcome?.backoffApplied) {
          await clearAccountBackoff(account.id, probeStateStore, logger)
        }
        return outcome
      }

      await clearAccountBackoff(account.id, probeStateStore, logger)
      return {
        loginState: account.loginState === 'logged_in' ? 'logged_in' : (account.loginState || 'needs_login'),
        probedAt,
        reason: '容器当前未启动；已保留原登录状态，可通过静默探活或手动窗口复核',
      }
    }

    const snapshot = typeof driver.readPage === 'function'
      ? await driver.readPage({ profileId: profile.id }).catch(() => null)
      : null
    const pages = snapshot?.pages?.length
      ? snapshot.pages
      : await driver.listOpenPages({ profileId: profile.id })
    const matchedPage = pages.find((page) => urlMatchesDomains(String(page?.url || ''), hosts, { allowSchemeless: true }))
    if (!matchedPage) {
      await clearAccountBackoff(account.id, probeStateStore, logger)
      return {
        loginState: account.loginState || 'unknown',
        probedAt,
        reason: '容器已运行，但当前未打开对应平台标签页',
      }
    }

    const res = evaluateProbeSignals({
      account,
      pageUrl: String(matchedPage.url || snapshot?.url || ''),
      pageText: String(matchedPage.text || snapshot?.text || ''),
      cookies: Array.isArray(matchedPage.cookies) ? matchedPage.cookies : [],
      requireCookieOnEmpty: false,
      probedAt,
    })
    if (res.regionBlocked) {
      await recordProbeFailure(account.id, currentMs, {
        lastError: 'region_blocked',
        lastExitKey: exitKey,
        probeStateStore,
        logger,
      })
    } else {
      await clearAccountBackoff(account.id, probeStateStore, logger)
    }
    return res
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const retryAfterMs = await recordProbeFailure(account?.id, currentMs, {
      lastError: msg,
      lastExitKey: exitKey,
      probeStateStore,
      logger,
    })
    logger?.warn?.('omnimux-social: probeAccountLogin failed', {
      accountId: account?.id,
      retryAfterMs,
      error: msg,
    })
    return {
      loginState: account.loginState === 'logged_in' ? 'logged_in' : 'unknown',
      probedAt,
      ...(retryAfterMs ? { backoffApplied: true, retryAfterMs } : {}),
      reason: `登录态探测失败：${msg}`,
    }
  }
}
