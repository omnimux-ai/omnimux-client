/** Floating bottom-right corner update card stack aligned with Orca's non-intrusive update UX. */

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DesktopCommand, DesktopState } from '../desktop-contract.ts'
import { OMNIMUX_DOWNLOAD_URL } from '../product-identity.ts'
import { formatArtifactSize, manualUpdate, manualUpdateHint, releaseNotesUrl, updateAction, updateLabel, type NextUpdateState } from '../update-state.ts'
import {
  formatDelayedDate,
  formatDiagnosticDetails,
  setCurrentAutoDismissed,
  setUpdateCardCollapsed,
  shouldShowUpdateCard,
  type UpdateUiState,
} from './update-ui-store.ts'
import { pickUpdateNotes, splitUpdateNote } from './updates.tsx'

export function UpdateIconSpinner({ size = 14 }: { size?: number }) {
  return (
    <svg className="dshUpdateSpinner" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.8" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

export function UpdateIconCheck({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 8.5l3.2 3.2L13 4.8" />
    </svg>
  )
}

export function UpdateIconAlert({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.2L1.8 13h12.4L8 2.2zM8 6.2v3.3M8 11.4h.01" />
    </svg>
  )
}

export function UpdateIconMinimize({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M3.5 8h9" />
    </svg>
  )
}

function errorGuidanceText(update: NextUpdateState, zh: boolean): string {
  const t = (cn: string, en: string) => zh ? cn : en
  switch (update.errorCode) {
    case 'APP_TRANSLOCATED':
      return t('请将 OmniMux 移至应用程序目录后重新打开，即可启用应用内更新。', 'Move OmniMux to Applications and reopen it to enable in-app updates.')
    case 'INSUFFICIENT_SPACE':
      return t('请清理部分磁盘空间后重试，当前版本不受影响。', 'Free up disk space and retry. Your current version stays usable.')
    case 'UNSUPPORTED_OS':
      return t('当前系统版本低于新版本要求，可继续使用当前版本。', 'Your OS version is below the requirement for this release. Your current version remains usable.')
    case 'PERMISSION_DENIED':
      return t('缺少安装目录写入权限，请使用管理员账户或前往官网手动覆盖安装。', 'Write permission is missing for the install folder. Retry as admin or install manually.')
    case 'SIGNATURE_INVALID':
      return t('已阻止未通过签名校验的更新，请前往官方发布页核查并下载。', 'Unsigned or mismatched update blocked for safety. Check the official releases page.')
    case 'ACTIVE_TASKS_BLOCKED':
      return t('等待当前运行中的任务结束后即可重试安装，已下载文件会保留。', 'Wait for running tasks to finish, then retry. Your downloaded update is kept ready.')
    default:
      return t('当前版本仍可继续使用，可重试或手动下载。', 'Your current version stays usable. Retry or download manually.')
  }
}

export interface UpdateCornerStackViewProps {
  state: DesktopState
  ui: Pick<UpdateUiState, 'collapsed' | 'userInitiatedCycle' | 'autoDismissedCurrent'>
    & Partial<Pick<UpdateUiState, 'settingsViewOpen' | 'settingsRun'>>
  language: string
  run(command: DesktopCommand): void
  onStartFromCard?(): void
  onDismissCard?(): void
  onMinimizeCard?(): void
}

export function UpdateCornerStackView({
  state,
  ui,
  language,
  run,
  onStartFromCard,
  onDismissCard,
  onMinimizeCard,
}: UpdateCornerStackViewProps) {
  const update = state.updates
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [exiting, setExiting] = useState(false)
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showCard = Boolean(update && shouldShowUpdateCard(update, ui))
  const showPostNotice = Boolean(update && !state.safeMode && !ui.settingsViewOpen && update.justUpdatedFrom && update.mandatory !== true)
  const isUserCurrent = Boolean(update && update.phase === 'current' && (update.userInitiated === true || ui.userInitiatedCycle))

  useEffect(() => {
    if (!isUserCurrent || !showCard) return
    const timer = setTimeout(() => { setCurrentAutoDismissed(true) }, 3_000)
    return () => { clearTimeout(timer) }
  }, [isUserCurrent, showCard])

  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) clearTimeout(exitTimerRef.current)
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current)
    }
  }, [])

  if (!update || (!showCard && !showPostNotice)) return null
  const zh = language.toLowerCase().startsWith('zh')
  const t = (cn: string, en: string) => zh ? cn : en
  const manual = manualUpdate(update, state.platform)
  const action = updateAction(update)

  const triggerExit = (callback: () => void): void => {
    const prefersReduced = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (prefersReduced) {
      callback()
      return
    }
    setExiting(true)
    if (exitTimerRef.current !== null) clearTimeout(exitTimerRef.current)
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null
      setExiting(false)
      callback()
    }, 150)
  }

  const dismiss = (): void => {
    triggerExit(() => {
      if (onDismissCard) {
        onDismissCard()
      } else if (update.phase === 'current') {
        setCurrentAutoDismissed(true)
      } else {
        run({ type: 'dismiss-update', version: update.version })
      }
    })
  }

  const minimize = (): void => {
    triggerExit(() => {
      if (onMinimizeCard) onMinimizeCard()
      else setUpdateCardCollapsed(true)
    })
  }

  const handleCopyDetails = (text: string): void => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => { setCopied(false) }, 1_800)
    }).catch(() => {})
  }

  const handleKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    if (['downloading', 'preparing', 'ready', 'error'].includes(update.phase)) minimize()
    else dismiss()
  }

  const showReassurance = showCard
    && update.installable
    && !manual
    && update.reassuranceSeen !== true
    && (update.phase === 'available' || update.phase === 'downloading')

  const cardClass = exiting ? 'dshUpdateFloatingCard dshUpdateCardExiting' : 'dshUpdateFloatingCard'
  const notesHref = releaseNotesUrl(update.version ?? state.version, update.releaseNotesUrl)

  let cardContent: React.ReactNode = null
  if (showCard) {
    if (update.phase === 'checking') {
      cardContent = (
        <div className={`${cardClass} dshUpdateFloatCompact`} role="status" aria-live="polite" data-next-update-card="checking">
          <UpdateIconSpinner />
          <span className="dshUpdateFloatCompactText">{t('正在检查更新', 'Checking for updates')}</span>
          <button type="button" className="dshUpdateFloatClose" aria-label={t('关闭', 'Dismiss')} onClick={dismiss}>
            <IconCloseOutlineRegular size={14} />
          </button>
        </div>
      )
    } else if (update.phase === 'current') {
      const currentText = update.delayedUpdate
        ? t(
            `v${update.delayedUpdate.version} 暂缓至 ${formatDelayedDate(update.delayedUpdate.availableAt, language)}`,
            `v${update.delayedUpdate.version} held until ${formatDelayedDate(update.delayedUpdate.availableAt, language)}`,
          )
        : t('已是最新版本', 'You are on the latest version')
      cardContent = (
        <div className={`${cardClass} dshUpdateFloatCompact`} role="status" aria-live="polite" data-next-update-card="current">
          <span className="dshUpdateToneIcon" data-tone="success"><UpdateIconCheck /></span>
          <span className="dshUpdateFloatCompactText">{currentText}</span>
          <button type="button" className="dshUpdateFloatClose" aria-label={t('关闭', 'Dismiss')} onClick={dismiss}>
            <IconCloseOutlineRegular size={14} />
          </button>
        </div>
      )
    } else if (update.phase === 'available') {
      const sizeLabel = formatArtifactSize(update.artifactSize)
      const bodyText = sizeLabel
        ? t(`OmniMux v${update.version} 已发布 ${sizeLabel}`, `OmniMux v${update.version} is ready (${sizeLabel})`)
        : t(`OmniMux v${update.version} 已发布`, `OmniMux v${update.version} is available.`)
      const highlights = pickUpdateNotes(update, language).slice(0, 3)
      cardContent = (
        <div
          className={cardClass}
          role="complementary"
          aria-label={t('发现新版本', 'Update available')}
          aria-live="polite"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          data-next-update-card="available"
        >
          <button type="button" className="dshUpdateFloatClose" aria-label={t('关闭更新提示', 'Dismiss update')} onClick={dismiss}>
            <IconCloseOutlineRegular size={14} />
          </button>
          <div className="dshUpdateFloatCopy">
            <h4 className="dshUpdateFloatTitle">{t('发现新版本', 'Update available')}</h4>
            <p className="dshUpdateFloatBody">{bodyText}</p>
          </div>
          {highlights.length > 0 && (
            <ul className="dshUpdateNotes">
              {highlights.map((line, index) => {
                const parsed = splitUpdateNote(line)
                return (
                  <li key={`${index}:${line}`}>
                    {parsed.title ? (
                      <>
                        <strong className="dshUpdateNoteTitle">{parsed.title}</strong>
                        <span>{`${parsed.separator ?? ''}${parsed.body}`}</span>
                      </>
                    ) : parsed.body}
                  </li>
                )
              })}
            </ul>
          )}
          {manual && <p className="dshUpdateErrorExplainer">{manualUpdateHint(language, update.portable)}</p>}
          <a className="dshUpdateInlineLink dshUpdateSelfStart" href={notesHref} target="_blank" rel="noopener noreferrer">
            {t('查看更新日志', 'Release notes')}
          </a>
          <Button
            variant="outline"
            size="sm"
            className="dshDesktopSettingsButton dshDesktopSettingsButtonPrimary dshUpdateFullWidth"
            disabled={state.busy || (!update.installable && !manual)}
            onClick={() => {
              if (!manual) {
                onStartFromCard?.()
                if (update.reassuranceSeen !== true) run({ type: 'mark-update-reassurance-seen' })
              }
              run({ type: 'download-update' })
            }}
          >
            {manual ? t('前往下载', 'Open download page') : t('立即更新', 'Update')}
          </Button>
        </div>
      )
    } else if (update.phase === 'downloading') {
      const percent = update.total ? Math.min(100, Math.floor(((update.received ?? 0) / update.total) * 100)) : undefined
      const receivedMb = Math.floor((update.received ?? 0) / (1024 * 1024))
      const totalLabel = formatArtifactSize(update.total)
      const meta = percent !== undefined
        ? `${percent}%${totalLabel ? ` (${receivedMb} MB / ${totalLabel})` : ''}`
        : `${receivedMb} MB`
      cardContent = (
        <div
          className={cardClass}
          role="complementary"
          aria-label={t('正在下载更新', 'Downloading update')}
          aria-live="polite"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          data-next-update-card="downloading"
        >
          <button type="button" className="dshUpdateFloatClose" aria-label={t('最小化到侧栏', 'Minimize to sidebar')} onClick={minimize}>
            <UpdateIconMinimize />
          </button>
          <div className="dshUpdateFloatCopy">
            <h4 className="dshUpdateFloatTitle">{t('正在下载更新', 'Downloading update')}</h4>
            <p className="dshUpdateFloatBody">{t(`OmniMux v${update.version} 正在下载`, `Downloading OmniMux v${update.version}`)}</p>
          </div>
          <progress
            className="dshUpdateProgress"
            aria-label={t('更新下载进度', 'Update download progress')}
            max={update.total ?? 1}
            value={update.total ? update.received ?? 0 : undefined}
          />
          <div className="dshUpdateFloatMetaRow">
            <span className="dshUpdateMeta">{meta}</span>
            <button type="button" className="dshUpdateInlineLink" disabled={state.busy} onClick={() => { run({ type: 'cancel-update-download' }) }}>
              {t('取消', 'Cancel')}
            </button>
          </div>
        </div>
      )
    } else if (update.phase === 'preparing') {
      cardContent = (
        <div
          className={cardClass}
          role="complementary"
          aria-label={t('正在准备更新', 'Preparing update')}
          aria-busy="true"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          data-next-update-card="preparing"
        >
          <button type="button" className="dshUpdateFloatClose" aria-label={t('最小化到侧栏', 'Minimize to sidebar')} onClick={minimize}>
            <UpdateIconMinimize />
          </button>
          <div className="dshUpdateFloatHeader">
            <div className="dshUpdateErrorIconBox"><UpdateIconSpinner /></div>
            <div className="dshUpdateFloatCopy">
              <h4 className="dshUpdateFloatTitle">{t('正在准备安装', 'Preparing update')}</h4>
              <p className="dshUpdateFloatBody">{t('正在校验安装包签名与完整性', 'Verifying installer integrity and signature.')}</p>
            </div>
          </div>
        </div>
      )
    } else if (update.phase === 'ready') {
      cardContent = (
        <div
          className={cardClass}
          role="complementary"
          aria-label={t('准备就绪', 'Ready to install')}
          aria-live="polite"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          data-next-update-card="ready"
        >
          <button type="button" className="dshUpdateFloatClose" aria-label={t('最小化到侧栏', 'Minimize to sidebar')} onClick={minimize}>
            <UpdateIconMinimize />
          </button>
          <div className="dshUpdateFloatCopy">
            <h4 className="dshUpdateFloatTitle">{t('准备就绪', 'Ready to install')}</h4>
            <p className="dshUpdateFloatBody">
              {t(`v${update.version} 已下载完成，重启即可安装。`, `v${update.version} is downloaded. Restart when ready.`)}
            </p>
          </div>
          {update.automaticInstallHeld === true && (
            <p className="dshUpdateErrorExplainer">
              {t('检测到运行中任务，已暂缓自动重启，完成后可随时点击安装。', 'Active tasks are running. Auto-restart is paused until you are ready.')}
            </p>
          )}
          <Button
            variant="outline"
            size="sm"
            className="dshDesktopSettingsButton dshDesktopSettingsButtonPrimary dshUpdateFullWidth"
            disabled={state.busy}
            onClick={() => { run({ type: 'install-update' }) }}
          >
            {t('重启并安装', 'Restart to update')}
          </Button>
        </div>
      )
    } else if (update.phase === 'installing') {
      cardContent = (
        <div className={cardClass} role="status" aria-busy="true" data-next-update-card="installing">
          <div className="dshUpdateFloatHeader">
            <div className="dshUpdateErrorIconBox"><UpdateIconSpinner /></div>
            <div className="dshUpdateFloatCopy">
              <h4 className="dshUpdateFloatTitle">{t('正在安装更新', 'Installing update')}</h4>
              <p className="dshUpdateFloatBody">{t('应用即将重启以完成安装', 'OmniMux will restart automatically.')}</p>
            </div>
          </div>
        </div>
      )
    } else if (update.phase === 'error') {
      const details = formatDiagnosticDetails(update)
      const retryable = update.retryable !== false && update.error !== 'development' && update.error !== 'unsupported'
      const retryAction = action === 'install-update' ? 'install-update' : action === 'download-update' ? 'download-update' : 'check-updates'
      cardContent = (
        <div
          className={cardClass}
          role="complementary"
          aria-label={t('更新未完成', 'Update error')}
          aria-live="polite"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          data-next-update-card="error"
        >
          <button type="button" className="dshUpdateFloatClose" aria-label={t('最小化到侧栏', 'Minimize to sidebar')} onClick={minimize}>
            <UpdateIconMinimize />
          </button>
          <div className="dshUpdateFloatHeader">
            <div className="dshUpdateErrorIconBox" data-tone="error"><UpdateIconAlert /></div>
            <div className="dshUpdateFloatCopy">
              <h4 className="dshUpdateFloatTitle">{t('更新未完成', 'Update failed')}</h4>
              <p className="dshUpdateFloatBody" role="alert">{updateLabel(update, language)}</p>
            </div>
          </div>
          <p className="dshUpdateErrorExplainer">{errorGuidanceText(update, zh)}</p>
          {details && (
            <div className="dshUpdateErrorBlock">
              <button
                type="button"
                className="dshUpdateInlineLink dshUpdateSelfStart"
                aria-expanded={detailsOpen}
                onClick={() => { setDetailsOpen(open => !open) }}
              >
                {detailsOpen ? t('隐藏详情', 'Hide details') : t('查看详情', 'Show details')}
              </button>
              {detailsOpen && (
                <div className="dshUpdateDetailsBox">
                  <pre className="dshUpdateErrorDetail">{details}</pre>
                  <button type="button" className="dshUpdateCopyBtn" onClick={() => { handleCopyDetails(details) }}>
                    {copied ? t('已复制', 'Copied') : t('复制', 'Copy')}
                  </button>
                </div>
              )}
            </div>
          )}
          <div className="dshUpdateFloatActions">
            {retryable && (
              <Button
                variant="outline"
                size="sm"
                className="dshDesktopSettingsButton dshDesktopSettingsButtonPrimary"
                disabled={state.busy}
                onClick={() => { run({ type: retryAction }) }}
              >
                {t('重试', 'Retry')}
              </Button>
            )}
            <a
              className="dshDesktopSettingsButton"
              href={OMNIMUX_DOWNLOAD_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('手动下载', 'Manual download')}
            </a>
          </div>
        </div>
      )
    }
  }

  const postNotesHref = releaseNotesUrl(
    state.version,
    update.version === state.version ? update.releaseNotesUrl : undefined,
  )

  const postNotice = showPostNotice ? (
    <aside
      className="dshPostUpdateNotice"
      data-next-post-update-notice=""
      role="status"
      aria-label={t('应用已更新', 'App updated')}
    >
      <div className="dshPostUpdateCopy">
        <span className="dshUpdateToneIcon" data-tone="success"><UpdateIconCheck /></span>
        <span>{t(`已更新至 OmniMux v${state.version}`, `Updated to OmniMux v${state.version}`)}</span>
      </div>
      <div className="dshPostUpdateActions">
        <a
          className="dshDesktopSettingsButton"
          href={postNotesHref}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t('更新日志', 'Release notes')}
        </a>
        <button
          type="button"
          className="dshUpdateNoticeDismiss"
          aria-label={t('关闭更新提示', 'Dismiss update notice')}
          onClick={() => { run({ type: 'dismiss-post-update-notice' }) }}
        >
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
    </aside>
  ) : null

  const reassuranceTip = showReassurance ? (
    <div className="dshUpdateReassuranceCard" role="note" data-next-update-reassurance="">
      <button
        type="button"
        className="dshUpdateFloatClose"
        aria-label={t('关闭提示', 'Dismiss tip')}
        onClick={() => { run({ type: 'mark-update-reassurance-seen' }) }}
      >
        <IconCloseOutlineRegular size={14} />
      </button>
      <span>{t('更新完成后 Profile 和已保存会话都会保留。', 'Your Profiles and saved sessions are preserved during updates.')}</span>
    </div>
  ) : null

  const stack = (
    <div className="dshUpdateCornerStack" data-next-update-stack="">
      {cardContent}
      {reassuranceTip}
      {postNotice}
    </div>
  )

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(stack, document.body)
  }
  return stack
}
