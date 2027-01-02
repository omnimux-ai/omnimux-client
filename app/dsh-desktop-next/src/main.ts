/** Official Desktop transport with a Host-independent native shell (composition root). */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { freemem, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  app,
  BrowserWindow,
  crashReporter,
  dialog,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  protocol,
  safeStorage,
  session,
  shell,
} from 'electron'
import type { DesktopAppIcon } from './app-icon.ts'
import { unpackedPath } from './asar-archive-policy.ts'
import { DesktopBrowserGuests } from './browser-guests.ts'
import { startCrashReporting } from './crash-reporting.ts'
import {
  DATA_DIRECTORY_VARIABLE,
  DATA_LOCATION_ROOT_VARIABLE,
  dataDirectoryLocationFile,
  dataDirectoryLocationRoot,
  readDataDirectory,
} from './data-directory.ts'
import { type DesktopState } from './desktop-contract.ts'
import { extractDeepLinkFromArgv, parseDesktopDeepLink, type DesktopDeepLink } from './deep-link.ts'
import { DesktopLaunchAnalytics } from './desktop-launch-analytics.ts'
import { NextDesktopRuntime } from './desktop-runtime.ts'
import { E2E_BACKGROUND_CHROMIUM_SWITCHES, resolveE2eBackgroundMode } from './e2e-background.ts'
import { displaylessLaunch, displaylessRestartArguments } from './displayless.ts'
import { cleanupDisposableTree } from './disposable-tree.ts'
import { dshCommandArguments, dshCommandInvocation } from './dsh-command.ts'
import { createNativePermissions } from './electron-permissions.ts'
import { syncLinuxDesktopEntry, syncWindowsShortcuts, windowsShortcutDirectories } from './installed-app-icon.ts'
import { installDesktopShortcuts } from './keyboard.ts'
import { APP_URL, IPC } from './ipc.ts'
import { desktopLanAddresses } from './lan-addresses.ts'
import { createCommandDispatcher } from './main/commands.ts'
import { createDataDirectoryFlows } from './main/data-directory-flows.ts'
import { createMainDialogs } from './main/dialogs.ts'
import { createDisplaylessLifecycle } from './main/displayless-lifecycle.ts'
import { registerDesktopProtocolAndIpc, registerWindowsMenuIpc } from './main/ipc-protocol.ts'
import { createRecoveryController } from './main/recovery-actions.ts'
import { createShutdownController } from './main/shutdown.ts'
import { createUpdateInstallCoordinator } from './main/update-install.ts'
import { createWindowController } from './main/windows.ts'
import { FileMainWindowStateStore } from './main-window-state.ts'
import { preferredDesktopLocale, resolveDesktopLocale, roleApplicationMenuTemplate } from './menu-locale.ts'
import { NativeDesktop, appWindowIcon } from './native-desktop.ts'
import { NativeLocaleStore } from './native-locale.ts'
import { PlatformLoginWindow } from './platform-login-window.ts'
import { DesktopPlatformView } from './platform-view.ts'
import { DesktopOmniMuxWebView } from './omnimux-web-view.ts'
import { applyDesktopPackageManagerPolicy } from './pnpm-policy.ts'
import { privateDirectory } from './private-files.ts'
import type { DesktopProductIdentity } from './product-identity.ts'
import { NEXT_PACKAGE, NextProfiles } from './profiles.ts'
import { programDirectory } from './program-directory.ts'
import { DesktopQuitConfirmation } from './quit-confirmation.ts'
import {
  BACKGROUND_ARGUMENT,
  DE_ELEVATED_ARGUMENT,
  ONBOARDING_ARGUMENT,
  RECOVERY_ARGUMENT,
  SAFE_ARGUMENT,
} from './relaunch.ts'
import { resolveDesktopIdentity } from './release-channel.ts'
import { RollingRendererEvidence } from './renderer-evidence.ts'
import { DesktopRuntimeHealthWriter } from './runtime-health.ts'
import { DESKTOP_RUNTIME_FILE, readInstalledPackageVersion, verifyPackagedRuntimeIdentity } from './runtime-tree.ts'
import { createSandboxLaunchReporter, gpuLaunchFailure, lowIntegrityLaunchDialog, rendererLaunchFailure } from './sandbox-launch.ts'
import { resolveDesktopShellEnvironment, type DesktopShellEnvironmentResolution } from './shell-environment.ts'
import { ensureUtf8Locale } from './shell-locale.ts'
import { claimDesktopSingleInstance } from './single-instance.ts'
import { probeSystemProxy, type DesktopSystemProxyProbe } from './system-proxy.ts'
import * as systemProxyConfig from './system-proxy-configuration.ts'
import { deElevateAtStartup, lowIntegrityAtStartup, windowsElevation } from './windows-elevation.ts'

// Below Medium integrity Chromium cannot start its GPU process and ends the launch without a word (#1564).
const lowIntegrity = lowIntegrityAtStartup({ platform: process.platform, argv: process.argv, executable: process.execPath })
if (lowIntegrity) {
  const text = lowIntegrityLaunchDialog(lowIntegrity, preferredDesktopLocale(app.getPreferredSystemLanguages()))
  dialog.showErrorBox(text.title, `${text.message}\n\n${text.detail}`)
  app.exit(1)
}
// An elevated Windows launch restarts with the user's normal token before Chromium starts any child (#1487).
const startupElevation = deElevateAtStartup({ platform: process.platform, packaged: app.isPackaged, argv: process.argv, executable: process.execPath })
if (startupElevation.relaunched) app.exit(0)
const startupElevationState = startupElevation.relaunched ? {} : startupElevation.state

// Inherit the package policy across the Host and every runtime child process.
applyDesktopPackageManagerPolicy(process.env)

const root = dirname(NEXT_PACKAGE)
// Resolve channel identity from bundle metadata before setting userData or resolving home.
// Fail closed on missing, corrupt, or conflicting Dev metadata so a Dev bundle can never
// silently fall back to production `~/.omnimux`.
let identity: DesktopProductIdentity
try {
  identity = resolveDesktopIdentity({
    packaged: app.isPackaged,
    platform: process.platform,
    execPath: process.execPath,
    resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
    env: process.env,
  })
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error)
  process.stderr.write(`dsh-desktop-next: fatal release-channel error: ${detail}\n`)
  try {
    dialog.showErrorBox('OmniMux Release Channel Error', detail)
  } catch { /* Headless or early exit before dialog is available. */ }
  app.exit(1)
  process.exit(1)
}
// Workspace and data directory choices stay out of the installation (#1564).
const program = programDirectory(process.platform, process.execPath)
// Read once: an in-app relaunch inherits this process's environment, not later user variables.
const environmentHome = process.env[DATA_DIRECTORY_VARIABLE] || undefined
// The in-app choice keeps its former Next-owned anchor, whatever the variable says.
const locationRoot = dataDirectoryLocationRoot(
  app.isPackaged,
  () => app.getPath('appData'),
  root,
  identity.userDataDirectoryName,
  process.env[DATA_LOCATION_ROOT_VARIABLE] || undefined,
)
const locationFile = dataDirectoryLocationFile(locationRoot)
const dataLocation = readDataDirectory(locationRoot, environmentHome, undefined, identity.homeDirectoryName)
const home = dataLocation.home
let dataSource = dataLocation.source
// Linux has no tray terminal; `<app> dsh …` is its `dsh` command and never opens the desktop (#1568).
const dshArguments = dshCommandArguments(process.argv, process.platform, process.defaultApp === true)
if (dshArguments !== undefined) execDshCommand(dshArguments)
// Linux without a display server: Chromium has already picked its platform, so restart on the headless one
// before it sets up the interface. That launch has no tray or window and serves the user through browser access.
const displaylessArguments = displaylessRestartArguments(process.platform, process.env, process.argv)
if (displaylessArguments !== undefined) process.execve!(process.execPath, [process.execPath, ...displaylessArguments], process.env)
const displayless = displaylessLaunch(process.platform, process.argv)
if (displayless) app.disableHardwareAcceleration()
if (!app.commandLine?.hasSwitch?.('js-flags')) {
  app.commandLine?.appendSwitch('js-flags', '--optimize-for-size')
}
const e2eBackgroundMode = resolveE2eBackgroundMode(process.env)
if (e2eBackgroundMode !== 'off') {
  for (const flag of E2E_BACKGROUND_CHROMIUM_SWITCHES) {
    app.commandLine?.appendSwitch(flag.replace(/^--/u, ''))
  }
  if (process.platform === 'darwin') {
    app.setActivationPolicy?.('accessory')
    app.dock?.hide?.()
  }
}
const normalElectronData = join(home, 'electron-user-data')
privateDirectory(normalElectronData)
app.setName(identity.productName)
// Keep one application owner across normal and safe launches, before switching
// Chromium storage to the disposable environment.
app.setPath('userData', normalElectronData)
const HOST_REVEAL_COOLDOWN_MS = 1_500
let mainWindowBootstrapReady = false
let pendingDeepLink: DesktopDeepLink | null = extractDeepLinkFromArgv(process.argv, identity.protocolScheme)
let lastHostRevealAt = 0

function revealDesktopForActivation(options?: { readonly rateLimited?: boolean; readonly openWindow?: () => void }): void {
  if (!mainWindowBootstrapReady || shutdown.isQuitting() || displayless || !app.isReady()) return
  if (options?.rateLimited) {
    const now = Date.now()
    if (now - lastHostRevealAt < HOST_REVEAL_COOLDOWN_MS) return
    lastHostRevealAt = now
  }
  const openWindow = options?.openWindow ?? (() => windows.openMain())
  openWindow()
  if (e2eBackgroundMode !== 'off') return
  if (process.platform === 'darwin') {
    if (app.isHidden?.()) app.show?.()
    app.focus?.({ steal: true })
    return
  }
  const target = windows.getMainWindow() ?? windows.getShellWindow()
  if (target && !target.isDestroyed()) {
    if (target.isMinimized()) target.restore()
    target.moveTop?.()
    target.focus()
  }
}

// app.exit() before the message loop exits at once; never let the replaced launch own the instance regardless.
// Without a display, another launch can only ask for the browser link again.
const ownsInstance = !startupElevation.relaunched && claimDesktopSingleInstance(app, () => { if (displayless) displaylessLifecycle.announce(true); else revealDesktopForActivation({ openWindow: () => windows.openMain() }) })
if (ownsInstance) {
  app.on('open-url', (event, rawUrl) => {
    event.preventDefault()
    const parsed = parseDesktopDeepLink(rawUrl, identity.protocolScheme)
    if (parsed === null) return
    if (mainWindowBootstrapReady) revealDesktopForActivation()
    else pendingDeepLink = parsed
  })
}
const safeModeRequested = process.argv.includes(SAFE_ARGUMENT)
const safeElectronData = join(normalElectronData, 'safe-mode')
if (ownsInstance) {
  if (safeModeRequested) {
    cleanupDisposableTree(safeElectronData)
    privateDirectory(safeElectronData)
  } else {
    try { cleanupDisposableTree(safeElectronData) } catch (error) { console.error('Next Safe Mode state cleanup failed', error) }
  }
}
const electronData = ownsInstance && safeModeRequested ? safeElectronData : normalElectronData
const nativeLocale = new NativeLocaleStore(safeModeRequested ? electronData : home)
const mainWindowState = new FileMainWindowStateStore(safeModeRequested ? electronData : home)
app.setPath('userData', electronData)
app.setPath('sessionData', electronData)
protocol.registerSchemesAsPrivileged([{
  scheme: 'dsh-app',
  privileges: {
    // As upstream Desktop registers it: `codeCache` lets V8 reuse compiled application scripts across launches.
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
    codeCache: true,
  },
}])

let launchAnalytics: DesktopLaunchAnalytics | undefined
// Storage partitions outlive individual windows, so the guest owner is process-scoped.
let desktopShortcuts: ReturnType<typeof installDesktopShortcuts> | undefined
/** Removes the native file drag's temporary exports, where the followed DSH release drags files natively. */
let disposeFileDrag: (() => Promise<void>) | undefined
let diagnosticsFile: string | undefined
let onboarding = false
let onboardingComputerUse = false
let systemProxy: DesktopSystemProxyProbe = {}
let hostEnvironmentReady: Promise<void> | undefined
let windowsLanguage = 'en'

const require = createRequire(NEXT_PACKAGE)
const webRoot = dirname(require.resolve('@deepseek-ai/dsh-web-frontend/dist/index.html'))
const manifest = JSON.parse(readFileSync(NEXT_PACKAGE, 'utf8')) as { version: string; desktopName?: string }
const version = manifest.version
/** The dsh runtime beside this shell; a development tree may hoist it elsewhere, and the packaged check then reports it. */
let dshVersion: string | undefined
try { dshVersion = readInstalledPackageVersion(root, '@deepseek-ai/dsh') } catch { /* Not installed beside the shell; only diagnostics lose the field. */ }

const runtimeHealth = ownsInstance && !safeModeRequested
  ? new DesktopRuntimeHealthWriter({
    home,
    releaseChannel: identity.releaseChannel,
    appVersion: version,
    dshVersion: dshVersion ?? null,
    warn: message => runtime.diagnostics.append(message, 'warn'),
  })
  : undefined

function activeProfileDirectory(): string | undefined {
  try {
    return runtime.profiles.directory(runtime.selected)
  } catch {
    return undefined
  }
}

// Local-only Crashpad, started before any child process exists, so renderers, the GPU process and the
// Node-mode Host inherit its handler. Dumps stay beside the normal launch, never in Safe Mode's
// disposable state.
const crashDumps = join(normalElectronData, 'Crashpad')
if (ownsInstance) {
  try {
    app.setPath('crashDumps', crashDumps)
    startCrashReporting(crashReporter, { productName: identity.productName, version, dsh: dshVersion })
  } catch (error) { console.error('Local crash reporting is unavailable', error) }
}

// Finder and Dock launches carry no login-shell exports. Reading them takes one login shell's startup
// and no Electron API, so it overlaps Electron's own startup; the Host still waits for the result.
function readProxySnapshot(): Promise<systemProxyConfig.SystemProxySnapshot> {
  if (typeof systemProxyConfig.readSystemProxySnapshot === 'function') {
    return systemProxyConfig.readSystemProxySnapshot(process.platform)
  }
  return systemProxyConfig.readSystemProxyConfiguration(process.platform).then(configuration => ({ configuration }))
}

const shellEnvironment = ownsInstance ? readShellEnvironment() : undefined
const systemProxySnapshot = ownsInstance ? readProxySnapshot() : undefined

const dialogs = createMainDialogs({
  getLanguage: () => windowsLanguage,
  getWindows: () => [windows.getShellWindow(), windows.getMainWindow()],
  showWindow: window => windows.show(window),
  isQuitting: () => shutdown.isQuitting(),
  isBusy: () => runtime.busy,
  program,
  getUpdateSnapshot: () => updateCoordinator.snapshot(),
  downloadUpdate: () => updateCoordinator.download(),
  warn: error => runtime.diagnostics.append(String(error), 'warn'),
})

if (!ownsInstance && displayless) {
  windowsLanguage = preferredDesktopLocale(app.getPreferredSystemLanguages())
  // This launch cannot tell how the running one started; each kind shows the link in its own place.
  process.stderr.write(`${dialogs.t(
    'OmniMux 已在运行。如果它是在无桌面环境中启动的，会在自己的终端或服务日志里再打印一次浏览器访问链接；如果它运行在桌面上，请在它的设置里查看浏览器访问链接。',
    'OmniMux is already running. Started without a desktop, it prints the browser access link again in its own terminal or service log; running on a desktop, it shows the link in its settings.',
  )}\n`)
}

/** The official account plugin's embedded Platform page; the Host supplies its grant and the application renderer asks for pages. */
const platformView = new DesktopPlatformView(
  join(root, 'lib', 'preload-platform-account.cjs'),
  () => dialogs.language() === 'zh' ? 'zh_CN' : 'en_US',
  process.platform === 'darwin' || process.platform === 'win32' ? process.platform : null,
  dshVersion,
)
const omniMuxWebView = new DesktopOmniMuxWebView({
  preload: join(root, 'lib', 'preload-omnimux-web.cjs'),
  getLocale: () => dialogs.language(),
  getHostAuth: () => runtime.auth,
  downloadsDir: () => app.getPath('downloads'),
  attachInput: (owner, contents) => desktopShortcuts?.attachEmbeddedView(owner, contents, 'omnimux-web-influencer'),
  warn: (message) => runtime.diagnostics.append(message, 'warn'),
})
/** The bundled interpreter payload of this CPU: beside the archive when packaged, prepared by `prepare:runtime` in development. */
const primaryRuntime = join(
  app.isPackaged ? join(process.resourcesPath, 'runtime') : join(root, '.desktop-build', 'runtime'),
  process.arch,
  'primary-runtime',
)
/**
 * The last sample of a page that still answered. A failure report written after a renderer crash or
 * a hang has nothing to ask, so it falls back to this instead of saying only "unavailable".
 */
const rendererEvidence = new RollingRendererEvidence(() => windows.getMainWindow()?.webContents)
const browserGuests = new DesktopBrowserGuests(() => runtime.hostOrigins())
const permissions = createNativePermissions()

const runtime = new NextDesktopRuntime({
  home,
  root,
  primaryRuntime,
  releaseChannel: identity.releaseChannel,
  executable: process.execPath,
  addresses: () => [...desktopLanAddresses()],
  systemProxy: () => systemProxy,
  prepareEnvironment: () => prepareHostEnvironment(),
  memoryProbe: {
    appMetrics: () => app.getAppMetrics(),
    system: () => {
      // On Windows, Chromium reports GlobalMemoryStatusEx's page-file figures as swap: the commit
      // limit and the commit still available, which run out before physical memory does (#1511).
      const memory = process.platform === 'win32' ? process.getSystemMemoryInfo() : undefined
      return {
        total: totalmem(),
        free: freemem(),
        ...(memory === undefined ? {} : { commitLimit: memory.swapTotal * 1024, commitFree: memory.swapFree * 1024 }),
      }
    },
  },
  // Read lazily: the window exists only after the runtime starts.
  renderer: () => windows.getMainWindow()?.webContents,
  rendererEvidence: () => rendererEvidence.last(),
  ...(safeModeRequested ? { stateHome: electronData } : {}),
  certificate: async addresses => {
    const { createLanHttpsCertificate, lanHttpsCertificateDiagnostic } = await import('./lan-https-certificate.ts')
    try {
      return await createLanHttpsCertificate(electronData, addresses, {
        available: () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
        seal: bytes => safeStorage.encryptString(Buffer.from(bytes).toString('utf8')),
        open: bytes => Buffer.from(safeStorage.decryptString(Buffer.from(bytes)), 'utf8'),
      })
    } catch (error) {
      runtime.diagnostics.append(lanHttpsCertificateDiagnostic(error), 'warn')
      throw error
    }
  },
  onFailure: () => {
    runtimeHealth?.recordHostPhase({
      profile: runtime.selected,
      profileDir: activeProfileDirectory(),
      hostPhase: 'error',
      hostPid: runtime.hostPid ?? null,
      safeMode: runtime.safeMode,
      recoveryMode: true,
      error: runtime.failure || 'Desktop runtime failure',
    })
    if (!app.isReady()) return
    if (displayless) displaylessLifecycle.stop()
    else windows.openControls('recovery')
  },
  onChange: () => {
    const phase = runtime.backend.state.phase
    const hostError = phase === 'error' ? (runtime.failure || 'Host failed') : undefined
    runtimeHealth?.recordHostPhase({
      profile: runtime.selected,
      profileDir: activeProfileDirectory(),
      hostPhase: phase,
      hostPid: runtime.hostPid ?? null,
      safeMode: runtime.safeMode,
      recoveryMode: runtime.recoveryMode,
      ...(hostError === undefined ? {} : { error: hostError }),
    })
    if (!app.isReady()) return
    if (phase === 'ready') windows.notifyRendererBooted()
    notifyStateChanged()
    displaylessLifecycle.announce()
  },
  onRestart: () => commands.run({ type: 'restart' }),
  onTerminal: () => commands.run({ type: 'terminal' }),
  onReveal: () => revealDesktopForActivation({ rateLimited: true }),
  onNotification: notification => { if (!displayless) native.notify(notification) },
  onStartupSlow: notice => shutdown.isQuitting() || !app.isReady() || displayless ? () => {} : native.notifyStartupSlow(notice),
  onPlatformSession: platformSession => platformView.setSession(platformSession),
  onPlatformLogin: (request) => {
    if (shutdown.isQuitting() || !app.isReady()) return
    if (request.action === 'close') {
      platformLogin.close()
      if (request.focus && !displayless) windows.openMain()
      return
    }
    const url = platformLoginUrl(request.url)
    // Without a display only the user's own browser can open the sign-in page.
    if (displayless) {
      process.stdout.write(`${dialogs.t('在浏览器中打开以登录', 'Open in a browser to sign in')}: ${url}\n`)
      return
    }
    // A system browser reaches the Host's loopback callback only while browser access is on;
    // otherwise the built-in window replays the callback with the native credentials.
    if (runtime.state().browserUrl !== null) {
      void shell.openExternal(url).catch(error => runtime.diagnostics.append(String(error), 'warn'))
    } else platformLogin.open(url)
  },
  onPermission: async (action, permission) => {
    if (shutdown.isQuitting()) throw new Error('Desktop is shutting down')
    const snapshot = permissions.query(permission)
    // Host calls reveal the permission dialog on every platform; only a user click there may prompt
    // the OS. Platforms without an OS request or settings shortcut still receive the dialog, which
    // reports the current status, because silence would leave the request without any visible answer.
    if (action === 'open-settings' || (action === 'request' && snapshot.status !== 'granted')) {
      windows.openSettings('permissions')
    }
    return snapshot
  },
})
if (ownsInstance) runtime.diagnostics.crashDumps = crashDumps

const platformLogin = new PlatformLoginWindow({
  BrowserWindow,
  session: partition => session.fromPartition(partition),
  host: () => runtime.auth,
  // Product sign-in is the OmniMux account; only the model-credential flow can still reach this window.
  parent: () => windows.getMainWindow(),
  title: () => dialogs.t('登录模型账号', 'Sign in to model account'),
  dark: () => nativeTheme.shouldUseDarkColors,
  warn: error => runtime.diagnostics.append(String(error), 'warn'),
  e2eBackgroundMode,
})

const native = new NativeDesktop({
  root,
  language: () => windowsLanguage,
  state,
  window: () => windows.getMainWindow(),
  show: () => windows.openMain(),
  run: value => commands.run(value),
  warn: error => runtime.diagnostics.append(String(error), 'warn'),
  appIcon: (): DesktopAppIcon => runtime.preferences.appIcon,
  dark: systemDark,
  packaged: app.isPackaged,
  windows: () => BrowserWindow.getAllWindows(),
  dock: () => (e2eBackgroundMode === 'off' ? app.dock : undefined),
  installed: applyInstalledAppIcon,
})

/** Upstream Desktop's quit confirmation: it asks only when the running Host reports work that quitting would interrupt. */
const quitConfirmation = new DesktopQuitConfirmation({
  locale: () => resolveDesktopLocale(windowsLanguage),
  inspect: action => updateCoordinator.inspectQuit(action),
  // No owner window: a hidden window stays hidden and the native box is its own top-level window. A quit
  // from the menu bar or the Dock leaves macOS inactive, where the alert would open behind other applications.
  show: (options) => {
    if (process.platform === 'darwin' && e2eBackgroundMode === 'off') app.focus({ steal: true })
    return dialog.showMessageBox(options)
  },
  // macOS raises the open alert with the application; Electron exposes no handle to the Windows task
  // dialog, so a repeated request there only joins the open decision.
  focus: () => { if (process.platform === 'darwin' && e2eBackgroundMode === 'off') app.focus({ steal: true }) },
  // The task dialog draws its main icon at the system icon size from the multi-size ICO of the chosen app icon.
  icon: () => {
    const icon = appWindowIcon(root, process.platform, runtime.preferences.appIcon, systemDark())
    return icon === undefined ? undefined : nativeImage.createFromPath(icon)
  },
})

const updateCoordinator = createUpdateInstallCoordinator({
  version,
  releaseChannel: identity.releaseChannel,
  electronData,
  runtime,
  dialogs,
  getWindowsLanguage: () => windowsLanguage,
  getMainWindow: () => windows.getMainWindow(),
  isQuitting: () => shutdown.isQuitting(),
  refreshNative: notifyStateChanged,
  notifyUpdateAvailable: (nextVersion, onClick) => native.notifyUpdate(nextVersion, onClick),
  confirmUpdateQuit: showConfirmation => quitConfirmation.confirm('update', showConfirmation),
  setInstallingUpdate: value => shutdown.setInstallingUpdate(value),
})

function notifyStateChanged(): void {
  native.refresh()
  const mainWindow = windows.getMainWindow()
  if (!mainWindow || mainWindow.isDestroyed()) return
  const contents = mainWindow.webContents
  if (!contents || contents.isDestroyed() || contents.isCrashed()) return
  if (contents.getURL().startsWith(APP_URL)) {
    contents.send(IPC.stateChanged)
  }
}

const windows = createWindowController({
  root,
  displayless,
  runtime,
  nativeLocale,
  mainWindowState,
  browserGuests,
  rendererEvidence,
  getDesktopShortcuts: () => desktopShortcuts,
  getLaunchAnalytics: () => launchAnalytics,
  isQuitting: () => shutdown.isQuitting(),
  isConfirmingDataDirectory: () => dataDirectoryFlows.isConfirming(),
  isOnboarding: () => onboarding,
  setOnboarding: value => { onboarding = value },
  getWindowsLanguage: () => windowsLanguage,
  setWindowsLanguage: value => { windowsLanguage = value },
  setSessionEnding: value => shutdown.setSessionEnding(value),
  isTrayAvailable: () => native.available,
  refreshNative: () => native.refresh(),
  systemDark,
  e2eBackgroundMode,
  onRendererHealthy: () => {
    runtimeHealth?.recordRendererHealthy()
  },
  onRendererFailure: detail => {
    runtimeHealth?.recordRendererFailure(detail)
  },
})

const dataDirectoryFlows = createDataDirectoryFlows({
  home,
  environmentHome,
  locationRoot,
  locationFile,
  dataLocation,
  identity,
  program,
  safeModeRequested,
  displayless,
  suppressActivation: e2eBackgroundMode !== 'off',
  runtime,
  dialogs,
  getDataSource: () => dataSource,
  setDataSource: source => { dataSource = source },
  getMainWindow: () => windows.getMainWindow(),
  stopRendererRecovery: () => windows.stopRendererRecovery(),
  getRecoveryStopping: () => windows.getRecoveryStopping(),
  reloadMain: () => windows.reloadMain(),
  setRelaunch: args => shutdown.setRelaunch(args),
  quitWithoutConfirmation: () => shutdown.quitWithoutConfirmation(),
})

const recoveryActions = createRecoveryController({
  home,
  runtime,
  dialogs,
  prepareHostEnvironment,
  getDiagnosticsFile: () => diagnosticsFile,
  getRecoveryStopping: () => windows.getRecoveryStopping(),
  changeDataDirectory: restoreDefault => dataDirectoryFlows.changeDataDirectory(restoreDefault),
  setRelaunch: args => shutdown.setRelaunch(args),
  quitWithoutConfirmation: () => shutdown.quitWithoutConfirmation(),
})

const commands = createCommandDispatcher({
  root,
  home,
  version,
  displayless,
  runtime,
  dialogs,
  updates: updateCoordinator,
  state,
  confirmQuit: action => quitConfirmation.confirm(action),
  prepareHostEnvironment,
  openMain: () => windows.openMain(),
  reloadMain: () => windows.reloadMain(),
  openControls: page => windows.openControls(page),
  closeShellWindow: () => windows.getShellWindow()?.close(),
  hideShellWindow: () => windows.getShellWindow()?.hide(),
  getMainWindow: () => windows.getMainWindow(),
  getShellWindow: () => windows.getShellWindow(),
  stopRendererRecovery: () => windows.stopRendererRecovery(),
  getRecoveryStopping: () => windows.getRecoveryStopping(),
  updateWindowMaterials: preferences => windows.updateWindowMaterials(preferences),
  isQuitting: () => shutdown.isQuitting(),
  isOnboarding: () => onboarding,
  setOnboarding: value => { onboarding = value },
  getWindowsLanguage: () => windowsLanguage,
  refreshNative: notifyStateChanged,
  setRelaunch: args => shutdown.setRelaunch(args),
  quitWithoutConfirmation: () => shutdown.quitWithoutConfirmation(),
  handleRecoveryAction: input => recoveryActions.handleRecoveryAction(input),
  restoreCheckpoint: id => recoveryActions.restoreCheckpoint(id),
  changeDataDirectory: restoreDefault => dataDirectoryFlows.changeDataDirectory(restoreDefault),
  backupDataDirectory: () => dataDirectoryFlows.backupDataDirectory(),
  setDiagnosticsFile: file => { diagnosticsFile = file },
})

const displaylessLifecycle = createDisplaylessLifecycle({
  displayless,
  runtime,
  dialogs,
  isOnboarding: () => onboarding,
  setOnboarding: value => { onboarding = value },
  isQuitting: () => shutdown.isQuitting(),
  quitWithoutConfirmation: () => shutdown.quitWithoutConfirmation(),
})

const shutdown = createShutdownController({
  ownsInstance,
  displayless,
  safeModeRequested,
  safeElectronData,
  runtime,
  dialogs,
  confirmQuit: () => quitConfirmation.confirm(),
  disposeQuitConfirmation: () => quitConfirmation.dispose(),
  stopRendererRecovery: () => windows.stopRendererRecovery(),
  stopRendererEvidence: () => rendererEvidence.stop(),
  persistMainWindowStateIfLive: () => windows.persistMainWindowStateIfLive(),
  hideAllWindows: () => windows.hideAllWindows(),
  getAllManagedWindows: () => windows.getAllManagedWindows(),
  isTrayAvailable: () => native.available,
  openMain: () => windows.openMain(),
  closeNative: () => native.close(),
  closePlatformLogin: () => platformLogin.close(),
  disposePlatformView: () => platformView.dispose(),
  disposeOmniMuxWebView: () => omniMuxWebView.dispose(),
  disposeUpdates: installing => updateCoordinator.dispose(installing),
  launchUpdateInstaller: () => updateCoordinator.launchInstaller(),
  disposeRecoveryRunner: () => recoveryActions.disposeRunner(),
  disposeFileDrag: () => disposeFileDrag?.(),
  isDisplaylessFailed: () => displaylessLifecycle.hasFailed(),
  onShutdownStart: () => {
    runtimeHealth?.recordExiting()
  },
})
shutdown.installBeforeQuitHandler()

function systemDark(): boolean {
  if (process.platform === 'win32') return nativeTheme.shouldUseDarkColorsForSystemIntegratedUI
  return process.platform === 'linux' && nativeTheme.shouldUseDarkColors
}

function applyInstalledAppIcon(_icon: DesktopAppIcon, _dark: boolean): void {
  if (!app.isPackaged || runtime.safeMode || (process.platform !== 'win32' && process.platform !== 'linux')) return
  const platform = process.platform
  const legacyWindowsIcons = [
    unpackedPath(join(root, 'build', 'app-icon-dark.ico')),
    unpackedPath(join(root, 'build', 'classic', 'app-icon.ico')),
  ]
  setImmediate(() => {
    if (shutdown.isQuitting()) return
    try {
      const result = platform === 'win32'
        ? syncWindowsShortcuts({
          icon: process.execPath,
          ours: legacyWindowsIcons,
          execPath: process.execPath,
          name: identity.productName,
          directories: windowsShortcutDirectories({ desktop: app.getPath('desktop'), appData: app.getPath('appData') }, process.env),
          shell,
        })
        : manifest.desktopName === undefined
          ? { changed: [], failed: [] }
          : syncLinuxDesktopEntry({
            image: undefined,
            label: 'default',
            execPath: process.execPath,
            desktopId: manifest.desktopName,
            home: app.getPath('home'),
            env: process.env,
          })
      for (const path of result.changed) runtime.diagnostics.append(`App icon default: updated ${path}`)
      for (const path of result.failed) runtime.diagnostics.append(`App icon default: could not update ${path}`, 'warn')
    } catch (error) { runtime.diagnostics.append(`App icon default: ${String(error)}`, 'warn') }
  })
}

function state(withLogs = false): DesktopState {
  // A broken in-app choice is still a choice that "Restore default" can remove.
  const usingDefaultDirectory = dataSource !== 'desktop' && !dataLocation.error
  const notice = recoveryActions.getNotice()
  let recovery: DesktopState['recovery']
  try {
    const repair = runtime.recovery.repairBackup(runtime.selected)
    recovery = {
      bundles: [],
      checkpoints: runtime.recovery.checkpoints(runtime.selected),
      ...(repair === null ? {} : { repairBackup: { id: repair.id, created: repair.created, fileCount: repair.fileCount, totalBytes: repair.totalBytes } }),
      profileDirectory: runtime.profiles.directory(runtime.selected),
      usingDefaultDirectory,
      diagnosticsFile,
      notice,
    }
    try { recovery.bundles = runtime.recovery.bundles(runtime.selected) } catch (error) { recovery.error = String(error) }
  } catch (error) {
    recovery = {
      bundles: [],
      checkpoints: [],
      profileDirectory: join(home, 'profiles', runtime.selected),
      usingDefaultDirectory,
      error: String(error),
      diagnosticsFile,
      notice,
    }
  }
  return {
    ...runtime.state(),
    logs: withLogs ? runtime.diagnostics.snapshot() : '',
    recovery,
    dataDirectory: { source: dataSource, environmentHome: environmentHome === undefined ? null : resolve(environmentHome) },
    onboarding,
    ...(onboarding ? { onboardingComputerUse } : {}),
    platform: process.platform,
    version,
    ...(['darwin', 'win32', 'linux'].includes(process.platform) ? { updates: updateCoordinator.snapshot() } : {}),
    trayAvailable: native.available,
    notificationsAvailable: Notification.isSupported(),
  }
}

function platformLoginUrl(authorizeUrl: string): string {
  const url = new URL(authorizeUrl)
  url.searchParams.set('theme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  return url.href
}

/**
 * Replace this process with the packaged CLI on this launch's data directory and selected Profile.
 * An unreadable data directory choice sends the desktop into recovery, so no command runs on the fallback.
 */
function execDshCommand(args: readonly string[]): never {
  if (dataLocation.error) {
    console.error(`dsh-desktop-next: the data directory choice cannot be read; open DSH NEXT to repair it: ${dataLocation.error}`)
    return process.exit(1)
  }
  let profile: string | undefined
  try { profile = new NextProfiles(home).active } catch (error) {
    console.error(`dsh-desktop-next: the selected Profile cannot be read; name one with --profile: ${String(error)}`)
  }
  const command = dshCommandInvocation({ executable: process.execPath, root, args, home, profile, environment: process.env })
  return process.execve!(command.file, command.args, command.env)
}

function prepareHostEnvironment(): Promise<void> {
  return hostEnvironmentReady ??= (async () => {
    const snapshotPromise = systemProxySnapshot ?? readProxySnapshot()
    const [resolvedShell, proxy, snapshot] = await Promise.all([
      shellEnvironment ?? readShellEnvironment(),
      timed((async () => {
        const resolved = await snapshotPromise
        if (resolved.staticProbe !== undefined) return resolved.staticProbe
        return probeSystemProxy(session.defaultSession, undefined, Promise.resolve(resolved.configuration))
      })()),
      snapshotPromise,
    ])
    for (const [name, value] of Object.entries(resolvedShell.value.updates)) process.env[name] = value
    const fallbackLocale = ensureUtf8Locale(process.env, process.platform, app.getPreferredSystemLanguages())
    systemProxy = proxy.value
    runtime.diagnostics.record({
      source: 'desktop',
      event: 'shell-environment.resolved',
      fields: {
        source: resolvedShell.value.source,
        fallbackReason: resolvedShell.value.fallbackReason ?? null,
        shell: resolvedShell.value.shell ?? null,
        shellFailures: resolvedShell.value.failures?.map(failure => `${failure.shell}: ${failure.reason}`).join(', ') ?? null,
        recovered: Object.keys(resolvedShell.value.updates).join(' ') || null,
        fallbackLocale: fallbackLocale ?? null,
        shellMs: resolvedShell.ms,
        systemProxyMs: proxy.ms,
        systemProxyConfiguration: snapshot.configuration,
      },
    })
  })()
}

function readShellEnvironment(): Promise<Timed<DesktopShellEnvironmentResolution>> {
  return timed(resolveDesktopShellEnvironment({ environment: process.env, home: app.getPath('home'), isPackaged: app.isPackaged, platform: process.platform }))
}

interface Timed<T> { readonly value: T; readonly ms: number }
function timed<T>(operation: Promise<T>): Promise<Timed<T>> {
  const started = performance.now()
  return operation.then(value => ({ value, ms: Math.round(performance.now() - started) }))
}

async function main(): Promise<void> {
  await app.whenReady()
  if (shutdown.isQuitting()) return
  if (app.isPackaged && !displayless && e2eBackgroundMode === 'off' && process.platform === 'win32') {
    try {
      app.setAsDefaultProtocolClient?.(identity.protocolScheme)
    } catch (error) {
      runtime.diagnostics.append(`Failed to register protocol scheme ${identity.protocolScheme}: ${String(error)}`, 'warn')
    }
  }
  const hostPrep = prepareHostEnvironment()
  // The macOS and Linux power-off notification arrives before the terminate request.
  if (process.platform !== 'win32') powerMonitor.on('shutdown', () => { shutdown.setSessionEnding(true) })
  powerMonitor.on('suspend', () => { if (!shutdown.isQuitting()) runtime.setPowerSuspended(true) })
  powerMonitor.on('resume', () => { if (!shutdown.isQuitting()) runtime.setPowerSuspended(false) })
  rendererEvidence.start()
  let inputRevision = 0
  let inputBlocked = false
  desktopShortcuts = installDesktopShortcuts(
    () => windows.getMainWindow(),
    app.getPath('userData'),
    process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux',
    () => {},
    () => {
      const blocked = runtime.recoveryMode || onboarding || windows.isOnboardingSurfaceActive()
      if (blocked !== inputBlocked) {
        inputBlocked = blocked
        inputRevision++
      }
      return { revision: inputRevision, blocked }
    },
  )
  app.once('will-quit', () => { desktopShortcuts?.dispose() })
  if (process.platform === 'darwin' && !app.isPackaged && e2eBackgroundMode === 'off') app.dock?.setIcon(join(root, 'build', 'app-icon-mac.png'))
  // The sign-in window and page popups take the chosen frame icon too.
  app.on('browser-window-created', (_event, window) => native.decorateWindow(window))
  // Recovery can open without a Host; Chromium's app locale may differ from the OS language.
  windowsLanguage = preferredDesktopLocale([...app.getPreferredSystemLanguages(), app.getLocale()])
  // Before any Profile is read or set up in a directory this launch may give up.
  if (!await dataDirectoryFlows.confirmDataDirectory()) return
  ;({ disposeFileDrag } = registerDesktopProtocolAndIpc({
    root,
    webRoot,
    version,
    program,
    runtime,
    nativeLocale,
    platformView,
    omniMuxWebView,
    browserGuests,
    permissions,
    dialogs,
    state,
    command: (value, source) => commands.command(value, source),
    browserLinks: () => runtime.browserLinks(),
    getMainWindow: () => windows.getMainWindow(),
    getShellWindow: () => windows.getShellWindow(),
    getRendererDocumentId: () => windows.getRendererDocumentId(),
    getClientReports: () => windows.getClientReports(),
    setClientReports: value => windows.setClientReports(value),
    assertSender: (event, owner, origin) => windows.assertSender(event, owner, origin),
    assertDesktopSender: event => windows.assertDesktopSender(event),
    showWindow: window => windows.show(window),
    failRenderer: (owner, error) => windows.failRenderer(owner, error),
    notifyRendererBooted: () => windows.notifyRendererBooted(),
    reportRendererStatus: status => windows.reportRendererStatus(status),
    reportDesktopLaunch: window => windows.reportDesktopLaunch(window),
    setOnboardingSurfaceActive: active => windows.setOnboardingSurfaceActive(active),
    takePendingSettings: () => windows.takePendingSettings(),
    isOnboarding: () => onboarding,
    isQuitting: () => shutdown.isQuitting(),
    getWindowsLanguage: () => windowsLanguage,
    setWindowsLanguage: value => { windowsLanguage = value },
    refreshNative: () => native.refresh(),
  }))
  nativeTheme.on('updated', () => {
    windows.updateWindowMaterials(runtime.preferences)
    native.appearanceChanged()
  })
  runtime.safeMode = safeModeRequested
  runtime.recoveryMode = process.argv.includes(RECOVERY_ARGUMENT)
  runtime.initialize()
  runtime.memory.start()
  if (dataLocation.error && !runtime.safeMode) { runtime.recoveryMode = true; runtime.report(dataLocation.error, 'runtime-bootstrap') }
  if (app.isPackaged) {
    // Packaging sealed the payload with the shell, dsh, platform and architectures it was released for.
    try {
      verifyPackagedRuntimeIdentity(join(root, DESKTOP_RUNTIME_FILE), {
        version,
        dshVersion: readInstalledPackageVersion(root, '@deepseek-ai/dsh'),
        platform: process.platform,
        arch: process.arch,
      })
    } catch (error) { runtime.recoveryMode = true; runtime.report(error, 'runtime-bootstrap') }
  }
  if (!runtime.safeMode && !runtime.recoveryMode) {
    try {
      runtime.profiles.ensure(runtime.selected)
      onboarding = process.argv.includes(ONBOARDING_ARGUMENT) || runtime.profiles.onboardingRequired(runtime.selected)
      if (onboarding) onboardingComputerUse = runtime.profiles.computerUseEnabled(runtime.selected)
    } catch (error) {
      onboarding = false
      runtime.recoveryMode = true
      runtime.report(error, 'profile-composition')
    }
  }
  runtimeHealth?.recordStartup({
    profile: runtime.selected,
    profileDir: activeProfileDirectory(),
    safeMode: runtime.safeMode,
    recoveryMode: runtime.recoveryMode,
    hostPhase: runtime.recoveryMode ? 'error' : runtime.backend.state.phase,
    hostPid: runtime.hostPid ?? null,
  })
  // Without a display the tray's GTK fallback ends the process, and nothing could show an update either.
  if (!displayless) {
    if (e2eBackgroundMode === 'off') native.createTray()
    updateCoordinator.setInitialPreferences({
      channel: runtime.preferences.updateChannel,
      updateMode: runtime.preferences.updateMode,
      updateDelayDays: runtime.preferences.updateDelayDays,
    })
    if (!runtime.safeMode) {
      void updateCoordinator.observeLaunchArguments(process.argv)?.catch(error => runtime.diagnostics.append(String(error), 'warn'))
    }
    const triggerStaleCheck = () => {
      if (!shutdown.isQuitting()) updateCoordinator.checkIfStale()
    }
    powerMonitor.on('resume', triggerStaleCheck)
    app.on('browser-window-focus', triggerStaleCheck)
    setImmediate(() => {
      if (!shutdown.isQuitting()) updateCoordinator.start()
    })
  }
  Menu.setApplicationMenu(process.platform === 'win32' ? null : Menu.buildFromTemplate(
    roleApplicationMenuTemplate(native.items(), windowsLanguage),
  ))
  if (process.platform === 'win32') {
    registerWindowsMenuIpc({
      getMainWindow: () => windows.getMainWindow(),
      assertSender: (event, owner, origin) => windows.assertSender(event, owner, origin),
      getWindowsLanguage: () => windowsLanguage,
      getNativeItems: () => native.items(),
      getDesktopShortcuts: () => desktopShortcuts,
    })
  }
  app.on('activate', () => windows.openMain())
  mainWindowBootstrapReady = true
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !native.available && !windows.isReplacingWindow() && !displayless) app.quit()
  })
  if (displayless) displaylessLifecycle.start()
  else if (runtime.recoveryMode) windows.openControls('recovery')
  else if (onboarding) windows.openControls('onboarding')
  else {
    void runtime.start().catch(() => {})
    // Yield briefly (max 25ms) so already-settled static proxy & shell-env promises
    // spawn the Host child BEFORE synchronous BrowserWindow creation blocks main.
    await Promise.race([
      hostPrep.then(() => new Promise<void>(resolve => setImmediate(resolve))),
      new Promise<void>(resolve => setTimeout(resolve, 25)),
    ])
    if (shutdown.isQuitting()) return
    // A background start keeps to the tray unless explicitly launched via a validated deep link.
    const fromDeepLink = pendingDeepLink !== null
    pendingDeepLink = null
    if (!process.argv.includes(BACKGROUND_ARGUMENT) || !native.available || fromDeepLink) {
      if (fromDeepLink) revealDesktopForActivation()
      else windows.openMain()
    }
  }
}

if (ownsInstance) {
  process.on('uncaughtExceptionMonitor', (error, origin) => {
    runtime.diagnostics.record({ source: 'electron', event: 'uncaught-exception', level: 'error', error, fields: { origin } })
    runtime.memory.settle()
    runtime.diagnostics.end(false)
  })
  // Chromium ends the process once no GPU process can launch, leaving nothing on screen; explain it natively first.
  const reportSandboxLaunchFailure = createSandboxLaunchReporter({
    elevation: windowsElevation,
    context: () => ({
      startup: startupElevationState,
      argv: process.argv,
      executable: process.execPath,
      language: preferredDesktopLocale([...app.getPreferredSystemLanguages(), app.getLocale()]),
    }),
    record: (failure, elevation) => runtime.diagnostics.record({
      source: 'electron',
      event: 'sandbox.launch-failed',
      level: 'error',
      fields: { process: failure.process, code: failure.code, elevated: elevation?.elevated ?? null, elevationType: elevation?.type ?? null },
    }),
    show: text => {
      if (displayless) { process.stderr.write(`${text.title}: ${text.message}\n${text.detail}\n`); return }
      dialog.showMessageBoxSync({ type: 'error', title: text.title, message: text.message, detail: text.detail, buttons: [text.button], defaultId: 0, noLink: true })
    },
    exit: () => { runtime.memory.stop(); runtime.diagnostics.end(false); app.exit(1) },
  })
  app.on('child-process-gone', (_event, details) => {
    runtime.diagnostics.record({
      source: 'electron',
      event: 'child-process-gone',
      level: 'error',
      fields: { type: details.type, reason: details.reason, exitCode: details.exitCode, service: details.serviceName ?? null },
    })
    // A utility process may end normally, and quitting ends every child; only a crash, kill or failed
    // launch while running is memory evidence.
    if (details.reason !== 'clean-exit' && !shutdown.isQuitting()) {
      runtime.memory.incident({ process: 'child', type: details.type, reason: details.reason, exitCode: details.exitCode })
    }
    const failure = gpuLaunchFailure(process.platform, details)
    if (failure && !shutdown.isQuitting()) reportSandboxLaunchFailure(failure)
  })
  app.on('render-process-gone', (_event, contents, details) => {
    const failure = rendererLaunchFailure(process.platform, details)
    if (failure && !shutdown.isQuitting() && [windows.getMainWindow(), windows.getShellWindow()].some(window => window !== undefined && !window.isDestroyed() && window.webContents === contents)) {
      reportSandboxLaunchFailure(failure)
    }
  })
  // Every way out leaves a current readable copy, not one up to five seconds old.
  app.once('will-quit', () => {
    runtimeHealth?.recordExiting()
    runtime.diagnostics.flush(true)
  })
  const { elevation, kept, error, win32Code } = startupElevationState
  const hadPreviousRun = runtime.diagnostics.begin({
    version,
    platform: process.platform,
    electron: process.versions.electron ?? '',
    node: process.version,
    safeMode: safeModeRequested,
    ...(dshVersion === undefined ? {} : { dsh: dshVersion }),
    ...(elevation === undefined ? {} : { elevated: elevation.elevated, elevationType: elevation.type }),
    ...(process.argv.includes(DE_ELEVATED_ARGUMENT) ? { deElevated: true } : {}),
  })
  if (!safeModeRequested && !process.argv.includes(RECOVERY_ARGUMENT)) {
    const previousUserData = [normalElectronData]
    if (app.isPackaged && !process.env.DSH_DESKTOP_NEXT_HOME) {
      previousUserData.push(join(app.getPath('appData'), identity.userDataDirectoryName))
    }
    launchAnalytics = new DesktopLaunchAnalytics({
      identityDirectory: join(normalElectronData, 'launch-analytics'),
      previousUserData,
      hadPreviousRun,
      appVersion: version,
      platform: process.platform,
      systemVersion: () => process.getSystemVersion(),
      environment: process.env,
      isEnabled: () => runtime.preferences.usageAnalytics !== false,
      request: (url, init) => net.fetch(url, init),
      record: input => runtime.diagnostics.record(input),
    })
  }
  if (kept !== undefined || error !== undefined) {
    runtime.diagnostics.record({
      source: 'electron',
      event: elevation === undefined ? 'elevation.unknown' : 'elevation.kept',
      level: 'warn',
      ...(error === undefined ? {} : { message: error }),
      fields: { reason: kept ?? null, win32Code: win32Code ?? null },
    })
  }
  void main().catch(error => runtime.report(error, 'electron-ready'))
}
