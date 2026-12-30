/** Desktop auto-update coordinator, pre-install Host task locking, and staged installer handoff. */
import { app, net, type BrowserWindow } from 'electron'
import type { DesktopUpdateChannel } from '../desktop-contract.ts'
import type { NextDesktopRuntime } from '../desktop-runtime.ts'
import type { DesktopQuitInspection } from '../host/quit-inspection.ts'
import { resolveDesktopLocale } from '../menu-locale.ts'
import { OmniMuxUpdateError, type OmniMuxUpdateChannel, type OmniMuxUpdateEnvironment, type OmniMuxUpdateMode } from '../omnimux-updater/index.ts'
import { OMNIMUX_ALLOWED_UPDATE_HOSTS, type DesktopProductIdentity } from '../product-identity.ts'
import { resolveDesktopQuitPrompt } from '../quit-confirmation.ts'
import { macUpdateArch } from '../update-arch.ts'
import { updateDownloadDirectory } from '../update-downloads.ts'
import { NextUpdateInstaller } from '../update-installer.ts'
import { isWindowsPortableCopy } from '../update-portable.ts'
import { type NextUpdateState } from '../update-state.ts'
import { createArtifactRequest } from '../update-transport.ts'
import { NextUpdates } from '../updates.ts'
import type { MainDialogs } from './dialogs.ts'

const NO_KNOWN_QUIT_WORK: DesktopQuitInspection = { activeTasks: false, scheduledTasks: false }

export interface UpdateInstallCoordinatorDeps {
  version: string
  releaseChannel: DesktopProductIdentity['releaseChannel']
  electronData: string
  runtime: NextDesktopRuntime
  dialogs: MainDialogs
  getWindowsLanguage: () => string
  getMainWindow: () => BrowserWindow | undefined
  isQuitting: () => boolean
  refreshNative: () => void
  notifyUpdateAvailable: (version: string, onClick: () => void) => void
  confirmUpdateQuit: (showConfirmation?: () => Promise<boolean>) => Promise<boolean>
  setInstallingUpdate: (value: boolean) => void
}

export interface UpdateInstallCoordinator {
  inspectQuit(action: 'quit' | 'restart' | 'update'): Promise<DesktopQuitInspection> | undefined
  confirmUpdateWork(): void
  snapshot(): NextUpdateState
  check(options?: { readonly ignoreUpdateDelay?: boolean }): Promise<void>
  download(): Promise<void>
  cancelDownload(): Promise<void> | undefined
  install(): Promise<boolean | void>
  switchChannel(channel: OmniMuxUpdateChannel, persist: (channel: OmniMuxUpdateChannel) => void): Promise<void> | undefined
  setUpdateMode(mode: OmniMuxUpdateMode, persist: (mode: OmniMuxUpdateMode) => void): Promise<void> | undefined
  setUpdateDelayDays(days: number, persist: (days: number) => void): Promise<void> | undefined
  dismissUpdate(version?: string): void
  markReassuranceSeen(): void
  checkIfStale(): void
  dismissPostUpdateNotice(): void
  setInitialChannel(channel: DesktopUpdateChannel): void
  setInitialPreferences(prefs: { readonly channel?: DesktopUpdateChannel; readonly updateMode?: OmniMuxUpdateMode; readonly updateDelayDays?: number }): void
  observeLaunchArguments(argv: readonly string[]): Promise<boolean> | undefined
  start(): void
  launchInstaller(): Promise<void>
  dispose(installingUpdate: boolean): Promise<void>
}

export function createUpdateInstallCoordinator(deps: UpdateInstallCoordinatorDeps): UpdateInstallCoordinator {
  let lastUpdateInspection: DesktopQuitInspection = NO_KNOWN_QUIT_WORK
  let updateConfirmedWork: DesktopQuitInspection = NO_KNOWN_QUIT_WORK

  const updateInstaller = new NextUpdateInstaller({
    platform: process.platform,
    executable: process.execPath,
    language: deps.getWindowsLanguage,
    log: error => deps.runtime.diagnostics.append(String(error), 'warn'),
  })
  const updatePortable = isWindowsPortableCopy(process.platform, app.isPackaged, process.execPath)
  const updateEnvironment: OmniMuxUpdateEnvironment = !app.isPackaged
    ? 'source'
    : deps.releaseChannel === 'development'
      ? 'dev'
      : process.platform === 'linux'
        ? 'linux'
        : updatePortable
          ? 'portable'
          : 'production'

  const updates = new NextUpdates({
    version: deps.version,
    platform: process.platform,
    packaged: app.isPackaged && deps.releaseChannel === 'stable',
    portable: updatePortable,
    environment: updateEnvironment,
    channel: 'stable',
    executablePath: process.execPath,
    osVersion: typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : undefined,
    userData: deps.electronData,
    downloads: updateDownloadDirectory(process.platform),
    arch: process.platform === 'darwin'
      ? macUpdateArch(process.arch, app.runningUnderARM64Translation)
      : process.platform === 'win32' && (process.arch === 'arm64' || process.arch === 'x64')
        ? process.arch
        : undefined,
    request: (url, init) => net.fetch(url, { ...init, credentials: 'omit' }),
    artifactRequest: createArtifactRequest({ allowedHosts: OMNIMUX_ALLOWED_UPDATE_HOSTS }),
    changed: () => { if (app.isReady() && !deps.isQuitting()) deps.refreshNative() },
    available: nextVersion => {
      if (!app.isReady() || deps.isQuitting()) return
      const win = deps.getMainWindow()
      const focusedAndVisible = Boolean(win && !win.isDestroyed() && win.isVisible() && win.isFocused())
      if (focusedAndVisible) return
      deps.notifyUpdateAvailable(nextVersion, () => {
        void deps.dialogs.promptAvailableUpdate().catch(error => deps.runtime.diagnostics.append(String(error), 'warn'))
      })
    },
    canAutoInstall: async () => {
      if (deps.runtime.busy || deps.isQuitting()) return false
      if (!deps.runtime.hasReadyHost) return true
      try {
        return !await deps.runtime.inspectUpdateTasks()
      } catch (error) {
        deps.runtime.diagnostics.append(`Auto-install task inspection failed: ${String(error)}`, 'warn')
        return false
      }
    },
    log: error => deps.runtime.diagnostics.append(String(error), 'warn'),
    prepare: (path, nextVersion, directory, signal, expectedSha256) =>
      updateInstaller.prepare(path, nextVersion, directory, signal, expectedSha256),
    install: async () => {
      const { t, confirmed } = deps.dialogs
      deps.runtime.busy = true
      deps.refreshNative()
      let tasksLocked = false
      const confirmActiveTasks = () => deps.confirmUpdateQuit(() => confirmed(
        t('仍有任务正在运行，确定安装更新并重启？', 'Tasks are still running. Install the update and restart anyway?'),
        t('继续安装会中断当前正在运行的对话或后台任务，Profile 和已保存会话会保留。', 'Continuing will interrupt running turns or background jobs. Profiles and saved sessions are preserved.'),
        t('安装并重启', 'Install and Restart'),
      ))
      const releaseLock = async () => {
        if (!tasksLocked) return
        tasksLocked = false
        await deps.runtime.unlockUpdateTasks().catch(unlockErr =>
          deps.runtime.diagnostics.append(`Update admission unlock failed: ${String(unlockErr)}`, 'warn'),
        )
      }
      const lockTasks = async () => {
        tasksLocked = true
        try {
          return await deps.runtime.lockUpdateTasks()
        } catch (error) {
          deps.runtime.diagnostics.append(`Update admission lock failed: ${String(error)}`, 'warn')
          throw new OmniMuxUpdateError('ACTIVE_TASKS_BLOCKED', 'Unable to lock Host admission before update installation', { cause: error })
        }
      }
      try {
        let userConfirmedActiveTasks = updateConfirmedWork.activeTasks
        let userConfirmedScheduledTasks = updateConfirmedWork.scheduledTasks
        updateConfirmedWork = NO_KNOWN_QUIT_WORK
        if (deps.runtime.hasReadyHost && !userConfirmedActiveTasks) {
          let hasActiveTasks = false
          try {
            hasActiveTasks = await deps.runtime.inspectUpdateTasks()
          } catch (error) {
            deps.runtime.diagnostics.append(`Update task inspection failed: ${String(error)}`, 'warn')
            throw new OmniMuxUpdateError('ACTIVE_TASKS_BLOCKED', 'Unable to inspect active tasks before update installation', { cause: error })
          }
          if (hasActiveTasks) {
            const proceed = await confirmActiveTasks()
            if (!proceed) return false
            userConfirmedActiveTasks = true
          }
        }
        const mainWindow = deps.getMainWindow()
        if (process.platform === 'darwin' && mainWindow && !mainWindow.isDestroyed() && typeof mainWindow.isFullScreen === 'function' && mainWindow.isFullScreen()) {
          const owner = mainWindow
          await new Promise<void>(resolveLeave => {
            const timer = setTimeout(resolveLeave, 5_000)
            timer.unref()
            owner.once('leave-full-screen', () => { clearTimeout(timer); resolveLeave() })
            owner.setFullScreen(false)
          })
        }
        if (deps.runtime.hasReadyHost && await lockTasks() && !userConfirmedActiveTasks) {
          // Keep the Host responsive while the user decides about work admitted before the lock.
          await releaseLock()
          if (!await confirmActiveTasks()) return false
          userConfirmedActiveTasks = true
          if (deps.runtime.hasReadyHost) await lockTasks()
        }
        await updateInstaller.stage()
        if (deps.isQuitting()) return false
        if (deps.runtime.hasReadyHost && !deps.runtime.requiresGracefulUpdateShutdown) await lockTasks()
        while (tasksLocked && (!userConfirmedActiveTasks || !userConfirmedScheduledTasks)) {
          // Timers can deliver outside HTTP admission while the installer is being staged.
          const work = await deps.runtime.inspectQuit(true)?.catch(error => {
            deps.runtime.diagnostics.append(`Update task reinspection failed: ${String(error)}`, 'warn')
            throw new OmniMuxUpdateError('ACTIVE_TASKS_BLOCKED', 'Unable to inspect Host work after update staging', { cause: error })
          })
          if (work === undefined) break
          const unconfirmedWork = {
            activeTasks: work.activeTasks && !userConfirmedActiveTasks,
            scheduledTasks: work.scheduledTasks && !userConfirmedScheduledTasks,
          }
          const prompt = resolveDesktopQuitPrompt(unconfirmedWork, 'update')
          if (prompt === undefined) break
          await releaseLock()
          const { messages } = resolveDesktopLocale(deps.getWindowsLanguage())
          const accepted = await deps.confirmUpdateQuit(
            () => confirmed(messages.installAndRestartTitle, messages[prompt], messages.installAndRestart),
          )
          if (!accepted) return false
          userConfirmedActiveTasks ||= unconfirmedWork.activeTasks
          userConfirmedScheduledTasks ||= unconfirmedWork.scheduledTasks
          if (deps.runtime.hasReadyHost) await lockTasks()
        }
        if (deps.isQuitting()) return false
        deps.setInstallingUpdate(true)
        app.quit()
        return true
      } catch (error) {
        await releaseLock()
        throw error
      } finally {
        deps.runtime.busy = false
        if (!deps.isQuitting()) deps.refreshNative()
      }
    },
  })

  return {
    inspectQuit(action) {
      const forUpdate = action === 'update'
      lastUpdateInspection = NO_KNOWN_QUIT_WORK
      const inspection = deps.runtime.inspectQuit(forUpdate)
      if (inspection === undefined || !forUpdate) return inspection
      return inspection.then(
        result => {
          lastUpdateInspection = result
          return result
        },
        error => {
          lastUpdateInspection = { activeTasks: true, scheduledTasks: false }
          throw error
        },
      )
    },
    confirmUpdateWork: () => { updateConfirmedWork = lastUpdateInspection },
    snapshot: () => updates.snapshot(),
    check: options => updates.check(false, options),
    download: () => updates.download(),
    cancelDownload: () => updates.cancelDownload?.(),
    install: () => updates.install(),
    switchChannel: (channel, persist) => updates.switchChannel?.(channel, persist),
    setUpdateMode: (mode, persist) => updates.setUpdateMode?.(mode, persist),
    setUpdateDelayDays: (days, persist) => updates.setUpdateDelayDays?.(days, persist),
    dismissUpdate: version => { updates.dismissUpdate?.(version) },
    markReassuranceSeen: () => { updates.markReassuranceSeen?.() },
    checkIfStale: () => { updates.checkIfStale?.() },
    dismissPostUpdateNotice: () => { updates.dismissPostUpdateNotice?.() },
    setInitialChannel: channel => { updates.setInitialChannel?.(channel) },
    setInitialPreferences: prefs => { updates.setInitialPreferences?.(prefs) },
    observeLaunchArguments: argv => updates.observeLaunchArguments?.(argv),
    start: () => { updates.start() },
    launchInstaller: () => updateInstaller.launch(),
    dispose: installingUpdate => updates.dispose(installingUpdate),
  }
}
