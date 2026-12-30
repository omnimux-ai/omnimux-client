import { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { UPDATE_DELAY_PRESET_DAYS, type DesktopCommand, type DesktopState, type DesktopUpdateChannel, type DesktopUpdateMode } from '../desktop-contract.ts'
import {
  formatArtifactSize,
  manualUpdate,
  manualUpdateHint,
  nonInstallableHint,
  releaseNotesUrl,
  updateAction,
  updateLabel,
  type NextUpdateState,
} from '../update-state.ts'
import { DesktopSettingsSelect } from './desktop-settings/controls.tsx'
import { enterSettingsUpdatesView, formatDelayedDate, formatDiagnosticDetails, setUpdateStartedInSettings } from './update-ui-store.ts'

const ONE_GIB = 1024 * 1024 * 1024
const ONE_MIB = 1024 * 1024

export function pickUpdateNotes(update: NextUpdateState, language: string): readonly string[] {
  const notes = update.releaseNotes
  if (!notes) return []
  const zh = language.toLowerCase().startsWith('zh')
  const primary = zh ? notes.zh : notes.en
  const fallback = zh ? notes.en : notes.zh
  const chosen = primary.length > 0 ? primary : fallback
  return chosen.slice(0, 5)
}

export function formatDownloadMeta(update: NextUpdateState): string | undefined {
  if (update.phase === 'downloading') {
    const received = Math.max(0, update.received ?? 0)
    const total = update.total
    const totalLabel = formatArtifactSize(total)
    if (total !== undefined && total >= ONE_GIB && totalLabel) {
      return `${(received / ONE_GIB).toFixed(2)} GB / ${totalLabel}`
    }
    const receivedMb = Math.floor(received / ONE_MIB)
    return totalLabel ? `${receivedMb} MB / ${totalLabel}` : `${receivedMb} MB`
  }
  if (update.phase === 'available' || update.phase === 'ready') {
    return formatArtifactSize(update.artifactSize)
  }
  return undefined
}

export function updatePrimaryButtonLabel(
  update: NextUpdateState,
  action: ReturnType<typeof updateAction>,
  manual: boolean,
  language: string,
): string {
  const zh = language.toLowerCase().startsWith('zh')
  const t = (cn: string, en: string) => zh ? cn : en
  if (update.phase === 'installing') return t('正在安装…', 'Installing…')
  if (update.phase === 'checking') return t('正在检查…', 'Checking…')
  if (action === 'install-update') return t('安装并重启', 'Install and restart')
  if (action === 'download-update') return manual ? t('前往下载', 'Open download page') : t('下载更新', 'Download update')
  return t('检查更新', 'Check for updates')
}

export function splitUpdateNote(line: string): { title?: string; separator?: string; body: string } {
  const trimmed = line.trim()
  const cnIndex = trimmed.indexOf('：')
  const enIndex = trimmed.indexOf(': ')
  const separatorIndex = cnIndex > 0 && (enIndex < 0 || cnIndex < enIndex) ? cnIndex : enIndex
  if (separatorIndex > 0 && separatorIndex <= 28) {
    const separator = trimmed.startsWith(': ', separatorIndex) ? ': ' : '：'
    const body = trimmed.slice(separatorIndex + separator.length).trimStart()
    if (body.length > 0) {
      return { title: trimmed.slice(0, separatorIndex), separator, body }
    }
  }
  return { body: trimmed }
}

function UpdateSpinnerIcon() {
  return (
    <svg className="dshUpdateSpinner" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.8" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

function UpdateRefreshIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3M13.2 2.5v2.8h-2.8" />
    </svg>
  )
}

function OmniMuxUpdateMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6.5 16L12 6l5.5 10h-3l-2.5-4.8L9.5 16h-3z" fill="currentColor" />
    </svg>
  )
}

export function NextUpdateSettings({ state, language, run }: { state: DesktopState; language: string; run(command: DesktopCommand): void }) {
  const update = state.updates
  const errorKey = update?.phase === 'error' && update.errorCode
    ? `${update.errorCode}:${update.errorDetail ?? ''}`
    : null
  const [expandedErrorKey, setExpandedErrorKey] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => enterSettingsUpdatesView(), [])
  const showErrorDetail = errorKey !== null && expandedErrorKey === errorKey
  if (!update) return null
  const zh = language.toLowerCase().startsWith('zh')
  const t = (cn: string, en: string) => zh ? cn : en
  const manual = manualUpdate(update, state.platform)
  const action = updateAction(update)
  const notes = (update.phase === 'available' || update.phase === 'ready') ? pickUpdateNotes(update, language) : []
  const meta = formatDownloadMeta(update)
  const statusTone = update.phase === 'error'
    ? 'error'
    : (update.phase === 'ready' || update.phase === 'current')
      ? 'success'
      : 'default'
  const dotTone = update.phase === 'error'
    ? 'error'
    : (update.phase === 'ready' || update.phase === 'current')
      ? 'success'
      : (update.phase === 'available' || update.phase === 'downloading' || update.phase === 'preparing' || update.phase === 'installing')
        ? 'available'
        : 'neutral'
  const spinning = update.phase === 'checking' || update.phase === 'preparing' || update.phase === 'installing'
  const showTransition = Boolean(
    update.version
    && update.version !== state.version
    && ['available', 'downloading', 'preparing', 'ready', 'installing'].includes(update.phase),
  )
  const cancellable = update.phase === 'downloading' || update.phase === 'preparing'
  const actionDisabled = state.busy || !action || (action !== 'check-updates' && !update.installable && !manual)
  const isPrimaryAction = !actionDisabled && (action === 'install-update' || action === 'download-update')
  const delayed = update.phase === 'current' ? update.delayedUpdate : undefined
  const showSecondaryRefresh = Boolean(delayed || action === 'download-update' || action === 'install-update' || update.phase === 'error')
  const hint = manual
    ? manualUpdateHint(language, update.portable)
    : !update.installable
      ? nonInstallableHint(update, language)
      : update.phase === 'ready'
        ? update.automaticInstallHeld
          ? t('检测到运行中任务，已暂缓自动重启，完成后可随时点击安装。', 'Active tasks are running. Auto-restart is paused until you are ready.')
          : t('安装时会重启应用并中断正在运行的任务，Profile 和会话会保留。', 'Installation restarts the app and interrupts running tasks. Profiles and sessions are retained.')
        : undefined
  const hasFooter = Boolean(hint || (errorKey !== null && update.errorCode))

  const activeMode: DesktopUpdateMode = update.updateMode ?? state.preferences.updateMode ?? 'notify'
  const activeDelay = update.updateDelayDays ?? state.preferences.updateDelayDays ?? 0
  const activeChannel: DesktopUpdateChannel = update.channel ?? state.preferences.updateChannel ?? 'stable'
  const delayOptions = UPDATE_DELAY_PRESET_DAYS.includes(activeDelay as (typeof UPDATE_DELAY_PRESET_DAYS)[number])
    ? [...UPDATE_DELAY_PRESET_DAYS]
    : [...UPDATE_DELAY_PRESET_DAYS, activeDelay].sort((a, b) => a - b)

  const modeDescription = {
    off: t('不执行后台检查，随时可手动检查', 'No background checks. Check manually anytime.'),
    notify: t('后台检查并在有新版本时提醒', 'Checks in background and notifies when ready.'),
    auto: t('自动下载更新并在空闲时重启安装', 'Downloads eligible updates and installs when idle.'),
  }[activeMode]

  const triggerCheck = (ignoreDelay = false): void => {
    setUpdateStartedInSettings(true)
    run({ type: 'check-updates', ...(ignoreDelay ? { ignoreDelay: true } : {}) })
  }

  const handleCopy = (): void => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return
    void navigator.clipboard.writeText(formatDiagnosticDetails(update)).then(() => {
      setCopied(true)
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => { setCopied(false) }, 1_800)
    }).catch(() => {})
  }

  const statusText = delayed
    ? t(`v${delayed.version} 暂缓至 ${formatDelayedDate(delayed.availableAt, language)}`, `v${delayed.version} held until ${formatDelayedDate(delayed.availableAt, language)}`)
    : updateLabel(update, language)

  return <section className="dshDesktopSettingsGroup" data-next-updates="">
    <div className="dshUpdateHeader">
      <div className="dshUpdateIdentity">
        <h3>{t('应用更新', 'App updates')}</h3>
        <span className="dshUpdateVersion">OmniMux v{state.version}</span>
        {update.environment === 'dev' && <span className="dshDesktopSettingsBadge dshUpdateBadgeWarn">Dev</span>}
        {update.channel === 'beta' && <span className="dshDesktopSettingsBadge dshUpdateBadgeBrand">Beta</span>}
      </div>
      <a
        className="dshUpdateNotesLink"
        href={releaseNotesUrl(update.version ?? state.version, update.releaseNotesUrl)}
        target="_blank"
        rel="noopener noreferrer"
      >
        {t('更新日志', 'Release notes')}
      </a>
    </div>

    <div className="dshUpdateCard" data-phase={update.phase} data-tone={statusTone}>
      <div className="dshUpdateCardTop">
        <div className="dshUpdateCardSummary">
          <div className="dshUpdateIdentityRow">
            <div className="dshUpdateAppIcon" aria-hidden="true">
              <OmniMuxUpdateMark />
            </div>
            <div className="dshUpdateIdentityCopy">
              <div className="dshUpdateHeadlineRow">
                {spinning
                  ? <UpdateSpinnerIcon />
                  : <span className="dshUpdateStatusDot" data-tone={dotTone} aria-hidden="true" />}
                <p className="dshUpdateStatusText" data-tone={statusTone} role={update.phase === 'error' ? 'alert' : 'status'}>
                  {statusText}
                </p>
                {update.mandatory === true && <span className="dshDesktopSettingsBadge dshUpdateBadgeWarn">{t('必需更新', 'Required')}</span>}
              </div>
              {(showTransition || meta) && (
                <div className="dshUpdateSubmeta">
                  {showTransition && <span className="dshUpdateTransition">{`v${state.version} → v${update.version}`}</span>}
                  {meta && <span className="dshUpdateMeta">{meta}</span>}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="dshUpdateCardAction">
          {showSecondaryRefresh && !cancellable && (
            <button
              type="button"
              className="dshUpdateIconButton"
              aria-label={t('重新检查更新', 'Re-check for updates')}
              disabled={state.busy || update.phase === 'checking' || update.phase === 'installing'}
              onClick={() => { triggerCheck(false) }}
            >
              <UpdateRefreshIcon />
            </button>
          )}
          {cancellable ? (
            <Button
              variant="outline"
              size="sm"
              className="dshDesktopSettingsButton"
              disabled={state.busy}
              onClick={() => { run({ type: 'cancel-update-download' }) }}
            >
              {t('取消', 'Cancel')}
            </Button>
          ) : delayed ? (
            <Button
              variant="outline"
              size="sm"
              className="dshDesktopSettingsButton"
              disabled={state.busy}
              onClick={() => { triggerCheck(true) }}
            >
              {t('跳过延迟', 'Skip delay')}
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              className={isPrimaryAction ? 'dshDesktopSettingsButton dshDesktopSettingsButtonPrimary' : 'dshDesktopSettingsButton'}
              disabled={actionDisabled}
              onClick={() => {
                if (!action) return
                if (action === 'check-updates') triggerCheck(false)
                else {
                  setUpdateStartedInSettings(true)
                  run({ type: action })
                }
              }}
            >
              {updatePrimaryButtonLabel(update, action, manual, language)}
            </Button>
          )}
        </div>
      </div>

      {update.phase === 'downloading' && (
        <progress
          className="dshUpdateProgress"
          aria-label={t('更新下载进度', 'Update download progress')}
          max={update.total ?? 1}
          value={update.total ? update.received ?? 0 : undefined}
        />
      )}

      {notes.length > 0 && (
        <ul className="dshUpdateNotes" data-next-update-notes="">
          {notes.map((line, index) => {
            const parts = splitUpdateNote(line)
            return (
              <li key={`${index}-${line}`}>
                {parts.title ? (
                  <>
                    <strong className="dshUpdateNoteTitle">{parts.title}</strong>
                    <span>{`${parts.separator}${parts.body}`}</span>
                  </>
                ) : parts.body}
              </li>
            )
          })}
        </ul>
      )}

      {hasFooter && (
        <div className="dshUpdateCardFooter">
          {hint && <p className="dshDesktopSettingsHint">{hint}</p>}
          {errorKey !== null && update.errorCode && (
            <div className="dshUpdateErrorBlock">
              <button
                type="button"
                className="dshUpdateErrorToggle"
                aria-expanded={showErrorDetail}
                onClick={() => { setExpandedErrorKey(prev => prev === errorKey ? null : errorKey) }}
              >
                {showErrorDetail ? t('隐藏诊断码', 'Hide error code') : t('查看诊断码', 'Show error code')}
              </button>
              {showErrorDetail && (
                <div className="dshUpdateDetailsBox">
                  <pre className="dshUpdateErrorDetail">{formatDiagnosticDetails(update)}</pre>
                  <button type="button" className="dshUpdateCopyBtn" onClick={handleCopy}>
                    {copied ? t('已复制', 'Copied') : t('复制', 'Copy')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>

    <div className="dshUpdateSettingsRow" data-next-update-mode="">
      <div className="dshUpdateRowCopy">
        <span className="dshUpdateRowLabel">{t('更新方式', 'Update behavior')}</span>
        <p className="dshUpdateRowDesc">{modeDescription}</p>
      </div>
      <div className="dshUpdateSegmented" role="radiogroup" aria-label={t('更新方式', 'Update behavior')}>
        {([
          { value: 'off', label: t('关闭', 'Off') },
          { value: 'notify', label: t('仅提醒', 'Check') },
          { value: 'auto', label: t('自动更新', 'Install') },
        ] as const).map(option => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={activeMode === option.value}
            disabled={state.safeMode || state.busy}
            onClick={() => {
              if (activeMode !== option.value) run({ type: 'set-update-mode', mode: option.value })
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>

    {activeMode !== 'off' && (
      <div className="dshUpdateSettingsRow" data-next-update-delay="">
        <div className="dshUpdateRowCopy">
          <span className="dshUpdateRowLabel">{t('更新延迟', 'Update delay')}</span>
          <p className="dshUpdateRowDesc">{t('新版本发布后等待指定天数再提醒', 'Days to wait before offering a new release.')}</p>
        </div>
        <DesktopSettingsSelect
          ariaLabel={t('更新延迟', 'Update delay')}
          value={String(activeDelay)}
          disabled={state.safeMode || state.busy}
          options={delayOptions.map(days => ({
            value: String(days),
            label: days === 0
              ? t('不延迟', 'No delay')
              : zh ? `${days} 天` : `${days} ${days === 1 ? 'day' : 'days'}`,
          }))}
          onChange={choice => {
            const parsed = Number(choice)
            if (Number.isInteger(parsed) && parsed !== activeDelay) {
              setUpdateStartedInSettings(true)
              run({ type: 'set-update-delay', days: parsed })
            }
          }}
        />
      </div>
    )}

    <div className="dshUpdateSettingsRow" data-next-update-channel="">
      <div className="dshUpdateRowCopy">
        <span className="dshUpdateRowLabel">{t('更新通道', 'Release channel')}</span>
        <p className="dshUpdateRowDesc">{t('切换后将重新检查对应通道版本', 'Checks the selected channel immediately after switching.')}</p>
      </div>
      <div className="dshUpdateSegmented" role="radiogroup" aria-label={t('更新通道', 'Release channel')}>
        {([
          { value: 'stable', label: t('稳定版', 'Stable') },
          { value: 'beta', label: t('测试版', 'Beta') },
        ] as const).map(option => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={activeChannel === option.value}
            disabled={state.safeMode || state.busy || update.phase === 'installing'}
            onClick={() => {
              if (activeChannel !== option.value) {
                setUpdateStartedInSettings(true)
                run({ type: 'set-update-channel', channel: option.value })
              }
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  </section>
}
