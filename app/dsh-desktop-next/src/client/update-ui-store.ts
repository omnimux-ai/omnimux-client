/** Client-side coordination store linking the corner update card, sidebar pill, and settings section. */

import type { NextUpdateState } from '../update-state.ts'

export interface UpdateUiState {
  collapsed: boolean
  userInitiatedCycle: boolean
  settingsRun: 'requested' | 'running' | null
  retainedVersion: string | null
  autoDismissedCurrent: boolean
  settingsViewOpen: boolean
}

export type SidebarPillKind = 'dl' | 'prep' | 'avail' | 'avail-man' | 'ready' | 'ready-man' | 'wait' | 'fail'

export interface SidebarPillModel {
  readonly phase: 'updating' | 'offer' | 'failed'
  readonly kind: SidebarPillKind
  readonly label: string
  readonly title?: string
  readonly version?: string
  readonly percent?: number
  readonly action: {
    readonly kind: 'update' | 'restart' | 'retry'
    readonly label: string
  } | null
  readonly dismissVersion?: string
  readonly canDismiss: boolean
}

const initialState = (): UpdateUiState => ({
  collapsed: false,
  userInitiatedCycle: false,
  settingsRun: null,
  retainedVersion: null,
  autoDismissedCurrent: false,
  settingsViewOpen: false,
})

let current: UpdateUiState = initialState()
let settingsViewMountCount = 0
let lastSynced: NextUpdateState | undefined
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function getUpdateUiSnapshot(): UpdateUiState {
  return current
}

export function subscribeUpdateUi(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function patchUi(next: UpdateUiState): void {
  if (
    next.collapsed === current.collapsed
    && next.userInitiatedCycle === current.userInitiatedCycle
    && next.settingsRun === current.settingsRun
    && next.retainedVersion === current.retainedVersion
    && next.autoDismissedCurrent === current.autoDismissedCurrent
    && next.settingsViewOpen === current.settingsViewOpen
  ) {
    return
  }
  current = next
  emit()
}

export function enterSettingsUpdatesView(): () => void {
  settingsViewMountCount += 1
  patchUi({ ...current, settingsViewOpen: true })
  let released = false
  return () => {
    if (released) return
    released = true
    settingsViewMountCount = Math.max(0, settingsViewMountCount - 1)
    patchUi({ ...current, settingsViewOpen: settingsViewMountCount > 0 })
  }
}

export function setUpdateCardCollapsed(collapsed: boolean): void {
  patchUi({ ...current, collapsed })
}

export function setUpdateStartedInSettings(started: boolean): void {
  patchUi({ ...current, settingsRun: started ? 'requested' : null })
}

export function setCurrentAutoDismissed(dismissed: boolean): void {
  patchUi({ ...current, autoDismissedCurrent: dismissed })
}

/** Sync derived UI flags whenever the main-process update snapshot transitions. */
export function syncFromDesktopUpdate(next: NextUpdateState | undefined): void {
  if (!next) return
  const prev = lastSynced
  if (
    prev
    && prev.phase === next.phase
    && prev.version === next.version
    && prev.received === next.received
    && prev.total === next.total
    && prev.errorCode === next.errorCode
    && prev.error === next.error
    && prev.userInitiated === next.userInitiated
    && prev.automaticDownload === next.automaticDownload
    && prev.automaticInstallHeld === next.automaticInstallHeld
    && prev.dismissedVersion === next.dismissedVersion
    && prev.mandatory === next.mandatory
  ) {
    return
  }
  lastSynced = next

  const retainedVersion = (next.phase === 'ready' || (next.phase === 'error' && next.failurePhase === 'install')) && next.version
    ? next.version
    : (next.phase === 'idle' || next.phase === 'checking' || next.phase === 'current')
      ? null
      : current.retainedVersion

  let userInitiatedCycle = current.userInitiatedCycle
  if (next.phase === 'checking') {
    userInitiatedCycle = next.userInitiated === true
  } else if (next.phase === 'idle') {
    userInitiatedCycle = false
  }

  let settingsRun = current.settingsRun
  const startedNewRun = (next.phase === 'checking' && prev?.phase !== 'checking')
    || (next.phase === 'downloading' && !next.automaticDownload && prev?.phase !== 'downloading')
    || (next.phase === 'installing' && prev?.phase !== 'installing')
  if (settingsRun === 'requested') {
    settingsRun = 'running'
  } else if (startedNewRun) {
    settingsRun = null
  }

  const phaseChanged = prev?.phase !== next.phase
  const promotedError = next.phase === 'error' && prev?.phase === 'error' && (
    (next.userInitiated === true && !prev.userInitiated)
    || (next.version !== undefined && prev.version === undefined)
  )
  let collapsed = current.collapsed
  if (phaseChanged || promotedError) {
    collapsed = Boolean(
      (next.automaticDownload === true && (next.phase === 'downloading' || next.phase === 'preparing'))
      || (next.automaticDownload === true && next.phase === 'error' && next.failurePhase !== 'install')
      || (next.phase === 'error' && !next.userInitiated && !userInitiatedCycle && !next.version && !prev?.version),
    )
  }

  const autoDismissedCurrent = phaseChanged ? false : current.autoDismissedCurrent

  patchUi({
    collapsed,
    userInitiatedCycle,
    settingsRun,
    retainedVersion,
    autoDismissedCurrent,
    settingsViewOpen: current.settingsViewOpen,
  })
}

export function resetUpdateUiForTests(): void {
  current = initialState()
  settingsViewMountCount = 0
  lastSynced = undefined
  emit()
}

export function targetVersionOf(update: NextUpdateState | undefined): string | undefined {
  if (!update) return undefined
  if (update.phase === 'current') return update.delayedUpdate?.version
  return update.version
}

export function shouldShowUpdateCard(
  update: NextUpdateState | undefined,
  ui: Pick<UpdateUiState, 'collapsed' | 'userInitiatedCycle' | 'autoDismissedCurrent'>
    & Partial<Pick<UpdateUiState, 'settingsViewOpen' | 'settingsRun'>>,
): boolean {
  if (!update) return false
  if (ui.settingsViewOpen === true) return false
  if (
    ui.settingsRun !== null
    && ui.settingsRun !== undefined
    && (update.phase === 'checking' || update.phase === 'current' || (update.phase === 'error' && update.failurePhase === 'check'))
  ) {
    return false
  }
  if (update.mandatory === true && update.phase !== 'current') return false
  const userInitiated = update.userInitiated === true || ui.userInitiatedCycle
  const targetVersion = targetVersionOf(update)
  if (update.phase === 'idle') return false
  if (update.phase === 'checking' && !userInitiated) return false
  if (update.phase === 'current') {
    return userInitiated && !ui.autoDismissedCurrent
  }
  if (update.phase === 'available' && update.automaticDownload === true) return false
  if (
    update.phase === 'available'
    && targetVersion
    && update.dismissedVersion === targetVersion
    && !userInitiated
  ) {
    return false
  }
  if (ui.collapsed && ['downloading', 'preparing', 'ready', 'error'].includes(update.phase)) {
    return false
  }
  if (update.phase === 'error' && !userInitiated && !update.version && !update.mandatory) {
    return false
  }
  return true
}

export function deriveSidebarPillKind(
  update: NextUpdateState | undefined,
  ui: Pick<UpdateUiState, 'userInitiatedCycle' | 'settingsRun'> = { userInitiatedCycle: false, settingsRun: null },
  platform = 'darwin',
): SidebarPillKind | null {
  if (!update) return null
  const mandatory = update.mandatory === true
  const version = targetVersionOf(update)
  const dismissed = !mandatory && Boolean(version && update.dismissedVersion === version && !ui.userInitiatedCycle)
  const manual = platform === 'linux' || update.portable === true || update.environment === 'portable' || update.environment === 'linux'

  if (update.phase === 'downloading') return update.automaticDownload === true ? null : 'dl'
  if (update.phase === 'preparing') return update.automaticDownload === true ? null : 'prep'
  if (update.phase === 'available') {
    if (update.automaticDownload === true || dismissed) return null
    return manual ? 'avail-man' : 'avail'
  }
  if (update.phase === 'ready') {
    if (dismissed) return null
    return manual ? 'ready-man' : 'ready'
  }
  if (update.phase === 'error') {
    if (mandatory) return 'fail'
    if (dismissed) return null
    if (ui.settingsRun !== null) return null
    if (update.errorCode === 'ACTIVE_TASKS_BLOCKED') return 'wait'
    if (update.automaticDownload === true && update.failurePhase !== 'install') return null
    if (!update.userInitiated && !ui.userInitiatedCycle && !update.version) return null
    return 'fail'
  }
  return null
}

export function deriveSidebarPillModel(
  update: NextUpdateState | undefined,
  ui: Pick<UpdateUiState, 'userInitiatedCycle' | 'settingsRun'>,
  language: string,
  platform = 'darwin',
): SidebarPillModel | null {
  if (!update) return null
  const kind = deriveSidebarPillKind(update, ui, platform)
  if (!kind) return null
  const zh = language.toLowerCase().startsWith('zh')
  const t = (cn: string, en: string) => zh ? cn : en
  const version = targetVersionOf(update)
  const dismissVersion = !['dl', 'prep'].includes(kind) && update.mandatory !== true ? version : undefined

  if (kind === 'dl') {
    const percent = update.total
      ? Math.min(100, Math.floor(((update.received ?? 0) / update.total) * 100))
      : undefined
    return {
      phase: 'updating',
      kind,
      percent,
      label: percent !== undefined
        ? t(`下载中 ${percent}%`, `Downloading ${percent}%`)
        : t(`下载中 ${Math.floor((update.received ?? 0) / (1024 * 1024))} MB`, `Downloading ${Math.floor((update.received ?? 0) / (1024 * 1024))} MB`),
      version,
      action: null,
      canDismiss: false,
    }
  }
  if (kind === 'prep') {
    return {
      phase: 'updating',
      kind,
      label: t('正在准备', 'Preparing'),
      version,
      action: null,
      canDismiss: false,
    }
  }
  if (kind === 'fail') {
    const retryable = update.retryable !== false && update.error !== 'development' && update.error !== 'unsupported'
    return {
      phase: 'failed',
      kind,
      label: t('更新失败', 'Update failed'),
      title: version ? t(`OmniMux v${version} 更新失败`, `OmniMux v${version} update failed`) : undefined,
      version,
      action: retryable ? { kind: 'retry', label: t('重试', 'Retry') } : null,
      dismissVersion,
      canDismiss: Boolean(dismissVersion),
    }
  }
  if (kind === 'ready' || kind === 'ready-man') {
    return {
      phase: 'offer',
      kind,
      label: update.automaticInstallHeld ? t('等待任务完成', 'Update ready') : t('更新就绪', 'Update ready'),
      title: version ? t(`OmniMux v${version} 已就绪`, `OmniMux v${version} ready`) : undefined,
      version,
      action: kind === 'ready' ? { kind: 'restart', label: t('重启', 'Restart') } : null,
      dismissVersion,
      canDismiss: Boolean(dismissVersion),
    }
  }
  if (kind === 'wait') {
    return {
      phase: 'offer',
      kind,
      label: t('等待任务完成', 'Update waiting'),
      version,
      action: null,
      dismissVersion,
      canDismiss: Boolean(dismissVersion),
    }
  }
  return {
    phase: 'offer',
    kind,
    label: update.mandatory === true ? t('需要更新', 'Update required') : t('有新版本', 'Update available'),
    title: version ? t(`发现 OmniMux v${version}`, `OmniMux v${version} available`) : undefined,
    version,
    action: kind === 'avail' ? { kind: 'update', label: t('更新', 'Update') } : null,
    dismissVersion,
    canDismiss: Boolean(dismissVersion),
  }
}

export function formatDelayedDate(iso: string, language: string): string {
  const timestamp = Date.parse(iso)
  if (!Number.isFinite(timestamp)) return iso
  try {
    return new Intl.DateTimeFormat(language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
    }).format(new Date(timestamp))
  } catch {
    return iso.slice(0, 10)
  }
}

export function formatDiagnosticDetails(update: NextUpdateState): string {
  const lines: string[] = []
  if (update.errorCode) {
    lines.push(update.errorDetail ? `${update.errorCode} (${update.errorDetail})` : update.errorCode)
  } else if (update.error) {
    lines.push(update.error)
  }
  if (update.failurePhase) lines.push(`stage=${update.failurePhase}`)
  if (update.channel) lines.push(`channel=${update.channel}`)
  if (update.version) lines.push(`target=v${update.version}`)
  return lines.join('\n')
}
