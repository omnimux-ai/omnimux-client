import { randomUUID } from 'node:crypto'
import { normalizePlatformId, urlMatchesDomains } from 'dsh-ui-kit/social-platforms'
import { PLATFORM_LOGIN_URLS, SUPPORTED_PLATFORMS } from '../constants.js'
import { SocialError } from '../errors.js'
import { resetLoginProbeBackoff } from './probe-state.js'
import { assertAccountAgentUsable, assertDevicesAgentUsable } from './permission.js'
import { containsLeakedSecret, sanitizeSafeHttpUrl } from '../redact.js'

const SUPPORTED_SET = new Set(SUPPORTED_PLATFORMS)

function sanitizePublicUrl(raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    const clean = `${parsed.origin}${parsed.pathname}`
    return containsLeakedSecret(clean) ? '' : clean
  } catch {
    return ''
  }
}

function cleanAvatar(...candidates) {
  for (const raw of candidates) {
    const clean = sanitizeSafeHttpUrl(raw)
    if (clean) return clean
  }
  return null
}

const COMMON_DOM_COLLECTOR = `(() => {
  const href = String(location.href || '');
  const title = String(document.title || '');
  const bodyText = document.body ? String(document.body.innerText || '').slice(0, 1200) : '';
  const safeText = (sel) => {
    const el = document.querySelector(sel);
    return el ? String(el.textContent || '').trim() : '';
  };
  const safeAttr = (sel, attr) => {
    const el = document.querySelector(sel);
    return el ? String(el.getAttribute(attr) || '').trim() : '';
  };
  let extra = {};
  const pickStr = (...vals) => vals.find((v) => typeof v === 'string' && v.trim()) || '';
  try {
    const univ = document.querySelector('#__UNIVERSAL_DATA_FOR_REHYDRATION__');
    if (univ && univ.textContent) {
      const parsed = JSON.parse(univ.textContent);
      const user = parsed?.['__DEFAULT_SCOPE__']?.['webapp.app-context']?.user;
      if (user && (user.uniqueId || user.nickName || user.uid || user.secUid)) {
        extra.tiktokUser = {
          uniqueId: user.uniqueId || '',
          nickName: user.nickName || '',
          uid: String(user.uid || user.secUid || ''),
          avatarUrl: pickStr(user.avatarThumb, user.avatarMedium, user.avatarLarger, Array.isArray(user.avatarUri) ? user.avatarUri[0] : ''),
        };
      }
    }
  } catch {}
  try {
    const render = document.querySelector('#RENDER_DATA');
    if (render && render.textContent) {
      const decoded = decodeURIComponent(render.textContent);
      const nick = decoded.match(/"nickname"\\s*:\\s*"([^"]+)"/)?.[1] || '';
      const uid = decoded.match(/"uid"\\s*:\\s*"?(\\d+)"?/)?.[1] || '';
      const uniqueId = decoded.match(/"unique_id"\\s*:\\s*"([^"]+)"/)?.[1] || '';
      const avatarUrl = decoded.match(/"avatar_thumb"\\s*:\\s*\\{[^}]*"url_list"\\s*:\\s*\\[\\s*"([^"]+)"/)?.[1] || '';
      if (nick || uid || uniqueId) extra.douyinUser = { nick, uid, uniqueId, avatarUrl };
    }
  } catch {}
  try {
    const scripts = Array.from(document.scripts || []).map((s) => s.textContent || '').filter((t) => t.includes('__INITIAL_STATE__'));
    for (const txt of scripts) {
      const redId = txt.match(/"redId"\\s*:\\s*"([^"]+)"/)?.[1] || '';
      const nickname = txt.match(/"nickname"\\s*:\\s*"([^"]+)"/)?.[1] || '';
      const userId = txt.match(/"userId"\\s*:\\s*"([^"]+)"/)?.[1] || '';
      const avatarUrl = txt.match(/"(?:images|imageb)"\\s*:\\s*"(https?:[^"]+)"/)?.[1] || '';
      if (redId || nickname || userId) {
        extra.xhsUser = { redId, nickname, userId, avatarUrl };
        break;
      }
    }
  } catch {}
  return {
    url: href,
    title,
    bodyText,
    xProfileHref: safeAttr('a[data-testid="AppTabBar_Profile_Link"][href^="/"]', 'href'),
    xSwitcherText: safeText('[data-testid="SideNav_AccountSwitcher_Button"]'),
    xAvatarSrc: safeAttr('[data-testid="SideNav_AccountSwitcher_Button"] img, a[data-testid="AppTabBar_Profile_Link"] img', 'src'),
    ytAvatarPresent: Boolean(document.querySelector('ytd-topbar-menu-button-renderer #avatar-btn, ytcp-entity-page')),
    ytAvatarSrc: safeAttr('ytd-topbar-menu-button-renderer #avatar-btn img, ytcp-entity-page img, #avatar-btn img', 'src'),
    ytChannelName: safeText('#channel-handle, .entity-name, #account-name'),
    tiktokProfileHref: safeAttr('a[href^="/@"]', 'href'),
    igProfileHref: safeAttr('a[role="link"][href^="/"]:not([href="/explore/"]):not([href="/reels/"]):not([href="/direct/inbox/"])', 'href'),
    fbProfileName: safeAttr('[aria-label="Your profile"], [aria-label*="个人主页"]', 'aria-label') || safeText('[role="navigation"] a[href*="/profile.php"]'),
    creatorName: safeText('.finder-nickname, .account-name, .user-name, .name-box, [class*="userName"], [class*="nickname"]'),
    creatorAvatarSrc: safeAttr('.avatar img, [class*="avatar"] img', 'src'),
    extra,
  };
})()`

export const PLATFORM_LOGIN_SPECS = Object.freeze({
  tiktok: {
    hosts: ['tiktok.com'],
    loginUrlRe: /\/(?:login|signin|signup)\b/i,
    blockedUrlRe: /\/(?:verify|captcha|challenge)\b/i,
    authCookies: ['sessionid', 'sid_tt', 'uid_tt'],
  },
  x: {
    hosts: ['x.com', 'twitter.com'],
    loginUrlRe: /\/(?:i\/flow\/login|login|account\/begin_session)\b/i,
    blockedUrlRe: /\/(?:account\/access|challenge|arkose)/i,
    authCookies: ['auth_token'],
  },
  youtube: {
    hosts: ['youtube.com', 'studio.youtube.com'],
    loginUrlRe: /accounts\.google\.com|\/(?:ServiceLogin|signin)\b/i,
    blockedUrlRe: /\/(?:challenge\/|signin\/rejected)/i,
    authCookies: ['SAPISID', '__Secure-3PAPISID', 'SID'],
  },
  instagram: {
    hosts: ['instagram.com'],
    loginUrlRe: /\/accounts\/login\b/i,
    blockedUrlRe: /\/(?:challenge|accounts\/suspended)/i,
    authCookies: ['sessionid'],
  },
  facebook: {
    hosts: ['facebook.com'],
    loginUrlRe: /\/login(?:\.php|\/|\?|$)/i,
    blockedUrlRe: /\/(?:checkpoint|recover)\b/i,
    authCookies: ['c_user'],
  },
  douyin: {
    hosts: ['douyin.com', 'creator.douyin.com'],
    loginUrlRe: /passport\.douyin\.com|\/login\b/i,
    blockedUrlRe: /\/(?:verify|captcha|security)\b/i,
    authCookies: ['sessionid', 'passport_csrf_token', 'odin_tt'],
  },
  xhs: {
    hosts: ['xiaohongshu.com'],
    loginUrlRe: /\/login\b/i,
    blockedUrlRe: /\/(?:captcha|website-login\/error)\b/i,
    authCookies: ['web_session', 'customer-sso-sid'],
  },
  kuaishou: {
    hosts: ['kuaishou.com', 'cp.kuaishou.com'],
    loginUrlRe: /passport\.kuaishou\.com|\/login\b/i,
    blockedUrlRe: /\/(?:verify|captcha)\b/i,
    authCookies: ['kuaishou.server.web_st', 'kuaishou.server.webday7_st', 'passToken'],
  },
  'wechat-channels': {
    hosts: ['channels.weixin.qq.com'],
    loginUrlRe: /\/login\b/i,
    blockedUrlRe: /\/(?:auth\/error|security)\b/i,
    authCookies: ['sessionid', 'wxuin'],
  },
  bilibili: {
    hosts: ['bilibili.com', 'member.bilibili.com'],
    loginUrlRe: /passport\.bilibili\.com\/login/i,
    blockedUrlRe: /\/(?:captcha|geetest)\b/i,
    authCookies: ['SESSDATA'],
  },
})

const BLOCKED_BODY_RE = /(?:verify you are human|complete the captcha|security verification required|账户已被锁定|安全验证|滑块验证)/i
const STALE_CDP_RE = /Session with given id not found|Target closed|WebSocket(?:\s+is\s+already)?\s+closed|Detached from target|Inspected target navigated or closed|No target with given id|not attached|-32001/i

function normalizeHandleCandidate(raw) {
  const val = String(raw || '').trim().replace(/[?#].*$/, '').replace(/^\/+/, '').replace(/\/.*$/, '')
  if (!val) return null
  return val.startsWith('@') ? val : `@${val}`
}

function cookieMap(cookies = []) {
  const map = new Map()
  for (const c of cookies) {
    if (c && c.name && String(c.value || '').trim()) {
      map.set(String(c.name), String(c.value))
    }
  }
  return map
}

/**
 * Pure identity classifier evaluating current URL, browser cookies, and isolated-world DOM output.
 */
export function extractIdentityFromSnapshot({ platform, url = '', cookies = [], dom = null } = {}) {
  const canonical = normalizePlatformId(platform)
  const spec = PLATFORM_LOGIN_SPECS[canonical]
  if (!spec) {
    throw new SocialError('invalid-input', `Unsupported platform "${platform}"`)
  }
  const activeUrl = String(dom?.url || url || '')
  const bodyText = String(dom?.bodyText || '')
  if (spec.blockedUrlRe.test(activeUrl) || BLOCKED_BODY_RE.test(bodyText)) {
    return {
      loggedIn: false,
      blocked: true,
      blockedReason: '检测到安全校验或人机验证页，请在浏览窗内人工完成验证',
      url: activeUrl,
    }
  }

  const cmap = cookieMap(cookies)
  const hasAuthCookie = spec.authCookies.some((name) => cmap.has(name))
  const lowerUrl = activeUrl.toLowerCase()
  const onHost = urlMatchesDomains(activeUrl, spec.hosts, { allowSchemeless: true })
  const onLoginGate = spec.loginUrlRe.test(activeUrl)

  let handle = null
  let displayName = null
  let platformUid = null

  if (canonical === 'tiktok') {
    const tu = dom?.extra?.tiktokUser
    if (tu?.uniqueId || tu?.uid) {
      handle = normalizeHandleCandidate(tu.uniqueId)
      displayName = String(tu.nickName || '').trim() || handle
      platformUid = String(tu.uid || '').trim() || null
    }
    platformUid = platformUid || cmap.get('uid_tt') || null
    const studioAuthed = onHost && lowerUrl.includes('/tiktokstudio') && !onLoginGate
    const authenticated = Boolean(onHost && !onLoginGate && (Boolean(tu?.uniqueId || tu?.uid) || hasAuthCookie || studioAuthed))
    if (authenticated && !handle && dom?.tiktokProfileHref) {
      handle = normalizeHandleCandidate(dom.tiktokProfileHref)
    }
    return { loggedIn: authenticated, blocked: false, handle, displayName, platformUid, avatarUrl: cleanAvatar(tu?.avatarUrl, dom?.creatorAvatarSrc), url: activeUrl }
  }

  if (canonical === 'x') {
    if (dom?.xProfileHref && !/^\/(?:home|explore|notifications|messages|search|i)\b/i.test(dom.xProfileHref)) {
      handle = normalizeHandleCandidate(dom.xProfileHref)
    }
    if (dom?.xSwitcherText) {
      const lines = dom.xSwitcherText.split(/\n+/).map((s) => s.trim()).filter(Boolean)
      const atLine = lines.find((l) => l.startsWith('@'))
      if (!handle && atLine) handle = normalizeHandleCandidate(atLine)
      displayName = lines.find((l) => !l.startsWith('@')) || handle
    }
    const twid = cmap.get('twid') || ''
    const uidMatch = decodeURIComponent(twid).match(/u=(\d+)/)
    platformUid = uidMatch?.[1] || null
    const loggedIn = Boolean(onHost && !onLoginGate && (hasAuthCookie || handle))
    return { loggedIn, blocked: false, handle, displayName, platformUid, avatarUrl: cleanAvatar(dom?.xAvatarSrc, dom?.creatorAvatarSrc), url: activeUrl }
  }

  if (canonical === 'youtube') {
    if (dom?.ytChannelName) {
      const cleaned = dom.ytChannelName.trim()
      handle = cleaned.startsWith('@') ? cleaned : null
      displayName = cleaned
    }
    const loggedIn = Boolean(onHost && !onLoginGate && (dom?.ytAvatarPresent || hasAuthCookie))
    return { loggedIn, blocked: false, handle, displayName, platformUid, avatarUrl: cleanAvatar(dom?.ytAvatarSrc, dom?.creatorAvatarSrc), url: activeUrl }
  }

  if (canonical === 'instagram') {
    platformUid = cmap.get('ds_user_id') || null
    const authenticated = Boolean(onHost && !onLoginGate && (hasAuthCookie || Boolean(platformUid)))
    if (authenticated && dom?.igProfileHref && !/^\/(?:accounts|explore|reels|direct)\b/i.test(dom.igProfileHref)) {
      handle = normalizeHandleCandidate(dom.igProfileHref)
    }
    return { loggedIn: authenticated, blocked: false, handle, displayName: handle, platformUid, avatarUrl: cleanAvatar(dom?.creatorAvatarSrc), url: activeUrl }
  }

  if (canonical === 'facebook') {
    platformUid = cmap.get('c_user') || null
    displayName = dom?.fbProfileName ? String(dom.fbProfileName).trim() : null
    const loggedIn = Boolean(onHost && !onLoginGate && (hasAuthCookie || displayName))
    return { loggedIn, blocked: false, handle, displayName, platformUid, avatarUrl: cleanAvatar(dom?.creatorAvatarSrc), url: activeUrl }
  }

  if (canonical === 'douyin') {
    const du = dom?.extra?.douyinUser
    platformUid = du?.uid ? String(du.uid) : null
    const onCreatorAuthed = lowerUrl.includes('creator.douyin.com/creator-micro/')
    const authenticated = Boolean(onHost && !onLoginGate && (cmap.has('sessionid') || onCreatorAuthed || Boolean(platformUid)))
    if (authenticated) {
      handle = normalizeHandleCandidate(du?.uniqueId || '')
      displayName = String(du?.nick || dom?.creatorName || '').trim() || null
    }
    return { loggedIn: authenticated, blocked: false, handle, displayName, platformUid, avatarUrl: cleanAvatar(du?.avatarUrl, dom?.creatorAvatarSrc), url: activeUrl }
  }

  if (canonical === 'xhs') {
    const xu = dom?.extra?.xhsUser
    handle = normalizeHandleCandidate(xu?.redId || '')
    displayName = String(xu?.nickname || dom?.creatorName || '').trim() || null
    platformUid = xu?.userId ? String(xu.userId) : null
    const loggedIn = Boolean(onHost && !onLoginGate && (hasAuthCookie || xu?.userId || xu?.redId))
    return { loggedIn, blocked: false, handle, displayName, platformUid, avatarUrl: cleanAvatar(xu?.avatarUrl, dom?.creatorAvatarSrc), url: activeUrl }
  }

  if (canonical === 'kuaishou') {
    platformUid = cmap.get('userId') || null
    displayName = dom?.creatorName ? String(dom.creatorName).trim() : null
    const loggedIn = Boolean(onHost && !onLoginGate && (hasAuthCookie || displayName))
    return { loggedIn, blocked: false, handle, displayName, platformUid, avatarUrl: cleanAvatar(dom?.creatorAvatarSrc), url: activeUrl }
  }

  if (canonical === 'wechat-channels') {
    platformUid = cmap.get('wxuin') || null
    displayName = dom?.creatorName ? String(dom.creatorName).trim() : null
    const inPlatform = lowerUrl.includes('/platform') && !onLoginGate
    const loggedIn = Boolean(onHost && !onLoginGate && (hasAuthCookie || inPlatform || displayName))
    return { loggedIn, blocked: false, handle, displayName, platformUid, avatarUrl: cleanAvatar(dom?.creatorAvatarSrc), url: activeUrl }
  }

  if (canonical === 'bilibili') {
    platformUid = cmap.get('DedeUserID') || null
    displayName = dom?.creatorName ? String(dom.creatorName).trim() : null
    const loggedIn = Boolean(onHost && !onLoginGate && hasAuthCookie)
    return { loggedIn, blocked: false, handle, displayName, platformUid, avatarUrl: cleanAvatar(dom?.creatorAvatarSrc), url: activeUrl }
  }

  return { loggedIn: false, blocked: false, handle: null, displayName: null, platformUid: null, avatarUrl: null, url: activeUrl }
}

/**
 * Interactive login session orchestrator: opens a visible fingerprint browser window to platform login URL,
 * polls authoritative logged-in identity every 500ms, auto-imports or merges the account card after an 800ms
 * cookie settle delay, and gracefully closes the browser window in `finally`.
 */
export function createLoginFlowManager({
  driver,
  deviceDriver = null,
  devicesStore = null,
  accountsStore,
  probeStateStore = null,
  logger,
  pollIntervalMs = 500,
  settleDelayMs = 800,
  finalProbeTimeoutMs = 8000,
  defaultTimeoutMs = 300_000,
  now = () => new Date().toISOString(),
}) {
  const sessions = new Map()
  const abortControllers = new Map()
  const activeLoops = new Set()

  function toPublicSession(session) {
    const detected = session.detected
      ? {
          ...session.detected,
          url: sanitizePublicUrl(session.detected.url),
          avatarUrl: sanitizeSafeHttpUrl(session.detected.avatarUrl),
        }
      : null
    return {
      id: session.id,
      runtimeKind: session.runtimeKind || 'browser',
      platform: session.platform,
      accountId: session.accountId,
      profileId: session.profileId || null,
      deviceId: session.deviceId || null,
      wdaReady: session.wdaReady ?? null,
      forceReauth: session.forceReauth,
      autoClose: session.autoClose,
      status: session.status,
      errorCode: session.errorCode || null,
      reason: session.reason || null,
      detected,
      account: session.account || null,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      finishedAt: session.finishedAt || null,
    }
  }

  async function cleanupUnboundCreatedProfile(profileId) {
    if (!profileId || typeof driver.trashProfile !== 'function') return
    if (typeof driver.isSidecarRunning === 'function') {
      if (!driver.isSidecarRunning()) return
    } else if (typeof driver.getRuntimeStatus === 'function') {
      const rt = await driver.getRuntimeStatus().catch(() => null)
      if (rt && rt.sidecar?.running === false) return
    }
    try {
      const existingAccounts = await accountsStore.list()
      if (existingAccounts.some((acc) => acc && acc.profileId === profileId)) return
      await driver.trashProfile({ profileId }).catch((err) => {
        logger?.warn?.('omnimux-social: login-flow orphan profile trash warning', {
          profileId,
          error: err?.message,
        })
      })
      if (typeof driver.purgeTrash === 'function') {
        await driver.purgeTrash({ profileId }).catch((err) => {
          logger?.warn?.('omnimux-social: login-flow orphan profile purge warning', {
            profileId,
            error: err?.message,
          })
        })
      }
    } catch (err) {
      logger?.warn?.('omnimux-social: login-flow orphan profile cleanup warning', {
        profileId,
        error: err?.message,
      })
    }
  }

  async function inspectOnce({ platform, profileId, cdpSession }) {
    let cookies = []
    let dom = null
    let fallbackUrl = ''
    let staleCdp = false
    let cdpProbeOk = false
    if (cdpSession) {
      try {
        dom = await cdpSession.evalMain(COMMON_DOM_COLLECTOR)
        cdpProbeOk = true
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '')
        if (STALE_CDP_RE.test(msg)) staleCdp = true
        logger?.warn?.('omnimux-social: login-flow CDP DOM probe warning', { error: msg, staleCdp })
      }
      if (!staleCdp && typeof cdpSession.getCookies === 'function') {
        try {
          cookies = await cdpSession.getCookies()
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err || '')
          if (STALE_CDP_RE.test(msg)) staleCdp = true
          cookies = []
        }
      }
    }
    if (!dom?.url && typeof driver.readPage === 'function') {
      const snap = await driver.readPage({ profileId }).catch(() => null)
      fallbackUrl = String(snap?.url || '')
      if (!dom) {
        dom = { url: fallbackUrl, title: String(snap?.title || ''), bodyText: String(snap?.text || '') }
      }
    }
    return {
      identity: extractIdentityFromSnapshot({
        platform,
        url: dom?.url || fallbackUrl,
        cookies,
        dom,
      }),
      staleCdp,
      cdpProbeOk,
    }
  }

  async function upsertLoggedInAccount({ accountId, platform, profileId, proxyId, group, notes, handleHint, detected, caller }) {
    const resolvedHandle =
      detected.handle ||
      handleHint ||
      (detected.platformUid ? `@${platform}_${detected.platformUid}` : `@${platform}_user`)
    const resolvedDisplayName = detected.displayName || resolvedHandle
    const probedAt = now()

    if (accountId) {
      if (caller === 'agent') {
        const existing = await accountsStore.getById(accountId)
        assertAccountAgentUsable(existing, caller)
      }
      return accountsStore.update(
        accountId,
        {
          handle: resolvedHandle,
          displayName: resolvedDisplayName,
          ...(detected.platformUid ? { platformUid: detected.platformUid } : {}),
          ...(detected.avatarUrl ? { avatarUrl: detected.avatarUrl } : {}),
          profileId,
          ...(proxyId !== undefined ? { proxyId } : {}),
          loginState: 'logged_in',
          lastProbedAt: probedAt,
        },
        { caller },
      )
    }

    const all = await accountsStore.list({ platform })
    const matched = all.find(
      (a) =>
        a.status !== 'archived' &&
        ((profileId && a.profileId === profileId) ||
          (detected.platformUid && a.platformUid === detected.platformUid) ||
          a.handle.toLowerCase() === resolvedHandle.toLowerCase()),
    )
    if (matched) {
      assertAccountAgentUsable(matched, caller)
      return accountsStore.update(
        matched.id,
        {
          handle: resolvedHandle,
          displayName: resolvedDisplayName,
          ...(detected.platformUid ? { platformUid: detected.platformUid } : {}),
          ...(detected.avatarUrl ? { avatarUrl: detected.avatarUrl } : {}),
          profileId,
          ...(proxyId !== undefined ? { proxyId } : {}),
          loginState: 'logged_in',
          lastProbedAt: probedAt,
        },
        { caller },
      )
    }

    return accountsStore.create(
      {
        platform,
        handle: resolvedHandle,
        displayName: resolvedDisplayName,
        ...(detected.platformUid ? { platformUid: detected.platformUid } : {}),
        ...(detected.avatarUrl ? { avatarUrl: detected.avatarUrl } : {}),
        group: group || 'default',
        profileId,
        proxyId: proxyId ?? null,
        loginState: 'logged_in',
        lastProbedAt: probedAt,
        notes: notes || '',
      },
      { caller },
    )
  }

  async function runPollLoop(session, { accountId, proxyId, group, notes, handleHint, caller, timeoutMs, intervalMs, cdpSession, abortSignal, createdProfileByFlow = false }) {
    const deadline = Date.now() + timeoutMs
    let hadLiveBrowser = Boolean(cdpSession)
    let consecutiveDisconnects = 0
    let consecutiveCdpErrors = 0
    let loopExited = false
    try {
      while (!abortSignal.aborted) {
        if (Date.now() > deadline) {
          session.status = 'timeout'
          session.reason = '登录等待超时，请重试并尽快在浏览器窗口完成授权'
          session.updatedAt = now()
          session.finishedAt = now()
          break
        }

        // Reconnect CDP lazily only while the runtime/sidecar has not gone offline
        if (!cdpSession && typeof driver.openCdpPage === 'function') {
          if (hadLiveBrowser && typeof driver.getRuntimeStatus === 'function') {
            const preRuntime = await driver.getRuntimeStatus().catch(() => null)
            if (preRuntime && preRuntime.sidecar?.running === false) {
              session.status = 'cancelled'
              session.reason = '浏览内核已离线，登录会话已结束'
              session.updatedAt = now()
              session.finishedAt = now()
              break
            }
          }
          cdpSession = await driver.openCdpPage({
            profileId: session.profileId,
            background: false,
            urlHint: PLATFORM_LOGIN_SPECS[session.platform]?.hosts?.[0] || '',
          }).catch(() => null)
        }
        if (cdpSession) hadLiveBrowser = true

        const probe = await inspectOnce({
          platform: session.platform,
          profileId: session.profileId,
          cdpSession,
        })
        if (cdpSession && !probe.cdpProbeOk) {
          consecutiveCdpErrors += 1
        } else {
          consecutiveCdpErrors = 0
        }
        if ((probe.staleCdp || consecutiveCdpErrors >= 2) && cdpSession) {
          await cdpSession.dispose?.().catch(() => {})
          cdpSession = null
        }
        const identity = probe.identity
        const probeHealthy = Boolean(probe.cdpProbeOk || identity.loggedIn || identity.blocked || identity.url)
        if (probeHealthy) {
          hadLiveBrowser = true
          consecutiveDisconnects = 0
        } else if (hadLiveBrowser) {
          consecutiveDisconnects += 1
          if (consecutiveDisconnects >= 3) {
            const runtime = typeof driver.getRuntimeStatus === 'function'
              ? await driver.getRuntimeStatus().catch(() => null)
              : null
            if (runtime && runtime.sidecar?.running === false) {
              session.status = 'cancelled'
              session.reason = '浏览内核已离线，登录会话已结束'
              session.updatedAt = now()
              session.finishedAt = now()
              break
            }
            const listRes = typeof driver.listProfiles === 'function'
              ? await driver.listProfiles().catch(() => null)
              : null
            if (Array.isArray(listRes?.profiles) && (!runtime || runtime.sidecar?.running !== false)) {
              const prof = listRes.profiles.find((p) => p && p.id === session.profileId)
              if (!prof || (prof.running !== true && prof.status !== 'running')) {
                session.status = 'cancelled'
                session.reason = '登录浏览窗已关闭，登录会话已结束'
                session.updatedAt = now()
                session.finishedAt = now()
                break
              }
            }
          }
        }
        if (identity.blocked) {
          session.status = 'blocked'
          session.reason = identity.blockedReason
          session.updatedAt = now()
        } else if (identity.loggedIn) {
          session.status = 'settling'
          session.reason = '已检测到登录状态，正在保存账号信息'
          session.updatedAt = now()
          await new Promise((r) => setTimeout(r, settleDelayMs))
          if (abortSignal.aborted) break

          const probeTask = (async () => {
            if (!cdpSession && typeof driver.openCdpPage === 'function') {
              const opened = await driver.openCdpPage({
                profileId: session.profileId,
                background: false,
                urlHint: PLATFORM_LOGIN_SPECS[session.platform]?.hosts?.[0] || '',
              }).catch(() => null)
              if (loopExited || abortSignal.aborted) {
                await opened?.dispose?.().catch(() => {})
                return { identity, staleCdp: false }
              }
              cdpSession = opened
            }
            return await inspectOnce({
              platform: session.platform,
              profileId: session.profileId,
              cdpSession,
            }).catch(() => ({ identity, staleCdp: false }))
          })()
          probeTask.catch(() => {})
          let probeTimer = null
          let finalProbe
          try {
            if (Number.isFinite(finalProbeTimeoutMs) && finalProbeTimeoutMs > 0) {
              finalProbe = await Promise.race([
                probeTask,
                new Promise((resolve) => {
                  probeTimer = setTimeout(() => resolve({ identity, staleCdp: false, timedOut: true }), finalProbeTimeoutMs)
                }),
              ])
            } else {
              finalProbe = await probeTask
            }
          } finally {
            if (probeTimer) clearTimeout(probeTimer)
          }
          if (abortSignal.aborted) break
          if (finalProbe.staleCdp && cdpSession) {
            await cdpSession.dispose?.().catch(() => {})
            cdpSession = null
          }
          const finalIdentity = finalProbe.identity || identity
          const mergedIdentity = {
            ...identity,
            ...finalIdentity,
            handle: finalIdentity.handle || identity.handle,
            displayName: finalIdentity.displayName || identity.displayName,
            platformUid: finalIdentity.platformUid || identity.platformUid,
            avatarUrl: cleanAvatar(finalIdentity.avatarUrl, identity.avatarUrl),
            url: sanitizePublicUrl(finalIdentity.url || identity.url),
          }
          const saved = await upsertLoggedInAccount({
            accountId,
            platform: session.platform,
            profileId: session.profileId,
            proxyId,
            group,
            notes,
            handleHint,
            detected: mergedIdentity,
            caller,
          })
          session.detected = mergedIdentity
          session.account = saved
          resetLoginProbeBackoff(saved.id)
          await probeStateStore?.clear?.(saved.id)?.catch((err) => {
            logger?.warn?.('omnimux-social: probe state clear warning', {
              error: err instanceof Error ? err.message : String(err),
            })
          })
          session.status = 'completed'
          session.reason = '登录验证成功，账号信息已自动导入并同步保存'
          session.updatedAt = now()
          session.finishedAt = now()
          break
        } else if (session.status === 'blocked') {
          session.status = 'waiting'
          session.reason = '等待用户在浏览器窗口完成登录'
          session.updatedAt = now()
        }

        await new Promise((r) => setTimeout(r, intervalMs))
      }

      if (abortSignal.aborted && session.status !== 'completed' && session.status !== 'timeout') {
        session.status = 'cancelled'
        session.reason = '登录会话已取消'
        session.updatedAt = now()
        session.finishedAt = now()
      }
    } catch (err) {
      session.status = 'error'
      session.errorCode = err instanceof SocialError ? err.code : 'internal'
      session.reason = err instanceof Error ? err.message : String(err)
      session.updatedAt = now()
      session.finishedAt = now()
      logger?.warn?.('omnimux-social: login-flow poll loop error', { sessionId: session.id, error: session.reason })
    } finally {
      loopExited = true
      await cdpSession?.dispose?.().catch(() => {})
      if (session.autoClose) {
        await driver.stopProfile({ id: session.profileId }).catch((err) => {
          logger?.warn?.('omnimux-social: login-flow autoClose stopProfile warning', {
            profileId: session.profileId,
            error: err?.message,
          })
        })
      }
      if (createdProfileByFlow && session.status !== 'completed' && !session.account) {
        await cleanupUnboundCreatedProfile(session.profileId)
      }
      abortControllers.delete(session.id)
    }
  }

  async function startDeviceLogin(params = {}, { account = null, platform, caller = 'ui' }) {
    if (!deviceDriver || !devicesStore) {
      throw new SocialError('runtime-unavailable', 'Local iOS device driver is not configured')
    }
    const callerRole = caller === 'agent' ? 'agent' : 'ui'
    const deviceId = account?.deviceId || params.deviceId
    if (!deviceId) {
      throw new SocialError('invalid-input', 'Please select or connect a local iOS device first')
    }
    const dev = await devicesStore.getById(deviceId)
    if (dev?.maintenance) {
      throw new SocialError(
        'device-in-maintenance',
        dev.maintenanceReason
          ? `设备「${dev.name || dev.id}」处于维护模式（${dev.maintenanceReason}），暂不可执行登录操作`
          : `设备「${dev.name || dev.id}」处于维护模式，暂不可执行登录操作`,
        { deviceId: dev.id },
      )
    }
    if (callerRole === 'agent') {
      const allAccounts = await accountsStore.list()
      assertDevicesAgentUsable(allAccounts, [deviceId], callerRole)
    }
    const sessionId = `login_${randomUUID().slice(0, 10)}`
    const leaseHolderId = account?.id || `login:${sessionId}`
    deviceDriver.acquireLease({
      deviceId,
      accountId: leaseHolderId,
      purpose: 'login',
      forceSwitch: params.forceSwitch === true,
      caller: callerRole,
    })

    let wdaReady = false
    let launchWarning = null
    try {
      const health = await deviceDriver.connect(deviceId)
      wdaReady = Boolean(health?.wdaReady)
      const launchRes = await deviceDriver.launchPlatformApp(deviceId, platform)
      wdaReady = launchRes?.wdaReady !== false && wdaReady
      if (launchRes?.warning) launchWarning = launchRes.warning
    } catch (err) {
      deviceDriver.releaseLease({ deviceId, accountId: leaseHolderId, caller: callerRole })
      throw err
    }

    const ts = now()
    const session = {
      id: sessionId,
      runtimeKind: 'device',
      platform,
      accountId: account?.id || null,
      profileId: null,
      deviceId,
      leaseHolderId,
      wdaReady,
      group: account?.group || params.group || 'default',
      notes: params.notes || account?.notes || '',
      handleHint: account?.handle || params.handle || null,
      displayNameHint: account?.displayName || params.displayName || null,
      caller: callerRole,
      forceReauth: params.forceReauth === true,
      autoClose: params.autoClose !== false,
      status: 'waiting_device_login',
      reason: launchWarning || '已在 iOS 设备打开目标平台应用，请完成登录后填写账号并确认',
      detected: null,
      account,
      createdAt: ts,
      updatedAt: ts,
      finishedAt: null,
    }
    sessions.set(session.id, session)
    return { ok: true, session: toPublicSession(session) }
  }

  async function confirmDeviceLogin({ sessionId, handle, displayName, notes } = {}, opts = {}) {
    const caller = opts?.caller === 'ui' ? 'ui' : 'agent'
    const session = sessions.get(sessionId)
    if (!session) throw new SocialError('not-found', `Login session "${sessionId}" not found`)
    if (session.runtimeKind !== 'device') {
      throw new SocialError('invalid-input', 'confirmDeviceLogin only applies to device login sessions')
    }
    if (session.status !== 'waiting_device_login') {
      throw new SocialError('conflict', `Device login session "${sessionId}" is "${session.status}", not waiting_device_login`)
    }
    if (caller === 'agent') {
      const allAccounts = await accountsStore.list()
      assertDevicesAgentUsable(allAccounts, [session.deviceId], caller)
      if (session.caller === 'ui') {
        throw new SocialError('account-permission-owner-only', 'Only direct owner UI actions can confirm a UI-initiated device login session')
      }
    }
    const rawHandle = String(handle || session.handleHint || '').trim()
    if (!rawHandle) {
      throw new SocialError('invalid-input', 'Account handle is required to complete device login')
    }
    const normalizedHandle = rawHandle.startsWith('@') ? rawHandle : `@${rawHandle}`
    const cleanDisplayName = String(displayName || session.displayNameHint || '').trim() || normalizedHandle
    const probedAt = now()

    let savedAccount
    if (session.accountId) {
      const targetAcc = await accountsStore.getById(session.accountId)
      assertAccountAgentUsable(targetAcc, caller)
      savedAccount = await accountsStore.update(
        session.accountId,
        {
          runtimeKind: 'device',
          deviceId: session.deviceId,
          deviceProvider: 'local',
          deviceOs: 'ios',
          handle: normalizedHandle,
          displayName: cleanDisplayName,
          ...(notes !== undefined ? { notes: String(notes) } : {}),
          loginState: 'logged_in',
          lastProbedAt: probedAt,
        },
        { caller },
      )
    } else {
      const existing = (await accountsStore.list({ platform: session.platform, runtimeKind: 'device', deviceId: session.deviceId }))
        .find((a) => a.status !== 'archived' && a.handle.toLowerCase() === normalizedHandle.toLowerCase())
      if (existing) {
        assertAccountAgentUsable(existing, caller)
        savedAccount = await accountsStore.update(
          existing.id,
          {
            displayName: cleanDisplayName,
            loginState: 'logged_in',
            lastProbedAt: probedAt,
          },
          { caller },
        )
      } else {
        savedAccount = await accountsStore.create(
          {
            platform: session.platform,
            handle: normalizedHandle,
            displayName: cleanDisplayName,
            group: session.group || 'default',
            runtimeKind: 'device',
            deviceId: session.deviceId,
            deviceProvider: 'local',
            deviceOs: 'ios',
            loginState: 'logged_in',
            lastProbedAt: probedAt,
            notes: notes ?? session.notes ?? '',
          },
          { caller },
        )
      }
    }

    deviceDriver?.releaseLease?.({ deviceId: session.deviceId, accountId: session.leaseHolderId, caller })
    session.account = savedAccount
    session.accountId = savedAccount.id
    session.status = 'completed'
    session.reason = 'iOS 设备登录已确认并保存账号'
    session.updatedAt = now()
    session.finishedAt = now()
    return { ok: true, session: toPublicSession(session), account: savedAccount }
  }

  async function startLogin(params = {}, { caller = 'ui' } = {}) {
    let account = null
    if (params.accountId) {
      account = await accountsStore.getById(params.accountId)
      assertAccountAgentUsable(account, caller)
    }
    const rawPlatform = account?.platform || params.platform || 'tiktok'
    const platform = normalizePlatformId(rawPlatform)
    if (!SUPPORTED_SET.has(platform)) {
      throw new SocialError('invalid-input', `Unsupported platform "${rawPlatform}". Allowed: ${SUPPORTED_PLATFORMS.join(', ')}`)
    }
    const rawHandleHint = typeof params.handle === 'string' && params.handle.trim()
      ? params.handle
      : typeof params.handleHint === 'string' && params.handleHint.trim()
        ? params.handleHint
        : ''
    if (!account && caller === 'agent' && rawHandleHint) {
      const normalizedHint = `@${rawHandleHint.trim().replace(/^@+/, '')}`.toLowerCase()
      const existingForPlatform = await accountsStore.list({ platform })
      const matchedHint = existingForPlatform.find(
        (a) => a && a.status !== 'archived' && typeof a.handle === 'string' && a.handle.toLowerCase() === normalizedHint,
      )
      if (matchedHint) {
        assertAccountAgentUsable(matchedHint, caller)
      }
    }
    if (account?.runtimeKind === 'device' || params.runtimeKind === 'device' || params.deviceId) {
      return startDeviceLogin(params, { account, platform, caller })
    }
    const loginUrl = PLATFORM_LOGIN_URLS[platform]
    const forceReauth = params.forceReauth === true
    const autoClose = params.autoClose !== false
    const timeoutMs = Number.isFinite(Number(params.timeoutSeconds)) && Number(params.timeoutSeconds) > 0
      ? Number(params.timeoutSeconds) * 1000
      : Number.isFinite(Number(params.timeoutMs)) && Number(params.timeoutMs) > 0
        ? Number(params.timeoutMs)
        : defaultTimeoutMs
    const intervalMs = Number.isFinite(Number(params.pollIntervalMs)) && Number(params.pollIntervalMs) >= 100
      ? Number(params.pollIntervalMs)
      : pollIntervalMs

    let profileId = account?.profileId || params.profileId || null
    const proxyId = account?.proxyId ?? params.proxyId ?? null
    const group = account?.group || params.group || 'default'
    let createdProfileByFlow = false

    if (!profileId) {
      const created = await driver.upsertProfile({
        name: params.profileName || `${platform}-login-${Date.now().toString(36)}`,
        ...(proxyId ? { proxyId } : {}),
        ...(group && group !== 'default' ? { tags: [group] } : {}),
      })
      profileId = created?.profile?.id || created?.id
      if (!profileId) {
        throw new SocialError('runtime-unavailable', 'Failed creating isolated browser profile for login flow')
      }
      createdProfileByFlow = true
      if (account) {
        account = await accountsStore.update(account.id, { profileId }, { caller })
      }
    }

    const launchTargetUrl = forceReauth ? 'about:blank' : loginUrl
    let cdpSession = null
    try {
      await driver.openUrl({
        profileId,
        url: launchTargetUrl,
        background: false,
        cdp: true,
        reuseIfRunning: true,
        waitUntilLoad: false,
      })

      if (typeof driver.openCdpPage === 'function') {
        cdpSession = await driver.openCdpPage({
          profileId,
          background: false,
          urlHint: forceReauth ? '' : PLATFORM_LOGIN_SPECS[platform]?.hosts?.[0] || '',
        }).catch((err) => {
          if (forceReauth) throw err
          logger?.warn?.('omnimux-social: startLogin openCdpPage deferred to poll loop', { error: err?.message })
          return null
        })
      }

      if (forceReauth) {
        if (!cdpSession || typeof cdpSession.clearCookies !== 'function') {
          throw new SocialError('runtime-unavailable', 'forceReauth requires an active CDP session with cookie-clearing support')
        }
        await cdpSession.clearCookies()
        await driver.openUrl({
          profileId,
          url: loginUrl,
          background: false,
          cdp: true,
          reuseIfRunning: true,
          waitUntilLoad: false,
        })
        await cdpSession.dispose?.().catch(() => {})
        cdpSession = null
      }
    } catch (err) {
      await cdpSession?.dispose?.().catch((dispErr) => {
        logger?.warn?.('omnimux-social: startLogin error cleanup cdp dispose warning', { error: dispErr?.message })
      })
      if (autoClose && typeof driver.stopProfile === 'function') {
        await driver.stopProfile({ id: profileId }).catch((stopErr) => {
          logger?.warn?.('omnimux-social: startLogin error cleanup stopProfile warning', { error: stopErr?.message })
        })
      }
      if (createdProfileByFlow) {
        await cleanupUnboundCreatedProfile(profileId)
      }
      throw err
    }

    const ts = now()
    const session = {
      id: `login_${randomUUID().slice(0, 10)}`,
      platform,
      accountId: account?.id || null,
      profileId,
      forceReauth,
      autoClose,
      status: 'waiting',
      reason: '已打开真实隔离浏览窗，请在窗口内完成登录授权',
      detected: null,
      account,
      createdAt: ts,
      updatedAt: ts,
      finishedAt: null,
    }
    sessions.set(session.id, session)

    const ac = new AbortController()
    abortControllers.set(session.id, ac)
    // Detach background watcher cleanly (all rejections handled inside runPollLoop try/catch/finally)
    const loopPromise = runPollLoop(session, {
      accountId: account?.id || null,
      proxyId,
      group,
      notes: params.notes || account?.notes || '',
      handleHint: account?.handle || params.handle || null,
      caller,
      timeoutMs,
      intervalMs,
      cdpSession,
      abortSignal: ac.signal,
      createdProfileByFlow,
    }).finally(() => {
      activeLoops.delete(loopPromise)
    })
    activeLoops.add(loopPromise)

    return { ok: true, session: toPublicSession(session) }
  }

  function getSession(sessionId) {
    const session = sessions.get(sessionId)
    if (!session) throw new SocialError('not-found', `Login session "${sessionId}" not found`)
    return toPublicSession(session)
  }

  function listSessions() {
    return Array.from(sessions.values()).map(toPublicSession)
  }

  async function cancelSession(sessionId, { caller = 'ui' } = {}) {
    const session = sessions.get(sessionId)
    if (!session) throw new SocialError('not-found', `Login session "${sessionId}" not found`)
    if (caller === 'agent' && session.caller === 'ui') {
      throw new SocialError('account-permission-owner-only', 'Only direct owner UI actions can cancel a UI-initiated login session')
    }
    const ac = abortControllers.get(sessionId)
    if (ac && !ac.signal.aborted) {
      ac.abort()
    }
    if (session.runtimeKind === 'device' && session.deviceId) {
      deviceDriver?.releaseLease?.({ deviceId: session.deviceId, accountId: session.leaseHolderId, caller })
    }
    if (session.status === 'waiting' || session.status === 'waiting_device_login' || session.status === 'blocked' || session.status === 'settling') {
      session.status = 'cancelled'
      session.reason = '已取消登录监听'
      session.updatedAt = now()
      session.finishedAt = now()
    }
    return { ok: true, session: toPublicSession(session) }
  }

  async function dispose() {
    for (const ac of abortControllers.values()) {
      if (!ac.signal.aborted) ac.abort()
    }
    abortControllers.clear()
    for (const session of sessions.values()) {
      if (session.runtimeKind === 'device' && session.deviceId && session.status === 'waiting_device_login') {
        deviceDriver?.releaseLease?.({ deviceId: session.deviceId, accountId: session.leaseHolderId })
      }
    }
    await Promise.allSettled([...activeLoops])
  }

  return {
    startLogin,
    confirmDeviceLogin,
    getSession,
    listSessions,
    cancelSession,
    dispose,
  }
}
