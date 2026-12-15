/** Locale-aware desktop dialog helpers, modal owner selection, and OS path opening. */
import { dialog, shell, type BrowserWindow } from 'electron'
import { programDirectoryRefusal, type ProgramDirectoryOverlap, type ProgramDirectoryPurpose } from '../program-directory.ts'
import { manualUpdate, manualUpdateHint, releaseNotesUrl, updateLabel, type NextUpdateState } from '../update-state.ts'

export interface MainDialogsDeps {
  getLanguage: () => string
  getWindows: () => readonly (BrowserWindow | undefined)[]
  showWindow: (window: BrowserWindow) => void
  isQuitting: () => boolean
  isBusy: () => boolean
  program: string
  getUpdateSnapshot: () => NextUpdateState
  downloadUpdate: () => Promise<void> | void
  warn: (error: unknown) => void
}

export interface MainDialogs {
  language(): 'zh' | 'en'
  t(zh: string, en: string): string
  raiseDialogOwner(): BrowserWindow | undefined
  confirmed(message: string, detail?: string, confirmLabel?: string): Promise<boolean>
  chooseAgain(purpose: ProgramDirectoryPurpose, overlap: ProgramDirectoryOverlap, owner: BrowserWindow | undefined): Promise<boolean>
  announceRepair(backup: string): Promise<void>
  confirmLanAccess(): Promise<boolean>
  openUpdateDownload(version: string | undefined, overrideUrl?: string): void
  promptAvailableUpdate(): Promise<void>
  openPath(path: string): Promise<void>
}

export function createMainDialogs(deps: MainDialogsDeps): MainDialogs {
  const language = (): 'zh' | 'en' => (deps.getLanguage().toLowerCase().startsWith('zh') ? 'zh' : 'en')
  const t = (zh: string, en: string): string => (language() === 'zh' ? zh : en)

  /**
   * Raise the window a modal dialog must belong to, and return it as its owner.
   *
   * Electron's `dialog.*` overloads that take no `BrowserWindow` open an unowned
   * top-level window. On Windows that window disables nothing and is ordered
   * against every other top-level window, so one click on the app sends the
   * prompt behind it leaving no taskbar hint and no visual trace.
   */
  function raiseDialogOwner(): BrowserWindow | undefined {
    for (const window of deps.getWindows()) {
      if (window === undefined || window.isDestroyed()) continue
      deps.showWindow(window)
      return window
    }
    return undefined
  }

  async function confirmed(
    message: string,
    detail = t('将停止当前后台服务，正在运行的任务会被中断。', 'This stops the current background service and interrupts running tasks.'),
    confirmLabel = t('继续', 'Continue'),
  ): Promise<boolean> {
    const owner = raiseDialogOwner()
    const options = {
      type: 'question' as const,
      title: 'OmniMux',
      message,
      detail,
      buttons: [confirmLabel, t('取消', 'Cancel')],
      defaultId: 1,
      cancelId: 1,
    }
    const result = await (owner === undefined ? dialog.showMessageBox(options) : dialog.showMessageBox(owner, options))
    return result.response === 0 && !deps.isQuitting()
  }

  /** Explain a folder choice that overlaps the installation; true opens the folder dialog again. */
  async function chooseAgain(
    purpose: ProgramDirectoryPurpose,
    overlap: ProgramDirectoryOverlap,
    owner: BrowserWindow | undefined,
  ): Promise<boolean> {
    const text = programDirectoryRefusal(purpose, overlap, deps.program, language())
    const options = {
      type: 'warning' as const,
      title: text.title,
      message: text.message,
      detail: text.detail,
      buttons: [...text.buttons],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    }
    const result = await (owner === undefined ? dialog.showMessageBox(options) : dialog.showMessageBox(owner, options))
    return result.response === 0 && !deps.isQuitting()
  }

  /** Say where Profile repair saved the previous configuration before the relaunch opens Desktop setup. */
  async function announceRepair(backup: string): Promise<void> {
    const owner = raiseDialogOwner()
    const options = {
      type: 'info' as const,
      title: 'OmniMux',
      message: t('Profile 已修复', 'Profile repaired'),
      detail: t(
        `修复前的配置已备份到：\n${backup}\n\n应用将重启并打开设置向导，请重新选择插件市场、远程控制等功能。如需撤销修复，可在恢复助手的“快速恢复”页恢复修复前的配置。`,
        `The previous configuration was backed up to:\n${backup}\n\nThe app will restart and open the setup wizard, where you can choose Market, remote control and other features again. To undo the repair, restore the previous configuration from Quick recovery in the recovery assistant.`,
      ),
      buttons: [t('重启', 'Restart'), t('在文件夹中显示', 'Show in Folder')],
      defaultId: 0,
      cancelId: 0,
    }
    const result = await (owner === undefined ? dialog.showMessageBox(options) : dialog.showMessageBox(owner, options))
    if (result.response === 1) shell.showItemInFolder(backup)
  }

  function confirmLanAccess(): Promise<boolean> {
    return confirmed(
      t('允许局域网 HTTPS 访问？', 'Allow LAN access over HTTPS?'),
      t(
        '同一网络中的设备可以连接。请仅向可信设备分享登录链接，并在设备上核对和信任 CA 证书。',
        'Devices on your local network can connect. Share login links only with trusted devices, and verify and trust the CA certificate on each device.',
      ),
      t('开启局域网访问', 'Enable LAN Access'),
    )
  }

  /** Linux packages and portable Windows copies are not installed in the app: open the release page, which carries every package format. */
  function openUpdateDownload(version: string | undefined, overrideUrl?: string): void {
    void shell.openExternal(releaseNotesUrl(version, overrideUrl)).catch(error => deps.warn(error))
  }

  async function promptAvailableUpdate(): Promise<void> {
    if (deps.isQuitting() || deps.isBusy()) return
    const snapshot = deps.getUpdateSnapshot()
    const manual = manualUpdate(snapshot, process.platform)
    if (snapshot.phase !== 'available' || (!snapshot.installable && !manual)) return
    const currentLanguage = deps.getLanguage()
    const owner = raiseDialogOwner()
    const options = {
      type: 'info' as const,
      title: 'OmniMux',
      message: updateLabel(snapshot, currentLanguage),
      buttons: [manual ? t('前往下载', 'Open download page') : t('下载更新', 'Download update'), t('稍后', 'Later')],
      defaultId: 0,
      cancelId: 1,
      detail: manual
        ? manualUpdateHint(currentLanguage, snapshot.portable)
        : t('下载完成后可一键安装并重启。', 'When the download finishes, choose Install and restart.'),
    }
    const choice = await (owner === undefined ? dialog.showMessageBox(options) : dialog.showMessageBox(owner, options))
    if (choice.response !== 0 || deps.isQuitting()) return
    if (manual) openUpdateDownload(snapshot.version, snapshot.releaseNotesUrl)
    else if (!deps.isBusy()) void deps.downloadUpdate()
  }

  async function openPath(path: string): Promise<void> {
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
  }

  return {
    language,
    t,
    raiseDialogOwner,
    confirmed,
    chooseAgain,
    announceRepair,
    confirmLanAccess,
    openUpdateDownload,
    promptAvailableUpdate,
    openPath,
  }
}
