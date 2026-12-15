/** BrowserWindow creation, window-state persistence, renderer recovery, and IPC sender verification. */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, BrowserWindow, Menu, nativeTheme, screen, shell, type IpcMainInvokeEvent } from 'electron'
import { auxiliaryWindowChromeOptions, auxiliaryWindowHasCustomFrame } from '../auxiliary-window-options.ts'
import type { DesktopBrowserGuests } from '../browser-guests.ts'
import { installEditingContextMenu } from '../context-menu.ts'
import type { DesktopPreferences, DesktopSettingsPage } from '../desktop-contract.ts'
import type { DesktopLaunchAnalytics } from '../desktop-launch-analytics.ts'
import type { NextDesktopRuntime } from '../desktop-runtime.ts'
import type { E2eBackgroundMode } from '../e2e-background.ts'
import { APP_URL, IPC, SHELL_URL } from '../ipc.ts'
import type { installDesktopShortcuts } from '../keyboard.ts'
import {
  captureMainWindowState,
  fitMainWindowBounds,
  sameMainWindowState,
  type FileMainWindowStateStore,
  type MainWindowState,
} from '../main-window-state.ts'
import { resolveDesktopLocale } from '../menu-locale.ts'
import { appWindowIcon, applyWindowMaterial } from '../native-desktop.ts'
import type { NativeLocaleStore } from '../native-locale.ts'
import type { RollingRendererEvidence } from '../renderer-evidence.ts'
import { NextRendererRecovery, type DesktopNavigationCause, type DesktopRendererStatus } from '../renderer-recovery.ts'
import { liveshareOwnerLogin } from '../upstream-family.ts'
import { syncWindowFullscreenState } from '../window-fullscreen.ts'
import { windowMaterial } from '../window-material.ts'
import { WINDOWS_CAPTION_FILL, WINDOWS_TITLEBAR_HEIGHT } from '../windows-layout.ts'

export type ControlsPage = 'general' | 'profiles' | 'create-profile' | 'tools' | 'recovery' | 'permissions' | 'onboarding'

export interface ClientReportsState {
  readonly document: string
  sn: number
}

const CLIENT_REPORTED = /^(?:slot entry crashed in '|slot factory occurrence crashed in '|Uncaught )/u

const MAIN_WINDOW_WIDTH = 1280
const MAIN_WINDOW_HEIGHT = 840
const MAIN_WINDOW_MIN_WIDTH = 800
const MAIN_WINDOW_MIN_HEIGHT = 580
/** Moves, resizes and zoom animations settle for this long before the main window is captured. */
const MAIN_WINDOW_STATE_DELAY_MS = 250

export interface WindowControllerDeps {
  root: string
  displayless: boolean
  runtime: NextDesktopRuntime
  nativeLocale: NativeLocaleStore
  mainWindowState: FileMainWindowStateStore
  browserGuests: DesktopBrowserGuests
  rendererEvidence: RollingRendererEvidence
  getDesktopShortcuts: () => ReturnType<typeof installDesktopShortcuts> | undefined
  getLaunchAnalytics: () => DesktopLaunchAnalytics | undefined
  isQuitting: () => boolean
  isConfirmingDataDirectory: () => boolean
  isOnboarding: () => boolean
  setOnboarding: (value: boolean) => void
  getWindowsLanguage: () => string
  setWindowsLanguage: (value: string) => void
  setSessionEnding: (value: boolean) => void
  isTrayAvailable: () => boolean
  refreshNative: () => void
  systemDark: () => boolean
  e2eBackgroundMode?: E2eBackgroundMode
  onRendererHealthy?: () => void
  onRendererFailure?: (detail: string) => void
}

export interface DesktopWindowController {
  getMainWindow(): BrowserWindow | undefined
  getShellWindow(): BrowserWindow | undefined
  getAllManagedWindows(): [BrowserWindow | undefined, BrowserWindow | undefined]
  getRendererDocumentId(): string
  getClientReports(): ClientReportsState | undefined
  setClientReports(value: ClientReportsState | undefined): void
  isReplacingWindow(): boolean
  isOnboardingSurfaceActive(): boolean
  setOnboardingSurfaceActive(active: boolean): void
  getRecoveryStopping(): Promise<void> | undefined
  takePendingSettings(): DesktopSettingsPage | undefined
  show(window: BrowserWindow): void
  reportDesktopLaunch(window: BrowserWindow | undefined): void
  updateWindowMaterials(preferences: DesktopPreferences): void
  openSettings(page?: DesktopSettingsPage): void
  openControls(page?: ControlsPage): void
  openMain(): void
  reloadMain(): Promise<void>
  failRenderer(owner: BrowserWindow, error: unknown): void
  stopRendererRecovery(): void
  notifyRendererBooted(): void
  reportRendererStatus(status: DesktopRendererStatus): void
  persistMainWindowStateIfLive(): void
  hideAllWindows(): void
  assertSender(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>, owner: BrowserWindow | undefined, origin: string): void
  assertDesktopSender(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>): void
}

export function createWindowController(deps: WindowControllerDeps): DesktopWindowController {
  const e2eBackgroundMode = deps.e2eBackgroundMode ?? 'off'
  let mainWindow: BrowserWindow | undefined
  let shellWindow: BrowserWindow | undefined
  let rendererRecovery: NextRendererRecovery | undefined
  let rendererDocumentId = ''
  /** The main-window load the Desktop started, until its navigation begins or the load settles; any other main-frame navigation came from the page. */
  let pendingNavigation: { readonly owner: BrowserWindow; readonly cause: Exclude<DesktopNavigationCause, 'page'> } | undefined
  /** The main window's interface has mounted at least once, so a later renderer failure stops a running Desktop. */
  let rendererHealthy = false
  /** The main-window document whose Next client reports its own failures, and the newest client logger message recorded from it. */
  let clientReports: ClientReportsState | undefined
  let replacingWindow = false
  let pendingSettings: DesktopSettingsPage | undefined
  let onboardingSurfaceActive = false
  let settledMainWindowState: MainWindowState | undefined
  let storedMainWindowState: MainWindowState | undefined
  let mainWindowStateTimer: ReturnType<typeof setTimeout> | undefined
  let recoveryStopping: Promise<void> | undefined

  function assertSender(
    event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
    owner: BrowserWindow | undefined,
    origin: string,
  ): void {
    if (!owner || owner.isDestroyed() || event.sender !== owner.webContents
      || event.senderFrame !== owner.webContents.mainFrame || !event.senderFrame.url.startsWith(origin)) {
      throw new Error('Rejected Next IPC sender')
    }
  }

  function assertDesktopSender(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>): void {
    if (event.sender === mainWindow?.webContents) assertSender(event, mainWindow, APP_URL)
    else assertSender(event, shellWindow, 'dsh-app://shell/')
  }

  function reportDesktopLaunch(window: BrowserWindow | undefined): void {
    const launchAnalytics = deps.getLaunchAnalytics()
    if (!launchAnalytics || deps.isQuitting() || deps.runtime.safeMode || deps.runtime.recoveryMode
      || !rendererRecovery?.healthy || !window || window !== mainWindow || window.isDestroyed() || !window.isVisible()) return
    void launchAnalytics.reportReady()
  }

  function show(window: BrowserWindow): void {
    if (deps.isQuitting() || window.isDestroyed()) return
    if (e2eBackgroundMode === 'hidden') {
      reportDesktopLaunch(window)
      return
    }
    if (e2eBackgroundMode === 'inactive') {
      window.setOpacity?.(0)
      window.setIgnoreMouseEvents?.(true)
      window.showInactive?.()
      reportDesktopLaunch(window)
      return
    }
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    reportDesktopLaunch(window)
  }

  function updateWindowMaterials(preferences: DesktopPreferences): void {
    for (const window of [mainWindow, shellWindow]) {
      if (window && !window.isDestroyed()) applyWindowMaterial(window, preferences)
    }
    // Only the application preload listens for material changes. It reads the current value on load.
    const contents = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : undefined
    if (contents && !contents.isDestroyed() && !contents.isCrashed() && contents.getURL().startsWith(APP_URL)) {
      contents.send(IPC.material, windowMaterial(preferences))
    }
  }

  function restoreMainWindowState(): MainWindowState | undefined {
    try {
      storedMainWindowState = deps.mainWindowState.read()
      if (storedMainWindowState === undefined) return undefined
      const { bounds, maximized } = storedMainWindowState
      const workArea = screen.getDisplayMatching(bounds).workArea
      return { bounds: fitMainWindowBounds(bounds, workArea, { width: MAIN_WINDOW_MIN_WIDTH, height: MAIN_WINDOW_MIN_HEIGHT }), maximized }
    } catch (error) {
      deps.runtime.diagnostics.append(`failed to restore main-window state: ${error instanceof Error ? error.message : String(error)}`, 'warn')
      return undefined
    }
  }

  function persistMainWindowState(window: BrowserWindow): void {
    if (mainWindowStateTimer !== undefined) {
      clearTimeout(mainWindowStateTimer)
      mainWindowStateTimer = undefined
    }
    const nextState = captureMainWindowState(window, settledMainWindowState, process.platform)
    settledMainWindowState = nextState
    if (nextState === undefined || (storedMainWindowState !== undefined && sameMainWindowState(nextState, storedMainWindowState))) return
    try {
      deps.mainWindowState.write(nextState)
      storedMainWindowState = nextState
    } catch (error) {
      deps.runtime.diagnostics.append(`failed to save main-window state: ${error instanceof Error ? error.message : String(error)}`, 'warn')
    }
  }

  function scheduleMainWindowState(window: BrowserWindow): void {
    if (mainWindowStateTimer !== undefined) clearTimeout(mainWindowStateTimer)
    mainWindowStateTimer = setTimeout(() => persistMainWindowState(window), MAIN_WINDOW_STATE_DELAY_MS)
    mainWindowStateTimer.unref()
  }

  function createWindow(preload: string, primary = false): BrowserWindow {
    const restored = primary ? restoreMainWindowState() : undefined
    if (primary) settledMainWindowState = restored
    const window = new BrowserWindow({
      width: MAIN_WINDOW_WIDTH,
      height: MAIN_WINDOW_HEIGHT,
      minWidth: MAIN_WINDOW_MIN_WIDTH,
      minHeight: MAIN_WINDOW_MIN_HEIGHT,
      ...(restored?.bounds ?? {}),
      show: false,
      ...(e2eBackgroundMode !== 'off' ? { paintWhenInitiallyHidden: true } : {}),
      ...(e2eBackgroundMode === 'inactive' ? { focusable: false, skipTaskbar: true, opacity: 0 } : {}),
      title: 'OmniMux',
      ...(process.platform !== 'darwin' ? { icon: appWindowIcon(deps.root, process.platform, deps.runtime.preferences.appIcon, deps.systemDark()) } : {}),
      ...(!primary ? auxiliaryWindowChromeOptions() : {}),
      ...(process.platform === 'win32' && primary ? {
        // Match the official initial canvas before the renderer paints its theme.
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1b1c' : '#f9fafb',
        titleBarStyle: 'hidden' as const,
        titleBarOverlay: {
          height: WINDOWS_TITLEBAR_HEIGHT,
          color: WINDOWS_CAPTION_FILL,
          symbolColor: nativeTheme.shouldUseDarkColors ? '#f9fafb' : '#0f1115',
        },
      } : {}),
      ...(process.platform === 'darwin' ? {
        ...(primary ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } } : {}),
        vibrancy: deps.runtime.preferences.macosMaterial === 'transparent' ? 'sidebar' as const : undefined,
        visualEffectState: 'active' as const,
        backgroundColor: '#00000000',
      } : {}),
      // `webviewTag` only on the application document: every attachment is still refused unless
      // `DesktopBrowserGuests` issued the lease, and the guest itself never gets the tag.
      webPreferences: {
        preload: join(deps.root, 'lib', preload),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: primary,
        ...(e2eBackgroundMode !== 'off' ? { backgroundThrottling: false } : {}),
      },
    })
    if (e2eBackgroundMode === 'inactive') {
      window.setIgnoreMouseEvents?.(true)
    }
    // Keep the primitive ID: late console events can arrive after the native window is destroyed.
    const consoleWebContentsId = window.webContents.id
    let intervalStart = Date.now()
    let count = 0
    let failureCount = 0
    // The Host log otherwise misses client slot failures: the renderer can retire
    // an entry (and its portalled dialog) without crashing the Electron process.
    window.webContents.on('console-message', (event) => {
      // Electron puts the message, its level and its source on the event; never assume the text exists.
      const { message, level, sourceId, lineNumber } = event
      if (typeof message !== 'string') return
      // The Next client reports slot crashes and uncaught errors with their plugin and stack; the main frame's
      // console copies would only repeat those records.
      if (window === mainWindow && clientReports?.document === rendererDocumentId && event.frame?.parent === null && CLIENT_REPORTED.test(message)) return
      const failure = level === 'error'
      const bootWarning = message.startsWith('web boot: warning')
      const important = failure || bootWarning
      if (!important && !deps.runtime.preferences.developerLogging) return
      if (Date.now() - intervalStart >= 1000) {
        intervalStart = Date.now()
        count = 0
        failureCount = 0
      }
      const currentCount = important ? ++failureCount : ++count
      if (currentCount > 100) {
        if (currentCount === 101) deps.runtime.diagnostics.record({ source: 'renderer', event: 'console.rate-limited', level: 'warn' })
        return
      }
      deps.runtime.diagnostics.record({
        source: 'renderer',
        event: 'console',
        level: failure ? 'error' : bootWarning || level === 'warning' ? 'warn' : 'info',
        message: message.slice(0, 8192),
        developer: !important,
        fields: {
          webContentsId: consoleWebContentsId,
          ...(typeof sourceId === 'string' ? { sourceId: sourceId.slice(0, 2048) } : {}),
          ...(Number.isFinite(lineNumber) ? { lineNumber } : {}),
        },
      })
    })
    window.once('ready-to-show', () => {
      if (e2eBackgroundMode !== 'off') {
        show(window)
        return
      }
      const maximize = restored?.maximized === true && !deps.isQuitting() && !window.isDestroyed()
      // Windows and Linux show a hidden window maximized at once. A macOS zoom of a hidden window
      // leaves it beside the Stage Manager strip instead, so macOS zooms after the first show.
      if (maximize && process.platform !== 'darwin') window.maximize()
      show(window)
      if (maximize && process.platform === 'darwin') window.maximize()
    })
    applyWindowMaterial(window, deps.runtime.preferences)
    // Shutdown, restart and log-off must not wait on a quit confirmation. query-session-end is only a question
    // that another application can veto without any follow-up message, so it does not count.
    if (process.platform === 'win32') window.on('session-end', () => { deps.setSessionEnding(true) })
    // A cancelled macOS shutdown leaves the process running, and user attention on a window shows the session continues.
    else window.on('focus', () => { deps.setSessionEnding(false) }).on('show', () => { deps.setSessionEnding(false) })
    if (primary) {
      window.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && input.key === ',' && (input.control || input.meta) && !input.alt) {
          event.preventDefault()
          openControls()
        }
      })
      window.on('close', event => {
        persistMainWindowState(window)
        if (!deps.isQuitting() && deps.runtime.preferences.closeToTray && (deps.isTrayAvailable() || e2eBackgroundMode !== 'off')) {
          event.preventDefault()
          window.hide()
        } else if (!deps.isQuitting()) {
          event.preventDefault()
          app.quit()
        }
      })
      const schedule = (): void => scheduleMainWindowState(window)
      window.on('move', schedule).on('resize', schedule).on('maximize', schedule).on('unmaximize', schedule)
      // Only the application document marks its platform, which the official fullscreen rules are scoped to.
      syncWindowFullscreenState(window, process.platform)
    }
    const openExternal = (url: string): void => {
      try {
        if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)) {
          void shell.openExternal(url).catch(error => deps.runtime.report(error))
        }
      } catch { /* Ignore malformed external links. */ }
    }
    // Pages open their windows in the system browser, except the Relay sign-in popup the LiveShare owner page opens.
    const ownerLogin = primary ? liveshareOwnerLogin : undefined
    window.webContents.setWindowOpenHandler((details) => {
      if (ownerLogin?.accepts(details)) return { action: 'allow', overrideBrowserWindowOptions: ownerLogin.windowOptions(window) }
      openExternal(details.url)
      return { action: 'deny' }
    })
    if (ownerLogin !== undefined) {
      window.webContents.on('did-create-window', (child) => {
        ownerLogin.guard(child.webContents, { hostOrigin: () => deps.runtime.auth === undefined ? undefined : new URL(deps.runtime.auth.url).origin, openExternal })
      })
    }
    window.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith(primary ? APP_URL : SHELL_URL)) {
        event.preventDefault()
        openExternal(url)
      }
    })
    window.webContents.on('will-redirect', (event, url) => {
      if (!url.startsWith(primary ? APP_URL : SHELL_URL)) event.preventDefault()
    })
    // The official Desktop pops the same editing menu: native roles without shortcut
    // labels, availability from Chromium, and Windows labels in the application language.
    installEditingContextMenu(window.webContents, window, {
      platform: process.platform,
      labels: () => resolveDesktopLocale(deps.getWindowsLanguage()).messages,
      menu: () => Menu,
    })
    return window
  }

  function openSettings(page: DesktopSettingsPage = 'general'): void {
    // Without a display there is no window to open; browser access is the only way in.
    if (deps.isQuitting() || deps.displayless) return
    if (deps.isOnboarding()) { openControls('onboarding'); return }
    if (deps.runtime.recoveryMode || deps.runtime.state().phase === 'error') { openControls('recovery'); return }
    pendingSettings = page
    openMain()
    mainWindow?.webContents.send(IPC.settingsOpen)
  }

  function openControls(page: ControlsPage = 'general'): void {
    if (deps.isQuitting() || deps.displayless) return
    if (page === 'general' || page === 'tools' || page === 'permissions') {
      openSettings(page === 'permissions' ? 'permissions' : 'general')
      return
    }
    if (page === 'recovery' && !deps.runtime.safeMode && !deps.runtime.recoveryMode) {
      rendererRecovery?.stop()
      deps.runtime.recoveryMode = true
      deps.setOnboarding(false)
      // Destroy bypasses the normal close-to-tray/app-quit handler.
      const previousMain = mainWindow
      mainWindow = undefined
      replacingWindow = true
      try { previousMain?.destroy() } finally { replacingWindow = false }
      const stopping = deps.runtime.backend.stop().finally(() => {
        if (recoveryStopping === stopping) recoveryStopping = undefined
      })
      recoveryStopping = stopping
      void stopping.catch(error => deps.runtime.diagnostics.append(String(error), 'error'))
      deps.refreshNative()
    }
    const locale = deps.nativeLocale.resolve(deps.runtime.selected, deps.getWindowsLanguage())
    deps.setWindowsLanguage(locale)
    const url = `${SHELL_URL}?locale=${locale}&platform=${process.platform}&frame=${auxiliaryWindowHasCustomFrame()}#${page}`
    const resize = (window: BrowserWindow): void => {
      const creating = page === 'create-profile'
      window.setResizable(!creating)
      window.setMinimumSize(creating ? 420 : 680, creating ? 330 : 560)
      window.setSize(creating ? 480 : page === 'onboarding' ? 1040 : 850, creating ? 360 : page === 'onboarding' ? 720 : 800)
      if (process.platform === 'darwin') window.setWindowButtonPosition?.({ x: 16, y: page === 'onboarding' ? 18 : 12 })
    }
    let existing = shellWindow && !shellWindow.isDestroyed() ? shellWindow : undefined
    if (existing?.webContents.isCrashed()) {
      replacingWindow = true
      try { existing.destroy() } finally { replacingWindow = false }
      existing = undefined
    }
    if (existing && page === 'onboarding' && existing.webContents.getURL() === url) {
      show(existing)
      return
    }
    const owner = existing ?? createWindow('preload-shell.cjs')
    if (!existing) {
      shellWindow = owner
      owner.once('closed', () => { if (shellWindow === owner) shellWindow = undefined })
      owner.webContents.on('render-process-gone', (_event, details) => {
        if (deps.isQuitting() || shellWindow !== owner || owner.isDestroyed() || details.reason === 'clean-exit') return
        deps.runtime.diagnostics.record({
          source: 'renderer',
          event: 'process-gone',
          level: 'error',
          fields: { window: 'shell', reason: details.reason, exitCode: details.exitCode },
        })
      })
    }
    resize(owner)
    void owner.loadURL(url).catch(error => {
      if (!deps.isQuitting() && shellWindow === owner && !owner.isDestroyed()) deps.runtime.diagnostics.append(String(error), 'error')
    })
    if (existing) show(owner)
  }

  /** Cancelled or retired window navigations are not Host failures. */
  async function loadMainDocument(owner: BrowserWindow, cause: Exclude<DesktopNavigationCause, 'page'>): Promise<void> {
    const pending = { owner, cause }
    pendingNavigation = pending
    try { await owner.loadURL(APP_URL) } catch (error) {
      if (deps.isQuitting() || owner.isDestroyed() || mainWindow !== owner) return
      const failure = error as { code?: string; errno?: number }
      if (failure?.code === 'ERR_ABORTED' || failure?.errno === -3) return
      throw error
    } finally {
      // A load that settles before its navigation starts must not claim the page's next navigation.
      if (pendingNavigation === pending) pendingNavigation = undefined
    }
  }

  function resetRendererRecovery(owner: BrowserWindow): void {
    rendererRecovery?.stop()
    rendererDocumentId = randomUUID()
    rendererRecovery = new NextRendererRecovery({
      available: () => !deps.isQuitting() && !deps.runtime.recoveryMode && mainWindow === owner && !owner.isDestroyed() && deps.runtime.backend.state.phase !== 'error',
      reload: () => loadMainDocument(owner, 'recovery'),
      exhausted: detail => {
        deps.onRendererFailure?.(`Renderer recovery exhausted: ${detail}`)
        deps.runtime.report(
          new Error(`Renderer recovery exhausted: ${detail}`),
          rendererHealthy ? 'renderer-runtime' : 'renderer-startup',
        )
      },
      healthy: () => {
        rendererHealthy = true
        deps.onRendererHealthy?.()
      },
      record: (event, fields) => {
        // A scheduled or exhausted recovery means the page failed; the report it leads to records the failure itself.
        const level = event === 'renderer.recovery.scheduled' || event === 'renderer.recovery.exhausted' ? 'warn' : 'info'
        deps.runtime.diagnostics.record({ source: 'renderer', event, level, fields })
        // A freshly mounted interface is the sample worth keeping until the next periodic one.
        if (event === 'renderer.ready') void deps.rendererEvidence.refresh()
      },
    })
  }

  function failRenderer(owner: BrowserWindow, error: unknown): void {
    if (deps.isQuitting() || deps.runtime.recoveryMode || mainWindow !== owner || owner.isDestroyed()) return
    rendererRecovery?.fail(error instanceof Error ? error.message : String(error))
  }

  function openMain(): void {
    if (deps.isQuitting() || deps.isConfirmingDataDirectory() || deps.displayless) return
    if (deps.runtime.recoveryMode || deps.runtime.state().phase === 'error') { openControls('recovery'); return }
    if (deps.isOnboarding()) { openControls('onboarding'); return }
    if (mainWindow && !mainWindow.isDestroyed()) { show(mainWindow); return }
    mainWindow = createWindow('preload-app.cjs', true)
    const owner = mainWindow
    rendererHealthy = false
    const shortcuts = deps.getDesktopShortcuts()!
    // The guest owner installs its own navigation, crash and destruction release paths.
    deps.browserGuests.bind(owner, (guest, name) => shortcuts.attachGuest(owner, guest, name))
    shortcuts.attach(owner)
    resetRendererRecovery(owner)
    mainWindow.on('closed', () => {
      if (mainWindow !== owner) return
      rendererRecovery?.stop()
      mainWindow = undefined
      onboardingSurfaceActive = false
    })
    mainWindow.webContents.on('did-start-navigation', (details, _url, inPlace, isMain) => {
      if (!isMain || inPlace || mainWindow !== owner) return
      const pending = pendingNavigation?.owner === owner ? pendingNavigation : undefined
      if (pending) pendingNavigation = undefined
      const cause = pending?.cause ?? 'page'
      rendererDocumentId = randomUUID()
      // Every document records who started it, so a reload without recovery records is still attributable.
      deps.runtime.diagnostics.record({
        source: 'renderer',
        event: 'renderer.navigation',
        fields: { cause, initiator: details.initiator ? 'frame' : 'none' },
      })
      rendererRecovery?.navigating(cause)
    })
    mainWindow.webContents.on('did-finish-load', () => {
      if (mainWindow !== owner) return
      rendererRecovery?.loaded()
      if (deps.runtime.backend.state.phase === 'ready') rendererRecovery?.booted()
      reportDesktopLaunch(owner)
    })
    // Chromium reports a main window that stopped answering input, and again once it answers.
    let unresponsiveAt: number | undefined
    owner.on('unresponsive', () => {
      if (deps.isQuitting() || mainWindow !== owner || unresponsiveAt !== undefined) return
      unresponsiveAt = Date.now()
      deps.runtime.diagnostics.record({ source: 'renderer', event: 'window.unresponsive', level: 'warn' })
    })
    owner.on('responsive', () => {
      if (deps.isQuitting() || mainWindow !== owner || unresponsiveAt === undefined) return
      deps.runtime.diagnostics.record({ source: 'renderer', event: 'window.responsive', fields: { durationMs: Date.now() - unresponsiveAt } })
      unresponsiveAt = undefined
    })
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      if (deps.isQuitting() || mainWindow !== owner || owner.isDestroyed() || deps.runtime.recoveryMode) return
      // Preserve the native exit code even when automatic recovery succeeds.
      deps.runtime.diagnostics.record({
        source: 'renderer',
        event: 'process-gone',
        level: 'error',
        fields: { reason: details.reason, exitCode: details.exitCode },
      })
      if (details.reason === 'clean-exit') return
      deps.runtime.memory.incident({ process: 'renderer', reason: details.reason, exitCode: details.exitCode })
      deps.onRendererFailure?.(`Renderer: ${details.reason}`)
      failRenderer(owner, new Error(`Renderer: ${details.reason}`))
    })
    mainWindow.webContents.on('preload-error', (_event, _path, error) => {
      deps.onRendererFailure?.(error instanceof Error ? error.message : String(error))
      failRenderer(owner, error)
    })
    mainWindow.webContents.on('did-fail-load', (_event, code, message, _url, isMain) => {
      if (isMain && code !== -3) failRenderer(owner, new Error(message))
    })
    void loadMainDocument(owner, 'open').catch(error => failRenderer(owner, error))
  }

  async function reloadMain(): Promise<void> {
    onboardingSurfaceActive = false
    const existing = mainWindow
    openMain()
    // A newly created window already started its first navigation in openMain().
    if (existing && existing === mainWindow && !existing.isDestroyed()) {
      resetRendererRecovery(existing)
      await loadMainDocument(existing, 'reload').catch(error => failRenderer(existing, error))
    }
  }

  return {
    getMainWindow: () => mainWindow,
    getShellWindow: () => shellWindow,
    getAllManagedWindows: () => [mainWindow, shellWindow],
    getRendererDocumentId: () => rendererDocumentId,
    getClientReports: () => clientReports,
    setClientReports: value => { clientReports = value },
    isReplacingWindow: () => replacingWindow,
    isOnboardingSurfaceActive: () => onboardingSurfaceActive,
    setOnboardingSurfaceActive: active => { onboardingSurfaceActive = active },
    getRecoveryStopping: () => recoveryStopping,
    takePendingSettings: () => {
      const page = pendingSettings
      pendingSettings = undefined
      return page
    },
    show,
    reportDesktopLaunch,
    updateWindowMaterials,
    openSettings,
    openControls,
    openMain,
    reloadMain,
    failRenderer,
    stopRendererRecovery: () => { rendererRecovery?.stop() },
    notifyRendererBooted: () => { rendererRecovery?.booted() },
    reportRendererStatus: status => { rendererRecovery?.report(status) },
    persistMainWindowStateIfLive: () => { if (mainWindow && !mainWindow.isDestroyed()) persistMainWindowState(mainWindow) },
    hideAllWindows: () => {
      for (const window of [mainWindow, shellWindow]) {
        if (window && !window.isDestroyed()) window.hide()
      }
    },
    assertSender,
    assertDesktopSender,
  }
}
