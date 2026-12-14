/** Linux displayless startup, failure reporting, and browser-access link announcement. */
import type { NextDesktopRuntime } from '../desktop-runtime.ts'
import type { MainDialogs } from './dialogs.ts'

export interface DisplaylessLifecycleDeps {
  displayless: boolean
  runtime: NextDesktopRuntime
  dialogs: MainDialogs
  isOnboarding: () => boolean
  setOnboarding: (value: boolean) => void
  isQuitting: () => boolean
  quitWithoutConfirmation: () => void
}

export interface DisplaylessLifecycle {
  hasFailed(): boolean
  start(): void
  stop(): void
  announce(force?: boolean): void
}

export function createDisplaylessLifecycle(deps: DisplaylessLifecycleDeps): DisplaylessLifecycle {
  /** A launch without a display that failed ends with a nonzero status instead of opening recovery. */
  let displaylessFailed = false
  /** The browser access link a launch without a display last printed. */
  let announcedBrowserLink: string | undefined

  /** Without the recovery assistant, a failure ends the process with its reason, so a terminal or a service manager sees it. */
  function stop(): void {
    if (displaylessFailed || deps.isQuitting()) return
    displaylessFailed = true
    const { t } = deps.dialogs
    const failure = deps.runtime.state().failure
    const lines = [
      t(`DSH NEXT 已停止：${failure || '需要在桌面环境中修复'}`, `DSH NEXT stopped: ${failure || 'it needs a desktop environment to recover'}`),
      `${t('日志', 'Log')}: ${deps.runtime.diagnostics.file}`,
    ]
    void deps.runtime.failureReportFile().catch(() => undefined).then(file => {
      process.stderr.write(`${[...lines, ...file === undefined ? [] : [`${t('故障报告', 'Failure report')}: ${file}`]].join('\n')}\n`)
      deps.quitWithoutConfirmation()
    })
  }

  /**
   * Linux without a display server: no setup page, tray or window. Setup is skipped as its Skip button does, which
   * leaves the optional plugins and Computer Use off, and browser access turns on, limited to this computer unless
   * the user already widened it. The Host then serves the selected Profile at the link `announce` prints.
   */
  function start(): void {
    const { t } = deps.dialogs
    if (deps.runtime.recoveryMode) { stop(); return }
    if (deps.runtime.safeMode) {
      process.stderr.write(`${t('安全模式没有浏览器访问，请在桌面环境中使用。', 'Safe Mode has no browser access; use it in a desktop environment.')}\n`)
      displaylessFailed = true
      deps.quitWithoutConfirmation()
      return
    }
    try {
      if (deps.isOnboarding() && deps.runtime.profiles.onboardingRequired(deps.runtime.selected)) {
        deps.runtime.profiles.finishOnboarding(deps.runtime.selected)
      }
      deps.setOnboarding(false)
      if (!deps.runtime.preferences.browserAccess) {
        deps.runtime.writePreferences({ ...deps.runtime.preferences, browserAccess: true, networkExposure: 'loopback' })
      }
    } catch (error) {
      deps.runtime.recoveryMode = true
      deps.runtime.report(error, 'runtime-bootstrap')
      stop()
      return
    }
    void deps.runtime.start().catch(() => {})
  }

  /**
   * Print the browser access link whenever a Host serving it becomes ready: each Host start has its own login token,
   * and a browser that signed in before stays signed in. `force` repeats it when another launch asks.
   */
  function announce(force = false): void {
    if (!deps.displayless || deps.isQuitting() || deps.runtime.backend.state.phase !== 'ready') return
    const { localUrl, lanUrls } = deps.runtime.browserLinks()
    if (localUrl === null || (!force && localUrl === announcedBrowserLink)) return
    announcedBrowserLink = localUrl
    const { t } = deps.dialogs
    const port = new URL(localUrl).port
    process.stdout.write(`${[
      t(`DSH NEXT 正在无桌面环境中运行（Profile：${deps.runtime.selected}）。`,
        `DSH NEXT is running without a desktop environment (Profile: ${deps.runtime.selected}).`),
      `${t('在浏览器中打开', 'Open in a browser')}: ${localUrl}`,
      ...lanUrls.map(url => `${t('局域网内打开', 'Open on the local network')}: ${url}`),
      t(`在其他电脑上访问时，先转发端口：ssh -L ${port}:127.0.0.1:${port} <用户>@<本机地址>`,
        `From another computer, forward the port first: ssh -L ${port}:127.0.0.1:${port} <user>@<this machine>`),
      t('拿到此链接的人都能登录，请勿分享。', 'Anyone with this link can sign in; keep it private.'),
    ].join('\n')}\n`)
  }

  return {
    hasFailed: () => displaylessFailed,
    start,
    stop,
    announce,
  }
}
