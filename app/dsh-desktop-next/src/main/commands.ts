/** Desktop command dispatcher covering updates, onboarding, exports, preferences, and lifecycle transitions. */
import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app, clipboard, dialog, shell, type BrowserWindow } from 'electron'
import { bundledPnpmEntry } from '../bundled-pnpm.ts'
import { DEFAULT_PROFILE, MAX_UPDATE_DELAY_DAYS, type DesktopCommand, type DesktopState, type DesktopUpdateChannel, type DesktopUpdateMode } from '../desktop-contract.ts'
import { parsePreferences, portsChanged } from '../desktop-preferences.ts'
import type { NextDesktopRuntime } from '../desktop-runtime.ts'
import { desktopTerminalStateDirectory, openDesktopTerminal } from '../desktop-terminal.ts'
import type { OmniMuxUpdateChannel, OmniMuxUpdateMode } from '../omnimux-updater/index.ts'
import { NEXT_PACKAGE, parseFeatures, profileName } from '../profiles.ts'
import { privateDirectory } from '../private-files.ts'
import { relaunchArguments } from '../relaunch.ts'
import { collectRendererDiagnostics, rendererDiagnosticsFields } from '../renderer-diagnostics.ts'
import { manualUpdate, updateLabel, type NextUpdateState } from '../update-state.ts'
import type { MainDialogs } from './dialogs.ts'

export type CommandSource = 'app' | 'shell' | 'native'
export type DispatcherControlsPage = 'general' | 'profiles' | 'create-profile' | 'tools' | 'recovery' | 'permissions' | 'onboarding'

const RECOVERY_REQUEST_COMMANDS = new Set([
  'safe-mode',
  'normal-mode',
  'recover',
  'restart',
  'rollback',
  'repair-global',
  'restart-app',
  'restart-recovery',
])

const UPDATE_COMMANDS = new Set([
  'check-updates',
  'download-update',
  'cancel-update-download',
  'install-update',
  'set-update-channel',
  'set-update-mode',
  'set-update-delay',
  'dismiss-update',
  'mark-update-reassurance-seen',
  'dismiss-post-update-notice',
])

export interface CommandUpdatesHandle {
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
  dismissPostUpdateNotice(): void
  confirmUpdateWork(): void
}

export interface CommandDispatcherDeps {
  root: string
  home: string
  version: string
  displayless: boolean
  runtime: NextDesktopRuntime
  dialogs: MainDialogs
  updates: CommandUpdatesHandle
  state: (withLogs?: boolean) => DesktopState
  confirmQuit: (action: 'quit' | 'restart' | 'update') => Promise<boolean>
  prepareHostEnvironment: () => Promise<void>
  openMain: () => void
  reloadMain: () => Promise<void>
  openControls: (page?: DispatcherControlsPage) => void
  closeShellWindow: () => void
  hideShellWindow: () => void
  getMainWindow: () => BrowserWindow | undefined
  getShellWindow: () => BrowserWindow | undefined
  stopRendererRecovery: () => void
  getRecoveryStopping: () => Promise<void> | undefined
  updateWindowMaterials: (preferences: DesktopState['preferences']) => void
  isQuitting: () => boolean
  isOnboarding: () => boolean
  setOnboarding: (value: boolean) => void
  getWindowsLanguage: () => string
  refreshNative: () => void
  setRelaunch: (args: string[] | undefined) => void
  quitWithoutConfirmation: () => void
  handleRecoveryAction: (input: Record<string, unknown>) => Promise<void>
  restoreCheckpoint: (id?: string) => Promise<void>
  changeDataDirectory: (restoreDefault: boolean) => Promise<void>
  backupDataDirectory: () => Promise<void>
  setDiagnosticsFile: (file: string) => void
}

export interface CommandDispatcher {
  command(value: unknown, source?: CommandSource): Promise<boolean | void>
  run(value: DesktopCommand): void
}

export function createCommandDispatcher(deps: CommandDispatcherDeps): CommandDispatcher {
  let recoveryRequest: Promise<boolean | void> | undefined

  async function handleUpdateCommand(input: Record<string, unknown>, type: string, source: CommandSource): Promise<void> {
    if (!['darwin', 'win32', 'linux'].includes(process.platform) || deps.isQuitting()) return
    const { t, raiseDialogOwner, openUpdateDownload, promptAvailableUpdate } = deps.dialogs
    if (type === 'dismiss-post-update-notice') {
      deps.updates.dismissPostUpdateNotice()
      return
    }
    if (type === 'dismiss-update') {
      const version = typeof input.version === 'string' && input.version.trim().length > 0 ? input.version.trim() : undefined
      deps.updates.dismissUpdate(version)
      return
    }
    if (type === 'mark-update-reassurance-seen') {
      deps.updates.markReassuranceSeen()
      return
    }
    if (type === 'cancel-update-download') {
      void deps.updates.cancelDownload()
      return
    }
    if (deps.runtime.busy) return
    if (type === 'set-update-channel') {
      const channel: unknown = input.channel
      if (channel !== 'stable' && channel !== 'beta') throw new Error('Invalid update channel')
      if (deps.runtime.safeMode) throw new Error(t('安全模式无法切换更新通道。', 'Update channel cannot be changed in Safe Mode.'))
      await deps.updates.switchChannel(channel, (nextChannel: DesktopUpdateChannel) => { deps.runtime.saveUpdateChannel(nextChannel) })
      return
    }
    if (type === 'set-update-mode') {
      const mode: unknown = input.mode
      if (mode !== 'off' && mode !== 'notify' && mode !== 'auto') throw new Error('Invalid update mode')
      if (deps.runtime.safeMode) throw new Error(t('安全模式无法修改更新方式。', 'Update behavior cannot be changed in Safe Mode.'))
      await deps.updates.setUpdateMode(mode, (nextMode: DesktopUpdateMode) => { deps.runtime.saveUpdateMode(nextMode) })
      return
    }
    if (type === 'set-update-delay') {
      const days: unknown = input.days
      if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > MAX_UPDATE_DELAY_DAYS) {
        throw new Error('Invalid update delay days')
      }
      if (deps.runtime.safeMode) throw new Error(t('安全模式无法修改更新延迟。', 'Update delay cannot be changed in Safe Mode.'))
      await deps.updates.setUpdateDelayDays(days, (nextDays: number) => { deps.runtime.saveUpdateDelayDays(nextDays) })
      return
    }
    if (type === 'check-updates') {
      const ignoreUpdateDelay = input.ignoreDelay === true
      const mainWindow = deps.getMainWindow()
      const hasVisibleWindow = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible())
      if (source === 'native' && hasVisibleWindow) {
        deps.openMain()
      }
      void deps.updates.check({ ignoreUpdateDelay }).then(async () => {
        if (source !== 'native' || deps.isQuitting()) return
        if (hasVisibleWindow) return
        const snapshot = deps.updates.snapshot()
        if (snapshot.phase === 'available' && (snapshot.installable || manualUpdate(snapshot, process.platform))) {
          await promptAvailableUpdate()
        } else {
          const owner = raiseDialogOwner()
          const options = { type: 'info' as const, title: 'OmniMux', message: updateLabel(snapshot, deps.getWindowsLanguage()) }
          await (owner === undefined ? dialog.showMessageBox(options) : dialog.showMessageBox(owner, options))
        }
      }).catch(error => deps.runtime.diagnostics.append(String(error), 'warn'))
      return
    }
    if (type === 'download-update') {
      const snapshot = deps.updates.snapshot()
      if (manualUpdate(snapshot, process.platform)) openUpdateDownload(snapshot.version, snapshot.releaseNotesUrl)
      else void deps.updates.download()
      return
    }
    if (deps.updates.snapshot().phase !== 'ready') return
    // Ask about known work before staging. Work admitted during staging is checked again before quitting.
    if (!await deps.confirmQuit('update') || deps.isQuitting() || deps.runtime.busy || deps.updates.snapshot().phase !== 'ready') return
    deps.updates.confirmUpdateWork()
    void deps.updates.install()
  }

  function handleOnboardingCommand(input: Record<string, unknown>, type: string): void {
    if (!deps.isOnboarding() || deps.runtime.safeMode || deps.runtime.recoveryMode || input.profile !== deps.runtime.selected) {
      throw new Error('Onboarding is unavailable for this Profile')
    }
    if (type === 'onboarding-complete' && ((input.browserAccess !== undefined && typeof input.browserAccess !== 'boolean')
      || (input.networkExposure !== undefined && input.networkExposure !== 'loopback' && input.networkExposure !== 'lan'))) {
      throw new Error('Invalid setup choices')
    }
    // The Host has not loaded this Profile yet. Commit choices before starting it.
    deps.runtime.profiles.finishOnboarding(
      deps.runtime.selected,
      type === 'onboarding-complete' ? { features: input.features, computerUse: input.computerUse } : undefined,
    )
    if (type === 'onboarding-complete' && typeof input.browserAccess === 'boolean') {
      deps.runtime.writePreferences({
        ...deps.runtime.preferences,
        browserAccess: input.browserAccess,
        networkExposure: input.browserAccess ? (input.networkExposure ?? deps.runtime.preferences.networkExposure) : 'loopback',
      })
    }
    deps.setOnboarding(false)
    deps.hideShellWindow()
    void deps.runtime.start().catch(() => {})
    deps.openMain()
    deps.closeShellWindow()
  }

  async function handleExportCommand(type: 'export-ca' | 'diagnostics'): Promise<(() => Promise<void>) | undefined> {
    const { t, raiseDialogOwner } = deps.dialogs
    const certificate = deps.runtime.lan?.caCertificate
    if (type === 'export-ca' && !certificate) throw new Error('LAN certificate is unavailable')
    // Sample the page while the save dialog is open: the renderer is the only part of the
    // export that has to be asked, and the dialog covers its sampling second.
    const sampling = type === 'diagnostics' ? collectRendererDiagnostics(deps.getMainWindow()?.webContents) : undefined
    const owner = raiseDialogOwner()
    const options = {
      title: type === 'export-ca' ? t('导出局域网 CA 证书', 'Export LAN CA certificate') : t('导出诊断（分享前请检查内容）', 'Export diagnostics (review before sharing)'),
      defaultPath: type === 'export-ca' ? 'omnimux-ca.crt' : `omnimux-diagnostics-${Date.now()}.json`,
      filters: [{ name: type === 'export-ca' ? 'CA certificate' : 'Diagnostics', extensions: [type === 'export-ca' ? 'crt' : 'json'] }],
    }
    const result = await (owner === undefined ? dialog.showSaveDialog(options) : dialog.showSaveDialog(owner, options))
    if (result.canceled || !result.filePath || deps.isQuitting()) {
      // A cancelled export drops the sample; observe it so a future failure cannot surface
      // as an unhandled rejection in the fail-loud main process.
      void sampling?.catch(() => {})
      return undefined
    }
    if (type === 'export-ca') {
      await writeFile(result.filePath, certificate!, { mode: 0o600 })
    } else {
      // Sampling never fails the export; an unsampled renderer is itself diagnostic.
      const renderer = await sampling!
      deps.runtime.diagnostics.record({ source: 'renderer', event: 'export.snapshot', fields: rendererDiagnosticsFields(renderer) })
      await deps.runtime.diagnostics.exportTo(result.filePath, deps.state(), renderer)
    }
    if (type === 'diagnostics') deps.setDiagnosticsFile(result.filePath)
    if (deps.isQuitting()) return undefined
    const savedPath = result.filePath
    const savedType = type
    return async () => {
      if (deps.isQuitting()) return
      const completionOwner = raiseDialogOwner()
      const completionOptions = {
        type: 'info' as const,
        title: 'OmniMux',
        message: savedType === 'export-ca' ? t('局域网 CA 证书已导出', 'LAN CA certificate exported') : t('诊断信息已导出', 'Diagnostics exported'),
        detail: t(`保存位置：${savedPath}`, `Saved to: ${savedPath}`),
        buttons: [t('在文件夹中显示', 'Show in folder'), t('完成', 'Done')],
        defaultId: 1,
        cancelId: 1,
      }
      const done = await (completionOwner === undefined
        ? dialog.showMessageBox(completionOptions)
        : dialog.showMessageBox(completionOwner, completionOptions))
      if (done.response === 0) shell.showItemInFolder(savedPath)
    }
  }

  async function handlePreferencesCommand(input: Record<string, unknown>): Promise<void> {
    const { t, confirmed, confirmLanAccess } = deps.dialogs
    if (deps.runtime.safeMode) throw new Error(t('安全模式使用固定的桌面设置。', 'Safe Mode uses fixed desktop settings.'))
    const preferences = parsePreferences(input.preferences)
    if (portsChanged(deps.runtime.preferences, preferences)) {
      if (!await confirmed(
        t('应用访问设置并重启后台服务？', 'Apply access settings and restart the background service?'),
        preferences.browserAccess && preferences.networkExposure === 'lan'
          ? t('开启后，同一网络中的设备可通过 HTTPS 访问。登录链接可授予访问权限，请仅与可信设备共享。正在运行的任务会被中断。', 'Devices on your network can connect over HTTPS. Login links grant access; share only with trusted devices. Running tasks will be interrupted.')
          : undefined,
        t('应用并重启', 'Apply and Restart'),
      )) return
      deps.stopRendererRecovery()
      await deps.runtime.restart(() => deps.runtime.writePreferences(preferences))
      if (deps.getMainWindow()) await deps.reloadMain()
    } else {
      if (preferences.browserAccess && preferences.networkExposure === 'lan'
        && (!deps.runtime.preferences.browserAccess || deps.runtime.preferences.networkExposure !== 'lan')
        && !await confirmLanAccess()) return
      await deps.runtime.applyPreferences(preferences)
    }
    deps.updateWindowMaterials(preferences)
  }

  async function handleLifecycleTransitionCommand(input: Record<string, unknown>, type: string): Promise<void> {
    const { t, language, confirmed, announceRepair } = deps.dialogs
    if (!['switch', 'features', 'restart', 'recover', 'safe-mode', 'normal-mode', 'rollback', 'repair-global'].includes(type)) {
      throw new Error('Invalid Next command')
    }
    const next = type === 'switch' ? profileName(input.name, language()) : deps.runtime.selected
    if (type === 'switch' && next === deps.runtime.selected && !deps.runtime.safeMode && !deps.runtime.recoveryMode && deps.runtime.backend.state.phase === 'ready') return
    if (type === 'switch' && !deps.runtime.profiles.selectable(next)) throw new Error('Profile is unavailable for Desktop Next')
    const features = type === 'features' ? parseFeatures(input.features) : undefined
    if (type === 'rollback' && !deps.runtime.recovery.latest(next)) throw new Error(t('尚无成功启动的配置备份。', 'No successful-start configuration is available.'))
    const messages: Record<string, string> = {
      switch: t(`切换到 Profile「${next}」并重启应用？`, `Switch to Profile “${next}” and restart the application?`),
      recover: t('备份并修复当前 Profile？只保留内置插件，其他插件（包括官方可选插件）、远控和市场都会停用，Profile 补丁中的设置会恢复默认。完成后应用将重启并打开设置向导。', 'Back up and repair this Profile? Only built-in plugins stay enabled: other plugins, official optional ones included, remote control and Market are turned off, and settings in the Profile patch return to their defaults. The app then restarts and opens the setup wizard.'),
      'repair-global': t('备份并停用全局补丁？这会影响所有 Next Profile。', 'Back up and disable the global patch? This affects every Next Profile.'),
      rollback: t('恢复最近成功启动的 Profile 配置？当前配置会先备份。', 'Restore the last successful-start Profile configuration? The current configuration will be backed up first.'),
      'safe-mode': t('在独立的临时环境中进入安全模式？原有数据和配置会保留。', 'Enter safe mode in a separate temporary environment? Existing data and configuration are preserved.'),
      'normal-mode': t('退出安全模式并重启原 Profile？', 'Exit Safe Mode and restart the original Profile?'),
    }
    const confirmLabels: Record<string, string> = {
      switch: t('切换并重启', 'Switch and Restart'),
      recover: t('备份并修复', 'Back Up and Repair'),
      'repair-global': t('停用并修复', 'Disable and Repair'),
      rollback: t('还原并重启', 'Restore and Restart'),
      'safe-mode': t('进入安全模式', 'Enter Safe Mode'),
      'normal-mode': t('退出并重启', 'Exit and Restart'),
    }
    // Without a display only a Host plugin can ask for a restart, on behalf of the user in the browser, and no
    // native dialog could answer it; the restarted Host prints its new browser link.
    const unattended = deps.displayless && type === 'restart'
    if (!unattended && !await confirmed(
      messages[type] ?? t('重启工作环境以应用更改？', 'Restart the environment to apply this change?'),
      undefined,
      confirmLabels[type] ?? t('应用并重启', 'Apply and Restart'),
    )) return
    if (type === 'switch') {
      deps.runtime.profiles.select(next)
      deps.setRelaunch(relaunchArguments(process.argv.slice(1), false, false))
      deps.quitWithoutConfirmation()
      return
    }
    if (type === 'safe-mode' || type === 'normal-mode') {
      // Like Beta, mode changes cross an application relaunch boundary. The
      // existing quit owner hides windows and confirms Host exit before relaunch.
      if (type === 'safe-mode' && deps.runtime.safeMode) return
      deps.stopRendererRecovery()
      await deps.getRecoveryStopping()
      await deps.runtime.backend.stop()
      deps.setRelaunch(relaunchArguments(process.argv.slice(1), false, type === 'safe-mode'))
      deps.quitWithoutConfirmation()
      return
    }
    // Recovery actions can always bypass first-run setup to repair or inspect a Profile.
    deps.stopRendererRecovery()
    deps.setOnboarding(false)
    await deps.getRecoveryStopping()
    if (type === 'recover') {
      // Repair resets what Desktop setup chose, so the relaunched app runs setup before its Host starts;
      // the official onboarding follows, as its saved progress was in the Profile patch.
      await deps.runtime.backend.stop()
      const backup = await deps.runtime.profiles.recover(next)
      deps.runtime.diagnostics.append(`Repaired Profile ${next}; its previous configuration is in ${backup}`)
      await announceRepair(backup)
      deps.setRelaunch(relaunchArguments(process.argv.slice(1), false, false))
      deps.quitWithoutConfirmation()
      return
    }
    const change = async (): Promise<void> => {
      if (type === 'rollback') await deps.restoreCheckpoint()
      if (type === 'repair-global') deps.runtime.recovery.repairGlobalPatch()
      if (features) deps.runtime.profiles.setFeatures(next, features)
    }
    if (deps.runtime.safeMode) {
      await deps.runtime.backend.stop()
      await change()
      deps.setRelaunch(relaunchArguments(process.argv.slice(1), false, type === 'restart'))
      deps.quitWithoutConfirmation()
      return
    }
    await deps.runtime.restart(change)
    await deps.reloadMain()
    if (!deps.runtime.safeMode && deps.getMainWindow()) deps.closeShellWindow()
  }

  async function performCommand(input: Record<string, unknown>, type: string, source: CommandSource): Promise<boolean | void> {
    const { t, language, confirmed, confirmLanAccess, openPath } = deps.dialogs
    if (type === 'confirm-lan') return confirmLanAccess()
    // Setup offers the choice before the Host starts; the change notification shows the icon at once.
    if (type === 'app-icon') { deps.runtime.saveAppIcon(input.appIcon); return }
    if (type === 'controls') {
      if (input.page !== undefined && (typeof input.page !== 'string' || !['general', 'profiles', 'create-profile', 'tools', 'recovery', 'permissions'].includes(input.page))) {
        throw new Error('Invalid controls page')
      }
      deps.openControls(input.page as DispatcherControlsPage | undefined)
      return
    }
    if (type === 'close-controls') { deps.closeShellWindow(); return }
    if (type === 'quit') { app.quit(); return }
    if (UPDATE_COMMANDS.has(type)) {
      await handleUpdateCommand(input, type, source)
      return
    }
    if (deps.runtime.busy || deps.isQuitting()) throw new Error(t('另一项操作正在进行，请稍候。', 'Another operation is in progress.'))
    let postCommand: (() => Promise<void>) | undefined
    deps.runtime.busy = true
    deps.refreshNative()
    try {
      await (async () => {
        if (type === 'onboarding-complete' || type === 'onboarding-skip') {
          handleOnboardingCommand(input, type)
          return
        }
        if (type === 'restart-onboarding') {
          if (deps.runtime.safeMode || deps.runtime.recoveryMode) throw new Error('Onboarding is unavailable in safe or recovery mode')
          if (deps.isOnboarding()) { deps.openControls('onboarding'); return }
          if (!await confirmed(
            t('重新打开设置向导？', 'Reopen the setup wizard?'),
            t('应用将重启，并带入当前 Profile 的设置。正在运行的任务会中断。', 'The app will restart with your current Profile settings selected. Running tasks will be interrupted.'),
            t('打开向导并重启', 'Reopen and Restart'),
          )) return
          deps.setRelaunch(relaunchArguments(process.argv.slice(1), false, false, true))
          deps.quitWithoutConfirmation()
          return
        }
        if (type === 'restart-app' || type === 'restart-recovery') {
          // Quit and Restart asks as quitting does; the recovery restart explains itself in its own dialog.
          if (!await (type === 'restart-recovery'
            ? confirmed(
              t('重启应用并进入恢复模式？', 'Restart the application in recovery mode?'),
              t('应用将先打开恢复助手，暂不加载当前 Profile 和插件。正在运行的任务会中断。', 'The recovery assistant will open before loading the current Profile and plugins. Running tasks will be interrupted.'),
              t('进入恢复模式', 'Restart in Recovery'),
            )
            : deps.confirmQuit('restart')) || deps.isQuitting()) return
          deps.setRelaunch(relaunchArguments(process.argv.slice(1), type === 'restart-recovery', deps.runtime.safeMode))
          deps.quitWithoutConfirmation()
          return
        }
        if (type === 'create') { deps.runtime.profiles.create(profileName(input.name, language())); return }
        if (type === 'delete') {
          const name = profileName(input.name, language())
          if (name === deps.runtime.selected || name === DEFAULT_PROFILE) throw new Error(t('不能移除当前或默认 Profile。', 'Cannot remove the active or default Profile.'))
          if (await confirmed(
            t(`移除 Profile「${name}」？`, `Remove Profile “${name}”?`),
            t('其文件将移入恢复备份目录。共享的会话和设置会保留。', 'Its files move to recovery backups. Shared sessions and settings are retained.'),
            t('移除环境', 'Remove Profile'),
          )) deps.runtime.recovery.removeProfile(name, deps.runtime.selected)
          return
        }
        if (type === 'reload') {
          if (deps.runtime.recoveryMode || deps.isOnboarding()) { deps.openMain(); return }
          await deps.reloadMain()
          return
        }
        if (type === 'devtools') {
          deps.openMain()
          ;(deps.runtime.recoveryMode || deps.isOnboarding() ? deps.getShellWindow() : deps.getMainWindow())!.webContents.toggleDevTools()
          return
        }
        if (type === 'recovery-action') { await deps.handleRecoveryAction(input); return }
        if (type === 'terminal') {
          await deps.prepareHostEnvironment()
          const target = deps.runtime.terminalTarget(source === 'shell')
          openDesktopTerminal({
            platform: process.platform,
            appExecutable: process.execPath,
            dshBootstrapPath: join(deps.root, 'lib', 'desktop-cli.js'),
            pnpmBinPath: bundledPnpmEntry(NEXT_PACKAGE),
            electronVersion: process.versions.electron,
            ...target,
            productVersion: deps.version,
            stateDir: desktopTerminalStateDirectory(join(target.homeDir, 'electron-user-data'), target.profileName),
            spawn,
            onLaunchError: error => deps.runtime.report(error),
          })
          return
        }
        if (type === 'open-home') { await openPath(deps.home); return }
        if (type === 'open-profile') { await openPath(deps.runtime.profiles.directory(deps.runtime.selected)); return }
        if (type === 'open-logs') { deps.runtime.diagnostics.flush(true); await openPath(dirname(deps.runtime.diagnostics.file)); return }
        if (type === 'open-backups') {
          privateDirectory(deps.runtime.recovery.directory)
          await openPath(deps.runtime.recovery.directory)
          return
        }
        if (type === 'change-data-directory' || type === 'backup-data-directory') {
          if (deps.runtime.safeMode || deps.runtime.recoveryMode) throw new Error(t('安全模式和恢复模式下请使用恢复助手。', 'In Safe Mode or recovery mode, use the recovery assistant.'))
          if (type === 'change-data-directory') await deps.changeDataDirectory(false)
          else await deps.backupDataDirectory()
          return
        }
        if (type === 'open-browser' || type === 'open-lan') { await shell.openExternal(deps.runtime.browserLink(type === 'open-lan')); return }
        if (type === 'copy-browser' || type === 'copy-lan') { clipboard.writeText(deps.runtime.browserLink(type === 'copy-lan')); return }
        if (type === 'open-browser-url' || type === 'copy-browser-url') {
          const url = deps.runtime.resolveBrowserLink(input.url)
          if (type === 'copy-browser-url') clipboard.writeText(url)
          else await shell.openExternal(url)
          return
        }
        if (type === 'export-ca' || type === 'diagnostics') {
          postCommand = await handleExportCommand(type)
          return
        }
        if (type === 'preferences') {
          await handlePreferencesCommand(input)
          return
        }
        await handleLifecycleTransitionCommand(input, type)
      })()
    } catch (error) {
      // A refused directory or a full disk is shown where the user acted; it is not a Host failure.
      if (['recovery-action', 'change-data-directory', 'backup-data-directory'].includes(type)
        || (deps.isOnboarding() && (type === 'onboarding-complete' || type === 'onboarding-skip'))) {
        deps.runtime.diagnostics.append(String(error), 'error')
      } else {
        deps.runtime.report(error)
      }
      throw error
    } finally {
      deps.runtime.busy = false
      deps.refreshNative()
    }
    if (postCommand) {
      void postCommand().catch(cause => { deps.runtime.diagnostics.append(String(cause), 'warn') })
    }
  }

  async function loggedCommand(input: Record<string, unknown>, type: string, source: CommandSource): Promise<boolean | void> {
    // Each action replaces the previous action's failure notice; the failure recovery shows stays.
    deps.runtime.actionFailure = ''
    const end = deps.runtime.diagnostics.operation('electron.commands', type, { caller: source }, true)
    try {
      const result = await performCommand(input, type, source)
      end()
      return result
    } catch (error) {
      end(error)
      throw error
    }
  }

  async function command(value: unknown, source: CommandSource = 'app'): Promise<boolean | void> {
    if (!value || typeof value !== 'object' || !('type' in value)) throw new Error('Invalid Next command')
    const input = value as Record<string, unknown>
    const type: unknown = input.type
    if (typeof type !== 'string') throw new Error('Invalid Next command')
    // Match Stable's restartRequest lifetime: share an in-flight request and
    // release it after success, cancellation or failure so recovery can retry.
    if (RECOVERY_REQUEST_COMMANDS.has(type)) {
      if (recoveryRequest !== undefined) return recoveryRequest
      const request = loggedCommand(input, type, source).finally(() => {
        if (recoveryRequest === request) recoveryRequest = undefined
      })
      recoveryRequest = request
      return request
    }
    return loggedCommand(input, type, source)
  }

  function run(value: DesktopCommand): void {
    void command(value, 'native').catch(error => deps.runtime.report(error))
  }

  return { command, run }
}
