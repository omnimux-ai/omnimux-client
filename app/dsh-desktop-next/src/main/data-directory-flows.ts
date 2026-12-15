/** Data directory startup confirmation, switching, and full-directory backup flows. */
import { rmSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { app, dialog, shell, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { assertBackupLocation, backupDirectoryName, copyDataDirectory } from '../data-backup.ts'
import {
  DATA_DIRECTORY_VARIABLE,
  dataDirectoryChange,
  rememberDataDirectory,
  sameDirectory,
  validateDataDirectory,
  type DataDirectoryLocation,
  type DataDirectorySource,
} from '../data-directory.ts'
import type { NextDesktopRuntime } from '../desktop-runtime.ts'
import { atomicJson } from '../private-files.ts'
import type { DesktopProductIdentity } from '../product-identity.ts'
import { pickOutsideProgramDirectory, refusedProgramDirectoryOverlap } from '../program-directory.ts'
import { relaunchApp, relaunchArguments } from '../relaunch.ts'
import type { MainDialogs } from './dialogs.ts'

export interface DataDirectoryFlowsDeps {
  home: string
  environmentHome: string | undefined
  locationRoot: string
  locationFile: string
  dataLocation: DataDirectoryLocation
  identity: DesktopProductIdentity
  program: string
  safeModeRequested: boolean
  displayless: boolean
  suppressActivation?: boolean
  runtime: NextDesktopRuntime
  dialogs: MainDialogs
  getDataSource: () => DataDirectorySource
  setDataSource: (source: DataDirectorySource) => void
  getMainWindow: () => BrowserWindow | undefined
  stopRendererRecovery: () => void
  getRecoveryStopping: () => Promise<void> | undefined
  reloadMain: () => Promise<void>
  setRelaunch: (args: string[] | undefined) => void
  quitWithoutConfirmation: () => void
}

export interface DataDirectoryFlows {
  isConfirming(): boolean
  confirmDataDirectory(): Promise<boolean>
  changeDataDirectory(restoreDefault: boolean): Promise<void>
  backupDataDirectory(): Promise<void>
}

export function createDataDirectoryFlows(deps: DataDirectoryFlowsDeps): DataDirectoryFlows {
  /** A later launch must not open a window on the data directory the startup prompt may reject. */
  let confirmingDataDirectory = false

  function rememberLaunchDirectory(directory: string): void {
    try {
      rememberDataDirectory(deps.locationRoot, directory)
    } catch (error) {
      deps.runtime.diagnostics.append(`Data directory record: ${String(error)}`, 'warn')
    }
  }

  /**
   * Ask before a launch sets up another data directory than the last one used. An in-app relaunch
   * inherits the environment of the process that started it, and a removed choice falls back to the
   * variable or the default, so either could otherwise start over in a new directory silently.
   * @returns false when this process ends to reopen the last directory or to quit.
   */
  async function confirmDataDirectory(): Promise<boolean> {
    if (deps.safeModeRequested || deps.dataLocation.error) return true
    const change = dataDirectoryChange(
      deps.locationRoot,
      deps.home,
      deps.environmentHome,
      undefined,
      deps.identity.homeDirectoryName,
    )
    if (change === undefined) {
      rememberLaunchDirectory(deps.home)
      return true
    }
    const { previous, reachable } = change
    const { t } = deps.dialogs
    const source = {
      desktop: t('应用内选择', 'chosen in the app'),
      environment: DATA_DIRECTORY_VARIABLE,
      default: t('默认目录', 'default'),
    }[deps.getDataSource()]
    // No dialog can ask without a display: keep this launch's directory, as the dialog's second button does.
    if (deps.displayless) {
      process.stderr.write(`${t(
        `数据目录与上次不同，继续使用本次目录：${deps.home}（${source}）；上次：${previous}`,
        `The data directory differs from the last launch; continuing with ${deps.home} (${source}); last launch: ${previous}`,
      )}\n`)
      rememberLaunchDirectory(deps.home)
      return true
    }
    // No window exists yet; a relaunched macOS app is not activated on its own.
    if (process.platform === 'darwin' && !deps.suppressActivation) app.focus({ steal: true })
    confirmingDataDirectory = true
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'OmniMux',
      noLink: true,
      message: t('数据目录与上次不同', 'The data directory differs from the last launch'),
      detail: [
        t(`本次：${deps.home}（${source}）`, `This launch: ${deps.home} (${source})`),
        t(`上次：${previous}${reachable ? '' : '（当前无法访问）'}`, `Last launch: ${previous}${reachable ? '' : ' (unavailable now)'}`),
        '',
        t('继续使用本次目录不会移动或删除上次目录中的数据。', 'Continuing does not move or delete data in the last directory.'),
        ...reachable ? [] : [t('上次的目录如在移动硬盘或网络位置上，请先连接，再选择“改用上次的目录”。', 'If the last directory is on a removable or network drive, connect it before choosing “Use the last directory”.')],
        t(
          `如果刚修改了 ${DATA_DIRECTORY_VARIABLE}：应用内重启会沿用修改前的环境变量，请完全退出后再重新打开。`,
          `If you just changed ${DATA_DIRECTORY_VARIABLE}: an in-app restart keeps the previous environment, so quit completely and open the app again.`,
        ),
      ].join('\n'),
      buttons: [t('改用上次的目录', 'Use the last directory'), t('继续使用本次目录', 'Continue with this directory'), t('退出', 'Quit')],
      defaultId: 0,
      cancelId: 2,
    }).finally(() => { confirmingDataDirectory = false })
    if (response === 1) {
      rememberLaunchDirectory(deps.home)
      return true
    }
    if (response === 0) {
      // An in-app choice no longer depends on the inherited environment.
      atomicJson(deps.locationFile, { home: previous })
      rememberLaunchDirectory(previous)
      relaunchApp(app, process.argv.slice(1))
    }
    deps.runtime.diagnostics.end(true)
    app.exit(0)
    return false
  }

  /** Choose another data directory, or forget the in-app choice, for the next launch. No data moves. */
  async function changeDataDirectory(restoreDefault: boolean): Promise<void> {
    const { t, raiseDialogOwner, chooseAgain, confirmed } = deps.dialogs
    let target = deps.dataLocation.fallback
    if (!restoreDefault) {
      const owner = raiseDialogOwner()
      const options: OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
      const selected = await pickOutsideProgramDirectory(
        async () => {
          const choice = await (owner === undefined ? dialog.showOpenDialog(options) : dialog.showOpenDialog(owner, options))
          return choice.canceled ? undefined : choice.filePaths[0]
        },
        choice => refusedProgramDirectoryOverlap('data', choice, deps.program),
        overlap => chooseAgain('data', overlap, owner),
      )
      if (!selected || !isAbsolute(selected)) return
      target = selected
    }
    const destination = validateDataDirectory(target, deps.home, deps.dataLocation.fallback)
    // A broken choice is replaced through a restart, which also leaves recovery.
    if (sameDirectory(destination, deps.home) && !deps.dataLocation.error) {
      // The directory stays; restoring the default only forgets how it was chosen.
      if (restoreDefault && deps.getDataSource() === 'desktop') {
        rmSync(deps.locationFile, { force: true })
        deps.setDataSource(deps.environmentHome ? 'environment' : 'default')
      }
      return
    }
    if (!await confirmed(
      t('切换数据目录并重启？', 'Change data directory and restart?'),
      t(`新目录：${destination}。原目录的数据会保留，不会自动迁移。`, `New directory: ${destination}. Existing data remains in its original directory and is not moved.`),
      t('切换并重启', 'Switch and Restart'),
    )) return
    // Forgetting the choice lets DSH_DESKTOP_NEXT_HOME or the default apply again.
    if (restoreDefault) rmSync(deps.locationFile, { force: true })
    else atomicJson(deps.locationFile, { home: destination })
    rememberLaunchDirectory(destination)
    deps.setRelaunch(relaunchArguments(process.argv.slice(1), false, false))
    deps.quitWithoutConfirmation()
  }

  /** Copy the data directory while the Host is stopped; the Host starts again even when copying fails. */
  async function backupDataDirectory(): Promise<void> {
    const { t, raiseDialogOwner, confirmed } = deps.dialogs
    const owner = raiseDialogOwner()
    const options: OpenDialogOptions = {
      title: t('选择备份保存位置', 'Choose where to save the backup'),
      properties: ['openDirectory', 'createDirectory'],
    }
    const choice = await (owner === undefined ? dialog.showOpenDialog(options) : dialog.showOpenDialog(owner, options))
    const parent = choice.canceled ? undefined : choice.filePaths[0]
    if (!parent || !isAbsolute(parent)) return
    const destination = join(parent, backupDirectoryName(deps.home))
    try {
      assertBackupLocation(deps.home, destination)
    } catch {
      throw new Error(t('请选择当前数据目录以外的位置。', 'Choose a location outside the current data directory.'))
    }
    if (!await confirmed(
      t('备份当前数据目录？', 'Back up the current data directory?'),
      t(
        `备份位置：${destination}\n复制期间工作环境会暂停，正在运行的任务会中断，完成后自动恢复。electron-user-data 中的窗口和浏览器缓存不会备份。`,
        `Backup location: ${destination}\nThe environment pauses while copying, interrupting running tasks, and resumes afterwards. Window and browser caches in electron-user-data are not included.`,
      ),
      t('开始备份', 'Start Backup'),
    )) return
    deps.stopRendererRecovery()
    await deps.getRecoveryStopping()
    let failure: Error | undefined
    // The taskbar or Dock shows the copy is running while the Host, and with it the window content, is down.
    const progress = (value: number): void => {
      const mainWindow = deps.getMainWindow()
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setProgressBar(value)
    }
    progress(2)
    try {
      await deps.runtime.restart(async () => {
        try {
          await copyDataDirectory(deps.home, destination)
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error))
        }
      })
    } finally {
      progress(-1)
    }
    await deps.reloadMain()
    if (failure) throw new Error(t('备份未完成：', 'Backup failed: ') + failure.message)
    deps.runtime.diagnostics.append(`Backed up the data directory to ${destination}`)
    const done = raiseDialogOwner()
    const notice = {
      type: 'info' as const,
      title: 'OmniMux',
      message: t('数据目录已备份', 'Data directory backed up'),
      detail: destination,
      buttons: [t('在文件夹中显示', 'Show in folder'), t('完成', 'Done')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    }
    void (done === undefined ? dialog.showMessageBox(notice) : dialog.showMessageBox(done, notice))
      .then(result => { if (result.response === 0) shell.showItemInFolder(destination) })
      .catch(error => deps.runtime.diagnostics.append(String(error), 'warn'))
  }

  return {
    isConfirming: () => confirmingDataDirectory,
    confirmDataDirectory,
    changeDataDirectory,
    backupDataDirectory,
  }
}
