import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Badge, Button, IconButton, IconCloseOutline16, InputField, Tabs, createPortalSafe } from 'dsh-ui-kit/controls'
import { containsNode, focusFirstFocusable, isImeComposing, trapDialogFocus } from './a11y-helpers.js'
import { errorKey } from './commands.jsx'
import { pauseReasonLabelKey, resolveApprovalReason } from './store.js'

function computeAttentionPopoverPos(triggerEl, popoverEl) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const width = Math.min(404, Math.max(260, vw - 16))
  const rect = triggerEl?.getBoundingClientRect?.()
  const hasTrigger = rect && (rect.width > 0 || rect.height > 0)
  const popRect = popoverEl?.getBoundingClientRect?.()
  const measuredHeight = popRect?.height > 0 ? Math.min(popRect.height, vh - 16) : Math.min(520, vh - 16)

  const anchorLeft = hasTrigger ? rect.left : 16
  const left = vw <= 480
    ? 8
    : Math.max(8, Math.min(anchorLeft, vw - width - 8))

  let top = hasTrigger ? rect.bottom + 6 : 56
  if (top + measuredHeight > vh - 8) {
    const aboveTop = hasTrigger ? rect.top - measuredHeight - 6 : 8
    if (hasTrigger && aboveTop >= 8) {
      top = aboveTop
    } else {
      top = Math.max(8, vh - measuredHeight - 8)
    }
  }
  const maxHeight = Math.max(180, vh - top - 8)
  return { top, left, width, maxHeight }
}

/**
 * Shared inline approval rejection editor with quick-pick chips and optional reason input.
 */
export function ApprovalRejectEditor({ t, disabled = false, loading = false, onConfirm, onCancel }) {
  const [reason, setReason] = useState('')
  const inputRef = useRef(null)
  const presets = [t('rejectPresetScope'), t('rejectPresetPlan')]

  useEffect(() => {
    inputRef.current?.focus?.()
  }, [])

  function handlePresetClick(label) {
    setReason(prev => (prev === label ? '' : label))
  }

  return (
    <div
      className="omx-reject-editor"
      onKeyDown={event => {
        if (event.key === 'Escape' && !isImeComposing(event)) {
          event.preventDefault()
          event.stopPropagation()
          onCancel?.()
        }
      }}
    >
      <div className="omx-reject-chips">
        {presets.map(label => (
          <Button
            key={label}
            size="xs"
            variant={reason === label ? 'secondary' : 'outline'}
            className="omx-reject-chip"
            aria-pressed={reason === label}
            disabled={disabled || loading}
            onClick={() => handlePresetClick(label)}
          >
            {label}
          </Button>
        ))}
      </div>
      <InputField
        ref={inputRef}
        aria-label={t('rejectReasonPlaceholder')}
        placeholder={t('rejectReasonPlaceholder')}
        value={reason}
        maxLength={500}
        disabled={disabled || loading}
        onChange={event => setReason(event.target.value)}
        onKeyDown={event => {
          if (isImeComposing(event)) return
          if (event.key === 'Enter') {
            event.preventDefault()
            if (!disabled && !loading) onConfirm?.(reason.trim())
          }
        }}
      />
      <div className="omx-task-actions">
        <Button
          size="xs"
          variant="danger"
          disabled={disabled || loading}
          loading={loading}
          onClick={() => onConfirm?.(reason.trim())}
        >
          {t('confirmReject')}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={loading}
          onClick={() => onCancel?.()}
        >
          {t('cancel')}
        </Button>
      </div>
    </div>
  )
}

/**
 * Portaled cross-Bot attention inbox popover aggregating pending approvals and paused/verification works.
 */
const ATTENTION_FILTERS = new Set(['all', 'approval', 'paused'])
let persistedAttentionFilter = 'all'

export function resetAttentionInboxFilterForTest() {
  persistedAttentionFilter = 'all'
}

export function AttentionInbox({
  open,
  onClose,
  triggerRef,
  items = [],
  botsById,
  readOnly = false,
  botsClient,
  openSession,
  openRoom,
  t,
}) {
  const [filter, setFilter] = useState(() => persistedAttentionFilter)
  const selectFilter = next => {
    const valid = ATTENTION_FILTERS.has(next) ? next : 'all'
    persistedAttentionFilter = valid
    setFilter(valid)
  }
  const [rejectingKey, setRejectingKey] = useState(null)
  const [busyKey, setBusyKey] = useState()
  const [actionError, setActionError] = useState()
  const [popoverPos, setPopoverPos] = useState({ top: 56, left: 16, width: 392, maxHeight: 520 })

  const popoverRef = useRef(null)
  const rejectTriggerRefs = useRef(new Map())
  const mountedRef = useRef(true)
  const inFlightRef = useRef(null)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (!open) {
      setRejectingKey(null)
      setBusyKey(undefined)
      setActionError(undefined)
    }
  }, [open])

  useEffect(() => {
    if (rejectingKey && !items.some(item => item.key === rejectingKey)) {
      setRejectingKey(null)
    }
  }, [items, rejectingKey])

  const filteredItems = filter === 'all'
    ? items
    : items.filter(item => item.kind === filter)

  useLayoutEffect(() => {
    if (!open) return undefined
    const updatePos = () => {
      setPopoverPos(computeAttentionPopoverPos(triggerRef?.current, popoverRef.current))
    }
    updatePos()
    window.addEventListener('resize', updatePos)
    return () => window.removeEventListener('resize', updatePos)
  }, [open, triggerRef, filteredItems.length, rejectingKey, actionError])

  useEffect(() => {
    if (!open) return undefined
    focusFirstFocusable(popoverRef.current)
    return undefined
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = event => {
      if (event.key === 'Tab') {
        trapDialogFocus(popoverRef.current, event)
        return
      }
      if (event.key !== 'Escape' || isImeComposing(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (rejectingKey !== null) {
        const prevKey = rejectingKey
        setRejectingKey(null)
        const target = rejectTriggerRefs.current.get(prevKey)
        target?.focus?.()
        return
      }
      onClose?.()
      if (triggerRef?.current) triggerRef.current.focus?.()
      else document.querySelector?.('.omx-bot-group')?.focus?.()
    }
    const onPointerDown = event => {
      const target = event?.target
      if (containsNode(popoverRef.current, target) || containsNode(triggerRef?.current, target)) return
      onClose?.()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open, onClose, triggerRef, rejectingKey])

  if (!open) return null

  const activeLang = typeof document !== 'undefined' ? document.documentElement?.lang : ''
  const approvalsCount = items.filter(item => item.kind === 'approval').length
  const pausedCount = items.filter(item => item.kind === 'paused').length
  const filterTabs = [
    { id: 'all', label: t('attentionFilterAll'), count: items.length },
    { id: 'approval', label: t('attentionFilterApprovals'), count: approvalsCount },
    { id: 'paused', label: t('attentionFilterVerify'), count: pausedCount },
  ]

  async function runGuarded(key, fn) {
    if (inFlightRef.current !== null || busyKey !== undefined) return undefined
    const callToken = {}
    inFlightRef.current = callToken
    setBusyKey(key)
    setActionError(undefined)
    try {
      return await fn()
    } catch (cause) {
      console.debug?.('omnimux-bots: attention inbox action failed', cause?.code ?? cause?.message)
      if (mountedRef.current) setActionError(cause?.code ?? 'internal')
      return undefined
    } finally {
      if (inFlightRef.current === callToken) inFlightRef.current = null
      if (mountedRef.current) setBusyKey(undefined)
    }
  }

  function handleNavigate(item) {
    if (item.roomId && typeof openRoom === 'function') {
      onClose?.()
      openRoom(item.roomId)
      return
    }
    const botSession = item.botId ? botsById?.get?.(item.botId)?.sessionId : undefined
    const targetSession = item.sessionId || botSession
    if (targetSession && typeof openSession === 'function') {
      onClose?.()
      openSession(targetSession)
    }
  }

  const popoverStyle = {
    '--omnimux-bots-popover-top': `${popoverPos.top}px`,
    '--omnimux-bots-popover-left': `${popoverPos.left}px`,
    '--omnimux-bots-popover-width': `${popoverPos.width}px`,
    '--omnimux-bots-popover-max-height': `${popoverPos.maxHeight}px`,
  }

  return createPortalSafe(
    <div
      ref={popoverRef}
      className="omx-attention-popover"
      role="dialog"
      aria-label={t('attentionTitle')}
      style={popoverStyle}
    >
      <div className="omx-task-popover-head">
        <div className="omx-task-meta">
          <span className="omx-task-popover-title">{t('attentionTitle')}</span>
          <Badge size="sm" variant="warning" count={items.length} />
          {readOnly && <Badge size="sm" variant="neutral">{t('readonly')}</Badge>}
        </div>
        <IconButton
          size="sm"
          variant="ghost"
          aria-label={t('close')}
          onClick={() => {
            onClose?.()
            triggerRef?.current?.focus?.()
          }}
        >
          <IconCloseOutline16 size={14} />
        </IconButton>
      </div>

      <div className="omx-attention-filters">
        <Tabs
          variant="pill"
          size="sm"
          aria-label={t('attentionTitle')}
          activeId={filter}
          onChange={selectFilter}
          items={filterTabs.map(tab => ({
            id: tab.id,
            label: tab.label,
            badge: tab.count > 0 ? tab.count : undefined,
          }))}
        />
      </div>

      {actionError && <p className="omx-task-error" role="alert">{t(errorKey(actionError))}</p>}

      {filteredItems.length === 0 ? (
        <p className="omx-bot-caption">{t('attentionEmpty')}</p>
      ) : (
        <div className="omx-attention-list">
          {filteredItems.map(item => {
            if (item.kind === 'approval') {
              const botName = item.botId ? (botsById?.get?.(item.botId)?.name ?? item.botId) : ''
              const isRejecting = rejectingKey === item.key
              const canJump = Boolean(item.roomId || item.sessionId || (item.botId && botsById?.get?.(item.botId)?.sessionId))
              return (
                <div key={item.key} className="omx-approval-card" data-attention-kind="approval">
                  <div className="omx-task-meta">
                    <Badge size="sm" variant="warning">{t('pendingApprovals')}</Badge>
                    {botName && <span className="omx-task-name">{botName}</span>}
                    {item.taskTitle && <Badge size="sm" variant="neutral">{item.taskTitle}</Badge>}
                    {item.toolName && <Badge size="sm" variant="neutral">{item.toolName}</Badge>}
                  </div>
                  <p className="omx-task-desc">{resolveApprovalReason(item.raw, activeLang)}</p>
                  <div className="omx-task-actions">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={readOnly || item.answerable === false || busyKey !== undefined || !botsClient?.resolveApproval}
                      loading={busyKey === `approve:${item.id}`}
                      onClick={() => void runGuarded(`approve:${item.id}`, () => botsClient.resolveApproval(item.id, 'allowed-once'))}
                    >
                      {t('allowOnce')}
                    </Button>
                    <Button
                      ref={el => {
                        if (el) rejectTriggerRefs.current.set(item.key, el)
                        else rejectTriggerRefs.current.delete(item.key)
                      }}
                      size="sm"
                      variant={isRejecting ? 'secondary' : 'outline'}
                      aria-expanded={isRejecting}
                      disabled={readOnly || item.answerable === false || busyKey !== undefined || !botsClient?.resolveApproval}
                      onClick={() => setRejectingKey(prev => (prev === item.key ? null : item.key))}
                    >
                      {t('reject')}
                    </Button>
                    {canJump && (
                      <Button size="sm" variant="ghost" onClick={() => handleNavigate(item)}>
                        {t('openTaskSession')}
                      </Button>
                    )}
                  </div>
                  {isRejecting && (
                    <ApprovalRejectEditor
                      t={t}
                      disabled={readOnly || item.answerable === false}
                      loading={busyKey === `reject:${item.id}`}
                      onCancel={() => {
                        setRejectingKey(null)
                        rejectTriggerRefs.current.get(item.key)?.focus?.()
                      }}
                      onConfirm={reason => void runGuarded(`reject:${item.id}`, async () => {
                        await botsClient.resolveApproval(item.id, 'rejected', reason ? { reason } : undefined)
                        if (mountedRef.current) setRejectingKey(null)
                      })}
                    />
                  )}
                </div>
              )
            }

            const fromLabel = item.fromName ?? (item.fromBotId ? botsById?.get?.(item.fromBotId)?.name ?? item.fromBotId : '')
            const toLabel = item.toName ?? (item.toBotId ? botsById?.get?.(item.toBotId)?.name ?? item.toBotId : '')
            const participants = [fromLabel, toLabel].filter(Boolean).join(' → ')
            const canJump = Boolean(item.roomId || item.sessionId || (item.botId && botsById?.get?.(item.botId)?.sessionId))
            return (
              <div key={item.key} className="omx-pause-card" data-attention-kind="paused" role="group" aria-label={t(pauseReasonLabelKey(item.pauseReason))}>
                <div className="omx-task-meta">
                  {item.workRef && <Badge size="sm" variant="warning">{`#${item.workRef}`}</Badge>}
                  {participants && <span className="omx-task-name">{participants}</span>}
                  <Badge size="sm" variant="neutral">{t(pauseReasonLabelKey(item.pauseReason))}</Badge>
                </div>
                {(item.question || item.goal) && <p className="omx-task-sub">{item.question || item.goal}</p>}
                <div className="omx-task-actions">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={readOnly || busyKey !== undefined || !botsClient?.resumeWork}
                    loading={busyKey === `resume:${item.id}`}
                    onClick={() => void runGuarded(`resume:${item.id}`, () => botsClient.resumeWork(item.id, { resumeChain: true }))}
                  >
                    {t('resumeWork')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={readOnly || busyKey !== undefined || !botsClient?.cancelWork}
                    loading={busyKey === `cancel:${item.id}`}
                    onClick={() => void runGuarded(`cancel:${item.id}`, () => botsClient.cancelWork(item.id, {}))}
                  >
                    {t('cancelWork')}
                  </Button>
                  {canJump && (
                    <Button size="sm" variant="ghost" onClick={() => handleNavigate(item)}>
                      {t('openTaskSession')}
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>,
    document.body,
  )
}
