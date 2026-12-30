/** Non-intrusive sidebar update pill with popover, corner card stack host, and mandatory update modal. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Button, IconCloseOutlineRegular, useModalLayer } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DesktopCommand, DesktopState } from '../desktop-contract.ts'
import { OMNIMUX_DOWNLOAD_URL } from '../product-identity.ts'
import { manualUpdate, updateAction, updateLabel, type NextUpdateState } from '../update-state.ts'
import { useDesktopState } from './desktop-state.ts'
import type { NextSettingsAdapter } from './settings-adapter.ts'
import { UpdateCornerStackView, UpdateIconAlert, UpdateIconCheck, UpdateIconSpinner } from './update-card.tsx'
import {
  deriveSidebarPillModel,
  formatDiagnosticDetails,
  getUpdateUiSnapshot,
  setUpdateCardCollapsed,
  subscribeUpdateUi,
  syncFromDesktopUpdate,
  type SidebarPillModel,
} from './update-ui-store.ts'
import { pickUpdateNotes, updatePrimaryButtonLabel } from './updates.tsx'

let cancelPendingOpenSettings: (() => void) | null = null

/** Open the official Settings dialog and select the Desktop Settings section. */
export function openDesktopUpdateSettings(): void {
  if (typeof document === 'undefined' || !document.body) return
  cancelPendingOpenSettings?.()
  cancelPendingOpenSettings = null

  const selectDesktopTab = (): boolean => {
    const dialog = document.querySelector('[data-shortcut-modal="settings"]')
    if (!dialog) return false
    const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('nav button'))
    const desktopBtn = buttons.find(btn => /^(桌面设置|Desktop settings)$/u.test((btn.textContent ?? '').trim()))
    if (desktopBtn) {
      desktopBtn.click()
      return true
    }
    return false
  }
  if (selectDesktopTab()) return

  let menuOpened = false
  let settled = false
  let stop: ReturnType<typeof setTimeout> | undefined
  const observer = new MutationObserver(() => {
    if (settled) return
    if (selectDesktopTab()) {
      cleanup()
      return
    }
    if (menuOpened) {
      const entry = document.querySelector<HTMLButtonElement>('[role="menu"] button[role="menuitem"]')
      if (entry) {
        menuOpened = false
        entry.click()
      }
    }
  })

  const cleanup = (): void => {
    if (settled) return
    settled = true
    if (stop !== undefined) {
      clearTimeout(stop)
      stop = undefined
    }
    observer.disconnect()
    if (cancelPendingOpenSettings === cleanup) cancelPendingOpenSettings = null
  }

  cancelPendingOpenSettings = cleanup
  observer.observe(document.body, { childList: true, subtree: true })
  stop = setTimeout(cleanup, 4_000)

  const trigger = document.querySelector('[data-slot="settings.trigger"]')?.closest('button')
  if (trigger) {
    trigger.click()
  } else {
    const launcher = document.querySelector<HTMLButtonElement>('[data-slot="settings.launcher"] button')
    if (launcher) {
      menuOpened = true
      launcher.click()
    } else {
      cleanup()
    }
  }
}

export function shouldShowSidebarUpdatePill(update: NextUpdateState | undefined): boolean {
  if (!update) return false
  return (update.mandatory === true && update.phase !== 'current')
    || update.phase === 'available'
    || update.phase === 'downloading'
    || update.phase === 'preparing'
    || update.phase === 'ready'
}

function PillDownloadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.5v7.5m0 0-3-3m3 3 3-3M3 13h10" />
    </svg>
  )
}

function PillClockIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3.2l2.1 1.3" />
    </svg>
  )
}

function pillIcon(model: SidebarPillModel) {
  if (model.phase === 'updating') return <UpdateIconSpinner size={14} />
  if (model.phase === 'failed') return <UpdateIconAlert size={14} />
  if (model.kind === 'ready' || model.kind === 'ready-man') return <UpdateIconCheck size={14} />
  if (model.kind === 'wait') return <PillClockIcon />
  return <PillDownloadIcon />
}

export function SidebarUpdatePillView({
  state,
  language,
  wide = true,
  onOpen,
  onAction,
  onDismiss,
  onExpandCard,
}: {
  state: DesktopState | undefined
  language: string
  wide?: boolean
  onOpen(): void
  onAction?(kind: 'update' | 'restart' | 'retry'): void
  onDismiss?(version: string): void
  onExpandCard?(): void
}) {
  const ui = useSyncExternalStore(subscribeUpdateUi, getUpdateUiSnapshot, getUpdateUiSnapshot)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [popoverPos, setPopoverPos] = useState<{ left: number; bottom: number } | null>(null)
  const pillRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const update = state?.updates
  const model = deriveSidebarPillModel(update, ui, language, state?.platform ?? 'darwin')

  useEffect(() => {
    if (!popoverOpen || !wide) return
    const updatePosition = () => {
      const rect = pillRef.current?.getBoundingClientRect()
      if (!rect || typeof window === 'undefined') return
      setPopoverPos({
        left: Math.min(Math.max(8, Math.round(rect.left)), Math.max(8, window.innerWidth - 312)),
        bottom: Math.max(12, Math.round(window.innerHeight - rect.top + 6)),
      })
    }
    updatePosition()
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (pillRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      setPopoverOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setPopoverOpen(false)
      }
    }
    window.addEventListener('resize', updatePosition)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [popoverOpen, wide])

  if (!model || !update) return null
  const zh = language.toLowerCase().startsWith('zh')
  const t = (cn: string, en: string) => zh ? cn : en
  const versionTag = model.version ? `v${model.version}` : ''
  const accessible = model.title ?? (versionTag ? `${model.label} ${versionTag}` : model.label)
  const icon = pillIcon(model)

  if (!wide) {
    return (
      <button
        type="button"
        className="dshUpdatePill"
        data-next-update-pill=""
        data-phase={model.phase}
        data-compact="true"
        aria-label={accessible}
        title={accessible}
        onClick={() => {
          if (onExpandCard) onExpandCard()
          else setUpdateCardCollapsed(false)
          onOpen()
        }}
      >
        <span className="dshUpdateToneIcon" data-tone={model.phase === 'failed' ? 'error' : model.kind === 'ready' || model.kind === 'ready-man' ? 'success' : 'default'}>
          {icon}
        </span>
      </button>
    )
  }

  const popoverMeta = model.percent !== undefined ? `${model.percent}%` : versionTag
  const popover = popoverOpen && typeof document !== 'undefined' && document.body
    ? createPortal(
        <div
          ref={popoverRef}
          className="dshUpdatePopover"
          data-next-update-popover=""
          role="dialog"
          aria-label={t('更新状态', 'Updates')}
          style={popoverPos ? { left: `${popoverPos.left}px`, bottom: `${popoverPos.bottom}px` } : undefined}
        >
          <div className="dshUpdatePopoverMain">
            <span className="dshUpdateToneIcon" data-tone={model.phase === 'failed' ? 'error' : model.kind === 'ready' || model.kind === 'ready-man' ? 'success' : 'default'}>
              {icon}
            </span>
            <button
              type="button"
              className="dshUpdatePopoverTitleBtn"
              onClick={() => {
                setPopoverOpen(false)
                if (onExpandCard) onExpandCard()
                else setUpdateCardCollapsed(false)
              }}
            >
              OmniMux
            </button>
            {popoverMeta && <span className="dshUpdatePopoverVer">{popoverMeta}</span>}
            <button
              type="button"
              className="dshUpdatePillAction"
              onClick={() => {
                setPopoverOpen(false)
                if (model.action && onAction) onAction(model.action.kind)
                else if (onExpandCard) onExpandCard()
                else setUpdateCardCollapsed(false)
              }}
            >
              {model.action ? model.action.label : t('详情', 'Details')}
            </button>
          </div>
          <div className="dshUpdatePopoverFooter">
            <button
              type="button"
              className="dshUpdatePopoverLink"
              onClick={() => {
                setPopoverOpen(false)
                onOpen()
              }}
            >
              {t('设置', 'Settings')}
            </button>
            {model.canDismiss && model.dismissVersion && (
              <button
                type="button"
                className="dshUpdatePopoverLink"
                onClick={() => {
                  setPopoverOpen(false)
                  if (onDismiss) onDismiss(model.dismissVersion!)
                  setUpdateCardCollapsed(true)
                }}
              >
                {t('稍后', 'Later')}
              </button>
            )}
          </div>
        </div>,
        document.body,
      )
    : null

  return (
    <>
      <div
        ref={pillRef}
        className="dshUpdatePill"
        data-next-update-pill=""
        data-phase={model.phase}
      >
        <button
          type="button"
          className="dshUpdatePillTrigger"
          aria-label={accessible}
          title={accessible}
          aria-expanded={popoverOpen}
          onClick={() => {
            if (typeof document !== 'undefined' && document.body) {
              setPopoverOpen(open => !open)
            } else {
              onOpen()
            }
          }}
        >
          <span className="dshUpdateToneIcon" data-tone={model.phase === 'failed' ? 'error' : model.kind === 'ready' || model.kind === 'ready-man' ? 'success' : 'default'}>
            {icon}
          </span>
          <span className="dshUpdatePillText">{model.label}</span>
        </button>
        {model.action && (
          <button
            type="button"
            className="dshUpdatePillAction"
            disabled={state?.busy}
            onClick={() => {
              if (onAction) onAction(model.action!.kind)
              else onOpen()
            }}
          >
            {model.action.label}
          </button>
        )}
      </div>
      {popover}
    </>
  )
}

export function SidebarUpdatePill({ adapter, language, wide = true }: { adapter: NextSettingsAdapter; language: string; wide?: boolean }) {
  const state = useSyncExternalStore(adapter.subscribe, adapter.getSnapshot, adapter.getSnapshot)
  const run = (command: DesktopCommand): void => {
    void adapter.command(command).catch(() => {})
  }
  return (
    <SidebarUpdatePillView
      state={state}
      language={language}
      wide={wide}
      onOpen={openDesktopUpdateSettings}
      onExpandCard={() => { setUpdateCardCollapsed(false) }}
      onDismiss={version => { run({ type: 'dismiss-update', version }) }}
      onAction={kind => {
        if (kind === 'update') run({ type: 'download-update' })
        else if (kind === 'restart') run({ type: 'install-update' })
        else {
          const action = state?.updates ? updateAction(state.updates) : 'check-updates'
          run({ type: action ?? 'check-updates' })
        }
      }}
    />
  )
}

export function UpdateShellOverlayView({
  state,
  language,
  run,
  onStartFromCard,
}: {
  state: DesktopState | undefined
  language: string
  run(command: DesktopCommand): void
  onStartFromCard?(): void
}) {
  const ui = useSyncExternalStore(subscribeUpdateUi, getUpdateUiSnapshot, getUpdateUiSnapshot)
  const cardRef = useRef<HTMLDivElement>(null)
  const update = state?.updates
  const showMandatory = Boolean(state && update && update.mandatory === true && update.phase !== 'current')
  const errorKey = update?.phase === 'error' && update.errorCode
    ? `${update.errorCode}:${update.errorDetail ?? ''}`
    : null
  const [expandedErrorKey, setExpandedErrorKey] = useState<string | null>(null)
  const showErrorDetail = errorKey !== null && expandedErrorKey === errorKey

  useModalLayer(cardRef, showMandatory, () => {})

  if (!state || !update) return null
  if (!showMandatory) {
    return (
      <UpdateCornerStackView
        state={state}
        ui={ui}
        language={language}
        run={run}
        onStartFromCard={onStartFromCard}
      />
    )
  }

  const zh = language.toLowerCase().startsWith('zh')
  const t = (cn: string, en: string) => zh ? cn : en
  const manual = manualUpdate(update, state.platform)
  const action = updateAction(update)
  const notes = pickUpdateNotes(update, language)
  const cancellable = update.phase === 'downloading' || update.phase === 'preparing'
  const actionDisabled = state.busy || !action || (action !== 'check-updates' && !update.installable && !manual)
  const targetVer = update.version ? `v${update.version}` : ''
  const reason = update.minSupportedVersion
    ? t(
        `当前版本 v${state.version} 低于最低支持版本 v${update.minSupportedVersion}，请更新后继续使用。`,
        `Version v${state.version} is below the minimum supported version v${update.minSupportedVersion}. Update to continue.`,
      )
    : t('此版本包含关键更新，请更新后继续使用。', 'This release includes required updates. Update to continue.')

  const mandatoryBackdrop = (
    <div className="dshMandatoryBackdrop" data-next-mandatory-update="">
      <div
        ref={cardRef}
        tabIndex={-1}
        className="dshMandatoryCard"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dsh-mandatory-update-title"
      >
        <div className="dshUpdateHeader">
          <h4 id="dsh-mandatory-update-title">
            {targetVer ? t(`需要更新至 ${targetVer}`, `Update required: ${targetVer}`) : t('需要更新应用', 'Update required')}
          </h4>
        </div>
        <p className="dshDesktopSettingsHint">{reason}</p>
        <p
          className="dshUpdateStatusText"
          data-tone={update.phase === 'error' ? 'error' : update.phase === 'ready' ? 'success' : 'default'}
          role={update.phase === 'error' ? 'alert' : 'status'}
        >
          {updateLabel(update, language)}
        </p>

        {update.phase === 'downloading' && (
          <progress
            className="dshUpdateProgress"
            aria-label={t('更新下载进度', 'Update download progress')}
            max={update.total ?? 1}
            value={update.total ? update.received ?? 0 : undefined}
          />
        )}

        {notes.length > 0 && (
          <ul className="dshUpdateNotes">
            {notes.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
          </ul>
        )}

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
              <pre className="dshUpdateErrorDetail">{formatDiagnosticDetails(update)}</pre>
            )}
          </div>
        )}

        <div className="dshMandatoryActions">
          <a
            className="dshDesktopSettingsButton"
            href={OMNIMUX_DOWNLOAD_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-modal-autofocus={actionDisabled && !cancellable ? '' : undefined}
          >
            {t('官网手动下载', 'Manual download')}
          </a>
          {cancellable ? (
            <Button
              variant="outline"
              size="sm"
              className="dshDesktopSettingsButton"
              disabled={state.busy}
              data-modal-autofocus=""
              onClick={() => { run({ type: 'cancel-update-download' }) }}
            >
              {t('取消', 'Cancel')}
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              className={actionDisabled ? 'dshDesktopSettingsButton' : 'dshDesktopSettingsButton dshDesktopSettingsButtonPrimary'}
              disabled={actionDisabled}
              data-modal-autofocus={actionDisabled ? undefined : ''}
              onClick={() => { if (action) run({ type: action }) }}
            >
              {updatePrimaryButtonLabel(update, action, manual, language)}
            </Button>
          )}
        </div>
      </div>
    </div>
  )

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(mandatoryBackdrop, document.body)
  }
  return mandatoryBackdrop
}

export function UpdateShellOverlay({ adapter, language }: { adapter: NextSettingsAdapter; language: string }) {
  const state = useDesktopState(adapter)
  const startedFromCardRef = useRef(false)
  const update = state?.updates

  useEffect(() => {
    syncFromDesktopUpdate(update)
  }, [update])

  useEffect(() => {
    if (!update) return
    if (update.phase === 'ready' && startedFromCardRef.current) {
      startedFromCardRef.current = false
      if (!update.automaticDownload && update.mandatory !== true && !state?.busy) {
        void adapter.command({ type: 'install-update' }).catch(() => {})
      }
    } else if (update.phase === 'error' || update.phase === 'current' || update.phase === 'idle') {
      startedFromCardRef.current = false
    }
  }, [adapter, state?.busy, update])

  const run = (command: DesktopCommand): void => {
    void adapter.command(command).catch(() => {})
  }
  return (
    <UpdateShellOverlayView
      state={state}
      language={language}
      run={run}
      onStartFromCard={() => { startedFromCardRef.current = true }}
    />
  )
}
