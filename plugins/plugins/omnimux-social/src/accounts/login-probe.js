import { urlMatchesDomains } from 'dsh-ui-kit/social-platforms'
import { PLATFORM_LOGIN_SPECS } from './login-flow.js'

const LOGIN_GATE_RE = /\/(?:login|signin|i\/flow\/login|accounts\/login|servicelogin|challenge|verify|checkpoint|passport)\b/i
const AUTH_TEXT_RE = /(?:verify you are human|two-factor verification|security verification|扫码登录|安全验证|滑块验证)/i

/**
 * Read-only session/login probe through the isolated browser driver.
 * Never bypasses CAPTCHA/2FA or mutates credentials.
 */
export async function probeAccountLogin({ account, driver, now = () => new Date().toISOString(), logger }) {
  const probedAt = now()
  if (!account.profileId) {
    return {
      loginState: 'needs_login',
      probedAt,
      reason: '未绑定独立指纹容器，需先绑定容器并在真实窗口登录',
    }
  }

  const runtime = await driver.getRuntimeStatus()
  if (!runtime?.sidecar?.running) {
    return {
      loginState: account.loginState || 'unknown',
      probedAt,
      reason: '浏览器 Sidecar 未运行，暂无法在线探测实时登录态',
    }
  }

  try {
    const { profiles } = await driver.listProfiles()
    const profile = profiles.find((p) => p.id === account.profileId)
    if (!profile) {
      return {
        loginState: 'needs_login',
        probedAt,
        reason: `绑定容器 ${account.profileId} 不存在`,
      }
    }
    const isRunning = profile.running === true || profile.status === 'running'
    if (!isRunning) {
      return {
        loginState: account.loginState === 'logged_in' ? 'unknown' : (account.loginState || 'needs_login'),
        probedAt,
        reason: '容器当前未启动；请先打开浏览器窗口完成登录确认',
      }
    }

    const snapshot = typeof driver.readPage === 'function'
      ? await driver.readPage({ profileId: profile.id }).catch(() => null)
      : null
    const pages = snapshot?.pages?.length
      ? snapshot.pages
      : await driver.listOpenPages({ profileId: profile.id })
    const hosts = PLATFORM_LOGIN_SPECS[account.platform]?.hosts || []
    const matchedPage = pages.find((page) => urlMatchesDomains(String(page?.url || ''), hosts, { allowSchemeless: true }))
    if (!matchedPage) {
      return {
        loginState: account.loginState || 'unknown',
        probedAt,
        reason: '容器已运行，但当前未打开对应平台标签页',
      }
    }

    const pageUrl = String(matchedPage.url || snapshot?.url || '')
    const pageText = String(matchedPage.text || snapshot?.text || '')
    if (LOGIN_GATE_RE.test(pageUrl) || AUTH_TEXT_RE.test(pageText)) {
      return {
        loginState: 'needs_login',
        probedAt,
        reason: '检测到登录或人机验证页，请在浏览窗内手动完成验证与登录',
      }
    }

    return {
      loginState: 'logged_in',
      probedAt,
      reason: `容器内 ${account.platform} 会话活跃`,
    }
  } catch (err) {
    logger?.warn?.('omnimux-social: probeAccountLogin failed', {
      accountId: account.id,
      error: err instanceof Error ? err.message : String(err),
    })
    return {
      loginState: 'unknown',
      probedAt,
      reason: `登录态探测失败：${err instanceof Error ? err.message : String(err)}`,
    }
  }
}
