/** Graceful shutdown transaction, quit confirmation interception, relaunch, and update installer handoff. */
import { app, BrowserWindow, dialog } from 'electron'
import type { NextDesktopRuntime } from '../desktop-runtime.ts'
import { cleanupDisposableTree } from '../disposable-tree.ts'
import { relaunchApp, relaunchArguments } from '../relaunch.ts'
import { DESKTOP_SHUTDOWN_TIMEOUT_MS, finalizeDesktopQuit } from '../shutdown.ts'
import type { MainDialogs } from './dialogs.ts'

export interface ShutdownControllerDeps {
  ownsInstance: boolean
  displayless: boolean
  safeModeRequested: boolean
  safeElectronData: string
  runtime: NextDesktopRuntime
  dialogs: MainDialogs
  confirmQuit: () => Promise<boolean>
  disposeQuitConfirmation: () => void
  stopRendererRecovery: () => void
  stopRendererEvidence: () => void
  persistMainWindowStateIfLive: () => void
  hideAllWindows: () => void
  getAllManagedWindows: () => readonly (BrowserWindow | undefined)[]
  isTrayAvailable: () => boolean
  openMain: () => void
  closeNative: () => void
  closePlatformLogin: () => void
  disposePlatformView: () => Promise<void>
  disposeOmniMuxWebView?: () => void
  disposeUpdates: (installingUpdate: boolean) => Promise<void>
  launchUpdateInstaller: () => Promise<void>
  disposeRecoveryRunner: () => Promise<void>
  disposeFileDrag: () => Promise<void> | undefined
  isDisplaylessFailed: () => boolean
  onShutdownStart?: () => void
}

export interface ShutdownController {
  isQuitting(): boolean
  quitWithoutConfirmation(): void
  setRelaunch(args: string[] | undefined): void
  setInstallingUpdate(value: boolean): void
  setSessionEnding(value: boolean): void
  installBeforeQuitHandler(): void
  shutDown(): void
}

export function createShutdownController(deps: ShutdownControllerDeps): ShutdownController {
  let quitting = false
  let relaunch: string[] | undefined
  let installingUpdate = false
  /** Set by quits that must not ask: their own dialog already asked, or the official confirmation already approved them. */
  let skipQuitConfirmation = false
  /**
   * The operating system is ending the session: the quit skips its confirmation. Windows sets it on the definitive
   * session-end message. macOS and Linux set it on the power-off notification, which another application can still
   * cancel on macOS, so the next focus or show of a Desktop window clears it.
   */
  let sessionEnding = false

  /** Quit without the task confirmation: the caller's own dialog asked, or the official confirmation approved the quit. */
  function quitWithoutConfirmation(): void {
    skipQuitConfirmation = true
    app.quit()
  }

  /** The user kept the app running; a quit that began when the last window closed leaves a window to come back to. */
  function keepRunning(): void {
    deps.runtime.diagnostics.record({ source: 'electron', event: 'quit.cancelled' })
    if (process.platform !== 'darwin' && !deps.isTrayAvailable() && !BrowserWindow.getAllWindows().some(window => window.isVisible())) {
      deps.openMain()
    }
  }

  /** Hide the windows and stop the Host within the shutdown bound, then exit, relaunch or hand over to the update installer. */
  function shutDown(): void {
    const { t } = deps.dialogs
    quitting = true
    deps.onShutdownStart?.()
    deps.disposeQuitConfirmation()
    deps.stopRendererRecovery()
    deps.stopRendererEvidence()
    // Pending evidence lands now; a Host that dies of OOM while stopping is written at once.
    deps.runtime.memory.stop()
    deps.runtime.diagnostics.record({ source: 'electron', event: 'shutdown.start' })
    deps.runtime.diagnostics.flush()
    // Bound the whole shutdown, including cleanup before Host termination starts.
    // When an update handoff has locked a running Host, give Host graceful teardown (10s + 5s SIGTERM + 5s SIGKILL)
    // a 22s budget and refuse to launch the installer if the Host did not exit cleanly.
    const gracefulUpdateGuard = installingUpdate && deps.runtime.requiresGracefulUpdateShutdown === true
    const shutdownTimeoutMs = gracefulUpdateGuard ? 22_000 : DESKTOP_SHUTDOWN_TIMEOUT_MS
    let finished = false
    const timeout = setTimeout(() => {
      if (finish()) {
        deps.runtime.diagnostics.record({
          source: 'electron',
          event: 'shutdown.timeout',
          level: 'error',
          message: `Shutdown exceeded ${String(shutdownTimeoutMs)}ms`,
          fields: { pending: JSON.stringify(deps.runtime.diagnostics.pendingOperations()) },
        })
        void completeShutdown(false)
      }
    }, shutdownTimeoutMs)
    timeout.unref()
    function finish(): boolean {
      if (finished) return false
      finished = true
      clearTimeout(timeout)
      return true
    }
    async function completeShutdown(clean: boolean): Promise<void> {
      const managedWindows = deps.getAllManagedWindows()
      if (installingUpdate) {
        if (!clean && gracefulUpdateGuard) {
          deps.runtime.diagnostics.record({
            source: 'electron',
            event: 'installer.aborted-unclean-shutdown',
            level: 'error',
            message: 'Refusing to launch update installer because Host did not complete graceful teardown',
          })
          deps.runtime.diagnostics.end(false)
          dialog.showErrorBox(
            t('更新未能安装', 'Update could not be installed'),
            t('后台服务未能安全退出，应用将重新打开，请在设置中重试更新。', 'The background service did not exit cleanly. The application will reopen; retry the update in Settings.'),
          )
          relaunchApp(app, relaunchArguments(process.argv.slice(1), false, false))
          app.exit(1)
          return
        }
        const installerDone = deps.runtime.diagnostics.operation('electron', 'installer.launch')
        try {
          await deps.launchUpdateInstaller()
          installerDone()
        } catch (error) {
          installerDone(error)
          deps.runtime.diagnostics.record({ source: 'electron', event: 'installer.failed', level: 'error', error })
          deps.runtime.diagnostics.end(clean)
          dialog.showErrorBox(
            t('更新未能安装', 'Update could not be installed'),
            t('应用将重新打开，请在设置中重试更新。', 'The application will reopen. Retry the update in Settings.'),
          )
          if (clean) {
            finalizeDesktopQuit({
              windows: managedWindows,
              relaunch: () => relaunchApp(app, relaunchArguments(process.argv.slice(1), false, false)),
              onWillQuit: cancel => app.once('will-quit', cancel),
              quit: () => app.quit(),
              exit: code => app.exit(code),
            })
          } else {
            relaunchApp(app, relaunchArguments(process.argv.slice(1), false, false))
            app.exit(1)
          }
          return
        }
      }
      deps.runtime.diagnostics.end(clean)
      if (!clean || deps.isDisplaylessFailed()) {
        app.exit(1)
        return
      }
      const relaunchArgs = relaunch
      finalizeDesktopQuit({
        windows: managedWindows,
        relaunch: relaunchArgs ? () => relaunchApp(app, relaunchArgs) : undefined,
        onWillQuit: cancel => app.once('will-quit', cancel),
        quit: () => app.quit(),
        exit: code => app.exit(code),
      })
    }
    // Capture the main window while it is still visible: hidden windows keep their last state.
    deps.persistMainWindowStateIfLive()
    // Keep disconnection/reconnection chrome out of the quit/relaunch transition.
    deps.hideAllWindows()
    deps.closeNative()
    deps.closePlatformLogin()
    deps.disposeOmniMuxWebView?.()
    const updatesDone = deps.runtime.diagnostics.operation('electron', 'updates.dispose')
    const recoveryDone = deps.runtime.diagnostics.operation('electron', 'recovery.dispose')
    // Clears the Platform page's sign-in before exit or an installer handoff; a failed cleanup is recorded,
    // not a failed shutdown, and the next page open clears that storage again.
    const platformDone = deps.runtime.diagnostics.operation('electron', 'platform.dispose')
    void Promise.all([
      deps.disposeUpdates(installingUpdate).then(() => updatesDone(), error => { updatesDone(error); throw error }),
      (async () => {
        try {
          await deps.disposeRecoveryRunner()
          recoveryDone()
        } catch (error) {
          recoveryDone(error)
          throw error
        }
        await deps.runtime.close()
      })(),
      deps.disposePlatformView().then(() => platformDone(), error => platformDone(error)),
      // A temporary drag export that cannot be removed is recorded, not a failed shutdown.
      deps.disposeFileDrag()?.catch(error => deps.runtime.diagnostics.append(`File drag cleanup: ${String(error)}`, 'warn')),
    ]).then(async () => {
      if (!finish()) return
      // A staged installer must survive until handoff; the next boot removes it.
      if (deps.safeModeRequested && !installingUpdate) {
        // Windows may still hold Chromium files until process exit; a normal boot
        // retries the same bounded, junction-safe cleanup when those locks are gone.
        try {
          cleanupDisposableTree(deps.safeElectronData)
        } catch (error) {
          deps.runtime.diagnostics.append(`Safe Mode desktop state cleanup failed: ${String(error)}`, 'warn')
          deps.runtime.diagnostics.flush()
        }
      }
      await completeShutdown(true)
    }).catch(error => {
      if (finish()) {
        deps.runtime.diagnostics.record({ source: 'electron', event: 'shutdown.failed', level: 'error', error })
        void completeShutdown(false)
      }
    })
  }

  function installBeforeQuitHandler(): void {
    app.on('before-quit', event => {
      if (quitting || !deps.ownsInstance) return
      event.preventDefault()
      // An approved quit, the update installer's handoff and the end of the OS session do not ask; without a
      // ready Host nothing can be running, so the quit proceeds at once. Without a display nobody could answer:
      // the quit is a terminal's Ctrl+C or a service manager's stop.
      if (skipQuitConfirmation || installingUpdate || sessionEnding || deps.displayless || deps.runtime.backend.host === undefined) {
        shutDown()
        return
      }
      void deps.confirmQuit().then((approved) => {
        if (quitting) return
        if (approved) shutDown()
        else keepRunning()
      }, (error: unknown) => {
        // The box itself failed: the user asked to quit, so the quit proceeds.
        deps.runtime.diagnostics.record({ source: 'electron', event: 'quit.confirmation-failed', level: 'error', error })
        if (!quitting) shutDown()
      })
    })
  }

  return {
    isQuitting: () => quitting,
    quitWithoutConfirmation,
    setRelaunch: args => { relaunch = args },
    setInstallingUpdate: value => { installingUpdate = value },
    setSessionEnding: value => { sessionEnding = value },
    installBeforeQuitHandler,
    shutDown,
  }
}
