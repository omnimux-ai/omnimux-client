/** Recovery assistant actions, checkpoint restoration, and safe package reconciliation. */
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { shell } from 'electron'
import type { DesktopState } from '../desktop-contract.ts'
import type { NextDesktopRuntime } from '../desktop-runtime.ts'
import { createPackageRunner } from '../extensions.ts'
import { hostStartupLimitTitle, hostStartupTimeoutFromId, hostStartupTimeoutLabel } from '../host-startup-limit.ts'
import { maskSecrets } from '../mask-secrets.ts'
import { relaunchArguments } from '../relaunch.ts'
import type { MainDialogs } from './dialogs.ts'

export type RecoveryNotice = NonNullable<DesktopState['recovery']>['notice']

export interface RecoveryControllerDeps {
  home: string
  runtime: NextDesktopRuntime
  dialogs: MainDialogs
  prepareHostEnvironment: () => Promise<void>
  getDiagnosticsFile: () => string | undefined
  getRecoveryStopping: () => Promise<void> | undefined
  changeDataDirectory: (restoreDefault: boolean) => Promise<void>
  setRelaunch: (args: string[] | undefined) => void
  quitWithoutConfirmation: () => void
}

export interface RecoveryController {
  getNotice(): RecoveryNotice
  restoreCheckpoint(id?: string): Promise<void>
  handleRecoveryAction(input: Record<string, unknown>): Promise<void>
  disposeRunner(): Promise<void>
}

export function createRecoveryController(deps: RecoveryControllerDeps): RecoveryController {
  let recoveryNotice: RecoveryNotice
  let recoveryRunner: ReturnType<typeof createPackageRunner> | undefined

  /** Reconcile dependencies through the same official CLI for recovery install and removal. */
  async function runRecoveryPlugin(args: readonly string[]): Promise<void> {
    await deps.prepareHostEnvironment()
    const directory = deps.runtime.profiles.directory(deps.runtime.selected)
    const runner = recoveryRunner = createPackageRunner({ command: process.execPath, args: [], env: { ELECTRON_RUN_AS_NODE: '1' } }, directory)
    let output = ''
    try {
      const operation = runner.runPlugin(args, directory, AbortSignal.timeout(120_000))
      const append = (chunk: unknown): void => {
        output = (output + String(chunk)).slice(-16_384)
        deps.runtime.diagnostics.hostChunk(String(chunk))
      }
      operation.stdout.on('data', append)
      operation.stderr.on('data', append)
      const result = await operation.done
      if (result.exitCode !== 0) throw new Error(maskSecrets(`Plugin ${args[0]} failed (exit ${result.exitCode}): ${output}`))
    } finally {
      await runner.dispose()
      if (recoveryRunner === runner) recoveryRunner = undefined
    }
  }

  async function restoreCheckpoint(id?: string): Promise<void> {
    const { t } = deps.dialogs
    await deps.runtime.recovery.restore(deps.runtime.selected, id)
    // A checkpoint holds configuration only, so the restored manifest deliberately disagrees with the
    // lockfile until this install reconciles them. pnpm refuses that reconciliation whenever it treats
    // the environment as CI, which would make recovery fail exactly where it is needed.
    try {
      await runRecoveryPlugin(['install', '--no-frozen-lockfile'])
    } catch (error) {
      throw new Error(t(
        '配置已恢复，但插件依赖安装失败。请检查以下错误并重试恢复：',
        'Configuration was restored, but plugin dependencies could not be installed. Check the error and retry recovery:',
      ) + '\n' + String(error))
    }
    recoveryNotice = {
      tone: 'success',
      title: t('检查点已恢复', 'Checkpoint restored'),
      body: deps.runtime.safeMode
        ? t('配置和所需插件依赖已恢复。请点击“退出安全模式并重启”使恢复生效。', 'Configuration and required plugin dependencies have been restored. Choose “Exit Safe Mode and Restart” to apply them.')
        : t('配置和所需插件依赖已恢复。请点击“退出并重启”使恢复生效。', 'Configuration and required plugin dependencies have been restored. Choose “Quit and restart” to apply them.'),
    }
    deps.runtime.diagnostics.append(`Recovered checkpoint ${id} for ${deps.runtime.selected}`)
  }

  async function handleRecoveryAction(input: Record<string, unknown>): Promise<void> {
    if (!deps.runtime.recoveryMode && !deps.runtime.safeMode) throw new Error('Open recovery before changing its configuration')
    const { t, language, confirmed, openPath } = deps.dialogs
    const action = input.action
    recoveryNotice = undefined
    if (action === 'restart') {
      if (deps.runtime.safeMode && !await confirmed(
        t('退出安全模式并重启？', 'Exit Safe Mode and restart?'),
        t('应用将返回原 Profile，并移除临时环境。临时数据不会保留，正在运行的任务会中断。', 'The app will return to the original Profile and remove the temporary environment. Temporary data will not be kept, and running tasks will be interrupted.'),
        t('退出并重启', 'Exit and Restart'),
      )) return
      deps.setRelaunch(relaunchArguments(process.argv.slice(1), false, false))
      deps.quitWithoutConfirmation()
      return
    }
    if (action === 'host-startup-timeout') {
      // The original environment's limit; Safe Mode keeps its own fixed one.
      const limit = hostStartupTimeoutFromId(input.id)
      deps.runtime.saveStartupTimeout(limit)
      deps.runtime.diagnostics.record({ source: 'desktop', event: 'host.start-limit.saved', fields: { limit, safeMode: deps.runtime.safeMode } })
      const zh = language() === 'zh'
      const restart = deps.runtime.safeMode ? t('退出安全模式并重启', 'Exit Safe Mode and Restart') : t('退出并重启', 'Quit and restart')
      recoveryNotice = {
        tone: 'success',
        title: hostStartupLimitTitle(zh),
        body: t(
          `已改为${limit === 'none' ? '' : ' '}${hostStartupTimeoutLabel(limit, zh)}。请点击“${restart}”使其生效。`,
          `${limit === 'none' ? 'The startup limit is removed' : `The startup limit is now ${String(limit)} seconds`}. Choose “${restart}” to apply it.`,
        ),
      }
      return
    }
    if (action === 'automatic-port') {
      // Safe Mode's settings are fixed and always let the Host choose its port.
      deps.runtime.writePreferences({ ...deps.runtime.preferences, port: 0 })
      deps.runtime.diagnostics.record({ source: 'desktop', event: 'host.port.automatic' })
      recoveryNotice = {
        tone: 'success',
        title: t('已改用自动端口', 'Automatic port set'),
        body: t('插件服务下次启动时会选一个空闲端口。请点击“退出并重启”使其生效。', 'The plugin service picks a free port the next time it starts. Choose “Quit and restart” to apply it.'),
      }
      return
    }
    const directory = deps.runtime.profiles.directory(deps.runtime.selected)
    const files: Record<string, string> = {
      'open-settings-document': join(deps.home, 'settings.yaml'),
      'open-profile-patch': join(directory, 'cordis.patch.yml'),
      'open-profile-manifest': join(directory, 'package.json'),
    }
    if (typeof action !== 'string') throw new Error('Invalid recovery action')
    if (Object.hasOwn(files, action)) { await openPath(files[action]!); return }
    if (action === 'show-diagnostics') {
      const diagnosticsFile = deps.getDiagnosticsFile()
      if (!diagnosticsFile) throw new Error('No exported diagnostics')
      shell.showItemInFolder(diagnosticsFile)
      return
    }
    if (action === 'show-failure-report') {
      const file = await deps.runtime.failureReportFile()
      if (file === undefined) throw new Error(t('诊断报告未能保存，请改为导出诊断信息。', 'The diagnostic report could not be saved. Export diagnostics instead.'))
      try { await access(file) } catch { throw new Error(t(`找不到诊断报告：${file}`, `The diagnostic report is no longer available: ${file}`)) }
      shell.showItemInFolder(file)
      return
    }
    if (action === 'open-checkpoint' || action === 'preview-checkpoint') {
      const checkpoint = typeof input.id === 'string' ? deps.runtime.recovery.find(deps.runtime.selected, input.id) : undefined
      if (!checkpoint) throw new Error('Recovery checkpoint is no longer available')
      if (action === 'open-checkpoint') { await openPath(checkpoint.directory); return }
      const undo = deps.runtime.recovery.repairBackup(deps.runtime.selected)?.id === checkpoint.id
      if (!await confirmed(
        undo ? t('撤销修复，恢复修复前的配置？', 'Undo the repair and restore the previous configuration?') : t('还原所选配置备份？', 'Restore the selected configuration backup?'),
        undo
          ? t(`修复时间：${checkpoint.created}。当前配置会先备份，然后恢复修复前的配置并安装所需插件依赖；导致故障的插件可能随之恢复。共享数据不会回滚。`, `Repaired: ${checkpoint.created}. Current configuration will be backed up, then the configuration from before the repair and its required plugin dependencies will be restored; a plugin that caused the failure may return with it. Shared data is not rolled back.`)
          : t(`备份时间：${checkpoint.created}。当前配置会先备份，然后恢复配置并安装所需插件依赖。共享数据不会回滚。`, `Saved: ${checkpoint.created}. Current configuration will be backed up, then the saved configuration and required plugin dependencies will be restored. Shared data is not rolled back.`),
        undo ? t('撤销修复', 'Undo Repair') : t('还原备份', 'Restore Backup'),
      )) return
      await deps.getRecoveryStopping()
      if (!deps.runtime.safeMode) await deps.runtime.backend.stop()
      await restoreCheckpoint(checkpoint.id)
      return
    }
    if (action === 'preview-disable' || action === 'preview-enable') {
      const enable = action === 'preview-enable'
      const bundle = deps.runtime.recovery.bundles(deps.runtime.selected).find(item => item.bundleId === input.id)
      if (!bundle || bundle.toggle !== (enable ? 'enable' : 'disable')
        || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(bundle.packageName)) throw new Error('This plugin cannot be changed')
      await deps.getRecoveryStopping()
      if (!deps.runtime.safeMode) await deps.runtime.backend.stop()
      await deps.runtime.recovery.setBundleSelected(deps.runtime.selected, bundle.packageName, enable)
      recoveryNotice = {
        tone: 'success',
        title: bundle.packageName,
        body: enable
          ? t('插件已重新启用。请点击“退出并重启”使其生效。', 'The plugin is enabled again. Choose “Quit and restart” to apply it.')
          : t('插件已禁用，安装内容仍然保留。请点击“退出并重启”使其生效。', 'The plugin is disabled and still installed. Choose “Quit and restart” to apply it.'),
      }
      deps.runtime.diagnostics.append(`${enable ? 'Enabled' : 'Disabled'} bundle for ${deps.runtime.selected}`)
      return
    }
    if (action === 'preview-uninstall') {
      const bundle = deps.runtime.recovery.bundles(deps.runtime.selected).find(item => item.bundleId === input.id)
      if (!bundle || bundle.action !== 'uninstall' || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(bundle.packageName)) throw new Error('This bundle cannot be uninstalled')
      if (!await confirmed(
        t(`卸载插件「${bundle.packageName}」？`, `Uninstall “${bundle.packageName}”?`),
        t('先备份当前 Profile 配置，然后卸载所选插件。', 'Back up the Profile configuration, then uninstall the selected plugin.'),
        t('卸载插件', 'Uninstall Plugin'),
      )) return
      await deps.getRecoveryStopping()
      if (!deps.runtime.safeMode) await deps.runtime.backend.stop()
      deps.runtime.recovery.backup(deps.runtime.selected, 'before-plugin-uninstall')
      await runRecoveryPlugin(['remove', bundle.packageName])
      return
    }
    if (action === 'begin-change-data-directory' || action === 'restore-default-data-directory') {
      await deps.changeDataDirectory(action === 'restore-default-data-directory')
      return
    }
    if (action === 'factory-reset') {
      if (!await confirmed(
        t('重置当前数据目录并重启？', 'Reset the current data directory and restart?'),
        t('Profile、会话、设置和凭据将移入 recovery 备份目录，应用将重新初始化。', 'Profiles, sessions, settings and credentials will move to a recovery backup. The app will initialize again.'),
        t('重置数据并重启', 'Reset and Restart'),
      )) return
      await deps.getRecoveryStopping()
      await deps.runtime.backend.stop()
      deps.runtime.diagnostics.flush()
      deps.runtime.recovery.factoryReset()
      deps.setRelaunch(relaunchArguments(process.argv.slice(1), false, false))
      deps.quitWithoutConfirmation()
      return
    }
    throw new Error('Unknown recovery action')
  }

  return {
    getNotice: () => recoveryNotice,
    restoreCheckpoint,
    handleRecoveryAction,
    disposeRunner: async () => { await recoveryRunner?.dispose() },
  }
}
